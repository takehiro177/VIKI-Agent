"""Episodes, taint, recall, sealed proposals and the owner's decisions on them."""

from __future__ import annotations

import asyncio
import os
import threading
import uuid
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast
from unittest.mock import Mock

import pytest
from claude_agent_sdk import HookContext, HookInput

from tests.messaging.test_bots import _bind_chat, _bot, _group_member, _owned_chat
from tests.messaging.test_bots import service as service
from tests.vaults.test_memory import CREATED, NOON, Harness, _harness, tree
from viki_agent.app.settings import McpOff
from viki_agent.automation.routines import parse_stamp, stamp
from viki_agent.messaging import bot_episodes, bot_learning, bot_proposals
from viki_agent.messaging.bot_episodes import Episode, EpisodeRecorder, EpisodeStore, SessionInfo
from viki_agent.messaging.bot_fence import (
    MSG_CARD_RUN,
    MSG_MCP_ALL,
    MSG_TAINTED,
    FenceRoots,
    WriteFence,
)
from viki_agent.messaging.bot_learning import (
    MAX_IMPORT_FILES,
    BotLearning,
    LearningError,
    result_id,
    skill_text,
)
from viki_agent.messaging.bot_proposals import ProposalError, ProposalStore
from viki_agent.messaging.bot_recall import (
    DORMANT_DAYS,
    HEADER,
    LessonStat,
    compose,
    creator_for,
    dormant,
    scored_out,
)
from viki_agent.messaging.bots import BotService
from viki_agent.messaging.dream_ops import Evidence, Proposal, Score, dormant_retirements, views
from viki_agent.profiles.native_assets import parse_skill_text
from viki_agent.storage import SessionStore, StateError
from viki_agent.vaults import lesson_body
from viki_agent.vaults import vault as vault_module
from viki_agent.vaults.memory import MemoryItem, MemoryServiceError
from viki_agent.vaults.memory_record import Fields, SessionSource
from viki_agent.vaults.memory_record import compose as compose_record

NOW = datetime(2026, 11, 23, 9, 0, tzinfo=UTC)
BOT = "b0c7ec1e-85a0-4c20-97f3-e79509370f20"
SESSION = "8d1e0c52-3b7a-4f0e-9c1d-2a6b5e4f7c90"


def _envelope(kind: str, **data: Any) -> dict[str, Any]:
    return {"type": kind, "data": data}


def _registered(store: SessionStore, bot_id: str, workspace_id: str) -> None:
    """The Bot's own row, which a learning run needs."""
    ids = (bot_id, str(uuid.uuid4()), workspace_id, str(uuid.uuid4()))
    with store._connection(write=True) as connection:
        connection.execute(
            "INSERT OR IGNORE INTO bots VALUES (?,?,?,?,?,1,?,?)",
            (*ids, "a" * 64, stamp(NOW), stamp(NOW)),
        )


async def test_a_watched_turn_becomes_one_episode_and_web_tools_taint_it(
    service: BotService,
) -> None:
    bot = _bot(service)
    _bind_chat(service, bot)
    with service.store._connection(write=True) as connection:
        connection.execute(
            "INSERT INTO session_bot_memory VALUES (?,?)", (bot["chat_session_id"], bot["bot_id"])
        )
    task = _owned_chat(service, bot)
    store = EpisodeStore(service.store)
    tasks: set[asyncio.Task[Any]] = set()
    clock = iter(NOW + timedelta(seconds=n) for n in range(100))
    recorder = EpisodeRecorder(store, tasks=tasks, now=lambda: next(clock))
    main = store.session(bot["chat_session_id"])
    assert main is not None and main.kind == "main" and main.bot_id == bot["bot_id"]
    info = store.session(task)
    assert info is not None and info.kind == "task"
    assert store.session(str(uuid.uuid4())) is None

    recorder.watch(task, info, ("33333333-3333-4333-8333-000000000001",))
    recorder.observe(str(uuid.uuid4()), _envelope("turn.started"))  # not watched: ignored
    for envelope in (
        _envelope("turn.started"),
        _envelope("tool.started", tool="Read"),
        _envelope("tool.started", tool="WebSearch"),
        _envelope("turn.done", status="success"),
        _envelope("turn.started"),
        _envelope("turn.done", status="strange"),
    ):
        recorder.observe(task, envelope)
    await asyncio.gather(*tasks)

    episodes = store.episodes(bot["bot_id"], limit=10, include_tainted=True)
    assert [(e.status, e.tools, e.tainted) for e in episodes] == [
        ("error", 0, True),  # the session is tainted from the first turn on
        ("success", 2, True),
    ]
    assert store.episodes(bot["bot_id"], limit=10) == []
    assert store.tainted(task) and not store.tainted(bot["chat_session_id"])
    assert store.tainted_sessions(bot["bot_id"])[0]["sources"] == "web"
    with service.store._connection() as connection:
        uses = connection.execute("SELECT uses FROM bot_lesson_stats").fetchall()
    assert uses == [(2,)]

    assert store.untaint(task)
    assert not store.tainted(task)
    assert len(store.episodes(bot["bot_id"], limit=10)) == 2


@pytest.mark.parametrize(("tool", "source"), [("WebSearch", "web"), ("MCP", "mcp")])
async def test_codex_bot_tools_mark_only_the_session_without_an_episode(
    service: BotService, tool: str, source: str
) -> None:
    bot = _bot(service)
    sid = _owned_chat(service, bot)
    ordinary = _owned_chat(service, bot, memory=False)
    claude = _owned_chat(service, bot)
    with service.store._connection(write=True) as connection:
        connection.execute(
            "UPDATE session_profile_bindings SET runtime='codex' WHERE session_id IN (?,?)",
            (sid, ordinary),
        )
    tasks: set[asyncio.Task[Any]] = set()
    store = EpisodeStore(service.store)
    recorder = EpisodeRecorder(store, tasks=tasks, now=lambda: NOW)
    for session in (ordinary, sid, claude):
        recorder.observe(session, _envelope("turn.started"))
        recorder.observe(session, _envelope("tool.started", tool=tool))
    await asyncio.gather(*tasks)
    assert store.tainted(sid)
    assert not store.tainted(ordinary) and not store.tainted(claude)
    assert store.tainted_sessions(bot["bot_id"])[0]["sources"] == source
    recorder.observe(sid, _envelope("turn.done", status="success"))
    recorder.observe(sid, _envelope("turn.started"))
    recorder.observe(sid, _envelope("tool.started", tool="WebFetch"))
    recorder.observe(sid, _envelope("session.closed", reason="requested"))
    await asyncio.gather(*tasks)
    assert store.tainted_sessions(bot["bot_id"])[0]["sources"] == (
        "web,mcp" if source == "mcp" else "web"
    )
    assert store.episodes(bot["bot_id"], limit=10, include_tainted=True) == []


async def test_a_turn_cut_by_a_requested_close_is_one_cancelled_episode(
    service: BotService,
) -> None:
    bot = _bot(service)
    store = EpisodeStore(service.store)
    tasks: set[asyncio.Task[Any]] = set()
    clock = iter(NOW + timedelta(seconds=n) for n in range(100))
    recorder = EpisodeRecorder(store, tasks=tasks, now=lambda: next(clock))
    info = SessionInfo(bot["bot_id"], bot["workspace_id"], "task")
    cut, gone, idle, done = (str(uuid.uuid4()) for _ in range(4))
    lessons = ("33333333-3333-4333-8333-000000000001",)
    for session in (cut, gone, idle, done):
        recorder.watch(session, info, lessons)

    def feed(session: str, *envelopes: dict[str, Any]) -> None:
        for envelope in envelopes:
            recorder.observe(session, envelope)

    feed(
        cut,
        _envelope("turn.started"),
        _envelope("tool.started", tool="WebSearch"),
        _envelope("session.closed", reason="requested"),
    )
    feed(gone, _envelope("turn.started"), _envelope("session.closed", reason="browser_gone"))
    feed(idle, _envelope("session.closed", reason="requested"))
    feed(
        done,
        _envelope("turn.started"),
        _envelope("turn.done", status="success"),
        _envelope("session.closed", reason="requested"),
    )
    await asyncio.gather(*tasks)

    written = store.episodes(bot["bot_id"], limit=10, include_tainted=True)
    episodes = {e.session_id: e for e in written}
    assert set(episodes) == {cut, done}
    assert episodes[done].status == "success"
    stopped = episodes[cut]
    assert (stopped.status, stopped.tools, stopped.kind) == ("cancelled", 1, "task")
    assert stopped.tainted and store.tainted(cut)  # built as a turn.done would build it
    assert stopped.lessons == lessons and not stopped.reflected
    assert parse_stamp(stopped.finished_at) > parse_stamp(stopped.started_at)
    assert recorder.watching(cut) is None


def _turn(
    store: EpisodeStore,
    bot_id: str,
    session: str,
    status: str,
    seconds: int,
    *,
    episode_id: str | None = None,
) -> None:
    finished = stamp(NOW + timedelta(seconds=seconds))
    store.record(
        Episode(
            episode_id or str(uuid.uuid4()),
            str(uuid.uuid4()),
            bot_id,
            session,
            "task",
            finished,
            finished,
            cast(Any, status),
            False,
            0,
            (),
            False,
        )
    )


def _at(seconds: int) -> str:
    return stamp(NOW + timedelta(seconds=seconds))


def test_owner_stopped_reads_the_sessions_newest_turn(service: BotService) -> None:
    store = EpisodeStore(service.store)
    bot, other = str(uuid.uuid4()), str(uuid.uuid4())
    stopped, ended, failed, resumed, tied, fresh, elsewhere = (str(uuid.uuid4()) for _ in range(7))
    _turn(store, bot, stopped, "success", 10)
    _turn(store, bot, stopped, "cancelled", 20)
    _turn(store, bot, ended, "success", 20)
    _turn(store, bot, failed, "error", 20)
    _turn(store, bot, resumed, "cancelled", 20)
    _turn(store, bot, resumed, "success", 30)  # the owner resumed it and the Bot finished
    # Same finish time: the later episode id is the newer turn.
    _turn(store, bot, tied, "cancelled", 20, episode_id="00000000-0000-4000-8000-000000000001")
    _turn(store, bot, tied, "success", 20, episode_id="00000000-0000-4000-8000-000000000002")
    _turn(store, other, elsewhere, "cancelled", 20)  # another Bot's row is not this Bot's
    sessions = (stopped, ended, failed, resumed, tied, fresh, elsewhere)
    runs = {session: _at(0) for session in sessions}
    with service.store._connection() as connection:
        assert bot_episodes.owner_stopped(connection, bot, runs) == {stopped}
        assert bot_episodes.owner_stopped(connection, bot, {}) == frozenset()
        # A session with no row at all is not stopped while the Bot's history is whole.
        assert bot_episodes.owner_stopped(connection, bot, {fresh: _at(0)}) == frozenset()


