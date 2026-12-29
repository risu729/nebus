"""Check that the restored database has an item and R2 every file that it names."""

import json
import sqlite3
import sys

database = sqlite3.connect("file:/restore/db.sqlite3?mode=ro", uri=True)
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
(users,) = database.execute("SELECT count(*) FROM users").fetchone()
(items,) = database.execute("SELECT count(*) FROM ciphers").fetchone()
print(f"{users} accounts, {items} items, {len(expected)} files, {len(bad)} wrong")
for path in bad:
    print(f"Missing or cut off in R2: {path}")
# An empty database is whole, but it is not a backup of the vault.
if not items:
    print("The restored database has no item")
sys.exit(bool(bad) or not items)
