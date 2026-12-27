"""The idea run (`idea_runs.IdeaRuns`) against a fake session manager with scripted events: what it
launches, where it runs, what it keeps, what drops the reply, the store's "ideas" record and Stop
all. No real Claude run starts; every time is a parameter."""

from __future__ import annotations

import asyncio
import json
import logging
import re
import threading
from collections.abc import Awaitable, Callable
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any, cast

import pytest

from viki_agent.decision_loop import idea_runs, ideas
from viki_agent.decision_loop.contracts import ActionSpec, Candidate
from viki_agent.decision_loop.engine import IdeaHost, IdeaInputs
from viki_agent.decision_loop.idea_runs import IdeaRuns, read_record, tried_hash
from viki_agent.decision_loop.picture import Picture, PictureLine
from viki_agent.decision_loop.store import DecisionLoopStore
from viki_agent.state import AppState, Prefs

NOW = datetime(2026, 12, 11, 12, 0, tzinfo=UTC)
DAY = "2026-12-11"
SCOPE = "00000000-0000-4000-8000-0000000000a1"
OTHER = "00000000-0000-4000-8000-0000000000b2"
CHAT = "00000000-0000-4000-8000-0000000000c1"
CARD_REF = "kanban/Plan the garden.md"
CARD_TITLE = "Plan the garden"
QUESTION = "Which beds get the tomatoes this year?"
GUARD_S = 30.0
DONE = {"type": "turn.done", "data": {"status": "success"}}

Resolver = Callable[[str], Awaitable[Path | None]]


def chat_line(**changes: Any) -> PictureLine:
    base: dict[str, Any] = {
        "kind": "chat",
        "key": CHAT,
        "flag": "waiting",
        "title": "",
        "since": NOW - timedelta(hours=1),
        "source": "chat watch",
        "action": ActionSpec("open_chat", "Open chat", False, session_id=CHAT),
        "state": "needs",
    }
    base.update(changes)
    return PictureLine(**base)


def card_line() -> PictureLine:
    return PictureLine(
        "card",
        CARD_REF,
        "question",
        CARD_TITLE,
        NOW - timedelta(days=1),
        "kanban",
        ActionSpec("open_note", "Open note", False, workspace_id=SCOPE, ref=CARD_REF),
        detail=QUESTION,
        count=1,
        total=3,
    )


def inputs(*lines: PictureLine, scope: str = SCOPE) -> IdeaInputs:
    picture = Picture(scope, NOW, True, {}, lines or (chat_line(), card_line()))
    return IdeaInputs(picture, (), ())


def good_reply() -> str:
    one = {
        "target": "L1",
        "steps": ["open", "draft"],
        "draft": "status",
        "facts": ["F1.1"],
        "note": "It has waited an hour on one question.",
    }
    return json.dumps({"ideas": [one]})


def text(reply: str) -> dict[str, Any]:
    return {"type": "text.delta", "data": {"block_id": "b", "text": reply}}


class FakeSession:
    """Emits `events` as `send` hands off the turn; `hold` keeps the turn open until stopped."""

    def __init__(self, manager: FakeManager, session_id: str) -> None:
        self.manager, self.session_id = manager, session_id
        self.sent: list[str] = []
        self.denied = 0
        self.interrupted = 0
        self.subscriber: Callable[[dict[str, Any]], None] | None = None
        self.handed = asyncio.Event()

    def subscribe(self, subscriber: Callable[[dict[str, Any]], None]) -> Callable[[], None]:
        self.subscriber = subscriber
        return self._unsubscribe

    def _unsubscribe(self) -> None:
        self.subscriber = None

    async def send(self, text: str) -> bool:
        self.sent.append(text)
        resolver = self.manager.resolvers[self.session_id]
        cwd = await resolver(self.session_id)
        assert cwd is not None
        self.manager.cwd = cwd
        self.manager.listed = sorted(p.name for p in cwd.iterdir())
        if self.manager.leave_file:
            (cwd / "left.txt").write_text("a file the run left", encoding="utf-8")
        assert self.subscriber is not None
        for event in self.manager.events:
            self.subscriber(event)
        self.handed.set()
        return True

    def deny_pending(self) -> None:
        self.denied += 1

    async def interrupt(self) -> None:
        self.interrupted += 1


