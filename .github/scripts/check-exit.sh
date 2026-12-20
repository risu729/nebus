# shellcheck shell=bash
# Run only on the approved main revision. Print no cluster metadata or logs.
set -euo pipefail
shopt -s inherit_errexit

in_exit() {
	kubectl --namespace nebus-exit "$@" 2>/dev/null
}

echo 'Checking the connector and namespace policy.'
in_exit rollout status deployment/cloudflared --timeout=2m >/dev/null
in_exit get deployment/cloudflared -o json | jq -e '
  .spec.replicas == 1 and .status.replicas == 1 and .status.availableReplicas == 1
' >/dev/null
in_exit get ciliumnetworkpolicy/internet-only -o json | jq -e '
  .spec.endpointSelector == {} and (.spec.egress | length) > 0
' >/dev/null

echo 'Starting a temporary probe without a connector or Kubernetes token.'
pod=$(in_exit create -f kubernetes/exit/check/pod.yaml -o name)
trap 'in_exit delete "$pod" --wait=false --ignore-not-found >/dev/null' EXIT
in_exit wait --for=condition=Ready --timeout=90s "${pod}" >/dev/null

# Only the check process receives the addresses, over standard input.
probe=$(<.github/scripts/exit-probe.py)
kubectl get nodes -o json 2>/dev/null |
	jq -c '[.items[] | [.status.addresses[] | select(.type == "InternalIP").address]]' |
	in_exit exec --stdin "${pod}" -- python -IB -c "${probe}"
