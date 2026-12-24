import { expect, test } from "bun:test";
import { checkUsage } from "./arc-observe.js";
import { usageTracker } from "./arc-usage.js";

const mib = 1024 ** 2;
const nodes = ["internal-a", "internal-b", "internal-c"].map((name) => ({ metadata: { name } }));
const pod = (uid, index = 0, phase = "Running") => ({
  metadata: { namespace: "arc-runners", uid, name: "private-pod" },
  spec: { nodeName: nodes[index].metadata.name },
  status: { phase, podIP: "192.0.2.1", containerStatuses: [{ restartCount: 0 }] },
});
const usage = (uid, cpu, memory, disk) => ({
  podRef: { uid, namespace: "arc-runners" },
  cpu: { usageNanoCores: cpu * 1e6 },
  memory: { workingSetBytes: memory * mib },
  "ephemeral-storage": { usedBytes: disk * mib },
});
const summary = (index, pods = []) => ({
  node: {
    nodeName: nodes[index].metadata.name,
    cpu: { usageNanoCores: (index + 1) * 100e6 },
    memory: { workingSetBytes: (4 - index) * 1000 * mib },
    fs: { availableBytes: (10 - index) * 500 * mib },
    runtime: { imageFs: { availableBytes: (3 + index) * 500 * mib } },
  },
  pods,
});

test("track independent extrema and count samples across runner replacements", () => {
  const tracker = usageTracker();
  const one = pod("uid-one");
  const two = pod("uid-two", 1);
  tracker.sample(
    nodes,
    [one, two, one],
    [
      summary(1, [usage("uid-two", 12, 120, 2)]),
      summary(2),
      summary(0, [usage("uid-one", 10, 110, 3)]),
    ],
  );
  const first = tracker.report();
  tracker.sample(
    nodes,
    [one, pod("uid-three", 2)],
    [
      summary(0, [usage("uid-one", 10.5, 150, 1)]),
      summary(1),
      summary(2, [usage("uid-three", 0, 80, 2.5)]),
    ],
  );
  const result = tracker.report();
  expect(first.runnersSeen).toBe(2);
  expect(result).toEqual({
    samples: 2,
    nodeSamples: 6,
    missingNodeSamples: 0,
    runnersSeen: 3,
    maxRunning: 2,
    maxNodeCpuMilli: 300,
    maxNodeMemoryMiB: 4000,
    minNodeFsFreeMiB: 4000,
    minImageFsFreeMiB: 1500,
    maxRunnerCpuMilli: 12,
    maxRunnerMemoryMiB: 150,
    maxRunnerEphemeralMiB: 3,
    evicted: false,
    restarted: false,
    failed: false,
    missingRunnerSamples: false,
    runner1Samples: 2,
    runner2Samples: 1,
    runner3Samples: 1,
  });
  expect(JSON.stringify(result)).not.toMatch(/internal-|private-pod|uid-|192\.0\.2\.1/);
});

test("distinguish an unavailable pod list from idle and ignore stale kubelet rows", () => {
  const tracker = usageTracker();
  tracker.sample(nodes, undefined, []);
  expect(tracker.report()).toMatchObject({
    runnersSeen: null,
    maxRunning: null,
    maxNodeCpuMilli: null,
    minImageFsFreeMiB: null,
    missingNodeSamples: 3,
  });
  tracker.sample(nodes, [], [summary(0, [usage("old", 999, 999, 999)]), summary(1), summary(2)]);
  expect(tracker.report()).toMatchObject({
    maxRunning: 0,
    runnersSeen: 0,
    maxRunnerCpuMilli: null,
    maxNodeCpuMilli: 300,
    nodeSamples: 3,
  });
});

