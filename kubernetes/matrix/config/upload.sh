# shellcheck shell=sh
# Encrypt each snapshot, send it to R2 and read it back (docs/matrix.md#backup).
# The checksum beside a file says that it arrived whole. Never overwrite a file,
# because the bucket refuses that for 3 days.
set -u -o pipefail
: "${KEEP:?}" "${KEEP_DAYS:?}"
umask 077

send() {
	now=$(date -u +%Y%m%dT%H%M%SZ)
	file=$1-${now}.tar
	rm -f /tmp/copy /tmp/sum
	mkfifo /tmp/copy
	sha256sum </tmp/copy >/tmp/sum &
	tar -cf - -C "/snapshots/$1" . | tee /tmp/copy | rclone rcat "backup:${file}" || return 1
	wait $!
	rclone cat "backup:${file}" | sha256sum | cmp -s - /tmp/sum || return 1
	# If a newer snapshot replaced this one, tar may have missed files.
	[ -d "/snapshots/$1" ] || return 1
	rclone rcat "backup:${file}.sha256" </tmp/sum || return 1
	echo "Sent ${file}"
}

# Keep the newest good files, however old they are. Delete what is older than them
# and than the bucket's lock.
clean() {
	rclone lsf --files-only backup: >/tmp/files || return 1
	oldest=$(grep '\.sha256$' /tmp/files | sort -r | sed -n "${KEEP}p")
	[ -n "${oldest}" ] || return 0
	now=$(date +%s)
	before=$(date -u -d "@$((now - KEEP_DAYS * 86400))" +%Y%m%dT%H%M%SZ)
	awk -v oldest="${oldest%.sha256}" -v before="${before}" \
		'$0 < oldest && $0 < before' /tmp/files >/tmp/old
	while read -r file; do
		rclone deletefile "backup:${file}" || return 1
		echo "Deleted ${file}"
	done </tmp/old
}

is_sent() {
	rclone lsf --files-only --include "$1-*.sha256" backup: >/tmp/sent && [ -s /tmp/sent ]
}

send_new() {
	for folder in /snapshots/2*; do
		name=${folder##*/}
		[ -d "${folder}" ] && [ "${name}" != "${sent:-}" ] || continue
		if is_sent "${name}" || { send "${name}" && clean; }; then
			sent=${name}
		else
			echo "Could not send ${name}" >&2
			return 1
		fi
	done
}

if [ "${1:-}" = once ]; then
	send_new
	exit
fi
trap 'exit 0' TERM
while :; do
	# A failed copy also stays in R2 for 3 days, so do not try again soon.
	if send_new; then pause=60; else pause=3600; fi
	sleep "${pause}" &
	wait $!
done
