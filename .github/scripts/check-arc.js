// Render the two exact chart artifacts locally. No live cluster access.
import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { posix } from "node:path";
import { parse, render } from "./arc-chart.js";
import { assertInactive } from "./check-inactive.js";

function checkPod(spec, name) {
  assert(spec.securityContext.runAsNonRoot);
  assert.equal(spec.securityContext.seccompProfile.type, "RuntimeDefault");
  assert(!(spec.hostNetwork || spec.hostIPC || spec.hostPID));
  assert.equal(spec.containers.length, 1);
  const container = spec.containers[0];
  assert.equal(container.name, name);
  assert.equal(container.securityContext.allowPrivilegeEscalation, false);
  assert(!container.securityContext.privileged);
  assert.deepEqual(container.securityContext.capabilities.drop, ["ALL"]);
  for (const resource of ["cpu", "memory", "ephemeral-storage"]) {
    assert(container.resources.requests[resource]);
    assert(container.resources.limits[resource]);
  }
  return container;
}

const controller = render("kubernetes/arc/controller.yaml");
const manager = controller.workload.spec.template.spec;
const image = checkPod(manager, "manager");
assert(image.args.includes("--watch-single-namespace=arc-runners"));
assert.equal(
  image.image.split("@")[0],
  "ghcr.io/actions/gha-runner-scale-set-controller:" + controller.version,
);
assert.match(image.image, /@sha256:[a-f0-9]{64}$/);
assert(
  image.env.some((v) => v.name === "CONTROLLER_MANAGER_CONTAINER_IMAGE" && v.value === image.image),
);
const quota = parse("kubernetes/arc/jobs-quota.yaml");
const sets = [
  { file: "set.yaml", name: "nebus-infra" },
  { file: "terraform-set.yaml", name: "nebus-infra-terraform" },
].map(({ file, name }) => {
  const runners = render("kubernetes/arc/runners/" + file);
  assert.equal(controller.version, runners.version);
  const set = runners.workload;
  assert.equal(set.metadata.name, name);
  assert.equal(set.spec.githubConfigUrl, "https://github.com/risu729/infra");
  assert.equal(set.spec.githubConfigSecret, "arc-github-app");
  // A drained set has a cap of zero and keeps no runner ready.
  assert.equal(set.spec.minRunners ?? 0, Math.min(1, set.spec.maxRunners));
  assert.equal(runners.release.spec.serviceAccountName, "arc-installer");
  assert.equal(runners.release.spec.storageNamespace, "arc-runners");
  checkPod(set.spec.listenerTemplate.spec, "listener");
  const pod = set.spec.template.spec;
  const runner = checkPod(pod, "runner");
  assert.equal(pod.automountServiceAccountToken, false);
  assert.equal(pod.securityContext.runAsUser, 1001);
  assert.equal(pod.nodeSelector["kubernetes.io/arch"], "arm64");
  assert.equal(pod.restartPolicy, "Never");
  assert(
    pod.affinity.podAntiAffinity.requiredDuringSchedulingIgnoredDuringExecution.some(
      (term) =>
        term.topologyKey === "kubernetes.io/hostname" &&
        term.labelSelector.matchLabels["actions-ephemeral-runner"] === "True",
    ),
  );
  assert(!(pod.initContainers || runner.envFrom || runner.env || runner.volumeDevices));
  assert.deepEqual(pod.volumes, [
    { name: "scratch", emptyDir: { medium: "Memory", sizeLimit: "3Gi" } },
  ]);
  assert.deepEqual(runner.volumeMounts, [
    { name: "scratch", mountPath: "/home/runner/_work", subPath: "work" },
    { name: "scratch", mountPath: "/home/runner/.local", subPath: "local" },
    { name: "scratch", mountPath: "/home/runner/.cache", subPath: "cache" },
    { name: "scratch", mountPath: "/tmp", subPath: "tmp" },
  ]);
  assert.match(
    runner.image,
    /^ghcr\.io\/actions\/actions-runner:\d+\.\d+\.\d+@sha256:[a-f0-9]{64}$/,
  );
  assert.deepEqual(runner.command, ["/home/runner/run.sh"]);
  assert(
    runners.objects.some(
      (o) => o.kind === "ServiceAccount" && o.metadata.name === pod.serviceAccountName,
    ),
  );
  return { ...runners, name, set, pod, runner };
});
const [general, terraform] = sets;
// The general set never uses the host of the Terraform set.
const terraformHost = terraform.pod.nodeSelector["kubernetes.io/hostname"];
assert.equal(terraformHost, "nebus-1");
// The control pods stay there, so that a restart cannot fill a one-core host.
for (const spec of [manager, ...sets.map(({ set }) => set.spec.listenerTemplate.spec)]) {
  assert.equal(spec.nodeSelector?.["kubernetes.io/hostname"], terraformHost);
}
assert.deepEqual(
  general.pod.affinity.nodeAffinity.requiredDuringSchedulingIgnoredDuringExecution
    .nodeSelectorTerms,
  [
    {
      matchExpressions: [
        { key: "kubernetes.io/hostname", operator: "NotIn", values: [terraformHost] },
      ],
    },
  ],
);
assert.equal(general.runner.image, terraform.runner.image);
// The quota must admit every runner, and no more unless a set is drained at zero.
const drained = sets.some(({ set }) => set.spec.maxRunners === 0);
const cores = (value) =>
  String(value).endsWith("m") ? parseInt(value, 10) : Math.round(Number(value) * 1000);
