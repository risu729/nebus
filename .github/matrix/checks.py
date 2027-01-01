"""Checks of the trial. `run.sh` calls each step by name."""

import asyncio
import json
import re
import ssl
import sys
import time
import urllib.parse
from pathlib import Path

import httpx
from fastmcp import Client
from fastmcp.client.transports import StreamableHttpTransport
from joserfc import jwt
from joserfc.jwk import RSAKey
from shared import totp

SHARED = Path("/shared")
BUCKET = SHARED / "bucket/nebus-matrix-backup"
OWNER = "@owner:matrix.risunosu.com"
BRIDGE = "http://pod.test:29335"
API = f"{BRIDGE}/_matrix/provision/v3"
MATRIX = "http://pod.test:8008/_matrix/client"
MCP = "http://mcp.test:8000/mcp"
bridge = httpx.Client(
    headers={"Authorization": "Bearer synthetic-shared-secret"},
    params={"user_id": OWNER},
    timeout=60,
)
slack = httpx.Client(verify=ssl.create_default_context(cafile="/work/ca.pem"))


def control(name, **query):
    slack.get(f"https://slack.com/_control/{name}", params=query).raise_for_status()


def wait(description, condition, seconds=30):
    start = time.monotonic()
    while not (result := condition()):
        assert time.monotonic() - start < seconds, f"timed out: {description}"
        time.sleep(0.2)
    print(f"ok  {description} ({time.monotonic() - start:.1f} s)", flush=True)
    return result


def check(description, condition):
    assert condition, description
    print(f"ok  {description}", flush=True)


def reports():
    file = SHARED / "reports.jsonl"
    return (
        [json.loads(line) for line in file.read_text().splitlines()]
        if file.exists()
        else []
    )


def sign_in(domain, code=None, pin=None):
    """Do the Worker's part. Returns the login ID, or why it stopped."""
    step = bridge.post(f"{API}/login/start/email", json={}).json()
    seen = set()
    while step["type"] == "user_input":
        name = step["step_id"].rsplit(".", 1)[1]
        if name in seen:
            return f"repeated {name}"
        seen.add(name)
        match name:
            case "enter_email":
                answer = {"email": "owner@example.test"}
            case "enter_email_code":
                answer = {"code": code or (SHARED / "mail").read_text()}
            case "select_workspace":
                options = step["user_input"]["fields"][0]["options"]
                [workspace] = [
                    o for o in options if o.endswith(f"({domain}.slack.com)")
                ]
                answer = {"workspace": workspace}
            case "two_factor":
                answer = {"two_factor_code": pin or totp()}
            case _:
                return f"unknown {name}"
        path = f"{API}/login/step/{step['login_id']}/{step['step_id']}/user_input"
        step = bridge.post(path, json=answer).raise_for_status().json()
    if step["type"] == "complete":
        return step["complete"]["user_login_id"]
    return step["step_id"].rsplit(".", 1)[1]


def states():
    try:
        answer = bridge.get(f"{API}/whoami")
    except httpx.TransportError:
        return {}
    if answer.status_code != 200:  # The bridge is still starting.
        return {}
    logins = answer.json().get("logins") or []
    return {login["id"]: login.get("state", {}).get("state_event") for login in logins}


def matrix():
    # Tuwunel limits how often an account signs in, so the steps share one session.
    file = SHARED / "owner-token"
    if not file.exists():
        body = {
            "type": "m.login.password",
            "identifier": {"type": "m.id.user", "user": "owner"},
            "password": Path("/work/owner-password").read_text().strip(),
        }
        answer = httpx.post(f"{MATRIX}/v3/login", json=body).raise_for_status()
        file.write_text(answer.json()["access_token"])
    headers = {"Authorization": f"Bearer {file.read_text()}"}
    return httpx.Client(headers=headers, timeout=60)


def messages(client):
    """Return the text and room of every message, and the name of each room."""
    limit = json.dumps({"room": {"timeline": {"limit": 100}}})
    sync = client.get(
        f"{MATRIX}/v3/sync", params={"timeout": 0, "filter": limit}
    ).json()
    found, names = [], {}
    for room, data in sync.get("rooms", {}).get("join", {}).items():
        parts = (data.get("state", {}), data.get("timeline", {}))
        for event in (e for part in parts for e in part.get("events", [])):
            if event["type"] == "m.room.name":
                names[room] = event["content"].get("name")
            if event["type"] == "m.room.message":
                found.append((room, event["content"]))
    return found, names


