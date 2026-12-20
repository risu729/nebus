#!/usr/bin/env bash
# Read Kubernetes status without publishing node addresses or pod metadata.
set -euo pipefail

kubectl get --raw=/readyz >/dev/null
kubectl get nodes --output json | jq -e '
  def families: map(if test(":") then 6 else 4 end) | unique;
  .items | length == 3 and all(
    any(.status.conditions[]; .type == "Ready" and .status == "True")
    and ([.status.addresses[] | select(.type == "InternalIP") | .address] | families) == [4, 6]
    and (.spec.podCIDRs | families) == [4, 6]
  )
' >/dev/null
echo 'API ready. Three Ready nodes with dual-stack addresses and pod ranges.'

kubectl --namespace kube-system get daemonset/cilium daemonset/cilium-envoy \
	deployment/cilium-operator deployment/coredns --output json | jq -e '
  .items | length == 4 and all(
    .status.observedGeneration == .metadata.generation and
    (if .kind == "DaemonSet" then
      .status.desiredNumberScheduled == 3 and .status.numberReady == 3 and
      .status.updatedNumberScheduled == 3
    else
      .spec.replicas > 0 and .status.replicas == .spec.replicas and
      .status.availableReplicas == .spec.replicas and
      .status.updatedReplicas == .spec.replicas
    end)
  )
' >/dev/null
echo 'Cilium, Envoy, the operator and CoreDNS report ready.'
