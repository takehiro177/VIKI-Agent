"""The engine's picture step over a real store and the real cycle, on a fake clock and a fake chat
watch: the picture on the observation `detect` reads and kept as `engine.picture`, the chats a
mission names and VIKI's own chat left out, when each chat was last opened (`seen_at`) and the
one open now, a raising worktree read leaving the cycle's items as they were, no process started
for the picture over a real `WorktreeService.views`, a picture with no chat watch, and the
watch's `waking` following Chats and runs, false while Decision is off."""

from __future__ import annotations

import asyncio
import logging
import threading
from collections.abc import AsyncIterator, Callable, Sequence
from datetime import datetime
from pathlib import Path
from typing import Any

import pytest

from tests.decision_loop.test_engine import (
    HANG_GUARD_S,
    JST,
    LOGGER,
    SCOPE,
    Rig,
    observation,
    tasks,
)
from tests.workspace_code.test_worktree_home import OWNER, _home, _insert, needs_git
from tests.workspace_code.test_worktrees import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
)
from viki_agent import winproc
from viki_agent.decision_loop import detectors
from viki_agent.decision_loop.contracts import (
    RECHECK_S,
    Candidate,
    DecisionSettings,
    MissionRecord,
    Presence,
    item_key,
)
from viki_agent.decision_loop.detectors import Observation
from viki_agent.decision_loop.engine import DecisionLoopEngine
from viki_agent.decision_loop.key_store import DecisionKeyStore
from viki_agent.decision_loop.picture import ChatFacts, Picture, WorktreeLinks, links_of

USER = "00000000-0000-4000-8000-0000000000c1"
MISSION = "00000000-0000-4000-8000-0000000000c2"
LAUNCHER = "00000000-0000-4000-8000-0000000000c3"
SEEN = "00000000-0000-4000-8000-0000000000c4"
LATE = "00000000-0000-4000-8000-0000000000c5"
NOW = "00000000-0000-4000-8000-0000000000c6"
STAMP = "2026-10-21T09:00:00.000Z"

Detect = Callable[
    [Observation, DecisionSettings, Sequence[MissionRecord], datetime], Sequence[Candidate]
]


class FakeChats:
    """`ChatSource` without a watch: `snapshot` answers `chats`; `waking` is what the engine set."""

    def __init__(self, *chats: ChatFacts) -> None:
        self.chats = chats
        self.waking = False

    def snapshot(self) -> tuple[ChatFacts, ...]:
        return self.chats


class PictureRig(Rig):
    """`Rig` whose engine is given a chat watch and a worktree read, and whose `detect` keeps
    every observation it is given in `seen`."""

    chats: FakeChats | None = None
    worktrees: Callable[[], WorktreeLinks] | None = None

    def build(
        self, keys: DecisionKeyStore, detect: Detect = detectors.detect
    ) -> DecisionLoopEngine:
        self.seen: list[Observation] = []

        def spy(
            obs: Observation,
            settings: DecisionSettings,
            missions: Sequence[MissionRecord],
            now: datetime,
        ) -> Sequence[Candidate]:
            self.seen.append(obs)
            return detect(obs, settings, missions, now)

        return DecisionLoopEngine(
            self.store,
            self.agenda,
            keys,
            self.model,
            self.missions,
            self.presence,
            self.settings,
            self.gather,
            spy,
            clock=self.clock,
            attended=lambda: self.attended,
            zone=JST,
            plan_reading=lambda: self.reading,
            seats=self.seats,
            chats=self.chats,
            worktrees=self.worktrees,
        )

    def rebuild(
        self, chats: FakeChats | None, worktrees: Callable[[], WorktreeLinks] | None = None
    ) -> None:
        self.chats, self.worktrees = chats, worktrees
        self.engine = self.build(self.keys)

    def picture(self) -> Picture:
        """The picture the last cycle's `detect` saw, which the engine also keeps."""
        picture = self.seen[-1].picture
        assert picture is not None and picture is self.engine.picture
        return picture


