// Exercise the inactive storage manifests without cluster access.
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { assertInactive } from "./check-inactive.js";

const root = "kubernetes/storage";
function render(base) {
  const yaml = execFileSync("kubectl", ["kustomize", `${root}/${base}`], { encoding: "utf8" });
  const objects = [].concat(Bun.YAML.parse(yaml));
  const byKind = Object.fromEntries(objects.map((item) => [item.kind, item]));
  assert.equal(Object.keys(byKind).length, objects.length);
  assert.equal(byKind.Secret, undefined);
  return byKind;
}

const patch = `${root}/volume.yaml`;
execFileSync("talosctl", ["validate", "--strict", "--mode", "cloud", "--config", patch]);
const volume = Bun.YAML.parse(await Bun.file(patch).text());
assert.equal(volume.kind, "UserVolumeConfig");
assert.equal(volume.provisioning.diskSelector.match, "system_disk");
assert.equal(volume.provisioning.maxSize, "20GiB");
const mount = `/var/mnt/${volume.name}`;

const local = render("local");
const storage = local.StorageClass;
assert.equal(storage.reclaimPolicy, "Retain");
assert.equal(storage.volumeBindingMode, "WaitForFirstConsumer");
assert.deepEqual(storage.metadata.annotations, { defaultVolumeType: "local" });
assert.equal(
  storage.allowedTopologies[0].matchLabelExpressions[0].key,
  "nebus.node-restriction.kubernetes.io/local-path",
);
assert.equal(local.Namespace.metadata.name, "local-path-storage");

const controller = local.Deployment.spec.template.spec;
for (const [role, binding] of [
  [local.Role, local.RoleBinding],
  [local.ClusterRole, local.ClusterRoleBinding],
]) {
  assert.equal(binding.roleRef.kind, role.kind);
  assert.equal(binding.roleRef.name, role.metadata.name);
  assert.deepEqual(binding.subjects, [
    {
      kind: "ServiceAccount",
      name: controller.serviceAccountName,
      namespace: local.Namespace.metadata.name,
    },
  ]);
}
// /ready lists these five resources. Pod and ConfigMap access stays namespaced.
assert.equal(controller.containers[0].readinessProbe.httpGet.path, "/ready");
assert.equal(local.Role.metadata.namespace, local.Namespace.metadata.name);
assert.equal(local.RoleBinding.metadata.namespace, local.Namespace.metadata.name);
for (const [role, group, resource] of [
  [local.Role, "", "pods"],
  [local.Role, "", "configmaps"],
  [local.ClusterRole, "", "persistentvolumeclaims"],
  [local.ClusterRole, "", "persistentvolumes"],
  [local.ClusterRole, "storage.k8s.io", "storageclasses"],
]) {
  assert.ok(
    role.rules.some(
      (rule) =>
        rule.apiGroups.includes(group) &&
        rule.resources.includes(resource) &&
        rule.verbs.includes("list") &&
        !rule.resourceNames?.length,
    ),
    `Missing list permission for ${resource}`,
  );
}
assert.notEqual(controller.serviceAccountName, "default");
assert.deepEqual(controller.containers[0].command.slice(-2), ["--service-account-name", "default"]);
for (const rule of local.ClusterRole.rules) {
  assert.ok(
    rule.resources.every((resource) =>
      ["nodes", "persistentvolumes", "persistentvolumeclaims", "events", "storageclasses"].includes(
        resource,
      ),
    ),
  );
  assert.ok(!rule.verbs.includes("delete") && !rule.verbs.includes("*"));
}

