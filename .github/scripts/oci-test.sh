# shellcheck shell=bash
set -euo pipefail

check() {
	local mode=$1 operation=$2 actions=$3 expected=$4 address=${5-node}
	jq -n --argjson actions "${actions}" '
    {format_version:"1.2",errored:false,planned_values:{},
     resource_changes:[$actions[] | {address:"node",change:{actions:.,before:{private:"hidden"}}}]}
  ' | jq -ecs --arg mode "${mode}" --arg operation "${operation}" --arg address "${address}" -f .github/scripts/oci-plan.jq |
		jq -e --argjson expected "${expected}" '.allowed == $expected and (tostring | contains("hidden") | not)' >/dev/null
}

check workflow_dispatch reconcile '[["update"]]' true ""
check workflow_dispatch reconcile '[["delete"]]' false ""
check preview "" '[["delete"]]' true
check push "" '[["create"],["update"],["read"],["no-op"]]' true
for operation in delete forget; do
	check push "" "[[\"${operation}\"]]" false
	check workflow_dispatch "${operation}" "[[\"${operation}\"]]" true
done
for actions in '[["delete","create"]]' '[["create","delete"]]'; do
	check push "" "${actions}" false
	check workflow_dispatch replace "${actions}" true
done
check workflow_dispatch delete '[["delete"],["update"]]' false
check workflow_dispatch delete '[["delete"]]' false other
check workflow_dispatch delete '[["forget"]]' false
check workflow_dispatch delete '[]' false
for bad in '{"complete":false}' '{"errored":true}' '{"deferred_changes":[{}]}' '{"resource_changes":[{"address":"x","change":{"actions":["unknown"]}}]}'; do
	if jq -n --argjson bad "${bad}" '{format_version:"1.2",errored:false,planned_values:{}} + $bad' |
		jq -ecs --arg mode push --arg operation "" --arg address "" -f .github/scripts/oci-plan.jq 2>/dev/null; then
		exit 1
	fi
done
