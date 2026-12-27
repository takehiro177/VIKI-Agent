"""Ideas and the overlap rule through the engine's real pass, over a real store, agenda, cycle and
detectors on a fake clock, a fake chat watch and a fake idea host: the overlap rule leaves one item
for slice 4's two documented duplicates (O1, O2) and two for a seat's working item beside Chat
stalled; an idea the host keeps is listed, capped at a badge with no work, survives the next pass,
gives way to an action that fits, and goes once its line clears; and the host is handed the pass's
picture, what it listed and the types it left open."""

from __future__ import annotations

import asyncio
import json
import threading
from collections.abc import AsyncIterator, Sequence
from dataclasses import replace
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from tests.decision_loop.test_engine import (
    HANG_GUARD_S,
    JST,
    KEY,
    PREPARE,
    SCOPE,
    TODAY,
    WALL,
    drafting,
    observation,
    task,
)
from tests.decision_loop.test_engine_picture import (
    CARD,
    FOLDER,
    Detect,
    FakeChats,
    PictureRig,
    chat,
)
from viki_agent.automation.kanban import KanbanRead
from viki_agent.decision_loop import detectors, ideas, words
from viki_agent.decision_loop.card_reads import CardReads
from viki_agent.decision_loop.contracts import (
    Candidate,
    CheckFolder,
    CheckLook,
    DecisionNote,
    DecisionNotes,
    DecisionSettings,
    MissionRecord,
)
from viki_agent.decision_loop.detectors import Observation, seat_candidates
from viki_agent.decision_loop.engine import DecisionLoopEngine, IdeaInputs
from viki_agent.decision_loop.ideas import Idea
from viki_agent.decision_loop.key_store import DecisionKeyStore
from viki_agent.decision_loop.picture import ChatFacts, Picture
from viki_agent.decision_loop.seats import SeatPlan, SeatReport, SeatWorking
from viki_agent.decision_loop.sight import Sight

CHAT = "00000000-0000-4000-8000-0000000000f1"
ROUTINE = "00000000-0000-4000-8000-0000000000f2"
ATTEMPT = "00000000-0000-4000-8000-0000000000f3"
HOUR = 3600.0
NOTE = "Open it and read the error first."


class FakeIdeas:
    """`IdeaHost` in memory: `kept` answers `ideas` and records each picture it was given;
    `consider` records each pass's inputs."""

    def __init__(self) -> None:
        self.ideas: list[Idea] = []
        self.kept_for: list[tuple[str, Picture]] = []
        self.considered: list[tuple[str, IdeaInputs, datetime]] = []

    def kept(self, scope: str, picture: Picture, now: datetime) -> Sequence[Idea]:
        self.kept_for.append((scope, picture))
        return list(self.ideas)

    def consider(
        self,
        scope: str,
        inputs: IdeaInputs,
        now: datetime,
        *,
        held: Any = None,
        day: str | None = None,
    ) -> None:
        self.considered.append((scope, inputs, now))


class IdeaRig(PictureRig):
    """`PictureRig` whose engine is given an idea host (`ideas`), and whose `detect` adds the
    candidates in `extra` after the real detectors' own."""

    ideas: FakeIdeas | None = None
    extra: tuple[Candidate, ...] = ()

    def build(
        self, keys: DecisionKeyStore, detect: Detect = detectors.detect
    ) -> DecisionLoopEngine:
        self.seen: list[Observation] = []

        def plus(
            obs: Observation,
            settings: DecisionSettings,
            missions: Sequence[MissionRecord],
            now: datetime,
        ) -> Sequence[Candidate]:
            self.seen.append(obs)
            return [*detect(obs, settings, missions, now), *self.extra]

        return DecisionLoopEngine(
            self.store,
            self.agenda,
            keys,
            self.model,
            self.missions,
            self.presence,
            self.settings,
            self.gather,
            plus,
            clock=self.clock,
            attended=lambda: self.attended,
            zone=JST,
            plan_reading=lambda *_: self.reading,
            seats=self.seats,
            chats=self.chats,
            sight=self.sight,
            ideas=self.ideas,
        )