const config = local.ConfigMap.data;
assert.equal(local.ConfigMap.metadata.name, controller.volumes[0].configMap.name);
assert.deepEqual(JSON.parse(config["config.json"]).nodePathMap, [
  { node: "DEFAULT_PATH_FOR_NON_LISTED_NODES", paths: [mount] },
]);
const helper = Bun.YAML.parse(config["helperPod.yaml"]).spec;
assert.equal(helper.automountServiceAccountToken, false);
assert.equal(helper.volumes, undefined);
assert.equal(helper.containers.length, 1);
assert.equal(helper.containers[0].securityContext.allowPrivilegeEscalation, false);
assert.deepEqual(helper.containers[0].securityContext.capabilities, { drop: ["ALL"] });

// Give the setup script a synthetic mount table and a private scratch directory.
const temp = mkdtempSync(join(tmpdir(), "nebus-volume-"));
try {
  const table = join(temp, "mountinfo");
  const dir = join(temp, "pvc-test");
  const setup = config.setup.replace(mount, temp).replace("/proc/self/mountinfo", table);
  function run(script) {
    return spawnSync("sh", ["-eu"], {
      input: script,
      cwd: temp,
      env: { PATH: process.env.PATH, VOL_DIR: dir },
    }).status;
  }
  writeFileSync(table, `1 2 0:3 /mnt/local-path ${temp} rw - xfs /dev/test rw\n`);
  assert.equal(run(setup), 1, "reject EPHEMERAL fallback");
  writeFileSync(table, `1 2 0:3 / ${temp} rw - xfs /dev/test rw\n`);
  assert.equal(run(setup), 0);
  assert.equal(run(config.teardown), 1);
  assert.equal(statSync(dir).mode & 0o777, 0o700);
} finally {
  rmSync(temp, { recursive: true, force: true });
}

const scratch = render("scratch");
const claim = scratch.PersistentVolumeClaim;
assert.equal(scratch.Namespace.metadata.labels["pod-security.kubernetes.io/enforce"], "restricted");
assert.equal(claim.spec.storageClassName, storage.metadata.name);
assert.equal(scratch.Pod.spec.volumes[0].persistentVolumeClaim.claimName, claim.metadata.name);
assert.equal(scratch.Pod.spec.automountServiceAccountToken, false);
assert.ok(scratch.Pod.spec.securityContext.fsGroup > 0);

for (const [base, spec] of [
  [local, controller],
  [local, helper],
  [scratch, scratch.Pod.spec],
]) {
  for (const type of ["requests", "limits"]) {
    for (const key of ["cpu", "memory", "ephemeral-storage"]) {
      assert.ok(spec.containers[0].resources[type][key]);
      assert.ok(base.ResourceQuota.spec.hard[`${type}.${key}`]);
    }
  }
}
const [controllerPolicy, helperPolicy] = local.CiliumNetworkPolicy.specs;
assert.deepEqual(
  controllerPolicy.endpointSelector.matchLabels,
  local.Deployment.spec.selector.matchLabels,
);
assert.deepEqual(controllerPolicy.ingress, [
  {
    fromEntities: ["host"],
    toPorts: [
      {
        ports: [
          {
            port: String(controller.containers[0].readinessProbe.httpGet.port),
            protocol: "TCP",
          },
        ],
      },
    ],
  },
]);
// The API identity can match nodes that also serve other ports.
const apiEgress = {
  toEntities: ["kube-apiserver"],
  toPorts: [{ ports: ["6443", "443"].map((port) => ({ port, protocol: "TCP" })) }],
};
assert.deepEqual(controllerPolicy.egress, [apiEgress]);
assert.deepEqual(helperPolicy.egressDeny, [{ toEntities: ["all"] }]);

