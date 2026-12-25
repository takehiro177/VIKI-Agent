"""The engine's picture step over a real store and the real cycle, on a fake clock and a fake chat
watch: the picture on the observation `detect` reads and kept as `engine.picture`, the chats a
mission names and VIKI's own chat left out, when each chat was last opened (`seen_at`) and the
one open now, a raising worktree read leaving the cycle's items as they were, no git process
started by a pass with no reason to read a tree over a real `WorktreeService.views` and
`CodeHealth`, no `gh` run while the pull-request switch is off, a turned chat's tree read once
and its reading hidden while Chats and runs is off, card questions and pull-request titles kept
out of the model's requests and the logs, `stop` closing the sight, the Kanban, tasks and
approvals switches reaching the picture, a picture with no chat watch, and the watch's `waking`
following Chats and runs, false while Decision is off."""

from __future__ import annotations

import asyncio
import logging
import threading
from collections.abc import AsyncIterator, Callable, Mapping, Sequence
from dataclasses import replace
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from tests.decision_loop.test_engine import (
    HANG_GUARD_S,
    JST,
    KEY,
    LOGGER,
    PREPARE,
    SCOPE,
    TODAY,
    Rig,
    observation,
    task,
    tasks,
)
from tests.workspace_code.test_worktree_home import OWNER, _home, _insert, needs_git
from tests.workspace_code.test_worktrees import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
)
from viki_agent import winproc
from viki_agent.automation.kanban import Card, KanbanRead
from viki_agent.code.code_health import CodeHealth
from viki_agent.code.issues import GhCli
from viki_agent.code.pulls import Check, ProjectRow, Pull, PullReader, PullStatus
from viki_agent.decision_loop import detectors, idea_runs, ideas
from viki_agent.decision_loop.card_reads import CardReads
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
from viki_agent.decision_loop.picture import (
    BEHIND_LIMIT,
    ChatFacts,
    Health,
    Picture,
    Readings,
    TerminalFacts,
    Tree,
    WorktreeLinks,
    build_picture,
    links_of,
)
from viki_agent.decision_loop.sight import Sight

USER = "00000000-0000-4000-8000-0000000000c1"
MISSION = "00000000-0000-4000-8000-0000000000c2"
LAUNCHER = "00000000-0000-4000-8000-0000000000c3"
SEEN = "00000000-0000-4000-8000-0000000000c4"
LATE = "00000000-0000-4000-8000-0000000000c5"
NOW = "00000000-0000-4000-8000-0000000000c6"
STAMP = "2026-10-21T09:00:00.000Z"
TREE = "00000000-0000-4000-8000-0000000000e1"
FOLDER = "00000000-0000-4000-8000-0000000000e2"
# OWNER's chat is tied to the ready worktree proof-1 (TREE) of the code folder FOLDER.
LINKS = WorktreeLinks(
    1, {OWNER: "proof-1"}, (Tree(TREE, FOLDER, "proof-1", "ready"),), {OWNER: TREE}
)
CARD = Card("kanban/card-a.md", "Card a", "review", (), datetime(2026, 10, 21, 8, 0, tzinfo=JST))
# Untrusted text: a card question and a pull request's title carry it.
MARKER = "zq-untrusted-7f3a"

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
    """`Rig` whose engine is given a chat watch, a worktree read and a sight, and whose `detect`
    keeps every observation it is given in `seen`."""

    chats: FakeChats | None = None
    worktrees: Callable[[], WorktreeLinks] | None = None
    sight: Sight | None = None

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
            sight=self.sight,
        )

    def rebuild(
        self,
        chats: FakeChats | None,
        worktrees: Callable[[], WorktreeLinks] | None = None,
        sight: Sight | None = None,
    ) -> None:
        self.chats, self.worktrees, self.sight = chats, worktrees, sight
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


