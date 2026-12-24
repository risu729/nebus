// Run only from the main-branch, hosted ARC check. Keep objects, IPs and
// kubectl errors out of the workflow log, even on failure.
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { render } from "./arc-chart.js";
import { reportPreflight } from "./arc-stats.js";

const ns = "arc-runners";
const systems = "arc-systems";
// The set runs on every host with one runner each, except for the host of the
// Terraform set. Preflight starts this many pods of each set.
const sets = [
  { file: "kubernetes/arc/runners/set.yaml", name: "nebus-infra", hosts: 2 },
  { file: "kubernetes/arc/runners/terraform-set.yaml", name: "nebus-infra-terraform", hosts: 1 },
].map((set) => ({ ...set, values: Bun.YAML.parse(readFileSync(set.file, "utf8")).spec.values }));
function kubectl(args, input, timeout) {
  const result = Bun.spawnSync(["kubectl", ...args], {
    stdin: input && Buffer.from(JSON.stringify(input)),
    stderr: "pipe",
    timeout,
  });
  assert(result.success);
  return result.stdout.toString();
}
const get = (namespace, resource, ...args) =>
  JSON.parse(
    kubectl(["-n", namespace, "get", resource, ...args, "-o", "json", "--request-timeout=10s"]),
  );
const create = (object) =>
  JSON.parse(kubectl(["create", "-f", "-", "-o", "json", "--request-timeout=15s"], object));

function checkAccess(account, verb, resource, namespace, allowed, source = ns) {
  const name = verb === "get" ? sets[0].values.githubConfigSecret : undefined;
  const { status } = create({
    apiVersion: "authorization.k8s.io/v1",
    kind: "SubjectAccessReview",
    spec: {
      user: "system:serviceaccount:" + source + ":" + account,
      groups: [
        "system:authenticated",
        "system:serviceaccounts",
        "system:serviceaccounts:" + source,
      ],
      resourceAttributes: { verb, resource, namespace, name },
    },
  });
  assert(!status.evaluationError);
  assert.equal(status.allowed, allowed);
}

// Return the runner account of each set.
function checkSets(activated) {
  const installed = get(ns, "autoscalingrunnersets.actions.github.com").items;
  const listeners = get(systems, "pods").items.filter((p) =>
    p.spec.containers.some((c) => c.name === "listener"),
  );
  // Only the runners that each set keeps ready may exist, and none may have a job.
  const runners = get(ns, "ephemeralrunners.actions.github.com").items;
  assert(runners.every(({ status }) => !status?.jobId && !status?.workflowRunId));
  const left = [runners, get(ns, "pods", "-l", "actions-ephemeral-runner=True").items];
  for (const items of left) {
    const owned = sets.map(
      ({ name }) =>
        items.filter((item) => item.metadata.labels?.["actions.github.com/scale-set-name"] === name)
          .length,
    );
    assert.equal(
      owned.reduce((sum, count) => sum + count, 0),
      items.length,
    );
    for (const [index, { values }] of sets.entries())
      assert(owned[index] <= (activated ? (values.minRunners ?? 0) : 0));
  }
  assert.equal(installed.length, activated ? sets.length : 0);
  assert.equal(listeners.length, installed.length);
  if (!activated) return sets.map(() => "default");
  for (const { status } of listeners)
    assert(status.conditions.some((c) => c.type === "Ready" && c.status === "True"));
  return sets.map((expected) =>
    checkTemplate(
      installed.find((set) => set.metadata.name === expected.name),
      expected,
    ),
  );
}

function checkTemplate(set, { name, values }) {
  assert.equal(set.apiVersion, "actions.github.com/v1alpha1");
  assert.equal(set.kind, "AutoscalingRunnerSet");
  assert.equal(set.metadata.namespace, ns);
  assert.equal(set.metadata.name, name);
  assert.equal(set.spec.githubConfigSecret, values.githubConfigSecret);
  assert.equal(set.spec.githubConfigUrl, values.githubConfigUrl);
  assert.equal(set.spec.maxRunners, values.maxRunners);
  assert.equal(set.spec.minRunners ?? 0, values.minRunners ?? 0);
  const pod = set.spec.template.spec;
  assert.equal(pod.automountServiceAccountToken, false);
  assert.equal(pod.serviceAccountName, name + "-gha-rs-no-permission");
  assert.deepEqual(pod.nodeSelector, values.template.spec.nodeSelector);
  assert.deepEqual(pod.affinity, values.template.spec.affinity);
  assert.equal(pod.containers.length, 1);
  assert.equal(pod.containers[0].image, values.template.spec.containers[0].image);
  assert.deepEqual(pod.containers[0].resources, values.template.spec.containers[0].resources);
  assert.deepEqual(pod.volumes, values.template.spec.volumes);
  assert.deepEqual(pod.containers[0].volumeMounts, values.template.spec.containers[0].volumeMounts);
  return pod.serviceAccountName;
}

