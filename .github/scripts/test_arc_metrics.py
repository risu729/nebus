"""Check the isolated metrics client with synthetic data and no network."""

import gzip
import io
import json
import unittest
from importlib.util import module_from_spec, spec_from_file_location
from pathlib import Path
from unittest.mock import Mock, patch

spec = spec_from_file_location("metrics", Path(__file__).with_name("arc-metrics.py"))
metrics = module_from_spec(spec)
spec.loader.exec_module(metrics)
ADDRESSES = ["10.0.0.9", "10.0.0.3", "10.0.0.6"]
FAILURE = "Control plane metrics unavailable."


class Response(io.BytesIO):
    status = 200

    def getheader(self, name):
        if name == "Content-Length":
            return str(len(self.getvalue()))
        return None


def fixture(ip):
    lines = [
        "# HELP process_start_time_seconds unrelated",
        "process_start_time_seconds " + ip.split(".")[-1],
        "unrelated_metric 1",
        'apiserver_request_duration_seconds_count{verb="POST"} 123',
    ]
    for verb in ("GET", "POST", "PUT", "PATCH", "DELETE", "APPLY", "WATCH"):
        for le in ("1", "2", "+Inf"):
            lines.append(
                f'apiserver_request_duration_seconds_bucket{{verb="{verb}",le="{le}"}} 1'
            )
    return Response(("\n".join(lines) + "\n").encode())


class MetricsClient(unittest.TestCase):
    def setUp(self):
        self.context = self.enterContext(
            patch.object(metrics.ssl, "create_default_context")
        )
        self.token = self.enterContext(
            patch.object(Path, "read_text", return_value="fixture")
        )
        self.https = self.enterContext(patch.object(metrics, "HTTPSConnection"))
        self.https.side_effect = self.connect
        self.stdout = self.enterContext(patch.object(metrics.sys, "stdout"))
        self.stdout.buffer = io.BytesIO()
        self.clients = {}
        self.response = fixture

    def connect(self, ip, port, *, context, timeout):
        self.assertEqual(port, 6443)
        self.assertIs(context, self.context.return_value)
        self.assertEqual(timeout, 10)
        client = self.clients[ip] = Mock()
        client.getresponse.side_effect = lambda: self.response(ip)
        return client

    def rejected(self, addresses=ADDRESSES):
        with self.assertRaises(SystemExit) as failure:
            metrics.main(addresses)
        self.assertEqual(failure.exception.code, FAILURE)
        self.assertEqual(self.stdout.buffer.getvalue(), b"")

    def test_only_requested_metrics_in_input_order(self):
        metrics.main(ADDRESSES)
        self.context.assert_called_once_with(cafile=metrics.SERVICE_ACCOUNT / "ca.crt")
        self.assertEqual(self.https.call_count, 3)
        result = json.loads(gzip.decompress(self.stdout.buffer.getvalue()))
        self.assertEqual(len(result), 3)
        for ip, text in zip(ADDRESSES, result, strict=True):
            client = self.clients[ip]
            client.request.assert_called_once_with(
                "GET", "/metrics", headers={"Authorization": "Bearer fixture"}
            )
            client.close.assert_called_once_with()
            expected = fixture(ip).getvalue().decode().splitlines()
            self.assertEqual(text.splitlines(), [expected[1], *expected[7:22]])

    def test_reject_destinations_before_reading_credentials(self):
        for ip in (
            ADDRESSES[0],
            "10.0.0.0",
            "10.0.0.255",
            "10.0.1.2",
            "192.0.2.1",
            "127.0.0.1",
            "169.254.169.254",
            "::1",
            "localhost",
            "10.0.0.4:443",
            123,
        ):
            self.rejected([*ADDRESSES[:2], ip])
        self.rejected(ADDRESSES[:2])
        self.assertFalse(self.https.called or self.token.called or self.context.called)

    def test_fail_closed_without_partial_output(self):
        for failure in (TimeoutError, metrics.ssl.SSLError, OSError):
            self.https.side_effect = failure("private-marker")
            self.rejected()
        self.https.side_effect = self.connect
        for status in (302, 403, 500):
            failed = fixture(ADDRESSES[-1])
            failed.status = status
            self.response = lambda ip, bad=failed: (
                bad if ip == ADDRESSES[-1] else fixture(ip)
            )
            self.rejected()

    def test_reject_invalid_body_and_bounds(self):
        for body in (
            b"unrelated_metric 1\n",
            b"process_start_time_seconds 1\n",
            b'apiserver_request_duration_seconds_bucket{verb="POST",le="1"} 1\n',
        ):
            self.response = lambda _, raw=body: Response(raw)
            self.rejected()
        self.response = fixture
        with (
            patch.object(Response, "getheader", return_value=None),
            patch.object(metrics, "MAX_BODY", 100),
        ):
            self.rejected()
        with patch.object(
            Response,
            "getheader",
            lambda _, k: "4096" if k == "Content-Length" else None,
        ):
            self.rejected()
        with patch.object(metrics, "MAX_BODY", 100):
            self.rejected()
        with patch.object(metrics, "MAX_LINE", 32):
            self.rejected()
        with patch.object(metrics, "MAX_SELECTED", 32):
            self.rejected()
        with (
            patch.object(metrics, "monotonic", side_effect=[0, 11]),
            self.assertRaises(ValueError),
        ):
            metrics.sample(ADDRESSES[0], self.context.return_value, "fixture")


if __name__ == "__main__":
    unittest.main()