def test_owner_stopped_reads_a_pruned_history_as_stopped(
    service: BotService, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(bot_episodes, "MAX_EPISODES_PER_BOT", 3)
    store = EpisodeStore(service.store)
    bot, quiet = str(uuid.uuid4()), str(uuid.uuid4())
    done, unknown, before = (str(uuid.uuid4()) for _ in range(3))
    _turn(store, bot, done, "success", 10)
    with service.store._connection() as connection:
        # Below the cap nothing was pruned, so a session without a row has no episode.
        assert bot_episodes.owner_stopped(connection, bot, {unknown: _at(5)}) == frozenset()
    _turn(store, bot, quiet, "success", 11)
    _turn(store, bot, quiet, "success", 12)
    _turn(store, bot, quiet, "success", 13)  # at the cap now: the oldest row (10 s) is gone
    runs = {done: _at(5), unknown: _at(5), before: _at(11)}
    with service.store._connection() as connection:
        # The history starts at 11 s: a run that began at 5 s may have lost its episode.
        assert bot_episodes.owner_stopped(connection, bot, {unknown: _at(5)}) == {unknown}
        # A run that began at 11 s or later would still find its row, so no row is none.
        assert bot_episodes.owner_stopped(connection, bot, {before: _at(11)}) == frozenset()
        # A session that has a row is read from it, whatever was pruned.
        assert bot_episodes.owner_stopped(connection, bot, {quiet: _at(5)}) == frozenset()
        assert bot_episodes.owner_stopped(connection, bot, runs) == {done, unknown}


def test_owner_stopped_runs_at_most_two_statements_each_on_the_bot_index(
    service: BotService, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(bot_episodes, "MAX_EPISODES_PER_BOT", 3)
    store = EpisodeStore(service.store)
    bot, known, unknown = str(uuid.uuid4()), str(uuid.uuid4()), str(uuid.uuid4())
    for seconds in (10, 11, 12):
        _turn(store, bot, known, "success", seconds)
    with service.store._connection() as connection:
        for runs, count in (({known: _at(0)}, 1), ({known: _at(0), unknown: _at(0)}, 2)):
            statements: list[str] = []
            connection.set_trace_callback(statements.append)
            bot_episodes.owner_stopped(connection, bot, runs)
            connection.set_trace_callback(None)
            assert len(statements) == count
            for sql in statements:
                plan = [row[-1] for row in connection.execute("EXPLAIN QUERY PLAN " + sql)]
                assert any("bot_episodes_bot" in step and "bot_id=" in step for step in plan), plan


def test_taint_reaches_every_member_of_a_bot_thread(service: BotService) -> None:
    bot = _bot(service)
    first, second, alone = (_owned_chat(service, bot) for _ in range(3))
    _group_member(service, bot, first)
    with service.store._connection(write=True) as connection:
        thread = connection.execute(
            "SELECT thread_id FROM bot_thread_sessions WHERE session_id=?", (first,)
        ).fetchone()[0]
        connection.execute("INSERT INTO bot_thread_sessions VALUES (?,?)", (thread, second))
    store = EpisodeStore(service.store)
    info = store.session(first)
    assert info is not None and info.kind == "bot_thread"
    store.mark_tainted(first, info, "mcp", stamp(NOW))
    store.mark_tainted(first, info, "web", stamp(NOW))
    assert store.tainted(second) and not store.tainted(alone)
    assert store.tainted_sessions(bot["bot_id"]) == [
        {"session_id": first, "sources": "web,mcp", "tainted_at": stamp(NOW), "removed_bot": False}
    ]
    # Clearing a peer's own row changes nothing while the thread still carries taint.
    assert not store.untaint(second) and store.tainted(second)


def test_the_chat_that_read_outside_content_is_listed_before_inherited_marks(
    service: BotService, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(bot_episodes, "MAX_MARKS_SHOWN", 2)
    bot = _bot(service)
    chats = [_owned_chat(service, bot) for _ in range(3)]
    store = EpisodeStore(service.store)
    for seconds, chat in enumerate(chats):
        info = store.session(chat)
        assert info is not None
        store.mark_tainted(chat, info, "web", _at(seconds))
    with service.store._connection(write=True) as connection:
        connection.execute(
            "UPDATE bot_session_taint SET inherited_only=1 WHERE session_id!=?", (chats[0],)
        )
    listed = [row["session_id"] for row in store.tainted_sessions(bot["bot_id"])]
    assert listed == [chats[0], chats[2]]


def test_clearing_the_marked_session_frees_its_peers_episodes(service: BotService) -> None:
    bot = _bot(service)
    first, second = (_owned_chat(service, bot) for _ in range(2))
    thread = _group_member(service, bot, first)
    with service.store._connection(write=True) as connection:
        connection.execute("INSERT INTO bot_thread_sessions VALUES (?,?)", (thread, second))
    store = EpisodeStore(service.store)
    info, peer = store.session(first), store.session(second)
    assert info is not None and peer is not None
    store.mark_tainted(first, info, "web", stamp(NOW))
    # A turn of the peer finishes while the thread carries the first session's mark.
    store.record(
        Episode(
            str(uuid.uuid4()), peer.workspace_id, peer.bot_id, second, peer.kind,
            stamp(NOW), stamp(NOW), "success", False, 1, (), False,
        )
    )  # fmt: skip
    assert store.episodes(bot["bot_id"], limit=10) == []
    # The owner clears the only session listed: nothing is marked, so the peer's turn counts.
    assert [row["session_id"] for row in store.tainted_sessions(bot["bot_id"])] == [first]
    assert store.untaint(first) and not store.tainted(second)
    assert [e.session_id for e in store.episodes(bot["bot_id"], limit=10)] == [second]


def test_removing_a_bot_drops_its_episodes_but_keeps_its_marks(service: BotService) -> None:
    bot = _bot(service)
    session = _owned_chat(service, bot)
    store = EpisodeStore(service.store)
    info = store.session(session)
    assert info is not None
    store.mark_tainted(session, info, "web", stamp(NOW))
    _turn(store, bot["bot_id"], session, "success", 1)
    service.remove(bot["bot_id"], bot["state_revision"])
    assert store.episodes(bot["bot_id"], limit=10, include_tainted=True) == []
    assert store.tainted(session)


def _item(
    claim: str,
    *,
    creator: str | None,
    state: str = "active",
    created: str = "2026-11-20T00:00:00.000Z",
) -> MemoryItem:
    memory_id = str(uuid.uuid4())
    fields = Fields(memory_id, "assistant", "vault", "approved", created, creator=creator)
    return MemoryItem(f"memory/{memory_id}.md", "d" * 64, cast(Any, state), fields, claim, None)


def _lesson(trigger: str) -> str:
    return lesson_body.compose(lesson_body.Lesson(trigger, "Do the thing", ("an example",)))


def test_recall_lists_profile_facts_and_the_best_lessons_as_data() -> None:
    mine = creator_for(BOT)
    profile = _item("Lives in <Tokyo>\nWorks late", creator=None)
    pending = _item("Not approved here", creator=None, state="pending")
    other = _item("Another Bot's fact", creator=creator_for(str(uuid.uuid4())))
    fact = _item("The lab uses arXiv ids", creator=mine)
    lessons = [_item(_lesson(f"Case {n}"), creator=mine) for n in range(7)]
    harmful = _item(_lesson("Harmful case"), creator=mine)
    stale = _item(_lesson("Old case"), creator=mine, created="2026-01-01T00:00:00.000Z")
    stats = {
        lessons[6].fields.id: LessonStat(3, 3, 0, stamp(NOW)),
        harmful.fields.id: LessonStat(6, 1, 4, stamp(NOW)),
    }
    recall = compose([profile, pending, other, fact, *lessons, harmful, stale], BOT, stats, NOW)
    assert recall.text.startswith(HEADER)
    assert "- Lives in ‹Tokyo› / Works late" in recall.text
    assert "Not approved here" not in recall.text and "Another Bot" not in recall.text
    assert "<facts>\n- The lab uses arXiv ids\n</facts>" in recall.text
    assert len(recall.lesson_ids) == 5 and recall.lesson_ids[0] == lessons[6].fields.id
    assert harmful.fields.id not in recall.lesson_ids and stale.fields.id not in recall.lesson_ids
    assert compose([pending], BOT, {}, NOW).text == ""


def test_a_lesson_rests_on_its_scores_not_its_uses() -> None:
    """AC-1, AC-2: five scores with more harmful than helpful rest a lesson; uses alone never do."""
    mine = creator_for(BOT)
    names = ("unscored", "rests", "few", "tied", "better")
    items = {name: _item(_lesson(name), creator=mine) for name in names}
    stats = {
        items["unscored"].fields.id: LessonStat(9, 0, 0, stamp(NOW)),
        items["rests"].fields.id: LessonStat(6, 1, 4, stamp(NOW)),
        items["few"].fields.id: LessonStat(6, 0, 4, stamp(NOW)),  # four scores: too few to judge
        items["tied"].fields.id: LessonStat(8, 3, 3, stamp(NOW)),
        items["better"].fields.id: LessonStat(8, 4, 2, stamp(NOW)),
    }
    recall = compose(list(items.values()), BOT, stats, NOW)
    recalled = set(recall.lesson_ids)
    assert items["rests"].fields.id not in recalled
    assert recalled == {item.fields.id for name, item in items.items() if name != "rests"}
    assert scored_out(stats[items["rests"].fields.id])
    assert not scored_out(None) and not scored_out(stats[items["few"].fields.id])


def test_recall_takes_the_newest_facts_that_fit_and_names_the_rest() -> None:
    mine = creator_for(BOT)
    long = [
        _item(f"{n} " + "x" * 998, creator=mine, created=f"2026-11-{n + 10}T00:00:00.000Z")
        for n in range(8)
    ]
    short = _item("Oldest and short", creator=mine, created="2026-10-01T00:00:00.000Z")
    recall = compose([short, *long], BOT, {}, NOW)
    facts = recall.text.split("<facts>\n")[1].split("\n</facts>")[0].split("\n")
    # Five whole claims fill the block but for a short one, older than the three passed over.
    assert facts == [f"- {long[n].claim}" for n in (7, 6, 5, 4, 3)] + ["- Oldest and short"]
    assert recall.left_out == tuple(long[n].fields.id for n in (2, 1, 0))


def test_recall_keeps_a_claim_of_many_lines_whole() -> None:
    claim = "\n".join(["ab"] * 333)  # 998 characters, more once its lines are joined
    recall = compose([_item(claim, creator=creator_for(BOT))], BOT, {}, NOW)
    assert recall.text.count("ab") == 333 and "…" not in recall.text


def test_recall_names_only_the_lessons_in_its_text() -> None:
    lessons = {}
    for n in range(5):
        lesson = lesson_body.Lesson(f"Case {n} " + "t" * 290, "a" * 500, ("e" * 400,))
        item = _item(lesson_body.compose(lesson), creator=creator_for(BOT))
        lessons[item.fields.id] = (item, f"When: Case {n} ")
    recall = compose([item for item, _ in lessons.values()], BOT, {}, NOW)
    assert set(recall.lesson_ids) == {
        memory_id for memory_id, (_, shown) in lessons.items() if shown in recall.text
    }


def test_the_overview_marks_a_fact_that_found_no_room(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    learning = _learning(_harness(tmp_path, "ordinary"), tmp_path)
    items = tuple(
        _item("x" * 1000, creator=creator_for(BOT), created=f"2023-11-{n + 1:02d}T00:00:00.000Z")
        for n in range(6)
    )
    monkeypatch.setattr(learning, "records", lambda _: items)
    assert [row["no_room"] for row in learning.overview(BOT)["records"]] == [True] + [False] * 5


def _proposal(claim: str = "The lab uses arXiv ids", op: str = "fact_add") -> Proposal:
    return Proposal(
        cast(Any, op), claim, (Evidence(str(uuid.uuid4()), SESSION, "copied quote"),), "why"
    )


def test_open_in_lists_one_vaults_open_proposals(service: BotService) -> None:
    store = ProposalStore(service.store)
    here, elsewhere, second = (str(uuid.uuid4()) for _ in range(3))
    for wid, bot in [(here, BOT), (elsewhere, str(uuid.uuid4())), (here, second)]:
        _registered(service.store, bot, wid)
        run = store.start_run(wid, bot, "reflect", "user", None, stamp(NOW))
        assert store.add(run, [_proposal()], stamp(NOW)) == (1, 0)
    first, last = store.open_in(here)
    assert (first.bot_id, last.bot_id) == (BOT, second)
    assert store.open_in(here, limit=1) == [first]
    store.decide(first.proposal_id, expected="open", state="rejected", now=stamp(NOW))
    assert store.open_in(here) == [last]


def test_every_open_proposal_is_listed(service: BotService) -> None:
    store = ProposalStore(service.store)
    workspace = str(uuid.uuid4())
    _registered(service.store, BOT, workspace)
    run = store.start_run(workspace, BOT, "reflect", "user", None, stamp(NOW))
    full = bot_proposals.MAX_OPEN_PER_BOT
    assert store.add(run, [_proposal(f"Lesson {n}") for n in range(full)], stamp(NOW)) == (full, 0)
    assert len(store.listing(BOT)) == full


def test_proposals_are_sealed_bound_to_their_row_and_decided_once(service: BotService) -> None:
    store = ProposalStore(service.store)
    workspace = str(uuid.uuid4())
    _registered(service.store, BOT, workspace)
    run = store.start_run(workspace, BOT, "reflect", "user", None, stamp(NOW))
    assert store.add(run, [_proposal(), _proposal("Second")], stamp(NOW)) == (2, 0)
    store.finish_run(run.run_id, reason="", episodes=2, proposed=2, rejected=1, now=stamp(NOW))
    (first, second) = store.listing(BOT)
    assert first.body["claim"] == "The lab uses arXiv ids" and first.state == "open"
    with service.store._connection() as connection:
        body = connection.execute(
            "SELECT body FROM bot_proposals WHERE proposal_id=?", (first.proposal_id,)
        ).fetchone()[0]
    assert b"arXiv" not in body  # sealed at rest
    with service.store._connection(write=True) as connection:
        connection.execute(
            "UPDATE bot_proposals SET body=? WHERE proposal_id=?", (body, second.proposal_id)
        )
    with pytest.raises(ProposalError):  # another row's seal does not open here
        store.get(second.proposal_id)
    store.decide(first.proposal_id, expected="open", state="rejected", now=stamp(NOW))
    with pytest.raises(ProposalError, match="conflict"):
        store.decide(first.proposal_id, expected="open", state="applied", now=stamp(NOW))
    (done,) = store.runs(BOT)
    assert (done.state, done.proposed, done.rejected) == ("done", 2, 1)


def test_fact_add_notes_covers_more_than_listings_window_and_only_fact_add(
    service: BotService,
) -> None:
    """Merge review (round 2): `fact_add_notes` must not be windowed the way `listing` is (60
    open, 20 decided across every op) - an earlier-memory import needs every `fact_add` proposal
    still open, rejected or applied to recognise a file it has already proposed, whatever became
    of that proposal, while still leaving out a non-`fact_add` op and a `stale` one (the write
    never happened, so a retry is wanted, not a free skip)."""
    store = ProposalStore(service.store)
    workspace = str(uuid.uuid4())
    _registered(service.store, BOT, workspace)
    run = store.start_run(workspace, BOT, "import", "user", None, stamp(NOW))
    facts = [_proposal(f"Fact {n}") for n in range(70)]
    lesson = Proposal("lesson_add", _lesson("Case"), (), "why")
    store.add(run, [*facts, lesson], stamp(NOW))
    store.finish_run(run.run_id, reason="", episodes=0, proposed=71, rejected=0, now=stamp(NOW))

    decisions = store.fact_add_notes(BOT)
    assert len(decisions) == 70  # every fact_add, past listing's 60-open window
    assert {d.op for d in decisions} == {"fact_add"}

    store.decide(decisions[0].proposal_id, expected="open", state="rejected", now=stamp(NOW))
    store.decide(decisions[1].proposal_id, expected="open", state="applied", now=stamp(NOW))
    store.decide(decisions[2].proposal_id, expected="open", state="stale", now=stamp(NOW))
    after = store.fact_add_notes(BOT)
    assert len(after) == 69  # open, rejected and applied all still count; the stale one does not
    assert {d.state for d in after} == {"open", "rejected", "applied"}


def test_a_removed_bot_gets_no_run_and_no_proposal(service: BotService) -> None:
    bot = _bot(service)
    store = ProposalStore(service.store)
    who = (bot["workspace_id"], bot["bot_id"])
    run = store.start_run(*who, "dream", "user", None, stamp(NOW))
    service.remove(bot["bot_id"], bot["state_revision"])
    for proposals in ([_proposal()], []):  # with none, the caller still learns the run is gone
        with pytest.raises(ProposalError, match="not_found"):
            store.add(run, proposals, stamp(NOW))
    with pytest.raises(ProposalError, match="not_found"):
        store.start_run(*who, "dream", "user", None, stamp(NOW))
    with service.store._connection() as connection:
        for table in ("bot_proposals", "bot_runs"):
            assert connection.execute(f"SELECT count(*) FROM {table}").fetchone() == (0,)


@pytest.mark.parametrize("scored", [False, True])
def test_a_rejected_retirement_wakes_a_lesson_for_sixty_days(
    service: BotService, monkeypatch: pytest.MonkeyPatch, scored: bool
) -> None:
    monkeypatch.setattr(bot_proposals, "MAX_RUNS_PER_BOT", 1)
    monkeypatch.setattr(bot_proposals, "MAX_DECIDED_PER_BOT", 1)
    store = ProposalStore(service.store)
    workspace = str(uuid.uuid4())
    _registered(service.store, BOT, workspace)
    item = _item(_lesson("Case"), creator=creator_for(BOT), created="2026-01-01T00:00:00.000Z")
    memory_id = item.fields.id
    if scored:  # judged harmful more often than helpful
        with service.store._connection(write=True) as connection:
            connection.execute(
                "INSERT INTO bot_lesson_stats VALUES (?,?,?,6,1,4,?)",
                (workspace, memory_id, BOT, stamp(NOW)),
            )

    def proposed(now: datetime) -> list[Proposal]:
        stats = store.stats(workspace, BOT)
        records = views([item], BOT, with_profile=False)
        return dormant_retirements(records, {memory_id: item}, stats, now, open_targets=())

    (retire,) = proposed(NOW)
    run = store.start_run(workspace, BOT, "dream", "auto", None, stamp(NOW))
    store.add(run, [retire], stamp(NOW))
    store.finish_run(run.run_id, reason="", episodes=1, proposed=1, rejected=0, now=stamp(NOW))
    (stored,) = store.listing(BOT)
    store.decide(stored.proposal_id, expected="open", state="rejected", now=stamp(NOW))
    for n in range(1, 4):  # newer runs and decisions push the old ones past the limits
        later = store.start_run(workspace, BOT, "dream", "auto", None, _at(n))
        store.add(later, [_proposal(f"Fact {n}")], _at(n))
        store.finish_run(later.run_id, reason="", episodes=1, proposed=1, rejected=0, now=_at(n))
        (fact,) = (p for p in store.listing(BOT) if p.state == "open")
        store.decide(fact.proposal_id, expected="open", state="rejected", now=_at(n))

    assert compose([item], BOT, store.stats(workspace, BOT), NOW).lesson_ids == (memory_id,)
    last = NOW + timedelta(days=DORMANT_DAYS)
    assert proposed(last) == []
    assert not dormant(item, store.stats(workspace, BOT)[memory_id], last)
    assert [p.target_id for p in proposed(last + timedelta(seconds=1))] == [memory_id]


def _recorded(
    store: EpisodeStore, workspace: str, lesson: str, minute: int, session: str | None = None
) -> Episode:
    """A finished turn that recalled `lesson`, recorded as the app would."""
    finished = stamp(NOW + timedelta(minutes=minute))
    episode = Episode(
        str(uuid.uuid4()),
        workspace,
        BOT,
        session or str(uuid.uuid4()),
        "main",
        finished,
        finished,
        "success",
        False,
        1,
        (lesson,),
        False,
    )
    store.record(episode)
    return episode


def _score(lesson: str, verdict: str, episode: Episode) -> Score:
    return Score(lesson, cast(Any, verdict), episode.episode_id, episode.session_id)


def test_scores_count_beside_uses(service: BotService) -> None:
    store = ProposalStore(service.store)
    episodes = EpisodeStore(service.store)
    workspace, lesson = str(uuid.uuid4()), str(uuid.uuid4())
    first, second, third = (_recorded(episodes, workspace, lesson, n) for n in range(3))
    counted = store.score(
        workspace,
        BOT,
        [
            _score(lesson, "helpful", first),
            _score(lesson, "harmful", second),
            _score(lesson, "helpful", third),
        ],
        stamp(NOW),
    )
    assert counted == 3
    assert store.stats(workspace, BOT) == {lesson: LessonStat(3, 2, 1, third.finished_at)}
    assert store.helpful_sessions(workspace, BOT) == {lesson: 2}


def test_a_score_counts_once_per_lesson_and_kept_episode(
    service: BotService, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-5: the same (lesson, episode) twice, in two calls or one, counts once, and the first
    verdict wins. AC-6: an episode not kept counts nothing, and a pruned episode's ledger rows go
    at the next `score`."""
    store = ProposalStore(service.store)
    episodes = EpisodeStore(service.store)
    workspace, lesson = str(uuid.uuid4()), str(uuid.uuid4())
    first = _recorded(episodes, workspace, lesson, 0)
    helpful = _score(lesson, "helpful", first)
    assert store.score(workspace, BOT, [helpful], stamp(NOW)) == 1
    assert store.score(workspace, BOT, [helpful, _score(lesson, "harmful", first)], stamp(NOW)) == 0
    second = _recorded(episodes, workspace, lesson, 1)
    again = _score(lesson, "harmful", second)
    assert store.score(workspace, BOT, [again, again], stamp(NOW)) == 1
    assert store.stats(workspace, BOT)[lesson] == LessonStat(2, 1, 1, second.finished_at)

    gone = Score(lesson, "helpful", str(uuid.uuid4()), str(uuid.uuid4()))
    assert store.score(workspace, BOT, [gone], stamp(NOW)) == 0
    assert store.stats(workspace, BOT)[lesson] == LessonStat(2, 1, 1, second.finished_at)

    def ledger() -> list[tuple[str, str, str]]:
        with service.store._connection() as connection:
            rows = connection.execute(
                "SELECT episode_id,session_id,verdict FROM bot_lesson_scores"
            ).fetchall()
        return sorted(tuple(row) for row in rows)

    assert ledger() == sorted(
        [
            (first.episode_id, first.session_id, "helpful"),
            (second.episode_id, second.session_id, "harmful"),
        ]
    )
    other_bot, other_lesson = str(uuid.uuid4()), str(uuid.uuid4())
    theirs = Episode(
        str(uuid.uuid4()),
        workspace,
        other_bot,
        str(uuid.uuid4()),
        "main",
        stamp(NOW),
        stamp(NOW),
        "success",
        False,
        1,
        (other_lesson,),
        False,
    )
    episodes.record(theirs)
    assert (
        store.score(workspace, other_bot, [_score(other_lesson, "helpful", theirs)], stamp(NOW))
        == 1
    )
    other_stats = store.stats(workspace, other_bot)
    monkeypatch.setattr(bot_episodes, "MAX_EPISODES_PER_BOT", 1)
    _recorded(episodes, workspace, str(uuid.uuid4()), 2)  # keeps only this newest episode
    assert len(ledger()) == 3  # nothing scored since
    assert store.score(workspace, BOT, [], stamp(NOW)) == 0
    # the prune is scoped to the scoring Bot: the other Bot's row and counters stay
    assert ledger() == [(theirs.episode_id, theirs.session_id, "helpful")]
    assert store.stats(workspace, other_bot) == other_stats
    assert store.stats(workspace, BOT)[lesson] == LessonStat(2, 1, 1, second.finished_at)


class _Bots:
    def __init__(self, workspace_id: str) -> None:
        self.workspace_id = workspace_id

    def get(self, bot_id: str) -> dict[str, Any]:
        return {"bot_id": bot_id, "workspace_id": self.workspace_id, "profile": None}


def _learning(
    harness: Harness, tmp_path: Path, *, tasks: set[asyncio.Task[Any]] | None = None
) -> BotLearning:
    harness.spaces.spaces[harness.wid].persistent = True
    _registered(harness.store, BOT, harness.wid)
    return BotLearning(
        harness.store,
        cast(Any, harness.spaces),
        cast(Any, _Bots(harness.wid)),
        harness.service,
        harness.vault,
        tmp_path / "data",
        tasks=tasks if tasks is not None else set(),
        now=lambda: datetime.fromtimestamp(NOON / 1e9, UTC),  # the memory service's clock
    )


def _with_app_records(harness: Harness, tmp_path: Path) -> BotLearning:
    from viki_agent.messaging.bot_records import app_records

    learning = _learning(harness, tmp_path)
    learning.data_dir.mkdir(exist_ok=True)
    learning.app_records = app_records(
        learning.workspaces, harness.store, learning.data_dir, harness.proposals
    )
    return learning


def _hook_input(tool: str) -> HookInput:
    return cast(HookInput, {"hook_event_name": "PreToolUse", "tool_name": tool, "tool_input": {}})


@pytest.mark.parametrize("tool", ["mcp__notes__read", "ReadMcpResourceTool"])
@pytest.mark.parametrize("off", [False, True])
async def test_only_mcp_calls_the_gate_passes_mark_the_session(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, tool: str, off: bool
) -> None:
    harness = _harness(tmp_path, "ordinary")
    tasks: set[asyncio.Task[Any]] = set()
    learning = _learning(harness, tmp_path, tasks=tasks)
    info = SessionInfo(BOT, harness.wid, "main")
    monkeypatch.setattr(learning.episodes, "session", lambda _: info)
    fence = learning.fence(
        SESSION, mcp_off=lambda _: McpOff(all=off, names=frozenset()), own=lambda _: frozenset()
    )
    assert fence is not None
    learning.observe(SESSION, _envelope("turn.started"))
    learning.observe(SESSION, _envelope("tool.started", tool=tool))
    decision = await fence.gate(_hook_input(tool), "tool", cast(HookContext, {"signal": None}))
    assert bool(decision) is off
    learning.observe(SESSION, _envelope("turn.done", status="success"))
    await asyncio.gather(*tasks)
    assert learning.episodes.tainted(SESSION) is not off
    (episode,) = learning.episodes.episodes(BOT, limit=10, include_tainted=True)
    assert episode.tools == 1 and episode.tainted is not off


def _bound_learning(service: BotService, tasks: set[asyncio.Task[Any]]) -> BotLearning:
    return BotLearning(
        service.store,
        service.workspaces,
        service,
        cast(Any, None),  # Resolving the fence needs no memory records.
        vault_module.VaultService(service.workspaces),
        service.store.path.parent,
        tasks=tasks,
        now=lambda: NOW,
    )


@pytest.mark.parametrize("runtime", ["claude", "codex"])
async def test_a_bot_fence_observes_codex_marks_without_recording_turns(
    service: BotService, runtime: str
) -> None:
    bot = _bot(service)
    sid = _owned_chat(service, bot)
    with service.store._connection(write=True) as db:
        db.execute(
            "UPDATE session_profile_bindings SET runtime=? WHERE session_id=?", (runtime, sid)
        )
    tasks: set[asyncio.Task[Any]] = set()
    learning = _bound_learning(service, tasks)
    own_calls: list[str] = []

    def names(session_id: str) -> frozenset[str]:
        own_calls.append(session_id)
        return frozenset({"viki_a"})

    fence = learning.fence(sid, mcp_off=lambda _: McpOff(all=False, names=frozenset()), own=names)
    assert fence is not None
    root = Path(service.workspaces.get(bot["workspace_id"]).root.display)
    assert fence.roots.vault == fence.roots.cwd == root
    assert own_calls == ([sid] if runtime == "claude" else [])
    assert (learning.recorder.watching(sid) is None) == (runtime == "codex")
    target = str(root / "CLAUDE.md")
    assert await fence.check_write([target], sid) is None
    learning.observe(sid, _envelope("turn.started"))
    learning.observe(sid, _envelope("tool.started", tool="WebSearch"))
    learning.observe(sid, _envelope("turn.done", status="success"))
    learning.observe(sid, _envelope("session.closed", reason="requested"))
    await asyncio.gather(*tasks)
    assert learning.episodes.tainted(sid)
    assert await fence.check_write([target], sid) == MSG_TAINTED
    episodes = learning.episodes.episodes(bot["bot_id"], limit=10, include_tainted=True)
    assert len(episodes) == (1 if runtime == "claude" else 0)


def test_a_bot_fence_refuses_an_unrecognized_binding(service: BotService) -> None:
    bot = _bot(service)
    sid = _owned_chat(service, bot)
    with service.store._connection(write=True) as db:
        db.execute(
            "UPDATE session_profile_bindings SET runtime='unreadable' WHERE session_id=?", (sid,)
        )
    learning = _bound_learning(service, set())
    with pytest.raises(LearningError, match="binding_unavailable"):
        learning.fence(
            sid, mcp_off=lambda _: McpOff(all=False, names=frozenset()), own=lambda _: frozenset()
        )
    assert learning.recorder.watching(sid) is None


def test_a_bot_fence_refuses_a_failed_binding_read(
    service: BotService, monkeypatch: pytest.MonkeyPatch
) -> None:
    learning = _bound_learning(service, set())

    def unavailable(_: str) -> None:
        raise OSError("unavailable")

    monkeypatch.setattr(learning.episodes, "session", unavailable)
    with pytest.raises(LearningError, match="binding_unavailable"):
        learning.fence(
            SESSION,
            mcp_off=lambda _: McpOff(all=False, names=frozenset()),
            own=lambda _: frozenset(),
        )
    assert learning.recorder.watching(SESSION) is None


async def test_a_new_fence_reads_a_mark_from_an_earlier_process(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    harness = _harness(tmp_path, "ordinary")
    info = SessionInfo(BOT, harness.wid, "main")
    _learning(harness, tmp_path).episodes.mark_tainted(SESSION, info, "web", stamp(NOW))
    resumed = _learning(harness, tmp_path)
    monkeypatch.setattr(resumed.episodes, "session", lambda _: info)
    fence = resumed.fence(
        SESSION, mcp_off=lambda _: McpOff(all=False, names=frozenset()), own=lambda _: frozenset()
    )
    assert fence is not None
    call = cast(
        HookInput,
        {"tool_name": "Write", "tool_input": {"file_path": str(harness.root / "CLAUDE.md")}},
    )
    answer = cast(
        dict[str, Any], await fence.fence(call, "new", cast(HookContext, {"signal": None}))
    )
    assert answer["hookSpecificOutput"]["permissionDecisionReason"] == MSG_TAINTED


async def test_the_fence_gates_mcp_by_the_sessions_bot_and_its_own_servers(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    harness = _harness(tmp_path, "protected")  # app servers launch here too, so gated here too
    learning = _learning(harness, tmp_path)
    asked: list[str] = []
    own_reads: list[str] = []

    def mcp_off(bot_id: str) -> McpOff:
        asked.append(bot_id)
        return McpOff(all=True, names=frozenset())

    def own(session_id: str) -> frozenset[str]:
        own_reads.append(session_id)
        return frozenset({"viki_x"})

    assert learning.fence(SESSION, mcp_off=mcp_off, own=own) is None
    assert own_reads == []

    info = SessionInfo(BOT, harness.wid, "main")
    monkeypatch.setattr(learning.episodes, "session", lambda sid: info if sid == SESSION else None)
    fence = learning.fence(SESSION, mcp_off=mcp_off, own=own)
    assert fence is not None and own_reads == [SESSION]
    context = cast(HookContext, {"signal": None})
    assert await fence.gate(_hook_input("mcp__viki_x__search"), "t1", context) == {}
    denied = cast(dict[str, Any], await fence.gate(_hook_input("mcp__notes__x"), "t2", context))
    assert denied["hookSpecificOutput"]["permissionDecisionReason"] == MSG_MCP_ALL
    assert asked == [BOT]


async def test_a_session_with_a_task_row_gets_the_card_run_fence(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    harness = _harness(tmp_path, "ordinary")
    learning = _learning(harness, tmp_path)
    info = SessionInfo(BOT, harness.wid, "main")
    monkeypatch.setattr(learning.episodes, "session", lambda _sid: info)
    fence = learning.fence(
        SESSION, mcp_off=lambda _b: McpOff(all=False, names=frozenset()), own=lambda _s: frozenset()
    )
    assert fence is not None
    context = cast(HookContext, {"signal": None})
    call = cast(
        HookInput,
        {
            "hook_event_name": "PreToolUse",
            "tool_name": "Write",
            "tool_input": {"file_path": str(harness.root / "AGENTS.md"), "content": "x"},
            "session_id": SESSION,
        },
    )
    assert await fence.fence(call, "t1", context) == {}
    with harness.store._connection(write=True) as connection:
        connection.execute(
            "INSERT INTO card_runs(run_id,workspace_id,bot_id,session_id,thread_id,"
            "card_key,ref,kind,review_key,state,started_at,ended_at) VALUES "
            "(?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                str(uuid.uuid4()),
                harness.wid,
                BOT,
                SESSION,
                None,
                "a" * 64,
                "kanban/card.md",
                "task",
                None,
                "live",
                stamp(NOW),
                None,
            ),
        )
    denied = cast(dict[str, Any], await fence.fence(call, "t2", context))
    assert denied["hookSpecificOutput"]["permissionDecisionReason"] == MSG_CARD_RUN
    assert not learning.episodes.tainted(SESSION)
    other = str(uuid.uuid4())
    elsewhere = SessionInfo(BOT, str(uuid.uuid4()), "main")
    learning.episodes.mark_tainted(str(uuid.uuid4()), elsewhere, "web", stamp(NOW))
    assert not fence.is_tainted()
    learning.episodes.mark_tainted(other, info, "web", stamp(NOW))
    marked = cast(dict[str, Any], await fence.fence(call, "t3", context))
    assert marked["hookSpecificOutput"]["permissionDecisionReason"] == MSG_TAINTED
    assert learning.untaint(other) and not fence.is_tainted()


def test_a_session_whose_own_servers_cannot_be_read_gets_no_fence(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    harness = _harness(tmp_path, "ordinary")
    learning = _learning(harness, tmp_path)
    info = SessionInfo(BOT, harness.wid, "main")
    monkeypatch.setattr(learning.episodes, "session", lambda _sid: info)

    def broken(_session_id: str) -> frozenset[str]:
        raise OSError("store")

    with pytest.raises(OSError, match="store"):
        learning.fence(SESSION, mcp_off=lambda _b: McpOff(all=False, names=frozenset()), own=broken)
    assert learning.recorder.watching(SESSION) is None


def _open(learning: BotLearning, harness: Harness, proposal: Proposal) -> str:
    run = learning.proposals.start_run(harness.wid, BOT, "dream", "user", None, stamp(NOW))
    before = {s.proposal_id for s in learning.proposals.listing(BOT)}
    learning.proposals.add(run, [proposal], stamp(NOW))
    (opened,) = {s.proposal_id for s in learning.proposals.listing(BOT)} - before
    return opened


async def test_an_approved_lesson_is_written_approved_and_can_be_undone(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    harness = _harness(tmp_path, "ordinary")
    learning = _learning(harness, tmp_path)
    claim = _lesson("Quoting a paper's number")
    proposal_id = _open(learning, harness, _proposal(claim, "lesson_add"))

    assert await learning.apply(proposal_id) == "applied"
    memory_id = result_id(proposal_id)
    record = harness.parsed(memory_id)
    assert record.fields.creator == creator_for(BOT) and record.fields.kind == "assistant"
    assert record.fields.sources == (SessionSource(SESSION),)
    assert harness.states() == {memory_id: "active"}
    assert "Quoting a paper" in learning.recall_text(harness.wid, BOT, SESSION)
    assert learning._recalled[SESSION] == (memory_id,)
    with monkeypatch.context() as patch:  # a start that gets no lesson used none
        patch.setattr(learning.proposals, "stats", Mock(side_effect=StateError("busy")))
        assert learning.recall_text(harness.wid, BOT, SESSION) == ""
    assert SESSION not in learning._recalled
    with pytest.raises(LearningError, match="conflict"):
        await learning.apply(proposal_id)

    await learning.undo(proposal_id)
    assert harness.states() == {memory_id: "retired"}
    assert learning.proposals.get(proposal_id).state == "undone"


async def test_a_changed_target_makes_a_proposal_stale(tmp_path: Path) -> None:
    harness = _harness(tmp_path, "ordinary")
    learning = _learning(harness, tmp_path)
    target, revision = harness.record(kind="assistant")
    retire = Proposal("record_retire", "", (), "dormant", target, revision, "old")
    proposal_id = _open(learning, harness, retire)
    path = harness.path(target)
    path.write_bytes(path.read_bytes().replace(b"tea", b"Tea"))

    assert await learning.apply(proposal_id) == "stale"
    assert learning.proposals.get(proposal_id).state == "stale"


async def test_a_replacement_keeps_its_owner_and_names_the_old_record(tmp_path: Path) -> None:
    harness = _harness(tmp_path, "ordinary")
    learning = _learning(harness, tmp_path)
    target = str(uuid.uuid4())
    fields = Fields(target, "assistant", "vault", "approved", CREATED, creator=creator_for(BOT))
    revision = harness.write(f"memory/{target}.md", compose_record(fields, "Prefers tea").encode())
    supersede = Proposal(
        "record_supersede",
        "Prefers green tea",
        (Evidence("e", SESSION, "q"),),
        "w",
        target,
        revision,
        "old",
    )
    proposal_id = _open(learning, harness, supersede)

    assert await learning.apply(proposal_id) == "applied"
    stored = learning.proposals.get(proposal_id)
    assert stored.result_id is not None
    new = harness.parsed(stored.result_id)
    assert new.fields.supersedes == target and new.fields.creator == creator_for(BOT)
    assert harness.parsed(target).fields.status == "retired"


async def test_a_protected_vault_needs_an_app_store_for_approval(tmp_path: Path) -> None:
    harness = _harness(tmp_path, "protected")
    learning = _learning(harness, tmp_path)
    proposal_id = _open(learning, harness, _proposal())
    with pytest.raises(LearningError, match="vault_not_ordinary"):
        await learning.apply(proposal_id)
    assert learning.proposals.get(proposal_id).state == "open"


async def _apply_outside_vault(tmp_path: Path, policy: str) -> None:
    harness = _harness(tmp_path, policy, memory=False)
    learning = _with_app_records(harness, tmp_path)
    before = tree(harness.root)
    proposal_id = _open(learning, harness, _proposal(_lesson("Quoting a paper"), "lesson_add"))
    assert await learning.apply(proposal_id) == "applied"
    assert tree(harness.root) == before
    assert learning.overview(BOT)["records_kept"] == "app"
    assert "Quoting a paper" in learning.recall_text(harness.wid, BOT, SESSION)
    (record,) = learning.records(harness.wid)
    assert record.fields.id == result_id(proposal_id) and record.state == "active"
    path = next(learning.data_dir.rglob(f"{record.fields.id}.md"))
    original = path.read_bytes()
    await learning.undo(proposal_id)
    assert learning.records(harness.wid)[0].state == "retired"
    path.write_bytes(original)
    assert learning.records(harness.wid)[0].state == "pending"
    assert "Quoting a paper" not in learning.recall_text(harness.wid, BOT, SESSION)
    assert tree(harness.root) == before


async def test_a_protected_vault_keeps_an_applied_lesson_in_the_data_folder(tmp_path: Path) -> None:
    await _apply_outside_vault(tmp_path, "protected")


async def test_an_existing_readonly_vault_learns_the_same_way(tmp_path: Path) -> None:
    await _apply_outside_vault(tmp_path, "existing_readonly")


async def _cut_after_save(
    learning: BotLearning, proposal_id: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    def interrupted(*args: Any, **kwargs: Any) -> None:
        raise RuntimeError("interrupted after saving")

    with monkeypatch.context() as cut:
        cut.setattr(learning.proposals, "decide", interrupted)
        with pytest.raises(RuntimeError, match="interrupted after saving"):
            await learning.apply(proposal_id)
    assert learning.proposals.get(proposal_id).state == "open"


@pytest.mark.parametrize(
    ("first", "second"), [("protected", "ordinary"), ("ordinary", "protected")]
)
async def test_retry_after_a_policy_change_finds_the_original_save(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, first: str, second: str
) -> None:
    harness = _harness(tmp_path, first)
    learning = _with_app_records(harness, tmp_path)
    proposal_id = _open(learning, harness, _proposal())
    await _cut_after_save(learning, proposal_id, monkeypatch)
    before = tree(harness.root), tree(learning.data_dir)
    workspace = harness.spaces.get(harness.wid)
    workspace.policy = second
    workspace.policy_revision += 1
    assert await learning.apply(proposal_id) == "applied"
    assert (tree(harness.root), tree(learning.data_dir)) == before
    (record,) = learning.records(harness.wid)
    assert record.fields.id == result_id(proposal_id) and record.state == "active"
    if second == "protected":
        with pytest.raises(LearningError, match="vault_protected"):
            await learning.undo(proposal_id)
        assert tree(harness.root) == before[0]
        workspace.policy = "ordinary"
        workspace.policy_revision += 1
    await learning.undo(proposal_id)
    assert [item.state for item in learning.records(harness.wid)] == ["retired"]


@pytest.mark.parametrize(
    ("next_policy", "altered"),
    [("protected", False), ("ordinary", False), ("ordinary", True)],
)
async def test_retry_after_app_publication_recovers_only_its_exact_unreviewed_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, next_policy: str, altered: bool
) -> None:
    harness = _harness(tmp_path, "protected", memory=False)
    learning = _with_app_records(harness, tmp_path)
    assert learning.app_records is not None
    proposal_id = _open(learning, harness, _proposal())
    before = tree(harness.root)

    def interrupted(*args: Any) -> None:
        raise RuntimeError("interrupted before review")

    with monkeypatch.context() as cut:
        cut.setattr(learning.app_records, "_review", interrupted)
        with pytest.raises(RuntimeError, match="interrupted before review"):
            await learning.apply(proposal_id)
    (item,) = learning.records(harness.wid)
    assert item.state == "pending"
    (path,) = learning.data_dir.rglob(f"{item.fields.id}.md")
    if altered:
        path.write_bytes(path.read_bytes().replace(b"arXiv", b"different"))
    data = path.read_bytes()
    harness.spaces.get(harness.wid).policy = next_policy
    assert await learning.apply(proposal_id) == ("stale" if altered else "applied")
    (item,) = learning.records(harness.wid)
    assert item.state == ("pending" if altered else "active")
    assert path.read_bytes() == data and tree(harness.root) == before


async def test_pending_vault_record_waits_for_write_permission_before_recovery(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    harness = _harness(tmp_path, "ordinary")
    learning = _with_app_records(harness, tmp_path)
    proposal_id = _open(learning, harness, _proposal())
    with monkeypatch.context() as cut:
        cut.setattr(harness.service, "_review", lambda *args: None)
        await _cut_after_save(learning, proposal_id, monkeypatch)
    assert learning.records(harness.wid)[0].state == "pending"
    before = tree(harness.root), tree(learning.data_dir)
    harness.spaces.get(harness.wid).policy = "protected"
    with pytest.raises(LearningError, match="vault_protected"):
        await learning.apply(proposal_id)
    assert (tree(harness.root), tree(learning.data_dir)) == before
    harness.spaces.get(harness.wid).policy = "ordinary"
    assert await learning.apply(proposal_id) == "applied"
    (item,) = learning.records(harness.wid)
    assert item.state == "active"


@pytest.mark.parametrize("collision", ["pending", "different", "duplicate", "invalid"])
async def test_a_mismatched_or_ambiguous_result_refuses_retry(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, collision: str
) -> None:
    harness = _harness(tmp_path, "protected")
    learning = _with_app_records(harness, tmp_path)
    proposal_id = _open(learning, harness, _proposal())
    await _cut_after_save(learning, proposal_id, monkeypatch)
    memory_id = result_id(proposal_id)
    (path,) = learning.data_dir.rglob(f"{memory_id}.md")
    if collision == "duplicate":
        harness.write(f"memory/{memory_id}.md", path.read_bytes())
    elif collision == "invalid":
        path.write_bytes(b"unrelated note")
    else:
        data = path.read_bytes().replace(b"arXiv", b"different")
        path.write_bytes(data)
        if collision == "different":
            assert learning.app_records is not None
            (item,) = learning.app_records.list(harness.wid).items
            learning.app_records._review(harness.wid, memory_id, item.sha256)
    harness.spaces.get(harness.wid).policy = "ordinary"
    before = tree(harness.root), tree(learning.data_dir)
    assert await learning.apply(proposal_id) == "stale"
    assert (tree(harness.root), tree(learning.data_dir)) == before


async def test_undo_of_a_record_changed_by_hand_says_so(tmp_path: Path) -> None:
    harness = _harness(tmp_path, "ordinary")
    learning = _learning(harness, tmp_path)
    proposal_id = _open(learning, harness, _proposal())
    assert await learning.apply(proposal_id) == "applied"
    ref = f"memory/{result_id(proposal_id)}.md"
    harness.write(ref, (harness.root / ref).read_bytes() + b"One more line.\n")
    before = tree(harness.root)
    with pytest.raises(LearningError, match="record_changed"):
        await learning.undo(proposal_id)
    assert learning.proposals.get(proposal_id).state == "applied"
    assert tree(harness.root) == before


async def test_undo_refuses_a_duplicate_result_in_a_partial_vault_scan(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    harness = _harness(tmp_path, "protected")
    learning = _with_app_records(harness, tmp_path)
    proposal_id = _open(learning, harness, _proposal())
    assert await learning.apply(proposal_id) == "applied"
    memory_id = result_id(proposal_id)
    (path,) = learning.data_dir.rglob(f"{memory_id}.md")
    harness.write(f"memory/{memory_id}.md", path.read_bytes())
    before = tree(harness.root), tree(learning.data_dir)
    monkeypatch.setattr(vault_module, "MAX_ENTRIES", 0)
    with pytest.raises(LearningError, match="record_changed"):
        await learning.undo(proposal_id)
    assert learning.proposals.get(proposal_id).state == "applied"
    assert (tree(harness.root), tree(learning.data_dir)) == before


@pytest.mark.parametrize(
    ("policy", "refusal"), [("protected", "vault_protected"), ("existing_readonly", "read_only")]
)
async def test_a_protected_vault_refuses_an_owner_fact(
    tmp_path: Path, policy: str, refusal: str
) -> None:
    harness = _harness(tmp_path, policy)
    learning = _with_app_records(harness, tmp_path)
    before = tree(harness.root)
    proposal_id = _open(learning, harness, _proposal("I prefer tea", "profile_add"))
    with pytest.raises(LearningError, match=refusal):
        await learning.apply(proposal_id)
    assert learning.proposals.get(proposal_id).state == "open"
    assert not learning.records(harness.wid) and tree(harness.root) == before


def test_recall_takes_owner_records_from_the_vault_only(tmp_path: Path) -> None:
    harness = _harness(tmp_path, "protected")
    learning = _learning(harness, tmp_path)
    target, revision = harness.record(claim="The owner speaks Spanish")
    harness.service._review(harness.wid, target, revision)
    app = (
        _item("The owner speaks English", creator=None),
        _item("The team uses a shared folder", creator=creator_for(BOT)),
    )
    learning.app_records = cast(Any, SimpleNamespace(complete=lambda _: app))
    text = learning.recall_text(harness.wid, BOT, SESSION)
    assert "Spanish" in text and "shared folder" in text and "English" not in text


async def test_a_supersede_is_written_where_its_target_lives(tmp_path: Path) -> None:
    harness = _harness(tmp_path, "protected")
    learning = _with_app_records(harness, tmp_path)
    before = tree(harness.root)
    added = _open(learning, harness, _proposal())
    assert await learning.apply(added) == "applied"
    (old,) = learning.records(harness.wid)
    harness.spaces.get(harness.wid).policy = "ordinary"
    assert learning.overview(BOT)["records_kept"] == "vault"
    proposal_id = _open(
        learning,
        harness,
        Proposal(
            "record_supersede",
            "The lab uses DOIs",
            (Evidence("e", SESSION, "q"),),
            "w",
            old.fields.id,
            old.sha256,
            old.claim,
        ),
    )
    assert await learning.apply(proposal_id) == "applied"
    assert {i.claim: i.state for i in learning.records(harness.wid)} == {
        old.claim: "retired",
        "The lab uses DOIs": "active",
    }
    assert tree(harness.root) == before


async def test_a_protected_vault_cannot_retire_a_record_kept_in_it(tmp_path: Path) -> None:
    harness = _harness(tmp_path, "ordinary")
    learning = _with_app_records(harness, tmp_path)
    added = _open(learning, harness, _proposal())
    assert await learning.apply(added) == "applied"
    (old,) = learning.records(harness.wid)
    harness.spaces.get(harness.wid).policy = "protected"
    before = tree(harness.root)
    retire = Proposal("record_retire", "", (), "w", old.fields.id, old.sha256, old.claim)
    proposal_id = _open(learning, harness, retire)
    with pytest.raises(LearningError, match="vault_protected"):
        await learning.apply(proposal_id)
    with pytest.raises(LearningError, match="vault_protected"):
        await learning.undo(added)
    assert tree(harness.root) == before


def test_import_reads_earlier_files_from_the_data_folder(tmp_path: Path) -> None:
    harness = _harness(tmp_path, "protected")
    learning = _with_app_records(harness, tmp_path)
    harness.write(f"bot-memory/{BOT}/vault.md", b"This file belongs to the vault")
    folder = learning.data_dir / "bot-memory" / harness.wid / BOT
    folder.mkdir(parents=True)
    (folder / "tea.md").write_bytes(b"Earlier note about tea")
    (folder / "MEMORY.md").write_bytes(b"Index")
    assert learning.overview(BOT)["legacy_files"] == 1
    learning.import_legacy(BOT)
    (proposal,) = learning.proposals.listing(BOT)
    assert proposal.body["claim"] == "Earlier note about tea"
    assert proposal.body["notes"][0]["note"] == f"bot-memory/{BOT}/tea.md"


def test_open_lists_every_bots_open_proposals(tmp_path: Path) -> None:
    harness = _harness(tmp_path, "ordinary")
    learning = _learning(harness, tmp_path)
    _open(learning, harness, _proposal())
    other, elsewhere, unlinked = (str(uuid.uuid4()) for _ in range(3))
    _registered(harness.store, other, harness.wid)
    run = learning.proposals.start_run(harness.wid, other, "reflect", "user", None, stamp(NOW))
    learning.proposals.add(
        run, [Proposal("fact_add", "Second", (Evidence("e", unlinked, "other"),), "w")], stamp(NOW)
    )
    with harness.store._connection(write=True) as connection:
        for wid, bot, session in [(harness.wid, BOT, SESSION), (elsewhere, other, unlinked)]:
            connection.execute(
                "INSERT INTO card_runs(run_id,workspace_id,bot_id,session_id,thread_id,"
                "card_key,ref,kind,review_key,state,started_at,ended_at) VALUES "
                "(?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    str(uuid.uuid4()),
                    wid,
                    bot,
                    session,
                    None,
                    "a" * 64,
                    "kanban/card.md",
                    "task",
                    None,
                    "live",
                    stamp(NOW),
                    None,
                ),
            )
    opened = learning.open_proposals()
    assert opened["workspace_id"] == harness.wid
    first, second = opened["proposals"]
    assert (first["bot_id"], second["bot_id"]) == (BOT, other)
    assert first["evidence"] == [
        {"session_id": SESSION, "quote": "copied quote", "card": "kanban/card.md"}
    ]
    assert second["evidence"] == [{"session_id": unlinked, "quote": "other", "card": None}]
    harness.spaces.get(harness.wid).persistent = False
    assert learning.overview(BOT)["records_kept"] is None
    with pytest.raises(LearningError, match="vault_not_ordinary"):
        learning.open_proposals()


def test_earlier_memory_files_become_open_fact_proposals(tmp_path: Path) -> None:
    harness = _harness(tmp_path, "ordinary")
    learning = _learning(harness, tmp_path)
    folder = f"bot-memory/{BOT}"
    harness.write(f"{folder}/MEMORY.md", b"- [Tea](tea.md)\n")
    digest = harness.write(f"{folder}/tea.md", b"---\nname: tea\n---\nPrefers tea\r\n\r\n")
    harness.write(f"{folder}/empty.md", b"---\nname: x\n---\n")

    run = learning.import_legacy(BOT)
    (proposal,) = learning.proposals.listing(BOT)
    assert proposal.body["claim"] == "Prefers tea"
    assert proposal.body["notes"] == [{"note": f"{folder}/tea.md", "sha256": digest}]
    assert learning.proposals.runs(BOT)[0].run_id == run.run_id
    with pytest.raises(LearningError, match="nothing_to_import"):
        learning.import_legacy(str(uuid.uuid4()))


def _finished(learning: BotLearning, run: Any) -> Any:
    """`run` re-read after `finish_run`: `import_legacy` answers the row as `start_run` left it,
    proposed and rejected still 0, since `finish_run` updates the stored row, not that object."""
    return next(r for r in learning.proposals.runs(BOT) if r.run_id == run.run_id)


async def test_more_than_forty_earlier_files_import_over_two_calls(tmp_path: Path) -> None:
    """F1: a Bot with more files than MAX_IMPORT_FILES gets the rest on a later import, once the
    first batch is decided - not a card stuck forever at the same 40."""
    harness = _harness(tmp_path, "ordinary")
    learning = _learning(harness, tmp_path)
    folder = f"bot-memory/{BOT}"
    for n in range(45):
        harness.write(f"{folder}/f{n:02d}.md", f"Earlier note topic{n} detail{n}\n".encode())

    first = _finished(learning, learning.import_legacy(BOT))
    assert (first.proposed, first.rejected) == (MAX_IMPORT_FILES, 0)
    first_open = [s for s in learning.proposals.listing(BOT) if s.state == "open"]
    assert {s.body["notes"][0]["note"] for s in first_open} == {
        f"{folder}/f{n:02d}.md" for n in range(40)
    }
    for stored in first_open:
        assert await learning.apply(stored.proposal_id) == "applied"

    second = _finished(learning, learning.import_legacy(BOT))
    assert (second.proposed, second.rejected) == (5, 0)  # the 40 applied ones are noted, not read
    second_open = [s for s in learning.proposals.listing(BOT) if s.state == "open"]
    assert {s.body["notes"][0]["note"] for s in second_open} == {
        f"{folder}/f{n:02d}.md" for n in range(40, 45)
    }


async def test_an_import_past_the_open_limit_says_so_and_offers_the_rest_later(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(bot_proposals, "MAX_OPEN_PER_BOT", 3)
    harness = _harness(tmp_path, "ordinary")
    learning = _learning(harness, tmp_path)
    for n in range(5):
        harness.write(f"bot-memory/{BOT}/f{n}.md", f"Earlier note topic{n} detail{n}\n".encode())

    first = _finished(learning, learning.import_legacy(BOT))
    assert (first.state, first.reason) == ("failed", "proposals_full")
    assert (first.proposed, first.rejected) == (3, 0)
    for stored in learning.proposals.listing(BOT):
        await learning.reject(stored.proposal_id)
    second = _finished(learning, learning.import_legacy(BOT))
    assert (second.state, second.proposed, second.rejected) == ("done", 2, 0)


def test_an_import_keeps_notes_that_differ_only_in_a_number(tmp_path: Path) -> None:
    harness = _harness(tmp_path, "ordinary")
    learning = _learning(harness, tmp_path)
    for name, price in (("a", "5000"), ("b", "6000"), ("c", "５０００")):
        harness.write(f"bot-memory/{BOT}/{name}.md", f"Ticket price: {price} yen\n".encode())
    run = _finished(learning, learning.import_legacy(BOT))
    assert (run.proposed, run.rejected) == (2, 1)
    assert {s.body["claim"] for s in learning.proposals.listing(BOT)} == {
        "Ticket price: 5000 yen",
        "Ticket price: 6000 yen",
    }


async def test_an_imported_note_is_never_too_long_to_apply_or_correct(tmp_path: Path) -> None:
    harness = _harness(tmp_path, "ordinary")
    learning = _learning(harness, tmp_path)
    for name, lines in (("fits", 186), ("long", 187)):
        text = "\n".join(f"{name} {n}" for n in range(lines))
        harness.write(f"bot-memory/{BOT}/{name}.md", text.encode())
    run = _finished(learning, learning.import_legacy(BOT))
    assert (run.proposed, run.rejected) == (1, 1)
    (proposal,) = learning.proposals.listing(BOT)
    assert proposal.body["claim"].startswith("fits 0\n")
    assert await learning.apply(proposal.proposal_id) == "applied"
    (item,) = learning.records(harness.wid)
    corrected = Proposal(
        "record_supersede",
        "Shorter now",
        (Evidence("e", SESSION, "q"),),
        "w",
        item.fields.id,
        item.sha256,
        item.claim,
    )
    # The old record keeps its text and gains a field.
    assert await learning.apply(_open(learning, harness, corrected)) == "applied"


def test_an_import_that_fails_ends_its_run(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    harness = _harness(tmp_path, "ordinary")
    learning = _learning(harness, tmp_path)
    harness.write(f"bot-memory/{BOT}/tea.md", b"Prefers tea\n")

    def refuse(*_: Any) -> int:
        raise ProposalError("unavailable")

    monkeypatch.setattr(learning.proposals, "add", refuse)
    with pytest.raises(ProposalError, match="unavailable"):
        learning.import_legacy(BOT)
    (run,) = learning.proposals.runs(BOT)
    assert (run.state, run.reason, run.proposed) == ("failed", "internal", 0)


async def test_a_rejected_import_is_not_re_proposed(tmp_path: Path) -> None:
    """F1: a file whose proposal the owner rejected stays rejected on a later import - its ref
    is noted, so the file is skipped before it can spend any of the read budget."""
    harness = _harness(tmp_path, "ordinary")
    learning = _learning(harness, tmp_path)
    folder = f"bot-memory/{BOT}"
    harness.write(f"{folder}/tea.md", b"Prefers tea over coffee\n")

    first = _finished(learning, learning.import_legacy(BOT))
    assert first.proposed == 1
    (proposal,) = [s for s in learning.proposals.listing(BOT) if s.state == "open"]
    await learning.reject(proposal.proposal_id)

    again = _finished(learning, learning.import_legacy(BOT))
    assert (again.proposed, again.rejected) == (0, 0)  # noted and skipped for free, not re-read
    assert [s.state for s in learning.proposals.listing(BOT) if s.op == "fact_add"] == ["rejected"]


async def test_more_than_twenty_rejected_files_all_stay_rejected(tmp_path: Path) -> None:
    """Merge review repro: `listing`'s 20-newest-decided window missed 20 of 40 rejected
    proposals, so a later import re-proposed them (proposed 25 instead of 5 on 45 files).
    `ProposalStore.fact_add_notes` is not windowed, so every rejection sticks."""
    harness = _harness(tmp_path, "ordinary")
    learning = _learning(harness, tmp_path)
    folder = f"bot-memory/{BOT}"
    for n in range(45):
        harness.write(f"{folder}/f{n:02d}.md", f"Earlier note topic{n} detail{n}\n".encode())

    first = _finished(learning, learning.import_legacy(BOT))
    assert first.proposed == MAX_IMPORT_FILES
    first_open = [s for s in learning.proposals.listing(BOT) if s.state == "open"]
    assert len(first_open) == MAX_IMPORT_FILES
    for stored in first_open:
        await learning.reject(stored.proposal_id)

    second = _finished(learning, learning.import_legacy(BOT))
    assert (second.proposed, second.rejected) == (5, 0)  # only the 5 never-proposed files are new
    second_open = {
        s.body["notes"][0]["note"] for s in learning.proposals.listing(BOT) if s.state == "open"
    }
    assert second_open == {f"{folder}/f{n:02d}.md" for n in range(40, 45)}


async def test_more_than_sixty_open_files_are_never_duplicated(tmp_path: Path) -> None:
    """Merge review repro: `listing`'s 60-oldest-open window missed the newest 20 of 80 open
    proposals on a third import, which re-proposed them as 20 duplicates.
    `ProposalStore.fact_add_notes` is not windowed, so none of the 80 are ever duplicated."""
    harness = _harness(tmp_path, "ordinary")
    learning = _learning(harness, tmp_path)
    folder = f"bot-memory/{BOT}"
    for n in range(80):
        harness.write(f"{folder}/f{n:02d}.md", f"Earlier note topic{n} detail{n}\n".encode())

    _finished(learning, learning.import_legacy(BOT))
    _finished(learning, learning.import_legacy(BOT))
    before = [s.body["notes"][0]["note"] for s in learning.proposals.fact_add_notes(BOT)]
    assert sorted(before) == sorted({f"{folder}/f{n:02d}.md" for n in range(80)})

    third = _finished(learning, learning.import_legacy(BOT))
    assert (third.proposed, third.rejected) == (0, 0)  # every file is already noted
    after = [s.body["notes"][0]["note"] for s in learning.proposals.fact_add_notes(BOT)]
    assert sorted(after) == sorted(before)


async def test_file_401_becomes_reachable_once_earlier_files_are_noted(tmp_path: Path) -> None:
    """Merge review repro: with one real fact sitting among 400 near-duplicate files, that one
    file's read cost was paid again on every import (never noted), so file 401 was never
    reached. Noting it instead of re-reading it frees exactly the budget needed to get past it."""
    harness = _harness(tmp_path, "ordinary")
    learning = _learning(harness, tmp_path)
    folder = f"bot-memory/{BOT}"
    for n in range(400):
        harness.write(f"{folder}/f{n:03d}.md", b"Earlier note shared across the whole batch\n")
    harness.write(f"{folder}/f400.md", b"Earlier note about a wholly different later topic\n")

    first = _finished(learning, learning.import_legacy(BOT))
    assert (first.proposed, first.rejected) == (1, 399)
    first_notes = {s.body["notes"][0]["note"] for s in learning.proposals.fact_add_notes(BOT)}
    assert first_notes == {f"{folder}/f000.md"}

    second = _finished(learning, learning.import_legacy(BOT))
    assert (second.proposed, second.rejected) == (1, 399)  # f000 is noted, not re-read
    second_notes = {s.body["notes"][0]["note"] for s in learning.proposals.fact_add_notes(BOT)}
    assert second_notes == {f"{folder}/f000.md", f"{folder}/f400.md"}


async def test_approved_files_are_noted_so_later_files_stay_reachable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Merge review repro (round 2): an approved (applied) proposal's file must also be noted,
    or its read cost is paid again on every import, starving the files behind it forever.
    Scaled-down probe: 5 proposals and 10 reads per import; two imports with every proposal
    applied, then a third and fourth must still reach files past 10, instead of ending
    `nothing_new`."""
    monkeypatch.setattr(bot_learning, "MAX_IMPORT_FILES", 5)
    monkeypatch.setattr(bot_learning, "MAX_IMPORT_READS", 10)
    harness = _harness(tmp_path, "ordinary")
    learning = _learning(harness, tmp_path)
    folder = f"bot-memory/{BOT}"
    for n in range(15):
        harness.write(f"{folder}/f{n:02d}.md", f"Earlier note topic{n} detail{n}\n".encode())

    for _ in range(2):
        run = _finished(learning, learning.import_legacy(BOT))
        assert run.proposed == 5
        for stored in [s for s in learning.proposals.listing(BOT) if s.state == "open"]:
            assert await learning.apply(stored.proposal_id) == "applied"

    third = _finished(learning, learning.import_legacy(BOT))
    assert third.proposed == 5  # not "nothing_new": files 11-15 are reached, not re-read as 1-10
    third_open = {
        s.body["notes"][0]["note"] for s in learning.proposals.listing(BOT) if s.state == "open"
    }
    assert third_open == {f"{folder}/f{n:02d}.md" for n in range(10, 15)}


def test_a_legacy_folder_scan_is_not_blocked_by_the_whole_vaults_entry_budget(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """F1: a whole-vault scan that spends its entry budget in `00-inbox/` (which sorts before
    `bot-memory/`) never reaches the Bot's folder; listing only that folder still finds its
    file. `os.scandir` is pinned to a fixed, name-sorted order first, since the real order a
    filesystem gives is not guaranteed."""
    real_scandir = os.scandir

    class _OrderedScandir:
        def __init__(self, folder: Path | int) -> None:
            with real_scandir(folder) as real:
                entries = sorted(real, key=lambda entry: entry.name)
            self._entries = iter(entries)

        def __enter__(self) -> _OrderedScandir:
            return self

        def __exit__(self, *exc_info: object) -> None:
            return None

        def __iter__(self) -> _OrderedScandir:
            return self

        def __next__(self) -> os.DirEntry[str]:
            return next(self._entries)

    monkeypatch.setattr(vault_module.os, "scandir", _OrderedScandir)
    monkeypatch.setattr(vault_module, "MAX_ENTRIES", 1)
    harness = _harness(tmp_path, "ordinary")
    learning = _learning(harness, tmp_path)
    folder = f"bot-memory/{BOT}"
    harness.write(f"{folder}/tea.md", b"Prefers tea\n")
    for n in range(2):
        harness.write(f"00-inbox/note{n}.md", b"padding\n")

    whole = harness.vault.scan(harness.wid)
    assert whole.partial_reasons == ("entry_limit",)
    assert not any(entry.ref.startswith(f"{folder}/") for entry in whole.entries)

    assert learning._legacy_refs(harness.wid, BOT) == [f"{folder}/tea.md"]


def test_the_legacy_count_is_the_number_of_earlier_memory_files(tmp_path: Path) -> None:
    """Merge review narrowing: the "Import earlier memory ({count} files)" label is a plain file
    count, kept cheap (the overview is read often) by never decoding a proposal's sealed body -
    unaffected by what an import has already proposed, open, rejected or applied."""
    harness = _harness(tmp_path, "ordinary")
    learning = _learning(harness, tmp_path)
    folder = f"bot-memory/{BOT}"
    for n in range(3):
        harness.write(f"{folder}/f{n}.md", f"Earlier note alpha{n} beta{n}\n".encode())
    harness.write(f"{folder}/MEMORY.md", b"- index\n")  # the index file, not a memory note

    assert learning.overview(BOT)["legacy_files"] == 3

    run = _finished(learning, learning.import_legacy(BOT))
    assert run.proposed == 3
    assert learning.overview(BOT)["legacy_files"] == 3  # still every file - a plain count


def _proven_lesson(
    tmp_path: Path,
) -> tuple[Harness, BotLearning, str, str, list[tuple[str, str, str, list[str]]]]:
    """A Bot's active lesson learned from `SESSION`, never used or scored; a stand-in
    skill service that records each offer. Answers the harness, learning, memory id, skill text
    and the offers."""
    harness = _harness(tmp_path, "ordinary")
    learning = _learning(harness, tmp_path)
    lesson = lesson_body.Lesson('Citing a "number"', "Check the newest version", ("it was v3",))
    memory_id = str(uuid.uuid4())
    fields = Fields(
        memory_id,
        "assistant",
        "vault",
        "approved",
        CREATED,
        creator=creator_for(BOT),
        sources=(SessionSource(SESSION),),
    )
    text = skill_text(memory_id, lesson, "Research")
    revision = harness.write(
        f"memory/{memory_id}.md", compose_record(fields, lesson_body.compose(lesson)).encode()
    )
    harness.service._review(harness.wid, memory_id, revision)
    offered: list[tuple[str, str, str, list[str]]] = []

    class _Skills:
        def create(
            self,
            workspace_id: str,
            text: str,
            trigger: str,
            sessions: list[str],
            *,
            new_only: bool,
        ) -> None:
            assert new_only  # a skill the user edited and applied is never offered over
            offered.append((workspace_id, text, trigger, sessions))

    learning.skills = cast(Any, _Skills())
    return harness, learning, memory_id, text, offered


def _scored(
    harness: Harness, memory_id: str, verdicts: list[tuple[str, str]], start: int = 0
) -> None:
    """Score the lesson once per `(verdict, session)`, each on its own recorded episode, then
    set its uses to 10 (recording an episode counts a use of its own)."""
    episodes = EpisodeStore(harness.store)
    recorded = [
        (verdict, _recorded(episodes, harness.wid, memory_id, start + n, session))
        for n, (verdict, session) in enumerate(verdicts)
    ]
    ProposalStore(harness.store).score(
        harness.wid, BOT, [_score(memory_id, verdict, e) for verdict, e in recorded], stamp(NOW)
    )
    with harness.store._connection(write=True) as connection:
        connection.execute("UPDATE bot_lesson_stats SET uses=10 WHERE memory_id=?", (memory_id,))


@pytest.mark.parametrize(
    ("trigger", "described"),
    [
        ("Writing a file under C:\\tmp", "Writing a file under C:/tmp"),
        ("Text with --- in it", "Text with - in it"),
    ],
)
def test_a_trigger_the_skill_reader_refuses_as_written_is_still_offered(
    trigger: str, described: str
) -> None:
    lesson = lesson_body.Lesson(trigger=trigger, action="Do it.", examples=())
    text = skill_text("abcdef0123", lesson, "Research")
    assert parse_skill_text(text).description.startswith(described)
    assert f"# {trigger}\n" in text


def test_a_proven_lesson_is_offered_as_an_installable_skill(tmp_path: Path) -> None:
    harness, learning, memory_id, text, offered = _proven_lesson(tmp_path)
    head = parse_skill_text(text)
    assert head.name == f"lesson-{memory_id[:8]}" and "Research" in head.description
    assert learning.offer_skills(harness.wid, BOT, "Research") == 0
    first, second = str(uuid.uuid4()), str(uuid.uuid4())
    _scored(harness, memory_id, [("helpful", first)] * 2 + [("helpful", second)] * 2)
    _scored(harness, memory_id, [("harmful", first)], start=10)
    assert learning.offer_skills(harness.wid, BOT, "Research") == 1
    assert offered == [(harness.wid, text, "repeated_request", [SESSION])]


@pytest.mark.parametrize(
    ("helpful_sessions", "harmful", "offers"),
    [
        (1, 1, 0),  # helpful 4 from one session: the margin holds, one session is not enough
        (2, 1, 1),  # helpful 4 from two sessions, margin 3
        (2, 2, 0),  # helpful 4, harmful 2: margin 2 is under SKILL_MARGIN
    ],
)
def test_a_skill_needs_a_margin_from_two_sessions(
    tmp_path: Path, helpful_sessions: int, harmful: int, offers: int
) -> None:
    """AC-4: uses 10 and helpful 4 count only when the margin is 3 and two sessions agree."""
    harness, learning, memory_id, _, offered = _proven_lesson(tmp_path)
    sessions = [str(uuid.uuid4()) for _ in range(helpful_sessions)]
    _scored(harness, memory_id, [("helpful", sessions[n % helpful_sessions]) for n in range(4)])
    _scored(harness, memory_id, [("harmful", sessions[0])] * harmful, start=10)
    stat = ProposalStore(harness.store).stats(harness.wid, BOT)[memory_id]
    assert (stat.uses, stat.helpful, stat.harmful) == (10, 4, harmful)
    assert learning.offer_skills(harness.wid, BOT, "Research") == offers
    assert len(offered) == offers


def test_a_skill_needs_ten_uses(tmp_path: Path) -> None:
    """Nine uses with helpful 4, harmful 1 and two sessions is still not offered."""
    harness, learning, memory_id, _, offered = _proven_lesson(tmp_path)
    first, second = str(uuid.uuid4()), str(uuid.uuid4())
    _scored(harness, memory_id, [("helpful", first)] * 2 + [("helpful", second)] * 2)
    _scored(harness, memory_id, [("harmful", first)], start=10)
    with harness.store._connection(write=True) as connection:
        connection.execute("UPDATE bot_lesson_stats SET uses=9 WHERE memory_id=?", (memory_id,))
    stat = ProposalStore(harness.store).stats(harness.wid, BOT)[memory_id]
    assert (stat.uses, stat.helpful, stat.harmful) == (9, 4, 1)
    assert learning.offer_skills(harness.wid, BOT, "Research") == 0
    assert offered == []


def test_counts_from_before_the_ledger_give_a_margin_but_no_session(tmp_path: Path) -> None:
    """An older lesson has helpful and harmful counts and no ledger rows: it needs two new
    sessions' helpful scores before a skill is offered."""
    harness, learning, memory_id, _, offered = _proven_lesson(tmp_path)
    with harness.store._connection(write=True) as connection:
        connection.execute(
            "INSERT INTO bot_lesson_stats VALUES (?,?,?,10,5,1,NULL)", (harness.wid, memory_id, BOT)
        )
    assert learning.offer_skills(harness.wid, BOT, "Research") == 0
    _scored(harness, memory_id, [("helpful", str(uuid.uuid4()))])
    assert learning.offer_skills(harness.wid, BOT, "Research") == 0
    _scored(harness, memory_id, [("helpful", str(uuid.uuid4()))], start=10)
    assert learning.offer_skills(harness.wid, BOT, "Research") == 1
    assert len(offered) == 1


async def test_verifier_holds_just_its_card_until_the_check_ends(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from tests.messaging.test_card_runs import _seed
    from tests.persistence.test_storage import _workspace
    from viki_agent.messaging.bot_fence import MSG_CHECK_HELD, MSG_CHECK_NOTE
    from viki_agent.messaging.card_runs import set_live

    harness = _harness(tmp_path, "ordinary")
    learning = _learning(harness, tmp_path)
    harness.store.update_workspace(
        harness.wid, lambda _row, _rows: _workspace(harness.wid, display_root=str(harness.root))
    )
    harness.write("kanban/card.md", b"card")
    info = SessionInfo(BOT, harness.wid, "task")
    monkeypatch.setattr(learning.episodes, "session", lambda _sid: info)
    other = str(uuid.uuid4())
    hooks = {
        session: learning.fence(
            session,
            mcp_off=lambda _b: McpOff(all=False, names=frozenset()),
            own=lambda _s: frozenset(),
        )
        for session in (SESSION, other)
    }

    async def write(session: str, path: str) -> str | None:
        hook = hooks[session]
        assert hook is not None
        call = cast(
            HookInput,
            {
                "hook_event_name": "PreToolUse",
                "tool_name": "Edit",
                "tool_input": {"file_path": path},
                "session_id": SESSION,  # The caller can't impersonate the holder with this field.
            },
        )
        reply = cast(
            dict[str, Any], await hook.fence(call, "t", cast(HookContext, {"signal": None}))
        )
        return reply.get("hookSpecificOutput", {}).get("permissionDecisionReason")

    assert await write(other, "kanban/card.md") is None
    with harness.store._connection(write=True) as db:
        run = _seed(
            db,
            workspace_id=harness.wid,
            bot_id=BOT,
            session_id=SESSION,
            kind="check",
            review_key="c" * 64,
        )
    assert await write(SESSION, "kanban/card.md") is None
    assert await write(SESSION, "elsewhere.md") == MSG_CHECK_NOTE
    assert await write(other, "kanban/card.md") == MSG_CHECK_HELD
    assert (
        await write(other, str(harness.root / "kanban" / ".." / "kanban" / "card.md"))
        == MSG_CHECK_HELD
    )
    assert await write(other, " kanban/card.md") == MSG_CHECK_HELD
    codex = hooks[other]  # a Codex Bot's edits are judged by the same method, with no hook
    assert codex is not None
    assert await codex.check_write(["note.md", "kanban/card.md"], None) == MSG_CHECK_HELD
    assert await write(other, "kanban/other.md") is None
    with harness.store._connection(write=True) as db:
        assert set_live(db, run["run_id"], False, stamp(NOW))
    assert await write(other, "kanban/card.md") is None


async def test_a_large_vault_leaves_a_bot_its_memory(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    harness = _harness(tmp_path, "ordinary")
    learning = _learning(harness, tmp_path)
    proposal = _open(learning, harness, _proposal(_lesson("Quoting a paper"), "lesson_add"))
    assert await learning.apply(proposal) == "applied"
    for index in range(4):
        harness.write(f"10-projects/n{index}.md", b"note\n")
    monkeypatch.setattr(vault_module, "MAX_ENTRIES", 3)

    assert "Quoting a paper" in learning.recall_text(harness.wid, BOT, SESSION)


@pytest.mark.parametrize("store", ["memories", "app_records"])
def test_a_cut_record_listing_is_reported_as_unreadable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, store: str
) -> None:
    harness = _harness(tmp_path, "ordinary")
    learning = _with_app_records(harness, tmp_path)
    learning.data_dir.joinpath("bot-records", harness.wid, "memory").mkdir(parents=True)
    folder = {
        "memories": harness.root / "memory",
        "app_records": learning.data_dir / "bot-records" / harness.wid / "memory",
    }[store]
    for index in range(2):
        (folder / f"n{index}.md").write_bytes(b"note\n")
    assert learning.overview(BOT)["records_readable"] is True
    monkeypatch.setattr(vault_module, "MAX_ENTRIES", 1)

    assert learning.overview(BOT)["records_readable"] is False
    assert learning.recall_text(harness.wid, BOT, SESSION) == ""


# --- Clear on an open chat, cut decisions and concurrent imports


@pytest.mark.parametrize("tool", ["WebSearch", "mcp__notes__search"])
async def test_clear_reaches_an_open_chat_and_its_next_outside_read_is_marked(
    service: BotService, tmp_path: Path, tool: str
) -> None:
    bot = _bot(service)
    sid = _owned_chat(service, bot)
    tasks: set[asyncio.Task[Any]] = set()
    learning = BotLearning(
        service.store,
        service.workspaces,
        service,
        cast(Any, None),
        cast(Any, None),
        tmp_path / "data",
        tasks=tasks,
    )
    fence = learning.fence(
        sid, mcp_off=lambda _b: McpOff(all=False, names=frozenset()), own=lambda _s: frozenset()
    )
    assert fence is not None
    hook = fence.gate if tool.startswith("mcp__") else fence.observe
    context = cast(HookContext, {"signal": None})

    async def turn(used: str) -> None:
        learning.observe(sid, _envelope("turn.started"))
        if used == tool:
            await hook(_hook_input(tool), "t", context)
            assert learning.episodes.tainted(sid)  # stored before the call runs
        learning.observe(sid, _envelope("tool.started", tool=used))
        learning.observe(sid, _envelope("turn.done", status="success"))
        await asyncio.gather(*tasks)

    await turn(tool)
    assert fence.is_tainted()
    assert learning.untaint(sid)
    assert not fence.is_tainted()
    await turn("Read")
    assert not learning.episodes.tainted(sid)
    assert len(learning.episodes.episodes(bot["bot_id"], limit=10)) == 2
    await turn(tool)
    assert learning.episodes.tainted(sid)


async def test_a_mark_the_store_refused_is_tried_again_at_the_next_read(
    service: BotService, tmp_path: Path
) -> None:
    marks: list[str] = []

    def mark(source: str) -> None:
        marks.append(source)
        if len(marks) == 1:
            raise StateError("busy")

    fence = WriteFence(
        FenceRoots(cwd=tmp_path, vault=tmp_path, app_memory=tmp_path / "data"),
        tainted=lambda: False,
        mark=mark,
        mcp_off=lambda: McpOff(all=False, names=frozenset()),
        own=frozenset(),
    )
    context = cast(HookContext, {"signal": None})
    for call in ("t1", "t2", "t3"):
        await fence.observe(_hook_input("WebSearch"), call, context)
        assert fence.is_tainted()
    assert marks == ["web", "web"]


def _correction(harness: Harness, claim: str = "Prefers green tea") -> tuple[str, Proposal]:
    target = str(uuid.uuid4())
    fields = Fields(target, "assistant", "vault", "approved", CREATED, creator=creator_for(BOT))
    revision = harness.write(f"memory/{target}.md", compose_record(fields, "Prefers tea").encode())
    evidence = (Evidence("e", SESSION, "q"),)
    return target, Proposal("record_supersede", claim, evidence, "w", target, revision, "old")


@pytest.mark.parametrize("same", [True, False])
async def test_apply_again_finishes_only_its_own_cut_correction(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, same: bool
) -> None:
    harness = _harness(tmp_path, "ordinary")
    learning = _learning(harness, tmp_path)
    target, fix = _correction(harness)
    proposal = _open(learning, harness, fix)
    real, saves = harness.service._save, 0

    async def second_save_fails(*args: Any, **kwargs: Any) -> Any:
        nonlocal saves
        saves += 1
        if saves == 2:
            raise MemoryServiceError("unavailable")
        return await real(*args, **kwargs)

    with monkeypatch.context() as cut:
        cut.setattr(harness.service, "_save", second_save_fails)
        with pytest.raises(LearningError, match="unavailable"):
            await learning.apply(proposal)
    assert learning.proposals.get(proposal).state == "open"
    if not same:
        other = replace(fix, claim="Prefers black tea")
        assert await learning.apply(_open(learning, harness, other)) == "stale"
        return
    assert await learning.apply(proposal) == "applied"
    result = learning.proposals.get(proposal).result_id
    retired = harness.parsed(target).fields
    assert (retired.status, retired.retired_by) == ("retired", result)


async def test_undo_of_an_addition_corrected_later_is_refused(tmp_path: Path) -> None:
    harness = _harness(tmp_path, "ordinary")
    learning = _learning(harness, tmp_path)
    first = _open(learning, harness, _proposal("The lab uses arXiv ids"))
    assert await learning.apply(first) == "applied"
    target = result_id(first)
    item = next(i for i in learning.records(harness.wid) if i.fields.id == target)
    fix = Proposal(
        "record_supersede",
        "The lab uses arXiv ids with versions",
        (Evidence("e", SESSION, "q"),),
        "w",
        target,
        item.sha256,
        item.claim,
    )
    assert await learning.apply(_open(learning, harness, fix)) == "applied"
    with pytest.raises(LearningError, match="corrected"):
        await learning.undo(first)
    assert learning.proposals.get(first).state == "applied"


def test_two_imports_at_once_offer_each_file_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    harness = _harness(tmp_path, "ordinary")
    learning = _learning(harness, tmp_path)
    harness.write(f"bot-memory/{BOT}/one.md", b"The lab uses arXiv ids\n")
    real = learning.proposals.start_run
    second = threading.Thread(target=learning.import_legacy, args=(BOT,))

    def start(*args: Any) -> Any:
        if second.ident is None:
            # The first import has read what was offered and has not added its own yet.
            second.start()
            second.join(0.5)
        return real(*args)

    monkeypatch.setattr(learning.proposals, "start_run", start)
    learning.import_legacy(BOT)
    second.join(30)
    assert len(learning.proposals.listing(BOT)) == 1
