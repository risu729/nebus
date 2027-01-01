"""Local stand-in for Slack with invented users, messages and codes."""

import base64
import contextlib
import email
import hashlib
import json
import os
import random
import ssl
import string
import struct
import time
import urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from shared import totp

SHARED = Path("/shared")
START = 1_798_252_000
CHANNELS = int(os.environ.get("CHANNELS", "6"))
# Team ID: name, domain, two-factor authentication, single sign-on.
TEAMS = {
    "T1": ("Team One", "team-one", True, False),
    "T2": ("Team Two", "team-two", False, False),
    "T3": ("Team Three", "team-three", False, True),
}
PNG = base64.b64decode(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=="
)
USERS = {
    f"U{i}": {
        "id": f"U{i}",
        "team_id": "T1",
        "name": f"user{i}",
        "real_name": f"User {i}",
        "profile": {
            "real_name": f"User {i}",
            "display_name": f"user{i}",
            "email": f"u{i}@example.test",
        },
    }
    for i in range(10)
}
CONVERSATIONS = {
    f"C{i}": {
        "id": f"C{i}",
        "name": f"channel-{i}",
        "name_normalized": f"channel-{i}",
        "is_channel": True,
        "is_member": True,
        "is_general": i == 0,
        "num_members": 10,
        "creator": "U1",
        "created": START,
        "topic": {"value": ""},
        "purpose": {"value": ""},
        "latest": f"{START + i * 100 + 59}.000100",
    }
    for i in range(CHANNELS)
} | {
    f"D{i}": {
        "id": f"D{i}",
        "is_im": True,
        "is_open": True,
        "user": f"U{i}",
        "created": START,
        "latest": f"{START + i * 100 + 59}.000100",
    }
    for i in range(1, 3)
}

captcha = False
revoked: set[str] = set()
tokens: dict[str, str] = {}
email_code = ""
new_messages: dict[str, list] = {}
# Open websockets and the token of each.
sockets: dict = {}


def log(**entry):
    with (SHARED / "slack.jsonl").open("a") as file:
        file.write(json.dumps(entry, ensure_ascii=False) + "\n")


def new_token(team):
    token = f"xoxc-{team}-{len(tokens) + 1}"
    tokens[token] = team
    return token


def valid(token):
    return token in tokens and token not in revoked


def send_frame(connection, event):
    data = json.dumps(event).encode()
    size = (
        bytes([len(data)])
        if len(data) < 126
        else b"\x7e" + struct.pack(">H", len(data))
    )
    try:
        connection.sendall(b"\x81" + size + data)
    except OSError:
        sockets.pop(connection, None)


def push(event):
    """Record a message and send it to the sessions of its team."""
    team, channel = event.pop("team"), event["channel"]
    event["ts"] = f"{time.time():.6f}"
    new_messages.setdefault(team + channel, []).insert(0, event)
    for connection, token in list(sockets.items()):
        if tokens[token] == team:
            send_frame(connection, {**event, "team": team})


def history(team, channel):
    n = int(channel[1:])
    return new_messages.get(team + channel, []) + [
        {
            "type": "message",
            "user": f"U{(n + k) % 10}",
            "text": f"履歴 {channel} {k}",
            "ts": f"{START + n * 100 + k}.000100",
        }
        for k in range(59, -1, -1)
    ]


def latest(team, channel):
    messages = new_messages.get(team + channel)
    return messages[0]["ts"] if messages else CONVERSATIONS[channel]["latest"]


def control(name, query):
    """Change the stand-in from a check."""
    global captcha
    if name == "captcha":
        captcha = query["on"] == "1"
    elif name == "revoke":
        for token, team in tokens.items():
            if team == query["team"]:
                revoked.add(token)
        for connection, token in list(sockets.items()):
            if token in revoked:
                with contextlib.suppress(OSError):  # It may have closed by itself.
                    connection.shutdown(2)
    elif name == "message":
        push(
            {
                "type": "message",
                "team": query["team"],
                "channel": query["channel"],
                "user": "U3",
                "text": query["text"],
            }
        )
    elif name == "delete":
        team, channel = query["team"], query["channel"]
        messages = new_messages[team + channel]
        found = next(m for m in messages if m["text"] == query["text"])
        messages.remove(found)
        event = {
            "type": "message",
            "subtype": "message_deleted",
            "hidden": True,
            "channel": channel,
            "ts": f"{time.time():.6f}",
            "deleted_ts": found["ts"],
            "previous_message": found,
            "team": team,
        }
        for connection, token in list(sockets.items()):
            if tokens[token] == team:
                send_frame(connection, event)
    elif name == "image":
        url = "https://files.slack.com/files/a.png"
        file = {
            "id": "F1",
            "name": "a.png",
            "title": "a.png",
            "mimetype": "image/png",
            "filetype": "png",
            "mode": "hosted",
            "size": len(PNG),
            "original_w": 1,
            "original_h": 1,
            "url_private": url,
            "url_private_download": url,
        }
        push(
            {
                "type": "message",
                "subtype": "file_share",
                "team": query["team"],
                "channel": query["channel"],
                "user": "U3",
                "text": "",
                "files": [file],
            }
        )


