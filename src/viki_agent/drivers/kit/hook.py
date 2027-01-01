"""Where an agent asks, before each step, whether it may take it.

The agent runs a hook before every tool: the small program `hook_client.py`, or a request of its own
over HTTP. Both come to this desk on the loopback address. The desk answers at once and never waits
for a person. It can hold a step back or refuse it, and nothing else: an agent's commands can read
the address and write here too, so a yes travels on the agent's own pipe (`gate.py`).

The address reaches the hook through the environment of the agent's process. So the agent's hook
file is the same for every chat, and a changed one is easy to tell.
"""

from __future__ import annotations

import asyncio
import base64
import json
import logging
import secrets
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

from viki_agent import compiled

ENV = "VIKI_HOOK"  # `<port>/<key>`, as `hook_client.py` reads it
MAX_HEAD = 16 * 1024
MAX_BODY = 16 * 1024 * 1024
READ_TIMEOUT_S = 5.0

Object = dict[str, Any]

log = logging.getLogger(__name__)


def hook_argv(refusal: Object) -> list[str]:
    """The program an agent runs before each step. It prints this app's answer, or `refusal`, in
    the agent's own words, when none comes."""
    words = base64.urlsafe_b64encode(json.dumps(refusal).encode()).decode()
    script = Path(__file__).with_name("hook_client.py")
    return compiled.worker_argv("agent-hook", [words], python=sys.executable, script=script)


class HookDesk:
    """One chat process's desk. `answer` reads what the hook was told and gives what it prints."""

    def __init__(self, answer: Callable[[Object], Object], refusal: Object) -> None:
        self._answer = answer
        self._refusal = refusal
        self._key = secrets.token_urlsafe(32)
        self._server: asyncio.Server | None = None

    async def open(self) -> dict[str, str]:
        """Start listening. Returns what the agent's process needs in its environment."""
        self._server = await asyncio.start_server(self._serve, "127.0.0.1", 0, limit=MAX_HEAD)
        port = self._server.sockets[0].getsockname()[1]
        return {ENV: f"{port}/{self._key}"}

    async def close(self) -> None:
        if self._server is not None:
            self._server.close()
            self._server = None

    async def _serve(self, reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        try:
            async with asyncio.timeout(READ_TIMEOUT_S):
                told = await self._told(reader)
                status, body = (404, {}) if told is None else (200, self._reply(told))
                data = json.dumps(body).encode()
                head = (
                    f"HTTP/1.1 {status} {'OK' if status == 200 else 'Not Found'}\r\n"
                    f"Content-Type: application/json\r\nContent-Length: {len(data)}\r\n"
                    "Connection: close\r\n\r\n"
                )
                writer.write(head.encode() + data)
                await writer.drain()
        except OSError, EOFError, ValueError, TimeoutError, asyncio.LimitOverrunError:
            pass  # the hook gets no answer, and refuses
        finally:
            writer.close()

    async def _told(self, reader: asyncio.StreamReader) -> Object | None:
        """What a hook sent, or None for anything else that found this port."""
        line, *fields = (await reader.readuntil(b"\r\n\r\n")).decode("latin-1").split("\r\n")
        method, _, rest = line.partition(" ")
        key = rest.partition(" ")[0].removeprefix("/")
        if method != "POST" or not secrets.compare_digest(key.encode(), self._key.encode()):
            return None
        pairs = (field.partition(":") for field in fields)
        headers = {name.strip().lower(): value.strip() for name, _, value in pairs}
        size = int(headers.get("content-length", "-1"))
        if not 0 <= size <= MAX_BODY:
            raise ValueError("size")
        told = json.loads(await reader.readexactly(size))
        if not isinstance(told, dict):
            raise ValueError("shape")
        return told

    def _reply(self, told: Object) -> Object:
        try:
            return self._answer(told)
        except Exception as exc:
            log.warning("an agent's step could not be judged: %s", type(exc).__name__)
            return self._refusal
