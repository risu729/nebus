import { expect, test } from "bun:test";
import { parseApi, parseEtcd, summarize } from "./arc-histograms.js";

const empty = [0, 0, 0, 0];
const invalid = "Incomplete or inconsistent control plane metrics.";

function etcd(node, counts = empty, slowApplies = 3) {
  const rows = ["8e-3", "0.016", "0.512", "+Inf"].map(
    (le, i) => `etcd_disk_wal_fsync_duration_seconds_bucket{le="${le}"} ${100 + counts[i]}`,
  );
  return [
    `process_start_time_seconds ${node}e+09`,
    `etcd_server_is_leader ${node === 1 ? 1 : 0}`,
    "etcd_server_leader_changes_seen_total 2",
    `etcd_server_slow_apply_total ${slowApplies}`,
    ...rows,
  ].join("\n");
}

function api(verb, counts = empty, base = 0, resource = "pods") {
  return ["0.5", "1", "2", "+Inf"]
    .map((le, i) => {
      const tags = [`verb="${verb}"`, `resource="${resource}"`, `le="${le}"`];
      if (i % 2) tags.reverse();
      return `apiserver_request_duration_seconds_bucket{${tags.join(",")}} ${base + counts[i]}`;
    })
    .join("\n");
}

function server(node, counts = empty, extra = "") {
  return parseApi(
    [`process_start_time_seconds 100.${node}`, api("POST", counts, node * 100), extra].join("\n"),
  );
}

function snapshot(wal = empty, writes = empty) {
  return {
    etcd: [1, 2, 3].map((node) => parseEtcd(etcd(node, wal))),
    api: [1, 2, 3].map((node) => server(node, writes)),
  };
}

const baseline = snapshot();
const fastWal = [395, 400, 400, 400];
const active = () => snapshot(fastWal, [98, 100, 100, 100]);

test("interpolate per-node WAL and merge writes by count across reordered API processes", () => {
  const end = active();
  end.etcd[2] = parseEtcd(etcd(3, [100, 100, 100, 100]));
  end.api = [server(2, [0, 1, 1, 1]), server(3, [0, 0, 1, 1]), server(1, [999, 1000, 1000, 1000])];
  const report = summarize(baseline, end);
  expect(report.pass).toBe(true);
  expect(report.changes).toEqual([0, 0, 0]);
  expect(report.slowApplies).toEqual([0, 0, 0]);
  expect(report.over512ms).toEqual([0, 0, 0]);
  expect(report.walMs.map((ms) => ms.toFixed(2))).toEqual(["9.60", "9.60", "7.92"]);
  expect(report.apiMs).toBeCloseTo((500 * 0.99 * 1002) / 999);
});

test("count new series of all five mutating verbs and exclude reads", () => {
  const end = active();
  const extra = ["POST", "PUT", "PATCH", "DELETE", "APPLY"].map((verb) =>
    api(verb, [0, 0, 1, 1], 0, "leases"),
  );
  extra.push(api("GET", [0, 0, 0, 5000]));
  end.api[0] = server(1, [98, 100, 100, 100], extra.join("\n"));
  expect(summarize(baseline, end).apiMs).toBeCloseTo(1390);
});

test("require WAL strictly below 10 ms but allow API at 1 s, including overflow buckets", () => {
  const end = snapshot(fastWal, [98, 99, 100, 100]);
  expect(summarize(baseline, end).pass).toBe(true);
  end.etcd[1] = parseEtcd(etcd(2, [395, 399, 400, 400]));
  expect(summarize(baseline, end).walMs[1]).toBe(10);
  expect(summarize(baseline, end).pass).toBe(false);
  const slow = snapshot(fastWal, [0, 0, 98, 100]);
  expect(summarize(baseline, slow).apiMs).toBe(2000);
  expect(summarize(baseline, slow).pass).toBe(false);
});

test("fail on new slow applies but ignore earlier warnings", () => {
  const end = active();
  end.etcd[2] = parseEtcd(etcd(3, fastWal, 5));
  const report = summarize(baseline, end);
  expect(report.slowApplies).toEqual([0, 0, 2]);
  expect(report.over512ms).toEqual([0, 0, 0]);
  expect(report.pass).toBe(false);
});

test("exclude the 512 ms bucket itself and fail even on a single slower WAL write", () => {
  const first = snapshot();
  const end = active();
  first.etcd[1] = parseEtcd(etcd(2, [0, 0, 0, 2]));
  end.etcd[1] = parseEtcd(etcd(2, [399, 399, 400, 402]));
  expect(summarize(first, end).pass).toBe(true);
  end.etcd[1] = parseEtcd(etcd(2, [399, 399, 399, 402]));
  const report = summarize(first, end);
  expect(report.walMs[1]).toBeLessThan(10);
  expect(report.slowApplies).toEqual([0, 0, 0]);
  expect(report.over512ms).toEqual([0, 1, 0]);
  expect(report.pass).toBe(false);
});

