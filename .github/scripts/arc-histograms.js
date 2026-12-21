// Only classic Prometheus samples used by the ARC pilot. Never include labels,
// sample text or process identities in errors or in the public summary.
const walName = "etcd_disk_wal_fsync_duration_seconds_bucket";
const apiName = "apiserver_request_duration_seconds_bucket";
const mutating = new Set(["POST", "PUT", "PATCH", "DELETE", "APPLY"]);
// etcd warns above 1 s. Its adjacent bounds are 0.512 and 1.024 s, so use
// the lower one to avoid missing a slow fdatasync between 1 and 1.024 s.
const walBound = 0.512;

function requireSample(ok) {
  if (!ok) throw new Error("Incomplete or inconsistent control plane metrics.");
}

function number(text) {
  requireSample(/^(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(text));
  const value = Number(text);
  requireSample(Number.isFinite(value));
  return value;
}

function scalar(lines, name) {
  const rows = lines.filter((line) => line.startsWith(name) && /\s/.test(line[name.length]));
  requireSample(rows.length === 1);
  return number(rows[0].slice(name.length).trim());
}

function labels(text) {
  const result = new Map();
  const pair = /([a-zA-Z_]\w*)="((?:[^"\\]|\\["\\n])*)"(?:,\s*|$)/y;
  while (pair.lastIndex < text.length) {
    const match = pair.exec(text);
    requireSample(match && !result.has(match[1]));
    result.set(match[1], match[2]);
  }
  return result;
}

function validate(buckets, schema) {
  requireSample(buckets.size > 1 && buckets.has(Infinity));
  requireSample(!schema || buckets.size === schema.size);
  let previous = 0;
  for (const [le, count] of [...buckets].sort(([a], [b]) => a - b)) {
    requireSample(!schema || schema.has(le));
    requireSample(Number.isSafeInteger(count) && count >= previous);
    previous = count;
  }
  return buckets;
}

function histograms(lines, name) {
  const series = new Map();
  for (const line of lines) {
    if (!line.startsWith(name)) continue;
    const row = /^\{(.+)\}\s+(\S+)\s*$/.exec(line.slice(name.length));
    requireSample(row);
    const tags = labels(row[1]);
    if (name === apiName) {
      requireSample(tags.has("verb"));
      if (!mutating.has(tags.get("verb"))) continue;
    }
    const bound = tags.get("le");
    const le = bound === "+Inf" ? Infinity : number(bound);
    tags.delete("le");
    requireSample(name === apiName || tags.size === 0);
    const key = JSON.stringify([...tags].sort());
    if (!series.has(key)) series.set(key, new Map());
    const buckets = series.get(key);
    requireSample(!buckets.has(le));
    buckets.set(le, number(row[2]));
  }
  requireSample(series.size);
  const first = series.values().next().value;
  for (const buckets of series.values()) validate(buckets, first);
  return series;
}

function startTime(lines) {
  const start = scalar(lines, "process_start_time_seconds");
  requireSample(start > 0);
  return start;
}

export function parseEtcd(text) {
  const lines = text.split("\n");
  const start = startTime(lines);
  const leader = scalar(lines, "etcd_server_is_leader");
  const changes = scalar(lines, "etcd_server_leader_changes_seen_total");
  const slowApplies = scalar(lines, "etcd_server_slow_apply_total");
  requireSample(leader === 0 || leader === 1);
  requireSample(Number.isSafeInteger(changes) && Number.isSafeInteger(slowApplies));
  const wal = histograms(lines, walName).values().next().value;
  requireSample(wal.has(walBound));
  return { start, leader: leader === 1, changes, slowApplies, wal };
}

export function parseApi(text) {
  const lines = text.split("\n");
  return { start: startTime(lines), api: histograms(lines, apiName) };
}

function delta(before, after) {
  const diff = new Map();
  for (const [le, count] of after) diff.set(le, count - (before ? before.get(le) : 0));
  return validate(diff, before);
}

// Interpolate between cumulative bounds as in docs/cluster.md#load-test.
function p99Ms(buckets) {
  const rank = 0.99 * buckets.get(Infinity);
  requireSample(rank > 0);
  let lower = 0;
  let below = 0;
  for (const [le, count] of [...buckets].sort(([a], [b]) => a - b)) {
    if (count >= rank) {
      if (le === Infinity) return lower * 1000;
      return (lower + ((le - lower) * (rank - below)) / (count - below)) * 1000;
    }
    lower = le;
    below = count;
  }
  throw new Error("Missing histogram total.");
}

function checkSnapshot({ etcd, api }) {
  for (const members of [etcd, api]) {
    requireSample(members.length === 3 && new Set(members.map((m) => m.start)).size === 3);
  }
  requireSample(etcd.filter((member) => member.leader).length === 1);
  for (const member of etcd) {
    validate(member.wal, etcd[0].wal);
    requireSample(member.wal.has(0.008) && member.wal.has(0.016) && member.wal.has(walBound));
  }
}

export function summarize(before, after) {
  checkSnapshot(before);
  checkSnapshot(after);
  const changes = [];
  const slowApplies = [];
  const over512ms = [];
  const walMs = before.etcd.map((old, index) => {
    const current = after.etcd[index];
    requireSample(current.start === old.start && current.changes >= old.changes);
    requireSample(current.slowApplies >= old.slowApplies);
    changes.push(current.changes - old.changes);
    slowApplies.push(current.slowApplies - old.slowApplies);
    const diff = delta(old.wal, current.wal);
    over512ms.push(diff.get(Infinity) - diff.get(walBound));
    return p99Ms(diff);
  });

  // Omni may reorder the backends. Subtract each series before summing so a
  // disappearing or reset counter cannot hide behind writes to another resource.
  const total = new Map();
  for (const { start, api } of after.api) {
    const old = before.api.find((server) => server.start === start)?.api;
    requireSample(old);
    for (const key of old.keys()) requireSample(api.has(key));
    let writes = 0;
    for (const [key, buckets] of api) {
      const diff = delta(old.get(key), buckets);
      if (total.size) validate(diff, total);
      for (const [le, count] of diff) total.set(le, (total.get(le) ?? 0) + count);
      writes += diff.get(Infinity);
    }
    requireSample(writes > 0);
  }
  // The overflow estimate falls back to the last finite bound. If the
  // histogram ended at 1 s, even an all-overflow sample would appear to pass.
  requireSample(total.has(1) && [...total.keys()].some((le) => Number.isFinite(le) && le > 1));
  const apiMs = p99Ms(validate(total));
  const pass =
    changes.every((count) => count === 0) &&
    slowApplies.every((count) => count === 0) &&
    over512ms.every((count) => count === 0) &&
    before.etcd.every((member, i) => member.leader === after.etcd[i].leader) &&
    walMs.every((ms) => ms < 10) &&
    apiMs <= 1000;
  return { walMs, apiMs, changes, slowApplies, over512ms, pass };
}
