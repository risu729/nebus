import { expect, test } from "bun:test";
import { gzipSync } from "node:zlib";
import {
  checkUsage,
  checkNoLeftovers,
  creationPath,
  cleanupClient,
  decodeApi,
  installClient,
  sampleDeadline,
  unscheduled,
  localPort,
  mirrors,
} from "./arc-observe.js";

import { namespaceFor } from "./arc-client.js";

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
  checkUsage("baseline", { ...active, runnersSeen: 2, maxRunnerCpuMilli: 5 }, false);
  for (const change of [{ runnersSeen: 3 }, { maxRunnerCpuMilli: 390 }])
    expect(() => checkUsage("baseline", { ...active, ...change }, false)).toThrow();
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

test("extra runners may wait only while every host of their set has a runner", () => {
  const waiting = {
    spec: {},
    status: {
      phase: "Pending",
      conditions: [{ type: "PodScheduled", status: "False", reason: "Unschedulable" }],
    },
  };
  const running = [1, 2, 3].map((n) => ({
    spec: { nodeName: "nebus-" + n },
    status: { phase: "Running" },
  }));
  const terraform = {
    ...waiting,
    spec: { nodeSelector: { "kubernetes.io/hostname": "nebus-1" } },
  };
  expect(unscheduled([...running, waiting])).toBe(false);
  expect(unscheduled(running)).toBe(false);
  expect(unscheduled([...running, waiting, terraform])).toBe(false);
  // nebus-1 is free.
  expect(unscheduled([...running.slice(1), waiting])).toBe(false);
  expect(unscheduled([...running.slice(1), terraform])).toBe(true);
  // nebus-3 is free.
  expect(unscheduled([...running.slice(0, 2), terraform])).toBe(false);
  running[2].status.phase = "Succeeded";
  expect(unscheduled([...running, waiting])).toBe(true);
});

test("decode exactly three complete API histograms with distinct starts", () => {
  function packet(starts) {
    return gzipSync(
      JSON.stringify(
        starts.map((start) =>
          [
            "process_start_time_seconds " + start,
            ...["1", "2", "+Inf"].map(
              (le) => 'apiserver_request_duration_seconds_bucket{verb="POST",le="' + le + '"} 3',
            ),
          ].join("\n"),
        ),
      ),
    );
  }
  expect(decodeApi(packet([1, 2, 3])).map((r) => r.start)).toEqual([1, 2, 3]);
  for (const bad of [
    packet([1, 1, 3]),
    packet([1, 2]),
    packet([1, 2, 3, 4]),
    packet([0, 1, 2]),
    packet([1, 2, 3]).subarray(0, 12),
    gzipSync("private"),
  ])
    expect(() => decodeApi(bad)).toThrow();
});

function createdNamespace() {
  const ns = namespaceFor("7654");
  ns.metadata.uid = "uid-1";
  return ns;
}

test("submit isolation and grants before the pod, then wait for readiness", () => {
  const submitted = [];
  const execute = [];
  const id = installClient(
    createdNamespace(),
    (obj) => {
      submitted.push(obj);
      return { metadata: { uid: "client-id" } };
    },
    (args) => execute.push(args),
  );
  expect(id).toBe("client-id");
  const ns = "/namespaces/arc-metrics-7654/";
  const rbac = "/apis/rbac.authorization.k8s.io/v1/";
  expect([createdNamespace(), ...submitted].map(creationPath)).toEqual(
    [
      "/api/v1/namespaces",
      "/api/v1" + ns + "serviceaccounts",
      rbac + "clusterroles",
      rbac + "clusterrolebindings",
      "/api/v1" + ns + "resourcequotas",
      "/apis/cilium.io/v2" + ns + "ciliumnetworkpolicies",
      "/api/v1" + ns + "pods",
    ].map((url) => url + "?fieldValidation=Strict"),
  );
  expect(() => creationPath({ ...submitted[0], apiVersion: "other" })).toThrow();
  expect(() => creationPath({ ...submitted[0], kind: "Secret" })).toThrow();
  expect(() => creationPath({ ...submitted[0], metadata: { namespace: "other" } })).toThrow();
  expect(() => creationPath({ ...createdNamespace(), metadata: { name: "other" } })).toThrow();
  expect(execute[0]).toContain("resourcequota/metrics");
  expect(execute[1]).toContain("pod/client");
  let count = 0;
  expect(() =>
    installClient(createdNamespace(), () => {
      count++;
      throw new Error();
    }),
  ).toThrow();
  expect(count).toBe(1);
});

test("delete only the namespace created here by UID and check all grants are gone", () => {
  const calls = [];
  const record = (args, input) => {
    calls.push([args, input]);
    return Buffer.alloc(0);
  };
  cleanupClient(createdNamespace(), record);
  expect(calls).toHaveLength(2);
  expect(calls[0][0]).toContain("--raw=/api/v1/namespaces/arc-metrics-7654");
  expect(JSON.parse(calls[0][1]).preconditions).toEqual({ uid: "uid-1" });
  expect(calls[1][0]).toContain("clusterrolebinding/arc-metrics-7654");
  expect(calls[1][0]).toContain("clusterrole/arc-metrics-7654");
  expect(calls[1][0]).toContain("namespace/arc-metrics-7654");
  expect(() => cleanupClient(namespaceFor("12345"), record)).toThrow();
  expect(() => cleanupClient({ metadata: { name: "other", uid: "uid-1" } }, record)).toThrow();
  expect(calls).toHaveLength(2);
  expect(() =>
    cleanupClient(createdNamespace(), () => {
      throw new Error();
    }),
  ).toThrow();
});

test("shorten the observation before cutting into cleanup time", () => {
  const start = "1700000000";
  const now = Number(start) * 1000;
  expect(sampleDeadline("baseline", start, now)).toBe(now + 40_000);
  expect(sampleDeadline("observe", start, now)).toBe(now + 390_000);
  expect(sampleDeadline("observe", start, now + 110_000)).toBe(now + 435_000);
  expect(() => sampleDeadline("observe", start, now + 396_000)).toThrow();
  expect(() => sampleDeadline("baseline", start, now - 1)).toThrow();
  expect(() => sampleDeadline("baseline", undefined, now)).toThrow();
});

test("refuse to start with a leftover namespace, role or binding", () => {
  checkNoLeftovers(() => Buffer.from("namespace/arc-runners\nclusterrole/view\n"));
  for (const type of [
    "namespace",
    "clusterrole.rbac.authorization.k8s.io",
    "clusterrolebinding.rbac.authorization.k8s.io",
  ]) {
    expect(() => checkNoLeftovers(() => Buffer.from(type + "/arc-metrics-7654\n"))).toThrow();
  }
  expect(() =>
    checkNoLeftovers(() => {
      throw new Error();
    }),
  ).toThrow();
});