def test_clock_drift_keeps_ideas_and_tried_lines_across_fifty_passes() -> None:
    from tests.decision_loop.test_engine_ideas import _never, reply

    now = datetime(2026, 10, 21, 9, 0, tzinfo=JST)
    mono = 10_000.0
    began = 1_000.0
    readings = Readings(
        health={TREE: Health(FOLDER, 1, 0, None, began)},
        terminals=(TerminalFacts(USER, FOLDER, TREE, "Shell", "waiting", began),),
        terminal_count=1,
    )

    def picture(milliseconds: int) -> Picture:
        return build_picture(
            scope=SCOPE,
            wall=now + timedelta(milliseconds=milliseconds),
            mono=mono,
            today=TODAY,
            chats=(chat(USER, began),),
            opened_at=lambda _: None,
            focused_chat=None,
            own=frozenset(),
            watch_chats=True,
            watch_kanban=False,
            watch_tasks=False,
            watch_approvals=False,
            obs=observation(),
            links=LINKS,
            readings=readings,
        )

    first = picture(0)
    digest = ideas.build_digest(first, (), (), _never, now)
    assert {line.kind for line in digest.ids.values()} == {"chat", "terminal", "worktree"}
    found = [
        idea
        for target in digest.ids
        for idea in ideas.parse_reply(reply(target, f"F{target[1:]}.1"), digest)[0]
    ]
    assert len(found) == 3
    tried = [idea_runs.tried_hash(line) for line in first.lines]
    lost = changed = 0
    for milliseconds in range(1, 51):
        later = picture(milliseconds)
        lost += 3 - len(ideas.idea_candidates(found, later, SCOPE, now))
        changed += int([idea_runs.tried_hash(line) for line in later.lines] != tried)
    assert (lost, changed) == (0, 0)


async def test_a_kept_chat_idea_is_listed_after_the_clocks_drift(tmp_path: Path) -> None:
    from tests.decision_loop.test_engine_ideas import FakeIdeas, IdeaRig, _never, open_types, reply

    rig = IdeaRig(tmp_path)
    rig.clock.advance(3 * 3600)
    rig.keys.save(KEY)
    rig.model.answers = dict(PREPARE)
    host = rig.ideas = FakeIdeas()
    rig.rebuild(FakeChats(chat(USER, rig.clock.monotonic() - 40 * 60)))
    try:
        await rig.engine.recheck()
        _, inputs, now = host.considered[-1]
        digest = ideas.build_digest(inputs.picture, inputs.served, inputs.open_types, _never, now)
        ((target, _),) = digest.ids.items()
        found, dropped = ideas.parse_reply(reply(target, f"F{target[1:]}.1"), digest)
        assert not dropped
        host.ideas = list(found)
        rig.clock.advance(60)
        rig.clock.advance(0.000001, monotonic=False)
        await rig.engine.recheck()
        assert open_types(rig) == ["act_idea"]
    finally:
        await asyncio.wait_for(rig.engine.stop(), HANG_GUARD_S)


