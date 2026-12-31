"""Check the restored backup against the running server, and the copies of its disk.

`before` saves the running database before the restore. Without an argument, the
script checks the restored one.
"""

import json
import sqlite3
import sys
import time
import urllib.request

LINSTOR = "http://linstor-controller.piraeus-datastore.svc.cluster.local:3370/v1/view"
# Litestream sends changes within seconds.
UPLOAD = 60


def connect(path):
    return sqlite3.connect(f"file:{path}?mode=ro", uri=True)


def save_live():
    with (
        connect("/data/db.sqlite3") as live,
        sqlite3.connect("/restore/before") as copy,
    ):
        live.backup(copy)
    time.sleep(UPLOAD)


def files_wrong(database):
    expected = {
        f"attachments/{cipher}/{key}": size
        for key, cipher, size in database.execute(
            "SELECT id, cipher_uuid, file_size FROM attachments"
        )
    }
    for uuid, data in database.execute("SELECT uuid, data FROM sends WHERE atype = 1"):
        file = json.loads(data)
        expected[f"sends/{uuid}/{file['id']}"] = int(file["size"])

    stored = {}
    with open("/restore/files", encoding="utf-8") as listing:
        for line in listing:
            size, path = line.rstrip("\n").split(" ", 1)
            stored[path] = int(size)

    bad = [path for path, size in expected.items() if stored.get(path) != size]
    print(f"{len(expected)} files, {len(bad)} wrong")
    for path in bad:
        print(f"Missing or cut off in R2: {path}")
    return bool(bad)


def rows_missing(database):
    """Rows that were in the server both before and after must be in the backup."""
    before, after = connect("/restore/before"), connect("/data/db.sqlite3")
    missing = 0
    for (table,) in before.execute(
        "SELECT name FROM sqlite_schema WHERE type = 'table'"
        " AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '\\_litestream%' ESCAPE '\\'"
    ):
        query = f'SELECT * FROM "{table}"'
        kept = set(before.execute(query)) & set(after.execute(query))
        lost = len(kept - set(database.execute(query)))
        if lost:
            print(f"{lost} rows of {table} are not in the backup")
        missing += lost
    return bool(missing)


def view(name):
    with urllib.request.urlopen(f"{LINSTOR}/{name}", timeout=20) as answer:
        return json.load(answer)


def copies_wrong():
    """The checks of .github/scripts/check-storage.sh, for the volumes in use."""
    pools = [p for p in view("storage-pools") if p["storage_pool_name"] == "thin"]
    working = [
        p for p in pools if p.get("total_capacity", 0) > 0 and not p.get("reports")
    ]
    volumes = {}
    for resource in view("resources"):
        if "DISKLESS" in resource.get("flags", []):
            state = "Diskless"
        else:
            state = resource["volumes"][0].get("state", {}).get("disk_state", "unknown")
        volumes.setdefault(resource["name"], []).append(state)
    bad = [
        s for s in volumes.values() if sorted(s) != ["Diskless", "UpToDate", "UpToDate"]
    ]
    print(
        f"{len(working)} of 3 pools work, {len(volumes)} volumes, {len(bad)} wrong: {bad}"
    )
    return len(working) != 3 or not volumes or bool(bad)


def check():
    database = connect("/restore/db.sqlite3")
    (items,) = database.execute("SELECT count(*) FROM ciphers").fetchone()
    print(f"{items} items")
    # An empty database is whole, but it is not a backup of the vault.
    if not items:
        print("The restored database has no item")
    # Run every check, whichever fails.
    results = [not items, files_wrong(database), rows_missing(database), copies_wrong()]
    sys.exit(any(results))


if sys.argv[1:] == ["before"]:
    save_live()
else:
    check()
