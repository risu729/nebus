// Run only in the owner-dispatched hosted observer. Never print kubectl
// output, identifiers, metrics text, labels, URLs or caught errors.
import { strict as assert } from "node:assert";
import { execFile } from "node:child_process";
import { readFileSync } from "node:fs";
import { get } from "node:http";
import { promisify } from "node:util";
import { gunzipSync } from "node:zlib";
import { apiAddresses, namespaceFor, resources } from "./arc-client.js";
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
  const [nodes, pods, system, slices, ...releases] = await Promise.all([
    read("nodes"),
    read("pods", "-n", "kube-system", "-l", "component=kube-apiserver"),
    read("pods", "-n", "arc-systems"),
    read(
      "endpointslices.discovery.k8s.io",
      "-n",
      "default",
      "-l",
      "kubernetes.io/service-name=kubernetes",
    ),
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
  return { nodes: nodes.items, servers, addresses: apiAddresses(nodes.items, slices.items) };
}

export function localPort(line) {
  const match = /^Forwarding from 127\.0\.0\.1:(\d+) -> 2381$/.exec(line);
  const port = Number(match?.[1]);
  assert(Number.isInteger(port) && port > 1024 && port <= 65535);
  return port;
}

function metrics(port, counts) {
  const signal = AbortSignal.timeout(18_000);
  return new Promise((resolve, reject) => {
    const request = get(
      {
        hostname: "127.0.0.1",
        port,
        path: "/metrics",
        agent: false,
        signal,
      },
      (res) => {
        let body = "";
        res.on("error", reject);
        if (res.statusCode !== 200) {
          counts.httpErrors++;
          res.destroy();
          reject(new Error("Metrics unavailable."));
          return;
        }
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
          if (body.length > 8 * 1024 ** 2) {
            counts.oversize++;
            res.destroy(new Error("Response too large."));
          }
        });
        res.on("end", () => resolve(body));
      },
    );
    request.on("error", (error) => {
      if (signal.aborted) counts.timeouts++;
      reject(error);
    });
  });
}

// Talos binds etcd's monitoring endpoint only on loopback. A short-lived
// local forward to the validated host-network mirror needs no workload,
// node configuration or RBAC changes. No arguments come from dispatch.
async function etcdMetrics({ pod }, counts) {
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
      timeout: 30_000,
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
    counts.forwarded++;
    const text = await metrics(port, counts);
    counts.received++;
    if (/^process_start_time_seconds /m.test(text)) counts.startTimes++;
    if (/^etcd_server_is_leader /m.test(text)) counts.leaders++;
    if (/^etcd_server_leader_changes_seen_total /m.test(text)) counts.leaderChanges++;
    if (/^etcd_server_slow_apply_total /m.test(text)) counts.slowApplies++;
    if (/^etcd_disk_wal_fsync_duration_seconds_bucket\{/m.test(text)) counts.wal++;
    return parseEtcd(text);
  } finally {
    child.kill();
    await child.exited;
  }
}

// No shell, no credentials passed to exec, no publication of client output.
// Use the standard Kubernetes exec channel for the three filtered histograms.
function command(args, input, seconds = 12) {
  const result = Bun.spawnSync(["kubectl", ...args], {
    stdin: input === undefined ? "ignore" : Buffer.from(input),
    stdout: "pipe",
    stderr: "ignore",
    env: { ...process.env, KUBECTL_REMOTE_COMMAND_WEBSOCKETS: "false" },
    timeout: seconds * 1000,
    maxBuffer: 8 * 1024 ** 2,
  });
  assert(result.success);
  return result.stdout;
}

function create(resource) {
  return command(
    ["create", "-f", "-", "-o", "json", "--request-timeout=10s"],
    JSON.stringify(resource),
  );
}

export function decodeApi(output) {
  const raw = gunzipSync(output, { maxOutputLength: 32 * 1024 ** 2 });
  const texts = JSON.parse(raw.toString("utf8"));
  assert(Array.isArray(texts) && texts.length === 3);
  const result = texts.map(parseApi);
  assert.equal(new Set(result.map((r) => r.start)).size, 3);
  return result;
}

function apiSnapshot(name, addresses) {
  // Input is exactly the validated IP array and the reviewed client. The
  // projected identity stays inside the temporary Restricted pod.
  const script = readFileSync(".github/scripts/arc-metrics.py", "utf8");
  const source = "addresses = " + JSON.stringify(addresses) + "\n" + script;
  const data = command(
    ["-n", name, "exec", "-i", "client", "-c", "check", "--", "python", "-I", "-B", "-"],
    source,
    26,
  );
  return decodeApi(data);
}

export function cleanupClient({ metadata: { name, uid } }, execute = command) {
  // Delete only the namespace this run created. Both cluster-scoped
  // objects are owned by its UID and must disappear with the namespace.
  assert(/^arc-metrics-[0-9]+$/.test(name) && uid);
  execute(
    ["delete", "--raw=/api/v1/namespaces/" + name, "-f", "-"],
    JSON.stringify({ apiVersion: "v1", kind: "DeleteOptions", preconditions: { uid } }),
  );
  const targets = ["namespace/" + name, "clusterrolebinding/" + name, "clusterrole/" + name];
  const deadline = Date.now() + 30_000;
  do {
    const left = execute([
      "get",
      ...targets,
      "--ignore-not-found",
      "-o",
      "name",
      "--request-timeout=5s",
    ]);
    if (!left.toString().trim()) return;
    Bun.sleepSync(1000);
  } while (Date.now() < deadline);
  throw new Error("Client cleanup incomplete.");
}