@pytest.fixture
async def rig(tmp_path: Path) -> AsyncIterator[PictureRig]:
    folder = tmp_path / "loop"
    folder.mkdir()
    rig = PictureRig(folder)
    rig.observation = observation(*tasks("a", "b"))
    yield rig
    await asyncio.wait_for(rig.engine.stop(), HANG_GUARD_S)


def chat(session_id: str, ended: float = 990.0, state: str = "failed") -> ChatFacts:
    """A chat whose last turn ended at monotonic `ended` in `state`, nothing else known."""
    return ChatFacts(
        session_id=session_id,
        read_only=False,
        state=state,
        card_kind=None,
        card_since=None,
        turn_since=None,
        turn_result="error" if state == "failed" else "success",
        turn_ended=ended,
        last_event=ended,
        context_percent=None,
        mode=None,
        model=None,
        closed=False,
        error=None,
    )


def flagged(picture: Picture) -> list[tuple[str, str, str]]:
    return [(line.kind, line.key, line.flag) for line in picture.lines]


def focused(chat_id: str) -> Presence:
    return Presence(
        focused=True,
        typing=False,
        away=False,
        chat_id=chat_id,
        chat_title=None,
        note_ref=None,
        launcher_open=False,
        page=None,
    )


def stored_items(rig: Rig) -> list[tuple[str, str, str]]:
    rows = rig.rows("decision_items")
    return sorted((row["item_key"], row["state"], row["level"]) for row in rows)


async def test_the_picture_is_on_the_observation_detect_reads(rig: PictureRig) -> None:
    # The owner had SEEN and LATE in focus at 1000 and has NOW in focus; SEEN ended before that
    # look, LATE after it, NOW after it too but it is in focus now.
    for chat_id in (SEEN, LATE, NOW):
        rig.presence.report("w1", focused(chat_id))
    rig.clock.advance(5.0)
    chats = (chat(USER), chat(SEEN), chat(LATE, ended=1002.0), chat(NOW, ended=1003.0))
    rig.rebuild(FakeChats(*chats))

    await rig.engine.recheck()

    picture = rig.picture()
    assert (picture.scope, picture.at, picture.chats) == (SCOPE, rig.clock.wall(), True)
    assert flagged(picture) == [("chat", USER, "failed"), ("chat", LATE, "failed")]
    assert dict(picture.counts) == {
        "chats": 4,
        "worktrees": 0,
        "cards": 0,
        "checks": 0,
        "approvals": 0,
        "tasks": 2,
    }


async def test_missions_stay_out(rig: PictureRig) -> None:
    with rig.state._connection(write=True) as connection:  # pyright: ignore[reportPrivateUsage]
        connection.execute(
            "INSERT INTO decision_missions (mission_id,scope,session_id,item_key,work,state,"
            "reason,body,created_at,updated_at,deadline_at,finished_at) "
            "VALUES (?,?,?,?,'prepare','done','',?,?,?,?,?)",
            ("00000000-0000-4000-8000-0000000000d1", SCOPE, MISSION, item_key("row", "1"))
            + (b"xx", STAMP, STAMP, STAMP, STAMP),
        )
    rig.values["decision.launcher_session"] = LAUNCHER
    rig.rebuild(FakeChats(chat(USER), chat(MISSION), chat(LAUNCHER)))

    await rig.engine.recheck()

    picture = rig.picture()
    assert flagged(picture) == [("chat", USER, "failed")]
    assert picture.counts["chats"] == 1
    among = rig.missions.missions_among([USER, MISSION, "not-an-id", LAUNCHER])
    assert among == frozenset({MISSION}) and rig.missions.missions_among([]) == frozenset()


