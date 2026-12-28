"""Bot episodes: one row per finished Claude Code Bot turn, and each Bot session's taint.

An episode names its Bot, vault, session and kind (`main`, `task`, `bot_thread` or `routine`, as
Bot usage names them), when the turn started and ended, how it ended, how many tools it started,
the lessons recalled into its session (`bot_recall`), whether it was tainted, and whether a reflect
run has read it. It holds no text: the turn itself stays in Claude Code's transcript, which a
learning run reads, bounded, only while it runs (`bot_excerpts`).

`EpisodeRecorder` watches Claude Code Bot sessions from spawn (`BotLearning.fence`) and writes
a row when a turn ends, in a worker thread. For unwatched Bots it records only web and MCP marks.
A turn the owner cuts by closing its session (`session.closed` with reason `requested`) is written
as `cancelled`, since its `turn.done` may never arrive. `EpisodeStore` is the SQL; its methods
block. `owner_stopped` reads from those rows which card-run sessions the owner stopped.
"""

from __future__ import annotations

import asyncio
import logging
import sqlite3
import threading
import uuid
from collections.abc import Callable, Coroutine, Iterable, Mapping
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any, Literal

from anyio.to_thread import run_sync

from viki_agent.automation.routines import parse_stamp, stamp
from viki_agent.drivers.provider import CHAT_AGENTS, AgentProvider
from viki_agent.drivers.roster import provider
from viki_agent.messaging import card_runs
from viki_agent.messaging.bot_taint import SOURCES, join_sources, taint_source
from viki_agent.storage import BOT_SESSION as _SESSION
from viki_agent.storage import BOT_TAINTED as _TAINTED
from viki_agent.storage import SessionStore

log = logging.getLogger(__name__)

MAX_EPISODES_PER_BOT = 2000
MAX_LESSON_IDS = 5
MAX_MARKS_SHOWN = 50  # as BotLearningCard.tsx `MARKS_SHOWN`
Kind = Literal["main", "task", "bot_thread", "routine"]


@dataclass(frozen=True)
class SessionInfo:
    bot_id: str
    workspace_id: str
    kind: Kind
    runtime: str = "claude"


@dataclass(frozen=True)
class Episode:
    episode_id: str
    workspace_id: str
    bot_id: str
    session_id: str
    kind: Kind
    started_at: str
    finished_at: str
    status: Literal["success", "cancelled", "error"]
    tainted: bool
    tools: int
    lessons: tuple[str, ...]
    reflected: bool


def _episode(row: sqlite3.Row | tuple[Any, ...]) -> Episode:
    values = tuple(row)
    lessons = tuple(part for part in str(values[10]).split(",") if part)
    return Episode(
        values[0],
        values[1],
        values[2],
        values[3],
        values[4],
        values[5],
        values[6],
        values[7],
        bool(values[8]),
        int(values[9]),
        lessons,
        bool(values[11]),
    )


_COLUMNS = (
    "episode_id,workspace_id,bot_id,session_id,kind,started_at,finished_at,status,tainted,tools,"
    "lessons,reflected"
)


