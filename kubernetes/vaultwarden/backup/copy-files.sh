# shellcheck shell=busybox
# Files never change after their upload, so the size is enough to compare. Wait a
# minute, because Vaultwarden writes them in place.
: "${BACKUP:?}"
trap 'exit 0' TERM
while :; do
	for folder in attachments sends; do
		[[ ! -d "/data/${folder}" ]] || rclone copy --min-age 1m --size-only \
			"/data/${folder}" "r2:${BACKUP}/${folder}"
	done
	sleep 60 &
	wait $!
done
