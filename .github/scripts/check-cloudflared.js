// Validate the application tunnel without a cluster or private key.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { assertInactive } from "./check-inactive.js";

const root = "kubernetes/clusters/nebus";
const dir = "kubernetes/cloudflared";
const name = "cloudflared";
const load = async (path) => Bun.YAML.parse(await Bun.file(path).text());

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
const link = await load(`${root}/cloudflared.yaml`);
assert.equal(link.spec.path, `./${dir}`);
assert.deepEqual(link.spec.dependsOn, [{ name: "isolation" }]);
if (Secret) {
  assert.equal(Secret.metadata.name, "cloudflared-token");
  assert.ok(Secret.sops && Secret.data.token.startsWith("ENC["));
}
assertInactive(dir, objects, () => {}, Secret && link);

const { replicas, selector, template } = Deployment.spec;
const labels = selector.matchLabels;
assert.equal(replicas, 2);
assert.deepEqual(PodDisruptionBudget.spec.selector.matchLabels, labels);
assert.equal(PodDisruptionBudget.spec.maxUnavailable, 1);
const pod = template.spec;
const [term] = pod.affinity.podAntiAffinity.requiredDuringSchedulingIgnoredDuringExecution;
assert.equal(term.topologyKey, "kubernetes.io/hostname");
assert.deepEqual(term.labelSelector.matchLabels, labels);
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
assert.deepEqual(policy.ingress, [
  { fromEntities: ["host"], toPorts: [{ ports: [{ port: "2000", protocol: "TCP" }] }] },
]);
for (const rule of policy.egress) {
  assert.ok(rule.toPorts?.length);
  assert.ok(rule.toEndpoints || rule.toCIDRSet);
  for (const target of rule.toEndpoints ?? []) {
    assert.ok(target.matchLabels["k8s:io.kubernetes.pod.namespace"]);
  }
}