class EpisodeStore:
    """Episodes and taint in the app's store. Every method blocks."""

    def __init__(self, store: SessionStore) -> None:
        self.store = store

    def session(
        self, session_id: str, *, unwatched_only: tuple[AgentProvider, ...] | None = None
    ) -> SessionInfo | None:
        with self.store._connection() as connection:
            row = connection.execute(_SESSION, (session_id,)).fetchone()
        if row is None or (unwatched_only is not None and row[3] not in unwatched_only):
            return None
        return SessionInfo(row[0], row[1], row[2], row[3])

    def tainted(self, session_id: str, *, for_write: bool = False) -> bool:
        query = _TAINTED
        if for_write:
            # A card may have changed since its claim. Check current marks without making a
            # new mark of the session's own or excluding local work from learning.
            query += (
                " OR EXISTS (SELECT 1 FROM card_runs r JOIN bot_session_taint t "
                "ON t.workspace_id=r.workspace_id WHERE r.session_id=?1)"
            )
        with self.store._connection() as connection:
            return bool(connection.execute(query, (session_id,)).fetchone()[0])

    def mark_tainted(self, session_id: str, info: SessionInfo, source: str, now: str) -> None:
        if source not in SOURCES:
            raise ValueError("invalid taint source")
        with self.store._connection(write=True) as connection:
            row = connection.execute(
                "SELECT sources FROM bot_session_taint WHERE session_id=?", (session_id,)
            ).fetchone()
            if row is None:
                connection.execute(
                    "INSERT INTO bot_session_taint VALUES (?,?,?,?,?,0)",
                    (session_id, info.workspace_id, info.bot_id, source, now),
                )
            else:
                merged = join_sources((*str(row[0]).split(","), source))
                connection.execute(
                    "UPDATE bot_session_taint SET sources=?, inherited_only=0 WHERE session_id=?",
                    (merged, session_id),
                )

    def untaint(self, session_id: str) -> bool:
        """Clear the session's own taint, as only its owner may. Its episodes, and those of each
        session sharing a Bot thread with it, read untainted again once that session is no longer
        tainted. Answers whether it was tainted."""
        with self.store._connection(write=True) as connection:
            removed = connection.execute(
                "DELETE FROM bot_session_taint WHERE session_id=?", (session_id,)
            ).rowcount
            peers = connection.execute(
                "SELECT DISTINCT peer.session_id FROM bot_thread_sessions mine "
                "JOIN bot_thread_sessions peer ON peer.thread_id=mine.thread_id "
                "WHERE mine.session_id=?",
                (session_id,),
            ).fetchall()
            for cleared in {session_id, *(row[0] for row in peers)}:
                if not connection.execute(_TAINTED, (cleared,)).fetchone()[0]:
                    connection.execute(
                        "UPDATE bot_episodes SET tainted=0 WHERE session_id=?", (cleared,)
                    )
        return removed == 1

    def tainted_sessions(self, bot_id: str) -> list[dict[str, str | bool]]:
        """The Bot's marked chats, at most MAX_MARKS_SHOWN. A chat that read outside content comes
        before those that only inherited its mark: every card run can add one of these, and they
        come back until the first is cleared. A removed Bot's marks show on every remaining Bot in
        its workspace."""
        with self.store._connection() as connection:
            rows = connection.execute(
                "SELECT t.session_id,t.sources,t.tainted_at,owner.bot_id IS NULL "
                "FROM bots viewer JOIN bot_session_taint t ON t.workspace_id=viewer.workspace_id "
                "LEFT JOIN bots owner ON owner.bot_id=t.bot_id "
                "AND owner.workspace_id=t.workspace_id "
                "WHERE viewer.bot_id=? AND (t.bot_id=viewer.bot_id OR owner.bot_id IS NULL) "
                "ORDER BY t.inherited_only,t.tainted_at DESC,t.session_id LIMIT ?",
                (bot_id, MAX_MARKS_SHOWN),
            ).fetchall()
        return [
            {"session_id": sid, "sources": sources, "tainted_at": at, "removed_bot": bool(removed)}
            for sid, sources, at, removed in rows
        ]

    def record(self, episode: Episode) -> None:
        """Insert one episode, count each recalled lesson as used, and keep the Bot's newest
        MAX_EPISODES_PER_BOT episodes."""
        with self.store._connection(write=True) as connection:
            # A card can inherit a mark that fences its writes. Only the run's
            # own web or MCP use keeps its turns out of learning.
            sid = episode.session_id
            tainted = episode.tainted or bool(connection.execute(_TAINTED, (sid,)).fetchone()[0])
            if tainted and not episode.tainted and episode.kind != "bot_thread":
                # The session can join a shared thread after watch() captured its kind.
                inherited = connection.execute(
                    "SELECT 1 FROM bot_session_taint WHERE session_id=?1 AND inherited_only=1 "
                    "AND NOT EXISTS (SELECT 1 FROM bot_thread_sessions WHERE session_id=?1)",
                    (sid,),
                ).fetchone()
                if inherited and card_runs.app_card_run(connection, sid):
                    tainted = False
            connection.execute(
                f"INSERT INTO bot_episodes ({_COLUMNS}) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    episode.episode_id,
                    episode.workspace_id,
                    episode.bot_id,
                    episode.session_id,
                    episode.kind,
                    episode.started_at,
                    episode.finished_at,
                    episode.status,
                    int(tainted),
                    episode.tools,
                    ",".join(episode.lessons[:MAX_LESSON_IDS]),
                    0,
                ),
            )
            for memory_id in episode.lessons[:MAX_LESSON_IDS]:
                connection.execute(
                    "INSERT INTO bot_lesson_stats VALUES (?,?,?,1,0,0,?) "
                    "ON CONFLICT(workspace_id,memory_id) DO UPDATE SET uses=uses+1,"
                    "last_used_at=excluded.last_used_at",
                    (episode.workspace_id, memory_id, episode.bot_id, episode.finished_at),
                )
            connection.execute(
                "DELETE FROM bot_episodes WHERE bot_id=? AND episode_id NOT IN (SELECT episode_id "
                "FROM bot_episodes WHERE bot_id=? ORDER BY finished_at DESC,episode_id DESC "
                "LIMIT ?)",
                (episode.bot_id, episode.bot_id, MAX_EPISODES_PER_BOT),
            )

    def episodes(
        self,
        bot_id: str,
        *,
        limit: int,
        reflected: bool | None = None,
        after: str | None = None,
        include_tainted: bool = False,
    ) -> list[Episode]:
        """The Bot's newest episodes, newest first: untainted ones unless asked, only those
        (not) reflected when `reflected` says so, only those finished after `after`."""
        clauses: list[str] = ["bot_id=?"]
        values: list[object] = [bot_id]
        if not include_tainted:
            clauses.append("tainted=0")
        if reflected is not None:
            clauses.append("reflected=?")
            values.append(int(reflected))
        if after is not None:
            clauses.append("finished_at>?")
            values.append(after)
        with self.store._connection() as connection:
            rows = connection.execute(
                f"SELECT {_COLUMNS} FROM bot_episodes WHERE {' AND '.join(clauses)} "
                "ORDER BY finished_at DESC,episode_id DESC LIMIT ?",
                (*values, limit),
            ).fetchall()
        return [_episode(row) for row in rows]

    def count(self, bot_id: str, *, after: str | None, reflected: bool | None = None) -> int:
        clauses: list[str] = ["bot_id=?", "tainted=0"]
        values: list[object] = [bot_id]
        if after is not None:
            clauses.append("finished_at>?")
            values.append(after)
        if reflected is not None:
            clauses.append("reflected=?")
            values.append(int(reflected))
        with self.store._connection() as connection:
            return int(
                connection.execute(
                    f"SELECT count(*) FROM bot_episodes WHERE {' AND '.join(clauses)}", values
                ).fetchone()[0]
            )

    def last_finished(self, bot_id: str) -> str | None:
        with self.store._connection() as connection:
            row = connection.execute(
                "SELECT max(finished_at) FROM bot_episodes WHERE bot_id=?", (bot_id,)
            ).fetchone()
        return None if row is None else row[0]

    def mark_reflected(self, episode_ids: Iterable[str]) -> None:
        ids = list(episode_ids)
        if not ids:
            return
        with self.store._connection(write=True) as connection:
            connection.executemany(
                "UPDATE bot_episodes SET reflected=1 WHERE episode_id=?", [(i,) for i in ids]
            )


