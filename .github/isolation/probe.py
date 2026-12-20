"""Run in disposable Pods. Send no data to the OCI metadata endpoint."""

import select
import socket
import sys
from ipaddress import ip_address
from pathlib import Path

METADATA = "169.254.169.254"


def check_tcp(address, port, *, denied):
    try:
        with socket.create_connection((address, port), timeout=2):
            if denied:
                raise RuntimeError("unexpected connection")
    except TimeoutError:
        if not denied:
            raise


def peer():
    # DNSDefault uses kubelet's resolver file, as do the CoreDNS Pods.
    servers = [
        line.split()[1]
        for line in Path("/etc/resolv.conf").read_text().splitlines()
        if line.startswith("nameserver ")
    ]
    if not servers or METADATA in servers:
        sys.exit(10)
    try:
        socket.getaddrinfo("github.com.", 443)
    except socket.gaierror:
        sys.exit(11)
    mode = Path("/check/mode").read_text()
    if mode not in {"baseline", "deny"}:
        sys.exit(12)
    try:
        check_tcp(METADATA, 80, denied=mode == "deny")
    except (OSError, RuntimeError):
        sys.exit(13)
    listeners = [
        socket.create_server(("", port), family=socket.AF_INET6, dualstack_ipv6=True)
        for port in (8080, 8081)
    ]
    while True:
        for server in select.select(listeners, [], [])[0]:
            connection, _ = server.accept()
            connection.close()


def client():
    socket.getaddrinfo("kubernetes.default.svc.cluster.local.", 443)
    socket.getaddrinfo("github.com.", 443)
    addresses = {ip_address(addr) for addr in sys.argv[1:]}
    if any(
        sum(addr.version == version for addr in addresses) != 3 for version in (4, 6)
    ):
        raise RuntimeError("expected three dual-stack peers")
    for address in addresses:
        check_tcp(str(address), 8080, denied=False)
        check_tcp(str(address), 8081, denied=True)
        check_tcp(str(address), 8080, denied=False)


if __name__ == "__main__":
    if len(sys.argv) == 1:
        peer()
    else:
        client()
