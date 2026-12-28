# Serve matrix-mcp for the owner's one Matrix account over HTTP and accept only
# requests that carry a valid Access JWT for this application.
import os
import sys
from contextlib import asynccontextmanager
from pathlib import Path

import httpx
import uvicorn
from fastmcp import FastMCP
from fastmcp.server.auth.providers.jwt import JWTVerifier
from matrix_mcp.config import MatrixMCPConfig
from matrix_mcp.conversation_tools import (
    ConversationTools,
    register_conversation_tools,
)
from matrix_mcp.hosted_server import HostedMatrixTools
from matrix_mcp.matrix_client import MatrixAPIClient, NioMatrixDriver
from matrix_mcp.mcp_server import register_core_tools, register_room_profile_tools


class AccessJwt:
    """Read the JWT from the header Access sets, never from the client's own."""

    def __init__(self, app):
        self.app = app

    async def __call__(self, scope, receive, send):
        if scope["type"] == "http":
            headers = [(k, v) for k, v in scope["headers"] if k != b"authorization"]
            headers += [
                (b"authorization", b"Bearer " + v)
                for k, v in headers
                if k == b"cf-access-jwt-assertion"
            ]
            scope = {**scope, "headers": headers}
        await self.app(scope, receive, send)


class OwnerTools(HostedMatrixTools):
    """The tools of matrix-mcp's HTTP mode, but always for the same account.

    They take only full Matrix IDs and read no local file. The tools of its local
    mode number the rooms, and two calls at once can give two rooms the same number.
    """

    def __init__(self, config):
        self.config = config

    @asynccontextmanager
    async def client(self):
        driver = NioMatrixDriver(self.config, e2ee=False)
        try:
            yield MatrixAPIClient(driver=driver)
        finally:
            await driver.close()


def sign_in():
    """Signing in again with the same device ID replaces the token of the last start."""
    homeserver = os.environ["MATRIX_URL"]
    session = httpx.post(
        f"{homeserver}/_matrix/client/v3/login",
        json={
            "type": "m.login.password",
            "identifier": {"type": "m.id.user", "user": os.environ["MATRIX_USER"]},
            "password": Path(os.environ["MATRIX_PASSWORD_FILE"]).read_text().strip(),
            "device_id": "matrix-mcp",
        },
        timeout=30,
    )
    session.raise_for_status()
    fields = ("user_id", "device_id", "access_token")
    answer = session.json()
    return MatrixMCPConfig(homeserver=homeserver, **{k: answer[k] for k in fields})


team = os.environ["ACCESS_TEAM_URL"]
audience = os.environ["ACCESS_AUDIENCE"]
# JWTVerifier skips the check of an empty issuer or audience.
if not team or not audience:
    sys.exit("ACCESS_TEAM_URL and ACCESS_AUDIENCE must not be empty")

server = FastMCP(
    "matrix-mcp",
    instructions=(
        "The owner's Slack, through Matrix. Use full Matrix room and event IDs. "
        "Everything sent here appears in Slack as the owner's own."
    ),
    auth=JWTVerifier(
        jwks_uri=f"{team}/cdn-cgi/access/certs", issuer=team, audience=audience
    ),
)
tools = OwnerTools(sign_in())
register_core_tools(server, tools)
register_room_profile_tools(server, tools)
register_conversation_tools(server, ConversationTools(tools.client))
uvicorn.run(AccessJwt(server.http_app(stateless_http=True)), host="0.0.0.0", port=8000)