@pytest.fixture
async def rig(tmp_path: Path) -> AsyncIterator[IdeaRig]:
    folder = tmp_path / "loop"
    folder.mkdir()
    rig = IdeaRig(folder)
    rig.observation = observation()
    rig.clock.advance(3 * HOUR)  # room for chats that went quiet hours ago
    yield rig
    await asyncio.wait_for(rig.engine.stop(), HANG_GUARD_S)


def open_types(rig: IdeaRig) -> list[str]:
    return sorted(row["candidate"] for row in rig.rows("decision_items") if row["state"] == "open")


def state_of(rig: IdeaRig, key: str) -> str | None:
    item = rig.agenda.item(SCOPE, key)
    return None if item is None else item.state


def seats(plan: SeatPlan) -> tuple[Candidate, ...]:
    return tuple(seat_candidates(plan, SCOPE, TODAY.isoformat()))


def nearly_full(old: float) -> ChatFacts:
    return replace(chat(CHAT, old, "ready"), context_percent=90)


def stalled(old: float) -> ChatFacts:
    return replace(chat(CHAT, old, "working"), turn_since=old - 60.0)


@pytest.mark.parametrize(
    ("case", "expected"),
    [
        pytest.param("o1", ["context_handoff"], id="o1-handoff-and-context-action"),
        pytest.param("o2", ["seat_report"], id="o2-failed-report-and-failed-action"),
        pytest.param("seat", ["act_chat_stalled", "seat_working"], id="working-seat-and-stalled"),
    ],
)
async def test_overlap_through_a_pass(rig: IdeaRig, case: str, expected: list[str]) -> None:
    old = rig.clock.monotonic() - 2 * HOUR
    if case == "o1":  # the chat in view at 90 % and quiet two hours: offer and action both apply
        rig.observation = drafting(90, None, chat=CHAT)
        facts = nearly_full(old)
    elif case == "o2":  # a seat run that failed two hours ago and was left unopened
        facts = chat(CHAT, old, "failed")
        rig.extra = seats(SeatPlan(reports=(SeatReport(ROUTINE, "Bot", ATTEMPT, CHAT, "failed"),)))
    else:  # a seat's run whose turn has been quiet two hours: a different fact from working
        facts = stalled(old)
        rig.extra = seats(SeatPlan(working=(SeatWorking(ROUTINE, "Bot", ATTEMPT, CHAT),)))
    rig.rebuild(FakeChats(facts))

    await rig.engine.recheck()

    assert open_types(rig) == expected


async def test_a_muted_report_does_not_hide_chat_failed(rig: IdeaRig) -> None:
    facts = chat(CHAT, rig.clock.monotonic() - 2 * HOUR, "failed")
    rig.extra = seats(SeatPlan(reports=(SeatReport(ROUTINE, "Bot", ATTEMPT, CHAT, "failed"),)))
    rig.rebuild(FakeChats(facts))
    await rig.engine.recheck()
    assert open_types(rig) == ["seat_report"]
    (row,) = rig.rows("decision_items")
    item = rig.agenda.item(SCOPE, row["item_key"])
    assert item is not None
    rig.store.feedback(
        SCOPE,
        episode_id=item.episode_id,
        value="mute",
        reason=None,
        source="launcher",
        now=rig.clock.wall(),
    )

    # The muted report is kept silent, so it no longer hides the action.
    rig.clock.advance(60.0)
    await rig.engine.recheck()
    assert open_types(rig) == ["act_chat_failed", "seat_report"]
    levels = {
        one["candidate"]: getattr(rig.agenda.item(SCOPE, one["item_key"]), "level", None)
        for one in rig.rows("decision_items")
    }
    assert levels["seat_report"] == "silent"
    assert levels["act_chat_failed"] not in (None, "silent")


async def test_a_card_item_serves_its_question_until_muted(rig: IdeaRig) -> None:
    rig.keys.save(KEY)
    host = rig.ideas = FakeIdeas()
    blocked = replace(CARD, status="blocked")
    rig.observation = replace(rig.observation, kanban=KanbanRead((blocked,), (), True))
    question = "Which database should the card use?"
    sight = Sight(cards=CardReads(lambda _s, _r: f"## Needs you\n{question}\n"))
    rig.rebuild(FakeChats(), sight=sight)

    await rig.engine.recheck()
    assert open_types(rig) == ["card_needs_you"]
    _, inputs, now = host.considered[-1]
    digest = ideas.build_digest(inputs.picture, inputs.served, inputs.open_types, _never, now)
    assert digest.ids == {}
    assert digest.excerpts == ()

    rig.store.mute(SCOPE, "card_needs_you", rig.clock.wall())
    rig.clock.advance(60.0)
    await rig.engine.recheck()
    _, inputs, now = host.considered[-1]
    digest = ideas.build_digest(inputs.picture, inputs.served, inputs.open_types, _never, now)
    assert [(line.kind, line.key) for line in digest.ids.values()] == [("card", blocked.ref)]
    assert digest.excerpts == (question,)


