# shellcheck shell=bash
set -euo pipefail
shopt -s inherit_errexit

bash .github/scripts/check-cluster.sh
kubectl -n kube-system get configmap cilium-config -o json | jq -e '
  .data | .["enable-policy"] == "default" and
  .["enable-non-default-deny-policies"] == "true" and
  .["enable-host-firewall"] == "false"
' >/dev/null

# Print resource totals from kubectl, never node identities or the Pod inventory.
kubectl describe nodes | awk '
  /^Name:/ {n++}
  /^[^ ]/ {section=""}
  /^Allocatable:/ {section="allocatable"}
  /^Allocated resources:/ {section="requested"}
  section == "allocatable" && $1 ~ /^(cpu|memory|ephemeral-storage):$/ {
    print "Node", n, "allocatable", $1, $2
  }
  section == "requested" && $1 ~ /^(cpu|memory|ephemeral-storage)$/ {
    print "Node", n, $1, "requests", $2, $3, "limits", $4, $5
  }
'

mode=baseline
fixture=.github/isolation
namespace="isolation-check-${GITHUB_RUN_ID:?}-${GITHUB_RUN_ATTEMPT:?}"
k() { kubectl -n "${namespace}" "$@"; }
cleanup() {
	if [[ $? != 0 ]]; then
		kubectl -n "${namespace}" get pods -o json | jq -r '
          [.items[].status.containerStatuses[]?.state |
           if .waiting then "waiting"
           elif .running then "running"
           else .terminated.exitCode |
             if . == 10 then "check DNS upstream"
             elif . == 11 then "host DNS failed"
             elif . == 13 then "metadata TCP check failed"
             elif . == 0 then "passed"
             else "failed" end
           end] | group_by(.)[] | "\(length) \(.[0])"
        ' || echo 'Could not read probe status.'
	fi
	kubectl delete namespace "${namespace}" --timeout=90s
	bash .github/scripts/check-cluster.sh
}

# Never reuse or clean up a namespace created by another run.
kubectl create namespace "${namespace}"
trap cleanup EXIT
kubectl label namespace "${namespace}" pod-security.kubernetes.io/enforce=restricted
k create configmap check --from-file="${fixture}/probe.py" --from-literal="mode=${mode}"
k create -f "${fixture}/quota.yaml" -f "${fixture}/ingress.yaml"

# One peer per node, scheduled normally, with the DNS policy CoreDNS uses.
pod=$(k create --dry-run=client -f "${fixture}/probe.yaml" -o json)
kubectl get nodes -o json | jq -e --argjson pod "${pod}" '
  [.items[].metadata.labels["kubernetes.io/hostname"]] | unique |
  if length != 3 or any(. == null) then error("check node labels") else
    {apiVersion:"v1", kind:"List", items:[to_entries[] as $node |
      $pod |
      .metadata.name = "peer-\($node.key)" |
      .metadata.labels.role = "peer" |
      .spec.nodeSelector = {"kubernetes.io/hostname":$node.value} |
      .spec.dnsPolicy = "Default" |
      .spec.containers[0].readinessProbe = {tcpSocket:{port:8080}}
    ]}
  end
' | k create -f -
k wait --for=condition=Ready pod -l role=peer --timeout=120s
echo "All peers passed host DNS and metadata TCP checks (${mode})."

k get pod -l role=peer -o json | jq -e --argjson pod "${pod}" '
  [.items[].status.podIPs[].ip] as $addresses |
  if ($addresses | length) != 6 then error("check pod addresses") else
    $pod | .spec.containers[0].args = $addresses
  end
' | k create -f -
k wait --for=jsonpath='{.status.phase}'=Succeeded pod/probe --timeout=60s
echo 'CoreDNS resolved internal and public names. Dual-stack ingress checks passed.'
