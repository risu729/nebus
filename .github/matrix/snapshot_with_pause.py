"""Take a snapshot, and pause between its copies for a message from `checks.py`."""

import os
import runpy
import time
from pathlib import Path

PAUSE = Path("/shared/first-copy-done")


def pause():
    PAUSE.touch()
    while PAUSE.exists():
        time.sleep(0.2)


os.umask(0o027)
runpy.run_path("/work/snapshot.py")["snapshot"](between=pause)
