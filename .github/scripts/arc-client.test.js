import { expect, test } from "bun:test";
import { apiAddresses, namespaceFor, resources } from "./arc-client.js";

const namespace = namespaceFor("731");
namespace.metadata.uid = "test-uid";
const { name, uid } = namespace.metadata;
const [account, role, binding, quota, policy, pod] = resources(namespace);

test("require a numeric run ID and a newly created Restricted namespace", () => {
  expect(namespaceFor("731")).toEqual({
    apiVersion: "v1",
    kind: "Namespace",
    metadata: {
      name: "arc-metrics-731",
      labels: { "pod-security.kubernetes.io/enforce": "restricted" },
    },
  });
  for (const id of [
    undefined,
    null,
    true,
    123,
    ["1"],
    "",
    "a",
    "1-2",
    " 1",
    "1\n",
    "1".repeat(52),
  ]) {
    expect(() => namespaceFor(id)).toThrow();
  }
  expect(() => resources(namespaceFor("731"))).toThrow();
  for (const change of [
    { name: "arc-runners" },
    { uid: "" },
    { labels: {} },
    { deletionTimestamp: "now" },
  ]) {
    const metadata = { ...namespace.metadata, ...change };
    expect(() => resources({ ...namespace, metadata })).toThrow();
  }
});

test("only the run's metrics account receives GET /metrics, owned by the namespace UID", () => {
  const owner = { apiVersion: "v1", kind: "Namespace", name, uid };
  const group = "rbac.authorization.k8s.io";
  expect(resources(namespace).map((item) => item.kind)).toEqual([
    "ServiceAccount",
    "ClusterRole",
    "ClusterRoleBinding",
    "ResourceQuota",
    "CiliumNetworkPolicy",
    "Pod",
  ]);
  expect(account).toEqual({
    apiVersion: "v1",
    kind: "ServiceAccount",
    metadata: { name: "metrics", namespace: name },
    automountServiceAccountToken: false,
  });
  expect(role).toEqual({
    apiVersion: group + "/v1",
    kind: "ClusterRole",
    metadata: { name, ownerReferences: [owner] },
    rules: [{ nonResourceURLs: ["/metrics"], verbs: ["get"] }],
  });
  expect(binding).toEqual({
    apiVersion: group + "/v1",
    kind: "ClusterRoleBinding",
    metadata: { name, ownerReferences: [owner] },
    roleRef: { apiGroup: group, kind: "ClusterRole", name },
    subjects: [{ kind: "ServiceAccount", name: "metrics", namespace: name }],
  });
});

test("only control plane HTTPS egress, no inbound access and quota for one client", () => {
  expect(policy).toEqual({
    apiVersion: "cilium.io/v2",
    kind: "CiliumNetworkPolicy",
    metadata: { name: "metrics", namespace: name },
    spec: {
      endpointSelector: {},
      ingressDeny: [{ fromEntities: ["all"] }],
      egress: [
        {
          toEntities: ["kube-apiserver"],
          toPorts: [{ ports: [{ port: "6443", protocol: "TCP" }] }],
        },
      ],
    },
  });
  expect(quota.metadata.namespace).toBe(name);
  expect(quota.spec.hard.pods).toBe("1");
  const { requests, limits } = pod.spec.containers[0].resources;
  expect(requests).toEqual({ cpu: "20m", memory: "64Mi", "ephemeral-storage": "4Mi" });
  expect(limits).toEqual({ cpu: "500m", memory: "256Mi", "ephemeral-storage": "16Mi" });
  for (const key of Object.keys(requests)) {
    expect(quota.spec.hard["requests." + key]).toBe(requests[key]);
    expect(quota.spec.hard["limits." + key]).toBe(limits[key]);
  }
});

test("a single Restricted client mounts only the bound token and root CA", async () => {
  const { spec } = pod;
  expect(pod.metadata).toEqual({ name: "client", namespace: name });
  expect(spec).toMatchObject({
    serviceAccountName: "metrics",
    automountServiceAccountToken: false,
    enableServiceLinks: false,
    restartPolicy: "Never",
    activeDeadlineSeconds: 540,
    securityContext: {
      runAsNonRoot: true,
      runAsUser: 65534,
      runAsGroup: 65534,
      seccompProfile: { type: "RuntimeDefault" },
    },
  });
  for (const key of [
    "hostNetwork",
    "hostPID",
    "hostIPC",
    "initContainers",
    "ephemeralContainers",
  ]) {
    expect(spec).not.toHaveProperty(key);
  }
  const probe = Bun.YAML.parse(await Bun.file(".github/isolation/probe.yaml").text());
  const [client] = spec.containers;
  expect(spec.containers).toHaveLength(1);
  expect(client.name).toBe("check");
  expect(client.image).toEqual(probe.spec.containers[0].image);
  expect(client.command).toEqual([
    "/usr/local/bin/python",
    "-I",
    "-B",
    "-c",
    "import time; time.sleep(540)",
  ]);
  expect(client.securityContext).toEqual({
    allowPrivilegeEscalation: false,
    readOnlyRootFilesystem: true,
    capabilities: { drop: ["ALL"] },
  });
  expect(client.volumeMounts).toEqual([
    { name: "api", mountPath: "/var/run/secrets/kubernetes.io/serviceaccount", readOnly: true },
  ]);
  expect(spec.volumes).toEqual([
    {
      name: "api",
      projected: {
        sources: [
          { serviceAccountToken: { expirationSeconds: 600, path: "token" } },
          { configMap: { name: "kube-root-ca.crt", items: [{ key: "ca.crt", path: "ca.crt" }] } },
        ],
      },
    },
  ]);
});

