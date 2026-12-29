"""Local stand-in for Access, the tunnel and the proxy on tamia behind them.

`cloudflared access tcp` sends the bytes of a connection in a WebSocket. The proxy
gets them and accepts only `CONNECT` (docs/matrix.md#way-out-through-tamia).
"""

import asyncio
import base64
import contextlib
import hashlib
import re
import ssl
import struct
from pathlib import Path

LOG = Path("/shared/relay.log")
ALLOWED = re.compile(r"(slack\.com|.*\.slack\.com|.*\.slack-edge\.com):443")
TOKEN = ("synthetic.relay", "synthetic-relay-secret")


def log(host):
    with LOG.open("a") as file:
        file.write(f"{host}\n")


async def frames(reader):
    """Yield the bytes that the client sends."""
    while True:
        first, second = await reader.readexactly(2)
        size = second & 127
        if size == 126:
            [size] = struct.unpack(">H", await reader.readexactly(2))
        elif size == 127:
            [size] = struct.unpack(">Q", await reader.readexactly(8))
        mask = await reader.readexactly(4)
        data = await reader.readexactly(size)
        if first & 15 == 8:
            return
        if first & 15 < 3:
            yield bytes(b ^ mask[i % 4] for i, b in enumerate(data))


async def send(writer, data):
    size = len(data)
    if size < 126:
        head = bytes([0x82, size])
    elif size < 1 << 16:
        head = b"\x82\x7e" + struct.pack(">H", size)
    else:
        head = b"\x82\x7f" + struct.pack(">Q", size)
    writer.write(head + data)
    await writer.drain()


async def back(source, writer):
    while data := await source.read(16384):
        await send(writer, data)
    writer.close()


async def relay(reader, writer):
    request = (await reader.readuntil(b"\r\n\r\n")).decode()
    headers = dict(re.findall(r"^([\w-]+): *(.*?)\r$", request.lower(), re.MULTILINE))
    token = ("cf-access-client-id", "cf-access-client-secret")
    if tuple(headers.get(name) for name in token) != TOKEN:
        writer.write(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n")
        return
    [key] = re.findall(r"(?i)^sec-websocket-key: *(.*?)\r$", request, re.MULTILINE)
    key += "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"
    accept = base64.b64encode(hashlib.sha1(key.encode()).digest()).decode()
    writer.write(
        b"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n"
        b"Connection: Upgrade\r\nSec-WebSocket-Accept: " + accept.encode() + b"\r\n\r\n"
    )
    received = frames(reader)
    head = b""
    while b"\r\n\r\n" not in head:
        head += await anext(received)
    target = re.match(r"CONNECT (\S+) ", head.decode())
    if not target or not ALLOWED.fullmatch(target[1]):
        await send(writer, b"HTTP/1.1 403 Filtered\r\nContent-Length: 0\r\n\r\n")
        return
    host = target[1].removesuffix(":443")
    log(host)
    source, service = await asyncio.open_connection(host, 443)
    await send(writer, b"HTTP/1.1 200 Connection established\r\n\r\n")
    task = asyncio.create_task(back(source, writer))
    async for data in received:
        service.write(data)
        await service.drain()
    service.close()
    await task


async def handle(reader, writer):
    with contextlib.suppress(OSError, EOFError, StopAsyncIteration):
        await relay(reader, writer)
    writer.close()


async def main():
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain("/work/ca.pem", "/work/ca.key")
    server = await asyncio.start_server(handle, "0.0.0.0", 443, ssl=context)
    await server.serve_forever()


asyncio.run(main())
