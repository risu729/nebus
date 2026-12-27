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
const terraformHost = "nebus-1";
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
  assert.equal(listeners.length, 2);
  assert(listeners.every(ready));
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
    stderr: "pipe",
    env: { ...process.env, KUBECTL_REMOTE_COMMAND_WEBSOCKETS: "false" },
    timeout: seconds * 1000,
    maxBuffer: 8 * 1024 ** 2,
  });
  if (!result.success) {
    const message = result.stderr.toString();
    const kind = /forbidden|unauthorized/i.test(message)
      ? "authorization"
      : /already exists/i.test(message)
        ? "name conflict"
        : /invalid|bad request|strict decoding/i.test(message)
          ? "validation"
          : /timeout|deadline exceeded|timed out/i.test(message) || result.signalCode
            ? "timeout or interruption"
            : "other";
    console.error("Observer command failed (" + kind + ").");
    throw new Error("Observer command failed.");
  }
  return result.stdout;
}

// A fresh hosted runner has no cached OpenAPI documents. Send the fixed
// manifests to their typed endpoints with strict API-server validation.
export function creationPath(resource) {
  const { kind, apiVersion, metadata } = resource;
  const namespace = metadata.namespace;
  const rbac = "rbac.authorization.k8s.io/v1";
  const entries = new Map([
    ["Namespace", ["v1", "namespaces", false]],
    ["ServiceAccount", ["v1", "serviceaccounts", true]],
    ["ClusterRole", [rbac, "clusterroles", false]],
    ["ClusterRoleBinding", [rbac, "clusterrolebindings", false]],
    ["ResourceQuota", ["v1", "resourcequotas", true]],
    ["CiliumNetworkPolicy", ["cilium.io/v2", "ciliumnetworkpolicies", true]],
    ["Pod", ["v1", "pods", true]],
  ]);
  const [version, plural, scoped] = entries.get(kind);
  assert.equal(version, apiVersion);
  assert.equal(scoped, namespace !== undefined);
  assert(/^arc-metrics-[0-9]{1,51}$/.test(scoped ? namespace : metadata.name));
  const base = version === "v1" ? "/api/v1" : "/apis/" + version;
  const path = scoped ? base + "/namespaces/" + namespace : base;
  return path + "/" + plural + "?fieldValidation=Strict";
}

function create(resource) {
  const output = command(
    ["create", "--raw=" + creationPath(resource), "-f", "-", "--request-timeout=10s"],
    JSON.stringify(resource),
  );
  const created = JSON.parse(output.toString());
  assert.equal(created.kind, resource.kind);
  assert.equal(created.metadata.name, resource.metadata.name);
  assert.equal(created.metadata.namespace, resource.metadata.namespace);
  assert(created.metadata.uid);
  return created;
}

export function checkNoLeftovers(execute = command) {
  const result = execute(
    ["get", "namespaces,clusterroles,clusterrolebindings", "-o", "name", "--request-timeout=10s"],
    undefined,
    22,
  );
  assert(
    !result
      .toString()
      .split("\n")
      .some((line) => /\/arc-metrics-[0-9]+$/.test(line.trim())),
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

export function installClient(namespace, submit = create, execute = command, report = () => {}) {
  const objects = resources(namespace);
  const pod = objects.pop();
  assert.equal(pod.kind, "Pod");
  for (const object of objects) {
    report("metrics " + object.kind + " creation");
    submit(object);
  }
  const name = namespace.metadata.name;
  report("metrics quota readiness");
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
  report("metrics pod creation");
  const created = submit(pod);
  assert(created.metadata.uid);
  report("metrics pod readiness");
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
  return unscheduled(list.items);
}

// Extra runners wait while every host of their set already has one.
export function unscheduled(pods) {
  const busy = new Set(
    pods
      .filter((pod) => !["Succeeded", "Failed"].includes(pod.status?.phase))
      .map((pod) => pod.spec?.nodeName)
      .filter(Boolean),
  );
  return pods.some(
    (pod) =>
      pod.status?.conditions?.some(
        (condition) =>
          condition.type === "PodScheduled" &&
          condition.status === "False" &&
          condition.reason === "Unschedulable",
      ) &&
      names.some(
        (name) =>
          !busy.has(name) &&
          (name === terraformHost) ===
            (pod.spec?.nodeSelector?.["kubernetes.io/hostname"] === terraformHost),
      ),
  );
}

export function checkUsage(phase, report, stuck) {
  assert(!stuck && !report.evicted && !report.failed && !report.restarted);
  assert(report.samples >= 3 && report.nodeSamples === report.samples * names.length);
  assert(!report.missingNodeSamples && !report.missingRunnerSamples);
  if (phase === "baseline") {
    // Each set keeps one runner ready. A job would use much more CPU.
    assert(report.runnersSeen <= 2);
    assert((report.maxRunnerCpuMilli ?? 0) < 100);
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
    stage = "check for leftover metrics namespaces or grants";
    checkNoLeftovers();
    console.log("No prior metrics namespace or grants remain.");
    stage = "new isolated metrics namespace";
    const requested = namespaceFor(process.env.GITHUB_RUN_ID);
    namespace = create(requested);
    const name = requested.metadata.name;
    assert.equal(namespace.metadata.name, name);
    stage = "restricted metrics client installation";
    const uid = installClient(namespace, create, command, (value) => {
      stage = value;
    });
    stage = "admitted metrics pod";
    await validateClient(name, uid);
    stage = "initial API and etcd coverage";
    const before = await boundary(servers, name, addresses);
    const tracker = usageTracker();
    const start = Date.now();
    stage = "sampling budget";
    const deadline = sampleDeadline(phase, jobSeconds, start);
    let stuck = false;
    let waited = false;
    stage = "resource samples";
    do {
      const next = Date.now() + 10_000;
      // One sample can fall between a runner's end and the next one's placement.
      const waiting = await sample(tracker, nodes);
      stuck ||= waiting && waited;
      waited = waiting;
      if (Date.now() >= deadline) break;
      await Bun.sleep(Math.max(0, Math.min(next, deadline) - Date.now()));
    } while (Date.now() <= deadline);
    const report = tracker.report();
    console.log(JSON.stringify({ start, end: Date.now(), unscheduled: stuck, ...report }));
    stage = "final API and etcd coverage";
    await validateClient(name, uid);
    const after = await boundary(servers, name, addresses);
    stage = "histogram deltas";
    const result = summarize(before, after);
    console.log(JSON.stringify(result));
    // A merge during the window fails this, so print the measurements first.
    stage = "control plane continuity and ARC readiness";
    const current = await state();
    assert.deepEqual(current.servers, servers);
    assert.deepEqual(current.addresses, addresses);
    stage = "control plane thresholds";
    assert(result.pass);
    stage = "scheduling, resource coverage or runner health";
    checkUsage(phase, report, stuck);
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
