"""Used by the stand-in for Slack and by the checks."""

import hashlib
import hmac
import struct
import time


def totp(secret=b"synthetic-totp-secret"):
    digest = hmac.new(
        secret, struct.pack(">Q", int(time.time()) // 30), hashlib.sha1
    ).digest()
    offset = digest[-1] & 15
    number = struct.unpack(">I", digest[offset : offset + 4])[0] & 0x7FFFFFFF
    return f"{number % 10**6:06d}"