def sign_in(method, query):
    """Answer the calls of an email sign-in. Returns the body and a cookie."""
    global email_code
    match method:
        case "signup.checkEmail":
            return {"ok": True, "challenge_response": captcha}, None
        case "auth.captcha":
            return {"ok": True, "sitekey": "synthetic-site-key"}, None
        case "signup.confirmEmail":
            alphabet = string.ascii_uppercase + string.digits
            email_code = "".join(random.choices(alphabet, k=6))
            (SHARED / "mail").write_text(f"{email_code[:3]}-{email_code[3:]}")
            return {"ok": True}, None
        case "signin.confirmCode":
            if query.get("code") != email_code:
                return {"ok": False, "error": "invalid_code"}, None
            email_code = ""
            return {"ok": True}, None
        case "signin.findWorkspaces":
            teams = [
                {
                    "id": team,
                    "name": name,
                    "domain": domain,
                    "url": f"https://{domain}.slack.com/",
                    "magic_login_code": "" if sso else f"z-{team}",
                    "sso_required": sso,
                    "two_factor_required": two_factor,
                }
                for team, (name, domain, two_factor, sso) in TEAMS.items()
            ]
            return {"ok": True, "current_teams": [{"teams": teams}]}, None
        case "auth.loginMagicBulk":
            magic = query["magic_tokens"]
            team = magic.removeprefix("z-")
            result = {"ok": True, "token": new_token(team), "team": {"id": team}}
            return {"ok": True, "token_results": {magic: result}}, f"xoxd-{team}"
        case "auth.loginMagic":
            team = query["magic_token"].removeprefix("z-")
            if not query.get("two_factor_pin"):
                return {"ok": False, "error": "missing_pin_app"}, None
            if query["two_factor_pin"] != totp():
                return {"ok": False, "error": "invalid_pin"}, None
            return {"ok": True, "token": new_token(team)}, f"xoxd-{team}"
    return None, None


