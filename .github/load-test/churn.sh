#!/bin/sh
# Scenario 4 of the load test (docs/cluster.md#load-test): every second, creates and
# deletes 10 ConfigMaps in namespace load-test through the API, and prints one line
# "<created> <deleted>" with how many of each succeeded.
set -eu

sa=/var/run/secrets/kubernetes.io/serviceaccount
api=https://kubernetes.default.svc/api/v1/namespaces/load-test/configmaps

request() {
  curl --silent --output /dev/null --write-out '%{http_code}' --max-time 5 \
    --cacert "${sa}/ca.crt" --header "Authorization: Bearer $(cat "${sa}/token")" "$@" ||
    true
}

batch() {
  created=0
  deleted=0
  for i in 0 1 2 3 4 5 6 7 8 9; do
    name="churn-$1-${i}"
    if [ "$(request --request POST --header 'Content-Type: application/json' \
      --data "{\"metadata\":{\"name\":\"${name}\"}}" "${api}")" = 201 ]; then
      created=$((created + 1))
    fi
    if [ "$(request --request DELETE "${api}/${name}")" = 200 ]; then
      deleted=$((deleted + 1))
    fi
  done
  echo "${created} ${deleted}"
}

second=0
while true; do
  # A slow batch overlaps the next one rather than lowering the rate.
  batch "${second}" &
  second=$((second + 1))
  sleep 1
done
