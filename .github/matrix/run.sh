#!/usr/bin/env bash
# Run the chat bridges with stand-ins and check the design (docs/matrix.md). It uses
# the configuration and scripts of the cluster, kubernetes/matrix/config.
set -euo pipefail

cd "$(dirname "$0")"

tuwunel=ghcr.io/matrix-construct/tuwunel:v2.1.1@sha256:9f6c4e472b63fb0be4c81ad346c32cd596adc9a4370e7b455a7d4c481d869c42
slack=dock.mau.dev/mautrix/slack@sha256:8e60f13bc33996542fdd565fc3ca61ff8ca02a2d5056b19b7168ffb7f9b46323
mcp=ghcr.io/mindroom-ai/matrix-mcp:v0.13.1@sha256:94a9ec2c08312a8060a11cf6439a6e4310405c470a1a2a6b8985e7a4b4e1ad94
rclone=docker.io/rclone/rclone:1.76.1@sha256:62dae32d3bf7a5d665b6bdb184ae8a154f94a4ef3481de0172d9f25768166134
python=docker.io/library/python:3.15.3-alpine3.25@sha256:13776e2caf0d34b5e76aedb7cec8682d4912b694e2cfda15ec7391124c1d211b
prefix=matrix-trial-$$
work=$(mktemp -d)

cleanup() {
	docker ps --all --quiet --filter "label=${prefix}" | xargs --no-run-if-empty docker rm --force >/dev/null
	docker volume ls --quiet --filter "label=${prefix}" | xargs --no-run-if-empty docker volume rm >/dev/null
	docker network rm "${prefix}" "${prefix}-services" >/dev/null 2>&1 || true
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
	run --rm --user 0 --network "${prefix}-services" --volume "${prefix}-shared:/shared" \
		--entrypoint python "${mcp}" /work/checks.py "$@"
}

# Add the volume, `volume-subpath` and `dst`. It mounts a folder like `subPath`.
folder=type=volume,volume-nocopy,src=${prefix}-

# By default Tuwunel sends no notification to a private address, such as the stand-in's.
start_tuwunel() {
	run --user 1000:2000 "${restricted[@]}" --mount "${folder}$1,volume-subpath=tuwunel,dst=/data" \
		--mount "${folder}secrets,volume-subpath=appservices,dst=/appservices" \
		--env TUWUNEL_CONFIG=/work/tuwunel.toml \
		--env TUWUNEL_NETWORK__HTTP__IP_RANGE_DENYLIST='[]' "${@:2}"
}

create_account() {
	start_tuwunel "$1" --rm --env TUWUNEL_LOG=error \
		--env TUWUNEL_ADMIN__EXECUTE_ERRORS_IGNORE=true \
		--env "TUWUNEL_ADMIN__EXECUTE=[\"users create-user owner $2\",
			\"users reset-password --no-logout-devices owner $2\",
			\"users clear-one-time-keys\", \"server shutdown\"]" \
		"${tuwunel}" --maintenance \
		>"${work}/account.log" 2>&1
	if grep -q "$2" "${work}/account.log"; then
		echo 'Tuwunel printed the password' >&2
		exit 1
	fi
}

# rclone writes to a local folder in the place of R2.
start_rclone() {
	run "${restricted[@]}" --env-file rclone.env --env RCLONE_CONFIG_R2_TYPE=local \
		--env RCLONE_CONFIG_BACKUP_PASSWORD="${backup_password}" \
		--volume "${prefix}-shared:/shared" --workdir /shared/bucket --entrypoint sh "$@"
}

