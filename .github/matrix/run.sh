#!/usr/bin/env bash
# Run the Slack bridge with stand-ins and check the design (docs/matrix.md).
set -euo pipefail

cd "$(dirname "$0")"

tuwunel=ghcr.io/matrix-construct/tuwunel:v2.1.1@sha256:9f6c4e472b63fb0be4c81ad346c32cd596adc9a4370e7b455a7d4c481d869c42
slack=dock.mau.dev/mautrix/slack@sha256:8e60f13bc33996542fdd565fc3ca61ff8ca02a2d5056b19b7168ffb7f9b46323
mcp=ghcr.io/mindroom-ai/matrix-mcp:v0.13.1@sha256:94a9ec2c08312a8060a11cf6439a6e4310405c470a1a2a6b8985e7a4b4e1ad94
caddy=docker.io/library/caddy:2.11.9-alpine@sha256:003a97808e781aa9f7e75cc2f43d34d461099031faf5e20faefb9f61126836f0
prefix=matrix-trial-$$
work=$(mktemp -d)

cleanup() {
	docker ps --all --quiet --filter "label=${prefix}" | xargs --no-run-if-empty docker rm --force >/dev/null
	docker volume ls --quiet --filter "label=${prefix}" | xargs --no-run-if-empty docker volume rm >/dev/null
	docker network rm "${prefix}" >/dev/null 2>&1 || true
	rm -rf "${work}"
}
trap cleanup EXIT

# Set `network` to join the network of another container.
run() {
	docker run --label "${prefix}" --network "${network:-${prefix}}" --volume "${work}:/work:ro" "$@"
}

# As the cluster would: no root, no capabilities, read-only root filesystem.
restricted=(--cap-drop ALL --security-opt no-new-privileges --read-only --tmpfs /tmp)

root() {
	run --rm --user 0 --entrypoint sh "$@"
}

checks() {
	run --rm --user 0 --volume "${prefix}-shared:/shared" --entrypoint python \
		"${mcp}" /work/checks.py "$@"
}

start_tuwunel() {
	run --user 1000:2000 "${restricted[@]}" --volume "$1:/data" \
		--env TUWUNEL_CONFIG=/work/tuwunel.toml "${@:2}"
}

start_proxy() {
	network="container:${prefix}-pod" run --detach --name "${prefix}-proxy" \
		--user 1002:1002 "${restricted[@]}" \
		--env WORKER_ORIGIN=http://access.test:8080 --env REPORT_PATH=/report \
		--env CF_ACCESS_CLIENT_ID=synthetic.access --env "CF_ACCESS_CLIENT_SECRET=$1" \
		"${caddy}" caddy run --config /work/Caddyfile >/dev/null
}

# Tuwunel, the bridge and the proxy share a network like the containers of a pod.
start_pod() {
	run --detach --name "${prefix}-pod" --network-alias pod.test \
		--entrypoint sleep "${caddy}" infinity >/dev/null
	start_proxy synthetic-secret
	network="container:${prefix}-pod" start_tuwunel "$1" --detach \
		--name "${prefix}-tuwunel" "${tuwunel}" >/dev/null
	network="container:${prefix}-pod" run --detach --name "${prefix}-bridge" \
		--user 1001:2000 "${restricted[@]}" --workdir /tmp --volume "$2:/data" \
		--env SSL_CERT_FILE=/work/ca.pem --entrypoint mautrix-slack \
		"${slack}" -n -c /data/config.yaml >/dev/null
}

stop_pod() {
	docker rm --force "${prefix}"-{bridge,tuwunel,proxy,pod} >/dev/null
}

docker network create "${prefix}" >/dev/null
for volume in shared tuwunel bridge stage tuwunel-restored bridge-restored mcp; do
	docker volume create --label "${prefix}" "${prefix}-${volume}" >/dev/null
done

openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=slack.com \
	-addext 'subjectAltName=DNS:slack.com,DNS:*.slack.com' \
	-keyout "${work}/ca.key" -out "${work}/ca.pem" 2>/dev/null
