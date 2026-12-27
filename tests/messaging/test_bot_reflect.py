"""Reflect and dream runs end to end against a scripted read-only session, and their automatic
starts: what the run sends, what it keeps, what it refuses, and when it starts on its own."""

from __future__ import annotations

import asyncio
import json
import threading
import uuid
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast

import pytest

from tests.messaging.test_bot_learning import (
    BOT,
    _learning,
    _open,
    _registered,
    _with_app_records,
)
from tests.vaults.test_memory import CREATED, NOON, Harness, _harness
from viki_agent.automation.routines import stamp
from viki_agent.messaging import bot_proposals, bot_reflect, dream_ops
from viki_agent.messaging.bot_episodes import Episode, Kind, SessionInfo
from viki_agent.messaging.bot_learning import BotLearning, LearningError
from viki_agent.messaging.bot_recall import creator_for
from viki_agent.messaging.bot_reflect import (
    DREAM_MIN_EPISODES,
    QUIET,
    REFLECT_MIN_EPISODES,
    AutoLearning,
    LearningRunner,
)
from viki_agent.messaging.dream_ops import Proposal
from viki_agent.persistence.bot_schemas import LEARNING_TABLES
from viki_agent.storage import StateError
from viki_agent.vaults import lesson_body
from viki_agent.vaults.memory_record import Fields
from viki_agent.vaults.memory_record import compose as compose_record

NOW = datetime.fromtimestamp(NOON / 1e9, UTC)
QUOTE = "I checked the abstract page and the version was v3"
HANG_GUARD_S = 30


class _Session:
    def __init__(self, reply: str, *, card: bool = False, finish: bool = True) -> None:
        self.reply, self.card, self.finish = reply, card, finish
        self.sent: list[str] = []
        self.denied = 0
        self.interrupted = False
        self.subscriber: Callable[[dict[str, Any]], None] | None = None

    def subscribe(self, subscriber: Callable[[dict[str, Any]], None]) -> Callable[[], None]:
        self.subscriber = subscriber
        return lambda: None

    async def send(self, text: str) -> bool:
        self.sent.append(text)
        assert self.subscriber is not None
        emit = self.subscriber
        if self.card:
            emit({"type": "permission.requested", "data": {"tool_use_id": "t"}})
        emit({"type": "text.delta", "data": {"block_id": "b", "text": self.reply}})
        if self.finish:
            emit({"type": "turn.done", "data": {"status": "success"}})
        return True

    def deny_pending(self) -> None:
        self.denied += 1

    async def interrupt(self) -> None:
        self.interrupted = True


class _State:
    def __init__(self) -> None:
        self.remembered: dict[str, dict[str, Any]] = {}

    def remember(self, session_id: str, **changes: Any) -> None:
        self.remembered[session_id] = changes


class _Host:
    def __init__(self, session: _Session) -> None:
        self.session = session
        self.app_state = _State()
        self.created: list[tuple[str, bool]] = []
        self.closed: list[str] = []

    def native_model(self) -> str | None:
        return "claude-sonnet"

    def create(self, session_id: str, *, read_only_tools: bool) -> _Session:
        self.created.append((session_id, read_only_tools))
        return self.session

    async def close(self, session_id: str) -> None:
        self.closed.append(session_id)


def _transcript(tmp_path: Path, session_id: str, at: datetime) -> Path:
    path = tmp_path / "claude" / f"{session_id}.jsonl"
    path.parent.mkdir(parents=True, exist_ok=True)
    when = at.isoformat().replace("+00:00", "Z")
    lines = [
        {"type": "user", "timestamp": when, "message": {"content": "Cite the paper's number"}},
        {
            "type": "assistant",
            "timestamp": when,
            "message": {"content": [{"type": "text", "text": QUOTE + ", so I refetched it."}]},
        },
    ]
    path.write_text("\n".join(json.dumps(line) for line in lines) + "\n", encoding="utf-8")
    return path


def _episodes(
    learning: BotLearning,
    harness: Harness,
    tmp_path: Path,
    count: int,
    lessons: tuple[str, ...] = (),
    *,
    bot_id: str = BOT,
    kind: Kind = "main",
) -> list[str]:
    sessions = []
    for n in range(count):
        session_id = str(uuid.uuid4())
        finished = NOW - timedelta(hours=2, minutes=n)
        _transcript(tmp_path, session_id, finished - timedelta(seconds=30))
        learning.episodes.record(
            Episode(
                str(uuid.uuid4()),
                harness.wid,
                bot_id,
                session_id,
                kind,
                stamp(finished - timedelta(minutes=1)),
                stamp(finished),
                "success",
                False,
                1,
                lessons,
                False,
            )
        )
        sessions.append(session_id)
    return sessions


