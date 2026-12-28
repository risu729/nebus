# Serve matrix-mcp's single-user server over HTTP and accept only requests that
# carry a valid Access JWT for this application.
import os
import sys

import uvicorn
from fastmcp.server.auth.providers.jwt import JWTVerifier
from matrix_mcp.mcp_server import mcp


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


team = os.environ["ACCESS_TEAM_URL"]
audience = os.environ["ACCESS_AUDIENCE"]
# JWTVerifier skips the check of an empty issuer or audience.
if not team or not audience:
    sys.exit("ACCESS_TEAM_URL and ACCESS_AUDIENCE must not be empty")
mcp.auth = JWTVerifier(
    jwks_uri=os.environ.get("ACCESS_JWKS_URL", f"{team}/cdn-cgi/access/certs"),
    issuer=team,
    audience=audience,
)
uvicorn.run(AccessJwt(mcp.http_app(stateless_http=True)), host="0.0.0.0", port=8000)
