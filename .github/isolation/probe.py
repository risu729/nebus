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
    try:
        check_tcp("github.com.", 443, denied=False)
    except OSError:
        sys.exit(12)
    try:
        check_tcp(METADATA, 80, denied=True)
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
    # Temporary (https://github.com/risu729/nebus/issues/196). Only cloudflared
    # may reach the service behind the test hostname.
    for service in ("whoami", "whoami-ipv6"):
        check_tcp(f"{service}.tunnel-check.svc.cluster.local.", 8080, denied=True)


if __name__ == "__main__":
    if len(sys.argv) == 1:
        peer()
    else:
        client()
