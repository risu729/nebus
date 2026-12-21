import { expect, test } from "bun:test";
import { checkUsage, collectApi, localPort, mirrors } from "./arc-observe.js";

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