function checkAdmission(set) {
  // The App Secret is only referenced by name. Never submit a persistent set.
  const { workload } = render(set.file);
  checkTemplate(workload, set);
  const admitted = JSON.parse(
    kubectl(
      [
        "create",
        "--dry-run=server",
        "--validate=strict",
        "--request-timeout=20s",
        "-f",
        "-",
        "-o",
        "json",
      ],
      workload,
    ),
  );
  checkTemplate(admitted, set);
  assert.equal(get(ns, "autoscalingrunnersets.actions.github.com").items.length, 0);
  console.log("The API accepted the scale set in a strict dry run. No set was installed.");
}

function addresses(hosts) {
  const dns = get("kube-system", "pods", "-l", "k8s-app=kube-dns")
    .items.filter((p) =>
      p.status.conditions?.some((c) => c.type === "Ready" && c.status === "True"),
    )
    .flatMap((p) => p.status.podIPs.map(({ ip }) => ip));
  const nodes = hosts.flatMap((n) =>
    n.status.addresses.filter((a) => a.type === "InternalIP").map((a) => a.address),
  );
  const api = get("default", "service/kubernetes").spec.clusterIPs;
  for (const addresses of [dns, nodes]) {
    assert(addresses.some((ip) => ip.includes(":")) && addresses.some((ip) => ip.includes(".")));
  }
  assert(api.length > 0);
  return { dns, nodes, api };
}

function pendingStage(pods, count) {
  if (pods.length < count) return "pod admission or quota";
  const unscheduled = pods.filter((p) => !p.spec.nodeName);
  if (unscheduled.length) {
    const reasons = unscheduled
      .flatMap((p) => p.status.conditions ?? [])
      .map((c) => c.message)
      .join(" ");
    for (const resource of ["cpu", "memory", "ephemeral-storage"]) {
      if (reasons.includes("Insufficient " + resource))
        return "scheduling, insufficient " + resource;
    }
    return "scheduling or anti-affinity";
  }
  if (pods.some((p) => p.status.containerStatuses?.[0]?.state?.waiting))
    return "kubelet or image pull";
  return "runtime and network checks";
}

function waitForPods(uid, count, preflight, values) {
  const deadline = Date.now() + 165_000;
  while (Date.now() < deadline) {
    const pods = get(ns, "pods", "-l", "batch.kubernetes.io/controller-uid=" + uid).items;
    for (const pod of pods) {
      if (pod.status.phase === "Failed") {
        const code = pod.status.containerStatuses?.[0]?.state?.terminated?.exitCode;
        stage =
          {
            10: "runner startup, permissions or libraries",
            11: "CoreDNS or GitHub connectivity",
            12: "network isolation",
            13: "readiness marker",
            14: "memory-backed scratch space",
          }[code] ?? "kubelet or container failure";
        throw new Error();
      }
    }
    stage = pendingStage(pods, count);
    if (!preflight && pods.length === 1 && pods[0].status.phase === "Succeeded") return;
    if (
      preflight &&
      pods.length === count &&
      pods.every(
        (p) =>
          !p.metadata.deletionTimestamp &&
          p.status.phase === "Running" &&
          p.status.conditions?.some((c) => c.type === "Ready" && c.status === "True"),
      )
    ) {
      stage = "simultaneous runner placement and resource requests";
      assert.equal(new Set(pods.map((p) => p.spec.nodeName)).size, count);
      for (const pod of pods) {
        assert(pod.spec.nodeName);
        assert.equal(pod.metadata.labels["actions-ephemeral-runner"], "True");
        assert.equal(pod.spec.containers.length, 1);
        assert.deepEqual(
          pod.spec.containers[0].resources,
          values.template.spec.containers[0].resources,
        );
      }
      console.log(count + " matching runner pods Ready simultaneously on distinct nodes.");
      return pods;
    }
    Bun.sleepSync(2_000);
  }
  throw new Error();
}

