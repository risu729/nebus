// Validate the chat bridges without a cluster or private key (docs/matrix.md).
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { assertInactive } from "./check-inactive.js";

const dir = "kubernetes/matrix";
const yaml = execFileSync("kubectl", ["kustomize", dir], { encoding: "utf8" });
const objects = Bun.YAML.parse(yaml);
const find = (kind, name) => {
  const found = objects.filter((o) => o.kind === kind && o.metadata.name === name);
  assert.equal(found.length, 1, `Expected one ${kind} ${name}`);
  return found[0];
};

// Not deployed until the owner approves it.
assertInactive(dir, objects, () => {});
for (const { kind, metadata } of objects) {
  if (kind === "Namespace" || kind.startsWith("ValidatingAdmissionPolicy")) continue;
  assert.equal(metadata.namespace, "matrix");
}
// Pods come only from the two workloads checked below.
const count = (kind) => objects.filter((o) => o.kind === kind).length;
assert.deepEqual([...new Set(objects.map((o) => o.kind))].sort(), [
  "CiliumNetworkPolicy",
  "ConfigMap",
  "Deployment",
  "Namespace",
  "ResourceQuota",
  "Secret",
  "Service",
  "StatefulSet",
  "ValidatingAdmissionPolicy",
  "ValidatingAdmissionPolicyBinding",
]);
assert.deepEqual([count("StatefulSet"), count("Deployment")], [1, 1]);

// Deleting either of these could take the volume with it.
const server = find("StatefulSet", "matrix");
const namespace = find("Namespace", "matrix");
for (const { metadata } of [server, namespace]) {
  assert.equal(metadata.annotations["kustomize.toolkit.fluxcd.io/prune"], "disabled");
}
// The policy takes the place of Pod Security Admission, which has no exception for
// one container. A cluster has to check its expressions.
assert.equal(namespace.metadata.labels["pod-security.kubernetes.io/enforce"], "privileged");
const { failurePolicy, matchConstraints } = find("ValidatingAdmissionPolicy", "matrix").spec;
assert.equal(failurePolicy, "Fail");
assert.deepEqual(matchConstraints.resourceRules, [
  {
    apiGroups: [""],
    apiVersions: ["v1"],
    operations: ["CREATE", "UPDATE"],
    resources: ["pods", "pods/ephemeralcontainers"],
  },
]);
assert.deepEqual(find("ValidatingAdmissionPolicyBinding", "matrix").spec, {
  policyName: "matrix",
  validationActions: ["Deny"],
  matchResources: {
    namespaceSelector: { matchLabels: { "kubernetes.io/metadata.name": "matrix" } },
  },
});

const mcp = find("Deployment", "matrix-mcp");
assert.equal(mcp.spec.strategy.type, "Recreate");
const used = {};
const amount = (value) => {
  const [, number, suffix] = /^(\d+)(m|Mi)?$/.exec(value);
  return Number(number) * (suffix ? 1 : 1000);
};
for (const { spec } of [server, mcp]) {
  assert.equal(spec.replicas, 1);
  assert.deepEqual(spec.template.metadata.labels, spec.selector.matchLabels);
  const pod = spec.template.spec;
  assert.equal(pod.automountServiceAccountToken, false);
  assert.equal(pod.securityContext.runAsNonRoot, true);
  for (const { image, securityContext, envFrom } of [...pod.initContainers, ...pod.containers]) {
    assert.match(image, /@sha256:[0-9a-f]{64}$/);
    assert.equal(securityContext.readOnlyRootFilesystem, true);
    assert.ok(!envFrom?.some((source) => source.secretRef));
  }
  // Kubernetes counts the larger of the init containers and the running pod. An init
  // container that always restarts keeps running beside the later ones.
  for (const type of ["requests", "limits"]) {
    for (const key of ["cpu", "memory", "ephemeral-storage"]) {
      const get = (c) => amount(c.resources[type][key]);
      let kept = 0;
      let highest = 0;
      for (const c of pod.initContainers) {
        highest = Math.max(highest, kept + get(c));
        if (c.restartPolicy === "Always") kept += get(c);
      }
      const running = pod.containers.reduce((sum, c) => sum + get(c), kept);
      const quota = `${type}.${key}`;
      used[quota] = (used[quota] ?? 0) + Math.max(running, highest);
    }
  }
}
const { hard } = find("ResourceQuota", "matrix").spec;
for (const [key, value] of Object.entries(used)) assert.equal(amount(hard[key]), value, key);