# Tuwunel and the bridge share a network like the containers of a pod. The WARP client is
# not here, because it needs a real account, and neither is the cluster's network policy.
start_pod() {
	run --detach --name "${prefix}-pod" --network-alias pod.test \
		--entrypoint sleep "${python}" infinity >/dev/null
	docker network connect "${prefix}-services" "${prefix}-pod"
	network="container:${prefix}-pod" start_tuwunel "$1" --detach \
		--name "${prefix}-tuwunel" "${tuwunel}" >/dev/null
	network="container:${prefix}-pod" run --detach --name "${prefix}-bridge" \
		--user 1001:2000 "${restricted[@]}" --workdir /tmp \
		--mount "${folder}$1,volume-subpath=bridge/slack,dst=/data" --volume "${prefix}-secrets:/secrets:ro" \
		--env BRIDGE_APPSERVICE__AS_TOKEN_FILE=/secrets/as-token \
		--env BRIDGE_APPSERVICE__HS_TOKEN_FILE=/secrets/hs-token \
		--env BRIDGE_PROVISIONING__SHARED_SECRET_FILE=/secrets/shared-secret \
		--env BRIDGE_HOMESERVER__STATUS_ENDPOINT=http://access.test:8080/report/slack \
		--env SSL_CERT_FILE=/work/ca.pem \
		--entrypoint mautrix-slack \
		"${slack}" --no-update --config=/work/slack.yaml >/dev/null
}

stop_pod() {
	docker rm --force "${prefix}"-{bridge,tuwunel,pod} >/dev/null
}

docker network create "${prefix}" >/dev/null
docker network create "${prefix}-services" >/dev/null
for volume in shared secrets data restored mcp; do
	docker volume create --label "${prefix}" "${prefix}-${volume}" >/dev/null
done

openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj /CN=slack.com \
	-addext 'subjectAltName=DNS:slack.com,DNS:*.slack.com' \
	-keyout "${work}/ca.key" -out "${work}/ca.pem" 2>/dev/null
