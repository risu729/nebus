"""Have the bridge of LINE or LinkedIn import its history again, once, before it starts.

Nothing changes in the service itself. A failure changes nothing, and the next start
tries again.
"""

import sqlite3
import sys
from pathlib import Path

[service] = sys.argv[1:]
database = Path(f"/data/{service}.db")
done = Path("/data/imported-again")
if done.exists() or not database.exists():
    raise SystemExit
db = sqlite3.connect(database, autocommit=True)
db.execute("PRAGMA foreign_keys = ON")
# There is no folder for temporary files.
db.execute("PRAGMA temp_store = MEMORY")
db.execute("BEGIN IMMEDIATE")
rooms = []
if service == "line":
    # A history goes only into a room without messages. Forget the rooms that stopped at
    # the earlier limit of 50, with their messages, and the bridge makes new ones. Some
    # of the 50 had nothing to show, such as a changed group name. The old rooms stay in
    # Tuwunel until the owner leaves them.
    rooms = db.execute("""
        SELECT mxid, bridge_id, id, receiver FROM portal WHERE mxid IS NOT NULL AND (
            SELECT count(DISTINCT message.id) FROM message
            WHERE message.bridge_id = portal.bridge_id
            AND room_id = portal.id AND room_receiver = portal.receiver
        ) >= 30
    """).fetchall()
    db.executemany(
        "DELETE FROM portal WHERE bridge_id = ? AND id = ? AND receiver = ?",
        [key for _, *key in rooms],
    )
else:
    # The bridge reads its list of chats only back to the last time it read all of them.
    # Without that time it reads the whole list, and adds the chats it has left out.
    db.execute("""
        UPDATE user_login SET metadata = json_remove(
            CAST(metadata AS TEXT), '$.conversations_paged_up_to',
            '$.partial_sync_start', '$.partial_sync_oldest'
        )
    """)
if db.execute("PRAGMA foreign_key_check").fetchone():
    raise SystemExit("the rows do not fit together")
db.execute("COMMIT")
db.close()
done.write_text("".join(f"{mxid}\n" for mxid, *_ in rooms))
print(f"{service}: ready to import again, {len(rooms)} rooms forgotten")