class FakeState:
    def __init__(self) -> None:
        self.remembered: dict[str, dict[str, Any]] = {}

    def remember(self, session_id: str, **changes: Any) -> None:
        self.remembered[session_id] = changes


class FakeManager:
    def __init__(self, events: list[dict[str, Any]]) -> None:
        self.events = events
        self.app_state = FakeState()
        self.created: list[tuple[str, dict[str, Any]]] = []
        self.resolvers: dict[str, Resolver] = {}
        self.sessions: dict[str, FakeSession] = {}
        self.closed: list[tuple[str, bool]] = []
        self.cwd: Path | None = None
        self.listed: list[str] | None = None
        self.leave_file = False
        self.during_close: Callable[[], None] | None = None
        self.made = asyncio.Event()

    def native_model(self) -> str | None:
        return "claude-native"

    def create(
        self, session_id: str, *, read_only_tools: bool, no_tools: bool, root_resolver: Resolver
    ) -> FakeSession:
        self.created.append(
            (session_id, {"read_only_tools": read_only_tools, "no_tools": no_tools})
        )
        self.resolvers[session_id] = root_resolver
        session = self.sessions[session_id] = FakeSession(self, session_id)
        self.made.set()
        return session

    async def close(self, session_id: str) -> None:
        self.closed.append((session_id, self.cwd is not None and self.cwd.is_dir()))
        if self.during_close is not None:
            self.during_close()

    @property
    def session(self) -> FakeSession:
        (only,) = self.sessions.values()
        return only


class Rig:
    def __init__(self, tmp_path: Path, events: list[dict[str, Any]], **options: Any) -> None:
        self.data = tmp_path / "data"
        self.data.mkdir()
        self.manager = FakeManager(events)
        self.store = DecisionLoopStore(AppState(tmp_path / "state.json", Prefs()).store)
        self.woken = 0
        self.runs = IdeaRuns(self.manager, self.store, self.data, wake=self._wake, **options)

    def _wake(self) -> None:
        self.woken += 1

    async def finished(self) -> None:
        task = self.runs._task
        assert task is not None
        async with asyncio.timeout(GUARD_S):
            await task

    def outcome(self) -> idea_runs.IdeaOutcome:
        found = self.runs.last(SCOPE)
        assert found is not None
        return found


async def run_once(rig: Rig, given: IdeaInputs | None = None) -> idea_runs.IdeaOutcome:
    rig.runs.consider(SCOPE, given or inputs(), NOW, day=DAY)
    await rig.finished()
    return rig.outcome()


def test_ideas_runs_is_an_idea_host(tmp_path: Path) -> None:
    rig = Rig(tmp_path, [])
    host: IdeaHost = rig.runs
    assert host is rig.runs


async def test_a_good_reply_keeps_its_ideas(tmp_path: Path) -> None:
    rig = Rig(tmp_path, [text(good_reply()), DONE])
    given = inputs()
    outcome = await run_once(rig, given)
    digest = ideas.build_digest(given.picture, (), (), lambda _: False, NOW)
    assert rig.manager.session.sent == [digest.text]
    assert outcome == idea_runs.IdeaOutcome(NOW, digest.text, "", 1, {})
    (kept,) = rig.runs.kept(SCOPE, given.picture, NOW)
    assert (kept.target, kept.key, kept.steps, kept.draft) == (
        "L1",
        CHAT,
        ("open", "draft"),
        "status",
    )
    assert rig.manager.session.interrupted == 0
    assert rig.woken == 1
    assert rig.runs.running is None


async def test_the_launch_has_no_tools_and_the_native_model_at_low_effort(tmp_path: Path) -> None:
    rig = Rig(tmp_path, [text(good_reply()), DONE])
    await run_once(rig)
    ((session_id, flags),) = rig.manager.created
    assert flags == {"read_only_tools": True, "no_tools": True}
    assert rig.manager.app_state.remembered == {
        session_id: {"model": "claude-native", "mode": "default", "effort": "low"}
    }
    assert rig.manager.closed == [(session_id, True)]  # closed while its folder still stood