def count(client, text):
    return sum(content.get("body") == text for _, content in messages(client)[0])


def sent():
    lines = (SHARED / "slack.jsonl").read_text().splitlines()
    return sum(json.loads(line)["method"] == "chat.postMessage" for line in lines)


def send(client, text):
    before = sent()
    room = next(
        room
        for room, name in messages(client)[1].items()
        if name == "#channel-1 (Team One)"
    )
    path = f"{MATRIX}/v3/rooms/{urllib.parse.quote(room)}/send/m.room.message"
    body = {"msgtype": "m.text", "body": text}
    client.put(f"{path}/{time.time()}", json=body).raise_for_status()
    wait("a message from Matrix reaches Slack", lambda: sent() == before + 1)


def step_start():
    """The bridge waits for the first accepted report before it finishes starting."""
    wait("the bridge reports while the Worker is down", reports)
    check("the report is not accepted", not reports()[-1]["accepted"])
    (SHARED / "worker-down").unlink()
    first = wait(
        "it repeats the report", lambda: [r for r in reports() if r["accepted"]]
    )
    check("the first state is UNCONFIGURED", first[0]["state"] == "UNCONFIGURED")


def step_sign_in():
    check(
        "a wrong emailed code stops",
        sign_in("team-one", code="AAA-AAA") == "repeated enter_email_code",
    )
    check(
        "a wrong TOTP stops", sign_in("team-one", pin="000000") == "repeated two_factor"
    )
    check(
        "single sign-on needs a browser", sign_in("team-three") == "workspace_browser"
    )
    control("captcha", on="1")
    check("a CAPTCHA needs a browser", sign_in("team-one") == "email_captcha")
    control("captcha", on="0")
    check("a workspace with TOTP signs in", sign_in("team-one") == "T1-U0")
    check("a workspace without TOTP signs in", sign_in("team-two") == "T2-U0")
    wait("both are connected", lambda: set(states().values()) == {"CONNECTED"})


def step_api():
    def status(method, path, **kwargs):
        return bridge.request(method, f"{API}/{path}", **kwargs).status_code

    check("whoami is open", status("GET", "whoami") == 200)
    wrong = {"Authorization": "Bearer wrong"}
    check("it needs the shared secret", status("GET", "whoami", headers=wrong) == 401)
    check(
        "a sign-out needs it too",
        status("POST", "logout/T1-U0", headers=wrong) == 401,
    )
    # The policy of the cluster closes this path to others.
    events = f"{BRIDGE}/_matrix/app/v1/transactions/trial"
    answer = bridge.put(events, json={"events": []})
    check("it is no key for Tuwunel's way in", answer.status_code in (401, 403))
    check("both are still signed in", len(states()) == 2)


def step_messages():
    client = matrix()
    wait("the history arrives", lambda: count(client, "履歴 C1 59") == 2)
    control("image", team="T1", channel="C1")
    images = wait(
        "an image arrives",
        lambda: [c for _, c in messages(client)[0] if c["msgtype"] == "m.image"],
    )
    media = images[0]["url"].removeprefix("mxc://")
    check(
        "it can be downloaded",
        client.get(f"{MATRIX}/v1/media/download/{media}").content.startswith(
            b"\x89PNG"
        ),
    )
    send(client, "Matrixからの返信")


def step_deleted():
    client = matrix()
    where = {"team": "T1", "channel": "C1"}
    control("message", **where, text="to be deleted")
    wait("a message arrives", lambda: count(client, "to be deleted") == 1)
    control("delete", **where, text="to be deleted")
    control("message", **where, text="after the deletion")
    wait("the next one arrives", lambda: count(client, "after the deletion") == 1)
    check("the deleted one stays", count(client, "to be deleted") == 1)


def step_sign_out():
    before = len(reports())
    control("revoke", team="T1")
    bad = wait(
        "a sign-out is reported",
        lambda: [r for r in reports()[before:] if r["state"] == "BAD_CREDENTIALS"],
    )
    check(
        "it names the login and the action",
        (bad[0]["login"], bad[0]["action"]) == ("T1-U0", "RELOGIN"),
    )
    check(
        "each report names its service",
        {r["path"] for r in reports()} == {"/report/slack"},
    )
    check("a new sign-in keeps the login", sign_in("team-one") == "T1-U0")
    wait("it is connected again", lambda: states()["T1-U0"] == "CONNECTED")


