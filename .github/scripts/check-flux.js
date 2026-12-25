// Render the exact bootstrap inputs without cluster credentials.
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const root = "kubernetes/clusters/nebus";
const ns = "flux-system";
const yaml = (path) => Bun.YAML.parse(readFileSync(path, "utf8"));
const docs = (text) => [Bun.YAML.parse(text)].flat().filter(Boolean);
const one = (items, kind, name) => {
  const found = items.filter((d) => d.kind === kind && d.metadata.name === name);
  assert.equal(found.length, 1, `Expected one ${kind}/${name}`);
  return found[0];
};
const download = ["curl", "-fsSL", "--retry", "5", "--retry-all-errors", "--max-time", "30"];
function run(cmd, stdin) {
  const p = Bun.spawnSync(cmd, { stdin: stdin && Buffer.from(stdin), stderr: "inherit" });
  if (p.exitCode && cmd[0] === "kubeconform") console.error(p.stdout.toString());
  assert.equal(p.exitCode, 0, `${cmd[0]} failed`);
  return p.stdout.toString();
}

const chart = [yaml(`${root}/operator.yaml`), yaml(`${root}/release.yaml`)];
const source = one(chart, "OCIRepository", "flux-operator").spec;
const release = one(chart, "HelmRelease", "flux-operator").spec;
const version = source.ref.tag;
const url = source.url;
assert.equal(url, "oci://ghcr.io/controlplaneio-fluxcd/charts/flux-operator");
assert.match(source.ref.digest, /^sha256:[a-f0-9]{64}$/);
assert.match(version, /^\d+\.\d+\.\d+$/);
assert.equal(release.values.image.repository, "ghcr.io/controlplaneio-fluxcd/flux-operator");
assert.equal(release.values.image.tag.split("@")[0], "v" + version);
assert.match(release.values.image.tag, /@sha256:[a-f0-9]{64}$/);
assert.equal(release.values.web.enabled, false);
assert.equal(release.serviceAccountName, "helm-controller");
const reference = url + "@" + source.ref.digest;
const inputs = JSON.stringify(release.values);

