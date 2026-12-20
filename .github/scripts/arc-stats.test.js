import { expect, test } from "bun:test";
import { reportPreflight } from "./arc-stats.js";

const pod = {
  metadata: { uid: "probe-id", creationTimestamp: "2026-12-20T10:00:00Z" },
  spec: { nodeName: "private-host" },
  status: {
    conditions: [
      { type: "PodScheduled", status: "True", lastTransitionTime: "2026-12-20T10:00:02Z" },
      { type: "Ready", status: "True", lastTransitionTime: "2026-12-20T10:00:12Z" },
    ],
    containerStatuses: [{ state: { running: { startedAt: "2026-12-20T10:00:05Z" } } }],
  },
};
const host = {
  metadata: { name: pod.spec.nodeName },
  status: {
    capacity: { cpu: "1", memory: "8Gi", "ephemeral-storage": "20971520Ki" },
    allocatable: { cpu: "950m", memory: "7168Mi", "ephemeral-storage": "17179869184" },
  },
};
const mib = 1024 ** 2;
const node = {
  nodeName: pod.spec.nodeName,
  cpu: { usageNanoCores: 200e6 },
  memory: { workingSetBytes: 1250 * mib },
  fs: { availableBytes: 8000 * mib },
  runtime: { imageFs: { availableBytes: 7000 * mib } },
};
const probe = {
  podRef: { namespace: "arc-runners", uid: pod.metadata.uid },
  cpu: { usageNanoCores: 3e6 },
  memory: { workingSetBytes: 84 * mib },
  "ephemeral-storage": { usedBytes: 2 * mib },
};
const other = {
  ...probe,
  podRef: { namespace: "arc-runners", uid: "unrelated" },
  cpu: { usageNanoCores: 999e6 },
};

function observe(read, elapsed = 0) {
  const lines = [];
  reportPreflight([pod], [host], performance.now() - elapsed, read, {
    wait: () => {},
    log: (line) => lines.push(line),
  });
  const result = lines.join("\n");
  expect(result).not.toMatch(/private-host|probe-id|unrelated|999\.0|sensitive/);
  return result;
}

test("report placement and two kubelet snapshots for the current pod only", () => {
  const result = observe(() => ({ node, pods: [other, probe] }));
  expect(result).toContain("scheduling 2.0, container start 5.0, Ready 12.0");
  expect(result).toContain(
    "CPU (m) 950.0/50.0, memory (MiB) 7168.0/1024.0, ephemeral (MiB) 16384.0/4096.0",
  );
  expect(result).toContain("sample 1. CPU (m) node/pod 200.0/3.0");
  expect(result).toContain("sample 2. CPU (m) node/pod 200.0/3.0");
  expect(result).toContain("working set (MiB) node/pod 1250.0/84.0");
  expect(result).toContain("ephemeral used (MiB) 2.0");
  expect(result).toContain("filesystem free (MiB) 8000.0/7000.0");
});

test("missing fields and unrelated pods never substitute zero or another workload", () => {
  const result = observe(() => ({
    node: { nodeName: node.nodeName, cpu: { usageNanoCores: 0 } },
    pods: [other, { ...probe, podRef: { namespace: "other", uid: pod.metadata.uid } }],
  }));
  expect(result).toContain("CPU (m) node/pod 0.0/n/a");
  expect(result).toContain("working set (MiB) node/pod n/a/n/a");
  expect(result).toContain("ephemeral used (MiB) n/a");
  expect(result).toContain("filesystem free (MiB) n/a/n/a");
});

test("a denied request, wrong node or slow start cannot block the placement result", () => {
  const denied = observe(() => {
    throw new Error("sensitive");
  });
  expect(denied).toContain("sample 2. unavailable");
  expect(observe(() => ({ node: { nodeName: "other" }, pods: [probe] }))).toContain("unavailable");
  let calls = 0;
  expect(
    observe(() => {
      calls++;
    }, 160_000),
  ).toContain("unavailable within the time budget");
  expect(calls).toBe(0);
});
