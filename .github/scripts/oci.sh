# shellcheck shell=bash
set -euo pipefail
umask 077
private=$(mktemp -d)
trap 'rm -rf "$private"' EXIT
plan="${private}/plan"
mode=${MODE:?}

# Diagnostics, provider output and raw plans can include private values.
tofu -chdir=oci init -lockfile=readonly >/dev/null 2>&1
args=(-lock-timeout=5m)
if [[ ${mode} == preview ]]; then
	args=(-lock=false)
fi
tofu -chdir=oci plan "${args[@]}" -json -out="${plan}" 2>/dev/null |
	jq -es '
    ([.[] | select(.type == "change_summary" and .changes.operation == "plan")] | length == 1)
    and all(.[]; .type != "diagnostic" or
      (.diagnostic.severity == "warning" and
       ([.diagnostic.summary, .diagnostic.detail] | join(" ") |
        test("targeting|excluding|incomplete|partial plan|deferred"; "i") | not)))
  ' >/dev/null
result=$(tofu -chdir=oci show -json "${plan}" 2>/dev/null |
	jq -ecs --arg mode "${mode}" --arg address "${ADDRESS:-}" --arg operation "${OPERATION:-}" -f .github/scripts/oci-plan.jq 2>/dev/null)
printf '%s\n' "${result}"
jq -e '.allowed' <<<"${result}" >/dev/null
if [[ ${mode} != preview ]]; then
	# Apply only the plan of main's latest commit.
	main_sha=$(gh api "repos/${GITHUB_REPOSITORY:?}/git/ref/heads/main" --jq .object.sha)
	[[ ${main_sha} == "${GITHUB_SHA:?}" ]]
	tofu -chdir=oci apply -lock-timeout=5m "${plan}" >/dev/null 2>&1
fi
