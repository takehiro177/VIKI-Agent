"""One program on its own pipes: frames both ways, and how it ends."""

from __future__ import annotations

import asyncio
import json
import os
import sys
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from typing import Any

import pytest

from viki_agent.drivers.kit import rpc as rpc_module
from viki_agent.drivers.kit.rpc import UNSUPPORTED, Object, Rpc, RpcError

HANG_GUARD_S = 30
# No test shows the rest of the environment when it fails.
ENV = {name: os.environ[name] for name in ("PATH", "SYSTEMROOT") if name in os.environ}
# Plays its steps: writes text, reads a frame and tells what it was, answers the last one.
PEER = """
import json, sys
frame = {}
def tell(value):
    sys.stdout.buffer.write(json.dumps(value).encode() + b"\\n")
    sys.stdout.buffer.flush()
for kind, value in json.loads(sys.argv[1]):
    if kind == "write":
        sys.stdout.buffer.write(value.encode())
        sys.stdout.buffer.flush()
    elif kind == "read":
        frame = json.loads(sys.stdin.buffer.readline())
        tell({"method": "read", "params": frame})
    elif kind == "answer":
        tell({"id": frame["id"], **value})
    elif kind == "long":
        sys.stderr.write("x" * value)
        whole = '{"method": "note", "params": {"text": "' + chr(252) * value + '"}}\\n'
        for part in (whole[:value // 2], whole[value // 2:]):
            sys.stdout.buffer.write(part.encode())
            sys.stdout.buffer.flush()
    elif kind == "exit":
        raise SystemExit(value)
while sys.argv[2:] or sys.stdin.buffer.readline():
    pass
"""


class Line:
    def __init__(self, **options: Any) -> None:
        self.heard: list[tuple[str, Object]] = []
        self.exits = 0
        self.gone = asyncio.Event()
        self.rpc = Rpc(on_notification=self._heard, on_exit=self._exit, **options)

    def _heard(self, method: str, params: Object) -> None:
        self.heard.append((method, params))

    def _exit(self) -> None:
        self.exits += 1
        self.gone.set()

    async def start(self, *steps: tuple[str, Any], deaf: bool = False) -> Rpc:
        """`deaf`: it goes on after its input has closed."""
        script = [sys.executable, "-I", "-S", "-c", PEER, json.dumps(steps)]
        await self.rpc.start(script + ["deaf"] * deaf, cwd=Path.cwd(), env=ENV)
        return self.rpc


async def until(seen: Callable[[], bool]) -> None:
    async with asyncio.timeout(HANG_GUARD_S):
        while not seen():
            await asyncio.sleep(0.005)


@pytest.fixture
async def line() -> AsyncIterator[Line]:
    made = Line()
    yield made
    await made.rpc.close()


def frame(**value: Any) -> tuple[str, str]:
    return "write", json.dumps(value) + "\n"


def note(text: str) -> tuple[str, str]:
    return frame(method="note", params={"text": text})


async def test_an_answer_keeps_its_place_among_the_other_frames(line: Line) -> None:
    rpc = await line.start(
        ("read", 0), note("before"), ("answer", {"result": {"n": 1}}), note("after"), note("last")
    )
    order: list[object] = []

    def then(answer: Object | RpcError) -> None:
        order.extend(("answer", answer, len(line.heard)))

    await rpc.ask("go", {"x": "é"}, then)
    await until(lambda: len(line.heard) >= 4)
    asked = {"jsonrpc": "2.0", "id": 1, "method": "go", "params": {"x": "é"}}
    assert line.heard[0] == ("read", asked)
    assert [params["text"] for _, params in line.heard[1:]] == ["before", "after", "last"]
    assert order == ["answer", {"n": 1}, 2]