const ips = ["10.0.0.12", "10.0.0.3", "10.0.0.254"];
const nodes = ips.map((address, i) => ({
  metadata: { name: "node-" + i },
  status: {
    conditions: [{ type: "Ready", status: "True" }],
    addresses: [
      { address, type: "InternalIP" },
      { address: "2001:db8::" + i, type: "InternalIP" },
    ],
  },
}));
const slice = {
  apiVersion: "discovery.k8s.io/v1",
  kind: "EndpointSlice",
  metadata: { namespace: "default", labels: { "kubernetes.io/service-name": "kubernetes" } },
  addressType: "IPv4",
  ports: [{ name: "https", protocol: "TCP", port: 6443 }],
  endpoints: ips.map((ip) => ({ addresses: [ip], conditions: { ready: true } })),
};

test("match three Ready control planes across unordered dual-stack slices", () => {
  const slices = [
    { ...slice, endpoints: slice.endpoints.slice(1).reverse() },
    { ...slice, addressType: "IPv6", endpoints: [{ addresses: ["2001:db8::1"] }] },
    { ...slice, endpoints: [{ ...slice.endpoints[0], nodeName: "node-0" }] },
  ];
  expect(apiAddresses(nodes.toReversed(), slices)).toEqual(ips);
});

test("reject stale or ambiguous endpoint ownership and non-HTTPS ports", () => {
  for (const change of [
    (n) => n.pop(),
    (n) => (n[0].metadata.name = n[1].metadata.name),
    (n) => (n[0].metadata.deletionTimestamp = "now"),
    (n) => (n[0].status.conditions[0].status = "False"),
    (n) => (n[0].status.addresses[0].type = "ExternalIP"),
    (n) => n[0].status.addresses.push({ address: "10.0.0.90", type: "InternalIP" }),
    (n) => (n[0].status.addresses[0].address = ips[1]),
    (_, s) => (s.metadata.namespace = "other"),
    (_, s) => (s.metadata.labels = {}),
    (_, s) => (s.metadata.deletionTimestamp = "now"),
    (_, s) => (s.addressType = "FQDN"),
    (_, s) => (s.kind = "Endpoints"),
    (_, s) => (s.apiVersion = "discovery.k8s.io/v1beta1"),
    (_, s) => (s.ports[0].name = "other"),
    (_, s) => (s.ports[0].appProtocol = "http"),
    (_, s) => (s.ports[0].port = 443),
    (_, s) => (s.ports[0].protocol = "UDP"),
    (_, s) => s.ports.push(s.ports[0]),
    (_, s) => s.endpoints.pop(),
    (_, s) => s.endpoints.push(s.endpoints[0]),
    (_, s) => (s.endpoints[0].conditions = {}),
    (_, s) => (s.endpoints[0].conditions.terminating = true),
    (_, s) => (s.endpoints[0].conditions.serving = false),
    (_, s) => (s.endpoints[0].nodeName = "node-1"),
    (_, s) => (s.endpoints[0].addresses = ["10.0.0.11"]),
    (_, s) => s.endpoints[0].addresses.push(ips[1]),
  ]) {
    const [hosts, current] = structuredClone([nodes, slice]);
    change(hosts, current);
    expect(() => apiAddresses(hosts, [current])).toThrow("Invalid ARC metrics client input");
  }
});

test("even matching addresses must be usable IPv4 hosts in the controller subnet", () => {
  for (const ip of [
    "10.0.0.0",
    "10.0.0.255",
    "10.0.0.256",
    "10.0.0.01",
    "10.0.1.1",
    "172.16.0.1",
    "192.168.1.1",
    "127.0.0.1",
    "169.254.169.254",
    "192.0.2.3",
    "2001:db8::1",
    "10.0.0.12:1234",
    "example.invalid",
  ]) {
    const [hosts, current] = structuredClone([nodes, slice]);
    hosts[0].status.addresses[0].address = ip;
    current.endpoints[0].addresses[0] = ip;
    expect(() => apiAddresses(hosts, [current])).toThrow("Invalid ARC metrics client input");
  }
});
