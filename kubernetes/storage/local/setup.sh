#!/bin/sh
set -eu
: "${VOL_DIR:?missing local volume path}"
root=/var/mnt/local-path
# DirectoryOrCreate can silently bind a subdirectory of EPHEMERAL.
# Accept only the root of the mounted XFS filesystem.
awk -v root="${root}" '
  $4 == "/" && $5 == root && / - xfs / { found = 1 }
  END { exit !found }
' /proc/self/mountinfo
test "$(dirname "${VOL_DIR}")" = "${root}"
case "${VOL_DIR##*/}" in
pvc-*) mkdir -m 0700 "${VOL_DIR}" ;;
*) exit 1 ;;
esac
