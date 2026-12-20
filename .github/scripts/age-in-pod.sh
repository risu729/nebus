# shellcheck shell=sh
# Sent over exec to a restricted pod. Never run in Actions or emit the identity.
set -eu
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
	status=$(curl --disable --silent --fail --noproxy '*' --max-time 20 \
		--cacert "${sa}/ca.crt" --header @authorization \
		--header 'Content-Type: application/json-patch+json' \
		--request PATCH --data-binary @patch.json --output /dev/null \
		--write-out '%{http_code}' "${api}$1")
	test "${status}" = 200
}

# Test the entire map at the API server. No existing key may be overwritten.
guard='{"op":"test","path":"/data","value":{"bootstrap.pending":"cGVuZGluZw=="}}'
case "$1" in
prepare)
	token=$(cat "${sa}/token")
	printf 'Authorization: Bearer %s\n' "${token}" >authorization
	unset token
	printf '[%s]\n' "${guard}" >patch.json
	patch '?dryRun=All'
	printf '%s  age.tar.gz\n' "$2" | sha256sum -c - >/dev/null
	tar -xzf age.tar.gz age/age age/age-keygen
	age/age-keygen -o nebus-flux.agekey 2>/dev/null
	age/age-keygen -y nebus-flux.agekey >public
	grep -q '^age1pq1' public
	sha256sum nebus-flux.agekey >identity.sha256
	age/age --encrypt --recipient "$3" --output backup.age nebus-flux.agekey
	sha256sum backup.age
	;;
install)
	printf '%s  backup.age\n' "$2" | sha256sum -c - >/dev/null
	sha256sum -c identity.sha256 >/dev/null
	encoded=$(base64 -w 0 nebus-flux.agekey)
	test -n "${encoded}"
	printf '[%s,{"op":"replace","path":"/data","value":{"nebus-flux.agekey":"%s"}}]\n' \
		"${guard}" "${encoded}" >patch.json
	patch ''
	;;
*) exit 1 ;;
esac