async def test_the_cwd_is_a_new_empty_folder_removed_after_close(tmp_path: Path) -> None:
    rig = Rig(tmp_path, [text(good_reply()), DONE])
    await run_once(rig)
    ((session_id, _),) = rig.manager.created
    cwd = rig.data / "idea-runs" / session_id
    assert rig.manager.cwd == cwd
    assert rig.manager.listed == []
    assert not cwd.exists()
    assert (rig.data / "idea-runs").is_dir()


async def test_each_run_has_a_fresh_session_and_folder(tmp_path: Path) -> None:
    rig = Rig(tmp_path, [text(good_reply()), DONE])
    await run_once(rig)
    first = rig.manager.cwd
    rig.manager.sessions.clear()
    await run_once(rig, inputs(chat_line(since=NOW - timedelta(hours=2))))
    assert len({session_id for session_id, _ in rig.manager.created}) == 2
    assert rig.manager.cwd != first


async def test_a_folder_the_run_filled_is_left_and_logged_without_its_content(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    rig = Rig(tmp_path, [text(good_reply()), DONE])
    rig.manager.leave_file = True
    with caplog.at_level(logging.WARNING, logger=idea_runs.__name__):
        await run_once(rig)
    assert rig.manager.cwd is not None and rig.manager.cwd.is_dir()
    logged = " ".join(record.getMessage() for record in caplog.records)
    assert "left" in logged
    assert str(rig.data) not in logged and "left.txt" not in logged
    assert rig.manager.cwd.name not in logged


async def test_a_tool_started_drops_the_reply(tmp_path: Path) -> None:
    started = {"type": "tool.started", "data": {"tool_use_id": "t", "name": "Read"}}
    rig = Rig(tmp_path, [started, text(good_reply()), DONE])
    outcome = await run_once(rig)
    assert (outcome.reason, outcome.kept, outcome.dropped) == ("tool_used", 0, {})
    assert rig.manager.session.interrupted == 1
    assert rig.runs.kept(SCOPE, inputs().picture, NOW) == ()


@pytest.mark.parametrize("card", ["permission.requested", "question.asked"], ids=["perm", "ask"])
async def test_a_card_is_denied_and_drops_the_reply(tmp_path: Path, card: str) -> None:
    rig = Rig(tmp_path, [{"type": card, "data": {"tool_use_id": "t"}}, text(good_reply()), DONE])
    outcome = await run_once(rig)
    assert (outcome.reason, outcome.kept) == ("tool_used", 0)
    assert rig.manager.session.denied == 1
    assert rig.manager.session.interrupted == 1


async def test_the_deadline_drops_the_reply(tmp_path: Path) -> None:
    rig = Rig(tmp_path, [text(good_reply())], deadline_s=0.01)  # no turn.done
    outcome = await run_once(rig)
    assert (outcome.reason, outcome.kept) == ("deadline", 0)
    assert rig.manager.session.interrupted == 1
    assert rig.manager.cwd is not None and not rig.manager.cwd.exists()


@pytest.mark.parametrize("reason", ["deadline", "stopped"])
async def test_a_pending_send_is_cancelled_and_releases_the_slot(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, reason: str
) -> None:
    deadline_s = 0.01 if reason == "deadline" else idea_runs.DEADLINE_S
    rig = Rig(tmp_path, [text(good_reply()), DONE], deadline_s=deadline_s)
    send = FakeSession.send
    cancelled = asyncio.Event()

    async def pending(session: FakeSession, prompt: str) -> bool:
        await send(session, prompt)  # even an early reply cannot finish the send
        try:
            await asyncio.Event().wait()
        except asyncio.CancelledError:
            cancelled.set()
            raise
        return True

    async def interrupt(session: FakeSession) -> None:
        session.interrupted += 1
        raise OSError("session gone")

    with monkeypatch.context() as patch:
        patch.setattr(FakeSession, "send", pending)
        patch.setattr(FakeSession, "interrupt", interrupt)
        rig.runs.consider(SCOPE, inputs(), NOW, day=DAY)
        async with asyncio.timeout(GUARD_S):
            await rig.manager.made.wait()
            await rig.manager.session.handed.wait()
        if reason == "stopped":
            rig.runs.stop()
        await rig.finished()
    assert (rig.outcome().reason, rig.outcome().kept) == (reason, 0)
    assert cancelled.is_set()
    assert rig.manager.session.interrupted == 1
    assert rig.runs.running is None
    assert rig.manager.cwd is not None and not rig.manager.cwd.exists()

    rig.runs.consider(OTHER, inputs(scope=OTHER), NOW, day=DAY)
    assert rig.runs.running == OTHER
    await rig.finished()
    second = rig.runs.last(OTHER)
    assert second is not None and second.kept == 1


@pytest.mark.parametrize("reason", ["not_sent", "internal"])
async def test_a_send_refusal_or_failure_keeps_its_reason(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, reason: str
) -> None:
    rig = Rig(tmp_path, [])

    async def failed(_session: FakeSession, _prompt: str) -> bool:
        if reason == "internal":
            raise TimeoutError("driver timeout")
        return False

    monkeypatch.setattr(FakeSession, "send", failed)
    outcome = await run_once(rig)
    assert (outcome.reason, outcome.kept) == (reason, 0)
    assert rig.manager.session.interrupted == 0


def test_the_deadline_is_three_minutes() -> None:
    assert idea_runs.DEADLINE_S == 180.0


@pytest.mark.parametrize(
    ("reply", "dropped"),
    [
        pytest.param("Here are my ideas: none.", {"reply_not_json": 1}, id="prose"),
        pytest.param('{"ideas": [], "run": "shell"}', {"reply_shape": 1}, id="extra-key"),
        pytest.param(
            json.dumps(
                {
                    "ideas": [
                        json.loads(good_reply())["ideas"][0],
                        {
                            "target": "L9",
                            "steps": ["open"],
                            "draft": None,
                            "facts": ["F9.1"],
                            "note": "Read the vault.",
                        },
                    ]
                }
            ),
            {"unknown_target": 1},
            id="one-bad-idea",
        ),
    ],
)
async def test_a_bad_reply_is_dropped_and_counted_by_reason(
    tmp_path: Path, reply: str, dropped: dict[str, int]
) -> None:
    rig = Rig(tmp_path, [text(reply), DONE])
    outcome = await run_once(rig)
    assert outcome.reason == ""
    assert outcome.dropped == dropped
    assert outcome.kept == (1 if "unknown_target" in dropped else 0)


@pytest.mark.parametrize(
    ("status", "reason"), [("error", "error"), ("cancelled", "cancelled")], ids=["error", "cancel"]
)
async def test_a_turn_that_fails_keeps_nothing(tmp_path: Path, status: str, reason: str) -> None:
    rig = Rig(tmp_path, [text(good_reply()), {"type": "turn.done", "data": {"status": status}}])
    outcome = await run_once(rig)
    assert (outcome.reason, outcome.kept) == (reason, 0)


async def test_stop_ends_a_run_in_flight(tmp_path: Path) -> None:
    rig = Rig(tmp_path, [text(good_reply())])  # the turn never ends on its own
    rig.runs.consider(SCOPE, inputs(), NOW, day=DAY)
    assert rig.runs.running == SCOPE
    async with asyncio.timeout(GUARD_S):
        await rig.manager.made.wait()
        await rig.manager.session.handed.wait()
    rig.runs.stop()
    await rig.finished()
    outcome = rig.outcome()
    assert (outcome.reason, outcome.kept) == ("stopped", 0)
    assert rig.manager.session.interrupted == 1
    assert [closed for closed, _ in rig.manager.closed] == [rig.manager.session.session_id]
    assert rig.manager.cwd is not None and not rig.manager.cwd.exists()
    assert rig.runs.running is None


async def test_stop_before_the_launch_creates_no_session(tmp_path: Path) -> None:
    rig = Rig(tmp_path, [text(good_reply()), DONE])
    rig.runs.consider(SCOPE, inputs(), NOW, day=DAY)
    rig.runs.stop()
    await rig.finished()
    assert rig.outcome().reason == "stopped"
    assert rig.manager.created == []
    assert not (rig.data / "idea-runs").exists()
    assert rig.store.get_json(SCOPE, "ideas") is None
    assert rig.woken == 1  # every end but "unavailable" wakes the engine


async def test_stop_during_the_close_grace_keeps_no_idea(tmp_path: Path) -> None:
    rig = Rig(tmp_path, [text(good_reply()), DONE])
    rig.manager.during_close = rig.runs.stop  # Stop all after the reply was read
    outcome = await run_once(rig)
    assert (outcome.reason, outcome.kept, outcome.dropped) == ("stopped", 0, {})
    assert rig.runs.kept(SCOPE, inputs().picture, NOW) == ()
    assert rig.manager.cwd is not None and not rig.manager.cwd.exists()
    assert rig.woken == 1


async def test_a_cancel_while_the_folder_is_made_leaves_no_folder(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Rig(tmp_path, [text(good_reply()), DONE])
    made, gate, prepared = threading.Event(), threading.Event(), threading.Event()
    make, remember = idea_runs._make_folder, rig.manager.app_state.remember

    def slow_make(root: Path, folder: Path) -> None:
        make(root, folder)
        made.set()
        gate.wait(GUARD_S)  # the shutdown cancels the run while its thread is here

    def noted(session_id: str, **changes: Any) -> None:
        remember(session_id, **changes)
        prepared.set()

    monkeypatch.setattr(idea_runs, "_make_folder", slow_make)
    monkeypatch.setattr(rig.manager.app_state, "remember", noted)
    rig.runs.consider(SCOPE, inputs(), NOW, day=DAY)
    async with asyncio.timeout(GUARD_S):
        await asyncio.to_thread(made.wait, GUARD_S)
        closing = asyncio.create_task(rig.runs.close())
        await asyncio.sleep(0)  # one turn of the loop: close cancels the run's task
        asyncio.get_running_loop().call_soon(gate.set)  # after the cancel reaches the run
        await closing
        await asyncio.to_thread(prepared.wait, GUARD_S)
    assert prepared.is_set()
    assert rig.outcome().reason == "stopped"
    assert rig.manager.created == []
    assert list((rig.data / "idea-runs").iterdir()) == []


async def test_close_cancels_a_run_in_flight(tmp_path: Path) -> None:
    rig = Rig(tmp_path, [text(good_reply())])
    rig.runs.consider(SCOPE, inputs(), NOW, day=DAY)
    async with asyncio.timeout(GUARD_S):
        await rig.manager.made.wait()
        await rig.manager.session.handed.wait()
        await rig.runs.close()
    assert rig.outcome().reason == "stopped"
    assert len(rig.manager.closed) == 1
    rig.runs.consider(SCOPE, inputs(), NOW, day=DAY)  # closed: starts nothing
    assert len(rig.manager.created) == 1


async def test_consider_returns_at_once_and_runs_one_at_a_time(tmp_path: Path) -> None:
    rig = Rig(tmp_path, [text(good_reply())])
    assert rig.runs.consider(SCOPE, inputs(), NOW, day=DAY) is None
    assert rig.manager.created == []  # the run is a task of its own: nothing awaited yet
    async with asyncio.timeout(GUARD_S):
        await rig.manager.made.wait()
        await rig.manager.session.handed.wait()
    first = rig.runs._task
    rig.runs.consider(SCOPE, inputs(), NOW, day=DAY)
    rig.runs.consider(OTHER, inputs(scope=OTHER), NOW, day=DAY)
    assert rig.runs._task is first
    assert rig.runs.running == SCOPE
    rig.runs.stop()
    await rig.finished()
    assert len(rig.manager.created) == 1


@pytest.mark.parametrize(
    "given",
    [
        pytest.param(inputs(chat_line(since=NOW - timedelta(minutes=5))), id="too-young"),
        pytest.param(inputs(chat_line(since=None)), id="no-since"),
        pytest.param(inputs(scope=OTHER), id="other-scope"),
    ],
)
async def test_nothing_unserved_starts_nothing(tmp_path: Path, given: IdeaInputs) -> None:
    rig = Rig(tmp_path, [text(good_reply()), DONE])
    rig.runs.consider(SCOPE, given, NOW, day=DAY)
    assert rig.runs.running is None and rig.runs._task is None
    assert rig.runs.last(SCOPE) is None


async def test_a_served_line_starts_nothing(tmp_path: Path) -> None:
    rig = Rig(tmp_path, [text(good_reply()), DONE])
    picture = inputs(chat_line()).picture
    served = Candidate(
        item_key="k",
        type="chat_waiting",
        title="Chat waiting",
        facts={"session": CHAT},
        words={},
        evidence=(),
        related_chat=CHAT,
        related_ref=None,
        deadline=None,
        shown_elsewhere=(),
        rules_evidence={},
        origin_session=None,
        work_allowed=(),
    )
    rig.runs.consider(SCOPE, IdeaInputs(picture, (served,), ()), NOW, day=DAY)
    assert rig.runs.running is None


async def test_held_lines_stay_out_of_the_digest(tmp_path: Path) -> None:
    rig = Rig(tmp_path, [text(good_reply()), DONE])
    rig.runs.consider(SCOPE, inputs(), NOW, day=DAY, held=lambda line: line.kind == "chat")
    await rig.finished()
    (sent,) = rig.manager.session.sent
    assert "What VIKI sees:\n- L1 card" in sent
    assert "Nothing fits these yet:\nL1 card" in sent
    assert "chat waiting for your answer" not in sent
    rig.manager.sessions.clear()
    rig.runs.consider(SCOPE, inputs(), NOW, day=DAY, held=lambda _: True)
    assert rig.manager.sessions == {}


async def test_the_store_record_counts_runs_and_tried_lines_with_no_text(tmp_path: Path) -> None:
    rig = Rig(tmp_path, [text(good_reply()), DONE])
    await run_once(rig)
    expected = [tried_hash(chat_line()), tried_hash(card_line())]
    assert rig.store.get_json(SCOPE, "ideas") == {"day": DAY, "runs": 1, "tried": expected}
    rig.manager.sessions.clear()
    await run_once(rig)
    record = cast(dict[str, Any], rig.store.get_json(SCOPE, "ideas"))
    assert (record["runs"], record["tried"]) == (2, expected)
    raw = json.dumps(record)
    assert re.fullmatch(r'[{}\[\]":, 0-9a-z-]*', raw)
    for secret in (CHAT, CARD_REF, CARD_TITLE, QUESTION, "garden", "waiting", "question"):
        assert secret not in raw


async def test_a_run_spends_its_count_even_when_it_fails(tmp_path: Path) -> None:
    rig = Rig(tmp_path, [text("not json"), {"type": "turn.done", "data": {"status": "error"}}])
    await run_once(rig)
    assert read_record(rig.store.get_json(SCOPE, "ideas"), DAY).runs == 1


async def test_a_store_that_fails_starts_no_session(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Rig(tmp_path, [text(good_reply()), DONE])

    def broken(*_: object) -> None:
        raise OSError("store gone")

    monkeypatch.setattr(rig.store, "set_json", broken)
    outcome = await run_once(rig)
    assert outcome.reason == "unavailable"
    assert rig.manager.created == []
    assert list((rig.data / "idea-runs").iterdir()) == []


async def test_an_unavailable_run_wakes_nothing_and_holds_starts_for_a_while(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Rig(tmp_path, [text(good_reply()), DONE])
    set_json = rig.store.set_json

    def broken(*_: object) -> None:
        raise OSError("store gone")

    monkeypatch.setattr(rig.store, "set_json", broken)
    first = await run_once(rig)
    assert first.reason == "unavailable"
    assert rig.woken == 0
    hold = idea_runs.UNAVAILABLE_HOLD
    rig.runs.consider(SCOPE, inputs(), NOW + hold - timedelta(seconds=1), day=DAY)
    rig.runs.consider(OTHER, inputs(scope=OTHER), NOW + hold - timedelta(seconds=1), day=DAY)
    assert rig.runs.running is None
    assert rig.runs.last(SCOPE) is first
    monkeypatch.setattr(rig.store, "set_json", set_json)
    rig.runs.consider(SCOPE, inputs(), NOW + hold, day=DAY)
    assert rig.runs.running == SCOPE
    await rig.finished()
    assert (rig.outcome().reason, rig.outcome().kept) == ("", 1)
    assert rig.woken == 1


async def test_a_run_whose_settings_were_not_stored_spends_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Rig(tmp_path, [text(good_reply()), DONE])

    def busy(*_: object, **__: object) -> None:
        raise OSError("store busy")

    with monkeypatch.context() as patched:
        patched.setattr(rig.manager.app_state, "remember", busy)
        assert (await run_once(rig)).reason == "unavailable"
    assert rig.store.get_json(SCOPE, "ideas") is None
    # The same lines are tried again after the hold, as the day's first run.
    rig.runs.consider(SCOPE, inputs(), NOW + idea_runs.UNAVAILABLE_HOLD, day=DAY)
    await rig.finished()
    assert (rig.outcome().reason, rig.outcome().kept) == ("", 1)
    assert read_record(rig.store.get_json(SCOPE, "ideas"), DAY).runs == 1


async def test_a_clock_set_back_ends_the_hold_of_an_unavailable_run(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = Rig(tmp_path, [text(good_reply()), DONE])

    def broken(*_: object) -> None:
        raise OSError("store gone")

    with monkeypatch.context() as patched:
        patched.setattr(rig.store, "set_json", broken)
        assert (await run_once(rig)).reason == "unavailable"
    rig.runs.consider(SCOPE, inputs(), NOW - timedelta(hours=1), day=DAY)
    assert rig.runs.running == SCOPE
    await rig.finished()


def test_the_unavailable_hold_is_fifteen_minutes() -> None:
    assert timedelta(minutes=15) == idea_runs.UNAVAILABLE_HOLD


def test_read_record_counts_only_its_day_and_refuses_misshapen_values() -> None:
    tried = ["a" * 64]
    assert read_record({"day": DAY, "runs": 2, "tried": tried}, DAY) == idea_runs.IdeaRecord(
        DAY, 2, ("a" * 64,)
    )
    assert read_record({"day": "2026-12-10", "runs": 2, "tried": tried}, DAY).runs == 0
    assert read_record({"day": "2026-12-10", "runs": 2, "tried": tried}, DAY).tried == tuple(tried)
    for bad in (
        None,
        [],
        {"day": DAY, "runs": 2},
        {"day": DAY, "runs": -1, "tried": []},
        {"day": DAY, "runs": True, "tried": []},
        {"day": DAY, "runs": 1, "tried": ["a garden note"]},
        {"day": DAY, "runs": 1, "tried": [], "note": "text"},
    ):
        assert read_record(bad, DAY) == idea_runs.IdeaRecord(DAY, 0, ())


def test_a_day_that_goes_back_by_one_keeps_its_runs_and_one_further_ahead_does_not() -> None:
    today = date.fromisoformat(DAY)
    after, wrong = ((today + timedelta(days=n)).isoformat() for n in (1, 2))
    record = read_record({"day": after, "runs": 2, "tried": []}, DAY)
    assert (record.day, record.runs) == (after, 2)
    assert idea_runs._spent(record, ()) == {"day": after, "runs": 3, "tried": []}
    ahead = read_record({"day": wrong, "runs": 2, "tried": []}, DAY)
    assert (ahead.day, ahead.runs) == (DAY, 0)


def test_tried_hash_follows_the_line_kind_key_flag_and_since() -> None:
    first = tried_hash(chat_line())
    assert re.fullmatch(r"[0-9a-f]{64}", first)
    assert tried_hash(chat_line(title="Another title")) == first
    assert tried_hash(chat_line(flag="failed")) != first
    assert tried_hash(chat_line(since=NOW)) != first
    assert tried_hash(chat_line(key="another")) != first
    assert tried_hash(chat_line(kind="terminal")) != first


async def test_kept_ideas_go_when_their_line_changes(tmp_path: Path) -> None:
    rig = Rig(tmp_path, [text(good_reply()), DONE])
    await run_once(rig)
    moved = inputs(chat_line(since=NOW - timedelta(minutes=50))).picture
    assert rig.runs.kept(OTHER, moved, NOW) == ()
    assert rig.runs.kept(SCOPE, moved, NOW) == ()
    assert rig.runs.kept(SCOPE, inputs().picture, NOW) == ()


def test_kept_ideas_stop_at_ten_per_scope_newest_kept() -> None:
    def idea(n: int) -> ideas.Idea:
        return ideas.Idea("L1", "chat", f"chat-{n}", "waiting", NOW, ("open",), None, (), (), "n")

    merged = idea_runs._merged([idea(n) for n in range(8)], [idea(n) for n in range(6, 12)])
    assert [one.key for one in merged] == [f"chat-{n}" for n in range(2, 12)]
    assert len(merged) == idea_runs.MAX_KEPT == 10