async def test_a_refusal_carries_the_agents_code_and_words(line: Line) -> None:
    refusal = {"error": {"code": -32000, "message": "Authentication required"}}
    rpc = await line.start(("read", 0), ("answer", refusal))
    with pytest.raises(RpcError) as failure:
        await rpc.call("session/new")
    error = failure.value
    assert (error.reason, error.code, error.said) == ("refused", -32000, "Authentication required")
    assert str(error) == "refused"  # the agent's words stay out of a log
    assert rpc.active


async def test_the_agents_own_requests_get_their_answers() -> None:
    later: asyncio.Future[Object] = asyncio.get_running_loop().create_future()

    def serve(request_id: object, method: str, params: Object) -> Any:
        return {"now": {"ok": True}, "later": later}.get(method)

    line = Line(on_request=serve)
    rpc = await line.start(
        frame(id="a", method="later", params={}),
        frame(id=2, method="now", params={}),
        ("read", 0),
        frame(id=3, method="unknown"),
        ("read", 0),
        ("read", 0),
    )
    await until(lambda: len(line.heard) >= 2)
    later.set_result({"ok": "late"})
    await until(lambda: len(line.heard) >= 3)
    answers = [params for _, params in line.heard]
    assert answers[0] == {"jsonrpc": "2.0", "id": 2, "result": {"ok": True}}
    assert answers[1]["id"] == 3 and answers[1]["error"]["code"] == UNSUPPORTED
    assert answers[2] == {"jsonrpc": "2.0", "id": "a", "result": {"ok": "late"}}
    await rpc.close()


async def test_a_long_frame_in_pieces_is_one_frame(line: Line) -> None:
    await line.start(("long", 150_000))
    await until(lambda: bool(line.heard))
    assert line.heard == [("note", {"text": "ü" * 150_000})]


@pytest.mark.parametrize(
    "text",
    [
        "Starting up\n",
        "[1]\n",
        '{"method": "a", "method": "b"}\n',
        '{"method": "a", "params": [1]}\n',
        '{"method": "a", "id": true}\n',
        '{"method": "a", "id": null}\n',
        '{"id": "1", "result": {}}\n',
        "x" * 3000,
    ],
)
async def test_what_is_no_frame_ends_the_process(text: str) -> None:
    line = Line(frame_limit=2000)
    rpc = await line.start(("read", 0), ("write", text))
    with pytest.raises(RpcError) as failure:
        await rpc.call("go")
    assert failure.value.reason == "protocol"
    await until(line.gone.is_set)
    assert line.exits == 1 and not rpc.active
    await rpc.close()


@pytest.mark.parametrize("result", [{"result": [1]}, {"result": "x"}, {"error": "no"}])
async def test_an_answer_of_another_shape_ends_the_process(
    line: Line, result: dict[str, Any]
) -> None:
    rpc = await line.start(("read", 0), ("answer", result))
    with pytest.raises(RpcError) as failure:
        await rpc.call("go")
    assert failure.value.reason == "protocol"
    await until(line.gone.is_set)


async def test_an_empty_answer_is_an_answer(line: Line) -> None:
    rpc = await line.start(("read", 0), ("answer", {"result": None}))
    assert await rpc.call("go") == {}


async def test_a_process_that_ends_fails_what_waits_and_says_so_once(line: Line) -> None:
    rpc = await line.start(("read", 0), ("read", 0), ("write", '{"method": "last"}'), ("exit", 3))
    both = await asyncio.gather(rpc.call("one"), rpc.call("two"), return_exceptions=True)
    assert [error.reason for error in both if isinstance(error, RpcError)] == ["closed", "closed"]
    await until(line.gone.is_set)
    assert line.exits == 1 and line.heard[-1] == ("last", {})  # its last words count
    told: list[object] = []
    with pytest.raises(RpcError, match="closed"):
        await rpc.ask("more", {}, told.append)
    with pytest.raises(RpcError, match="closed"):
        await rpc.notify("more", {})
    assert told == [] and not rpc.active


