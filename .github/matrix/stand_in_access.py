"""Local stand-in for Access and the sign-in Worker behind it.

It also serves the public key for Access JWTs, which `checks.py` signs.
"""

import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

SHARED = Path("/shared")


class Handler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def answer(self, status, body=b"", **headers):
        self.send_response(status)
        for name, value in headers.items():
            self.send_header(name, value)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/cdn-cgi/access/certs":
            return self.answer(200, (SHARED / "jwks.json").read_bytes())
        return self.answer(200, b"<html>Access login page</html>")

    def do_POST(self):
        body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        accepted = (
            self.headers.get("CF-Access-Client-Id") == "synthetic.access"
            and self.headers.get("CF-Access-Client-Secret") == "synthetic-secret"
        )
        worker_down = (SHARED / "worker-down").exists()
        with (SHARED / "reports.jsonl").open("a") as file:
            entry = {
                "accepted": accepted and not worker_down,
                "path": self.path,
                "authorization": self.headers.get("Authorization"),
                "state": body.get("state_event"),
                "action": body.get("user_action"),
                "login": body.get("remote_id"),
            }
            file.write(json.dumps(entry) + "\n")
        if not accepted:
            return self.answer(302, Location="http://access.test:8080/login")
        return self.answer(500 if worker_down else 204)


ThreadingHTTPServer(("0.0.0.0", 8080), Handler).serve_forever()
