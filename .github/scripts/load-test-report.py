#!/usr/bin/env python3
"""Reports the load test of docs/cluster.md#load-test in Markdown.

Reads the directory that .github/scripts/load-test.sh writes: windows.tsv (scenario,
start, end in Unix seconds), <scenario>-start-<node>.prom and <scenario>-end-<node>.prom
(metrics), fio-<node>.json (etcd's fio run), etcd-*.log (etcd's logs) and churn.log.
Exits 1 when a pass criterion fails.
"""

import json
import math
import re
import sys
from datetime import datetime
from pathlib import Path

FSYNC_LIMIT = 0.010  # seconds; etcd FAQ
API_LIMIT = 1.0  # seconds; Kubernetes API call latency SLO
MUTATING = {"POST", "PUT", "PATCH", "DELETE", "APPLY"}
WARNINGS = ("slow fdatasync", "took too long")
LINE = re.compile(r"^([A-Za-z_:][\w:]*)(?:\{(.*)\})?\s+(\S+)")
LABEL = re.compile(r'(\w+)="((?:[^"\\]|\\.)*)"')


def parse(path):
    """Returns the leader-change counter and the two histograms of one snapshot."""
    leader = None
    fsync = {}
    api = {}
    for line in path.read_text().splitlines():
        match = LINE.match(line)
        if not match:
            continue
        name, labels, value = match.group(1), dict(LABEL.findall(match.group(2) or "")), float(match.group(3))
        if name == "etcd_server_leader_changes_seen_total":
            leader = value
        elif name == "etcd_disk_wal_fsync_duration_seconds_bucket":
            fsync[float(labels["le"])] = value
        elif name == "apiserver_request_duration_seconds_bucket" and labels.get("verb") in MUTATING:
            le = float(labels["le"])
            api[le] = api.get(le, 0) + value
    return leader, fsync, api


def delta(start, end):
    """Like Prometheus's increase(): a counter that went down was reset by a restart."""
    if start is None or end is None:
        return None, False
    if end < start:
        return end, True
    return end - start, False


def histogram_delta(start, end):
    if not start or not end:
        return None
    if end.get(math.inf, 0) < start.get(math.inf, 0):
        return dict(end)
    return {le: end[le] - start.get(le, 0) for le in end}


def quantile(q, buckets):
    """Prometheus's histogram_quantile() over cumulative buckets."""
    if not buckets or buckets.get(math.inf, 0) == 0:
        return None
    rank = q * buckets[math.inf]
    lower, below = 0.0, 0.0
    for le in sorted(buckets):
        count = buckets[le]
        if count >= rank:
            if math.isinf(le):
                return lower
            return lower + (le - lower) * (rank - below) / (count - below) if count > below else le
        lower, below = le, count
    return lower


def merge(histograms):
    total = {}
    for histogram in histograms:
        for le, count in histogram.items():
            total[le] = total.get(le, 0) + count
    return total


def timestamp(text):
    return datetime.fromisoformat(text.replace("Z", "+00:00")).timestamp()


def etcd_warnings(directory):
    """Returns the times of etcd's warnings, each line of a node's log counted once."""
    lines = set()
    for path in directory.glob("etcd-*.log"):
        node = "-".join(path.stem.split("-")[-2:])  # etcd-<scenario>-nebus-<n>
        lines.update((node, line) for line in path.read_text(errors="replace").splitlines())
    times = []
    for _, line in lines:
        if "{" not in line:
            continue
        try:
            entry = json.loads(line[line.index("{"):])
        except ValueError:
            continue
        if any(warning in str(entry.get("msg", "")) for warning in WARNINGS) and "ts" in entry:
            times.append(timestamp(entry["ts"]))
    return times


def churn(directory):
    """Returns (time, created, deleted) for every line of churn.sh's log."""
    path = directory / "churn.log"
    if not path.exists():
        return []
    rows = []
    for line in path.read_text().splitlines():
        parts = line.split()
        if len(parts) == 3 and parts[1].isdigit() and parts[2].isdigit():
            rows.append((timestamp(parts[0]), int(parts[1]), int(parts[2])))
    return rows


