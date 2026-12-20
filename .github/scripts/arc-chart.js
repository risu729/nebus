// Resolve only the digest-pinned Helm charts. No Kubernetes credentials are needed.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";

export const parse = (path) => Bun.YAML.parse(readFileSync(path, "utf8"));
export function render(path) {
  const chart = parse(path.replace(/[^/]+$/, "source.yaml"));
  const release = parse(path);
  const namespace = release.spec.targetNamespace;
  const name = release.spec.releaseName ?? namespace + "-" + release.metadata.name;
  assert.equal(chart.metadata.namespace, "flux-system");
  assert.equal(release.metadata.namespace, "flux-system");
  const { ref, url } = chart.spec;
  assert.match(
    url,
    /^oci:\/\/ghcr\.io\/actions\/actions-runner-controller-charts\/gha-runner-scale-set(-controller)?$/,
  );
  assert.match(ref.digest, /^sha256:[a-f0-9]{64}$/);
  assert.equal(chart.metadata.name, release.spec.chartRef.name);

  const rendered = Bun.spawnSync(
    ["helm", "template", name, url + "@" + ref.digest, "--namespace", namespace, "--values", "-"],
    {
      stdin: Buffer.from(JSON.stringify(release.spec.values)),
      env: { ...process.env, KUBECONFIG: "/dev/null" },
      stderr: "pipe",
    },
  );
  assert(rendered.success, "Unable to render pinned ARC chart");
  const objects = Bun.YAML.parse(rendered.stdout.toString()).filter(Boolean);
  assert(
    objects.every(
      (o) => o.kind !== "Secret" && ["arc-runners", "arc-systems"].includes(o.metadata.namespace),
    ),
  );
  const workload = objects.find((o) => ["Deployment", "AutoscalingRunnerSet"].includes(o.kind));
  assert.equal(workload.metadata.labels["app.kubernetes.io/version"], ref.tag);
  return { objects, workload, version: ref.tag, release };
}
