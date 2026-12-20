// Validate the draft and the later activation without a cluster or private key.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { BlockList } from "node:net";
import { posix } from "node:path";
import { assertInactive } from "./check-inactive.js";

const root = "kubernetes/clusters/nebus";
const ns = "nebus-exit";
const load = async (path) => Bun.YAML.parse(await Bun.file(path).text());

function render(path) {
  const yaml = execFileSync("kubectl", ["kustomize", path], { encoding: "utf8" });
  return [Bun.YAML.parse(yaml)].flat();
}

function base(dir) {
  const objects = render(`kubernetes/exit/${dir}`);
  for (const item of objects) {
    if (item.kind !== "Namespace") assert.equal(item.metadata.namespace, ns);
  }
  const byKind = Object.fromEntries(objects.map((obj) => [obj.kind, obj]));
  assert.equal(Object.keys(byKind).length, objects.length);
  return byKind;
}

const guard = base("guard");
const connector = base("connector");
assert.deepEqual(Object.keys(guard).sort(), ["CiliumNetworkPolicy", "Namespace", "ResourceQuota"]);
assert.equal(guard.Namespace.metadata.name, ns);
assert.equal(guard.Namespace.metadata.labels["pod-security.kubernetes.io/enforce"], "restricted");
assert.equal(guard.ResourceQuota.spec.hard.pods, "2");

const isExit = (item) =>
  item.kind === "Kustomization" &&
  (["exit", "exit-guard"].includes(item.metadata.name) ||
    posix.normalize(item.spec.path ?? "").startsWith("kubernetes/exit/"));

const active = Boolean(connector.Secret);
assert.deepEqual(Object.keys(connector).sort(), active ? ["Deployment", "Secret"] : ["Deployment"]);
if (active) {
  assert.equal(connector.Secret.metadata.name, "cloudflared-token");
  assert.ok(connector.Secret.sops && connector.Secret.data?.token?.startsWith("ENC["));
} else {
  const resources = [...Object.values(guard), ...Object.values(connector)];
  assertInactive("kubernetes/exit", resources, (item, message) => {
    assert.ok(!isExit(item), message);
  });
}
// Inspect the rendered root so aliases and patches cannot hide activation.
const cluster = (await Bun.file(`${root}/kustomization.yaml`).exists()) ? render(root) : [];
assert.ok(
  !cluster.some(
    (item) =>
      item.metadata.namespace === ns || (item.kind === "Namespace" && item.metadata.name === ns),
  ),
);
const refs = cluster.filter(isExit);
assert.equal(refs.length, active ? 2 : 0);
for (const [name, path, parent] of [
  ["exit-guard", "guard", "isolation"],
  ["exit", "connector", "exit-guard"],
]) {
  const flux = await load(`${root}/${name}.yaml`);
  if (active)
    assert.deepEqual(
      refs.find((item) => item.metadata.name === name),
      flux,
    );
  assert.equal(flux.metadata.name, name);
  assert.equal(flux.metadata.namespace, "flux-system");
  assert.equal(flux.spec.path, `./kubernetes/exit/${path}`);
  assert.deepEqual(flux.spec.dependsOn, [{ name: parent }]);
  assert.equal(flux.spec.wait, true);
  assert.equal(flux.spec.serviceAccountName, "kustomize-controller");
  assert.deepEqual(flux.spec.sourceRef, { kind: "GitRepository", name: "flux-system" });
  if (name === "exit") assert.equal(flux.spec.decryption.secretRef.name, "sops-age");
}

const deployment = connector.Deployment.spec;
assert.equal(deployment.replicas ?? 1, 1);
assert.equal(deployment.strategy.type, "Recreate");
const pod = deployment.template.spec;
assert.equal(pod.volumes[0].secret.secretName, "cloudflared-token");
const check = await load("kubernetes/exit/check/pod.yaml");
assert.equal(check.metadata.namespace, ns);
assert.equal(check.spec.volumes, undefined);
for (const spec of [pod, check.spec]) {
  assert.equal(spec.automountServiceAccountToken, false);
  assert.equal(spec.securityContext.runAsNonRoot, true);
  assert.equal(spec.securityContext.seccompProfile.type, "RuntimeDefault");
  assert.equal(spec.hostNetwork ?? false, false);
  assert.equal(spec.containers.length, 1);
  const [container] = spec.containers;
  assert.match(container.image, /@sha256:[0-9a-f]{64}$/);
  assert.deepEqual(container.securityContext.capabilities, { drop: ["ALL"] });
  assert.equal(container.securityContext.allowPrivilegeEscalation, false);
  assert.equal(container.securityContext.readOnlyRootFilesystem, true);
  for (const type of ["requests", "limits"]) {
    for (const key of ["cpu", "memory", "ephemeral-storage"]) {
      assert.ok(container.resources[type][key]);
    }
  }
}

const policy = guard.CiliumNetworkPolicy.spec;
assert.deepEqual(policy.endpointSelector, {});
assert.deepEqual(policy.ingress, [
  { fromEntities: ["host"], toPorts: [{ ports: [{ port: "2000", protocol: "TCP" }] }] },
]);
assert.deepEqual(policy.egressDeny, [{ toEntities: ["host", "remote-node", "kube-apiserver"] }]);
assert.equal(policy.egress.length, 2);
const [dns, internet] = policy.egress;
assert.deepEqual(dns.toEndpoints, [
  { matchLabels: { "k8s:io.kubernetes.pod.namespace": "kube-system", "k8s:k8s-app": "kube-dns" } },
]);
assert.deepEqual(dns.toPorts, [
  {
    ports: [
      { port: "53", protocol: "UDP" },
      { port: "53", protocol: "TCP" },
    ],
  },
]);
assert.deepEqual(Object.keys(internet), ["toCIDRSet"]);
assert.deepEqual(
  internet.toCIDRSet.map((rule) => rule.cidr),
  ["0.0.0.0/0", "2000::/3"],
);

function network(cidr) {
  const [address, bits] = cidr.split("/");
  const list = new BlockList();
  list.addSubnet(address, Number(bits), address.includes(":") ? "ipv6" : "ipv4");
  return (ip) => list.check(ip, ip.includes(":") ? "ipv6" : "ipv4");
}
function allows(ip) {
  return internet.toCIDRSet.some(
    (rule) => network(rule.cidr)(ip) && !rule.except.some((cidr) => network(cidr)(ip)),
  );
}
for (const ip of ["1.1.1.1", "198.41.192.1", "2606:4700:4700::1111"]) assert.ok(allows(ip));
for (const ip of [
  "10.0.0.1",
  "10.96.0.1",
  "10.244.0.1",
  "100.96.0.1",
  "127.0.0.1",
  "169.254.169.254",
  "172.16.0.1",
  "192.168.0.1",
  "224.0.0.1",
  "::1",
  "fe80::1",
  "fc00:db8:10::1",
  "fc00:db8:20::1",
  "2603:c023:1f:8900::1",
  "2603:c023:1f:89ff::1",
])
  assert.ok(!allows(ip));
