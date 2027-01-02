# Serve matrix-mcp for the owner's one Matrix account over HTTP and accept only
# requests that carry a valid Access JWT for this application. sign_in_matrix_mcp.py
# saves the token first.
import os
import sys
from contextlib import asynccontextmanager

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


team = os.environ["ACCESS_TEAM_URL"]
audience = os.environ["ACCESS_AUDIENCE"]
# JWTVerifier skips the check of an empty issuer or audience.
if not team or not audience:
    sys.exit("ACCESS_TEAM_URL and ACCESS_AUDIENCE must not be empty")

server = FastMCP(
    "matrix-mcp",
    instructions=(
        "The owner's Slack, LinkedIn and LINE, through Matrix. Use full Matrix room "
        "and event IDs. Everything sent here appears in the service of the room as "
        "the owner's own. The ID of a member shows the service: it starts with "
        "@slack_, @linkedin_ or @line_. If two people have the same name, compare the "
        "member IDs of their rooms before sending. The search finds only whole words "
        "between spaces or punctuation, so it misses most Japanese words. Read the "
        "history of the rooms instead."
    ),
    auth=JWTVerifier(
        jwks_uri=f"{team}/cdn-cgi/access/certs", issuer=team, audience=audience
    ),
)
tools = OwnerTools(MatrixMCPConfig.load())
register_core_tools(server, tools)
register_room_profile_tools(server, tools)
register_conversation_tools(server, ConversationTools(tools.client))
uvicorn.run(AccessJwt(server.http_app(stateless_http=True)), host="0.0.0.0", port=8000)