function probe(serviceAccountName, preflight, { values, hosts }) {
  // Anti-affinity admits one pod on each host of the set.
  const count = preflight ? hosts : 1;
  const run = crypto.randomUUID();
  const labels = { "nebus.risu729.io/arc-check": run };
  const selector = "nebus.risu729.io/arc-check=" + run;
  const spec = structuredClone(values.template.spec);
  spec.serviceAccountName = serviceAccountName;
  spec.restartPolicy = "Never";
  const runner = spec.containers[0];
  runner.command = [
    "/home/runner/externals/node24/bin/node",
    "-e",
    readFileSync(".github/scripts/arc-image.cjs", "utf8"),
  ];
  const template = { spec };
  const capacity = {};
  const nodes = get(ns, "nodes").items;
  const target = addresses(nodes);
  if (preflight) {
    // Match the selector in the actual runner's required anti-affinity.
    template.metadata = { labels: { "actions-ephemeral-runner": "True" } };
    capacity.parallelism = capacity.completions = count;
    target.marker = "/tmp/arc-" + run;
    runner.readinessProbe = {
      exec: { command: ["/usr/bin/test", "-f", target.marker] },
      periodSeconds: 2,
    };
  } else {
    // The ready runner can hold the only host of its set. Run beside it.
    // Preflight checks placement and the full requests.
    delete spec.affinity.podAntiAffinity;
    runner.resources.requests = { cpu: "50m", memory: "64Mi", "ephemeral-storage": "64Mi" };
  }
  runner.args = [JSON.stringify(target)];
  stage = "job admission";
  const submitted = performance.now();
  const job = create({
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: { generateName: "arc-check-", namespace: ns, labels },
    spec: {
      activeDeadlineSeconds: 180,
      ttlSecondsAfterFinished: 60,
      backoffLimit: 0,
      ...capacity,
      template,
    },
  });
  const name = "job/" + job.metadata.name;
  try {
    stage = "pod admission";
    const pods = waitForPods(job.metadata.uid, count, preflight, values);
    if (preflight) {
      try {
        reportPreflight(pods, nodes, submitted, (node) => {
          const path = "/api/v1/nodes/" + encodeURIComponent(node) + "/proxy/stats/summary";
          return JSON.parse(
            kubectl(["get", "--raw", path, "--request-timeout=4s"], undefined, 5_000),
          );
        });
      } catch {
        console.log("Optional preflight measurements unavailable.");
      }
    }
  } finally {
    const previous = stage;
    stage = "probe cleanup";
    kubectl([
      "-n",
      ns,
      "delete",
      name,
      "--cascade=foreground",
      "--ignore-not-found",
      "--timeout=50s",
    ]);
    assert.equal(get(ns, "jobs", "-l", selector).items.length, 0);
    assert.equal(
      get(ns, "pods", "-l", "batch.kubernetes.io/controller-uid=" + job.metadata.uid).items.length,
      0,
    );
    stage = previous;
    console.log("Probe Job and pods removed.");
  }
}

let stage = "controller readiness";
try {
  const phase = process.argv[2];
  assert(["preflight", "postflight"].includes(phase));
  stage = "applied ARC revision";
  const sha = process.env.GITHUB_SHA;
  assert.match(sha, /^[a-f0-9]{40}$/);
  for (const name of phase === "postflight" ? ["arc", "arc-runners"] : ["arc"]) {
    const k = get("flux-system", "kustomizations.kustomize.toolkit.fluxcd.io/" + name);
    assert(!k.metadata.deletionTimestamp);
    assert.equal(k.status.observedGeneration, k.metadata.generation);
    assert(k.status.lastAppliedRevision.endsWith(":" + sha));
    assert(k.status.conditions.some((c) => c.type === "Ready" && c.status === "True"));
  }
  stage = "controller release or deployment";
  const release = get("flux-system", "helmreleases.helm.toolkit.fluxcd.io/arc-controller");
  assert(!release.metadata.deletionTimestamp);
  assert.equal(release.status.observedGeneration, release.metadata.generation);
  assert(release.status.conditions.some((c) => c.type === "Ready" && c.status === "True"));
  const controller = get(systems, "deployments").items.filter(
    (d) => d.spec.template.spec.serviceAccountName === "arc-controller",
  );
  assert.equal(controller.length, 1);
  const [{ spec, status, metadata }] = controller;
  assert(!metadata.deletionTimestamp);
  assert.equal(status.observedGeneration, metadata.generation);
  for (const count of [
    spec.replicas,
    status.availableReplicas,
    status.updatedReplicas,
    status.replicas,
  ])
    assert.equal(count, 1);
  const image = Bun.YAML.parse(readFileSync("kubernetes/arc/controller.yaml", "utf8")).spec.values
    .image;
  assert.equal(spec.template.spec.containers[0].image, image.repository + ":" + image.tag);
  console.log("ARC revision, pinned controller deployment and release verified.");
  stage = "namespace, network policy or resource quota";
  assert.equal(
    get(ns, "namespace/" + ns).metadata.labels["pod-security.kubernetes.io/enforce"],
    "restricted",
  );
  get(ns, "ciliumnetworkpolicy/jobs");
  const quota = get(ns, "resourcequota/jobs");
  assert.deepEqual(
    quota.spec.hard,
    Bun.YAML.parse(readFileSync("kubernetes/arc/jobs-quota.yaml", "utf8")).spec.hard,
  );
  assert.deepEqual(quota.status.hard, quota.spec.hard);
  stage = "scale set and cleanup";
  const accounts = checkSets(phase === "postflight");
  if (phase === "preflight") {
    stage = "scale set server dry run";
    for (const set of sets) checkAdmission(set);
  }
  stage = "runner permissions";
  for (const account of new Set(accounts)) {
    for (const target of [ns, systems, "flux-system"]) {
      checkAccess(account, "get", "secrets", target, false);
      checkAccess(account, "list", "secrets", target, false);
      checkAccess(account, "create", "pods", target, false);
    }
  }
  checkAccess("arc-controller", "get", "secrets", ns, phase === "postflight", systems);
  checkAccess("arc-controller", "list", "secrets", "flux-system", false, systems);
  console.log("Controller and runner permissions checked. No runner beyond the ready ones.");
  stage = "runner runtime and network";
  for (const [index, set] of sets.entries()) probe(accounts[index], phase === "preflight", set);
  console.log(
    "Arm64 startup, tools, DNS, GitHub, metadata, node, API and dual-stack pod checks passed.",
  );
} catch {
  console.error("ARC check failed at " + stage + ".");
  process.exitCode = 1;
}
