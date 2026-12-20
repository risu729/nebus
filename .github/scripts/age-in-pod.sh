# shellcheck shell=sh
# Mounted read-only in a restricted pod. Never run in Actions or emit the identity.
set -eu
# Only the runner's fixed vocabulary can reach the public log.
stage=start
report_status() {
	if [ "$1" -ne 0 ]; then
		printf "bootstrap:%s:%d\n" "${stage}" "$1" >&2
	fi
}
trap 'report_status "$?"' EXIT
umask 077
cd /work
sa=/var/run/secrets/kubernetes.io/serviceaccount
host=${KUBERNETES_SERVICE_HOST:?}
case "${host}" in
*:*) host="[${host}]" ;;
*) : ;;
esac
api="https://${host}:${KUBERNETES_SERVICE_PORT_HTTPS:?}/api/v1/namespaces/flux-system/secrets/sops-age"

patch() {
	# Do not print the response. Even a successful PATCH returns the entire Secret.
	stage=transport
	status=$(curl --disable --silent --noproxy '*' --max-time 20 \
		--cacert "${sa}/ca.crt" --header @authorization \
		--header 'Content-Type: application/json-patch+json' \
		--request PATCH --data-binary @patch.json --output /dev/null \
		--write-out '%{http_code}' "${api}$1")
	case "${status}" in
	200) : ;;
	401)
		stage=unauthenticated; exit 1
		;;
	403)
		stage=forbidden; exit 1
		;;
	422)
		stage=marker; exit 1
		;;
	*)
		stage=api; exit 1
		;;
	esac
}

# Test the entire map at the API server. No existing key may be overwritten.
guard='{"op":"test","path":"/data","value":{"bootstrap.pending":"cGVuZGluZw=="}}'
case "$1" in
prepare)
	stage=transfer
	printf '%s  /inputs/transfer.pub\n' "$3" | sha256sum -c - >/dev/null
	recipient=$(cat /inputs/transfer.pub)
	stage=archive
	cat /inputs/age.part-* >age.tar.gz
	printf '%s  age.tar.gz\n' "$2" | sha256sum -c - >/dev/null
	stage=token
	token=$(cat "${sa}/token")
	printf 'Authorization: Bearer %s\n' "${token}" >authorization
	unset token
	printf '[%s]\n' "${guard}" >patch.json
	patch '?dryRun=All'
	stage=extraction
	tar -xzf age.tar.gz age/age age/age-keygen
	stage=generation
	age/age-keygen -o nebus-flux.agekey 2>/dev/null
	stage=recipient
	age/age-keygen -y nebus-flux.agekey >public
	stage=format
	grep -q '^age1pq1' public
	sha256sum nebus-flux.agekey >identity.sha256
	stage=encryption
	age/age --encrypt --recipient "${recipient}" --output backup.age nebus-flux.agekey
	sha256sum backup.age
	;;
install)
	stage=backup
	printf '%s  backup.age\n' "$2" | sha256sum -c - >/dev/null
	sha256sum -c identity.sha256 >/dev/null
	stage=encoding
	encoded=$(base64 -w 0 nebus-flux.agekey)
	test -n "${encoded}"
	printf '[%s,{"op":"replace","path":"/data","value":{"nebus-flux.agekey":"%s"}}]\n' \
		"${guard}" "${encoded}" >patch.json
	patch ''
	;;
*)
	stage=argument; exit 1
	;;
esac