async def test_a_raising_worktree_read_leaves_the_cycles_items_as_before(
    rig: PictureRig, tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    (tmp_path / "base").mkdir()
    base = Rig(tmp_path / "base")
    base.observation = rig.observation
    await base.engine.recheck()
    await base.engine.stop()

    def raising() -> WorktreeLinks:
        raise RuntimeError("worktree rows unreadable")

    rig.rebuild(FakeChats(chat(USER)), raising)
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        await rig.engine.recheck()

    assert rig.seen[-1].picture is None and rig.engine.picture is None
    assert [record.getMessage() for record in caplog.records if record.name == LOGGER] == [
        "decision picture failed: RuntimeError"
    ]
    assert stored_items(rig) == stored_items(base) != []


async def test_a_halt_during_the_pictures_worker_read_stops_the_cycle(rig: PictureRig) -> None:
    """A recheck past `RECHECK_S` abandons the picture's worker read, which a worker thread still
    holds: the cycle reaches no `detect` and writes no item, and the picture is not kept."""
    started, release = threading.Event(), threading.Event()

    def blocked() -> WorktreeLinks:
        started.set()
        release.wait(HANG_GUARD_S)
        return WorktreeLinks(0, {})

    rig.rebuild(FakeChats(chat(USER)), blocked)
    recheck = asyncio.ensure_future(rig.engine.recheck())
    try:
        async with asyncio.timeout(HANG_GUARD_S):  # a worker thread sets no `rig.changed`
            while not (started.is_set() and rig.clock.pending == 1):
                await asyncio.sleep(0)
        rig.clock.advance(RECHECK_S)
        await asyncio.wait_for(recheck, HANG_GUARD_S)
    finally:
        release.set()

    assert rig.seen == [] and rig.engine.picture is None
    assert rig.rows("decision_items") == []


@needs_git
async def test_the_picture_starts_no_process(
    rig: PictureRig, tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    (tmp_path / "code").mkdir()
    home = _home(tmp_path / "code")
    _insert(home, "proof-1")  # a chat's worktree, owned by OWNER's session
    started: list[str] = []

    def refuse(name: str) -> Callable[..., Any]:
        def refused(*args: object, **kwargs: object) -> Any:
            started.append(name)
            raise AssertionError(f"winproc.{name} started a process")

        return refused

    for name in ("git", "run", "spawn"):
        monkeypatch.setattr(winproc, name, refuse(name))
    rig.rebuild(FakeChats(chat(OWNER)), lambda: links_of(home.rig.service.views()[0], ()))

    await rig.engine.recheck()

    assert started == []
    picture = rig.picture()
    assert picture.counts["worktrees"] == 1
    assert [(line.key, line.worktree) for line in picture.lines if line.kind == "chat"] == [
        (OWNER, "proof-1")
    ]


async def test_without_a_chat_watch_the_picture_still_builds(rig: PictureRig) -> None:
    rig.rebuild(None)
    await rig.engine.recheck()
    picture = rig.picture()
    assert (picture.counts["chats"], picture.counts["tasks"]) == (0, 2)
    assert [line for line in picture.lines if line.kind == "chat"] == []


async def test_waking_follows_chats_and_runs_and_is_false_while_off(rig: PictureRig) -> None:
    chats = FakeChats(chat(USER))
    rig.rebuild(chats)

    await rig.engine.recheck()
    assert chats.waking is True and rig.picture().chats is True

    rig.values["decision.watch.chats"] = False
    await rig.engine.recheck()
    assert chats.waking is False
    assert rig.picture().chats is False and rig.picture().counts["chats"] == 0

    rig.values["decision.watch.chats"] = True
    await rig.engine.recheck()
    assert chats.waking is True

    rig.values["decision.enabled"] = False
    passes = len(rig.seen)
    await rig.engine.recheck()
    assert chats.waking is False and len(rig.seen) == passes  # off: no pass, and no wake

    rig.values["decision.enabled"] = True
    await rig.engine.recheck()
    rig.attended = False  # unattended reads as off too
    await rig.engine.recheck()
    assert chats.waking is False
