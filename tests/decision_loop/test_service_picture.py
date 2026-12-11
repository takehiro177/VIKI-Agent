"""The page's picture over the real service and engine: the picture a cycle built, shown for the
active workspace's scope only, none before a cycle ran or for another scope, off while Decision is
off, and read on the event loop."""

from __future__ import annotations

import asyncio
import threading
from collections.abc import AsyncIterator, Callable
from datetime import timedelta
from pathlib import Path
from typing import Any

import pytest

from tests.decision_loop import test_service
from tests.decision_loop.test_service import HANG_GUARD_S, OTHER_SCOPE, SCOPE, TODAY, Rig, task
from viki_agent.automation.routines import stamp
from viki_agent.decision_loop.picture import ChatFacts, Picture

CHAT = "00000000-0000-4000-8000-0000000000c1"
DAY = timedelta(days=1)
ZEROS = dict.fromkeys(
    ("chats", "terminals", "worktrees", "pulls", "cards", "checks", "approvals", "tasks"), 0
)

Rigged = Callable[..., Rig]


class FakeChats:
    """`ChatSource` without a watch: `snapshot` answers `chats`."""

    def __init__(self, *chats: ChatFacts) -> None:
        self.chats = chats
        self.waking = False

    def snapshot(self) -> tuple[ChatFacts, ...]:
        return self.chats


def failed_chat(session_id: str, ended: float = 990.0) -> ChatFacts:
    """A chat whose last turn failed at monotonic `ended`, which the owner never opened."""
    return ChatFacts(
        session_id=session_id,
        read_only=False,
        state="failed",
        card_kind=None,
        card_since=None,
        turn_since=None,
        turn_result="error",
        turn_ended=ended,
        last_event=ended,
        context_percent=None,
        mode=None,
        model=None,
        closed=False,
        error=None,
    )


@pytest.fixture
async def rigged(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> AsyncIterator[Rigged]:
    """A `Rig` builder whose engine watches the chats it is given, over one overdue task; every
    rig it built is stopped at teardown."""
    made: list[Rig] = []
    engine = test_service.Engine

    def build(*chats: ChatFacts, scope: str = SCOPE) -> Rig:
        watch = FakeChats(*chats)
        monkeypatch.setattr(
            test_service, "Engine", lambda *args, **kwargs: engine(*args, chats=watch, **kwargs)
        )
        folder = tmp_path / f"rig{len(made)}"
        folder.mkdir()
        rig = Rig(folder, scope=scope)
        rig.observation = test_service.observation(task("Water the seedlings", TODAY - DAY))
        made.append(rig)
        return rig

    yield build
    for rig in made:
        await asyncio.wait_for(rig.engine.stop(), HANG_GUARD_S)


async def picture_after_a_cycle(rig: Rig) -> dict[str, Any]:
    await rig.engine.recheck()
    return (await rig.service.page())["picture"]


async def test_the_page_has_no_picture_before_a_cycle_ran(rigged: Rigged) -> None:
    rig = rigged(failed_chat(CHAT))

    picture = (await rig.service.page())["picture"]

    assert (picture["state"], picture["at"], picture["lines"]) == ("none", "", [])
    assert picture["counts"] == ZEROS and picture["chats"] is True


async def test_a_cycles_picture_shows_on_the_page(rigged: Rigged) -> None:
    rig = rigged(failed_chat(CHAT))

    picture = await picture_after_a_cycle(rig)

    assert (picture["state"], picture["chats"]) == ("seen", True)
    assert picture["at"] == stamp(rig.clock.wall())
    assert picture["counts"] == {**ZEROS, "chats": 1, "tasks": 1}
    assert [(line["kind"], line["key"], line["flag"]) for line in picture["lines"]] == [
        ("chat", CHAT, "failed"),
        ("task", "10-projects/plan/tasks.md:1", "overdue"),
    ]
    chat, overdue = picture["lines"]
    assert (chat["state"], chat["title"], chat["source"]) == ("failed", "", "chat watch")
    assert chat["action"]["type"] == "open_chat" and chat["action"]["session_id"] == CHAT
    assert (overdue["title"], overdue["source"]) == ("Water the seedlings", "vault tasks")
    assert overdue["action"]["workspace_id"] == SCOPE


async def test_another_workspaces_picture_is_none(rigged: Rigged) -> None:
    rig = rigged(failed_chat(CHAT), scope=OTHER_SCOPE)  # the cycle's observation is SCOPE's

    picture = await picture_after_a_cycle(rig)

    assert rig.engine.picture is not None and rig.engine.picture.scope == SCOPE
    assert (picture["state"], picture["at"], picture["lines"]) == ("none", "", [])
    assert picture["counts"] == ZEROS


async def test_the_picture_is_off_while_decision_is_off(rigged: Rigged) -> None:
    rig = rigged(failed_chat(CHAT))
    assert (await picture_after_a_cycle(rig))["state"] == "seen"

    rig.values["decision.enabled"] = False
    rig.values["decision.watch.chats"] = False
    picture = (await rig.service.page())["picture"]

    assert (picture["state"], picture["at"], picture["lines"]) == ("off", "", [])
    assert picture["counts"] == ZEROS and picture["chats"] is False


async def test_the_page_reads_the_picture_on_the_event_loop(
    rigged: Rigged, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = rigged(failed_chat(CHAT))
    await rig.engine.recheck()
    kept = rig.engine.picture
    read_on: list[int] = []

    def picture(self: object) -> Picture | None:
        read_on.append(threading.get_ident())
        return kept

    monkeypatch.setattr(type(rig.engine), "picture", property(picture))

    assert (await rig.service.page())["picture"]["state"] == "seen"

    assert read_on == [threading.get_ident()]