async def test_tried_time_stays_put_across_a_second_boundary_until_a_clock_jump(
    rig: PictureRig, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig.observation = observation()
    rig.rebuild(FakeChats(chat(USER, rig.clock.monotonic() - 10.001)))
    step = rig.engine._sight.step

    def slow_step(**kwargs: Any) -> Readings:
        rig.clock.advance(1.5)
        return step(**kwargs)

    monkeypatch.setattr(rig.engine._sight, "step", slow_step)
    started = rig.clock.wall() - timedelta(seconds=11)
    await rig.engine.recheck()
    (line,) = rig.picture().lines
    assert line.since == started
    rig.clock.advance(0.002, monotonic=False)
    await rig.engine.recheck()
    (later,) = rig.picture().lines
    assert rig.picture().at == rig.clock.wall()
    assert idea_runs.tried_hash(line) == idea_runs.tried_hash(later)
    rig.clock.advance(5, monotonic=False)
    await rig.engine.recheck()
    (shifted,) = rig.picture().lines
    assert shifted.since == started + timedelta(seconds=6)
    assert idea_runs.tried_hash(shifted) != idea_runs.tried_hash(line)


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
        "terminals": 0,
        "worktrees": 0,
        "pulls": 0,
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


def refuse(started: list[str], name: str) -> Callable[..., Any]:
    """Stands in for `winproc.<name>`: records the start in `started` and refuses it."""

    def refused(*args: object, **kwargs: object) -> Any:
        started.append(name)
        raise AssertionError(f"winproc.{name} started a process")

    return refused


class FakeHealth:
    """`CodeHealth.read` that answers the asked tree `BEHIND_LIMIT` commits behind, and nothing
    else, and records each read in `calls`."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, str]] = []

    def __call__(self, workspace_id: str, worktree_id: str) -> Mapping[str, Any]:
        self.calls.append((workspace_id, worktree_id))
        row = {
            "worktree_id": worktree_id,
            "changes": 0,
            "conflicts": 0,
            "base_behind": BEHIND_LIMIT,
        }
        return {"worktrees": [row]}


@needs_git
@pytest.mark.parametrize(
    ("session_id", "watch_chats"),
    [(USER, True), (OWNER, False)],
    ids=["unlinked_chat", "chats_and_runs_off"],
)
async def test_a_pass_with_no_reason_starts_no_git_process(
    rig: PictureRig,
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    session_id: str,
    watch_chats: bool,
) -> None:
    """No reason to read the tree: USER's chat is tied to none, and OWNER's chat, tied to it, is
    not kept while Chats and runs is off."""
    (tmp_path / "code").mkdir()
    home = _home(tmp_path / "code")
    _insert(home, "proof-1")  # a chat's worktree, owned by OWNER's session
    started: list[str] = []
    for name in ("git", "run", "spawn"):
        monkeypatch.setattr(winproc, name, refuse(started, name))
    rig.values["decision.watch.chats"] = watch_chats
    sight = Sight(health=CodeHealth(home.rig.store, home.rig.git).read)
    rig.rebuild(
        FakeChats(chat(session_id)), lambda: links_of(home.rig.service.views()[0], ()), sight
    )

    await rig.engine.recheck()
    await sight.settle()

    assert started == []
    assert rig.picture().counts["worktrees"] == 1


@needs_git
async def test_gh_never_runs_while_the_pull_switch_is_off(rig: PictureRig, tmp_path: Path) -> None:
    (tmp_path / "code").mkdir()
    home = _home(tmp_path / "code")
    _insert(home, "proof-1")
    ran: list[str] = []
    environ = {"PATH": str(tmp_path / "empty")}
    gh = GhCli(home.rig.store, home.rig.git, environ=environ, run=refuse(ran, "run"))
    reader = PullReader(gh)
    asked: list[str] = []

    def project(workspace_id: str) -> Sequence[ProjectRow]:
        asked.append(workspace_id)
        return reader.project(workspace_id)

    health = FakeHealth()
    sight = Sight(health=health, pulls=project)
    rig.rebuild(FakeChats(chat(OWNER)), lambda: links_of(home.rig.service.views()[0], ()), sight)

    for _ in range(2):
        await rig.engine.recheck()
        await sight.settle()

    assert len(health.calls) == 1  # OWNER's turned chat was a reason to read git
    assert (asked, ran) == ([], [])
    assert rig.picture().counts["pulls"] == 0

    rig.values["decision.watch.pulls"] = True  # the switch is what held the read back
    await rig.engine.recheck()
    await sight.settle()
    assert asked == [home.rig.workspace_id]


async def read_tree(rig: PictureRig) -> FakeHealth:
    """Two passes over OWNER's chat, whose turn ended before the first: the first starts the
    read of its tree, the second keeps the reading."""
    health = FakeHealth()
    sight = Sight(health=health)
    rig.rebuild(FakeChats(chat(OWNER)), lambda: LINKS, sight)
    for _ in range(2):
        await rig.engine.recheck()
        await sight.settle()
    return health


async def test_a_turned_chat_reads_its_tree_once(rig: PictureRig) -> None:
    health = await read_tree(rig)

    assert health.calls == [(FOLDER, TREE)]  # the second pass: the turn ended before the read
    picture = rig.picture()
    assert ("worktree", TREE, "behind") in flagged(picture)
    assert [(line.key, line.worktree) for line in picture.lines if line.kind == "chat"] == [
        (OWNER, "proof-1")
    ]


async def test_a_kept_git_reading_shows_nothing_while_chats_and_runs_is_off(
    rig: PictureRig,
) -> None:
    health = await read_tree(rig)
    assert ("worktree", TREE, "behind") in flagged(rig.picture())

    rig.values["decision.watch.chats"] = False
    await rig.engine.recheck()

    assert [line for line in rig.picture().lines if line.kind == "worktree"] == []
    assert health.calls == [(FOLDER, TREE)]


async def test_untrusted_text_never_reaches_the_model_or_logs(
    rig: PictureRig, caplog: pytest.LogCaptureFixture
) -> None:
    sources: list[tuple[str, str]] = []

    def note_source(scope: str, ref: str) -> str:
        sources.append((scope, ref))
        return f"## Needs you\n{MARKER} which way?\n"

    failed = Check("ci", None, "COMPLETED", "FAILURE", None)
    pull = Pull(7, MARKER, "", "OPEN", False, None, "proof-1", "0" * 40, None, (failed,))

    def pulls(workspace_id: str) -> Sequence[ProjectRow]:
        return (ProjectRow(TREE, PullStatus(pull, (), True, None), None),)

    sight = Sight(pulls=pulls, cards=CardReads(note_source))
    rig.keys.save(KEY)  # the cycle asks the model
    rig.values["decision.watch.pulls"] = True
    # a blocked card shows its question (a card in review shows the verifier's verdict instead)
    blocked = replace(CARD, status="blocked")
    rig.observation = replace(rig.observation, kanban=KanbanRead((blocked,), (), True))
    rig.rebuild(FakeChats(), lambda: LINKS, sight)

    with caplog.at_level(logging.DEBUG):
        await rig.engine.recheck()
        # the card was found due, read and kept within that one pass, for its scope
        assert sources == [(SCOPE, CARD.ref)]
        cards = [(line.flag, line.detail) for line in rig.picture().lines if line.kind == "card"]
        await sight.settle()
        await rig.engine.recheck()  # keeps the pull read the first pass started

    assert cards == [("question", f"{MARKER} which way?")]
    pulled = [(line.flag, line.title) for line in rig.picture().lines if line.kind == "pull"]
    assert pulled == [("checks_failed", MARKER)]
    assert rig.model.requests != []
    assert not any(MARKER in repr(request) for request in rig.model.requests)
    assert MARKER not in caplog.text


async def test_stop_closes_the_sight(rig: PictureRig) -> None:
    held: list[asyncio.Future[Any]] = []

    def hold[T](work: Callable[[], T]) -> asyncio.Future[T]:
        future: asyncio.Future[T] = asyncio.get_running_loop().create_future()
        held.append(future)
        return future

    sight = Sight(health=FakeHealth(), start=hold)
    rig.rebuild(FakeChats(chat(OWNER)), lambda: LINKS, sight)
    await rig.engine.recheck()
    assert len(held) == 1  # the turned chat's read, still in flight

    await rig.engine.stop()

    assert held[0].cancelled()
    mono = rig.clock.monotonic()
    sight.step(
        mono=mono,
        chats=[chat(OWNER, ended=mono)],
        links=LINKS,
        pulls_on=False,
        terminals_on=False,
        cards={},
    )
    assert len(held) == 1  # a reason, but no start after `stop`


# Each switch's count and line kind (approvals have a count only).
PARTS: Mapping[str, tuple[str, str | None]] = {
    "decision.watch.kanban": ("cards", "card"),
    "decision.watch.tasks": ("tasks", "task"),
    "decision.watch.approvals": ("approvals", None),
}


@pytest.mark.parametrize("key", list(PARTS), ids=["kanban", "tasks", "approvals"])
async def test_each_watch_switch_reaches_the_picture(rig: PictureRig, key: str) -> None:
    late = task("Task late", due=TODAY - timedelta(days=1))
    rig.observation = replace(
        observation(late), approvals=({"attention": True},), kanban=KanbanRead((CARD,), (), True)
    )
    rig.values[key] = False

    await rig.engine.recheck()

    picture = rig.picture()
    kinds = {line.kind for line in picture.lines}
    for other, (count, kind) in PARTS.items():
        off = other == key
        assert picture.counts[count] == (0 if off else 1), other
        assert kind is None or (kind in kinds) is not off, other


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