def owner_stopped(
    connection: sqlite3.Connection, bot_id: str, runs: Mapping[str, str]
) -> frozenset[str]:
    """The sessions of `runs` (session id to the `started_at` of its card run) whose last turn the
    owner cut: a session whose newest episode under `bot_id` (by `finished_at`, then
    `episode_id`) is `cancelled`. A session with no episode counts only when the Bot's history may
    have been pruned past its run: the Bot holds `MAX_EPISODES_PER_BOT` rows and the oldest
    finished after that run started (unknown reads as stopped, the safe side). At most two
    statements, each on `bot_id` so the Bot's index serves it; a `sqlite3.Error` propagates."""
    if not runs:
        return frozenset()
    newest: dict[str, str] = {}
    marks = ",".join("?" * len(runs))
    for session_id, status in connection.execute(
        f"SELECT session_id,status FROM bot_episodes WHERE bot_id=? AND session_id IN ({marks}) "
        "ORDER BY finished_at DESC,episode_id DESC",
        (bot_id, *runs),
    ):
        newest.setdefault(session_id, status)
    stopped = {session_id for session_id, status in newest.items() if status == "cancelled"}
    unknown = runs.keys() - newest.keys()
    if unknown:
        count, oldest = connection.execute(
            "SELECT count(*),min(finished_at) FROM bot_episodes WHERE bot_id=?", (bot_id,)
        ).fetchone()
        if count >= MAX_EPISODES_PER_BOT:
            stopped |= {session_id for session_id in unknown if oldest > runs[session_id]}
    return frozenset(stopped)


@dataclass
class _Live:
    info: SessionInfo
    lessons: tuple[str, ...] = ()
    started_at: str | None = None
    tools: int = 0
    sources: set[str] = field(default_factory=set)
    tainted: bool = False  # once a turn was, every later one is too, until Clear


