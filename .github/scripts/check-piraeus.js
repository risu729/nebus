// Validate the Piraeus resources against the CRDs of the exact chart. No cluster access.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const namespace = "piraeus-datastore";
const dir = "kubernetes/piraeus";
function run(cmd, stdin) {
  const p = Bun.spawnSync(cmd, {
    stdin: stdin && Buffer.from(stdin),
    env: { ...process.env, KUBECONFIG: "/dev/null" },
    stderr: "inherit",
  });
  const out = p.stdout.toString();
  assert.equal(p.exitCode, 0, `${cmd[0]} failed\n${cmd[0] === "kubeconform" ? out : ""}`);
  return out;
}
const docs = (text) => [Bun.YAML.parse(text)].flat().filter(Boolean);
const build = (path) => docs(run(["kubectl", "kustomize", path]));
const one = (items, kind) => {
  const found = items.filter((d) => d.kind === kind);
  assert.equal(found.length, 1, `Expected one ${kind}`);
  return found[0];
};

const base = build(dir);
const source = one(base, "OCIRepository").spec;
const { spec: release } = one(base, "HelmRelease");
assert.equal(source.url, "oci://ghcr.io/piraeusdatastore/piraeus-operator/piraeus");
assert.match(source.ref.digest, /^sha256:[a-f0-9]{64}$/);
assert.equal(release.targetNamespace, namespace);
assert.equal(release.serviceAccountName, "helm-controller");
const { tag } = release.values.operator.image;
assert.match(tag, /@sha256:[a-f0-9]{64}$/);
assert.equal(tag.split("@")[0], `v${source.ref.tag}`);

const chart = docs(
  run(
    [
      "helm",
      "template",
      release.releaseName,
      `${source.url}@${source.ref.digest}`,
      "-n",
      namespace,
      "-f",
      "-",
    ],
    JSON.stringify(release.values),
  ),
);
// One operator pod with a disruption budget could never be drained.
assert(!chart.some((d) => d.kind === "PodDisruptionBudget"));

// The CRDs let unknown fields pass, and the API server drops them. Reject them here.
function close(schema) {
  if (Array.isArray(schema)) return schema.forEach(close);
  if (!schema || typeof schema !== "object") return;
  if (
    schema.type === "object" &&
    schema.properties &&
    !schema["x-kubernetes-preserve-unknown-fields"]
  )
    schema.additionalProperties ??= false;
  Object.values(schema).forEach(close);
}

const cluster = build(`${dir}/cluster`);
for (const item of cluster.filter((d) => d.metadata.namespace))
  assert.equal(item.metadata.namespace, namespace);
const schemas = mkdtempSync(join(tmpdir(), "piraeus-schemas-"));
try {
  for (const { spec } of chart.filter((d) => d.kind === "CustomResourceDefinition"))
    for (const v of spec.versions.filter((x) => x.served)) {
      close(v.schema.openAPIV3Schema);
      writeFileSync(
        join(schemas, `${spec.names.kind.toLowerCase()}-${v.name}.json`),
        JSON.stringify(v.schema.openAPIV3Schema),
      );
    }
  const resources = cluster.filter((d) => d.apiVersion.startsWith("piraeus.io/"));
  assert.equal(resources.length, 2);
  const result = run(
    [
      "kubeconform",
      "-strict",
      "-summary",
      "-schema-location",
      `${schemas}/{{.ResourceKind}}-{{.ResourceAPIVersion}}.json`,
    ],
    resources.map((d) => JSON.stringify(d)).join("\n---\n"),
  );
  console.log(result.trim());
} finally {
  rmSync(schemas, { recursive: true });
}

// The pool uses the partition that Omni creates on every node.
const template = docs(readFileSync("omni/cluster-template.yaml", "utf8"));
const volumes = template
  .flatMap((d) => d.patches ?? [])
  .flatMap((p) => docs(typeof p.inline === "string" ? p.inline : JSON.stringify(p.inline ?? null)))
  .filter((d) => d.kind === "RawVolumeConfig")
  .map((d) => `/dev/disk/by-partlabel/r-${d.name}`);
const [pool] = one(cluster, "LinstorSatelliteConfiguration").spec.storagePools;
assert.deepEqual(pool.source.hostDevices, volumes);
assert.equal(
  one(cluster, "StorageClass").parameters["linstor.csi.linbit.com/storagePool"],
  pool.name,
);
