#!/usr/bin/env bash
# Run the nightly Vaultwarden restore check now. Print only whether it passed:
# its log counts the owner's items and can name files.
set -euo pipefail
shopt -s inherit_errexit

job="restore-check-${GITHUB_RUN_ID:?}-${GITHUB_RUN_ATTEMPT:?}"
k() { kubectl -n vaultwarden --request-timeout=20s "$@"; }

k create job "${job}" --from=cronjob/restore-check >/dev/null
trap 'k delete job "${job}" --wait=false >/dev/null' EXIT
echo 'Restoring the Vaultwarden backup from R2. This takes about three minutes.'
while ((SECONDS < 420)); do
	state=$(k get job "${job}" -o json | jq -r '
    [.status.conditions[]? | select(.status == "True") | .type] |
    if index("Complete") then "passed" elif index("Failed") then "failed" else "" end')
	case "${state}" in
	passed)
		echo "The backup was restored and no file is missing, after ${SECONDS} s."
		exit 0
		;;
	failed) break ;;
	*) sleep 5 ;;
	esac
done
echo 'The restore check did not pass.'
k get pods -l "batch.kubernetes.io/job-name=${job}" -o json | jq -r '.items[].status |
  "Pod: \(.phase)", ((.initContainerStatuses[]?, .containerStatuses[]?) |
    "\(.name): \(.state.waiting.reason // .state.terminated.reason // "running")")'
exit 1