def _paths(tmp_path: Path) -> Callable[[list[str]], dict[str, Path]]:
    return lambda ids: {sid: tmp_path / "claude" / f"{sid}.jsonl" for sid in ids}


def _reply(ops: list[dict[str, Any]]) -> str:
    return "```viki-learning\n" + json.dumps({"ops": ops}) + "\n```"


@pytest.fixture
def rig(tmp_path: Path) -> tuple[Harness, BotLearning]:
    harness = _harness(tmp_path, "ordinary")
    return harness, _learning(harness, tmp_path)


async def _finish(runner: LearningRunner, tasks: set[asyncio.Task[Any]]) -> None:
    await asyncio.wait_for(asyncio.gather(*tasks), HANG_GUARD_S)
    assert runner.running is None


async def test_learning_parses_and_checks_the_reply_off_the_event_loop(
    tmp_path: Path, rig: tuple[Harness, BotLearning], monkeypatch: pytest.MonkeyPatch
) -> None:
    harness, learning = rig
    _episodes(learning, harness, tmp_path, 1)
    tasks: set[asyncio.Task[Any]] = set()
    runner = LearningRunner(
        cast(Any, _Host(_Session(_reply([])))), learning, _paths(tmp_path), tasks=tasks
    )
    loop_thread = threading.get_ident()
    threads: dict[str, int] = {}

    def watch(function: Callable[..., Any]) -> Callable[..., Any]:
        def watched(*args: Any, **kwargs: Any) -> Any:
            threads[function.__name__] = threading.get_ident()
            return function(*args, **kwargs)

        return watched

    monkeypatch.setattr(bot_reflect, "parse_reply", watch(bot_reflect.parse_reply))
    monkeypatch.setattr(bot_reflect, "check", watch(bot_reflect.check))
    await runner.start(BOT, "reflect")
    await _finish(runner, tasks)
    assert threads.keys() == {"parse_reply", "check"}
    assert loop_thread not in threads.values()


@pytest.mark.parametrize("card_kind", [None, "task", "check", "fix"])
async def test_a_task_thread_supplies_owner_evidence_only_outside_a_card_run(
    tmp_path: Path, rig: tuple[Harness, BotLearning], card_kind: str | None
) -> None:
    harness, learning = rig
    (sid,) = _episodes(learning, harness, tmp_path, 1, kind="task")
    if card_kind:
        review_key = "b" * 64 if card_kind in ("check", "fix") else None
        with harness.store._connection(write=True) as connection:
            connection.execute(
                "INSERT INTO card_runs (run_id,workspace_id,bot_id,session_id,card_key,ref,"
                "kind,review_key,state,started_at,ended_at) "
                "VALUES (?,?,?,?,?,'kanban/card.md',?,?,'ended',?,?)",
                (
                    str(uuid.uuid4()),
                    harness.wid,
                    BOT,
                    sid,
                    "a" * 64,
                    card_kind,
                    review_key,
                    stamp(NOW - timedelta(hours=3)),
                    stamp(NOW),
                ),
            )
    op = {
        "op": "profile_add",
        "claim": "The owner asks for citations",
        "why": "Asked directly",
        "evidence": [{"episode": "E1", "quote": "Cite the paper's number"}],
    }
    tasks: set[asyncio.Task[Any]] = set()
    runner = LearningRunner(
        cast(Any, _Host(_Session(_reply([op])))), learning, _paths(tmp_path), tasks=tasks
    )
    await runner.start(BOT, "dream")
    await _finish(runner, tasks)
    (done,) = learning.proposals.runs(BOT)
    assert (done.proposed, done.rejected) == ((0, 1) if card_kind else (1, 0))


