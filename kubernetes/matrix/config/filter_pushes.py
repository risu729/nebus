"""Keep old messages out of the notifications (docs/matrix.md#new-messages).

A bridge can fetch a whole history at any start, and Tuwunel notifies for each of
its messages like for a new one. Its push names only the event, so this asks
Tuwunel when the message was sent. Invitations are left out too, because the owner's
account accepts each by itself.
"""

import json
import os
import re
import signal
import sys
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import quote
from urllib.request import Request, urlopen

ADDRESS = ("127.0.0.1", 8009)
TUWUNEL = "http://127.0.0.1:8008/_matrix/client/v3/rooms"
PATH = "/_matrix/push/v1/notify"
TARGET = os.environ["PUSH_TARGET"]
MAX_AGE = int(os.environ["MAX_AGE_HOURS"]) * 60 * 60
# Each bridge's bot is in the rooms of its service alone. The token by itself stands for
# the sender in the registration, a user with a random name who is in no room.
BOTS = {
    f"@{path.parent.name}bot:matrix.risunosu.com": path.read_text().strip()
    for path in sorted(Path("/tokens").glob("*/as-token"))
}
LIMIT = 64 * 1024
ID = re.compile(r"[!$][\w:.-]+")
# Cloudflare can refuse the one that Python sends by itself.
AGENT = {"user-agent": "matrix-push-filter"}


def read_event(room, event):
    """The event, or None if no bot can read it."""
    if not ID.fullmatch(room):
        return None
    if not ID.fullmatch(event):
        return None
    url = f"{TUWUNEL}/{quote(room, safe='')}/event/{quote(event, safe='')}"
    for bot, token in BOTS.items():
        request = Request(
            f"{url}?user_id={quote(bot, safe='')}",
            headers=AGENT | {"authorization": f"Bearer {token}"},
        )
        try:
            with urlopen(request, timeout=5) as response:
                return json.load(response)
        except HTTPError as error:
            # 400: not this bridge's bot. 401: another bridge's token may still be right.
            if error.code not in (400, 401, 403, 404):
                raise
    return None


def is_new(body):
    # What cannot be judged passes: too many notifications are better than none, and
    # Tuwunel holds back all later ones until this one is taken.
    try:
        notification = json.loads(body)["notification"]
        event = read_event(notification["room_id"], notification["event_id"])
        if event is None:
            print("cannot read the event of a push", file=sys.stderr)
            return True
        sent = event["origin_server_ts"] / 1000
        return event["type"] != "m.room.member" and sent > time.time() - MAX_AGE
    except (ValueError, KeyError, TypeError) as error:
        print(f"cannot judge a push: {type(error).__name__}", file=sys.stderr)
        return True


class Handler(BaseHTTPRequestHandler):
    timeout = 10

    def do_POST(self):
        size = int(self.headers.get("content-length", 0))
        if self.path != PATH or not 0 < size <= LIMIT:
            return self.answer(404)
        body = self.rfile.read(size)
        try:
            if not is_new(body):
                return self.answer(200, b'{"rejected":[]}')
            headers = AGENT | {"content-type": "application/json"}
            with urlopen(Request(TARGET, body, headers), timeout=20) as response:
                return self.answer(response.status, response.read(LIMIT))
        except HTTPError as error:
            return self.answer(error.code)
        except (URLError, OSError) as error:
            # Tuwunel tries again later.
            print(f"cannot pass a push on: {type(error).__name__}", file=sys.stderr)
            return self.answer(502)

    def answer(self, status, body=b"{}"):
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        """Every request would be a line."""


if __name__ == "__main__":
    if not BOTS:
        raise SystemExit("no token")
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    ThreadingHTTPServer(ADDRESS, Handler).serve_forever()