async def test_a_late_answer_changes_nothing(line: Line) -> None:
    rpc = await line.start(("read", 0), ("read", 0), ("answer", {"result": {"n": 2}}), note("x"))
    with pytest.raises(RpcError, match="timeout"):
        await rpc.call("slow", timeout_s=0.01)
    assert await rpc.call("next") == {"n": 2}
    assert rpc.active and line.exits == 0


async def test_a_handler_that_breaks_ends_the_process() -> None:
    gone = asyncio.Event()

    def broken(method: str, params: Object) -> None:
        raise KeyError(method)

    rpc = Rpc(on_notification=broken, on_exit=gone.set)
    script = [sys.executable, "-I", "-S", "-c", PEER, json.dumps([note("x")])]
    await rpc.start(script, cwd=Path.cwd(), env=ENV)
    await until(gone.is_set)
    assert not rpc.active
    await rpc.close()


@pytest.mark.parametrize("deaf", [False, True])
async def test_close_ends_the_process_and_is_no_surprise(
    line: Line, monkeypatch: pytest.MonkeyPatch, deaf: bool
) -> None:
    if deaf:
        monkeypatch.setattr(rpc_module, "CLOSE_GRACE_S", 0.1)
    rpc = await line.start(("read", 0), deaf=deaf)
    waits = asyncio.create_task(rpc.call("go"))
    await until(lambda: bool(line.heard))
    child = rpc._child
    assert child is not None
    await asyncio.gather(rpc.close(), rpc.close())
    with pytest.raises(RpcError, match="closed"):
        await waits
    assert child.process.returncode is not None
    assert line.exits == 0 and not rpc.active


async def test_a_program_starts_once_and_a_missing_one_says_so(line: Line) -> None:
    missing = Rpc(on_notification=lambda method, params: None)
    with pytest.raises(RpcError, match="missing"):
        await missing.start([str(Path.cwd() / "no-such-program.exe")], cwd=Path.cwd(), env={})
    await missing.close()
    rpc = await line.start()
    with pytest.raises(RpcError, match="closed"):
        await line.start()
    assert rpc.active and rpc.pid


async def test_a_program_that_stops_reading_holds_nobody_up(
    line: Line, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(rpc_module, "WRITE_TIMEOUT_S", 0.2)
    rpc = await line.start(("read", 0), deaf=True)
    await rpc.notify("go", {})
    await until(lambda: bool(line.heard))
    big = {"x": "y" * (8 * 1024 * 1024)}
    async with asyncio.timeout(HANG_GUARD_S):
        both = await asyncio.gather(
            rpc.ask("big", big, lambda answer: None), rpc.notify("next", {}), return_exceptions=True
        )
    assert [error.reason for error in both if isinstance(error, RpcError)] == ["closed", "closed"]
    await until(line.gone.is_set)  # half a frame is on its way, so nothing can follow it
    assert line.exits == 1 and not rpc.active


def test_text_is_sent_as_it_is_and_not_as_escapes() -> None:
    assert len(rpc_module.encoded({"x": "\N{SLIGHTLY SMILING FACE}" * 1000})) < 4_100
    assert json.loads(rpc_module.encoded({"x": "a\ud800b"})) == {"jsonrpc": "2.0", "x": "a?b"}
    lines = "one\ntwo\r\N{LINE SEPARATOR}three\N{PARAGRAPH SEPARATOR}"  # one frame to any reader
    frame_ = rpc_module.encoded({"x": lines}).decode()
    assert len(frame_.splitlines()) == 1 and json.loads(frame_)["x"] == lines


async def test_what_cannot_be_written_is_refused_and_the_process_goes_on(line: Line) -> None:
    rpc = await line.start(("read", 0), ("answer", {"result": {}}))
    for params in ({"x": float("nan")}, {"x": object()}, {"x": "y" * rpc_module.MAX_FRAME}):
        with pytest.raises(RpcError, match="protocol"):
            await rpc.notify("go", params)
    assert await rpc.call("go") == {}