// Each user ID sees only its own part. The two with Tuwunel's also share its files.
const pod = server.spec.template.spec;
const user = (c) => c.securityContext.runAsUser ?? pod.securityContext.runAsUser;
const users = Object.fromEntries(pod.containers.map((c) => [c.name, user(c)]));
assert.equal(users.snapshot, users.tuwunel);
assert.equal(new Set(Object.values(users)).size, pod.containers.length - 1);
const folders = Object.fromEntries(
  pod.containers.map((c) => [c.name, c.volumeMounts.find((m) => m.name === "data")]),
);
assert.equal(folders.tuwunel.subPath, "tuwunel");
// Each bridge has its own folder.
const bridges = pod.containers.filter((c) => folders[c.name]?.subPath?.startsWith("bridge"));
assert.ok(bridges.length > 0);
for (const { name } of bridges) assert.equal(folders[name].subPath, `bridge/${name}`);
assert.equal(folders.upload.subPath, "snapshots");
assert.equal(folders.upload.readOnly, true);
assert.equal(folders.proxy, undefined);
assert.equal(folders.snapshot.subPath, undefined);
// Which container reads which Secret, from its environment or a volume.
const secrets = {};
for (const { metadata, spec } of [server, mcp]) {
  const { initContainers, containers, volumes } = spec.template.spec;
  for (const { name, env = [], volumeMounts } of [...initContainers, ...containers]) {
    const mounted = volumeMounts.map((m) => {
      const { secret } = volumes.find((v) => v.name === m.name) ?? {};
      return secret && `${secret.secretName}/${m.subPath ?? secret.items?.[0].key ?? "*"}`;
    });
    const refs = env.map(({ valueFrom }) => valueFrom?.secretKeyRef);
    const read = refs.map((ref) => ref && `${ref.name}/${ref.key}`);
    const all = [...mounted, ...read].filter(Boolean).sort();
    if (all.length) secrets[`${metadata.name}/${name}`] = all;
  }
}
const backup = [
  "backup-key/password",
  "nebus-matrix-backup-write/access-key-id",
  "nebus-matrix-backup-write/secret-access-key",
];
assert.deepEqual(secrets, {
  "matrix/first-start": backup,
  "matrix/account": ["matrix/owner-password", "matrix/registration.yaml"],
  "matrix/tuwunel": ["matrix/registration.yaml"],
  "matrix/slack": [
    "matrix/as-token",
    "matrix/hs-token",
    "nebus-matrix-sign-in/slack-shared-secret",
  ],
  "matrix/proxy": [
    "matrix/as-token",
    "nebus-matrix-report/client-id",
    "nebus-matrix-report/client-secret",
  ],
  "matrix/warp": ["nebus-matrix-warp/mdm.xml"],
  "matrix/upload": backup,
  "matrix-mcp/sign-in": ["matrix/owner-password"],
});
// The others start once the WARP client is connected. It alone has more rights, and
// its folder is not in the backup.
const [warp] = pod.initContainers;
assert.equal(warp.name, "warp");
assert.equal(warp.restartPolicy, "Always");
assert.ok(warp.startupProbe);
assert.deepEqual(warp.securityContext, {
  runAsNonRoot: false,
  runAsUser: 0,
  allowPrivilegeEscalation: false,
  readOnlyRootFilesystem: true,
  capabilities: { drop: ["ALL"], add: ["NET_ADMIN", "NET_RAW"] },
});
assert.equal(warp.volumeMounts.find((m) => m.name === "data").subPath, "warp");
for (const c of [...pod.initContainers.slice(1), ...pod.containers]) {
  assert.deepEqual(c.securityContext.capabilities, { drop: ["ALL"] });
  assert.notEqual(c.securityContext.runAsUser, 0);
  assert.ok(!c.volumeMounts.some((m) => m.name === "tun" || m.subPath?.startsWith("warp")));
}
// At a lower level this container prints the password.
const account = pod.initContainers.find((c) => c.name === "account");
assert.equal(account.env.find((e) => e.name === "TUWUNEL_LOG").value, "error");

