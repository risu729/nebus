// Validate the application tunnel and the exit without a cluster or private key.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { BlockList } from "node:net";
import { assertInactive } from "./check-inactive.js";

const root = "kubernetes/clusters/nebus";
const load = async (path) => Bun.YAML.parse(await Bun.file(path).text());

const family = (ip) => (ip.includes(":") ? "ipv6" : "ipv4");
const contains = (cidr, ip) => {
  const [address, bits] = cidr.split("/");
  const list = new BlockList();
  list.addSubnet(address, Number(bits), family(address));
  return list.check(ip, family(ip));
};

// `dir` holds one connector and its namespace. `link` names its Flux
// Kustomization, and `ports` limits what it may reach on the internet.
async function check({ dir, link: file, namespace: name, replicas, ports }) {
  const yaml = execFileSync("kubectl", ["kustomize", dir], { encoding: "utf8" });
  const objects = [Bun.YAML.parse(yaml)].flat();
  const byKind = Object.fromEntries(objects.map((item) => [item.kind, item]));
  assert.equal(Object.keys(byKind).length, objects.length);
  for (const item of objects) {
    if (item.kind !== "Namespace") assert.equal(item.metadata.namespace, name);
  }
  const { CiliumNetworkPolicy, Deployment, Namespace, PodDisruptionBudget, ResourceQuota, Secret } =
    byKind;
  assert.equal(Namespace.metadata.name, name);
  assert.equal(Namespace.metadata.labels["pod-security.kubernetes.io/enforce"], "restricted");

  // The connector fails without its token, so both go live together.
  const link = await load(`${root}/${file}.yaml`);
  assert.equal(link.spec.path, `./${dir}`);
  assert.deepEqual(link.spec.dependsOn, [{ name: "isolation" }]);
  if (Secret) {
    assert.equal(Secret.metadata.name, "cloudflared-token");
    assert.ok(Secret.sops && Secret.data.token.startsWith("ENC["));
  }
  assertInactive(dir, objects, () => {}, Secret && link);

  const { selector, strategy, template } = Deployment.spec;
  const labels = selector.matchLabels;
  assert.equal(Deployment.spec.replicas ?? 1, replicas);
  const pod = template.spec;
  if (replicas > 1) {
    assert.deepEqual(PodDisruptionBudget.spec.selector.matchLabels, labels);
    assert.equal(PodDisruptionBudget.spec.maxUnavailable, 1);
    const [term] = pod.affinity.podAntiAffinity.requiredDuringSchedulingIgnoredDuringExecution;
    assert.equal(term.topologyKey, "kubernetes.io/hostname");
    assert.deepEqual(term.labelSelector.matchLabels, labels);
  } else {
    assert.equal(strategy.type, "Recreate");
  }
  assert.equal(pod.automountServiceAccountToken, false);
  assert.equal(pod.volumes[0].secret.secretName, "cloudflared-token");
  const [container] = pod.containers;
  assert.equal(pod.containers.length, 1);
  assert.match(container.image, /:\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/);

  // An update needs room for one more pod under the quota.
  const amount = (value) => Number(/^(\d+)(?:m|Mi)$/.exec(value)[1]);
  const { hard } = ResourceQuota.spec;
  assert.equal(hard.pods, String(replicas + 1));
  for (const type of ["requests", "limits"]) {
    for (const key of ["cpu", "memory", "ephemeral-storage"]) {
      assert.equal(
        amount(hard[`${type}.${key}`]),
        (replicas + 1) * amount(container.resources[type][key]),
      );
    }
  }

  // Only Kubelet may reach the connector. Never open egress to a whole entity.
  const policy = CiliumNetworkPolicy.spec;
  assert.deepEqual(policy.endpointSelector, {});
  assert.equal(policy.enableDefaultDeny, undefined);
  assert.deepEqual(policy.ingress, [
    { fromEntities: ["host"], toPorts: [{ ports: [{ port: "2000", protocol: "TCP" }] }] },
  ]);
  for (const rule of policy.egress) {
    assert.ok(rule.toEndpoints || rule.toCIDRSet);
    assert.ok(rule.toCIDRSet || rule.toPorts?.length);
    for (const target of rule.toEndpoints ?? []) {
      assert.ok(target.matchLabels["k8s:io.kubernetes.pod.namespace"]);
    }
  }
  const [internet, ...others] = policy.egress.filter((rule) => rule.toCIDRSet);
  assert.equal(others.length, 0);
  if (!ports) {
    // Clients choose the address, so they reach whatever the exit may reach.
    assert.deepEqual(policy.egress, [internet]);
    assert.equal(pod.dnsPolicy, "None");
  }
  assert.deepEqual(internet.toPorts, ports && [{ ports }]);
  const allows = (ip) =>
    internet.toCIDRSet.some(
      ({ cidr, except }) => contains(cidr, ip) && !except.some((range) => contains(range, ip)),
    );
  for (const ip of ["1.1.1.1", "198.41.192.1", "2606:4700:a0::1"]) assert.ok(allows(ip), ip);
  for (const ip of [
    "10.0.0.1",
    "100.96.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "192.168.0.1",
    "224.0.0.1",
    "::1",
    "fe80::1",
    "fc00::1",
    // Both ends of the OCI VCN (docs/infrastructure.md#network).
    "2603:c023:1f:8900::1",
    "2603:c023:1f:89ff::1",
  ]) {
    assert.ok(!allows(ip), ip);
  }
}

await check({
  dir: "kubernetes/cloudflared",
  link: "cloudflared",
  namespace: "cloudflared",
  replicas: 2,
  ports: [
    { port: "7844", protocol: "UDP" },
    { port: "7844", protocol: "TCP" },
    { port: "443", protocol: "TCP" },
  ],
});
// One connector keeps the exit on one node. Clients may use every port.
await check({
  dir: "kubernetes/exit",
  link: "exit",
  namespace: "nebus-exit",
  replicas: 1,
});
