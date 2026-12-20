// Render the inactive bases without a kubeconfig or a cluster.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { assertInactive } from "./check-inactive.js";

const root = "kubernetes/gateway";
const overlay = Bun.YAML.parse(await Bun.file(`${root}/cilium-values.yaml`).text());
assert.deepEqual(overlay, {
  cilium: { gatewayAPI: { enabled: true, secretsNamespace: { sync: false } } },
});

function render(base, kinds) {
  const yaml = execFileSync("kubectl", ["kustomize", `${root}/${base}`], { encoding: "utf8" });
  const objects = Bun.YAML.parse(yaml);
  assert.deepEqual(objects.map((item) => item.kind).sort(), kinds.sort());
  return Object.fromEntries(objects.map((item) => [item.kind, item]));
}

const guard = render("guard", [
  "Namespace",
  "ResourceQuota",
  "CiliumClusterwideNetworkPolicy",
  "CiliumNetworkPolicy",
]);
const ns = guard.Namespace.metadata.name;
assert.equal(guard.Namespace.metadata.labels["pod-security.kubernetes.io/enforce"], "restricted");
const probe = render("probe", [
  "CiliumLoadBalancerIPPool",
  "CiliumGatewayClassConfig",
  "GatewayClass",
  "Gateway",
  "HTTPRoute",
  "Service",
  "ConfigMap",
  "Deployment",
]);
const objects = [...Object.values(guard), ...Object.values(probe)];
for (const object of objects) {
  const global = [
    "Namespace",
    "GatewayClass",
    "CiliumLoadBalancerIPPool",
    "CiliumClusterwideNetworkPolicy",
  ];
  assert.equal(object.metadata.namespace, global.includes(object.kind) ? undefined : ns);
}

const live = Bun.YAML.parse(await Bun.file("omni/cilium/values.yaml").text());
assert.ok(!live.cilium.gatewayAPI?.enabled, "Keep the Gateway API disabled in Cilium");
assertInactive(root, objects, (item, message) => {
  if (item.kind === "ConfigMap" && item.metadata?.name === "cilium-config") {
    assert.equal(String(item.data?.["enable-gateway-api"] ?? false), "false", message);
  }
});

const gateway = probe.Gateway;
const { parametersRef } = probe.GatewayClass.spec;
assert.equal(gateway.spec.gatewayClassName, probe.GatewayClass.metadata.name);
assert.equal(parametersRef.name, probe.CiliumGatewayClassConfig.metadata.name);
assert.equal(parametersRef.namespace, ns);
assert.equal(probe.CiliumGatewayClassConfig.spec.service.allocateLoadBalancerNodePorts, false);
assert.deepEqual(gateway.spec.infrastructure.annotations, {
  "service.cilium.io/type": "ClusterIP",
});
assert.deepEqual(probe.CiliumLoadBalancerIPPool.spec.serviceSelector, {
  matchLabels: {
    "io.kubernetes.service.namespace": ns,
    "io.kubernetes.service.name": `cilium-gateway-${gateway.metadata.name}`,
  },
});

const [listener] = gateway.spec.listeners;
assert.equal(gateway.spec.listeners.length, 1);
assert.equal(listener.hostname, "probe.invalid");
assert.equal(listener.protocol, "HTTP");
// Omitting namespaces on the listener means Same. No cross-namespace references.
assert.deepEqual(listener.allowedRoutes, { kinds: [{ kind: "HTTPRoute" }] });
assert.deepEqual(probe.HTTPRoute.spec, {
  parentRefs: [{ name: gateway.metadata.name }],
  hostnames: [listener.hostname],
  rules: [
    {
      matches: [{ path: { type: "Exact", value: "/ready" } }],
      backendRefs: [{ name: probe.Service.metadata.name, port: listener.port }],
    },
  ],
});
const pod = probe.Deployment.spec.template;
assert.deepEqual(probe.Service.spec.selector, pod.metadata.labels);
assert.equal(probe.Service.spec.type ?? "ClusterIP", "ClusterIP");
assert.deepEqual(probe.Service.spec.ports, [{ port: listener.port }]);
assert.equal(pod.spec.automountServiceAccountToken, false);
assert.equal(guard.ResourceQuota.spec.hard.pods, "2");
for (const type of ["requests", "limits"]) {
  for (const key of ["cpu", "memory", "ephemeral-storage"]) {
    assert.ok(pod.spec.containers[0].resources[type][key]);
    assert.ok(guard.ResourceQuota.spec.hard[`${type}.${key}`]);
  }
}
assert.equal(pod.spec.hostNetwork ?? false, false);
assert.equal(pod.spec.volumes[0].configMap.name, probe.ConfigMap.metadata.name);

const toPorts = [{ ports: [{ port: String(listener.port), protocol: "TCP" }] }];
const connector = {
  matchLabels: {
    "io.kubernetes.pod.namespace": "cloudflared",
    "io.cilium.k8s.policy.serviceaccount": "cloudflared",
  },
};
assert.deepEqual(guard.CiliumClusterwideNetworkPolicy.spec, {
  endpointSelector: { matchExpressions: [{ key: "reserved:ingress", operator: "Exists" }] },
  ingress: [{ fromEndpoints: [connector], toPorts }],
});
assert.deepEqual(guard.CiliumNetworkPolicy.spec, {
  endpointSelector: {},
  ingress: [{ fromEntities: ["ingress"], toPorts }],
  egressDeny: [{ toEntities: ["all"] }],
});