test("missing fields, wrong host, namespace and UID cannot supply runner readings", () => {
  const tracker = usageTracker();
  const bad = usage("uid-one", 999, 999, 999);
  const partial = summary(0, [
    usage("other", 999, 999, 999),
    { ...bad, podRef: { uid: "uid-one", namespace: "other" } },
    usage("uid-one", 0, -1, NaN),
  ]);
  partial.node.runtime = {};
  const unknown = { node: { nodeName: "other", cpu: { usageNanoCores: 999e6 } }, pods: [bad] };
  tracker.sample(nodes, [pod("uid-one")], [unknown, summary(1, [bad]), partial]);
  expect(tracker.report()).toMatchObject({
    nodeSamples: 1,
    missingNodeSamples: 2,
    maxNodeCpuMilli: 200,
    maxRunnerCpuMilli: 0,
    maxRunnerMemoryMiB: null,
    maxRunnerEphemeralMiB: null,
    runner1Samples: 0,
    missingRunnerSamples: true,
  });
});

test("missing status stays unknown and a later complete poll restores coverage", () => {
  const tracker = usageTracker();
  const runner = pod("uid-retry");
  const { metadata, spec } = runner;
  tracker.sample(nodes, [{ metadata, spec }], [null, summary(0, [null])]);
  expect(tracker.report()).toMatchObject({
    runnersSeen: 1,
    maxRunning: null,
    evicted: null,
    restarted: null,
    failed: null,
    missingRunnerSamples: true,
  });
  runner.metadata.deletionTimestamp = "2026-12-21T01:00:00Z";
  runner.status.containerStatuses[0].state = { terminated: { exitCode: 1 } };
  tracker.sample(nodes, [runner], [summary(0, [usage("uid-retry", 0, 0, 0)])]);
  expect(tracker.report()).toMatchObject({
    runner1Samples: 1,
    maxRunning: 0,
    failed: true,
    maxRunnerMemoryMiB: 0,
    missingRunnerSamples: false,
  });
});

test("remember failures, evictions and restarts while bounding per-runner output", () => {
  const tracker = usageTracker();
  const pods = Array.from({ length: 9 }, (_, i) => pod("id" + i, 0, "Pending"));
  pods[0].status.containerStatuses[0].restartCount = 1;
  pods[8].status = { phase: "Failed", reason: "Evicted", message: "sensitive" };
  const rows = pods.map((p) => usage(p.metadata.uid, 1, 1, 1));
  tracker.sample(nodes, pods, [summary(0, rows.slice(0, 8))]);
  expect(tracker.report().missingRunnerSamples).toBe(true);
  tracker.sample(nodes, pods, [summary(0, rows)]);
  tracker.sample(nodes, [], []);
  const result = tracker.report();
  expect(result).toMatchObject({
    runnersSeen: 9,
    maxRunning: 0,
    runner8Samples: 2,
    missingRunnerSamples: false,
    evicted: true,
    restarted: true,
    failed: true,
  });
  expect(result).not.toHaveProperty("runner9Samples");
  for (const value of Object.values(result)) {
    expect(value === null || Number.isFinite(value) || typeof value === "boolean").toBe(true);
  }
});

test("a runner waiting for a host is seen and needs samples only once placed", () => {
  const tracker = usageTracker();
  const waiting = pod("uid-waiting", 0, "Pending");
  waiting.spec = {};
  const running = nodes.map((_, index) => pod("uid-" + index, index));
  const summaries = nodes.map((_, index) => summary(index, [usage("uid-" + index, 1, 1, 1)]));
  tracker.sample(nodes, [waiting], summaries);
  expect(tracker.report()).toMatchObject({ runnersSeen: 1, missingRunnerSamples: false });
  for (let i = 0; i < 3; i++) tracker.sample(nodes, [...running, waiting], summaries);
  const report = tracker.report();
  expect(report).toMatchObject({ runnersSeen: 4, maxRunning: 3 });
  checkUsage("observe", report, false);
  tracker.sample(nodes, [pod("uid-waiting")], summaries);
  expect(tracker.report().missingRunnerSamples).toBe(true);
  expect(() => checkUsage("observe", tracker.report(), false)).toThrow();
});
