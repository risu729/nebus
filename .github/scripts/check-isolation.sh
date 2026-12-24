# shellcheck shell=bash
set -euo pipefail
shopt -s inherit_errexit

bash .github/scripts/check-cluster.sh
kubectl -n kube-system get configmap cilium-config -o json | jq -e '
  .data | .["enable-policy"] == "default" and
  .["enable-non-default-deny-policies"] == "true" and
  .["policy-deny-response"] == "none" and
  .["enable-host-firewall"] == "false"
' >/dev/null

# A previous Ready condition alone does not prove Flux saw this push.
# Accept the current main tip too when another merge supersedes the run.
deadline=$((SECONDS + 180))
until ((SECONDS >= deadline)); do
	if revision=$(kubectl -n flux-system --request-timeout=20s get --ignore-not-found -o json \
		gitrepositories.source.toolkit.fluxcd.io/flux-system \
		kustomizations.kustomize.toolkit.fluxcd.io/flux-system \
		kustomizations.kustomize.toolkit.fluxcd.io/isolation | jq -er '
      .items // [] |
      select(length == 3 and all(
        .metadata.generation == .status.observedGeneration and
        any(.status.conditions[]?; .type == "Ready" and .status == "True")
      )) |
      map(.status.artifact.revision // .status.lastAppliedRevision) |
      unique | select(length == 1) | .[0] |
      capture("@sha1:(?<sha>[0-9a-f]{40})$").sha
    '); then
		if [[ ${revision} == "${GITHUB_SHA:?}" ]]; then
			break
		fi
		if tip=$(timeout 20s git ls-remote --exit-code origin refs/heads/main | cut -f1) &&
			[[ ${revision} == "${tip}" ]]; then
			break
		fi
	fi
	sleep 5
done
if ((SECONDS >= deadline)); then
	echo 'Timed out waiting for the Flux source, root and isolation.'
	exit 1
fi
kubectl get ciliumclusterwidenetworkpolicy/deny-oci-metadata -o json | jq -e '
  .metadata.labels["kustomize.toolkit.fluxcd.io/name"] == "isolation" and
  .metadata.labels["kustomize.toolkit.fluxcd.io/namespace"] == "flux-system" and
  .specs == null and .spec == {
    endpointSelector:{}, enableDefaultDeny:{egress:false},
    egressDeny:[{toCIDR:["169.254.169.254/32"]}]
  }
' >/dev/null
echo 'Flux reconciled the targeted deny for OCI metadata.'
# Temporary: the probe below must fail to reach this service while it runs.
kubectl -n flux-system wait --for=condition=Ready --timeout=120s \
	kustomization.kustomize.toolkit.fluxcd.io/tunnel-check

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
             elif . == 12 then "public TCP check failed"
             elif . == 13 then "metadata TCP check failed"
             elif . == 0 then "passed"
             else "failed" end
           end] | group_by(.)[] | "\(length) \(.[0])"
        ' || echo 'Could not read probe status.'
	fi
	kubectl -n cloudflared delete pod quic-probe --ignore-not-found --timeout=60s || true
	kubectl delete namespace "${namespace}" --timeout=90s
	bash .github/scripts/check-cluster.sh
}

# Never reuse or clean up a namespace created by another run.
kubectl create namespace "${namespace}"
trap cleanup EXIT
kubectl label namespace "${namespace}" pod-security.kubernetes.io/enforce=restricted
k create configmap check --from-file="${fixture}/probe.py"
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
echo 'All peers resolved public DNS, reached GitHub and timed out on metadata.'

# Ask admission to reject the same client with host networking. Never create it.
if result=$(jq '.spec.hostNetwork = true' <<<"${pod}" | kubectl -n "${namespace}" create --dry-run=server -f - 2>&1); then
	echo 'Admission allowed host networking.'
	exit 1
fi
if [[ ${result} != *'violates PodSecurity "restricted'* || ${result} != *hostNetwork=true* ]]; then
	echo 'Could not confirm the Restricted host network rejection.'
	exit 1
fi
echo 'Restricted admission rejected host networking in a server dry run.'

k get pod -l role=peer -o json | jq -e --argjson pod "${pod}" '
  [.items[].status.podIPs[].ip] as $addresses |
  if ($addresses | length) != 6 then error("check pod addresses") else
    $pod | .spec.containers[0].args = $addresses
  end
' | k create -f -
k wait --for=jsonpath='{.status.phase}'=Succeeded pod/probe --timeout=60s
echo 'CoreDNS resolved internal and public names. Dual-stack ingress checks passed.'

# Temporary (https://github.com/risu729/nebus/issues/196): compare QUIC from
# this runner, from a pod without an egress policy and from the connector's
# namespace.
echo 'QUIC from the runner:'
python3 -I "${fixture}/quic.py"
for target in "${namespace}" cloudflared; do
	jq --rawfile script "${fixture}/quic.py" '
	  .metadata.name = "quic-probe" |
	  .spec.volumes = [] |
	  .spec.containers[0] |= (
	    .volumeMounts = [] | .command = ["python", "-I", "-B", "-c", $script] |
	    .resources.requests.cpu = "10m")
	' <<<"${pod}" | kubectl -n "${target}" create -f -
	kubectl -n "${target}" wait --for=jsonpath='{.status.phase}'=Succeeded pod/quic-probe --timeout=120s
	echo "QUIC from a pod in ${target}:"
	kubectl -n "${target}" logs pod/quic-probe
done
