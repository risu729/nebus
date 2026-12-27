"""Write synced data to a replicated volume, or verify it from another node."""

import hashlib
import os
import sys
import time

DATA = "/data/check"
CHUNK = 1024 * 1024
CHUNKS = 64
WRITES = 500


def verify(expected: str) -> None:
    with open(DATA, "rb") as file:
        if hashlib.file_digest(file, "sha256").hexdigest() != expected:
            sys.exit("The data differs.")
    print("The data is the same.")


def write() -> None:
    checksum = hashlib.sha256()
    # Sync each part. Unwritten data counts towards the pod's memory limit.
    with open(DATA, "wb") as file:
        for _ in range(CHUNKS):
            data = os.urandom(CHUNK)
            checksum.update(data)
            file.write(data)
            file.flush()
            os.fsync(file.fileno())
    times = []
    # A database commit is a small write that waits for the disk.
    with open("/data/small", "wb", buffering=0) as file:
        for _ in range(WRITES):
            start = time.perf_counter()
            file.write(bytes(4096))
            os.fdatasync(file.fileno())
            times.append((time.perf_counter() - start) * 1000)
    times.sort()
    print(f"p50={times[WRITES // 2]:.1f} p99={times[WRITES * 99 // 100]:.1f}")
    print(checksum.hexdigest())


if len(sys.argv) > 1:
    verify(sys.argv[1])
else:
    write()
