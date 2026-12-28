#!/bin/sh
# Copy the bridge's database, a Tuwunel checkpoint and the media to /stage, in that
# order (docs/matrix.md#backup). Runs with Tuwunel's user ID and process namespace.
set -eu

python - <<'PYTHON'
import sqlite3

source = sqlite3.connect("/bridge/slack.db")
copy = sqlite3.connect("/stage/slack.db")
source.backup(copy)
copy.execute("pragma journal_mode = delete")
assert copy.execute("pragma integrity_check").fetchone() == ("ok",)
PYTHON

# The checks use this pause to send a message between the copies.
touch /shared/first-copy-done
while [ -e /shared/first-copy-done ]; do sleep 0.2; done

checkpoint=/tuwunel/checkpoint
rm -rf "${checkpoint}"
pid=$(pidof -s tuwunel)
kill -USR2 "${pid}"
tries=0
until [ -d "${checkpoint}" ]; do
	tries=$((tries + 1))
	if [ "${tries}" -gt 150 ]; then
		echo 'Tuwunel wrote no checkpoint' >&2
		exit 1
	fi
	sleep 0.2
done
rm -rf /stage/db
cp -R "${checkpoint}" /stage/db
rm -rf "${checkpoint}"
cp -R /tuwunel/db/media /stage/db/media
