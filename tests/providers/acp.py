"""A plain ACP agent, run by test_third with the sample providers registered."""

import asyncio
import sys
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal
from unittest.mock import AsyncMock

import pytest

from tests import fake_acp
from tests.profiles.test_profile_launch_api import Rig, ident
from tests.providers.record import PLAIN
from tests.providers.sample import SampleAccount
from viki_agent import winproc
from viki_agent.drivers import own_chats
from viki_agent.drivers.acp.chats import AcpChats
from viki_agent.drivers.acp.dialect import AcpAgent, Dialect
from viki_agent.drivers.acp.driver import AcpDriver
from viki_agent.drivers.acp.signals import Call, Object
from viki_agent.drivers.base import PermissionAnswer
from viki_agent.drivers.kit import chat_log
from viki_agent.drivers.kit.check import VersionChecks
from viki_agent.drivers.kit.gate import Step
from viki_agent.drivers.own_chats import OwnServices
from viki_agent.events import TextDone, UserMessage
from viki_agent.session_temp import SessionTemp

HANG_GUARD_S = 30


def scripted(script: Object) -> type[Dialect]:
    class Plain(Dialect):
        agent = AcpAgent(
            record=PLAIN,
            oldest=(1, 0, 0),
            arguments=fake_acp.arguments({"plain": True, **script}),
            sign_in=(),
            variables=("SAMPLE_",),
        )

        def environment(self) -> dict[str, str]:
            return {"SAMPLE_HOME": str(self.launch.home)}

        def settings_files(self, hook: list[str]) -> dict[str, str]:
            return {}

        def hook_answer(self, verdict: Literal["ask", "no", "pass"], reason: str = "") -> Object:
            return {}  # this agent asks on its pipe alone

        def step(self, call: Call) -> Step:
            assert call.title == "create"
            return Step(
                id=call.id,
                kind="edit",
                tool=call.title,
                label="Write",
                paths=(call.input["path"],),
                change=call.input["file_text"],
            )

    return Plain


@asynccontextmanager
async def chats(rig: Rig, script: Object) -> AsyncIterator[AcpChats]:
    manager = rig.manager()
    manager.bind_session_temp(SessionTemp(rig.data / "temp"))
    services = OwnServices(
        manager=manager,
        scope="a" * 64,
        data_dir=rig.data,
        login=SampleAccount(),
        workspaces=rig.workspaces,
        settings=None,
        launch_root=lambda *_: rig.vault,
        roots=lambda: None,
        projects=lambda: None,
        workers=lambda: None,
        profiles=lambda: None,
    )
    adapter = AcpChats(scripted(script), lambda: Path(sys.executable), services)
    try:
        async with asyncio.timeout(HANG_GUARD_S):
            yield adapter
    finally:
        async with asyncio.timeout(HANG_GUARD_S):
            await adapter.close()
            await manager.close_all()


async def test_a_sample_agent_needs_only_its_dialect(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig, sid = Rig(tmp_path), ident()
    for name in ("HOME", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "XDG_CACHE_HOME"):
        monkeypatch.setenv(name, str(rig.home))
    monkeypatch.setattr(VersionChecks, "admit", AsyncMock(return_value=None))
    monkeypatch.setattr(chat_log, "_now", lambda: "2026-01-01T00:00:00.000Z")
    monkeypatch.setattr(own_chats, "now_iso", lambda: "2026-01-02T00:00:00.000Z")
    spawn = AsyncMock(wraps=winproc.spawn)
    monkeypatch.setattr(winproc, "spawn", spawn)
    frames: asyncio.Queue[Object] = asyncio.Queue()

    async def take(kind: str) -> Object:
        frame = await frames.get()
        assert frame["type"] == kind, frame
        return frame["data"]

    async def reply(message: str) -> None:
        assert (await take("user.message"))["text"] == message
        await take("turn.started")
        assert (await take("text.delta"))["text"] == message
        assert (await take("text.done"))["text"] == message
        assert (await take("turn.done"))["status"] == "success"

    async def card(path: str) -> tuple[str, str]:
        tool = await take("tool.started")
        assert tool["tool"] == "Write"
        asked = await take("permission.requested")
        assert asked["summary"] == path and not (rig.vault / path).exists()
        return asked["tool_use_id"], tool["block_id"]

    async def answer(request: tuple[str, str], *, allow: bool) -> None:
        key, block = request
        assert chat.respond(key, PermissionAnswer(allow))
        assert (await take("request.answered"))["tool_use_id"] == key
        done = await take("tool.done")
        assert done["block_id"] == block and done["is_error"] is not allow

    writes = [
        {"call": "create", "args": {"path": path, "file_text": "Hello"}}
        for path in ("first.txt", "second.txt")
    ]
    unknown = {"sessionUpdate": "future_update", "content": {"type": "text", "text": "Hidden"}}
    extra = {
        "method": "session/update",
        "params": {"sessionId": fake_acp.SESSION, "update": unknown},
    }
    script = {"session/prompt": [[*writes, {"say": "Done"}], [{"send": extra}, {"echo": True}]]}
    async with chats(rig, script) as first, asyncio.TaskGroup() as tasks:
        chat = await first.create(sid, model=None, effort=None, start=False)
        chat.subscribe(frames.put_nowait)
        assert await chat.send("Write two files"), chat.events_after(0)
        assert isinstance(chat._driver, AcpDriver)
        assert not (await take("session.started"))["resumed"]
        assert (await take("user.message"))["text"] == "Write two files"
        await take("turn.started")
        await answer(await card("first.txt"), allow=True)
        assert (rig.vault / "first.txt").read_text(encoding="utf-8") == "Hello"
        second_card = await card("second.txt")

        async def accept() -> str:
            return "Next"

        async def intent() -> None:
            pass

        waiting = asyncio.Event()
        queued = tasks.create_task(
            chat.send_command(
                expected_generation=chat.generation,
                accept=accept,
                dispatch_intent=intent,
                on_wait=waiting.set,
            )
        )
        pending = await take("steer.pending")
        held = await take("steer.pending")
        assert "held" not in pending
        assert held == {**pending, "held": True} and held["text"] == "Next"
        assert waiting.is_set() and not queued.done()
        await answer(second_card, allow=False)
        assert (await take("text.delta"))["text"] == "Done"
        assert (await take("text.done"))["text"] == "Done"
        assert (await take("turn.done"))["status"] == "success"
        assert await take("steer.ended") == {"steer_id": held["steer_id"], "outcome": "started"}
        await reply("Next")
        assert chat.native_id == fake_acp.SESSION

    assert frames.get_nowait()["type"] == "session.closed"
    assert not (rig.vault / "second.txt").exists()
    spawn.assert_awaited_once()
    resume = {"open": "session/load", "session/prompt": [{"echo": True}]}
    async with chats(rig, resume) as second:
        reopened = second.attach(sid)
        assert reopened is not chat and not reopened.live
        page = await second.page(reopened, None)
        assert [
            (type(e), e.text) for e in page.events if isinstance(e, UserMessage | TextDone)
        ] == [
            (UserMessage, "Write two files"),
            (TextDone, "Done"),
            (UserMessage, "Next"),
            (TextDone, "Next"),
        ]
        spawn.assert_awaited_once()
        reopened.subscribe(frames.put_nowait)
        assert await reopened.send("Continue"), reopened.events_after(0)
        assert (await take("session.started"))["resumed"]
        await reply("Continue")
        assert spawn.await_count == 2