cp Caddyfile tuwunel.toml ./*.py backup.sh "${work}/"
echo synthetic-owner >"${work}/owner-password"
chmod -R a+rX "${work}"

# The bridge's configuration, its registration and the two accounts.
root --volume "${prefix}-bridge:/data" "${slack}" -c 'mautrix-slack -e -c /data/config.yaml' >/dev/null
root --volume "${prefix}-bridge:/data" "${mcp}" -c 'python /work/configure_bridge.py /data/config.yaml'
root --volume "${prefix}-bridge:/data" "${slack}" -c \
	'mautrix-slack -g -c /data/config.yaml -r /data/registration.yaml' >/dev/null
root --volume "${prefix}-bridge:/bridge" --volume "${prefix}-tuwunel:/tuwunel" \
	--volume "${prefix}-stage:/stage" --volume "${prefix}-shared:/shared" \
	--volume "${prefix}-mcp:/mcp" "${caddy}" -c '
		mkdir /tuwunel/appservices
		cp /bridge/registration.yaml /tuwunel/appservices/slack.yaml
		chown -R 1000:2000 /tuwunel /stage
		chown -R 1001:2000 /bridge
		chmod -R g+rwX /bridge /tuwunel
		chown 10001:10001 /mcp
		chmod 0777 /shared
		touch /shared/worker-down
		chmod 2770 /bridge'
start_tuwunel "${prefix}-tuwunel" --rm "${tuwunel}" \
	--execute 'users create-user admin synthetic-admin' \
	--execute 'users make-user-admin admin' \
	--execute 'users create-user owner synthetic-owner' \
	--execute 'server shutdown' >"${work}/accounts.log" 2>&1

checks keys
aliases=()
for host in slack.com {app,edgeapi,files,wss-primary,team-one,team-two}.slack.com; do
	aliases+=(--network-alias "${host}")
done
run --detach "${aliases[@]}" --user 0 --volume "${prefix}-shared:/shared" \
	--entrypoint python "${mcp}" /work/stand_in_slack.py >/dev/null
run --detach --network-alias access.test --user 0 --volume "${prefix}-shared:/shared" \
	--entrypoint python "${mcp}" /work/stand_in_access.py >/dev/null

start_pod "${prefix}-tuwunel" "${prefix}-bridge"
checks start sign_in api messages sign_out

matrix_mcp() {
	run --user 10001:10001 "${restricted[@]}" --network-alias mcp.test \
		--volume "${prefix}-mcp:/config" --env XDG_CONFIG_HOME=/config "$@"
}
sign_in_matrix_mcp() {
	matrix_mcp --rm --env MATRIX_URL=http://pod.test:8008 --env MATRIX_USER=owner \
		--env MATRIX_PASSWORD_FILE=/work/owner-password --entrypoint python \
		"${mcp}" /work/sign_in_matrix_mcp.py
}
serve_matrix_mcp() {
	matrix_mcp --detach --env ACCESS_TEAM_URL=http://access.test:8080 \
		--env "ACCESS_AUDIENCE=$1" "${@:2}" --entrypoint python \
		"${mcp}" /work/serve_matrix_mcp.py >/dev/null
}
sign_in_matrix_mcp
serve_matrix_mcp trial --name "${prefix}-mcp"
checks mcp
root --volume "${prefix}-mcp:/config" --volume "${prefix}-shared:/shared" "${caddy}" -c \
	'cp /config/matrix-mcp/config.json /shared/old-session.json'
sign_in_matrix_mcp
docker restart "${prefix}-mcp" >/dev/null
checks mcp_restarted
serve_matrix_mcp '' --name "${prefix}-no-audience"
result=$(timeout 20 docker wait "${prefix}-no-audience")
if [[ ${result} != 1 ]]; then
	echo 'matrix-mcp must not start without an audience' >&2
	exit 1
fi

run --user 1000:2000 "${restricted[@]}" --detach --name "${prefix}-backup" \
	--pid "container:${prefix}-tuwunel" --volume "${prefix}-bridge:/bridge" \
	--volume "${prefix}-tuwunel:/tuwunel" --volume "${prefix}-stage:/stage" \
	--volume "${prefix}-shared:/shared" --entrypoint sh "${mcp}" /work/backup.sh >/dev/null
checks during_backup
result=$(docker wait "${prefix}-backup")
if [[ ${result} != 0 ]]; then
	docker logs "${prefix}-backup" >&2
	exit 1
fi
checks after_backup
stop_pod

# Restore into empty volumes. Settings and secrets come from Git, not the backup.
root --volume "${prefix}-bridge:/bridge" --volume "${prefix}-tuwunel:/tuwunel" \
	--volume "${prefix}-bridge-restored:/new-bridge" \
	--volume "${prefix}-tuwunel-restored:/new-tuwunel" \
	--volume "${prefix}-stage:/stage" "${caddy}" -c '
		cp -R /stage/db /tuwunel/appservices /new-tuwunel/
		cp /stage/slack.db /bridge/config.yaml /new-bridge/
		chown -R 1000:2000 /new-tuwunel
		chown -R 1001:2000 /new-bridge'
start_tuwunel "${prefix}-tuwunel-restored" --rm "${tuwunel}" --maintenance \
	--execute 'users clear-one-time-keys' --execute 'server shutdown' >"${work}/restore.log" 2>&1
start_pod "${prefix}-tuwunel-restored" "${prefix}-bridge-restored"
checks restored

docker rm --force "${prefix}-proxy" >/dev/null
start_proxy wrong
docker restart "${prefix}-bridge" >/dev/null
checks wrong_token hosts
