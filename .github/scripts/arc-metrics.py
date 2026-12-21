"""Read one bounded, in-memory sample from each verified control plane."""

import gzip
import json
import re
import ssl
import sys
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
from http.client import HTTPSConnection
from ipaddress import IPv4Address, IPv4Network
from pathlib import Path
from time import monotonic

SERVICE_ACCOUNT = Path("/var/run/secrets/kubernetes.io/serviceaccount")
NODES = IPv4Network("10.0.0.0/24")
TIMEOUT = 10
MAX_BODY = 32 * 1024**2
MAX_SELECTED = 8 * 1024**2
MAX_LINE = 16 * 1024
BUCKET = b"apiserver_request_duration_seconds_bucket{"
WRITE = re.compile(rb'[{,]verb="(?:POST|PUT|PATCH|DELETE|APPLY)"[,}]')


def sample(address, context, token):
    # Talos includes each Node IP in its API server certificate SANs. Connect
    # by literal IP so HTTPSConnection verifies the actual selected backend.
    deadline = monotonic() + TIMEOUT
    client = HTTPSConnection(address, 6443, context=context, timeout=TIMEOUT)
    with closing(client):
        client.request("GET", "/metrics", headers={"Authorization": "Bearer " + token})
        with client.getresponse() as response:
            if response.status != 200 or response.getheader("Content-Encoding"):
                raise ValueError
            length = response.getheader("Content-Length")
            if length is not None and not 0 < int(length) <= MAX_BODY:
                raise ValueError
            size = 0
            starts = 0
            buckets = 0
            selected = bytearray()
            for line in iter(lambda: response.readline(MAX_LINE + 1), b""):
                size += len(line)
                if size > MAX_BODY or len(line) > MAX_LINE or monotonic() > deadline:
                    raise ValueError
                if line.startswith(b"process_start_time_seconds "):
                    starts += 1
                elif line.startswith(BUCKET) and WRITE.search(line):
                    buckets += 1
                else:
                    continue
                selected.extend(line)
                if len(selected) > MAX_SELECTED:
                    raise ValueError
            if length is not None and int(length) != size:
                raise ValueError
            if starts != 1 or not buckets or monotonic() > deadline:
                raise ValueError
            return selected.decode("utf-8")


def main(addresses):
    try:
        if not isinstance(addresses, list) or len(addresses) != 3:
            raise ValueError
        for address in addresses:
            if (
                not isinstance(address, str)
                or IPv4Address(address) not in NODES.hosts()
            ):
                raise ValueError
        if len(set(addresses)) != 3:
            raise ValueError
        context = ssl.create_default_context(cafile=SERVICE_ACCOUNT / "ca.crt")
        token = (SERVICE_ACCOUNT / "token").read_text(encoding="ascii").strip()
        if not token or any(char.isspace() for char in token):
            raise ValueError
        with ThreadPoolExecutor(max_workers=3) as pool:
            results = list(pool.map(lambda ip: sample(ip, context, token), addresses))
        data = json.dumps(results, separators=(",", ":")).encode()
        sys.stdout.buffer.write(gzip.compress(data, compresslevel=1, mtime=0))
    except Exception:
        raise SystemExit("Control plane metrics unavailable.") from None


if __name__ == "__main__":
    main(globals()["addresses"])