class EpisodeRecorder:
    """Folds the envelopes of watched Bot sessions into episodes. `observe` runs on the event
    loop and never raises; the store writes run in worker threads, one task each."""

    def __init__(
        self,
        store: EpisodeStore,
        *,
        tasks: set[asyncio.Task[Any]],
        now: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self._store = store
        self._tasks = tasks
        self._now = now
        self._live: dict[str, _Live] = {}
        self._unwatched: dict[str, asyncio.Task[SessionInfo | None]] = {}
        self._lock = threading.Lock()

    def watch(self, session_id: str, info: SessionInfo, lessons: tuple[str, ...]) -> None:
        """Watch `session_id` from its next turn; at a respawn keep a turn already running."""
        with self._lock:
            live = self._live.get(session_id)
            if live is None:
                self._live[session_id] = _Live(info, lessons)
            else:
                live.info, live.lessons = info, lessons

    def watching(self, session_id: str) -> SessionInfo | None:
        with self._lock:
            live = self._live.get(session_id)
            return None if live is None else live.info

    def forget_taint(self, session_id: str) -> None:
        """The owner cleared the session's mark: its later turns start unmarked."""
        with self._lock:
            live = self._live.get(session_id)
            if live is not None:
                live.tainted, live.sources = False, set()

    def mark(self, session_id: str, info: SessionInfo, source: str) -> None:
        """Blocks. Store a source seen by the Claude Code hooks or an unwatched Bot."""
        self._store.mark_tainted(session_id, info, source, stamp(self._now()))

    def _track[T](self, work: Coroutine[Any, Any, T]) -> asyncio.Task[T]:
        task = asyncio.create_task(work)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)
        return task

    async def _unwatched_session(self, session_id: str) -> SessionInfo | None:
        try:
            agents: tuple[AgentProvider, ...] = tuple(
                agent for agent in CHAT_AGENTS if not provider(agent).watches_bot_chats
            )
            return await run_sync(lambda: self._store.session(session_id, unwatched_only=agents))
        except Exception as error:
            log.warning("Bot session lookup failed: %s", type(error).__name__)
            # A failed lookup can be tried again next turn.
            if self._unwatched.get(session_id) is asyncio.current_task():
                del self._unwatched[session_id]
            return None

    def _observe_unwatched(self, session_id: str, kind: object, tool: object) -> None:
        """Look up an unwatched session once, off the loop. Keep the lookup until close, even
        for ordinary chats. A tool can arrive before it finishes or just before a close."""
        if kind == "session.closed":
            self._unwatched.pop(session_id, None)
            return
        lookup = self._unwatched.get(session_id)
        if lookup is None:
            if kind == "turn.started":
                self._unwatched[session_id] = self._track(self._unwatched_session(session_id))
            return
        if kind != "tool.started":
            return
        source = "mcp" if tool == "MCP" else taint_source(tool)
        if source is None:
            return

        async def record() -> None:
            info = await lookup
            if info is not None:
                try:
                    await run_sync(self.mark, session_id, info, source)
                except Exception as error:
                    log.warning("Bot taint was not stored: %s", type(error).__name__)

        self._track(record())

    def observe(self, session_id: str, envelope: dict[str, Any]) -> None:
        try:
            self._observe(session_id, envelope)
        except Exception as error:
            log.warning("Bot episode not recorded: %s", type(error).__name__)

    def _observe(self, session_id: str, envelope: dict[str, Any]) -> None:
        kind = envelope.get("type")
        data = envelope.get("data") or {}
        with self._lock:
            live = self._live.get(session_id)
            if live is None:
                self._observe_unwatched(session_id, kind, data.get("tool"))
                return
            if kind == "session.closed":
                del self._live[session_id]
                # A close the owner asked for cuts the turn that was running: its `turn.done` may
                # never arrive (the driver is dropped first), so write it here as `cancelled`.
                # Any other close, or one with no turn running, writes nothing.
                if data.get("reason") != "requested" or live.started_at is None:
                    return
                status = "cancelled"
            else:
                if kind == "turn.started":
                    live.started_at, live.tools, live.sources = stamp(self._now()), 0, set()
                    return
                if kind == "tool.started" and live.started_at is not None:
                    live.tools += 1
                    source = taint_source(data.get("tool"))
                    # Claude Code announces MCP calls before the gate decides. The gate
                    # records the calls it passes, including resource tools.
                    if source == "web":
                        live.sources.add(source)
                        live.tainted = True
                    return
                if kind != "turn.done" or live.started_at is None:
                    return
                status = data.get("status")
                if status not in ("success", "cancelled", "error"):
                    status = "error"
            finished = self._now()
            started = parse_stamp(live.started_at)
            episode = Episode(
                str(uuid.uuid4()),
                live.info.workspace_id,
                live.info.bot_id,
                session_id,
                live.info.kind,
                live.started_at,
                stamp(max(finished, started + timedelta(milliseconds=1))),
                status,
                live.tainted,
                live.tools,
                live.lessons,
                False,
            )
            sources, info = set(live.sources), live.info
            live.started_at = None
        self._write(session_id, info, sources, episode)

    def _write(
        self, session_id: str, info: SessionInfo, sources: set[str], episode: Episode
    ) -> None:
        def work() -> None:
            for source in sorted(sources):
                self._store.mark_tainted(session_id, info, source, episode.finished_at)
            self._store.record(episode)

        async def run() -> None:
            try:
                await run_sync(work)
            except Exception as error:
                log.warning("Bot episode write failed: %s", type(error).__name__)

        self._track(run())
