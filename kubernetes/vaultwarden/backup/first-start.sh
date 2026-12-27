# shellcheck shell=busybox
# Start with an empty database only if R2 has no backup. Otherwise the volume is
# lost, and new writes would go on top of the last good backup.
set -eu
: "${BACKUP:?}"
[[ ! -s /data/db.sqlite3 ]] || exit 0
found=$(rclone lsf --recursive --files-only --include '/db/**' "r2:${BACKUP}")
[[ -z ${found} ]] && exit 0
echo 'The database is missing, but R2 has a backup. Restore it first.'
exit 1