async def test_a_task_and_a_failed_check_serve_their_picture_lines(rig: IdeaRig) -> None:
    host = rig.ideas = FakeIdeas()
    overdue = replace(task("Renew", TODAY - timedelta(days=1)), line=7)
    folder = CheckFolder(FOLDER, "Project", "a" * 40, "waiting", ("unit",))
    rig.observation = replace(observation(), checks=CheckLook((folder,)))
    rig.rebuild(FakeChats())
    await rig.engine.recheck()
    assert open_types(rig) == ["commit_checks"]

    rig.clock.advance(60.0)
    failed = replace(folder, phase="failed", pending=())
    rig.observation = replace(observation(overdue), checks=CheckLook((failed,)))
    await rig.engine.recheck()
    assert {"tasks_due", "commit_checks"} <= set(open_types(rig))
    _, inputs, now = host.considered[-1]
    assert {line.kind for line in inputs.picture.lines} == {"task", "check"}
    # These lines normally have no start time. Age them so overlap alone decides eligibility.
    lines = tuple(replace(line, since=now - timedelta(hours=1)) for line in inputs.picture.lines)
    picture = replace(inputs.picture, lines=lines)
    assert len(ideas.build_digest(picture, (), inputs.open_types, _never, now).ids) == 2
    assert not ideas.build_digest(picture, inputs.served, inputs.open_types, _never, now).ids


async def test_an_idea_run_is_not_told_that_a_decision_waits(rig: IdeaRig) -> None:
    """Its message leaves this computer, and no request mentions a decision that waits."""
    host = rig.ideas = FakeIdeas()
    note = DecisionNote("decisions/Tea first.md", "proposed", None, WALL - timedelta(days=2))
    rig.observation = replace(rig.observation, read_decisions=lambda: DecisionNotes((note,)))
    rig.rebuild(FakeChats(chat(CHAT, rig.clock.monotonic() - 40 * 60.0, "failed")))
    await rig.engine.recheck()
    assert "decision_notes" in open_types(rig)
    _, inputs, now = host.considered[-1]
    digest = ideas.build_digest(inputs.picture, inputs.served, inputs.open_types, _never, now)
    assert digest.ids  # the failed chat: a run would start with this message
    assert words.type_words("decision_notes") not in digest.text


async def test_a_halted_pass_hands_the_host_nothing(
    rig: IdeaRig, monkeypatch: pytest.MonkeyPatch
) -> None:
    host = rig.ideas = FakeIdeas()
    rig.rebuild(FakeChats(chat(CHAT, rig.clock.monotonic() - 40 * 60.0, "failed")))
    await rig.engine.recheck()
    assert len(host.considered) == 1

    # The next pass is halted while it prunes, after its cycle: it returns without raising.
    pruning, release = threading.Event(), threading.Event()
    prune = rig.agenda.prune

    def slow_prune(scope: str, now: datetime) -> tuple[int, int]:
        pruning.set()
        release.wait(HANG_GUARD_S)
        return prune(scope, now)

    monkeypatch.setattr(rig.agenda, "prune", slow_prune)
    rig.clock.advance(60.0)
    recheck = asyncio.ensure_future(rig.engine.recheck())
    async with asyncio.timeout(HANG_GUARD_S):
        while not pruning.is_set():
            await asyncio.sleep(0)
    work = asyncio.ensure_future(rig.engine.between_cycles(lambda: None))
    await asyncio.sleep(0)  # between_cycles halts the pass before its first await
    release.set()
    await asyncio.wait_for(asyncio.gather(recheck, work), HANG_GUARD_S)
    assert len(host.considered) == 1