async def test_a_reflect_run_sends_one_read_only_turn_and_seals_what_passes(
    tmp_path: Path, rig: tuple[Harness, BotLearning]
) -> None:
    harness, learning = rig
    _episodes(learning, harness, tmp_path, 2)
    ops = [
        {
            "op": "lesson_add",
            "trigger": "Citing a paper's number",
            "action": "Check the newest version first",
            "evidence": [{"episode": "E1", "quote": QUOTE}],
            "why": "It found v3",
        },
        {
            "op": "fact_add",
            "claim": "Invented",
            "why": "w",
            "evidence": [{"episode": "E1", "quote": "nothing like this was said"}],
        },
    ]
    session = _Session(_reply(ops), card=True)
    host = _Host(session)
    tasks: set[asyncio.Task[Any]] = set()
    runner = LearningRunner(cast(Any, host), learning, _paths(tmp_path), tasks=tasks)

    run = await runner.start(BOT, "reflect")
    with pytest.raises(LearningError, match="run_running"):
        await runner.start(BOT, "reflect")
    await _finish(runner, tasks)

    assert host.created == [(run.session_id, True)]
    assert host.closed == [run.session_id]
    assert host.app_state.remembered[cast(str, run.session_id)]["effort"] == "low"
    assert session.denied == 1
    (prompt,) = session.sent
    assert "VIKI Agent reflect run" in prompt and QUOTE in prompt
    (stored,) = learning.proposals.listing(BOT)
    assert stored.op == "lesson_add" and "Check the newest version first" in stored.body["claim"]
    (done,) = learning.proposals.runs(BOT)
    assert (done.state, done.episodes, done.proposed, done.rejected) == ("done", 2, 1, 1)
    assert learning.episodes.count(BOT, after=None, reflected=False) == 0
    with pytest.raises(LearningError, match="no_episodes"):
        await runner.start(BOT, "reflect")


async def test_a_protected_vault_run_starts_and_drops_owner_facts(tmp_path: Path) -> None:
    harness = _harness(tmp_path, "protected")
    learning = _with_app_records(harness, tmp_path)
    _episodes(learning, harness, tmp_path, 1)
    ops = [
        {
            "op": "profile_add",
            "claim": "The owner asks for citations",
            "why": "The owner asked directly",
            "evidence": [{"episode": "E1", "quote": "Cite the paper's number"}],
        },
        {
            "op": "fact_add",
            "claim": "The abstract gives version three",
            "why": "Found on the page",
            "evidence": [{"episode": "E1", "quote": QUOTE}],
        },
    ]
    tasks: set[asyncio.Task[Any]] = set()
    runner = LearningRunner(
        cast(Any, _Host(_Session(_reply(ops)))), learning, _paths(tmp_path), tasks=tasks
    )
    await runner.start(BOT, "dream")
    await _finish(runner, tasks)
    (run,) = learning.proposals.runs(BOT)
    assert (run.state, run.proposed, run.rejected) == ("done", 1, 1)
    (stored,) = learning.proposals.listing(BOT)
    assert stored.op == "fact_add"


async def test_a_run_without_a_block_or_past_its_deadline_proposes_nothing(
    tmp_path: Path, rig: tuple[Harness, BotLearning]
) -> None:
    harness, learning = rig
    _episodes(learning, harness, tmp_path, 1)
    tasks: set[asyncio.Task[Any]] = set()
    runner = LearningRunner(
        cast(Any, _Host(_Session("I'd rather not."))), learning, _paths(tmp_path), tasks=tasks
    )
    await runner.start(BOT, "dream")
    await _finish(runner, tasks)
    assert learning.proposals.runs(BOT)[0].reason == "no_reply"

    session = _Session("", finish=False)
    runner = LearningRunner(
        cast(Any, _Host(session)), learning, _paths(tmp_path), tasks=tasks, deadline_s=0.01
    )
    await runner.start(BOT, "dream")
    await _finish(runner, tasks)
    assert learning.proposals.runs(BOT)[0].reason == "deadline" and session.interrupted
    assert learning.proposals.listing(BOT) == []