test("either a leader counter increment or a changed leader fails the interval", () => {
  const end = active();
  end.etcd[1].changes += 2;
  expect(summarize(baseline, end).changes).toEqual([0, 2, 0]);
  expect(summarize(baseline, end).pass).toBe(false);
  end.etcd[1].changes -= 2;
  end.etcd[0].leader = false;
  end.etcd[1].leader = true;
  expect(summarize(baseline, end).pass).toBe(false);
});

test("reject missing, duplicate, non-finite or inconsistent samples without exposing values", () => {
  for (const text of [
    etcd(1).split("\n").slice(1).join("\n"),
    etcd(1) + "\nprocess_start_time_seconds\t1e9",
    etcd(1).replace("is_leader 1", "is_leader 2"),
    etcd(1).replace("total 2", "total -1"),
    etcd(1).replace("total 2", "total 0.5"),
    etcd(1).replace("etcd_server_slow_apply_total 3", ""),
    etcd(1) + "\netcd_server_slow_apply_total 3",
    etcd(1, empty, -1),
    etcd(1, empty, 0.5),
    etcd(1, empty, NaN),
    etcd(1).replace("0.512", "1.024"),
    etcd(1).replace("1e+09", "NaN"),
    etcd(1).replace("+Inf", "0.016"),
    etcd(1).replace("+Inf", "1"),
    etcd(1, [10, 1, 10, 10]),
  ]) {
    expect(() => parseEtcd(text)).toThrow(invalid);
  }
  const good = api("POST");
  for (const text of [
    api("GET"),
    good + "\n" + good,
    good.replace("le=", "private="),
    good.replace('verb="POST"', 'verb="POST",verb="PUT"'),
    good.replace("} 0", "} sensitive"),
    good + "\n" + api("PUT").split("\n").slice(1).join("\n"),
  ]) {
    expect(() => parseApi("process_start_time_seconds 1\n" + text)).toThrow(invalid);
  }
});

test("reject partial coverage, restarts, counter decreases and empty or nonmonotone deltas", () => {
  for (const change of [
    (end) => end.etcd.pop(),
    (end) => end.api.pop(),
    (end) => (end.api[2] = end.api[0]),
    (end) => (end.etcd[2].start = end.etcd[0].start),
    (end) => (end.etcd[0].leader = false),
    (end) => (end.etcd[1].leader = true),
    (end) => (end.etcd[1].changes = 1),
    (end) => (end.etcd[1] = parseEtcd(etcd(2, fastWal, 2))),
    (end) => (end.etcd[1].start += 1),
    (end) => (end.api[1].start += 1),
    (end) => (end.etcd[1] = baseline.etcd[1]),
    (end) => (end.api[1] = baseline.api[1]),
    (end) => end.etcd[1].wal.delete(0.016),
    (end) => (end.etcd[1] = parseEtcd(etcd(2, [-1, 0, 1, 1]))),
  ]) {
    const end = active();
    change(end);
    expect(() => summarize(baseline, end)).toThrow(invalid);
  }
  const first = snapshot();
  first.etcd[1] = parseEtcd(etcd(2, [0, 6, 6, 6]));
  expect(() => summarize(first, active())).toThrow(invalid);
});

test("reject a member missing a finite bucket at both boundaries", () => {
  const first = snapshot();
  const end = active();
  first.etcd[1].wal.delete(0.016);
  end.etcd[1].wal.delete(0.016);
  expect(() => summarize(first, end)).toThrow(invalid);
});

test("another resource cannot mask a vanished series or a reset", () => {
  const first = snapshot();
  first.api[1] = server(2, empty, api("PATCH", empty, 10));
  const end = active();
  expect(() => summarize(first, end)).toThrow(invalid);
  end.api[1] = server(2, [98, 100, 100, 100], api("PATCH", empty, 9));
  expect(() => summarize(first, end)).toThrow(invalid);
});

test("all members missing the same threshold buckets cannot hide slow writes", () => {
  for (const remove of [
    (boundary) => boundary.api.forEach((m) => m.api.forEach((buckets) => buckets.delete(2))),
    (boundary) => boundary.api.forEach((m) => m.api.forEach((buckets) => buckets.delete(1))),
    (boundary) => boundary.etcd.forEach((m) => m.wal.delete(0.016)),
    (boundary) => boundary.etcd.forEach((m) => m.wal.delete(0.008)),
  ]) {
    const first = snapshot();
    const end = snapshot(fastWal, [0, 0, 0, 100]);
    remove(first);
    remove(end);
    expect(() => summarize(first, end)).toThrow(invalid);
  }
});