// The owner's account must not control the bridge or the server.
const config = objects.find((o) => o.kind === "ConfigMap" && o.data["slack.yaml"]).data;
const tuwunel = Bun.TOML.parse(config["tuwunel.toml"]).global;
const proxy = pod.containers.find((c) => c.name === "proxy");
for (const { name } of bridges) {
  const bridge = Bun.YAML.parse(config[`${name}.yaml`]);
  assert.deepEqual(bridge.bridge.permissions, {
    [`@owner:${tuwunel.server_name}`]: {
      send_events: true,
      commands: false,
      login: true,
      double_puppet: true,
    },
  });
  assert.equal(bridge.homeserver.domain, tuwunel.server_name);
  assert.equal(bridge.homeserver.status_endpoint, `http://localhost:9100/${name}`);
  assert.equal(bridge.provisioning.allow_matrix_auth, false);
  assert.equal(bridge.appservice.hostname, "127.0.0.1");
  // Below this level a bridge logs QR codes and PINs.
  assert.equal(bridge.logging.min_level, "warn");
  // Only the bridge itself can report for its service.
  const token = `${name.toUpperCase()}_AS_TOKEN`;
  assert.ok(proxy.env.some((e) => e.name === token));
  assert.ok(config.Caddyfile.includes(`import report ${name} {$${token}}\n`));
  assert.ok(config.Caddyfile.includes(`import signin ${name} ${bridge.appservice.port}\n`));
}
assert.ok(config.Caddyfile.includes('header Authorization "Bearer {args[1]}"\n'));
// The backup has them all.
const [, copied] = /^BRIDGES = \((.*)\)$/m.exec(config["snapshot.py"]);
assert.deepEqual(
  [...copied.matchAll(/"(\w+)"/g)].map(([, name]) => name).sort(),
  bridges.map(({ name }) => name).sort(),
);
assert.equal(tuwunel.allow_federation, false);
assert.equal(tuwunel.registration.grant_admin_to_first_user, false);
assert.equal(config.RESTORE, "");
assert.equal(config.RCLONE_CONFIG_BACKUP_TYPE, "crypt");
assert.ok(Number(config.KEEP_DAYS) > 7, "The bucket refuses to delete newer files");

// Who may connect, and where the pods may connect to.
const toPorts = (...ports) => [
  { ports: ports.map((port) => ({ port: String(port), protocol: "TCP" })) },
];
const endpoint = (matchLabels) => [{ matchLabels }];
const app = (name) => ({ "app.kubernetes.io/name": name });
const cloudflared = endpoint({
  "k8s:io.kubernetes.pod.namespace": "cloudflared",
  "k8s:app.kubernetes.io/name": "cloudflared",
});
const names = (hosts) =>
  hosts.map((host) => (host.includes("*") ? { matchPattern: host } : { matchName: host }));
const dns = (hosts) => ({
  toEndpoints: endpoint({
    "k8s:io.kubernetes.pod.namespace": "kube-system",
    "k8s:k8s-app": "kube-dns",
  }),
  toPorts: [
    {
      ports: ["UDP", "TCP"].map((protocol) => ({ port: "53", protocol })),
      rules: { dns: names(hosts) },
    },
  ],
});
const web = (hosts) => ({ toFQDNs: names(hosts), toPorts: toPorts(443) });
const value = (containers, name) =>
  containers.flatMap((c) => c.env ?? []).find((e) => e.name === name).value;
const host = (url) => new URL(url).hostname;

assert.equal(count("CiliumNetworkPolicy"), 3);
assert.deepEqual(find("CiliumNetworkPolicy", "default").spec, {
  endpointSelector: {},
  ingress: [{}],
  egress: [{}],
});
const mcpContainers = mcp.spec.template.spec.containers;
const team = host(value(mcpContainers, "ACCESS_TEAM_URL"));
// Names may be looked up, but connections are open only to what the WARP client
// itself needs. A service must not see this cluster's address.
const outside = [
  "slack.com",
  "**.slack.com",
  "**.slack-edge.com",
  host(value(pod.containers, "WORKER_ORIGIN")),
  host(config.RCLONE_CONFIG_R2_ENDPOINT),
  team,
];
const quic = { port: "443", protocol: "UDP" };
assert.deepEqual(find("CiliumNetworkPolicy", "matrix").spec, {
  endpointSelector: { matchLabels: app("matrix") },
  ingress: [
    { fromEntities: ["host"], toPorts: toPorts(8008, 29336) },
    { fromEndpoints: endpoint(app("matrix-mcp")), toPorts: toPorts(8008) },
    { fromEndpoints: cloudflared, toPorts: toPorts(29336) },
  ],
  egress: [
    dns(outside),
    { toCIDR: ["162.159.197.0/24"], toPorts: [{ ports: [quic, ...toPorts(443)[0].ports] }] },
    { toCIDR: ["162.159.137.105/32", "162.159.138.105/32"], toPorts: toPorts(443) },
    { ...web([team]), toPorts: [{ ...toPorts(443)[0], serverNames: [team] }] },
  ],
});
assert.deepEqual(find("CiliumNetworkPolicy", "matrix-mcp").spec, {
  endpointSelector: { matchLabels: app("matrix-mcp") },
  ingress: [
    { fromEntities: ["host"], toPorts: toPorts(8000) },
    { fromEndpoints: cloudflared, toPorts: toPorts(8000) },
  ],
  egress: [
    dns(["matrix.matrix.svc.cluster.local", team]),
    { toEndpoints: endpoint(app("matrix")), toPorts: toPorts(8008) },
    web([team]),
  ],
});
assert.deepEqual(server.spec.template.metadata.labels, app("matrix"));
assert.deepEqual(mcp.spec.template.metadata.labels, app("matrix-mcp"));
