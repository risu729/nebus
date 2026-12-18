#!/bin/sh
# Prints the metrics the load test reads (docs/cluster.md#load-test): etcd's and the
# node's own kube-apiserver's. Runs in a scraper pod on the node's network. The output is
# kept to a few dozen lines, because kubectl exec through Omni's proxy failed on the full
# apiserver histogram. BusyBox ash has pipefail, so a failed curl fails the script.
set -euo pipefail

sa=/var/run/secrets/kubernetes.io/serviceaccount

curl --silent --show-error --fail http://127.0.0.1:2381/metrics |
	grep -E '^(etcd_server_leader_changes_seen_total|etcd_server_is_leader|etcd_disk_wal_fsync_duration_seconds_bucket)[{ ]'
# The buckets of mutating requests (verbs POST, PUT, PATCH, DELETE and APPLY), summed over
# resources, as one histogram.
token=$(cat "${sa}/token")
curl --silent --show-error --fail --cacert "${sa}/ca.crt" \
	--header "Authorization: Bearer ${token}" \
	https://127.0.0.1:6443/metrics |
	awk '/^apiserver_request_duration_seconds_bucket\{/ && /verb="(POST|PUT|PATCH|DELETE|APPLY)"/ {
      match($0, /le="[^"]*"/)
      sum[substr($0, RSTART + 4, RLENGTH - 5)] += $NF
    }
    END {
      for (le in sum) printf "mutating_request_duration_seconds_bucket{le=\"%s\"} %.0f\n", le, sum[le]
    }'
