# Sign in to Matrix for serve_matrix_mcp.py and save the token, and have Tuwunel tell
# push-filter about new messages. Runs before it, so that the password stays out of the
# container that takes requests from outside.
import os
from pathlib import Path

import httpx
from matrix_mcp.config import MatrixMCPConfig

NAME = "matrix-mcp"
homeserver = os.environ["MATRIX_URL"]
password = {
    "type": "m.login.password",
    "identifier": {"type": "m.id.user", "user": os.environ["MATRIX_USER"]},
    "password": Path(os.environ["MATRIX_PASSWORD_FILE"]).read_text().strip(),
}
matrix = httpx.Client(base_url=f"{homeserver}/_matrix/client/v3", timeout=30)


def post(path, body):
    return matrix.post(path, json=body).raise_for_status().json()


session = post("/login", password | {"initial_device_display_name": NAME})
matrix.headers["Authorization"] = f"Bearer {session['access_token']}"
# The tokens of earlier starts never expire. Remove them with their devices.
devices = matrix.get("/devices").raise_for_status().json()["devices"]
old = [
    device["device_id"]
    for device in devices
    if device.get("display_name") == NAME
    and device["device_id"] != session["device_id"]
]
if old:
    post("/delete_devices", {"devices": old, "auth": password})
MatrixMCPConfig(
    homeserver=homeserver,
    user_id=session["user_id"],
    device_id=session["device_id"],
    access_token=session["access_token"],
).save()

# Tuwunel removes this with the device that set it, so every start sets it again
# (docs/matrix.md#new-messages).
if url := os.environ.get("PUSH_URL"):
    # Slack's huddles are notices, for which Matrix does not notify by itself.
    matrix.put(
        "/pushrules/global/override/.m.rule.suppress_notices/enabled",
        json={"enabled": False},
    ).raise_for_status()
    # This keeps every message of a service quiet while the other services go on.
    paused = {f"paused-{name}": name for name in os.environ["PUSH_PAUSED"].split()}
    rules = "/pushrules/global/override"
    for rule, name in paused.items():
        condition = {"kind": "event_match", "key": "sender", "pattern": f"@{name}*"}
        matrix.put(
            f"{rules}/{rule}", json={"actions": [], "conditions": [condition]}
        ).raise_for_status()
    existing = matrix.get("/pushrules/").raise_for_status().json()["global"]
    for rule in (item["rule_id"] for item in existing["override"]):
        if rule.startswith("paused-") and rule not in paused:
            matrix.delete(f"{rules}/{rule}").raise_for_status()
    post(
        "/pushers/set",
        {
            "kind": "http",
            "app_id": "tayori",
            "app_display_name": "tayori",
            "device_display_name": NAME,
            "lang": "en",
            "pushkey": Path(os.environ["PUSH_KEY_FILE"]).read_text().strip(),
            "data": {
                "url": url,
                "format": "event_id_only",
                # Otherwise it also sends a count without a message.
                "disable_badge_count": True,
            },
        },
    )

# Once: LINE's bridge made these three again with a longer history and forgot the old
# ones, so nothing sent there would reach LINE. The next change of this file removes this.
OLD = {
    "!5x51qFdXaqm5d_q1C9UecyKsGYrJl3SsxortIrOJvwY",
    "!gpisilUM8yx1roT07O9ZALu8Vy-1JMl8jSRxDwSew14",
    "!oHkCXv-d3KKhWIgCfWjLgLNBDd_cVnUXu0UCcyxGv0Y",
}
joined = matrix.get("/joined_rooms").raise_for_status().json()["joined_rooms"]
for room in OLD.intersection(joined):
    post(f"/rooms/{room}/leave", {})
    post(f"/rooms/{room}/forget", {})
