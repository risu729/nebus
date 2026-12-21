// Run only in the owner-dispatched hosted observer. Never print kubectl
// output, identifiers, metrics text, labels, URLs or caught errors.
import { strict as assert } from "node:assert";
import { execFile } from "node:child_process";
import { get } from "node:http";
import { promisify } from "node:util";
import { parseApi, parseEtcd, summarize } from "./arc-histograms.js";
import { usageTracker } from "./arc-usage.js";

const run = promisify(execFile);
const names = ["nebus-1", "nebus-2", "nebus-3"];
const ready = (object) =>
  !object.metadata.deletionTimestamp &&
  object.status.conditions.some((c) => c.type === "Ready" && c.status === "True");

async function query(args) {
  const result = await run("kubectl", ["get", ...args, "--request-timeout=10s"], {
    maxBuffer: 32 * 1024 ** 2,
    timeout: 12_000,
  });
  return result.stdout;
}

async function read(...args) {
  return JSON.parse(await query([...args, "-o", "json"]));
}

export function mirrors(nodes, pods) {
  assert.equal(nodes.length, names.length);
  assert.equal(pods.length, names.length);
  return names.map((name) => {
    const node = nodes.find((n) => n.metadata.name === name);
    assert(ready(node) && node.metadata.uid);
    const pod = pods.find((p) => p.spec.nodeName === name);
    const { metadata, spec, status } = pod;
    assert(ready(pod) && metadata.uid);
    assert.equal(metadata.name, "kube-apiserver-" + name);
    assert.equal(metadata.namespace, "kube-system");
    assert.equal(metadata.labels.component, "kube-apiserver");
    assert(metadata.annotations["kubernetes.io/config.mirror"]);
    const [owner] = metadata.ownerReferences;
    assert.equal(metadata.ownerReferences.length, 1);
    assert.equal(owner.apiVersion, "v1");
    assert.equal(owner.kind, "Node");
    assert.equal(owner.controller, true);
    assert.equal(owner.name, name);
    assert.equal(owner.uid, node.metadata.uid);
    assert.equal(spec.hostNetwork, true);
    assert.equal(spec.containers.length, 1);
    assert.equal(spec.containers[0].name, "kube-apiserver");
    const [container] = status.containerStatuses;
    assert.equal(container.name, "kube-apiserver");
    assert(container.ready && container.state.running && container.containerID);
    assert(Number.isSafeInteger(container.restartCount));
    return {
      pod: metadata.name,
      uid: metadata.uid,
      node: owner.uid,
      container: container.containerID,
      restarts: container.restartCount,
    };
  });
}

async function state() {
  const revision = process.env.GITHUB_SHA;
  assert.match(revision, /^[a-f0-9]{40}$/);
  const [nodes, pods, system, ...releases] = await Promise.all([
    read("nodes"),
    read("pods", "-n", "kube-system", "-l", "component=kube-apiserver"),
    read("pods", "-n", "arc-systems"),
    ...["arc", "arc-runners"].map((name) =>
      read("kustomizations.kustomize.toolkit.fluxcd.io/" + name, "-n", "flux-system"),
    ),
  ]);
  for (const k of releases) {
    assert(ready(k));
    assert.equal(k.status.observedGeneration, k.metadata.generation);
    assert(k.status.lastAppliedRevision.endsWith(":" + revision));
  }
  const listeners = system.items.filter((p) =>
    p.spec.containers.some((c) => c.name === "listener"),
  );
  assert.equal(listeners.length, 1);
  assert(ready(listeners[0]));
  const servers = mirrors(nodes.items, pods.items);
  return { nodes: nodes.items, servers };
}

export function localPort(line) {
  const match = /^Forwarding from 127\.0\.0\.1:(\d+) -> 2381$/.exec(line);
  const port = Number(match?.[1]);
  assert(Number.isInteger(port) && port > 1024 && port <= 65535);
  return port;
}

function metrics(port) {
  return new Promise((resolve, reject) => {
    const request = get(
      {
        hostname: "127.0.0.1",
        port,
        path: "/metrics",
        agent: false,
        signal: AbortSignal.timeout(5000),
      },
      (res) => {
        let body = "";
        res.on("error", reject);
        if (res.statusCode !== 200) {
          res.destroy();
          reject(new Error("Metrics unavailable."));
          return;
        }
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
          if (body.length > 8 * 1024 ** 2) res.destroy(new Error("Response too large."));
        });
        res.on("end", () => resolve(body));
      },
    );
    request.on("error", reject);
  });
}

