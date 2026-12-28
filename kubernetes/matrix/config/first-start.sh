# shellcheck shell=sh
# Start with an empty volume only if R2 has no backup. RESTORE names the file to
# bring back, or is `empty` to start again without one (docs/matrix.md#restore).
set -eu -o pipefail
: "${RESTORE?}"
umask 007

[ ! -e /volume/tuwunel/db/CURRENT ] || exit 0
if [ -z "${RESTORE}" ]; then
	found=$(rclone lsf --files-only backup:)
	[ -n "${found}" ] || exit 0
	echo 'The volume is empty, but R2 has a backup. Set RESTORE.'
	exit 1
fi
[ "${RESTORE}" != empty ] || exit 0

new=/volume/snapshots/.restore
rm -rf "${new}"
mkdir -p "${new}"
rm -f /tmp/copy
mkfifo /tmp/copy
sha256sum </tmp/copy >/tmp/sum &
rclone cat "backup:${RESTORE}" | tee /tmp/copy | tar -xf - -C "${new}"
wait $!
rclone cat "backup:${RESTORE}.sha256" | cmp - /tmp/sum
# The bridge has another user ID and the same group.
chmod -R g+rwX "${new}"
rm -rf /volume/tuwunel/* /volume/bridge/*
mkdir -p /volume/tuwunel /volume/bridge
mv "${new}/bridge/slack.db" /volume/bridge/
# Last, because it marks the volume as in use. A power loss must not keep only this.
sync
mv "${new}/tuwunel/db" /volume/tuwunel/
sync
rm -rf "${new}"
echo "Restored ${RESTORE}"
