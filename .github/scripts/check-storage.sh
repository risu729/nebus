#!/usr/bin/env bash
# Write to a disposable replicated volume on one node and read it on another.
# Print chosen fields only. Never dump a resource, event, log or controller
# message to public CI.
set -euo pipefail
shopt -s inherit_errexit

fixture=.github/storage
namespace="storage-check-${GITHUB_RUN_ID:?}-${GITHUB_RUN_ATTEMPT:?}"
volume=
k() { kubectl -n "${namespace}" "$@"; }
linstor() {
	timeout 30 kubectl -n piraeus-datastore exec deploy/linstor-controller \
		-c linstor-controller -- linstor -m "$@" 2>/dev/null
}

# A new pool shows no capacity for its first minutes.
echo 'Reading the pools from LINSTOR.'
pools=$(linstor storage-pool list | jq '[.. | objects | select(.storage_pool_name? == "thin") |
  {node: .node_name, free: .free_capacity, total: .total_capacity, reports: (.reports // [] | length)}]')
jq -r '.[] | "Pool on \(.node): \(.free / 1024 | floor) of \(.total / 1024 | floor) MiB free"' <<<"${pools}"
jq -e 'length == 3 and all(.total > 0 and .reports == 0)' <<<"${pools}" >/dev/null || {
	echo 'Not every node has a working pool.'
	exit 1
}

# Every volume needs two current copies and a vote on the third node. The count
# also shows a volume that an earlier run left behind.
volumes=$(linstor resource list | jq '
  [.. | objects | select(has("node_name") and has("volumes")) | {name, state:
    (if any(.flags[]?; . == "DISKLESS") then "Diskless"
     else .volumes[0].state.disk_state // "unknown" end)}] | group_by(.name) |
  map([.[].state] | sort | join(", "))')
jq -r '"LINSTOR has \(length) volumes before this check.", (.[] | "Existing volume: \(.)")' <<<"${volumes}"
jq -e 'all(. == "Diskless, UpToDate, UpToDate")' <<<"${volumes}" >/dev/null || {
	echo 'An existing volume lacks a current copy or a vote.'
	exit 1
}

# The class keeps a volume after its claim is deleted. Reverse that for this
# volume, then confirm that LINSTOR has removed it too.
cleanup() {
	local status=$? left
	trap - EXIT
	# Try every step, whichever fails.
	set +e
	if ((status != 0)); then
		k get pods -o json | jq -r '.items[] | "Pod \(.metadata.name): \(.status.phase)", (
      .status.containerStatuses[]?.state | .waiting.reason // empty, .terminated.reason // empty)'
	fi
	if [[ -z ${volume} ]]; then
		volume=$(k get persistentvolumeclaim/data -o jsonpath='{.spec.volumeName}' 2>/dev/null)
	fi
	if [[ -z ${volume} ]]; then
		echo 'No volume was bound. Check that none appears later.'
	fi
	if [[ -n ${volume} ]]; then
		kubectl patch persistentvolume "${volume}" --type merge \
			--patch '{"spec":{"persistentVolumeReclaimPolicy":"Delete"}}' >/dev/null || status=1
	fi
	kubectl delete namespace "${namespace}" --timeout=90s >/dev/null || status=1
	if [[ -n ${volume} ]]; then
		kubectl wait --for=delete "persistentvolume/${volume}" --timeout=60s >/dev/null || status=1
		for _ in {1..6}; do
			left=$(replicas)
			if [[ ${left} == '[]' ]]; then
				break
			fi
			sleep 5
		done
		if [[ ${left} != '[]' ]]; then
			echo "LINSTOR still has the volume, or did not answer: ${left:-no answer}"
			status=1
		fi
	fi
	if ((status == 0)); then
		echo 'The volume and its namespace are gone.'
	fi
	exit "${status}"
}

replicas() {
	linstor resource list | jq -c --arg name "${volume}" '
    [.. | objects | select(.name? == $name and has("node_name")) |
      {node: .node_name, state: (if any(.flags[]?; . == "DISKLESS") then "Diskless"
        else .volumes[0].state.disk_state // "unknown" end)}] | sort_by(.node)'
}

run() {
	local started=${SECONDS} phase=
	k create -f - >/dev/null
	while ((SECONDS - started < 120)); do
		phase=$(k get "pod/$1" -o jsonpath='{.status.phase}')
		case "${phase}" in
		Succeeded)
			echo "The $1 pod finished after $((SECONDS - started)) s."
			return
			;;
		Failed) break ;;
		*) sleep 2 ;;
		esac
	done
	echo "The $1 pod did not succeed."
	return 1
}

# Never reuse or clean up a namespace created by another run.
kubectl create namespace "${namespace}" >/dev/null
trap cleanup EXIT
kubectl label namespace "${namespace}" pod-security.kubernetes.io/enforce=restricted >/dev/null
k create configmap check --from-file="${fixture}/probe.py" >/dev/null
k create -f "${fixture}/quota.yaml" -f "${fixture}/policy.yaml" \
	-f "${fixture}/volume.yaml" >/dev/null
pod=$(k create --dry-run=client -f "${fixture}/probe.yaml" -o json)

run write <<<"${pod}"
volume=$(k get persistentvolumeclaim/data -o jsonpath='{.spec.volumeName}')
node=$(k get pod/write -o jsonpath='{.spec.nodeName}')
# The probe prints two lines of its own: write times and a checksum.
result=$(k logs pod/write)
[[ ${result} =~ ^p50=([0-9.]+)\ p99=([0-9.]+)$'\n'([0-9a-f]{64})$ ]] || {
	echo 'The write pod gave no result.'
	exit 1
}
sum=${BASH_REMATCH[3]}
echo "Synced 4 KiB writes: p50 ${BASH_REMATCH[1]} ms, p99 ${BASH_REMATCH[2]} ms."

# The second copy can still be catching up, and the third node joins last.
for _ in {1..6}; do
	state=$(replicas)
	if jq -e '[.[].state] | sort == ["Diskless", "UpToDate", "UpToDate"]' <<<"${state}" >/dev/null; then
		break
	fi
	sleep 5
done
jq -r '.[] | "Replica on \(.node): \(.state)"' <<<"${state}"
jq -e '[.[].state] | sort == ["Diskless", "UpToDate", "UpToDate"]' <<<"${state}" >/dev/null || {
	echo 'Expected two copies and one node that only votes.'
	exit 1
}

# Read on the node with the other copy.
k delete pod/write --timeout=60s >/dev/null
other=$(jq -er --arg node "${node}" '[.[] | select(.state == "UpToDate" and .node != $node).node][0]' <<<"${state}")
jq --arg sum "${sum}" --arg node "${other}" '
  .metadata.name = "verify" | .spec.containers[0].args = [$sum] |
  .spec.nodeSelector = {"kubernetes.io/hostname": $node}' <<<"${pod}" | run verify
echo "Written on ${node}. ${other} read the same data."
