"""Test socket policy from an unprivileged pod. Send no application data."""

import ipaddress
import json
import socket
import sys


def resolve(host):
    records = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    return {ipaddress.ip_address(record[4][0]) for record in records}


def expect_drop(address, port):
    try:
        with socket.create_connection((str(address), port), timeout=2):
            raise SystemExit("Unexpected connection to a protected destination.")
    except TimeoutError:
        return
    except OSError:
        # A refused connection or routing error is not evidence of a drop.
        raise SystemExit("Protected destination check was inconclusive.") from None


def internet(public):
    for address in public:
        if not address.is_global:
            raise SystemExit("Expected a public DNS answer.")
        with socket.create_connection((str(address), 443), timeout=5):
            pass


def check(nodes):
    if len(nodes) != 3 or any(
        {ipaddress.ip_address(ip).version for ip in pair} != {4, 6} for pair in nodes
    ):
        raise SystemExit("Expected three dual-stack nodes.")

    service = resolve("kubernetes.default.svc.cluster.local.")
    public = resolve("one.one.one.one.")
    if not service or {ip.version for ip in public} != {4, 6}:
        raise SystemExit("Missing Kubernetes DNS or public dual-stack DNS.")
    internet(public)
    print("Cluster DNS and IPv4 and IPv6 internet connections succeeded.")

    for address in service:
        expect_drop(address, 443)
    for pair in nodes:
        for address in pair:
            expect_drop(address, 6443)
    expect_drop("169.254.169.254", 80)
    internet(public)
    print("Kubernetes API, both node address families and metadata timed out.")


if __name__ == "__main__":
    try:
        check(json.load(sys.stdin))
    except (ValueError, OSError):
        raise SystemExit(
            "Exit check failed. Verify node data, DNS and egress."
        ) from None
