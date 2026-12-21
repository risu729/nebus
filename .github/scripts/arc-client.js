import { isIPv4 } from "node:net";

const enforce = "pod-security.kubernetes.io/enforce";
const group = "rbac.authorization.k8s.io";
const mountPath = "/var/run/secrets/kubernetes.io/serviceaccount";
const fixture = Bun.file(new URL("../isolation/probe.yaml", import.meta.url));
const image = Bun.YAML.parse(await fixture.text()).spec.containers[0].image;

// No identifiers or addresses in diagnostics, including on rejected input.
function check(valid) {
  if (!valid) throw new Error("Invalid ARC metrics client input.");
}

export function namespaceFor(runID) {
  check(typeof runID === "string" && /^[0-9]{1,51}$/.test(runID));
  return {
    apiVersion: "v1",
    kind: "Namespace",
    metadata: { name: "arc-metrics-" + runID, labels: { [enforce]: "restricted" } },
  };
}

export function resources(namespace) {
  const { name, uid, labels, deletionTimestamp } = namespace.metadata;
  check(namespace.apiVersion === "v1" && namespace.kind === "Namespace");
  check(typeof name === "string" && /^arc-metrics-[0-9]{1,51}$/.test(name));
  check(typeof uid === "string" && uid && !deletionTimestamp && labels?.[enforce] === "restricted");
  check(/^python:[^@]+@sha256:[a-f0-9]{64}$/.test(image));
  const owner = { apiVersion: "v1", kind: "Namespace", name, uid };
  const metrics = { name: "metrics", namespace: name };
  const requests = { cpu: "20m", memory: "64Mi", "ephemeral-storage": "4Mi" };
  const limits = { cpu: "500m", memory: "256Mi", "ephemeral-storage": "16Mi" };
  const hard = { pods: "1" };
  for (const field of Object.keys(requests)) {
    hard["requests." + field] = requests[field];
    hard["limits." + field] = limits[field];
  }

  return [
    {
      apiVersion: "v1",
      kind: "ServiceAccount",
      metadata: metrics,
      automountServiceAccountToken: false,
    },
    // Non-resource URLs require a cluster binding. Tie both objects to the
    // exact Namespace UID so deleting the run also collects its grants.
    {
      apiVersion: group + "/v1",
      kind: "ClusterRole",
      metadata: { name, ownerReferences: [owner] },
      rules: [{ nonResourceURLs: ["/metrics"], verbs: ["get"] }],
    },
    {
      apiVersion: group + "/v1",
      kind: "ClusterRoleBinding",
      metadata: { name, ownerReferences: [owner] },
      roleRef: { apiGroup: group, kind: "ClusterRole", name },
      subjects: [{ kind: "ServiceAccount", ...metrics }],
    },
    { apiVersion: "v1", kind: "ResourceQuota", metadata: metrics, spec: { hard } },
    {
      apiVersion: "cilium.io/v2",
      kind: "CiliumNetworkPolicy",
      metadata: metrics,
      spec: {
        endpointSelector: {},
        ingressDeny: [{ fromEntities: ["all"] }],
        // Direct API endpoints need neither DNS nor the Service port.
        egress: [
          {
            toEntities: ["kube-apiserver"],
            toPorts: [{ ports: [{ port: "6443", protocol: "TCP" }] }],
          },
        ],
      },
    },
    {
      apiVersion: "v1",
      kind: "Pod",
      metadata: { name: "client", namespace: name },
      spec: {
        serviceAccountName: "metrics",
        automountServiceAccountToken: false,
        enableServiceLinks: false,
        restartPolicy: "Never",
        activeDeadlineSeconds: 540,
        terminationGracePeriodSeconds: 1,
        securityContext: {
          runAsNonRoot: true,
          runAsUser: 65534,
          runAsGroup: 65534,
          seccompProfile: { type: "RuntimeDefault" },
        },
        containers: [
          {
            name: "check",
            image,
            command: ["/usr/local/bin/python", "-I", "-B", "-c", "import time; time.sleep(540)"],
            resources: { requests, limits },
            securityContext: {
              readOnlyRootFilesystem: true,
              allowPrivilegeEscalation: false,
              capabilities: { drop: ["ALL"] },
            },
            volumeMounts: [{ name: "api", mountPath, readOnly: true }],
          },
        ],
        volumes: [
          {
            name: "api",
            projected: {
              sources: [
                { serviceAccountToken: { expirationSeconds: 600, path: "token" } },
                {
                  configMap: {
                    name: "kube-root-ca.crt",
                    items: [{ key: "ca.crt", path: "ca.crt" }],
                  },
                },
              ],
            },
          },
        ],
      },
    },
  ];
}

// Match ready Service endpoints to Ready nodes in the OCI subnet before
// sending a bound token. Node order and EndpointSlice order are independent.
export function apiAddresses(nodes, slices) {
  check(Array.isArray(nodes) && nodes.length === 3 && Array.isArray(slices));
  const hosts = new Map();
  for (const { metadata, status } of nodes) {
    check(typeof metadata.name === "string" && metadata.name && !hosts.has(metadata.name));
    check(!metadata.deletionTimestamp);
    check(status.conditions.some((c) => c.type === "Ready" && c.status === "True"));
    const ips = status.addresses.filter((a) => a.type === "InternalIP" && isIPv4(a.address));
    check(ips.length === 1);
    const ip = ips[0].address;
    check(ip.startsWith("10.0.0.") && ip !== "10.0.0.0" && ip !== "10.0.0.255");
    hosts.set(metadata.name, ip);
  }
  const expected = new Set(hosts.values());
  check(expected.size === 3);
  for (const slice of slices) {
    if (slice.addressType === "IPv6") continue;
    check(slice.addressType === "IPv4");
    if (slice.kind != null) check(slice.kind === "EndpointSlice");
    if (slice.apiVersion != null) check(slice.apiVersion === "discovery.k8s.io/v1");
    const { metadata, ports, endpoints } = slice;
    check(metadata.namespace === "default" && !metadata.deletionTimestamp);
    check(metadata.labels?.["kubernetes.io/service-name"] === "kubernetes");
    check(Array.isArray(ports) && ports.length === 1 && ports[0].name === "https");
    check(ports[0].protocol === "TCP" && ports[0].port === 6443);
    check(ports[0].appProtocol == null || ports[0].appProtocol === "https");
    check(Array.isArray(endpoints));
    for (const endpoint of endpoints) {
      const { addresses, conditions, nodeName } = endpoint;
      check(conditions?.ready === true && !conditions.terminating && conditions.serving !== false);
      check(Array.isArray(addresses) && addresses.length === 1 && expected.delete(addresses[0]));
      if (nodeName != null) check(hosts.get(nodeName) === addresses[0]);
    }
  }
  check(expected.size === 0);
  return [...hosts.keys()].sort().map((name) => hosts.get(name));
}
