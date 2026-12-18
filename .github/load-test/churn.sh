#!/bin/sh
# Scenario 4 of the load test (docs/cluster.md#load-test): once a second, creates and
# deletes 10 ConfigMaps in namespace load-test through the API in one curl connection,
# and prints one line "<created> <deleted>" with how many of each succeeded. A batch that
# takes longer than a second delays the next, so the rate drops instead of piling up.
set -eu

sa=/var/run/secrets/kubernetes.io/serviceaccount
api=https://kubernetes.default.svc/api/v1/namespaces/load-test/configmaps

batch() {
	id=$1
	token=$(cat "${sa}/token")
	set --
	for i in 0 1 2 3 4 5 6 7 8 9; do
		name="churn-${id}-${i}"
		[ "$#" -gt 0 ] && set -- "$@" --next
		# Options apply to one transfer each, so they repeat after every --next.
		set -- "$@" --max-time 5 --cacert "${sa}/ca.crt" \
			--header "Authorization: Bearer ${token}" --output /dev/null \
			--write-out '%{http_code}\n' --header 'Content-Type: application/json' \
			--data "{\"metadata\":{\"name\":\"${name}\"}}" "${api}" \
			--next --max-time 5 --cacert "${sa}/ca.crt" \
			--header "Authorization: Bearer ${token}" --output /dev/null \
			--write-out '%{http_code}\n' --request DELETE "${api}/${name}"
	done
	# Odd lines answer the creations (201), even lines the deletions (200). A failed
	# transfer counts as missing, so curl's exit status does not matter.
	{ curl --silent "$@" || true; } |
		awk 'NR % 2 == 1 && $1 == 201 { c++ } NR % 2 == 0 && $1 == 200 { d++ }
      END { print c + 0, d + 0 }'
}

second=0
while true; do
	now=$(date +%s)
	batch "${second}"
	second=$((second + 1))
	while current=$(date +%s) && [ "${current}" = "${now}" ]; do
		sleep 0.1
	done
done
