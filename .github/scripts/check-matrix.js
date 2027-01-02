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

const link = Bun.YAML.parse(await Bun.file("kubernetes/clusters/nebus/matrix.yaml").text());
assert.equal(link.spec.path, `./${dir}`);
assert.deepEqual(link.spec.dependsOn, [{ name: "isolation" }]);
assert.equal(link.spec.deletionPolicy, "Orphan");
assertInactive(dir, objects, () => {}, link);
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
assert.equal(folders.snapshot.subPath, undefined);
// Which container reads which Secret, from its environment or a volume.
const secrets = {};
for (const { metadata, spec } of [server, mcp]) {
  const { initContainers, containers, volumes } = spec.template.spec;
  for (const { name, env = [], volumeMounts } of [...initContainers, ...containers]) {
    const mounted = volumeMounts.flatMap((m) => {
      const { secret } = volumes.find((v) => v.name === m.name) ?? {};
      const keys = m.subPath ? [m.subPath] : (secret?.items?.map((item) => item.key) ?? ["*"]);
      return secret ? keys.map((key) => `${secret.secretName}/${key}`) : [];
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
  "matrix/account": [
    "matrix-line/registration.yaml",
    "matrix-linkedin/registration.yaml",
    "matrix/owner-password",
    "matrix/registration.yaml",
  ],
  "matrix/tuwunel": [
    "matrix-line/registration.yaml",
    "matrix-linkedin/registration.yaml",
    "matrix/registration.yaml",
  ],
  "matrix/slack": [
    "matrix/as-token",
    "matrix/hs-token",
    "nebus-matrix-sign-in/slack-shared-secret",
  ],
  "matrix/linkedin": [
    "matrix-linkedin/as-token",
    "matrix-linkedin/hs-token",
    "nebus-matrix-sign-in-linkedin/linkedin-shared-secret",
  ],
  "matrix/line": [
    "matrix-line/as-token",
    "matrix-line/hs-token",
    "nebus-matrix-sign-in-line/line-shared-secret",
  ],
  "matrix/push-filter": ["matrix-line/as-token", "matrix-linkedin/as-token", "matrix/as-token"],
  "matrix/warp": ["nebus-matrix-warp/mdm.xml"],
  "matrix/upload": backup,
  "matrix-mcp/sign-in": ["matrix/owner-password", "matrix/push-key"],
});
// A pod does not start without one of them.
for (const reference of Object.values(secrets).flat()) {
  const [name, key] = reference.split("/");
  const secret = find("Secret", name);
  assert.ok(secret.sops && (secret.data ?? secret.stringData)[key].startsWith("ENC["), reference);
}
// The others start once the WARP client is connected. It alone has more rights, and
// its folder is not in the backup.
const [resolvConf, warp] = pod.initContainers;
assert.deepEqual([resolvConf.name, warp.name], ["resolv-conf", "warp"]);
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
for (const c of [...pod.initContainers.filter((c) => c !== warp), ...pod.containers]) {
  assert.deepEqual(c.securityContext.capabilities, { drop: ["ALL"] });
  assert.notEqual(c.securityContext.runAsUser, 0);
  assert.ok(!c.volumeMounts.some((m) => m.name === "tun" || m.subPath === "warp"));
}
// Every container asks the WARP client for names, which alone asks the cluster.
assert.equal(pod.dnsPolicy, "None");
assert.deepEqual(pod.dnsConfig, { nameservers: ["127.0.2.2", "127.0.2.3"] });
const resolvers = [...pod.initContainers, ...pod.containers].filter((c) =>
  c.volumeMounts.some((m) => m.mountPath.startsWith("/etc")),
);
assert.deepEqual(
  resolvers.map((c) => c.name),
  ["warp"],
);
// At a lower level this container prints the password.
const account = pod.initContainers.find((c) => c.name === "account");
assert.equal(account.env.find((e) => e.name === "TUWUNEL_LOG").value, "error");

// The owner's account must not control the bridge or the server.
const config = objects.find((o) => o.kind === "ConfigMap" && o.data["slack.yaml"]).data;
const tuwunel = Bun.TOML.parse(config["tuwunel.toml"]).global;
const ports = [];
const reports = new Set();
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
  const report = new URL(bridge.homeserver.status_endpoint);
  assert.equal(report.protocol, "https:");
  assert.equal(report.pathname, `/report/${name}`);
  reports.add(report.hostname);
  assert.equal(bridge.provisioning.allow_matrix_auth, false);
  // The sign-in Worker connects to this port. The policy below limits the paths.
  assert.equal(bridge.appservice.hostname, "0.0.0.0");
  ports.push(bridge.appservice.port);
  // Below this level a bridge logs QR codes and PINs.
  assert.equal(bridge.logging.min_level, "warn");
}
assert.equal(reports.size, 1, "One Worker takes all reports");
// The sign-in Worker uses only this way. With the other one, the bridge stores a password
// without encryption.
assert.equal(Bun.YAML.parse(config["line.yaml"]).network.qr_login, true);
assert.equal(new Set(ports).size, bridges.length, "Each bridge needs a port of its own");
assert.deepEqual(
  find("Service", "matrix").spec.ports.map(({ port }) => port),
  [8008, ...ports],
);
// The backup has them all.
const [, copied] = /^BRIDGES = \((.*)\)$/m.exec(config["snapshot.py"]);
assert.deepEqual(
  [...copied.matchAll(/"(\w+)"/g)].map(([, name]) => name).sort(),
  bridges.map(({ name }) => name).sort(),
);
assert.equal(tuwunel.allow_federation, false);
// Nobody can delete a message, so what is unsent in a service stays.
assert.deepEqual(tuwunel.rooms.redaction, { disable_local: true });
assert.equal(tuwunel.registration.grant_admin_to_first_user, false);
assert.equal(config.RESTORE, "");
assert.equal(config.RCLONE_CONFIG_BACKUP_TYPE, "crypt");
assert.ok(Number(config.KEEP_DAYS) > 3, "The bucket refuses to delete newer files");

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

// Tuwunel tells only the filter, which passes the new messages on.
const filter = pod.containers.filter(({ name }) => name === "push-filter");
const [, filterPort] = /^ADDRESS = \("127\.0\.0\.1", (\d+)\)$/m.exec(config["filter_pushes.py"]);
assert.equal(
  value(mcp.spec.template.spec.initContainers, "PUSH_URL"),
  `http://127.0.0.1:${filterPort}/_matrix/push/v1/notify`,
);
assert.match(value(filter, "PUSH_TARGET"), /^https:\/\/[^/]+\/.*\/_matrix\/push\/v1\/notify$/);
// It reads an event with the token of the bridge that sent it.
assert.deepEqual(
  filter[0].volumeMounts.filter((m) => m.subPath === "as-token").map((m) => m.mountPath),
  bridges.map(({ name }) => `/tokens/${name}/as-token`),
);
// Tuwunel's default without 127.0.0.0/8.
assert.deepEqual(tuwunel.network.http.ip_range_denylist, [
  "0.0.0.0/8",
  "10.0.0.0/8",
  "100.64.0.0/10",
  "169.254.0.0/16",
  "172.16.0.0/12",
  "192.0.0.0/24",
  "192.0.2.0/24",
  "192.88.99.0/24",
  "192.168.0.0/16",
  "198.18.0.0/15",
  "198.51.100.0/24",
  "203.0.113.0/24",
  "224.0.0.0/4",
  "::/128",
  "::1/128",
  "2001:db8::/32",
  "fc00::/7",
  "fe80::/10",
  "fec0::/10",
  "ff00::/8",
]);
// A misspelled name would not pause anything.
const paused = value(mcp.spec.template.spec.initContainers, "PUSH_PAUSED").split(" ");
assert.ok(paused.every((name) => !name || bridges.some((bridge) => bridge.name === name)));

assert.equal(count("CiliumNetworkPolicy"), 3);
assert.deepEqual(find("CiliumNetworkPolicy", "default").spec, {
  endpointSelector: {},
  ingress: [{}],
  egress: [{}],
});
const mcpContainers = mcp.spec.template.spec.containers;
const team = host(value(mcpContainers, "ACCESS_TEAM_URL"));
// Open only to what the WARP client itself needs, and to R2. A service must not see
// this cluster's address.
const byName = (name) => [{ ...toPorts(443)[0], serverNames: [name] }];
const api = "/_matrix/provision/v3/login";
const signIn = ["(start|cancel)/[^/?]+([?].*)?", "step/[^/?]+/[^/?]+/[^/?]+([?].*)?"];
const quic = { port: "443", protocol: "UDP" };
assert.deepEqual(find("CiliumNetworkPolicy", "matrix").spec, {
  endpointSelector: { matchLabels: app("matrix") },
  ingress: [
    { fromEntities: ["host"], toPorts: toPorts(8008) },
    { fromEndpoints: endpoint(app("matrix-mcp")), toPorts: toPorts(8008) },
    {
      fromEndpoints: cloudflared,
      toPorts: [
        {
          ...toPorts(...ports)[0],
          rules: { http: signIn.map((path) => ({ method: "POST", path: `${api}/${path}` })) },
        },
      ],
    },
  ],
  egress: [
    dns([team]),
    { toCIDR: ["162.159.197.0/24"], toPorts: [{ ports: [quic, ...toPorts(443)[0].ports] }] },
    { toCIDR: ["162.159.137.105/32", "162.159.138.105/32"], toPorts: toPorts(443) },
    { ...web([team]), toPorts: byName(team) },
    { toEntities: ["world"], toPorts: byName(host(config.RCLONE_CONFIG_R2_ENDPOINT)) },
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
// Workers VPC reaches a bridge only if the other end is open as well.
const { spec: connector } = Bun.YAML.parse(
  await Bun.file("kubernetes/cloudflared/policy.yaml").text(),
);
const reached = (name) =>
  connector.egress.filter(
    ({ toEndpoints: [to] = [] }) =>
      to?.matchLabels["k8s:io.kubernetes.pod.namespace"] === "matrix" &&
      to.matchLabels["k8s:app.kubernetes.io/name"] === name,
  );
assert.deepEqual(
  reached("matrix").map((rule) => rule.toPorts),
  [toPorts(...ports)],
);
assert.deepEqual(
  reached("matrix-mcp").map((rule) => rule.toPorts),
  [toPorts(8000)],
);
assert.deepEqual(server.spec.template.metadata.labels, app("matrix"));
assert.deepEqual(mcp.spec.template.metadata.labels, app("matrix-mcp"));