export function installClient(namespace, submit = create, execute = command) {
  const objects = resources(namespace);
  const pod = objects.pop();
  assert.equal(pod.kind, "Pod");
  submit({ apiVersion: "v1", kind: "List", items: objects });
  const name = namespace.metadata.name;
  // Quota admission can reject a pod until the controller publishes status.
  execute(
    [
      "wait",
      "-n",
      name,
      "--for=jsonpath={.status.hard.pods}=1",
      "resourcequota/metrics",
      "--timeout=10s",
    ],
    undefined,
    14,
  );
  const created = JSON.parse(submit(pod).toString());
  assert(created.metadata.uid);
  execute(
    ["wait", "-n", name, "--for=condition=Ready", "pod/client", "--timeout=35s"],
    undefined,
    40,
  );
  return created.metadata.uid;
}

async function validateClient(name, uid) {
  const pod = await read("pod/client", "-n", name);
  assert(ready(pod) && pod.metadata.uid === uid);
  assert.equal(pod.spec.serviceAccountName, "metrics");
  assert.equal(pod.spec.containers.length, 1);
  assert.equal(pod.status.containerStatuses[0].restartCount, 0);
}

async function settled(tasks) {
  return (await Promise.allSettled(tasks))
    .filter((result) => result.status === "fulfilled")
    .map((result) => result.value);
}

async function boundary(servers, name, addresses) {
  const api = apiSnapshot(name, addresses);
  const member = {
    forwarded: 0,
    httpErrors: 0,
    timeouts: 0,
    oversize: 0,
    received: 0,
    startTimes: 0,
    leaders: 0,
    leaderChanges: 0,
    slowApplies: 0,
    wal: 0,
  };
  const etcd = await settled(servers.map((server) => etcdMetrics(server, member)));
  console.log(JSON.stringify({ etcdMembers: etcd.length, apiServers: api.length, member }));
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

// Keep at least 165 seconds for the last poll, both snapshots, cleanup
// and the outer cluster check. The job and the temporary identity last 10m.
export function sampleDeadline(phase, jobSeconds, now) {
  assert(/^[0-9]{10}$/.test(jobSeconds));
  const jobStart = Number(jobSeconds) * 1000;
  assert(now >= jobStart);
  const latest = jobStart + 435_000;
  assert(latest - now >= 40_000);
  return Math.min(latest, now + (phase === "baseline" ? 40_000 : 390_000));
}

async function observe(phase) {
  let stage = "phase";
  let namespace;
  function cleanup() {
    if (!namespace) return;
    try {
      cleanupClient(namespace);
      console.log("Metrics namespace and cluster grants removed.");
    } catch {
      console.error(
        "Metrics client cleanup incomplete. Check the run namespace and cluster grants.",
      );
      process.exitCode = 1;
    }
  }
  function interrupt() {
    cleanup();
    process.exit(1);
  }
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  try {
    assert(phase === "baseline" || phase === "observe");
    stage = "ARC reconciliation, listener and control plane identity";
    const { nodes, servers, addresses } = await state();
    stage = "remaining job budget";
    const jobSeconds = process.env.ARC_JOB_START;
    sampleDeadline(phase, jobSeconds, Date.now() + 180_000);
    stage = "new isolated metrics namespace";
    const requested = namespaceFor(process.env.GITHUB_RUN_ID);
    namespace = JSON.parse(create(requested).toString());
    const name = requested.metadata.name;
    assert.equal(namespace.metadata.name, name);
    stage = "restricted metrics client installation";
    const uid = installClient(namespace);
    await validateClient(name, uid);
    stage = "initial API and etcd coverage";
    const before = await boundary(servers, name, addresses);
    const tracker = usageTracker();
    const start = Date.now();
    stage = "sampling budget";
    const deadline = sampleDeadline(phase, jobSeconds, start);
    let unscheduled = false;
    stage = "resource samples";
    do {
      const next = Date.now() + 10_000;
      const pending = await sample(tracker, nodes);
      unscheduled ||= pending;
      if (Date.now() >= deadline) break;
      await Bun.sleep(Math.max(0, Math.min(next, deadline) - Date.now()));
    } while (Date.now() <= deadline);
    const report = tracker.report();
    console.log(JSON.stringify({ start, end: Date.now(), unscheduled, ...report }));
    stage = "control plane continuity and ARC readiness";
    const current = await state();
    assert.deepEqual(current.servers, servers);
    assert.deepEqual(current.addresses, addresses);
    await validateClient(name, uid);
    stage = "final API and etcd coverage";
    const after = await boundary(servers, name, addresses);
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
  } finally {
    cleanup();
    process.off("SIGTERM", interrupt);
    process.off("SIGINT", interrupt);
  }
}

if (import.meta.main) await observe(process.argv[2]);
