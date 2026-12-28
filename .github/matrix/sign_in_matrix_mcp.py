# Sign in to Matrix for serve_matrix_mcp.py and save the token. Runs before it, so
# that the password stays out of the container that takes requests from outside.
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