def step_wrong_token():
    before = len(reports())
    wait(
        "reports with a token that the Worker does not know are repeated",
        lambda: len(reports()) >= before + 2,
    )
    check("none is accepted", not any(r["accepted"] for r in reports()[before:]))


def step_keys():
    key = RSAKey.generate_key(2048, {"kid": "trial", "alg": "RS256", "use": "sig"})
    (SHARED / "key.json").write_text(json.dumps(key.as_dict(private=True)))
    (SHARED / "jwks.json").write_text(
        json.dumps({"keys": [key.as_dict(private=False)]})
    )


def access_token(signer=None, **changes):
    now = int(time.time())
    claims = {
        "iss": "http://access.test:8080",
        "aud": ["trial"],
        "sub": "owner",
        "iat": now,
        "exp": now + 300,
    }
    key = signer or RSAKey.import_key(json.loads((SHARED / "key.json").read_text()))
    return jwt.encode({"alg": "RS256", "kid": "trial"}, claims | changes, key)


def tools():
    headers = {"Cf-Access-Jwt-Assertion": access_token()}
    return Client(StreamableHttpTransport(MCP, headers=headers))


async def list_rooms(client):
    answer = await client.call_tool("matrix_list_rooms", {})
    return answer.structured_content["result"]


def step_mcp():
    def status(**headers):
        initialize = {
            "jsonrpc": "2.0",
            "id": 1,
            "method": "initialize",
            "params": {
                "protocolVersion": "2025-06-18",
                "capabilities": {},
                "clientInfo": {"name": "trial", "version": "1"},
            },
        }
        accept = {"Accept": "application/json, text/event-stream"}
        headers = {name.replace("_", "-"): value for name, value in headers.items()}
        return httpx.post(
            MCP, json=initialize, headers=accept | headers, timeout=30
        ).status_code

    def ready():
        try:
            return status() == 401
        except httpx.TransportError:
            return False

    wait("matrix-mcp refuses a request without a JWT", ready)
    check(
        "it accepts a valid JWT", status(Cf_Access_Jwt_Assertion=access_token()) == 200
    )
    refused = {
        "wrong audience": access_token(aud=["other"]),
        "wrong issuer": access_token(iss="http://other.test"),
        "expired": access_token(exp=int(time.time()) - 60),
        "wrong key": access_token(RSAKey.generate_key(2048)),
    }
    for name, value in refused.items():
        check(f"it refuses a JWT: {name}", status(Cf_Access_Jwt_Assertion=value) == 401)
    check(
        "it ignores the client's own header",
        status(Authorization=f"Bearer {access_token()}") == 401,
    )

    async def use_tools():
        async with tools() as client:
            start = time.monotonic()
            # Direct messages get the person's name a little later.
            rooms = await list_rooms(client)
            while not all(room["name"] for room in rooms):
                assert time.monotonic() - start < 30, "timed out: a room has no name"
                await asyncio.sleep(0.5)
                rooms = await list_rooms(client)
            names = [room["name"] for room in rooms]
            check("no two rooms have the same name", len(set(names)) == len(names))
            for name in ("user1 (Team One)", "user1 (Team Two)"):
                check(f"a direct message is called {name}", name in names)
            check("rooms have no number", not any(room["id"] for room in rooms))
            room = next(r for r in rooms if r["name"] == "#channel-1 (Team One)")
            read = await client.call_tool(
                "matrix_read_room_recent", {"room_id": room["room_id"], "limit": 50}
            )
            check(
                "an agent reads messages", len(read.structured_content["result"]) >= 5
            )
            message = {"room_id": room["room_id"], "body": "MCPからの投稿"}
            for name, wrong in {
                "a room number": {"room_id": 1},
                "a file of the container": {"file_path": "/etc/hostname"},
            }.items():
                answer = await client.call_tool(
                    "matrix_send_message", message | wrong, raise_on_error=False
                )
                check(f"it refuses {name}", answer.is_error)
            await client.call_tool("matrix_send_message", message)

    before = sent()
    asyncio.run(use_tools())
    wait("a message from an agent reaches Slack", lambda: sent() == before + 1)