// Talos binds etcd's monitoring endpoint only on loopback. A short-lived
// local forward to the validated host-network mirror needs no workload,
// node configuration or RBAC changes. No arguments come from dispatch.
async function etcdMetrics({ pod }) {
  const child = Bun.spawn(
    [
      "kubectl",
      "-n",
      "kube-system",
      "port-forward",
      "--address=127.0.0.1",
      "--pod-running-timeout=5s",
      "pod/" + pod,
      ":2381",
    ],
    {
      env: { ...process.env, KUBECTL_PORT_FORWARD_WEBSOCKETS: "false" },
      stdout: "pipe",
      stderr: "ignore",
      timeout: 16_000,
    },
  );
  try {
    let line = "";
    const reader = child.stdout.getReader();
    const decoder = new TextDecoder();
    while (!line.includes("\n")) {
      const { done, value } = await reader.read();
      assert(!done);
      line += decoder.decode(value, { stream: true });
      assert(line.length < 256);
    }
    const port = localPort(line.split("\n")[0]);
    return parseEtcd(await metrics(port));
  } finally {
    child.kill();
    await child.exited;
  }
}

export async function collectApi(fetchOne) {
  // Omni can reuse connections. Do not count repeated responses from one
  // server as separate members, even if the requests were concurrent.
  const distinct = new Map();
  for (let attempt = 0; attempt < 3; attempt++) {
    const batch = await Promise.all([fetchOne(), fetchOne(), fetchOne()]);
    for (const item of batch) {
      if (!distinct.has(item.start)) distinct.set(item.start, item);
    }
    if (distinct.size >= 3) break;
  }
  return [...distinct.values()];
}

async function settled(tasks) {
  return (await Promise.allSettled(tasks))
    .filter((result) => result.status === "fulfilled")
    .map((result) => result.value);
}

async function boundary(servers) {
  const [etcd, [api = []]] = await Promise.all([
    settled(servers.map(etcdMetrics)),
    settled([collectApi(async () => parseApi(await query(["--raw=/metrics"])))]),
  ]);
  console.log(JSON.stringify({ etcdMembers: etcd.length, apiServers: api.length }));
  assert.equal(etcd.length, 3);
  assert.equal(api.length, 3);
  return { etcd, api };
}

async function sample(tracker, nodes) {
  const [list, summaries] = await Promise.all([
    read("pods", "-n", "arc-runners", "-l", "actions-ephemeral-runner=True"),
    settled(
      names.map(async (name) =>
        JSON.parse(await query(["--raw=/api/v1/nodes/" + name + "/proxy/stats/summary"])),
      ),
    ),
  ]);
  assert(Array.isArray(list.items));
  tracker.sample(nodes, list.items, summaries);
  return list.items.some((pod) =>
    pod.status?.conditions?.some(
      (condition) =>
        condition.type === "PodScheduled" &&
        condition.status === "False" &&
        condition.reason === "Unschedulable",
    ),
  );
}

export function checkUsage(phase, report, unscheduled) {
  assert(!unscheduled && !report.evicted && !report.failed && !report.restarted);
  assert(report.samples >= 3 && report.nodeSamples === report.samples * names.length);
  assert(!report.missingNodeSamples && !report.missingRunnerSamples);
  if (phase === "baseline") {
    assert.equal(report.runnersSeen, 0);
  } else {
    assert.equal(phase, "observe");
    assert(report.maxRunning > 0);
    assert.equal(report.restarted, false);
    assert.equal(report.evicted, false);
    assert.equal(report.failed, false);
  }
}

async function observe(phase) {
  let stage = "phase";
  try {
    assert(phase === "baseline" || phase === "observe");
    stage = "ARC reconciliation, listener and control plane identity";
    const { nodes, servers } = await state();
    stage = "initial member coverage";
    const before = await boundary(servers);
    const tracker = usageTracker();
    const start = Date.now();
    const deadline = start + (phase === "baseline" ? 40_000 : 390_000);
    let unscheduled = false;
    stage = "resource samples";
    do {
      const next = Date.now() + 10_000;
      const pending = await sample(tracker, nodes);
      unscheduled ||= pending;
      if (Date.now() >= deadline) break;
      await Bun.sleep(Math.max(0, next - Date.now()));
    } while (Date.now() < deadline + 10_000);
    const report = tracker.report();
    console.log(JSON.stringify({ start, end: Date.now(), unscheduled, ...report }));
    stage = "final member coverage";
    const after = await boundary(servers);
    stage = "control plane continuity and ARC readiness";
    assert.deepEqual((await state()).servers, servers);
    stage = "histogram deltas";
    const result = summarize(before, after);
    console.log(JSON.stringify(result));
    stage = "control plane thresholds";
    assert(result.pass);
    stage = "scheduling, resource coverage or runner health";
    checkUsage(phase, report, unscheduled);
    console.log(
      "Compare the sample window with the intended GitHub jobs before accepting the result.",
    );
  } catch {
    console.error("ARC observation failed at " + stage + ".");
    process.exitCode = 1;
  }
}

if (import.meta.main) await observe(process.argv[2]);
