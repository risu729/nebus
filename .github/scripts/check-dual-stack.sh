#!/usr/bin/env bash
# Checks that every node of the cluster in $KUBECONFIG is dual-stack: an InternalIP and a
# pod range of each family. Prints a Markdown table of them and fails otherwise
# (docs/cluster.md#dual-stack).
set -euo pipefail

nodes=$(kubectl get nodes --output json)

jq -r '
  "| Node | Internal IPs | Pod ranges |",
  "| --- | --- | --- |",
  (.items[] | "| \(.metadata.name) | \([.status.addresses // [] | .[] | select(.type == "InternalIP") | .address] | join(", ")) | \(.spec.podCIDRs // [] | join(", ")) |")
' <<< "${nodes}"

if ! jq -e '
  def families: map(if test(":") then 6 else 4 end) | unique;
  .items | length > 0 and all(
    ([.status.addresses // [] | .[] | select(.type == "InternalIP") | .address] | families) == [4, 6]
    and ((.spec.podCIDRs // []) | families) == [4, 6]
  )
' <<< "${nodes}" > /dev/null; then
  echo "Not every node has an InternalIP and a pod range of each family." >&2
  exit 1
fi
