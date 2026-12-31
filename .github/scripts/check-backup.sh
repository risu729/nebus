#!/usr/bin/env bash
# Run the nightly Vaultwarden restore check now. Print only whether it passed:
# its log counts the owner's items and can name files.
set -euo pipefail
shopt -s inherit_errexit

job="restore-check-${GITHUB_RUN_ID:?}-${GITHUB_RUN_ATTEMPT:?}"
kube=(kubectl -n vaultwarden --request-timeout=20s)

# The CronJob owns this Job and keeps only the last one that passed and failed.
"${kube[@]}" create job "${job}" --from=cronjob/restore-check >/dev/null
echo 'Restoring the Vaultwarden backup from R2. This takes about four minutes.'
state=
while ((SECONDS < 420)); do
	# One failed request does not end the check.
	if ! state=$("${kube[@]}" get job "${job}" -o json | jq -r '
    [.status.conditions[]? | select(.status == "True") | .type] |
    if index("Complete") then "passed" elif index("Failed") then "failed" else "" end'); then
		state=
	fi
	case "${state}" in
	passed)
		echo "The restored backup matches the server, and every volume has its copies, after ${SECONDS} s."
		exit 0
		;;
	failed) break ;;
	*) sleep 5 ;;
	esac
done
echo "The restore check ${state:-did not finish}. Its log is in the Job vaultwarden/${job}."
"${kube[@]}" get pods -l "batch.kubernetes.io/job-name=${job}" -o json | jq -r '.items[].status |
  "Pod: \(.phase)", ((.initContainerStatuses[]?, .containerStatuses[]?) |
    "\(.name): \(.state.waiting.reason // .state.terminated.reason // "running")")'
exit 1