async def test_a_reflect_then_a_dream_scoring_one_turn_count_it_once(
    tmp_path: Path, rig: tuple[Harness, BotLearning]
) -> None:
    """AC-5: a dream reads the turn a reflect already scored; the same lesson and episode
    count once."""
    harness, learning = rig
    memory_id = str(uuid.uuid4())
    fields = Fields(memory_id, "assistant", "vault", "approved", CREATED, creator=creator_for(BOT))
    lesson = lesson_body.Lesson("Citing a paper's number", "Check the newest version", ("v3",))
    revision = harness.write(
        f"memory/{memory_id}.md", compose_record(fields, lesson_body.compose(lesson)).encode()
    )
    harness.service._review(harness.wid, memory_id, revision)
    _episodes(learning, harness, tmp_path, 1, (memory_id,))
    score = {"op": "lesson_score", "target": "L1", "episode": "E1", "verdict": "helpful"}
    tasks: set[asyncio.Task[Any]] = set()
    runner = LearningRunner(
        cast(Any, _Host(_Session(_reply([score])))), learning, _paths(tmp_path), tasks=tasks
    )

    for mode in ("reflect", "dream"):
        await runner.start(BOT, mode)
        await _finish(runner, tasks)

    assert [run.mode for run in learning.proposals.runs(BOT)] == ["dream", "reflect"]
    stat = learning.proposals.stats(harness.wid, BOT)[memory_id]
    assert (stat.uses, stat.helpful, stat.harmful) == (1, 1, 0)
    assert learning.proposals.helpful_sessions(harness.wid, BOT) == {memory_id: 1}


def _record(harness: Harness, claim: str, created: str = CREATED) -> tuple[str, str]:
    """An approved record of the Bot's own: its memory id and SHA-256."""
    memory_id = str(uuid.uuid4())
    fields = Fields(memory_id, "assistant", "vault", "approved", created, creator=creator_for(BOT))
    revision = harness.write(f"memory/{memory_id}.md", compose_record(fields, claim).encode())
    harness.service._review(harness.wid, memory_id, revision)
    return memory_id, revision


@pytest.mark.parametrize("mode", ["reflect", "dream"])
async def test_a_reply_over_the_limit_stores_nothing(
    tmp_path: Path, rig: tuple[Harness, BotLearning], mode: Any
) -> None:
    harness, learning = rig
    _episodes(learning, harness, tmp_path, 1)
    _record(harness, "The lab uses arXiv ids")
    _record(harness, "Reviews happen on Mondays")
    resting = lesson_body.Lesson("Citing a paper's number", "Check the newest version", ("v3",))
    _record(harness, lesson_body.compose(resting), "2023-01-01T00:00:00.000Z")
    if mode == "dream":
        ops = [{"op": "record_retire", "target": label, "why": "w"} for label in ("R1", "R2", "L1")]
    else:
        evidence = [{"episode": "E1", "quote": QUOTE}]
        ops = [
            {"op": "fact_add", "claim": f"Distinct {word}", "evidence": evidence, "why": "w"}
            for word in ("alpha", "bravo", "charlie", "delta")
        ]
    tasks: set[asyncio.Task[Any]] = set()
    host = cast(Any, _Host(_Session(_reply(ops))))
    runner = LearningRunner(host, learning, _paths(tmp_path), tasks=tasks)
    await runner.start(BOT, mode)
    await _finish(runner, tasks)
    (run,) = learning.proposals.runs(BOT)
    assert (run.state, run.reason, run.proposed) == ("failed", "over_limit", 0)
    assert run.rejected == len(ops)
    assert learning.proposals.listing(BOT) == []
    unread = learning.episodes.count(BOT, after=None, reflected=False)
    assert unread == (0 if mode == "reflect" else 1)  # an automatic reflect does not repeat it


@pytest.mark.parametrize("mode", ["reflect", "dream"])
async def test_a_run_that_finds_the_list_full_says_so_and_leaves_its_work_unread(
    tmp_path: Path, rig: tuple[Harness, BotLearning], monkeypatch: pytest.MonkeyPatch, mode: Any
) -> None:
    monkeypatch.setattr(bot_proposals, "MAX_OPEN_PER_BOT", 2)
    harness, learning = rig
    learning.bots = cast(Any, _Roster(harness.wid))
    waiting = _open(learning, harness, Proposal("fact_add", "The lab uses arXiv ids", (), "w"))
    count = REFLECT_MIN_EPISODES if mode == "reflect" else DREAM_MIN_EPISODES
    _episodes(learning, harness, tmp_path, count)
    evidence = [{"episode": "E1", "quote": QUOTE}]
    ops = [
        {"op": "fact_add", "claim": f"Distinct {word}", "evidence": evidence, "why": "w"}
        for word in ("alpha", "bravo")
    ]
    tasks: set[asyncio.Task[Any]] = set()
    host = cast(Any, _Host(_Session(_reply(ops))))
    runner = LearningRunner(host, learning, _paths(tmp_path), tasks=tasks)
    started = await runner.start(BOT, mode)
    await _finish(runner, tasks)
    run = next(r for r in learning.proposals.runs(BOT) if r.run_id == started.run_id)
    assert (run.state, run.reason) == ("failed", "proposals_full")
    assert (run.proposed, run.rejected) == (1, 0)
    assert learning.episodes.count(BOT, after=None, reflected=False) == count
    assert learning.proposals.last_run(BOT, mode) is None  # so a dream reads the work again

    auto = AutoLearning(runner, learning, lambda: {"bots.auto_reflect": True})
    assert await auto.pass_once() is None  # no room for what it would find
    await learning.reject(waiting)
    assert await auto.pass_once() is not None
    await _finish(runner, tasks)


