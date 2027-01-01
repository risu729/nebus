"""Local stand-in for Access, the sign-in Worker and tayori.

It also serves the public key for Access JWTs, which `checks.py` signs.
"""

import hashlib
import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

SHARED = Path("/shared")


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def answer(self, status, body=b""):
        self.send_response(status)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/cdn-cgi/access/certs":
            return self.answer(200, (SHARED / "jwks.json").read_bytes())
        return self.answer(404)

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        if self.path == "/in/matrix/_matrix/push/v1/notify":
            with (SHARED / "pushes.jsonl").open("a") as file:
                file.write(json.dumps(body["notification"]) + "\n")
            return self.answer(200, b'{"rejected":[]}')
        kind, _, token = self.headers.get("Authorization", "").partition(" ")
        digest = hashlib.sha256(token.encode()).hexdigest()
        known = (SHARED / "slack-report-sha256").read_text().strip()
        accepted = kind == "Bearer" and digest == known
        worker_down = (SHARED / "worker-down").exists()
        with (SHARED / "reports.jsonl").open("a") as file:
            entry = {
                "accepted": accepted and not worker_down,
                "path": self.path,
                "state": body.get("state_event"),
                "action": body.get("user_action"),
                "login": body.get("remote_id"),
            }
            file.write(json.dumps(entry) + "\n")
        if not accepted:
            return self.answer(401)
        return self.answer(500 if worker_down else 204)


ThreadingHTTPServer(("0.0.0.0", 8080), Handler).serve_forever()
