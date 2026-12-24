"""Temporary (https://github.com/risu729/nebus/issues/196).

Find out why cloudflared cannot use QUIC. Ask QUIC servers for a version that
does not exist. A server that gets the datagram answers with the versions it
supports (RFC 9000, section 6). Print results without addresses.
"""

import os
import socket
from concurrent.futures import ThreadPoolExecutor

TARGETS = [
    ("tunnel edge", "region1.v2.argotunnel.com", 7844),
    ("tunnel edge 2", "region2.v2.argotunnel.com", 7844),
    ("cloudflare.com", "cloudflare.com", 443),
    ("google.com", "www.google.com", 443),
]
VARIANTS = [
    (1200, ""),
    (1252, "df"),
    (1252, "ecn df"),
    (1252, "gso ecn df"),
    (1350, "df"),
    (1452, "df"),
]
FAMILIES = {4: socket.AF_INET, 6: socket.AF_INET6}
UDP_SEGMENT = 103
IP_MTU_DISCOVER = 10
IPV6_MTU_DISCOVER = 23
PMTUDISC_DO = 2


def datagram(size):
    header = b"\xc0\x1a\x2a\x3a\x4a\x08" + os.urandom(8) + b"\x08" + os.urandom(8)
    return header + os.urandom(size - len(header))


def ask(version, address, size, options):
    with socket.socket(FAMILIES[version], socket.SOCK_DGRAM) as client:
        client.settimeout(2)
        level = socket.IPPROTO_IP if version == 4 else socket.IPPROTO_IPV6
        if "ecn" in options:
            name = socket.IP_TOS if version == 4 else socket.IPV6_TCLASS
            client.setsockopt(level, name, 2)
        if "df" in options:
            name = IP_MTU_DISCOVER if version == 4 else IPV6_MTU_DISCOVER
            client.setsockopt(level, name, PMTUDISC_DO)
        client.connect(address)
        payload = datagram(size)
        if "gso" in options:
            client.setsockopt(socket.IPPROTO_UDP, UDP_SEGMENT, size)
            payload += datagram(size)
        for _ in range(2):
            client.send(payload)
            try:
                reply = client.recv(2048)
            except TimeoutError:
                continue
            return "answer" if reply[0] & 0x80 and reply[1:5] == bytes(4) else "other"
        return "no answer"


def check(case):
    label, host, port, version, size, options = case
    try:
        address = socket.getaddrinfo(host, port, FAMILIES[version], socket.SOCK_DGRAM)
        result = ask(version, address[0][4], size, options)
    except OSError as error:
        result = f"{type(error).__name__} {error.errno}"
    return f"{label} IPv{version}, {size} bytes {options or 'plain'}: {result}"


with ThreadPoolExecutor(12) as pool:
    cases = [
        (*target, version, *variant)
        for target in TARGETS
        for version in FAMILIES
        for variant in VARIANTS
    ]
    for line in pool.map(check, cases):
        print(line, flush=True)
