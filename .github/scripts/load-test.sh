#!/usr/bin/env bash
# Runs the load test of docs/cluster.md#load-test on the cluster in $KUBECONFIG, through
# Omni's Talos API for $TALOSCONFIG, writing what it measures into $RUNNER_TEMP/load-test
# for load-test-report.py. MINUTES is the length of scenarios 1 to 5; the baseline,
# scenario 0, runs half of it.
set -euo pipefail

minutes=${MINUTES:?}
# 5.5 times MINUTES plus about 20 minutes of setup and reboot must fit the job's 240
# minutes and the kubeconfig's four hours.
if [[ ! ${minutes} =~ ^[1-9][0-9]*$ ]] || ((minutes > 38)); then
	echo "MINUTES must be a whole number from 1 to 38, not ${minutes}." >&2
	exit 1
fi
manifests=.github/load-test
out=${RUNNER_TEMP:?}/load-test
mkdir -p "${out}"
nodes=(nebus-1 nebus-2 nebus-3)

log() {
	local now
	now=$(date --utc +%H:%M:%S)
	echo "${now} $*" >&2
}

# Waits up to 15 minutes for every scraper, and fails after that. Omni's Kubernetes proxy
# answered "proxy error" right after a reboot, so an error does not end the wait.
scrapers_ready() {
	local deadline=$((SECONDS + 900))
	while ((SECONDS < deadline)); do
		kubectl --namespace load-test rollout status daemonset/scraper --timeout 10s \
			>/dev/null && return
		sleep 10
	done
	log "Not every scraper is ready"
	return 1
}

# Writes <name>-<node>.prom from every scraper that answers, trying each three times; the
# report fails a scenario that misses a node.
snapshot() {
	local pod node try started
	# scrapers_ready returns its own status and does not rely on set -e.
	# shellcheck disable=SC2310
	scrapers_ready || true
	# A failed listing below writes no file, and the report fails the scenario.
	while read -r pod node; do
		for try in 1 2 3; do
			started=${SECONDS}
			if kubectl --namespace load-test exec "${pod}" -- sh /scripts/scrape.sh \
				>"${out}/partial.prom"; then
				mv "${out}/partial.prom" "${out}/$1-${node}.prom"
				break
			fi
			# The time tells a size limit from a time limit in Omni's proxy.
			log "Scrape ${try} of 3 failed on ${node} after $((SECONDS - started)) s"
			if ((try < 3)); then sleep 5; fi
		done
	done < <(kubectl --namespace load-test get pods \
		--selector app.kubernetes.io/component=scraper \
		--output jsonpath='{range .items[*]}{.metadata.name} {.spec.nodeName}{"\n"}{end}' ||
		true)
}

# Talos keeps a service's log in memory, and a reboot clears it, so the logs are saved at
# the end of every scenario; the report reads every line once.
etcd_logs() {
	local node
	for node in "${nodes[@]}"; do
		talosctl --nodes "${node}" logs etcd >"${out}/etcd-$1-${node}.log" ||
			log "No etcd log from ${node}"
	done
}

load() {
	kubectl apply --filename "${manifests}/$1" >&2
	kubectl --namespace load-test wait pod --selector app.kubernetes.io/component=load \
		--for condition=Ready --timeout 10m >&2
}

begin() {
	log "Scenario $1"
	snapshot "$1-start"
	printf '%s\t%s' "$1" "${EPOCHSECONDS}" >>"${out}/windows.tsv"
}

end() {
	snapshot "$1-end"
	printf '\t%s\n' "${EPOCHSECONDS}" >>"${out}/windows.tsv"
	etcd_logs "$1"
	if (($1 >= 4)); then
		kubectl --namespace load-test logs pod/churn --timestamps >"${out}/churn.log" ||
			log "No churn log"
	fi
}

kubectl apply --kustomize "${manifests}" >&2
scrapers_ready

log "etcd's fio run"
kubectl apply --filename "${manifests}/etcd-fio.yaml" >&2
for node in "${nodes[@]}"; do
	# Up to 15 minutes; a failed run leaves no JSON, and the report fails it.
	for _ in {1..180}; do
		phase=$(kubectl --namespace load-test get "pod/etcd-fio-${node}" \
			--output jsonpath='{.status.phase}' || true)
		[[ ${phase} == Succeeded || ${phase} == Failed ]] && break
		sleep 5
	done
	kubectl --namespace load-test logs "pod/etcd-fio-${node}" >"${out}/fio-${node}.json" ||
		log "No fio report from ${node}"
done
# A pod still pending would otherwise write during the baseline.
kubectl delete --filename "${manifests}/etcd-fio.yaml" >&2

begin 0
sleep $((minutes * 30))
end 0

for scenario in 1 2 3 4; do
	load "scenario-${scenario}.yaml"
	begin "${scenario}"
	sleep $((minutes * 60))
	end "${scenario}"
done

# Scenario 5: scenario 4 while nebus-1 reboots, a sixth of the way in.
begin 5
started=$(date +%s)
sleep $((minutes * 10))
etcd_logs 5-before-reboot
log "Rebooting nebus-1"
# If it fails, the report finds that nebus-1 did not restart and fails scenario 5.
talosctl --nodes nebus-1 reboot >&2 || log "talosctl reboot failed"
remaining=$((started + minutes * 60 - $(date +%s)))
if ((remaining > 0)); then
	sleep "${remaining}"
fi
end 5
