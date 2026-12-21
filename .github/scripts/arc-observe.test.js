import { expect, test } from "bun:test";
import { apiMetrics, checkUsage, collectApi, localPort, mirrors } from "./arc-observe.js";

const conditions = [{ type: "Ready", status: "True" }];
const nodes = [1, 2, 3].map((n) => ({
  metadata: { name: "nebus-" + n, uid: "node-" + n },
  status: { conditions },
}));
const pods = nodes.map(({ metadata: { name, uid } }) => ({
  metadata: {
    namespace: "kube-system",
    name: "kube-apiserver-" + name,
    uid: "pod-" + uid,
    ownerReferences: [{ apiVersion: "v1", kind: "Node", controller: true, name, uid }],
    annotations: { "kubernetes.io/config.mirror": "mirror" },
    labels: { component: "kube-apiserver" },
  },
  spec: { nodeName: name, hostNetwork: true, containers: [{ name: "kube-apiserver" }] },
  status: {
    conditions,
    containerStatuses: [
      {
        name: "kube-apiserver",
        ready: true,
        state: { running: {} },
        containerID: "container-" + uid,
        restartCount: 1,
      },
    ],
  },
}));

test("bind only ready control plane mirrors to the current node identities", () => {
  const expected = mirrors(nodes, pods);
  expect(mirrors([...nodes].reverse(), [...pods].reverse())).toEqual(expected);
  expect(expected.map((server) => server.pod)).toEqual(pods.map((p) => p.metadata.name));
  expect(() => mirrors(nodes, pods.slice(1))).toThrow();
  expect(() => mirrors(nodes, [pods[1], ...pods.slice(1)])).toThrow();
  for (const mutate of [
    (pod) => {
      pod.metadata.name = "other";
    },
    (pod) => {
      pod.spec.hostNetwork = false;
    },
    (pod) => {
      pod.metadata.annotations = {};
    },
    (pod) => {
      pod.metadata.ownerReferences[0].uid = "wrong";
    },
    (pod) => {
      pod.metadata.ownerReferences[0].controller = false;
    },
    (pod) => {
      pod.status.conditions = [];
    },
    (pod) => {
      pod.status.containerStatuses[0].ready = false;
    },
    (pod) => {
      pod.metadata.deletionTimestamp = "now";
    },
  ]) {
    const changed = structuredClone(pods);
    mutate(changed[0]);
    expect(() => mirrors(nodes, changed)).toThrow();
  }
  const restarted = structuredClone(pods);
  restarted[0].status.containerStatuses[0].restartCount++;
  expect(mirrors(nodes, restarted)).not.toEqual(expected);
});

test("accept only kubectl's exact ephemeral loopback port for etcd metrics", () => {
  const line = "Forwarding from 127.0.0.1:43728 -> 2381";
  expect(localPort(line)).toBe(43728);
  for (const other of [
    line.replace("127.0.0.1", "0.0.0.0"),
    line.replace("2381", "2380"),
    line.replace("43728", "65536"),
    line.replace("43728", "80"),
    line + "suffix",
    "unavailable",
  ])
    expect(() => localPort(other)).toThrow();
});

test("duplicate API backends never inflate coverage or cause unbounded requests", async () => {
  let calls = 0;
  const results = await collectApi(async () => ({ start: ++calls > 3 ? calls % 3 : 0 }));
  expect(results).toHaveLength(3);
  expect(calls).toBe(6);
  calls = 0;
  expect(
    await collectApi(async () => {
      calls++;
      return { start: 1 };
    }),
  ).toHaveLength(1);
  expect(calls).toBe(9);
});

test("a baseline must be idle and a measurement needs healthy runner samples", () => {
  const base = {
    samples: 4,
    nodeSamples: 12,
    runnersSeen: 0,
    missingNodeSamples: 0,
    missingRunnerSamples: false,
  };
  const active = {
    ...base,
    runnersSeen: 1,
    maxRunning: 1,
    failed: false,
    restarted: false,
    evicted: false,
  };
  checkUsage("baseline", base, false);
  checkUsage("observe", active, false);
  expect(() => checkUsage("baseline", active, false)).toThrow();
  expect(() => checkUsage("observe", base, false)).toThrow();
  expect(() => checkUsage("observe", active, true)).toThrow();
  for (const change of [
    { nodeSamples: 10 },
    { failed: true },
    { restarted: true },
    { evicted: true },
    { missingRunnerSamples: true },
    { missingNodeSamples: 1 },
    { restarted: null },
  ])
    expect(() => checkUsage("observe", { ...active, ...change }, false)).toThrow();
});

test("retain valid API samples when a sibling request fails", async () => {
  const results = [1, 2, 0, 1, 2, 3];
  const batch = await collectApi(async () => {
    const start = results.shift();
    if (!start) throw new Error("unavailable");
    return { start };
  });
  expect(batch).toEqual([{ start: 1 }, { start: 2 }, { start: 3 }]);
  expect(results).toHaveLength(0);
  let calls = 0;
  const empty = await collectApi(async () => {
    calls++;
    throw new Error("unavailable");
  });
  expect(empty).toHaveLength(0);
  expect(calls).toBe(3);
});

test("count transport, parsing and coverage separately without raw errors", async () => {
  const stats = {
    attempted: 0,
    received: 0,
    timeouts: 0,
    denied: 0,
    oversize: 0,
    startTimes: 0,
    buckets: 0,
    parsed: 0,
  };
  for (const error of [
    { stderr: "private timeout detail" },
    { stderr: "Forbidden (private)" },
    { code: "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" },
  ]) {
    await expect(
      apiMetrics(stats, async () => {
        throw error;
      }),
    ).rejects.toThrow("API metrics unavailable.");
  }
  await expect(apiMetrics(stats, async () => "private")).rejects.toThrow(
    "Incomplete or inconsistent",
  );
  const metrics = [
    "process_start_time_seconds 1",
    ...["1", "2", "+Inf"].map(
      (le) => 'apiserver_request_duration_seconds_bucket{verb="POST",le="' + le + '"} 3',
    ),
  ].join("\n");
  expect((await apiMetrics(stats, async () => metrics)).start).toBe(1);
  expect(stats).toEqual({
    attempted: 5,
    received: 2,
    timeouts: 1,
    denied: 1,
    oversize: 1,
    startTimes: 1,
    buckets: 1,
    parsed: 1,
  });
});
