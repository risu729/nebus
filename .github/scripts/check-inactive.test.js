import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { assertInactive } from "./check-inactive.js";

const root = "kubernetes/clusters/nebus";
const staged = "kubernetes/staged";
const sync = (name, path) => ({
  apiVersion: "kustomize.toolkit.fluxcd.io/v1",
  kind: "Kustomization",
  metadata: { name, namespace: "flux-system" },
  spec: { sourceRef: { kind: "GitRepository", name: "flux-system" }, path },
});
const link = sync("installer", "./" + staged);
const resource = {
  apiVersion: "v1",
  kind: "ServiceAccount",
  metadata: { name: "installer", namespace: "example" },
};
const write = (path, object) => {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify(object));
};
const kustomize = (path, resources, extra = {}) =>
  write(path + "/kustomization.yaml", { resources, ...extra });

test("only authorize the matching root sync, including during activation", () => {
  const previous = process.cwd();
  const dir = mkdtempSync(join(tmpdir(), "flux-inputs-"));
  try {
    process.chdir(dir);
    const omni = (manifest) =>
      write("omni/cluster-template.yaml", {
        kubernetes: { manifests: manifest ? [manifest] : [] },
      });
    const check = (approved) =>
      assertInactive(
        staged,
        [resource, { kind: "Namespace", metadata: { name: "example" } }],
        () => {},
        approved,
      );
    const side = "kubernetes/side";
    write(staged + "/sa.yaml", resource);
    kustomize(staged, ["sa.yaml"]);
    write(root + "/side.yaml", sync("side", "./" + side));
    write(root + "/installer.yaml", link);
    kustomize(root, ["side.yaml"]);
    kustomize(side, []);
    omni();
    check();
    expect(() => check(link)).toThrow();
    kustomize(root, ["side.yaml", "installer.yaml"]);
    expect(() => check()).toThrow();
    check(link);
    for (const key of [
      "components",
      "namePrefix",
      "nameSuffix",
      "patches",
      "postBuild",
      "targetNamespace",
    ]) {
      const extra = structuredClone(link);
      extra.spec[key] = "transform";
      write(root + "/installer.yaml", extra);
      expect(() => check(extra)).toThrow("Cannot verify Flux spec." + key);
    }
    write(root + "/installer.yaml", link);

    const child = sync("other", "./kubernetes/side/../staged/");
    write(side + "/redirect.yaml", child);
    kustomize(side, ["redirect.yaml"]);
    expect(() => check(link)).toThrow("Unexpected deployment");
    kustomize(side, ["../staged"], { namePrefix: "new-", namespace: "different" });
    expect(() => check(link)).toThrow("Unexpected deployment");
    kustomize(side, []);
    check(link);

    for (const inline of [child, JSON.stringify(child), { kind: "List", items: [resource] }]) {
      omni({ inline });
      expect(() => check(link)).toThrow("Unexpected deployment");
    }
    write("omni/indirect.yaml", child);
    omni({ file: "indirect.yaml" });
    expect(() => check(link)).toThrow("Unexpected deployment");
    for (const inline of [
      { kind: "KubeInlineManifestConfig", manifest: JSON.stringify(child) },
      { cluster: { inlineManifests: [{ contents: JSON.stringify(resource) }] } },
    ]) {
      write("omni/cluster-template.yaml", { patches: [{ inline }] });
      expect(() => check(link)).toThrow("Unexpected deployment");
    }
    omni({ inline: { kind: "HelmRelease", spec: { targetNamespace: "example" } } });
    expect(() => check(link)).toThrow("Unexpected deployment");
    omni();
    check(link);
  } finally {
    process.chdir(previous);
    rmSync(dir, { recursive: true, force: true });
  }
});
