"""The desk an agent asks before each step, and the small program that asks there."""

from __future__ import annotations

import asyncio
import base64
import io
import json
import os
import sys
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from typing import Any

import pytest

from viki_agent import winproc
from viki_agent.drivers.kit import hook, hook_client
from viki_agent.drivers.kit.hook import ENV, HookDesk, Object, hook_argv

HANG_GUARD_S = 30
REFUSAL = {"decision": "deny", "reason": "VIKI Agent did not answer, ぬ."}


class Desk:
    def __init__(self) -> None:
        self.heard: list[Object] = []
        self.answer: Callable[[Object], Object] = lambda told: {"decision": "ask"}
        self.desk = HookDesk(self._answer, REFUSAL)
        self.env: dict[str, str] = {}

    def _answer(self, told: Object) -> Object:
        self.heard.append(told)
        return self.answer(told)

    async def send(self, told: bytes, *, key: str = "", head: str = "") -> bytes:
        """What the desk writes back to one connection."""
        port, _, own = self.env[ENV].partition("/")
        reader, writer = await asyncio.open_connection("127.0.0.1", int(port))
        head = head or f"POST /{key or own} HTTP/1.1\r\nContent-Length: {len(told)}\r\n\r\n"
        try:
            writer.write(head.encode() + told)
            await writer.drain()
            return await reader.read()
        finally:
            writer.close()


@pytest.fixture
async def desk() -> AsyncIterator[Desk]:
    made = Desk()
    made.env = await made.desk.open()
    yield made
    await made.desk.close()


def _body(answer: bytes) -> Any:
    return json.loads(answer.partition(b"\r\n\r\n")[2])


async def _run(env: dict[str, str], told: bytes) -> tuple[int | None, Any]:
    """The real program: how it ended and what it printed."""
    base = {name: os.environ[name] for name in ("PATH", "SYSTEMROOT") if name in os.environ}
    child = await winproc.spawn(hook_argv(REFUSAL), cwd=Path.cwd(), env=base | env)
    try:
        async with asyncio.timeout(HANG_GUARD_S):
            printed, _errors = await child.process.communicate(told)
    finally:
        child.kill_tree()
        child.release()
    return child.process.returncode, json.loads(printed)


async def test_the_program_hands_a_step_over_and_prints_the_answer(desk: Desk) -> None:
    told = {"toolName": "powershell", "toolArgs": {"command": "echo 日本語"}}
    asked = json.dumps(told, ensure_ascii=False).encode()
    assert await _run(desk.env, asked) == (0, {"decision": "ask"})
    assert desk.heard == [told]


@pytest.mark.parametrize("lost", ["closed", "missing", "garbled", "another"])
async def test_without_an_answer_the_program_refuses_and_still_ends_well(
    desk: Desk, lost: str
) -> None:
    env = dict(desk.env)
    if lost == "closed":
        await desk.desk.close()
    elif lost == "another":  # an address that was another chat's
        env[ENV] = env[ENV].partition("/")[0] + "/wrong"
    else:
        env[ENV] = "" if lost == "missing" else "no-port"
    assert await _run(env, b"{}") == (0, REFUSAL)
    assert desk.heard == []


def test_an_answer_that_never_comes_is_a_refusal(monkeypatch: pytest.MonkeyPatch) -> None:
    def never(address: str, told: bytes) -> bytes:
        raise TimeoutError

    class Stream:
        def __init__(self, data: bytes = b"") -> None:
            self.buffer = io.BytesIO(data)

        def flush(self) -> None: ...

    printed = Stream()
    monkeypatch.setattr(hook_client, "ask", never)
    monkeypatch.setattr(sys, "stdin", Stream(b"{}"))
    monkeypatch.setattr(sys, "stdout", printed)
    monkeypatch.setenv(ENV, "1/key")
    words = base64.urlsafe_b64encode(json.dumps(REFUSAL).encode()).decode()
    assert hook_client.main([words]) == 0
    assert json.loads(printed.buffer.getvalue()) == REFUSAL


async def test_the_program_waits_no_longer_than_its_time(monkeypatch: pytest.MonkeyPatch) -> None:
    asked = asyncio.Event()

    async def silent(reader: asyncio.StreamReader, writer: asyncio.StreamWriter) -> None:
        asked.set()
        await reader.read()
        writer.close()

    server = await asyncio.start_server(silent, "127.0.0.1", 0)
    monkeypatch.setattr(hook_client, "WAIT_S", 0.05)
    port = server.sockets[0].getsockname()[1]
    async with asyncio.timeout(HANG_GUARD_S):
        with pytest.raises(TimeoutError):
            await asyncio.to_thread(hook_client.ask, f"{port}/key", b"{}")
        await asked.wait()
    server.close()


async def test_a_step_that_cannot_be_judged_is_refused(desk: Desk) -> None:
    def broken(told: Object) -> Object:
        raise KeyError("toolName")

    desk.answer = broken
    assert _body(await desk.send(b"{}")) == REFUSAL


@pytest.mark.parametrize(
    ("told", "key", "head"),
    [
        (b"{}", "wrong", ""),
        (b"{}", "", "GET /{key} HTTP/1.1\r\nContent-Length: 2\r\n\r\n"),
        (b"[]", "", ""),
        (b"not json", "", ""),
        (b"{}", "", "POST /{key} HTTP/1.1\r\n\r\n"),
        (b"{}", "", "POST /{key} HTTP/1.1\r\nContent-Length: -1\r\n\r\n"),
        (b"{}", "", "POST /{key} HTTP/1.1\r\nContent-Length: 99999999999\r\n\r\n"),
        (b"{}", "", "POST /{key} " + "x" * (2 * hook.MAX_HEAD) + "\r\n\r\n"),
    ],
)
async def test_what_is_no_step_gets_no_answer(desk: Desk, told: bytes, key: str, head: str) -> None:
    head = head.replace("{key}", desk.env[ENV].partition("/")[2])
    async with asyncio.timeout(HANG_GUARD_S):
        try:
            answer = await desk.send(told, key=key, head=head)
        except ConnectionError:
            answer = b""
        assert b" 200 " not in answer and desk.heard == []
        assert _body(await desk.send(b'{"still": "here"}')) == {"decision": "ask"}


async def test_every_process_has_a_key_of_its_own() -> None:
    desks = [HookDesk(lambda told: {}, {}) for _ in range(2)]
    keys = {(await desk.open())[ENV].partition("/")[2] for desk in desks}
    for desk in desks:
        await desk.close()
        await desk.close()
    assert len(keys) == 2 and min(map(len, keys)) >= 40
    assert hook_argv(REFUSAL) == hook_argv(REFUSAL)  # the agent's settings never hold a key
