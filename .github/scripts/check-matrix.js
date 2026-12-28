// Validate the Slack bridge without a cluster or private key (docs/matrix.md).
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
  if (kind !== "Namespace") assert.equal(metadata.namespace, "matrix");
}

// Deleting either of these could take the volume with it.
const server = find("StatefulSet", "matrix");
const namespace = find("Namespace", "matrix");
for (const { metadata } of [server, namespace]) {
  assert.equal(metadata.annotations["kustomize.toolkit.fluxcd.io/prune"], "disabled");
}
assert.equal(namespace.metadata.labels["pod-security.kubernetes.io/enforce"], "restricted");

const mcp = find("Deployment", "matrix-mcp");
assert.equal(mcp.spec.strategy.type, "Recreate");
const used = {};
const amount = (value) => {
  const [, number, suffix] = /^(\d+)(m|Mi)?$/.exec(value);
  return Number(number) * (suffix ? 1 : 1000);
};
for (const { spec } of [server, mcp]) {
  assert.equal(spec.replicas, 1);
  const pod = spec.template.spec;
  assert.equal(pod.automountServiceAccountToken, false);
  assert.equal(pod.securityContext.runAsNonRoot, true);
  for (const { image, securityContext } of [...pod.initContainers, ...pod.containers]) {
    assert.match(image, /@sha256:[0-9a-f]{64}$/);
    assert.equal(securityContext.readOnlyRootFilesystem, true);
  }
  // Kubernetes counts the larger of the init containers and the running pod.
  for (const type of ["requests", "limits"]) {
    for (const key of ["cpu", "memory", "ephemeral-storage"]) {
      const get = (c) => amount(c.resources[type][key]);
      const running = pod.containers.reduce((sum, c) => sum + get(c), 0);
      const quota = `${type}.${key}`;
      used[quota] = (used[quota] ?? 0) + Math.max(running, ...pod.initContainers.map(get));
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
assert.equal(folders.slack.subPath, "bridge");
assert.equal(folders.upload.subPath, "snapshots");
assert.equal(folders.upload.readOnly, true);
assert.equal(folders.proxy, undefined);
assert.equal(folders.snapshot.subPath, undefined);
// Only the init container of matrix-mcp reads the password.
assert.ok(JSON.stringify(mcp.spec.template.spec.initContainers).includes("/password"));
assert.ok(!JSON.stringify(mcp.spec.template.spec.containers).includes("/password"));

// The owner's account must not control the bridge or the server.
const config = objects.find((o) => o.kind === "ConfigMap" && o.data["slack.yaml"]).data;
const bridge = Bun.YAML.parse(config["slack.yaml"]);
const tuwunel = Bun.TOML.parse(config["tuwunel.toml"]).global;
assert.deepEqual(bridge.bridge.permissions, {
  [`@owner:${tuwunel.server_name}`]: {
    send_events: true,
    commands: false,
    login: true,
    double_puppet: true,
  },
});
assert.equal(bridge.homeserver.domain, tuwunel.server_name);
assert.equal(bridge.provisioning.allow_matrix_auth, false);
assert.equal(bridge.appservice.hostname, "127.0.0.1");
assert.equal(tuwunel.allow_federation, false);
assert.equal(tuwunel.registration.grant_admin_to_first_user, false);
assert.equal(config.RESTORE, "");
assert.ok(Number(config.KEEP_DAYS) > 7, "The bucket refuses to delete newer files");

// Who may connect, and where the pods may connect to.
const ports = (rule) => rule.toPorts?.flatMap((p) => p.ports.map(({ port }) => port));
const names = (list) => list.map((n) => n.matchName ?? n.matchPattern).sort();
const cloudflared = {
  "k8s:io.kubernetes.pod.namespace": "cloudflared",
  "k8s:app.kubernetes.io/name": "cloudflared",
};
const app = (name) => ({ "app.kubernetes.io/name": name });
const origin = (rule) => rule.fromEntities ?? rule.fromEndpoints.map((e) => e.matchLabels);
const policies = {
  matrix: {
    ingress: [
      [["host"], ["8008", "29336"]],
      [[app("matrix-mcp")], ["8008"]],
      [[cloudflared], ["29336"]],
    ],
    hosts: [
      "slack.com",
      "*.slack.com",
      "*.slack-edge.com",
      new URL(pod.containers.find((c) => c.name === "proxy").env[0].value).hostname,
      new URL(config.RCLONE_CONFIG_R2_ENDPOINT).hostname,
    ],
    inside: [],
  },
  "matrix-mcp": {
    ingress: [
      [["host"], ["8000"]],
      [[cloudflared], ["8000"]],
    ],
    hosts: [
      new URL(
        mcp.spec.template.spec.containers[0].env.find((e) => e.name === "ACCESS_TEAM_URL").value,
      ).hostname,
    ],
    inside: ["matrix.matrix.svc.cluster.local"],
  },
};
assert.equal(objects.filter((o) => o.kind === "CiliumNetworkPolicy").length, 2);
for (const [name, { ingress, hosts, inside }] of Object.entries(policies)) {
  const { spec } = find("CiliumNetworkPolicy", name);
  assert.deepEqual(spec.endpointSelector.matchLabels, app(name));
  assert.deepEqual(
    spec.ingress.map((rule) => [origin(rule), ports(rule)]),
    ingress,
  );
  const [dns, ...rest] = spec.egress;
  assert.equal(dns.toEndpoints[0].matchLabels["k8s:k8s-app"], "kube-dns");
  assert.deepEqual(names(dns.toPorts[0].rules.dns), [...hosts, ...inside].sort());
  const web = rest.filter((rule) => rule.toFQDNs);
  assert.equal(web.length, 1);
  assert.deepEqual(names(web[0].toFQDNs), [...hosts].sort());
  assert.deepEqual(ports(web[0]), ["443"]);
  const others = rest.filter((rule) => !rule.toFQDNs);
  assert.deepEqual(
    others.map((rule) => [rule.toEndpoints[0].matchLabels, ports(rule)]),
    inside.length ? [[app("matrix"), ["8008"]]] : [],
  );
}
