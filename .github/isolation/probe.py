"""Run in disposable Pods. Send no data to the OCI metadata endpoint."""

import select
import socket
import sys
from ipaddress import ip_address
from pathlib import Path

METADATA = "169.254.169.254"
# Cilium's MTU of 1500 minus 50 for VXLAN (docs/cluster.md).
POD_MTU = 1450
IP_MTU = 14
IPV6_MTU = 24


def check_tcp(address, port, *, denied):
    try:
        with socket.create_connection((address, port), timeout=2):
            if denied:
                raise RuntimeError("unexpected connection")
    except TimeoutError:
        if not denied:
            raise


def path_mtu(family, level, option, address):
    # Connecting a UDP socket picks the route and sends nothing.
    with socket.socket(family, socket.SOCK_DGRAM) as client:
        client.connect((address, 443))
        return client.getsockopt(level, option)


def check_mtu():
    for route in (
        (socket.AF_INET, socket.IPPROTO_IP, IP_MTU, "1.1.1.1"),
        (socket.AF_INET6, socket.IPPROTO_IPV6, IPV6_MTU, "2606:4700:4700::1111"),
    ):
        if path_mtu(*route) != POD_MTU:
            raise RuntimeError("unexpected MTU")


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
    try:
        check_mtu()
    except (OSError, RuntimeError):
        sys.exit(14)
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
