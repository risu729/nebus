// Inspect local declarative inputs only. Never decrypt or log their contents.
import assert from "node:assert/strict";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { posix } from "node:path";
import { isDeepStrictEqual } from "node:util";

function documents(value) {
  try {
    return [typeof value === "string" ? Bun.YAML.parse(value) : value].flat().filter(Boolean);
  } catch {
    throw new Error("Cannot parse a Flux or Omni input");
  }
}

const root = "kubernetes/clusters/nebus";
const id = (item) => [item.kind, item.metadata?.namespace, item.metadata?.name].join("/");

// Only the exact, separately validated link at the root may own an active tree.
// Even then, follow all other children and check Omni for duplicate ownership.
export function assertInactive(tree, resources, inspect, link) {
  const message = "Unexpected deployment of " + tree + " through Flux or Omni";
  const namespaces = new Set(
    resources.filter((o) => o.kind === "Namespace").map((o) => o.metadata.name),
  );
  const reserved = new Set(resources.map(id));
  const visited = new Set();
  const inputs = new Set();
  let authorized = false;

  // Names and namespaces can change during rendering. Reject an overlay
  // that imports the guarded tree before Kustomize applies those changes.
  function checkInputs(path) {
    assert.ok(path.startsWith("kubernetes/"), message);
    assert.ok(path !== tree && !path.startsWith(tree + "/"), message);
    if (inputs.has(path)) return;
    inputs.add(path);
    assert.ok(realpathSync(path) === posix.resolve(path), message);
    if (!statSync(path).isDirectory()) return;
    const names = ["kustomization.yaml", "kustomization.yml", "Kustomization"];
    const files = names.map((name) => posix.join(path, name)).filter(existsSync);
    assert.equal(files.length, 1, "Expected exactly one local Kustomization");
    const [config] = documents(readFileSync(files[0], "utf8"));
    for (const field of ["resources", "bases", "components", "generators", "transformers"]) {
      for (const ref of config[field] ?? []) {
        checkInputs(posix.relative("/", posix.resolve("/", path, ref)));
      }
    }
  }

  function check(item, source) {
    if (item.kind === "List") return item.items.forEach((child) => check(child, source));
    if (source === "omni") {
      if (item.kind === "KubeInlineManifestConfig") {
        documents(item.manifest).forEach((child) => check(child, source));
      }
      for (const entry of item.cluster?.inlineManifests ?? []) {
        documents(entry.contents).forEach((child) => check(child, source));
      }
    }
    if (item.kind === "Kustomization") {
      const ref = item.spec?.sourceRef;
      assert.ok(ref?.kind === "GitRepository" && ref.name === "flux-system", message);
      // kubectl kustomize does not apply Flux's extra transformations.
      for (const key of [
        "components",
        "namePrefix",
        "nameSuffix",
        "patches",
        "postBuild",
        "targetNamespace",
      ]) {
        assert.ok(!(key in item.spec), "Cannot verify Flux spec." + key + " offline");
      }
    }
    if (link && source === root && !authorized && isDeepStrictEqual(item, link)) {
      authorized = true;
      return;
    }
    assert.ok(!namespaces.has(item.metadata?.namespace), message);
    assert.ok(!namespaces.has(item.spec?.targetNamespace), message);
    assert.ok(!namespaces.has(item.spec?.storageNamespace), message);
    assert.ok(!reserved.has(id(item)), message);
    inspect(item, message);

    // Reachable local syncs only. The FluxInstance itself points back at root.
    if (item.kind === "Kustomization") {
      visit(item.spec.path);
    } else if (item.kind === "FluxInstance" && item.spec?.sync) {
      visit(item.spec.sync.path);
    }
  }

  function visit(target = ".") {
    const path = posix.resolve("/", target).slice(1);
    if (visited.has(path)) return;
    visited.add(path);
    checkInputs(path);
    const result = Bun.spawnSync(["kubectl", "kustomize", path], { stderr: "pipe" });
    assert.equal(result.exitCode, 0, "Cannot render a local Flux sync path");
    documents(result.stdout.toString()).forEach((item) => check(item, path));
  }

  visit(root);
  assert.equal(authorized, Boolean(link), message);
  const template = readFileSync("omni/cluster-template.yaml", "utf8");
  for (const doc of documents(template)) {
    for (const input of [...(doc.patches ?? []), ...(doc.kubernetes?.manifests ?? [])]) {
      documents(input.inline).forEach((item) => check(item, "omni"));
      if (input.file) {
        const file = posix.resolve("omni", input.file);
        const folder = posix.resolve("omni") + "/";
        assert.ok(file.startsWith(folder) && /\.ya?ml$/.test(file), message);
        assert.ok(realpathSync(file).startsWith(folder), message);
        documents(readFileSync(file, "utf8")).forEach((item) => check(item, "omni"));
      }
    }
  }
}
