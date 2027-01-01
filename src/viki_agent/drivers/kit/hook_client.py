"""The small program an agent runs before each step (`hook.py` is the other end).

It hands VIKI Agent what the agent says about the step and prints the answer. Without an answer in
time it prints the refusal it was started with. It always ends with 0: an agent may take any other
ending as "no hook here" and go on.

It starts before every step, so it imports nothing but the smallest parts of the standard library.
"""

from __future__ import annotations

import os
import socket
import sys
import time
from binascii import a2b_base64
from collections.abc import Sequence

ENV = "VIKI_HOOK"
WAIT_S = 2.0


def ask(address: str, told: bytes) -> bytes:
    """VIKI Agent's answer as JSON text. Raises when there is none."""
    port, _, key = address.partition("/")
    until = time.monotonic() + WAIT_S
    with socket.create_connection(("127.0.0.1", int(port)), timeout=WAIT_S) as line:
        head = f"POST /{key} HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Length: {len(told)}\r\n\r\n"
        line.sendall(head.encode() + told)
        heard = b""
        while True:
            line.settimeout(max(0.01, until - time.monotonic()))
            part = line.recv(65536)
            if not part:
                break
            heard += part
    status, _, body = heard.partition(b"\r\n\r\n")
    if status.split(b" ", 2)[1] != b"200" or body[:1] + body[-1:] != b"{}":
        raise ValueError("no answer")
    return body


def main(args: Sequence[str]) -> int:
    refusal = a2b_base64(args[0].replace("-", "+").replace("_", "/"))
    try:
        answer = ask(os.environ[ENV], sys.stdin.buffer.read())
    except Exception:
        answer = refusal
    sys.stdout.buffer.write(answer)
    sys.stdout.buffer.flush()
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
