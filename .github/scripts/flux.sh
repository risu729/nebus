#!/usr/bin/env bash
# Never dump a resource, event, log or controller message to public CI.
set -euo pipefail

root=kubernetes/clusters/nebus
namespace=flux-system
instance=fluxinstances.fluxcd.controlplane.io/flux
git=gitrepositories.source.toolkit.fluxcd.io
source="${git}/${namespace}"
sync="kustomizations.kustomize.toolkit.fluxcd.io/${namespace}"
chart=ocirepositories.source.toolkit.fluxcd.io/flux-operator
operator=helmreleases.helm.toolkit.fluxcd.io/flux-operator
: "${GITHUB_SHA:?Set GITHUB_SHA to the reviewed main commit}"

kube=(kubectl -n "${namespace}" --request-timeout=20s)

# Check the current generation rather than a stale condition after an edit.
wait_for() {
	local object=$1 condition=$2 filter=$3 state end=$((SECONDS + 320))
	while ((SECONDS < end)); do
		if state=$("${kube[@]}" get "${object}" -o json --ignore-not-found 2>/dev/null) &&
			[[ -n ${state} ]] && jq -e --arg condition "${condition}" '
        .metadata.generation as $generation |
        any(.status.conditions[]?; .type == "Ready" and .status == $condition and
          .observedGeneration == $generation) and ('"${filter}"')
      ' <<<"${state}" >/dev/null; then
			echo "${object} Ready=${condition} at current generation."
			return
		fi
		sleep 5
	done
	echo "Timed out waiting for ${object}."
	"${kube[@]}" get "${object}" -o json | jq -r '.status.conditions[]? | [.type,.status,.reason] | @tsv'
	return 1
}