const source = render("postgres");
const backup = render("backup").Backup;
const restore = render("restore");
assert.notEqual(source.Namespace.metadata.name, restore.Namespace.metadata.name);
assert.notEqual(source.Cluster.metadata.name, restore.Cluster.metadata.name);
const plugin = "barman-cloud.cloudnative-pg.io";
for (const [base, access] of [
  [source, "writer"],
  [restore, "reader"],
]) {
  const ns = base.Namespace.metadata.name;
  for (const [kind, object] of Object.entries(base)) {
    if (kind !== "Namespace") assert.equal(object.metadata.namespace, ns);
  }
  assert.equal(base.Namespace.metadata.labels["pod-security.kubernetes.io/enforce"], "restricted");
  const cluster = base.Cluster.spec;
  assert.equal(cluster.storage.storageClass, storage.metadata.name);
  const [image] = base.ImageCatalog.spec.images;
  assert.equal(cluster.imageCatalogRef.name, base.ImageCatalog.metadata.name);
  assert.equal(cluster.imageCatalogRef.major, image.major);
  assert.ok(image.image.startsWith(`ghcr.io/cloudnative-pg/postgresql:${image.major}.`));
  assert.match(image.image, /@sha256:[a-f0-9]{64}$/);
  const { configuration, instanceSidecarConfiguration } = base.ObjectStore.spec;
  assert.equal(configuration.endpointURL, "https://r2.invalid");
  for (const ref of Object.values(configuration.s3Credentials)) {
    assert.equal(ref.name, `r2-${access}`);
  }
  assert.equal(base.ObjectStore.spec.retentionPolicy, undefined);
  const { egress } = base.CiliumNetworkPolicy.spec;
  assert.deepEqual(
    egress.filter((rule) => rule.toEntities),
    [apiEgress],
  );
  const rules = egress.filter((rule) => rule.toFQDNs);
  assert.deepEqual(rules, [
    {
      toFQDNs: [{ matchName: new URL(configuration.endpointURL).hostname }],
      toPorts: [{ ports: [{ port: "443", protocol: "TCP" }] }],
    },
  ]);
  for (const type of ["requests", "limits"]) {
    for (const key of ["cpu", "memory", "ephemeral-storage"]) {
      assert.ok(cluster.resources[type][key]);
      assert.ok(instanceSidecarConfiguration.resources[type][key]);
      assert.ok(base.ResourceQuota.spec.hard[`${type}.${key}`]);
    }
  }
}
const writer = source.Cluster.spec;
assert.equal(writer.instances, 3);
assert.equal(writer.affinity.podAntiAffinityType, "required");
assert.equal(source.Database.spec.cluster.name, source.Cluster.metadata.name);
assert.equal(source.Database.spec.owner, writer.managed.roles[0].name);
assert.notEqual(source.Database.spec.owner, writer.bootstrap.initdb.database);
assert.deepEqual(writer.plugins, [
  {
    name: plugin,
    isWALArchiver: true,
    parameters: {
      barmanObjectName: source.ObjectStore.metadata.name,
    },
  },
]);
assert.equal(backup.metadata.namespace, source.Namespace.metadata.name);
assert.equal(backup.spec.cluster.name, source.Cluster.metadata.name);
assert.equal(backup.spec.method, "plugin");
assert.equal(backup.spec.pluginConfiguration.name, plugin);

const reader = restore.Cluster.spec;
const recovery = reader.bootstrap.recovery;
assert.equal(reader.plugins, undefined);
assert.equal(reader.backup, undefined);
assert.deepEqual(reader.externalClusters, [
  {
    name: recovery.source,
    plugin: {
      name: plugin,
      parameters: {
        serverName: source.Cluster.metadata.name,
        barmanObjectName: restore.ObjectStore.metadata.name,
      },
    },
  },
]);
assert.equal(
  restore.ObjectStore.spec.configuration.destinationPath,
  source.ObjectStore.spec.configuration.destinationPath,
);
assert.equal(recovery.database, writer.bootstrap.initdb.database);
assert.match(recovery.recoveryTarget.backupID, /^\d{8}T\d{6}$/);
assert.equal(recovery.recoveryTarget.targetName, "nebus_probe");

// Review activation separately, including changes hidden by Kustomize patches.
const proposals = [local, scratch, source, restore].flatMap(Object.values);
assertInactive(root, proposals, (item, message) => {
  assert.ok(!(item.kind === volume.kind && item.name === volume.name), message);
});