def reply(target: str, fact: str) -> str:
    return json.dumps(
        {
            "ideas": [
                {"target": target, "steps": ["open"], "draft": None, "facts": [fact], "note": NOTE}
            ]
        }
    )


async def test_an_idea_survives_the_next_pass_and_goes_when_its_line_clears(rig: IdeaRig) -> None:
    rig.keys.save(KEY)
    rig.model.answers = dict(PREPARE)  # strong answers that want work: an idea still takes none
    host = rig.ideas = FakeIdeas()
    ended = rig.clock.monotonic() - 40 * 60.0  # failed 40 minutes ago: no action fits it yet
    chats = FakeChats(chat(CHAT, ended, "failed"))
    rig.rebuild(chats)

    # Pass 1: nothing fits the failed chat, so the host is handed it; a digest of those inputs
    # lists it as unserved, and the run's reply becomes the idea the host keeps.
    await rig.engine.recheck()
    assert open_types(rig) == []
    scope, inputs, now = host.considered[-1]
    assert (scope, inputs.picture) == (SCOPE, rig.picture())
    digest = ideas.build_digest(inputs.picture, inputs.served, inputs.open_types, _never, now)
    ((target, line),) = digest.ids.items()
    assert (line.kind, line.key, line.flag) == ("chat", CHAT, "failed")
    found, dropped = ideas.parse_reply(reply(target, f"F{target[1:]}.1"), digest)
    assert not dropped
    host.ideas = list(found)

    # Pass 2: the idea is an item, worded by code, capped at a badge and with no work.
    rig.clock.advance(60.0)
    await rig.engine.recheck()
    assert open_types(rig) == ["act_idea"]
    (row,) = [one for one in rig.rows("decision_items") if one["candidate"] == "act_idea"]
    item = rig.agenda.item(SCOPE, row["item_key"])
    assert item is not None and item.body.title.startswith("Idea: ")
    assert (item.level, item.kind) == ("badge", "suggest")  # strong answers: capped, never louder
    assert rig.rows("decision_missions") == []
    # The idea serves its line: the host's next digest has nothing left to ask about.
    _, inputs, now = host.considered[-1]
    assert "act_idea" in inputs.open_types
    assert (
        ideas.build_digest(inputs.picture, inputs.served, inputs.open_types, _never, now).ids == {}
    )

    # Pass 3: the line still shows the same flag and since, so the same item stays open.
    rig.clock.advance(60.0)
    await rig.engine.recheck()
    assert open_types(rig) == ["act_idea"]
    assert state_of(rig, row["item_key"]) == "open"

    # Pass 4: the chat's line clears; the host still keeps the idea, but no item lists it.
    chats.chats = ()
    rig.clock.advance(60.0)
    await rig.engine.recheck()
    assert open_types(rig) == []
    assert state_of(rig, row["item_key"]) == "stale"
    assert host.ideas


async def test_an_action_that_comes_to_fit_takes_the_ideas_place(rig: IdeaRig) -> None:
    host = rig.ideas = FakeIdeas()
    ended = rig.clock.monotonic() - 40 * 60.0
    rig.rebuild(FakeChats(chat(CHAT, ended, "failed")))
    await rig.engine.recheck()
    _, inputs, now = host.considered[-1]
    digest = ideas.build_digest(inputs.picture, inputs.served, inputs.open_types, _never, now)
    host.ideas = list(ideas.parse_reply(reply("L1", "F1.1"), digest)[0])
    rig.clock.advance(60.0)
    await rig.engine.recheck()
    assert open_types(rig) == ["act_idea"]

    # An hour after the failure Chat failed applies to the same chat and fact: the action stays
    # and the idea is dropped, so the item closes.
    rig.clock.advance(HOUR)
    await rig.engine.recheck()
    assert open_types(rig) == ["act_chat_failed"]


async def test_without_an_idea_host_the_pass_lists_no_idea(rig: IdeaRig) -> None:
    old = rig.clock.monotonic() - 40 * 60.0
    rig.rebuild(FakeChats(chat(CHAT, old, "failed")))
    await rig.engine.recheck()
    assert [(line.key, line.flag) for line in rig.picture().lines] == [(CHAT, "failed")]
    assert open_types(rig) == []


def _never(line: object) -> bool:
    return False
