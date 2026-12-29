"""Take a snapshot a day for upload.sh (docs/matrix.md#backup).

A snapshot has the same folders as the volume. It lies on the volume, so Tuwunel's
files are hard links. They take space only once Tuwunel deletes its own.
"""

import os
import shutil
import signal
import sqlite3
import subprocess
import sys
import time
from pathlib import Path

VOLUME = Path("/volume")
SNAPSHOTS = VOLUME / "snapshots"
DAY = 24 * 60 * 60
NAME = "%Y%m%dT%H%M%SZ"


def copy_bridge(name, target):
    source = VOLUME / f"bridge/{name}/{name}.db"
    # Without the bridge, SQLite would create this file for the wrong user, and the
    # bridge could not write to it.
    if not source.with_name(f"{name}.db-shm").exists():
        raise RuntimeError(f"the {name} bridge has not opened its database")
    folder = target / "bridge" / name
    folder.mkdir(parents=True)
    copy = sqlite3.connect(folder / source.name)
    reader = sqlite3.connect(f"file:{source}?mode=ro", uri=True)
    reader.backup(copy)
    copy.execute("pragma journal_mode = delete")
    if copy.execute("pragma integrity_check").fetchone() != ("ok",):
        raise RuntimeError(f"the copy of the {name} bridge's database is damaged")
    reader.close()
    copy.close()


def copy_tuwunel(target):
    # Tuwunel's signal_execute writes the checkpoint here (tuwunel.toml).
    checkpoint = VOLUME / "tuwunel/checkpoint"
    shutil.rmtree(checkpoint, ignore_errors=True)
    pid = subprocess.check_output(["pidof", "-s", "tuwunel"], text=True)
    os.kill(int(pid), signal.SIGUSR2)
    start = time.monotonic()
    while not checkpoint.exists():
        if time.monotonic() - start > 60:
            raise RuntimeError("Tuwunel wrote no checkpoint")
        time.sleep(0.2)
    folder = target / "tuwunel"
    folder.mkdir()
    checkpoint.rename(folder / "db")
    media = VOLUME / "tuwunel/db/media"
    if media.exists():
        shutil.copytree(media, folder / "db/media", copy_function=os.link)


def snapshot(between=lambda: None):
    new, old = SNAPSHOTS / ".new", SNAPSHOTS / ".old"
    for folder in (new, old):
        shutil.rmtree(folder, ignore_errors=True)
    new.mkdir(parents=True)
    # In this order no message can be missing after a restore. Every folder counts, so
    # that a new bridge cannot be left out.
    bridges = sorted(folder.name for folder in (VOLUME / "bridge").iterdir())
    if not bridges:
        raise RuntimeError("no bridge has a folder")
    for name in bridges:
        copy_bridge(name, new)
    between()
    copy_tuwunel(new)
    before = list(SNAPSHOTS.glob("2*"))
    new.rename(SNAPSHOTS / time.strftime(NAME, time.gmtime()))
    # upload.sh must never see a folder that is half deleted.
    for folder in before:
        shutil.rmtree(folder.rename(old))


def is_due():
    newest = max((folder.name for folder in SNAPSHOTS.glob("2*")), default="")
    return newest < time.strftime(NAME, time.gmtime(time.time() - DAY))


def main():
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    os.umask(0o027)
    while True:
        try:
            if is_due():
                snapshot()
                print("Took a snapshot", flush=True)
        except (OSError, RuntimeError, sqlite3.Error, subprocess.SubprocessError) as e:
            print(f"No snapshot: {e}", flush=True)
        time.sleep(60)


if __name__ == "__main__":
    main()