for (const [key, used] of [
  ["pods", () => 1000],
  ["requests.cpu", ({ runner }) => cores(runner.resources.requests.cpu)],
  ["limits.cpu", ({ runner }) => cores(runner.resources.limits.cpu)],
]) {
  const total = sets.reduce((sum, s) => sum + s.set.spec.maxRunners * used(s), 0);
  const hard = cores(quota.spec.hard[key]);
  assert(drained ? total <= hard : total === hard, "Runner quota does not match: " + key);
}
for (const obj of [...controller.objects, ...sets.flatMap((s) => s.objects)]) {
  assert(!obj.kind.startsWith("Cluster"));
  if (obj.kind === "RoleBinding") {
    assert.deepEqual(obj.subjects, [
      { kind: "ServiceAccount", name: manager.serviceAccountName, namespace: "arc-systems" },
    ]);
  }
}
// Kubernetes rejects a Role that grants more than its installer holds.
const installer = parse("kubernetes/arc/runners/installer-role.yaml");
for (const role of sets.flatMap((s) => s.objects).filter((o) => o.kind === "Role")) {
  assert.equal(role.metadata.namespace, installer.metadata.namespace);
  for (const { apiGroups, resources, verbs } of role.rules) {
    for (const group of apiGroups) {
      for (const resource of resources) {
        assert(
          installer.rules.some(
            (r) =>
              r.apiGroups.includes(group) &&
              r.resources.includes(resource) &&
              verbs.every((v) => r.verbs.includes(v)),
          ),
        );
      }
    }
  }
}
// Check what Kustomize actually includes, including relative path aliases.
function build(path) {
  const result = Bun.spawnSync(["kubectl", "kustomize", path], { stderr: "pipe" });
  assert(result.success, "Cannot build " + path);
  return [Bun.YAML.parse(result.stdout.toString())].flat().filter(Boolean);
}
const root = build("kubernetes/clusters/nebus");
const runnerPath = "kubernetes/arc/runners";
const installerObjects = build(runnerPath);
// Kustomize patches must not change either chart or the checked Pod template.
function unchanged(rendered, expected, allowAbsent = false) {
  const resources = rendered.filter(
    (d) => d.kind === expected.kind && d.metadata.name === expected.metadata.name,
  );
  if (allowAbsent && !resources.length) return;
  assert.equal(resources.length, 1);
  const [actual] = resources;
  assert(
    actual.metadata.namespace === expected.metadata.namespace &&
      isDeepStrictEqual(actual.spec, expected.spec),
    "Rendered ARC settings differ from the checked input",
  );
}
const deployed = build("kubernetes/arc");
assert.equal(deployed.filter((d) => d.kind === "HelmRelease").length, 1);
assert(installerObjects.filter((d) => d.kind === "HelmRelease").length <= sets.length);
unchanged(deployed, controller.release);
unchanged(deployed, parse("kubernetes/arc/source.yaml"));
unchanged(deployed, quota);
// During drain a scale-set HelmRelease is removed before its dependencies.
for (const { release } of sets) unchanged(installerObjects, release, true);
assert(
  installerObjects
    .filter((d) => d.kind === "HelmRelease")
    .every((d) => sets.some(({ release }) => release.metadata.name === d.metadata.name)),
);
const appFile = runnerPath + "/github-app.sops.yaml";
const children = root.filter((d) => d.kind === "Kustomization");
const pathOf = (d) => posix.normalize(d.spec.path).replace(/\/$/, "");
const controllers = children.filter((d) => pathOf(d) === "kubernetes/arc");
assert.equal(controllers.length, 1);
assert.equal(controllers[0].metadata.name, "arc");
assert.deepEqual(controllers[0].spec.dependsOn, [{ name: "isolation" }]);
unchanged(root, parse("kubernetes/clusters/nebus/arc.yaml"));
const active = root.some((d) => d.kind === "Kustomization" && d.metadata.name === "arc-runners");
const links = children.filter((d) => pathOf(d) === runnerPath);
assert.equal(links.length, active ? 1 : 0);
assert.equal(
  active,
  existsSync(appFile),
  "Activate the runner set and its encrypted App Secret together",
);
assert.equal(installerObjects.filter((d) => d.kind === "Secret").length, active ? 1 : 0);
// The approved link is the only path skipped by the recursive check below.
// Reject extra syncs, raw sets and changes to the installer's rendered RBAC.
const setup = [
  parse(runnerPath + "/installer.yaml"),
  installer,
  parse(runnerPath + "/installer-binding.yaml"),
  parse(runnerPath + "/source.yaml"),
];
const installed = installerObjects.filter((o) => !["HelmRelease", "Secret"].includes(o.kind));
assert.equal(installed.length, setup.length);
for (const expected of setup) {
  assert.ok(
    installed.some((o) => isDeepStrictEqual(o, expected)),
    "Unexpected installer RBAC or chart source",
  );
}
if (active) {
  unchanged(root, parse("kubernetes/clusters/nebus/arc-runners.yaml"));
  const k = links[0];
  assert.equal(k.metadata.name, "arc-runners");
  assert.deepEqual(k.spec.dependsOn, [{ name: "arc" }]);
  assert.deepEqual(k.spec.decryption, { provider: "sops", secretRef: { name: "sops-age" } });
  const secret = installerObjects.find((d) => d.kind === "Secret");
  assert.equal(secret.metadata.name, general.set.spec.githubConfigSecret);
  assert.equal(secret.metadata.namespace, general.set.metadata.namespace);
  assert.deepEqual(Object.keys(secret.data).sort(), [
    "github_app_id",
    "github_app_installation_id",
    "github_app_private_key",
  ]);
  assert(!secret.stringData);
  assert(secret.sops?.age?.length === 1);
}

// Check every local sync and Omni input even during an approved deployment.
// A HelmRelease or raw scale set can bypass the normal chart source.
assertInactive(
  runnerPath,
  installerObjects,
  (item, message) => {
    if (item.kind === "HelmRelease") {
      assert.ok(
        item.spec.targetNamespace !== "arc-runners" &&
          item.spec.chartRef?.name !== "nebus-infra" &&
          !sets.some(({ name }) => item.spec.releaseName === name),
        message,
      );
    }
    assert.ok(item.kind !== "AutoscalingRunnerSet", message);
    if (item.kind === "Secret")
      assert.notEqual(item.metadata?.name, general.set.spec.githubConfigSecret);
  },
  links[0],
);