def step_mcp_restarted():
    def ready():
        try:
            return httpx.post(MCP).status_code == 401
        except httpx.TransportError:
            return False

    wait("matrix-mcp starts again", ready)
    old = json.loads((SHARED / "old-session.json").read_text())["access_token"]
    answer = httpx.get(
        f"{MATRIX}/v3/account/whoami", headers={"Authorization": f"Bearer {old}"}
    )
    check("the token of the start before is refused", answer.status_code == 401)

    async def use_tools():
        async with tools() as client:
            check("the new one works", len(await list_rooms(client)) > 0)

    asyncio.run(use_tools())

    pushes = SHARED / "pushes.jsonl"
    check("nobody was notified before", not pushes.exists())
    control("message", team="T1", channel="C1", text="to be notified")
    wait("a new message notifies", pushes.exists)
    client = matrix()
    wait("it is in Matrix", lambda: count(client, "to be notified") == 1)
    (line,) = pushes.read_text().splitlines()
    push = json.loads(line)
    check(
        "the notification carries the key",
        push["devices"][0]["pushkey"] == "synthetic-push-key",
    )
    check("it does not carry the text", "to be notified" not in line)
    path = "/".join(urllib.parse.quote(push[key]) for key in ("room_id", "event_id"))
    room, event = path.split("/")
    answer = client.get(f"{MATRIX}/v3/rooms/{room}/event/{event}").json()
    check("its IDs lead to it", answer["content"]["body"] == "to be notified")
    send(client, "not to be notified")
    control("message", team="T1", channel="C1", text="notified again")
    wait("the next one notifies", lambda: len(pushes.read_text().splitlines()) > 1)
    time.sleep(1)
    lines = [json.loads(line) for line in pushes.read_text().splitlines()]
    check(
        "the owner's own message does not",
        len(lines) == 2 and all("event_id" in line for line in lines),
    )


def step_during_backup():
    wait("the first copy is done", (SHARED / "first-copy-done").exists)
    client = matrix()
    control("message", team="T1", channel="C1", text="between the copies")
    wait(
        "a message arrives between the copies",
        lambda: count(client, "between the copies") == 1,
    )
    (SHARED / "first-copy-done").unlink()


def step_old_backups():
    for day in range(1, 9):
        stamp = f"2000010{day}T000000Z"
        for ending in ("tar", "tar.sha256"):
            file = BUCKET / f"{stamp}-{stamp}.{ending}.bin"
            file.touch()
            file.chmod(0o666)


def step_uploaded():
    files = sorted(BUCKET.iterdir())
    good = [f for f in files if f.name.endswith(".tar.sha256.bin")]
    copies = [f for f in files if f.name.endswith(".tar.bin")]
    check("the newest 3 backups stay", len(good) == len(copies) == 3)
    check("the oldest are deleted", files[0].name.startswith("20000107"))
    check("the new one is encrypted", b"slack.db" not in copies[-1].read_bytes())
    for file in (good[-1], copies[-1]):
        file.chmod(0o644)
    (SHARED / "newest").write_text(copies[-1].name.removesuffix(".bin"))


def step_after_backup():
    client = matrix()
    control("message", team="T1", channel="C1", text="after the backup")
    wait(
        "a message arrives after the backup",
        lambda: count(client, "after the backup") == 1,
    )


def step_restored():
    wait(
        "both sessions continue",
        lambda: states() == {"T1-U0": "CONNECTED", "T2-U0": "CONNECTED"},
    )
    client = matrix()
    wait(
        "the later message is fetched again",
        lambda: count(client, "after the backup") == 1,
    )
    check(
        "the one between the copies is there twice",
        count(client, "between the copies") == 2,
    )
    media = next(
        c["url"] for _, c in messages(client)[0] if c["msgtype"] == "m.image"
    ).removeprefix("mxc://")
    check(
        "the image is back",
        client.get(f"{MATRIX}/v1/media/download/{media}").content.startswith(
            b"\x89PNG"
        ),
    )
    send(client, "復元後の返信")


def step_hosts():
    lines = (SHARED / "slack.jsonl").read_text().splitlines()
    hosts = {json.loads(line)["host"] for line in lines}
    print("hosts:", *sorted(hosts))


for step in sys.argv[1:]:
    print(f"\n{re.sub('_', ' ', step)}", flush=True)
    globals()[f"step_{step}"]()