def api(method, query, team):
    """Answer the calls of a signed-in session."""
    body = {"ok": True}
    channels = [c for c in CONVERSATIONS if c[0] == "C"]
    direct = [c for c in CONVERSATIONS if c[0] == "D"]

    def counts(ids):
        return [
            {
                "id": c,
                "latest": latest(team, c),
                "last_read": latest(team, c),
                "has_unreads": False,
            }
            for c in ids
        ]

    match method:
        case "client.userBoot" | "client.boot":
            name, domain, *_ = TEAMS[team]
            body |= {
                "self": USERS["U0"],
                "team": {
                    "id": team,
                    "name": name,
                    "domain": domain,
                    "url": f"https://{domain}.slack.com/",
                    "prefs": {},
                },
                "prefs": {},
                "is_open": list(CONVERSATIONS),
                "starred": [],
                "workspaces": [],
                "subteams": {"self": []},
                "channels": [
                    CONVERSATIONS[c] | {"latest": latest(team, c)} for c in channels
                ],
                "ims": [CONVERSATIONS[c] | {"latest": latest(team, c)} for c in direct],
            }
        case "client.counts":
            body |= {"channels": counts(channels), "ims": counts(direct), "mpims": []}
        case "conversations.info":
            body["channel"] = CONVERSATIONS.get(query.get("channel"))
        case "conversations.history":
            low, high = (
                float(query.get("oldest") or 0),
                float(query.get("latest") or 1e12),
            )
            found = [
                m
                for m in history(team, query["channel"])
                if low <= float(m["ts"]) <= high
            ]
            body |= {
                "messages": found[: int(query.get("limit") or 100)],
                "has_more": False,
            }
        case "conversations.members":
            body |= {
                "members": list(USERS)[:5],
                "response_metadata": {"next_cursor": ""},
            }
        case "users.info":
            body["user"] = USERS.get(query.get("user"))
        case "emoji.list":
            body |= {"emoji": {}, "cache_ts": "1"}
        case "chat.postMessage":
            body |= {
                "channel": query.get("channel"),
                "ts": f"{time.time():.6f}",
                "message": {"text": query.get("text")},
            }
        case _ if "/users/" in method:
            wanted = query.get("updated_ids") or {}
            body |= {
                "results": [USERS[u] for u in wanted if u in USERS],
                "failed_ids": [],
            }
    return body


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def answer(self, body, content_type="application/json", cookie=None):
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        if cookie:
            self.send_header(
                "Set-Cookie", f"d={cookie}; Domain=.slack.com; Path=/; Secure"
            )
        self.end_headers()
        self.wfile.write(body)

    def websocket(self, token):
        if not valid(token):
            self.send_response(403)
            self.send_header("Content-Length", "0")
            self.end_headers()
            return
        key = self.headers["Sec-WebSocket-Key"] + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
        self.send_response(101)
        self.send_header("Upgrade", "websocket")
        self.send_header("Connection", "Upgrade")
        self.send_header(
            "Sec-WebSocket-Accept",
            base64.b64encode(hashlib.sha1(key.encode()).digest()).decode(),
        )
        self.end_headers()
        self.close_connection = True
        sockets[self.connection] = token
        send_frame(self.connection, {"type": "hello"})
        while len(head := self.rfile.read(2)) == 2:
            size = head[1] & 127
            if size == 126:
                size = struct.unpack(">H", self.rfile.read(2))[0]
            mask = self.rfile.read(4)
            data = bytes(b ^ mask[i % 4] for i, b in enumerate(self.rfile.read(size)))
            if head[0] & 15 == 8:
                break
            if head[0] & 15 == 1 and (message := json.loads(data))["type"] == "ping":
                send_frame(
                    self.connection, {"type": "pong", "reply_to": message.get("id")}
                )
        sockets.pop(self.connection, None)

    def handle_call(self):
        url = urllib.parse.urlparse(self.path)
        query = dict(urllib.parse.parse_qsl(url.query))
        raw = self.rfile.read(int(self.headers.get("Content-Length") or 0))
        content_type = self.headers.get("Content-Type", "")
        # The bridge sends some JSON without a content type.
        if "json" in content_type or raw.startswith(b"{"):
            query |= json.loads(raw or b"{}")
        elif "multipart" in content_type:
            head = f"Content-Type: {content_type}\r\n\r\n".encode()
            for part in email.message_from_bytes(head + raw).get_payload():
                name = part.get_param("name", header="content-disposition")
                query[name] = part.get_payload(decode=True).decode()
        else:
            query |= dict(urllib.parse.parse_qsl(raw.decode(errors="replace")))
        method = url.path.removeprefix("/api/")
        host = self.headers["Host"]
        if not url.path.startswith("/_control/"):
            log(method=method, host=host, channel=query.get("channel"))
        if self.headers.get("Upgrade", "").lower() == "websocket":
            return self.websocket(query.get("token"))
        if url.path.startswith("/_control/"):
            control(url.path.removeprefix("/_control/"), query)
            return self.answer(b"{}")
        if url.path.startswith("/files/"):
            return self.answer(PNG, "image/png")
        body, cookie = sign_in(method, query)
        if body is None and host == "app.slack.com":
            page = b'<html data-version-ts="1" data-version-hash="x" data-min-version-ts="1"></html>'
            return self.answer(page, "text/html")
        if body is None:
            authorization = self.headers.get("Authorization") or ""
            token = query.get("token") or authorization.removeprefix("Bearer ")
            body = (
                api(method, query, tokens[token])
                if valid(token)
                else {"ok": False, "error": "invalid_auth"}
            )
        return self.answer(json.dumps(body).encode(), cookie=cookie)

    do_GET = do_POST = handle_call


server = ThreadingHTTPServer(("0.0.0.0", 443), Handler)
context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
context.minimum_version = ssl.TLSVersion.TLSv1_2
context.load_cert_chain("/work/ca.pem", "/work/ca.key")
server.socket = context.wrap_socket(
    server.socket, server_side=True, do_handshake_on_connect=False
)
server.serve_forever()