def milliseconds(seconds):
    return "n/a" if seconds is None else f"{seconds * 1000:.1f} ms"


def main():
    directory = Path(sys.argv[1])
    passed = True
    print("## Load test\n")

    print("### etcd's fio run\n")
    print("| Node | fdatasync p99 | Result |")
    print("| --- | --- | --- |")
    for path in sorted(directory.glob("fio-*.json")):
        node = path.stem.removeprefix("fio-")
        try:
            p99 = json.loads(path.read_text())["jobs"][0]["sync"]["lat_ns"]["percentile"]["99.000000"] / 1e9
        except (ValueError, KeyError, IndexError):
            p99 = None
        ok = p99 is not None and p99 < FSYNC_LIMIT
        passed &= ok
        print(f"| {node} | {milliseconds(p99)} | {'pass' if ok else 'fail'} |")

    warnings = etcd_warnings(directory)
    rows = churn(directory)
    print("\n### Scenarios\n")
    print(
        "| Scenario | Leader changes | WAL fsync p99 (slowest node) | Mutating API p99 "
        "| etcd warnings | ConfigMaps created/deleted per second | Result |"
    )
    print("| --- | --- | --- | --- | --- | --- | --- |")
    for line in (directory / "windows.tsv").read_text().splitlines():
        scenario, start, end = line.split("\t")
        start, end = float(start), float(end)
        changes, fsyncs, apis, restarted = [], {}, [], []
        for path in sorted(directory.glob(f"{scenario}-start-*.prom")):
            node = path.stem.removeprefix(f"{scenario}-start-")
            end_path = directory / f"{scenario}-end-{node}.prom"
            if not end_path.exists():
                restarted.append(node)
                continue
            leader_start, fsync_start, api_start = parse(path)
            leader_end, fsync_end, api_end = parse(end_path)
            change, reset = delta(leader_start, leader_end)
            if reset:
                # A restarted member counts the leader it meets again; the others did not
                # restart and saw every change.
                restarted.append(node)
            elif change is not None:
                changes.append(change)
            fsync = histogram_delta(fsync_start, fsync_end)
            if fsync:
                fsyncs[node] = quantile(0.99, fsync)
            api = histogram_delta(api_start, api_end)
            if api:
                apis.append(api)
        leader_changes = max(changes) if changes else None
        allowed = 1 if scenario == "5" else 0
        slowest = max((p99 for p99 in fsyncs.values() if p99 is not None), default=None)
        api_p99 = quantile(0.99, merge(apis))
        warning_count = sum(start <= t <= end for t in warnings)
        window = [row for row in rows if start <= row[0] <= end]
        rate = (
            f"{sum(r[1] for r in window) / (end - start):.1f} / {sum(r[2] for r in window) / (end - start):.1f}"
            if window
            else "none"
        )
        ok = (
            leader_changes is not None
            and leader_changes <= allowed
            and slowest is not None
            and slowest < FSYNC_LIMIT
            and api_p99 is not None
            and api_p99 <= API_LIMIT
            and warning_count == 0
        )
        passed &= ok
        changes_text = "n/a" if leader_changes is None else f"{leader_changes:.0f}"
        if restarted:
            changes_text += f" (restarted: {', '.join(restarted)})"
        slowest_node = max(fsyncs, key=lambda n: fsyncs[n] or 0) if fsyncs else ""
        print(
            f"| {scenario} | {changes_text} | {milliseconds(slowest)} {slowest_node} "
            f"| {milliseconds(api_p99)} | {warning_count} | {rate} | {'pass' if ok else 'fail'} |"
        )

    print(
        "\nPass: no leader change in scenarios 0 to 4 and at most one in 5, WAL fsync and "
        "etcd's fio run p99 under 10 ms, mutating API p99 at or under 1 s, and no etcd "
        "warning (docs/cluster.md#load-test)."
    )
    sys.exit(0 if passed else 1)


if __name__ == "__main__":
    main()