async def test_a_run_has_its_result_before_its_session_closes(
    tmp_path: Path, rig: tuple[Harness, BotLearning]
) -> None:
    harness, learning = rig
    _episodes(learning, harness, tmp_path, 1)
    seen: list[str] = []

    class Closing(_Host):
        async def close(self, session_id: str) -> None:
            seen.extend(run.state for run in learning.proposals.runs(BOT))
            assert runner.running is None

    tasks: set[asyncio.Task[Any]] = set()
    host = cast(Any, Closing(_Session(_reply([]))))
    runner = LearningRunner(host, learning, _paths(tmp_path), tasks=tasks)
    await runner.start(BOT, "reflect")
    await _finish(runner, tasks)
    assert seen == ["done"]


async def test_the_prompt_leaves_out_the_oldest_records_of_a_large_memory(
    tmp_path: Path, rig: tuple[Harness, BotLearning], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(dream_ops, "MAX_MEMORY_BYTES", 30)
    harness, learning = rig
    _episodes(learning, harness, tmp_path, 1)
    _record(harness, "The lab uses arXiv ids", "2023-01-01T00:00:00.000Z")
    _record(harness, "Reviews happen on Mondays")
    session = _Session(_reply([]))
    tasks: set[asyncio.Task[Any]] = set()
    runner = LearningRunner(cast(Any, _Host(session)), learning, _paths(tmp_path), tasks=tasks)
    await runner.start(BOT, "dream")
    await _finish(runner, tasks)
    (prompt,) = session.sent
    assert "Reviews happen on Mondays" in prompt and "The lab uses arXiv ids" not in prompt
    assert "Records kept but not shown, for lack of room: 1." in prompt


async def test_a_dream_does_not_ask_again_to_retire_what_the_owner_kept(
    tmp_path: Path, rig: tuple[Harness, BotLearning]
) -> None:
    harness, learning = rig
    claim = "The lab uses arXiv ids"
    memory_id, revision = _record(harness, claim)
    retire = Proposal("record_retire", "", (), "w", memory_id, revision, claim)
    await learning.reject(_open(learning, harness, retire))
    _episodes(learning, harness, tmp_path, 1)
    ops = [{"op": "record_retire", "target": "R1", "why": "w"}]
    tasks: set[asyncio.Task[Any]] = set()
    host = cast(Any, _Host(_Session(_reply(ops))))
    runner = LearningRunner(host, learning, _paths(tmp_path), tasks=tasks)
    started = await runner.start(BOT, "dream")
    await _finish(runner, tasks)
    run = next(r for r in learning.proposals.runs(BOT) if r.run_id == started.run_id)
    assert (run.reason, run.proposed, run.rejected) == ("nothing_new", 0, 1)
    assert [p.state for p in learning.proposals.listing(BOT)] == ["rejected"]


async def test_a_run_whose_bot_was_removed_meanwhile_writes_nothing(
    tmp_path: Path, rig: tuple[Harness, BotLearning], monkeypatch: pytest.MonkeyPatch
) -> None:
    harness, learning = rig
    _episodes(learning, harness, tmp_path, 1)

    class _Removed(_Session):
        async def send(self, text: str) -> bool:
            with harness.store._connection(write=True) as connection:
                for table in (*LEARNING_TABLES, "bots"):
                    connection.execute(f"DELETE FROM {table} WHERE bot_id=?", (BOT,))
            return await super().send(text)

    offers: list[str] = []
    monkeypatch.setattr(learning, "offer_skills", lambda _, bot_id, __: offers.append(bot_id))
    evidence = [{"episode": "E1", "quote": QUOTE}]
    ops = [{"op": "fact_add", "claim": "Version three", "evidence": evidence, "why": "w"}]
    tasks: set[asyncio.Task[Any]] = set()
    host = cast(Any, _Host(_Removed(_reply(ops))))
    runner = LearningRunner(host, learning, _paths(tmp_path), tasks=tasks)
    await runner.start(BOT, "dream")
    await _finish(runner, tasks)
    assert offers == []
    with harness.store._connection() as connection:
        for table in LEARNING_TABLES:
            assert connection.execute(f"SELECT count(*) FROM {table}").fetchone() == (0,), table


async def test_a_run_needs_the_active_vault(
    tmp_path: Path, rig: tuple[Harness, BotLearning]
) -> None:
    harness, learning = rig
    _episodes(learning, harness, tmp_path, 1)
    other = harness.spaces.add(tmp_path, "ordinary")
    harness.spaces.active = other
    runner = LearningRunner(cast(Any, _Host(_Session(""))), learning, _paths(tmp_path), tasks=set())
    with pytest.raises(LearningError, match="not_active"):
        await runner.start(BOT, "reflect")


async def test_automatic_runs_wait_for_their_setting_quiet_and_enough_work(
    tmp_path: Path, rig: tuple[Harness, BotLearning]
) -> None:
    harness, learning = rig
    learning.bots = cast(Any, _Roster(harness.wid))
    tasks: set[asyncio.Task[Any]] = set()
    runner = LearningRunner(
        cast(Any, _Host(_Session(_reply([])))), learning, _paths(tmp_path), tasks=tasks
    )
    settings: dict[str, object] = {}
    auto = AutoLearning(runner, learning, lambda: settings)

    _episodes(learning, harness, tmp_path, REFLECT_MIN_EPISODES - 1)
    settings["bots.auto_reflect"] = True
    assert await auto.pass_once() is None  # too few unread episodes
    _episodes(learning, harness, tmp_path, 1)
    run = await auto.pass_once()
    assert run is not None and (run.mode, run.trigger) == ("reflect", "auto")
    await _finish(runner, tasks)

    settings["bots.auto_dream"] = True
    _episodes(learning, harness, tmp_path, DREAM_MIN_EPISODES)
    learning.now = lambda: NOW - timedelta(hours=2) + QUIET / 2  # the Bot worked just now
    assert await auto.pass_once() is None
    learning.now = lambda: NOW
    run = await auto.pass_once()
    assert run is not None and run.mode == "dream"
    await _finish(runner, tasks)
    settings["bots.auto_reflect"] = False
    assert await auto.pass_once() is None  # one dream a day


async def test_an_automatic_run_waits_while_vikis_own_starts_are_held(
    tmp_path: Path, rig: tuple[Harness, BotLearning]
) -> None:
    harness, learning = rig
    roster = _Roster(harness.wid)
    learning.bots = cast(Any, roster)
    tasks: set[asyncio.Task[Any]] = set()
    host = cast(Any, _Host(_Session(_reply([]))))
    runner = LearningRunner(host, learning, _paths(tmp_path), tasks=tasks)
    held = {BOT}
    auto = AutoLearning(
        runner, learning, lambda: {"bots.auto_reflect": True}, held=held.__contains__
    )
    _episodes(learning, harness, tmp_path, REFLECT_MIN_EPISODES)
    assert await auto.pass_once() is None
    assert learning.proposals.runs(BOT) == []
    held.clear()
    roster.archived = True  # nor while the Bot's profile is archived
    assert await auto.pass_once() is None
    roster.archived = False
    run = await auto.pass_once()
    assert run is not None and run.session_id is not None
    # The run's session names its Bot, so it runs on that Bot's Claude account.
    assert runner.session_bot(run.session_id) == BOT
    assert runner.session_bot(str(uuid.uuid4())) is None
    await _finish(runner, tasks)
    assert runner.session_bot(run.session_id) is None


@pytest.mark.parametrize("end", ["turn.done", "session.closed"])
async def test_an_automatic_run_waits_for_a_long_turn_to_end(
    tmp_path: Path, rig: tuple[Harness, BotLearning], monkeypatch: pytest.MonkeyPatch, end: str
) -> None:
    harness, learning = rig
    learning.bots = cast(Any, _Roster(harness.wid))
    tasks: set[asyncio.Task[Any]] = set()
    host = cast(Any, _Host(_Session(_reply([]))))
    runner = LearningRunner(host, learning, _paths(tmp_path), tasks=tasks)
    auto = AutoLearning(runner, learning, lambda: {"bots.auto_reflect": True})
    _episodes(learning, harness, tmp_path, REFLECT_MIN_EPISODES)  # the last ended two hours ago
    session_id = str(uuid.uuid4())
    learning.recorder.watch(session_id, SessionInfo(BOT, harness.wid, "task"), ())
    learning.observe(session_id, {"type": "turn.started", "data": {}})
    assert await auto.pass_once() is None
    # The end alone, without the episode it writes.
    monkeypatch.setattr(learning.recorder, "observe", lambda *_: None)
    learning.observe(session_id, {"type": end, "data": {}})
    assert await auto.pass_once() is not None
    await _finish(runner, tasks)


@pytest.mark.parametrize("missing", [0, REFLECT_MIN_EPISODES, DREAM_MIN_EPISODES])
async def test_a_bot_without_transcripts_leaves_the_next_bot_its_turn_in_the_same_pass(
    tmp_path: Path, rig: tuple[Harness, BotLearning], missing: int
) -> None:
    harness, learning = rig
    other = str(uuid.uuid4())
    learning.bots = cast(Any, _Roster(harness.wid, (BOT, other)))
    _registered(harness.store, other, harness.wid)
    absent = _episodes(learning, harness, tmp_path, missing)
    _episodes(learning, harness, tmp_path, REFLECT_MIN_EPISODES, bot_id=other)
    reads: list[list[str]] = []

    def paths(ids: list[str]) -> dict[str, Path]:
        reads.append(ids)
        return _paths(tmp_path)([sid for sid in ids if sid not in absent])

    tasks: set[asyncio.Task[Any]] = set()
    runner = LearningRunner(cast(Any, _Host(_Session(_reply([])))), learning, paths, tasks=tasks)
    auto = AutoLearning(
        runner, learning, lambda: {"bots.auto_reflect": True, "bots.auto_dream": True}
    )
    run = await auto.pass_once()
    await _finish(runner, tasks)
    assert run is not None and run.bot_id == other
    assert len(reads) == (2 if missing else 1)
    assert learning.episodes.count(BOT, after=None, reflected=True) == missing
    assert learning.proposals.runs(BOT) == []


async def test_a_manual_run_can_retry_when_the_transcript_returns(
    tmp_path: Path, rig: tuple[Harness, BotLearning]
) -> None:
    harness, learning = rig
    _episodes(learning, harness, tmp_path, 1)
    runner = LearningRunner(cast(Any, _Host(_Session(""))), learning, lambda ids: {}, tasks=set())
    with pytest.raises(LearningError, match="no_excerpts"):
        await runner.start(BOT, "reflect")
    assert learning.episodes.count(BOT, after=None, reflected=False) == 1


class _Roster:
    def __init__(self, workspace_id: str, bot_ids: tuple[str, ...] = (BOT,)) -> None:
        self.workspace_id = workspace_id
        self.bot_ids = bot_ids
        self.archived = False

    def get(self, bot_id: str) -> dict[str, Any]:
        profile = {"archived": self.archived}
        return {"bot_id": bot_id, "workspace_id": self.workspace_id, "profile": profile}

    def list(self) -> list[dict[str, Any]]:
        return [self.get(bot_id) for bot_id in self.bot_ids]


async def test_a_run_whose_session_cannot_be_made_does_not_stay_running(tmp_path: Path) -> None:
    harness = _harness(tmp_path, "ordinary")
    learning = _learning(harness, tmp_path)
    _episodes(learning, harness, tmp_path, 1)

    class Busy(_Host):
        def create(self, session_id: str, *, read_only_tools: bool) -> _Session:
            raise StateError("busy")

    runner = LearningRunner(Busy(_Session("")), learning, _paths(tmp_path), tasks=set())
    with pytest.raises(StateError):
        await runner.start(BOT, "reflect")
    assert runner.running is None
    assert [(run.state, run.reason) for run in learning.proposals.runs(BOT)] == [
        ("failed", "internal")
    ]