check_flux() {
	wait_for "${instance}" True '(.status.components | length == 3)'
	wait_for "${source}" True '(.status.artifact.revision | endswith(env.GITHUB_SHA)) and
    .spec.url == "https://github.com/risu729/nebus.git" and
    .spec.ref.name == "refs/heads/main" and (.spec.secretRef == null)'
	wait_for "${sync}" True '(.status.lastAppliedRevision | endswith(env.GITHUB_SHA)) and
    .spec.path == "kubernetes/clusters/nebus" and .spec.prune and
    .spec.serviceAccountName == "kustomize-controller"'
	wait_for "${chart}" True '.spec.ref.digest == .status.artifact.revision'
	wait_for "${operator}" True '.status.history[0].status == "deployed" and
    .status.history[0].name == "flux-operator" and
    .status.history[0].namespace == "flux-system"'
	"${kube[@]}" get namespace "${namespace}" -o json |
		jq -e '.metadata.labels["pod-security.kubernetes.io/enforce"] == "restricted"' >/dev/null
	"${kube[@]}" get deployment/flux-operator deployment/kustomize-controller \
		deployment/helm-controller deployment/source-controller -o json | jq -e '
    .items | length == 4 and all(
      .status.observedGeneration == .metadata.generation and
      .status.replicas == .spec.replicas and
      .status.availableReplicas == .spec.replicas and
      .status.updatedReplicas == .spec.replicas and
      .spec.replicas > 0 and
      all(.spec.template.spec.containers[];
        (.image | test("@sha256:[0-9a-f]{64}$")) and
        all(.resources.requests, .resources.limits; .cpu and .memory and .["ephemeral-storage"]) and
        (if .image | contains("/kustomize-controller") then
          (.args | index("--no-remote-bases=true") != null)
        else true end)
      )
    )' >/dev/null
	"${kube[@]}" get service,ingress -o json | jq -e '
    .items | all(.kind == "Service" and .spec.type == "ClusterIP" and
      (.spec.externalIPs | length == 0) and all(.spec.ports[]; .port != 9080))
    ' >/dev/null
	echo 'All four deployments are ready with pinned digests and bounded resources. No public Service, Ingress or operator web port.'
	local probe
	probe=$("${kube[@]}" get configmap/bootstrap-probe --ignore-not-found -o name)
	test -z "${probe}"
	echo 'The bootstrap ConfigMap was pruned.'
	# Do not retrieve Secret data to check for temporary setup privileges.
	"${kube[@]}" get jobs,pods,serviceaccounts,roles,rolebindings,ciliumnetworkpolicies,configmaps -o json |
		jq -e 'all(.items[]; .metadata.name | startswith("age-bootstrap-") | not)' >/dev/null
	"${kube[@]}" get networkpolicy/allow-egress -o json | jq -e '
      .spec.podSelector |
      ((.matchLabels // {}) | has("nebus.risu729.io/bootstrap") | not) and
      all(.matchExpressions[]?; .key != "nebus.risu729.io/bootstrap")
    ' >/dev/null
	echo 'No provisioning Job, Pod, API grant, policy or public input remains.'
	# A deleted child can still be pruning its inventory when the root is Ready.
	local deadline=$((SECONDS + 90))
	while :; do
		probe=$("${kube[@]}" get kustomizations.kustomize.toolkit.fluxcd.io/decryption-probe \
			secret/decryption-probe --ignore-not-found -o name)
		if [[ -z ${probe} ]]; then
			break
		fi
		if ((SECONDS >= deadline)); then
			echo 'The disposable decryption resources are still present.'
			return 1
		fi
		sleep 3
	done
	echo 'The disposable decryption Secret and its Kustomization were pruned.'
}

# Ask admission about copies of the bridges' pods in server dry runs. Their
# namespace has the level Privileged, so only its own policy refuses anything.
check_matrix_admission() {
	local pods pod result
	pods=$(kubectl -n matrix --request-timeout=20s get pods -o json |
		jq -c '.items[] | {apiVersion: "v1", kind: "Pod", spec,
      metadata: {name: "admission-check", labels: .metadata.labels}}')
	[[ -n ${pods} ]]
	while read -r pod; do
		# The quota has no room for another pod. It decides after the policy.
		if ! result=$(kubectl -n matrix --request-timeout=20s create --dry-run=server -f - <<<"${pod}" 2>&1) &&
			[[ ${result} != *'exceeded quota'* ]]; then
			echo 'Could not confirm that admission takes a copy of the running pods of the chat bridges.'
			return 1
		fi
		if result=$(jq '.spec.hostNetwork = true' <<<"${pod}" |
			kubectl -n matrix --request-timeout=20s create --dry-run=server -f - 2>&1) ||
			[[ ${result} != *"ValidatingAdmissionPolicy 'matrix'"*'namespaces or ports of the node'* ]]; then
			echo 'Could not confirm that the chat bridges may not use host networking.'
			return 1
		fi
	done <<<"${pods}"
	echo 'Admission takes the pods of the chat bridges, but not with host networking.'
}

case "${1:?}" in
bootstrap)
	# A second invocation cannot take over an existing installation.
	kubectl create namespace "${namespace}"
	kubectl label namespace "${namespace}" pod-security.kubernetes.io/enforce=restricted
	bun .github/scripts/check-flux.js bootstrap
	kubectl wait --for=condition=Established crd/fluxinstances.fluxcd.controlplane.io --timeout=45s
	"${kube[@]}" create --field-manager=kustomize-controller -f "${root}/flux.yaml"
	check_flux
	;;
check)
	check_flux
	# Storage first: these lines help when the health check below fails.
	kubectl --request-timeout=20s get linstorclusters.piraeus.io,linstorsatellites.piraeus.io -o json 2>/dev/null |
		jq -r '.items[] | "\(.kind) \(.metadata.name) \(.status.capacity // "" | if . == "" then "no capacity" else . end): " +
      ([.status.conditions[]? | "\(.type)=\(.status) (\(.reason))"] | join(", "))' ||
		echo 'The LINSTOR resources could not be read.'
	# The state of each container, for the same reason. No log, event or address.
	kubectl -n matrix --request-timeout=20s get pods -o json 2>/dev/null |
		jq -r '.items[] | .metadata.name as $pod | .status |
      "\($pod): \(.phase)\(if any(.conditions[]?; .type == "PodScheduled" and .status == "False") then ", not scheduled" else "" end)",
      ((.initContainerStatuses // []) + (.containerStatuses // []) | .[] |
        "  \(.name): \(.state | to_entries[0] | "\(.key) \(.value.reason // "") \(.value.exitCode // "")"), " +
        "ready=\(.ready), restarts=\(.restartCount)")' ||
		echo 'The pods of the chat bridges could not be read.'
	# Ready includes the health of the connector pods, the LINSTOR cluster, the
	# storage pool on every node, Vaultwarden and the chat bridges.
	for name in cloudflared exit piraeus piraeus-cluster vaultwarden matrix; do
		wait_for "kustomizations.kustomize.toolkit.fluxcd.io/${name}" True \
			'(.status.lastAppliedRevision | endswith(env.GITHUB_SHA))'
	done
	check_matrix_admission
	;;
recovery)
	check_flux
	name="recovery-${GITHUB_RUN_ID:?}"
	[[ ${name} =~ ^recovery-[0-9]+$ ]]
	"${kube[@]}" create -f - <<MANIFEST
apiVersion: source.toolkit.fluxcd.io/v1
kind: GitRepository
metadata:
  name: ${name}
spec:
  interval: 1m
  url: https://github.com/risu729/nebus.git
  ref:
    name: refs/heads/${name}-absent
MANIFEST
	trap '"${kube[@]}" delete "${git}/${name}" --ignore-not-found --timeout=45s' EXIT
	wait_for "${git}/${name}" False '.metadata.generation == (
      [.status.conditions[]? | select(.type == "FetchFailed" and .status == "True" and
        .reason == "GitOperationFailed" and
        (.message | contains("refs/heads/recovery-" + env.GITHUB_RUN_ID + "-absent")))
        | .observedGeneration][0])'
	"${kube[@]}" patch "${git}/${name}" --type=merge -p '{"spec":{"ref":{"name":"refs/heads/main"}}}'
	wait_for "${git}/${name}" True '(.status.artifact.revision | endswith(env.GITHUB_SHA))'
	"${kube[@]}" delete "${git}/${name}" --timeout=45s
	trap - EXIT
	check_flux
	echo 'Recovered the disposable source without changing the cluster source.'
	;;
*) exit 2 ;;
esac