cp ../../kubernetes/matrix/config/* ./*.py "${work}/"
cd "${work}"
echo synthetic-owner >"${work}/owner-password"
echo synthetic-push-key >"${work}/push-key"
chmod -R a+rX "${work}"

backup_password=$(docker run --rm "${rclone}" obscure synthetic-backup)

# The registration with its two tokens, and the folders of the volume.
root --volume "${prefix}-secrets:/secrets" "${slack}" -c '
	cp /work/slack.yaml /tmp
	mkdir /secrets/appservices
	mautrix-slack -g -c /tmp/slack.yaml -r /secrets/appservices/slack.yaml
	sed -n "s/^as_token: //p" /secrets/appservices/slack.yaml >/secrets/as-token
	sed -n "s/^hs_token: //p" /secrets/appservices/slack.yaml >/secrets/hs-token
	echo synthetic-shared-secret >/secrets/shared-secret
	chmod -R a+rX /secrets' >/dev/null
# What the Worker knows of it.
root --volume "${prefix}-secrets:/secrets" --volume "${prefix}-shared:/shared" "${slack}" -c \
	'tr -d "\n" </secrets/as-token | sha256sum | cut -d " " -f 1 >/shared/slack-report-sha256'
root --volume "${prefix}-data:/volumes/data" --volume "${prefix}-restored:/volumes/restored" \
	--volume "${prefix}-shared:/shared" --volume "${prefix}-mcp:/mcp" "${python}" -c '
		cd /volumes
		mkdir -p data/tuwunel data/bridge/slack data/snapshots
		mkdir -p restored/tuwunel restored/bridge/slack restored/snapshots
		chgrp -R 2000 .
		chmod -R 2775 .
		mkdir -p /shared/bucket/nebus-matrix-backup
		chmod 0777 /shared /shared/bucket/nebus-matrix-backup
		chown 10001:10001 /mcp
		touch /shared/worker-down'
create_account data synthetic-first
# A later start takes a changed password from the Secret.
create_account data synthetic-owner

checks keys
aliases=()
for host in slack.com {app,edgeapi,files,wss-primary,team-one,team-two}.slack.com; do
	aliases+=(--network-alias "${host}")
done
network="${prefix}-services" run --detach "${aliases[@]}" --user 0 \
	--volume "${prefix}-shared:/shared" --entrypoint python "${mcp}" /work/stand_in_slack.py >/dev/null
run --detach --network-alias access.test --user 0 --volume "${prefix}-shared:/shared" \
	--entrypoint python "${mcp}" /work/stand_in_access.py >/dev/null

start_pod data
checks start sign_in api messages deleted sign_out

# The message stayed because Tuwunel refused, not because the bridge never asked.
docker logs "${prefix}-bridge" >"${work}/bridge.log" 2>&1
if ! grep -q 'Failed to redact message part' "${work}/bridge.log"; then
	echo 'The bridge did not try to delete the message' >&2
	exit 1
fi

matrix_mcp() {
	run --user 10001:10001 "${restricted[@]}" --network-alias mcp.test \
		--volume "${prefix}-mcp:/config" --env XDG_CONFIG_HOME=/config "$@"
}
sign_in_matrix_mcp() {
	matrix_mcp --rm --env MATRIX_URL=http://pod.test:8008 --env MATRIX_USER=owner \
		--env MATRIX_PASSWORD_FILE=/work/owner-password --env PUSH_KEY_FILE=/work/push-key \
		--env "PUSH_URL=$1" --env PUSH_PAUSED= --entrypoint python \
		"${mcp}" /work/sign_in_matrix_mcp.py
}
serve_matrix_mcp() {
	matrix_mcp --detach --env ACCESS_TEAM_URL=http://access.test:8080 \
		--env "ACCESS_AUDIENCE=$1" "${@:2}" --entrypoint python \
		"${mcp}" /work/serve_matrix_mcp.py >/dev/null
}
sign_in_matrix_mcp ''
serve_matrix_mcp trial --name "${prefix}-mcp"
checks mcp
root --volume "${prefix}-mcp:/config" --volume "${prefix}-shared:/shared" "${python}" -c \
	'cp /config/matrix-mcp/config.json /shared/old-session.json'
sign_in_matrix_mcp http://access.test:8080/in/matrix/_matrix/push/v1/notify
docker restart "${prefix}-mcp" >/dev/null
checks mcp_restarted
serve_matrix_mcp '' --name "${prefix}-no-audience"
result=$(timeout 20 docker wait "${prefix}-no-audience")
if [[ ${result} != 1 ]]; then
	echo 'matrix-mcp must not start without an audience' >&2
	exit 1
fi

run --user 1000:2000 "${restricted[@]}" --detach --name "${prefix}-snapshot" \
	--pid "container:${prefix}-tuwunel" --volume "${prefix}-data:/volume" \
	--volume "${prefix}-shared:/shared" "${python}" \
	python -B /work/snapshot_with_pause.py >/dev/null
checks during_backup
result=$(docker wait "${prefix}-snapshot")
if [[ ${result} != 0 ]]; then
	docker logs "${prefix}-snapshot" >&2
	exit 1
fi

upload() {
	start_rclone --user 1003:2000 \
		--mount "${folder}data,volume-subpath=snapshots,dst=/snapshots,readonly" \
		"${rclone}" /work/upload.sh once
}
checks old_backups
upload
checks uploaded
upload >"${work}/second-upload"
if [[ -s ${work}/second-upload ]]; then
	echo 'The same snapshot was sent twice' >&2
	exit 1
fi
checks after_backup
stop_pod

# Restore into an empty volume. Settings and secrets come from Git, not the backup.
first_start() {
	start_rclone --user 1000:2000 --volume "${prefix}-restored:/volume" --env "RESTORE=$1" \
		"${@:2}" "${rclone}" /work/first-start.sh
}
first_start '' --detach --name "${prefix}-no-restore" >/dev/null
result=$(timeout 20 docker wait "${prefix}-no-restore")
if [[ ${result} != 1 ]]; then
	echo 'An empty volume must not start while there is a backup' >&2
	exit 1
fi
root --volume "${prefix}-shared:/shared" "${python}" -c 'cat /shared/newest' >"${work}/newest"
first_start "$(<"${work}/newest")"
# The volume is in use now, so nothing happens.
first_start ''
create_account restored synthetic-owner
start_pod restored
checks restored

# As if the Worker still knew the token before a change.
root --volume "${prefix}-shared:/shared" "${python}" -c \
	'echo other | sha256sum | cut -d " " -f 1 >/shared/slack-report-sha256'
docker restart "${prefix}-bridge" >/dev/null
checks wrong_token hosts
