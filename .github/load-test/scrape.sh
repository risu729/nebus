#!/bin/sh
# Prints the metrics the load test reads (docs/cluster.md#load-test): etcd's and the
# node's own kube-apiserver's. Runs in a scraper pod on the node's network.
set -eu

sa=/var/run/secrets/kubernetes.io/serviceaccount
pattern='^(etcd_server_leader_changes_seen_total|etcd_server_is_leader|etcd_disk_wal_fsync_duration_seconds_bucket|apiserver_request_duration_seconds_bucket)[{ ]'

curl --silent --show-error --fail http://127.0.0.1:2381/metrics | grep -E "${pattern}"
curl --silent --show-error --fail --cacert "${sa}/ca.crt" \
  --header "Authorization: Bearer $(cat "${sa}/token")" \
  https://127.0.0.1:6443/metrics | grep -E "${pattern}"
