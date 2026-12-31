// Validate Vaultwarden and its backup without a cluster or private key.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { assertInactive } from "./check-inactive.js";

const dir = "kubernetes/vaultwarden";
const name = "vaultwarden";
const link = Bun.YAML.parse(await Bun.file("kubernetes/clusters/nebus/vaultwarden.yaml").text());
const yaml = execFileSync("kubectl", ["kustomize", dir], { encoding: "utf8" });
const objects = Bun.YAML.parse(yaml);
const one = (kind) => {
  const found = objects.filter((item) => item.kind === kind);
  assert.equal(found.length, 1, `Expected one ${kind}`);
  return found[0];
};

assert.equal(link.spec.path, `./${dir}`);
// Not on `piraeus-cluster`: it is unhealthy while a node is down, and a fix here
// must not wait for that.
assert.deepEqual(link.spec.dependsOn, [{ name: "isolation" }]);
assert.equal(link.spec.deletionPolicy, "Orphan");
assertInactive(dir, objects, () => {}, link);
const cluster = new Set(["Namespace", "PriorityClass"]);
for (const item of objects) {
  if (!cluster.has(item.kind)) assert.equal(item.metadata.namespace, name);
}

// Deleting any of these could take the vault's volume with it.
const prune = "kustomize.toolkit.fluxcd.io/prune";
for (const kind of ["Namespace", "StatefulSet"]) {
  assert.equal(one(kind).metadata.annotations[prune], "disabled");
}
assert.equal(one("Namespace").metadata.labels["pod-security.kubernetes.io/enforce"], "restricted");

const { spec: server } = one("StatefulSet");
const { spec: job } = one("CronJob");
const pods = [server.template.spec, job.jobTemplate.spec.template.spec];
const used = {};
const unit = { m: 1, Mi: 1 };
const amount = (value) => {
  const [, number, suffix] = /^(\d+)(m|Mi|Gi)?$/.exec(value);
  return Number(number) * (unit[suffix] ?? (suffix === "Gi" ? 1024 : 1000));
};
for (const pod of pods) {
  assert.equal(pod.automountServiceAccountToken, false);
  assert.equal(pod.securityContext.runAsNonRoot, true);
  const all = [...pod.initContainers, ...pod.containers];
  for (const { image, resources } of all) {
    assert.match(image, /:\d+\.\d+\.\d+(-[a-z0-9.]+)?@sha256:[0-9a-f]{64}$/);
    assert.ok(resources, image);
  }
  // Kubernetes counts the larger of the init phase and the running pod.
  const sidecars = pod.initContainers.filter((c) => c.restartPolicy === "Always");
  const setup = pod.initContainers.filter((c) => c.restartPolicy !== "Always");
  for (const type of ["requests", "limits"]) {
    for (const key of ["cpu", "memory", "ephemeral-storage"]) {
      const get = (c) => amount(c.resources[type][key]);
      const running = [...sidecars, ...pod.containers].reduce((sum, c) => sum + get(c), 0);
      const quota = `${type}.${key}`;
      used[quota] = (used[quota] ?? 0) + Math.max(running, ...setup.map(get));
    }
  }
}
const { hard } = one("ResourceQuota").spec;
for (const [key, value] of Object.entries(used)) assert.equal(amount(hard[key]), value, key);

const main = server.template.spec.containers[0];
const env = Object.fromEntries(main.env.map((item) => [item.name, item.value]));
assert.equal(server.replicas, 1);
assert.equal(env.INVITATIONS_ALLOWED, "false");
assert.equal(env.ADMIN_TOKEN, undefined);
assert.equal(env.DISABLE_ADMIN_TOKEN, undefined);
// With the default, a power loss took the last writes (docs/vaultwarden.md).
assert.match(env.DATABASE_CONN_INIT, /synchronous = FULL/);

// Both tools must write to the same place, and only the read token may restore.
const { data } = one("ConfigMap");
const [db] = Bun.YAML.parse(data["litestream.yml"]).dbs;
assert.equal(`${db.replica.bucket}/${db.replica.path}`, `${data.BACKUP}/db`);
assert.equal(db.replica.endpoint, data.RCLONE_CONFIG_R2_ENDPOINT);
assert.equal(Bun.YAML.parse(data["litestream.yml"]).retention.enabled, false);
assert.ok(!JSON.stringify(pods[1]).includes("backup-write"));

// The pods reach only R2, and the nightly check also LINSTOR.
const host = new URL(data.RCLONE_CONFIG_R2_ENDPOINT).hostname;
const policies = objects.filter((item) => item.kind === "CiliumNetworkPolicy");
assert.deepEqual(
  policies.map((item) => item.metadata.name),
  ["restore-check", name],
);
const [nightly, everything] = policies.map((item) => item.spec);
const { endpointSelector, egress, ingress } = everything;
assert.deepEqual(endpointSelector, {});
assert.equal(egress.length, 2);
const [dns, backup] = egress;
assert.equal(dns.toEndpoints[0].matchLabels["k8s:io.kubernetes.pod.namespace"], "kube-system");
assert.deepEqual(dns.toPorts[0].rules, { dns: [{ matchName: host }] });
assert.deepEqual(backup, {
  toFQDNs: [{ matchName: host }],
  toPorts: [{ ports: [{ port: "443", protocol: "TCP" }] }],
});
// The nightly check also reads from LINSTOR, whose own policy limits it to two
// lists (kubernetes/piraeus/network.yaml).
assert.deepEqual(
  nightly.endpointSelector.matchLabels,
  job.jobTemplate.spec.template.metadata.labels,
);
assert.equal(nightly.ingress, undefined);
assert.equal(nightly.egress.length, 2);
assert.deepEqual(nightly.egress[0].toPorts[0].rules.dns, [
  { matchName: "linstor-controller.piraeus-datastore.svc.cluster.local" },
]);
assert.deepEqual(nightly.egress[1], {
  toEndpoints: [
    {
      matchLabels: {
        "k8s:io.kubernetes.pod.namespace": "piraeus-datastore",
        "k8s:app.kubernetes.io/component": "linstor-controller",
      },
    },
  ],
  toPorts: [{ ports: [{ port: "3370", protocol: "TCP" }] }],
});
const linstor = Bun.YAML.parse(await Bun.file("kubernetes/piraeus/network.yaml").text());
const [read] = linstor.specs
  .flatMap((spec) => spec.ingress ?? [])
  .filter((rule) => JSON.stringify(rule).includes(name));
assert.deepEqual(read.toPorts[0].rules.http, [
  { method: "GET", path: "/v1/view/(resources|storage-pools)" },
]);
// A check that failed must not leave its trace, so `report` runs last.
assert.deepEqual(
  pods[1].initContainers.map((c) => c.name),
  ["before", "restore", "list", "check"],
);
assert.deepEqual(
  pods[1].containers.map((c) => c.name),
  ["report"],
);
// It reads the server's volume and never writes to it.
for (const c of [...pods[1].initContainers, ...pods[1].containers]) {
  for (const mount of c.volumeMounts) if (mount.name === "data") assert.equal(mount.readOnly, true);
}
// Only Kubelet and the application tunnel may connect.
const toPorts = [{ ports: [{ port: "8080", protocol: "TCP" }] }];
assert.deepEqual(ingress, [
  { fromEntities: ["host"], toPorts },
  {
    fromEndpoints: [
      {
        matchLabels: {
          "k8s:io.kubernetes.pod.namespace": "cloudflared",
          "k8s:app.kubernetes.io/name": "cloudflared",
        },
      },
    ],
    toPorts,
  },
]);