function check() {
  const operator = docs(
    run(["helm", "template", "flux-operator", reference, "-n", ns, "-f", "-"], inputs),
  );
  assert.equal(
    one(operator, "Deployment", "flux-operator").metadata.labels["app.kubernetes.io/version"],
    "v" + version,
  );
  assert.equal(one(operator, "Service", "flux-operator").spec.ports.length, 1);
  const synced = docs(run(["kubectl", "kustomize", root]));
  const instance = one(synced, "FluxInstance", "flux");
  assert.match(instance.spec.distribution.version, /^\d+\.\d+\.\d+$/);
  assert.equal(instance.spec.distribution.registry, "ghcr.io/fluxcd");
  assert.equal(instance.spec.distribution.artifact, undefined);
  assert.equal(instance.spec.cluster.multitenant, true);
  assert.equal(Bun.TOML.parse(readFileSync("mise.toml", "utf8")).tools["flux-operator"], version);
  const distribution = yaml("checks/flux.yaml").image;
  assert.equal(
    distribution.split("@")[0],
    "ghcr.io/controlplaneio-fluxcd/flux-operator-manifests:v" + version,
  );
  assert.match(distribution, /@sha256:[a-f0-9]{64}$/);
  const flux = docs(
    run([
      "flux-operator",
      "build",
      "instance",
      "-f",
      root + "/flux.yaml",
      "--distribution-artifact",
      "oci://" + distribution,
    ]),
  );
  assert.deepEqual(one(flux, "NetworkPolicy", "allow-scraping").spec.ingress, []);
  for (const item of synced.filter((d) => d.kind === "Kustomization")) {
    assert.match(item.spec.path, /^(?:\.\/)?kubernetes\/[a-z0-9/-]+$/);
    assert.equal(item.spec.sourceRef.kind, "GitRepository");
    assert.equal(item.spec.sourceRef.name, ns);
    assert.equal(item.metadata.namespace, ns);
    assert(item.spec.serviceAccountName);
  }
  // An unintended cluster-wide default deny can break DNS and GitOps itself.
  const policyRoot = one(synced, "Kustomization", "isolation").spec;
  assert.deepEqual(policyRoot, {
    interval: "10m",
    path: "./kubernetes/isolation",
    prune: true,
    serviceAccountName: "kustomize-controller",
    sourceRef: { kind: "GitRepository", name: ns },
  });
  const policies = docs(run(["kubectl", "kustomize", policyRoot.path]));
  assert.equal(policies.length, 1);
  const deny = one(policies, "CiliumClusterwideNetworkPolicy", "deny-oci-metadata");
  assert.equal(deny.apiVersion, "cilium.io/v2");
  assert.equal(deny.specs, undefined);
  assert.deepEqual(deny.spec, {
    endpointSelector: {},
    enableDefaultDeny: { egress: false },
    egressDeny: [{ toCIDR: ["169.254.169.254/32"] }],
  });
  const cilium = one(yaml("omni/cilium/cilium.yaml"), "ConfigMap", "cilium-config").data;
  assert.equal(cilium["enable-non-default-deny-policies"], "true");
  assert.equal(cilium["enable-policy"], "default");
  const git = one(flux, "GitRepository", ns).spec;
  assert.equal(git.url, "https://github.com/risu729/nebus.git");
  assert.equal(git.ref.name, "refs/heads/main");
  const sync = one(flux, "Kustomization", ns).spec;
  assert.equal(sync.path, root);
  assert.equal(sync.prune, true);
  assert.equal(sync.serviceAccountName, "kustomize-controller");
  assert.ok(
    one(flux, "Deployment", "kustomize-controller").spec.template.spec.containers[0].args.includes(
      "--no-remote-bases=true",
    ),
  );
  assert.equal(
    one(flux, "Namespace", ns).metadata.labels["pod-security.kubernetes.io/enforce"],
    "restricted",
  );
  const objects = [...operator, ...flux, ...synced];
  const seen = new Set();
  const schemas = mkdtempSync(join(tmpdir(), "flux-schemas-"));
  try {
    for (const obj of objects) {
      const id = [
        obj.apiVersion.split("/")[0],
        obj.kind,
        obj.metadata.namespace,
        obj.metadata.name,
      ].join("/");
      assert(!seen.has(id), `Multiple owners for ${id}`);
      seen.add(id);
      if (obj.kind === "Deployment") {
        for (const c of obj.spec.template.spec.containers) {
          for (const k of ["requests", "limits"])
            for (const r of ["cpu", "memory", "ephemeral-storage"]) assert(c.resources[k][r], id);
        }
      }
      if (obj.kind === "CustomResourceDefinition") {
        const spec = obj.spec;
        for (const v of spec.versions.filter((x) => x.served)) {
          writeFileSync(
            join(schemas, `${spec.group}-${spec.names.kind.toLowerCase()}-${v.name}.json`),
            JSON.stringify(v.schema.openAPIV3Schema),
          );
        }
      }
    }
    // Custom resources must have an API in the preceding installation phase.
    for (const [installed, clients] of [
      [operator, [instance]],
      [flux, synced.filter((d) => d !== instance && d.apiVersion !== "v1")],
    ]) {
      for (const client of clients)
        assert(
          installed.some(
            (d) =>
              d.kind === "CustomResourceDefinition" &&
              d.spec.names.kind === client.kind &&
              d.spec.versions.some(
                (v) => v.served && d.spec.group + "/" + v.name === client.apiVersion,
              ),
          ),
          client.kind,
        );
    }
    const k8s = yaml("omni/cluster-template.yaml").find((d) => d.kind === "Cluster").kubernetes
      .version;
    // The schema catalog omits CRDs. Use Kubernetes' own OpenAPI references.
    const openapi = join(schemas, "openapi.json");
    run([
      ...download,
      "--output",
      openapi,
      "https://raw.githubusercontent.com/kubernetes/kubernetes/" +
        k8s +
        "/api/openapi-spec/v3/apis__apiextensions.k8s.io__v1_openapi.json",
    ]);
    const api = JSON.parse(readFileSync(openapi, "utf8"));
    const crd = "io.k8s.apiextensions-apiserver.pkg.apis.apiextensions.v1.CustomResourceDefinition";
    writeFileSync(
      join(schemas, "apiextensions.k8s.io-customresourcedefinition-v1.json"),
      JSON.stringify({ ...api.components.schemas[crd], components: api.components }),
    );
    const revision = "d1c4696e4196b30341bd6831f1eaead0585ce936";
    const builtins = `https://raw.githubusercontent.com/yannh/kubernetes-json-schema/${revision}/${k8s.replace(/\.\d+$/, ".0")}-standalone-strict/`;
    // Download the built-in schemas first: kubeconform gives up after three quick attempts.
    const names = new Set();
    for (const obj of objects) {
      const [group, version] = obj.apiVersion.includes("/")
        ? obj.apiVersion.split("/")
        : ["", obj.apiVersion];
      const kind = obj.kind.toLowerCase();
      if (existsSync(join(schemas, `${group}-${kind}-${version}.json`))) continue;
      names.add([kind, group.split(".")[0], version].filter(Boolean).join("-") + ".json");
    }
    run([
      ...download,
      "--fail-early",
      "--output-dir",
      schemas,
      "--remote-name-all",
      ...[...names].map((name) => builtins + name),
    ]);
    const result = run(
      [
        "kubeconform",
        "-strict",
        "-summary",
        "-schema-location",
        schemas + "/{{.Group}}-{{.ResourceKind}}-{{.ResourceAPIVersion}}.json",
        "-schema-location",
        schemas + "/{{.ResourceKind}}{{.KindSuffix}}.json",
      ],
      objects.map((d) => JSON.stringify(d)).join("\n---\n"),
    );
    console.log(result.trim());
  } finally {
    rmSync(schemas, { recursive: true });
  }
}

if (process.argv[2] === "bootstrap") {
  // Only install an absent release. Flux takes over the same release and values.
  run(
    [
      "helm",
      "install",
      "flux-operator",
      reference,
      "-n",
      ns,
      "--wait",
      "--timeout",
      "4m",
      "-f",
      "-",
    ],
    inputs,
  );
} else {
  check();
}
