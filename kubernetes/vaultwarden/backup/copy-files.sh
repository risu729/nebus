# shellcheck shell=busybox
# Files never change after their upload, so the size is enough to compare. Wait a
# minute, because Vaultwarden writes them in place. Ask R2 only after a change,
# because listing the bucket every minute could cost money.
: "${BACKUP:?}"
trap 'exit 0' TERM
done_until=/tmp/done-until
while :; do
	# Files younger than a minute are left for the next pass.
	now=$(date +%s)
	touch -d "@$((now - 90))" /tmp/next
	ok=1
	for folder in attachments sends; do
		[[ -d "/data/${folder}" ]] || continue
		if [[ -e ${done_until} ]]; then
			new=$(find "/data/${folder}" -type f -newer "${done_until}") || ok=
			[[ -n ${new} ]] || continue
		fi
		rclone copy --fast-list --min-age 1m --size-only \
			"/data/${folder}" "r2:${BACKUP}/${folder}" || ok=
	done
	[[ -z ${ok} ]] || mv /tmp/next "${done_until}"
	sleep 60 &
	wait $!
done
