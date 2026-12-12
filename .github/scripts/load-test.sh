#!/usr/bin/env bash
# Runs the load test of docs/cluster.md#load-test on the cluster in $KUBECONFIG, through
# Omni's Talos API for $TALOSCONFIG, and prints its report in Markdown. MINUTES is the
# length of scenarios 1 to 5; the baseline, scenario 0, runs half of it. Fails when a pass
# criterion fails.
set -euo pipefail

minutes=${MINUTES:?}
if [[ ! ${minutes} =~ ^[1-9][0-9]*$ ]]; then
  echo "MINUTES must be a positive whole number, not ${minutes}." >&2
  exit 1
fi
manifests=.github/load-test
out=${RUNNER_TEMP:?}/load-test
mkdir -p "${out}"
nodes=(nebus-1 nebus-2 nebus-3)

log() {
  echo "$(date --utc +%H:%M:%S) $*" >&2
}

# Writes <name>-<node>.prom from every scraper. A missing node is left out of the report.
snapshot() {
  local pod node
  kubectl --namespace load-test rollout status daemonset/scraper --timeout 15m >&2
  while read -r pod node; do
    kubectl --namespace load-test exec "${pod}" -- sh /scripts/scrape.sh \
      > "${out}/$1-${node}.prom" || log "No metrics from ${node}"
  done < <(kubectl --namespace load-test get pods \
    --selector app.kubernetes.io/component=scraper \
    --output jsonpath='{range .items[*]}{.metadata.name} {.spec.nodeName}{"\n"}{end}')
}

# Talos keeps a service's log in memory, and a reboot clears it, so the logs are saved at
# the end of every scenario; the report reads every line once.
etcd_logs() {
  local node
  for node in "${nodes[@]}"; do
    talosctl --nodes "${node}" logs etcd > "${out}/etcd-$1-${node}.log" ||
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
  printf '%s\t%s' "$1" "$(date +%s)" >> "${out}/windows.tsv"
}

end() {
  snapshot "$1-end"
  printf '\t%s\n' "$(date +%s)" >> "${out}/windows.tsv"
  etcd_logs "$1"
}

kubectl apply --kustomize "${manifests}" >&2
kubectl --namespace load-test rollout status daemonset/scraper --timeout 10m >&2

log "etcd's fio run"
kubectl apply --filename "${manifests}/etcd-fio.yaml" >&2
for node in "${nodes[@]}"; do
  kubectl --namespace load-test wait "pod/etcd-fio-${node}" \
    --for jsonpath='{.status.phase}'=Succeeded --timeout 15m >&2
  kubectl --namespace load-test logs "pod/etcd-fio-${node}" > "${out}/fio-${node}.json"
done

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
talosctl --nodes nebus-1 reboot >&2
remaining=$((started + minutes * 60 - $(date +%s)))
if ((remaining > 0)); then
  sleep "${remaining}"
fi
end 5

kubectl --namespace load-test logs pod/churn --timestamps > "${out}/churn.log"

python3 .github/scripts/load-test-report.py "${out}"
