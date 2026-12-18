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
WARNINGS = ("slow fdatasync", "took too long")
NODES = ("nebus-1", "nebus-2", "nebus-3")
SCENARIOS = ("0", "1", "2", "3", "4", "5")
REBOOTED = {"5": "nebus-1"}  # scenario: the node it reboots
LINE = re.compile(r"^([A-Za-z_:][\w:]*)(?:\{(.*)\})?\s+(\S+)")
LABEL = re.compile(r'(\w+)="((?:[^"\\]|\\.)*)"')


def parse(path):
    """Returns the leader-change counter, the leader flag and the two histograms of one
    snapshot, or None when the file is missing or holds no etcd metrics."""
    if not path.exists():
        return None
    leader = is_leader = None
    fsync = {}
    api = {}
    for line in path.read_text().splitlines():
        match = LINE.match(line)
        if not match:
            continue
        name, labels, value = (
            match.group(1),
            dict(LABEL.findall(match.group(2) or "")),
            float(match.group(3)),
        )
        if name == "etcd_server_leader_changes_seen_total":
            leader = value
        elif name == "etcd_server_is_leader":
            is_leader = value == 1
        elif name == "etcd_disk_wal_fsync_duration_seconds_bucket":
            fsync[float(labels["le"])] = value
        elif name == "mutating_request_duration_seconds_bucket":  # summed by scrape.sh
            api[float(labels["le"])] = value
    if leader is None or not fsync or not api:
        return None
    return leader, is_leader, fsync, api


def histogram_delta(start, end, restarted):
    """The change of a cumulative histogram; after a restart it counts from zero."""
    if restarted:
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
            return (
                lower + (le - lower) * (rank - below) / (count - below)
                if count > below
                else le
            )
        lower, below = le, count
    return lower


def merge(histograms):
    total = {}
    for histogram in histograms:
        for le, count in histogram.items():
            total[le] = total.get(le, 0) + count
    return total


def timestamp(text):
    return datetime.fromisoformat(text).timestamp()


def etcd_warnings(directory):
    """Returns the times of etcd's warnings, each line of a node's log counted once."""
    lines = set()
    for path in directory.glob("etcd-*.log"):
        node = "-".join(path.stem.split("-")[-2:])  # etcd-<scenario>-nebus-<n>
        lines.update(
            (node, line) for line in path.read_text(errors="replace").splitlines()
        )
    times = []
    for _, line in lines:
        if "{" not in line:
            continue
        try:
            entry = json.loads(line[line.index("{") :])
        except ValueError:
            continue
        if (
            any(warning in str(entry.get("msg", "")) for warning in WARNINGS)
            and "ts" in entry
        ):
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
    for node in NODES:
        try:
            text = (directory / f"fio-{node}.json").read_text()
            report = json.loads(text[text.index("{") : text.rindex("}") + 1])
            p99 = report["jobs"][0]["sync"]["lat_ns"]["percentile"]["99.000000"] / 1e9
        except (OSError, ValueError, KeyError, IndexError):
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
    windows = directory / "windows.tsv"
    lines = windows.read_text().splitlines() if windows.exists() else []
    for line in lines:
        fields = line.split("\t")
        if len(fields) != 3:
            print(f"| {fields[0]} | incomplete | | | | | fail |")
            passed = False
            continue
        scenario, start, end = fields[0], float(fields[1]), float(fields[2])
        rebooted = REBOOTED.get(scenario)
        changes, fsyncs, apis, missing, leaders = [], {}, [], [], []
        for node in NODES:
            first = parse(directory / f"{scenario}-start-{node}.prom")
            last = parse(directory / f"{scenario}-end-{node}.prom")
            if first is not None and first[1]:
                leaders.append(node)
            if first is None:
                missing.append(node)
                continue
            if last is None:
                # The rebooted node may miss the end snapshot; it then counts for nothing.
                if node != rebooted:
                    missing.append(node)
                continue
            # Counters go down only when etcd or kube-apiserver restarts.
            restarted = (
                last[0] < first[0]
                or last[2].get(math.inf, 0) < first[2].get(math.inf, 0)
                or last[3].get(math.inf, 0) < first[3].get(math.inf, 0)
            )
            if restarted != (node == rebooted):
                missing.append(
                    f"{node} ({'restarted' if restarted else 'did not restart'})"
                )
                continue
            if not restarted:
                # A rebooted member counts the leader it meets again; the others did not
                # restart and saw every change.
                changes.append(last[0] - first[0])
            fsyncs[node] = quantile(0.99, histogram_delta(first[2], last[2], restarted))
            apis.append(histogram_delta(first[3], last[3], restarted))
        complete = not missing
        leader_changes = max(changes) if changes else None
        allowed = 1 if rebooted and rebooted in leaders else 0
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
            complete
            and leader_changes is not None
            and leader_changes <= allowed
            and slowest is not None
            and slowest < FSYNC_LIMIT
            and api_p99 is not None
            and api_p99 <= API_LIMIT
            and warning_count == 0
        )
        passed &= ok
        changes_text = (
            "n/a"
            if leader_changes is None
            else f"{leader_changes:.0f} (allowed {allowed})"
        )
        if missing:
            changes_text += f"; no usable metrics from {', '.join(missing)}"
        slowest_node = max(fsyncs, key=lambda n: fsyncs[n] or 0) if fsyncs else ""
        print(
            f"| {scenario} | {changes_text} | {milliseconds(slowest)} {slowest_node} "
            f"| {milliseconds(api_p99)} | {warning_count} | {rate} | {'pass' if ok else 'fail'} |"
        )

    reached = {line.split("\t")[0] for line in lines}
    for scenario in SCENARIOS:
        if scenario not in reached:
            print(f"| {scenario} | not reached | | | | | fail |")
            passed = False

    print(
        "\nPass: metrics from every node (nebus-1 may miss the end of scenario 5), no restart "
        "except nebus-1's in scenario 5, no leader change except one in scenario 5 if "
        "nebus-1 led, WAL fsync and etcd's fio run p99 "
        "under 10 ms, mutating API p99 at or under 1 s, and no etcd warning "
        "(docs/cluster.md#load-test)."
    )
    sys.exit(0 if passed else 1)


if __name__ == "__main__":
    main()
