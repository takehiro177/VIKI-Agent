"""The mark a card inherits still fences writes. Its own tools govern learning."""

from __future__ import annotations

import asyncio
from pathlib import Path
from typing import Any

import pytest

from tests.messaging.test_bots import _bot as registered_bot
from tests.messaging.test_bots import _group_member
from tests.messaging.test_bots import service as service
from tests.messaging.test_card_runs import _bot, _id
from tests.messaging.test_card_runs import store as store
from tests.messaging.test_dream_ops import _episode
from viki_agent.messaging.bot_episodes import EpisodeRecorder, EpisodeStore, SessionInfo
from viki_agent.messaging.bot_fence import MSG_TAINTED, FenceRoots, fence_reason
from viki_agent.messaging.bots import BotService
from viki_agent.messaging.card_claims import claim_task
from viki_agent.session import now_iso
from viki_agent.storage import SessionStore


@pytest.mark.parametrize(
    "tool", ["Read", "WebSearch", "WebFetch", "mcp__fixtures__read", "ReadMcpResourceTool"]
)
async def test_a_card_with_an_inherited_mark_learns_only_from_local_work(
    store: SessionStore, tool: str, tmp_path: Path
) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
    info = SessionInfo(bot["bot_id"], bot["workspace_id"], "task")
    episodes = EpisodeStore(store)
    episodes.mark_tainted(_id(), info, "web", now_iso())
    sid = _id()
    with store._connection(write=True) as connection:
        claim_task(connection, bot_id=info.bot_id, session_id=sid, ref="kanban/a.md", now=now_iso())
    assert episodes.tainted(sid)
    tasks: set[asyncio.Task[Any]] = set()
    recorder = EpisodeRecorder(episodes, tasks=tasks)
    recorder.watch(sid, info, ())
    recorder.observe(sid, {"type": "turn.started", "data": {}})
    recorder.observe(sid, {"type": "tool.started", "data": {"tool": tool}})
    if tool in {"mcp__fixtures__read", "ReadMcpResourceTool"}:
        recorder.mark(sid, info, "mcp")  # the gate passed this call
    recorder.observe(sid, {"type": "turn.done", "data": {"status": "success"}})
    await asyncio.gather(*tasks)
    assert episodes.tainted(sid)
    assert len(episodes.episodes(info.bot_id, limit=4)) == int(tool == "Read")
    vault = tmp_path / "vault"
    assert (
        fence_reason(
            "Write",
            {"file_path": str(vault / "AGENTS.md"), "content": "x"},
            FenceRoots(vault, vault, tmp_path / "data" / "bot-memory"),
            tainted=episodes.tainted(sid),
            card_run=True,
        )
        == MSG_TAINTED
    )


@pytest.mark.parametrize("kind", ["bot_thread", "main", "task", "routine"])
def test_a_marked_session_without_a_card_stays_out_of_learning(
    store: SessionStore, kind: str
) -> None:
    episode = _episode(2, kind=kind)
    episodes = EpisodeStore(store)
    info = SessionInfo(episode.bot_id, episode.workspace_id, episode.kind)
    episodes.mark_tainted(episode.session_id, info, "mcp", now_iso())
    episodes.record(episode)
    assert not episodes.episodes(episode.bot_id, limit=4)


@pytest.mark.parametrize("hook_only", [False, True])
async def test_direct_use_survives_a_restart_even_if_the_card_already_inherited_the_same_mark(
    store: SessionStore, hook_only: bool
) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
    info = SessionInfo(bot["bot_id"], bot["workspace_id"], "task")
    episodes = EpisodeStore(store)
    now = now_iso()
    episodes.mark_tainted(_id(), info, "web", now)
    sid = _id()
    with store._connection(write=True) as connection:
        claim_task(connection, bot_id=info.bot_id, session_id=sid, ref="kanban/a.md", now=now)
    if hook_only:
        episodes.mark_tainted(sid, info, "web", now)
    else:
        tasks: set[asyncio.Task[Any]] = set()
        recorder = EpisodeRecorder(episodes, tasks=tasks)
        recorder.watch(sid, info, ())
        recorder.observe(sid, {"type": "turn.started", "data": {}})
        recorder.observe(sid, {"type": "tool.started", "data": {"tool": "WebSearch"}})
        recorder.observe(sid, {"type": "turn.done", "data": {"status": "success"}})
        await asyncio.gather(*tasks)
    # A keyed replay must never turn a direct mark back into an inherited one.
    with store._connection(write=True) as connection:
        claim_task(connection, bot_id=info.bot_id, session_id=sid, ref="kanban/a.md", now=now)
    resumed = EpisodeStore(store)
    resumed.record(
        _episode(5, kind="task", session_id=sid, bot_id=info.bot_id, workspace_id=info.workspace_id)
    )
    assert resumed.tainted(sid)
    assert not resumed.episodes(info.bot_id, limit=4)


async def test_a_card_that_joins_a_marked_thread_after_watch_stays_out_of_learning(
    service: BotService,
) -> None:
    bot = registered_bot(service)
    info = SessionInfo(bot["bot_id"], bot["workspace_id"], "task")
    episodes = EpisodeStore(service.store)
    sid, peer = _id(), _id()
    episodes.mark_tainted(peer, info, "web", now_iso())
    with service.store._connection(write=True) as connection:
        claim_task(connection, bot_id=info.bot_id, session_id=sid, ref="kanban/a.md", now=now_iso())
    tasks: set[asyncio.Task[Any]] = set()
    recorder = EpisodeRecorder(episodes, tasks=tasks)
    recorder.watch(sid, info, ())
    recorder.observe(sid, {"type": "turn.started", "data": {}})
    thread = _group_member(service, bot, peer)
    with service.store._connection(write=True) as connection:
        connection.execute("INSERT INTO bot_thread_sessions VALUES (?,?)", (thread, sid))
    recorder.observe(sid, {"type": "turn.done", "data": {"status": "success"}})
    await asyncio.gather(*tasks)
    saved = episodes.episodes(info.bot_id, limit=1, include_tainted=True)
    assert len(saved) == 1 and saved[0].tainted
    assert not episodes.episodes(info.bot_id, limit=1)
