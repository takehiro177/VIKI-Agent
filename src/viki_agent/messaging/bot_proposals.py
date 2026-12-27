"""Learning runs, their sealed proposals and lesson counters, in the app's own store (ADR-088).

A run row says which Bot, which mode (`reflect`, `dream`, or a code-only `import` of the Bot's
earlier memory files), what started it and how it ended. A proposal row keeps its op, its target's
id and hash, and its body sealed (`protection`) under a context bound to its vault and id, so the
text the owner approves is the text that was checked. A proposal is `open` until the owner
decides: `applied`, `rejected`, or `stale` when its target changed first; an applied add can be
`undone`. Lesson counters (`bot_lesson_stats`) count uses (`bot_episodes`) and helpful or harmful
verdicts, each verdict once per lesson and kept episode: the ledger (`bot_lesson_scores`) keeps the
first verdict with its session. They live here, never in the vault. Every method blocks.
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
import uuid
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from typing import Any, Literal

from viki_agent import protection
from viki_agent.api_json import unique_object
from viki_agent.messaging.bot_recall import LessonStat
from viki_agent.messaging.dream_ops import Proposal, Score
from viki_agent.storage import SessionStore

MAX_RUNS_PER_BOT = 200
MAX_DECIDED_PER_BOT = 300
MAX_OPEN_PER_BOT = 100  # the window's `bots.learning.run.full` names it
MAX_BODY_BYTES = 65536
RUN_REASONS = frozenset(
    {
        "",
        "no_episodes",
        "not_sent",
        "deadline",
        "cancelled",
        "error",
        "no_reply",
        "over_limit",
        "app_closed",
        "internal",
        "too_many_sessions",
        "cli_missing",
        "not_logged_in",
        "billing",
        "crashed",
        "nothing_new",
        "proposals_full",  # some or all of its proposals found MAX_OPEN_PER_BOT open
    }
)
_CONTEXT = b"VIKI bot proposal v1\0"


class ProposalError(Exception):
    def __init__(self, code: str) -> None:
        self.code = code
        super().__init__(code)


@dataclass(frozen=True)
class Run:
    run_id: str
    workspace_id: str
    bot_id: str
    mode: Literal["reflect", "dream", "import"]
    trigger: Literal["user", "auto"]
    session_id: str | None
    state: Literal["running", "done", "failed"]
    reason: str
    episodes: int
    proposed: int
    rejected: int
    started_at: str
    finished_at: str | None


@dataclass(frozen=True)
class Stored:
    proposal_id: str
    run_id: str
    workspace_id: str
    bot_id: str
    op: str
    target_id: str | None
    target_sha256: str | None
    state: str
    result_id: str | None
    created_at: str
    decided_at: str | None
    body: dict[str, Any]


_RUN_COLUMNS = (
    "run_id,workspace_id,bot_id,mode,trigger,session_id,state,reason,episodes,proposed,rejected,"
    "started_at,finished_at"
)
_PROPOSAL_COLUMNS = (
    "proposal_id,run_id,workspace_id,bot_id,op,target_id,target_sha256,body,body_sha256,state,"
    "result_id,created_at,decided_at"
)


def _context(workspace_id: str, proposal_id: str) -> bytes:
    return _CONTEXT + workspace_id.encode("ascii") + b"\0" + proposal_id.encode("ascii")


class ProposalStore:
    def __init__(self, store: SessionStore) -> None:
        self.store = store

    def start_run(
        self,
        workspace_id: str,
        bot_id: str,
        mode: Literal["reflect", "dream", "import"],
        trigger: Literal["user", "auto"],
        session_id: str | None,
        now: str,
    ) -> Run:
        """ProposalError `not_found` when the Bot is gone."""
        run = Run(
            str(uuid.uuid4()),
            workspace_id,
            bot_id,
            mode,
            trigger,
            session_id,
            "running",
            "",
            0,
            0,
            0,
            now,
            None,
        )
        with self.store._connection(write=True) as connection:
            if not connection.execute("SELECT 1 FROM bots WHERE bot_id=?", (bot_id,)).fetchone():
                raise ProposalError("not_found")
            connection.execute(
                f"INSERT INTO bot_runs ({_RUN_COLUMNS}) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    run.run_id,
                    workspace_id,
                    bot_id,
                    mode,
                    trigger,
                    session_id,
                    "running",
                    "",
                    0,
                    0,
                    0,
                    now,
                    None,
                ),
            )
            self._prune_runs(connection, bot_id)
        return run

    def finish_run(
        self,
        run_id: str,
        *,
        reason: str,
        episodes: int,
        proposed: int,
        rejected: int,
        now: str,
    ) -> None:
        if reason not in RUN_REASONS:
            reason = "internal"
        with self.store._connection(write=True) as connection:
            connection.execute(
                "UPDATE bot_runs SET state=?,reason=?,episodes=?,proposed=?,rejected=?,"
                "finished_at=? WHERE run_id=? AND state='running'",
                (
                    "done" if reason in ("", "nothing_new") else "failed",
                    reason,
                    min(episodes, 1000),
                    min(proposed, 1000),
                    min(rejected, 1000),
                    now,
                    run_id,
                ),
            )

    def end_running(self, now: str) -> int:
        """At startup: a run left running by a closed app ended then."""
        with self.store._connection(write=True) as connection:
            return connection.execute(
                "UPDATE bot_runs SET state='failed',reason='app_closed',finished_at=? "
                "WHERE state='running'",
                (now,),
            ).rowcount

    def runs(self, bot_id: str, limit: int = 20) -> list[Run]:
        with self.store._connection() as connection:
            rows = connection.execute(
                f"SELECT {_RUN_COLUMNS} FROM bot_runs WHERE bot_id=? "
                "ORDER BY started_at DESC,rowid DESC LIMIT ?",
                (bot_id, limit),
            ).fetchall()
        return [Run(*row) for row in rows]

    def last_run(self, bot_id: str, mode: Literal["reflect", "dream", "import"]) -> Run | None:
        """The newest run of `mode` that finished."""
        with self.store._connection() as connection:
            row = connection.execute(
                f"SELECT {_RUN_COLUMNS} FROM bot_runs WHERE bot_id=? AND mode=? AND state='done' "
                "ORDER BY started_at DESC,rowid DESC LIMIT 1",
                (bot_id, mode),
            ).fetchone()
        return None if row is None else Run(*row)

    def runs_since(self, bot_id: str, mode: str, since: str) -> int:
        with self.store._connection() as connection:
            return int(
                connection.execute(
                    "SELECT count(*) FROM bot_runs WHERE bot_id=? AND mode=? AND started_at>=?",
                    (bot_id, mode, since),
                ).fetchone()[0]
            )

    def _prune_runs(self, connection: sqlite3.Connection, bot_id: str) -> None:
        # A rejected retirement stays with its run: `stats` reads when the owner kept the record.
        old = connection.execute(
            "SELECT run_id FROM bot_runs WHERE bot_id=? AND state!='running' AND run_id NOT IN "
            "(SELECT run_id FROM bot_proposals WHERE state='open' OR (op='record_retire' AND "
            "state='rejected')) ORDER BY started_at DESC,run_id DESC LIMIT -1 OFFSET ?",
            (bot_id, MAX_RUNS_PER_BOT),
        ).fetchall()
        for (run_id,) in old:
            connection.execute("DELETE FROM bot_proposals WHERE run_id=?", (run_id,))
            connection.execute("DELETE FROM bot_runs WHERE run_id=?", (run_id,))

    def add(self, run: Run, proposals: Iterable[Proposal], now: str) -> tuple[int, int]:
        """Seal and store each proposal as open; answers how many were stored, and how many were
        dropped because the Bot has MAX_OPEN_PER_BOT open. ProposalError `not_found` when the
        run is gone, as it is once its Bot is removed."""
        rows = []
        for proposal in proposals:
            proposal_id = str(uuid.uuid4())
            plain = json.dumps(proposal.body(), ensure_ascii=False, sort_keys=True).encode()
            if len(plain) > MAX_BODY_BYTES:
                continue
            try:
                sealed = protection.protect(plain, context=_context(run.workspace_id, proposal_id))
            except protection.ProtectionError:
                raise ProposalError("unavailable") from None
            rows.append(
                (
                    proposal_id,
                    run.run_id,
                    run.workspace_id,
                    run.bot_id,
                    proposal.op,
                    proposal.target_id,
                    proposal.target_sha256,
                    sealed,
                    hashlib.sha256(plain).hexdigest(),
                    "open",
                    None,
                    now,
                    None,
                )
            )
        with self.store._connection(write=True) as connection:
            if not connection.execute(
                "SELECT 1 FROM bot_runs WHERE run_id=?", (run.run_id,)
            ).fetchone():
                raise ProposalError("not_found")
            stored = rows[: max(0, MAX_OPEN_PER_BOT - self._open_count(connection, run.bot_id))]
            connection.executemany(
                f"INSERT INTO bot_proposals ({_PROPOSAL_COLUMNS}) "
                "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)",
                stored,
            )
        return len(stored), len(rows) - len(stored)

    def full(self, bot_id: str) -> bool:
        """Whether `add` has no room for another proposal of this Bot."""
        with self.store._connection() as connection:
            return self._open_count(connection, bot_id) >= MAX_OPEN_PER_BOT

    def _open_count(self, connection: sqlite3.Connection, bot_id: str) -> int:
        return int(
            connection.execute(
                "SELECT count(*) FROM bot_proposals WHERE bot_id=? AND state='open'", (bot_id,)
            ).fetchone()[0]
        )

    def _decode(self, row: tuple[Any, ...]) -> Stored:
        (
            proposal_id,
            run_id,
            workspace_id,
            bot_id,
            op,
            target_id,
            target_sha256,
            body,
            body_sha256,
            state,
            result_id,
            created_at,
            decided_at,
        ) = row
        try:
            plain = protection.unprotect(body, context=_context(workspace_id, proposal_id))
        except protection.ProtectionError:
            raise ProposalError("unavailable") from None
        if hashlib.sha256(plain).hexdigest() != body_sha256:
            raise ProposalError("corrupt")
        try:
            value = json.loads(plain.decode("utf-8"), object_pairs_hook=unique_object)
        except ValueError, UnicodeDecodeError:
            raise ProposalError("corrupt") from None
        if not isinstance(value, dict) or value.get("op") != op:
            raise ProposalError("corrupt")
        return Stored(
            proposal_id,
            run_id,
            workspace_id,
            bot_id,
            op,
            target_id,
            target_sha256,
            state,
            result_id,
            created_at,
            decided_at,
            value,
        )

    def get(self, proposal_id: str) -> Stored:
        with self.store._connection() as connection:
            row = connection.execute(
                f"SELECT {_PROPOSAL_COLUMNS} FROM bot_proposals WHERE proposal_id=?",
                (proposal_id,),
            ).fetchone()
        if row is None:
            raise ProposalError("not_found")
        return self._decode(tuple(row))

    def open_in(self, workspace_id: str, *, limit: int = 200) -> list[Stored]:
        """Open proposals across the vault's Bots, oldest first."""
        with self.store._connection() as connection:
            rows = connection.execute(
                f"SELECT {_PROPOSAL_COLUMNS} FROM bot_proposals WHERE workspace_id=? "
                "AND state='open' ORDER BY created_at,rowid LIMIT ?",
                (workspace_id, max(0, min(limit, 200))),
            ).fetchall()
        return [self._decode(tuple(row)) for row in rows]

    def listing(self, bot_id: str) -> list[Stored]:
        """All the Bot's open proposals, oldest first, then its newest decided ones."""
        with self.store._connection() as connection:
            rows = connection.execute(
                f"SELECT {_PROPOSAL_COLUMNS} FROM bot_proposals WHERE bot_id=? AND state='open' "
                "ORDER BY created_at,rowid LIMIT ?",
                (bot_id, MAX_OPEN_PER_BOT),
            ).fetchall()
            rows += connection.execute(
                f"SELECT {_PROPOSAL_COLUMNS} FROM bot_proposals WHERE bot_id=? AND state!='open' "
                "ORDER BY decided_at DESC,proposal_id LIMIT 20",
                (bot_id,),
            ).fetchall()
        return [self._decode(tuple(row)) for row in rows]

    def open_targets(self, bot_id: str) -> set[str]:
        with self.store._connection() as connection:
            rows = connection.execute(
                "SELECT target_id FROM bot_proposals WHERE bot_id=? AND state='open' "
                "AND target_id IS NOT NULL",
                (bot_id,),
            ).fetchall()
        return {row[0] for row in rows}

    def fact_add_notes(self, bot_id: str) -> list[Stored]:
        """This Bot's `fact_add` proposals still open, already rejected, or already applied, every
        one decoded - not only the owner-facing window `listing` keeps (its open ones and 20
        decided, across every op). An earlier-memory import must recognise every file it has
        already proposed, whatever became of that proposal: open and rejected so it is not re-read
        as if new, applied too, since an approved file's claim would otherwise still be read and
        compared (and only then dropped as a duplicate of the kept record it became) on every later
        import, starving files behind it of that import's read budget. Narrowed to `fact_add` and
        bounded by the same per-bot caps `add` and `decide` already enforce (at most
        MAX_OPEN_PER_BOT open, MAX_DECIDED_PER_BOT decided), this still decodes at most a few
        hundred rows. Leaves out `stale` (the write never happened; retry is wanted) and `undone`
        (the owner chose to retire the kept record; re-reading is wanted again)."""
        with self.store._connection() as connection:
            rows = connection.execute(
                f"SELECT {_PROPOSAL_COLUMNS} FROM bot_proposals WHERE bot_id=? AND "
                "op='fact_add' AND state IN ('open','rejected','applied') ORDER BY "
                "created_at,rowid LIMIT ?",
                (bot_id, MAX_OPEN_PER_BOT + MAX_DECIDED_PER_BOT),
            ).fetchall()
        return [self._decode(tuple(row)) for row in rows]

    def decide(
        self,
        proposal_id: str,
        *,
        expected: str,
        state: Literal["applied", "rejected", "stale", "undone"],
        now: str,
        result_id: str | None = None,
    ) -> None:
        """Move one proposal from `expected` to `state`; another decision first is a conflict."""
        with self.store._connection(write=True) as connection:
            changed = connection.execute(
                "UPDATE bot_proposals SET state=?,decided_at=?,result_id=coalesce(?,result_id) "
                "WHERE proposal_id=? AND state=?",
                (state, now, result_id, proposal_id, expected),
            ).rowcount
            if changed != 1:
                raise ProposalError("conflict")
            bot = connection.execute(
                "SELECT bot_id FROM bot_proposals WHERE proposal_id=?", (proposal_id,)
            ).fetchone()[0]
            connection.execute(
                "DELETE FROM bot_proposals WHERE bot_id=? AND state!='open' AND proposal_id IN ("
                "SELECT proposal_id FROM bot_proposals WHERE bot_id=? AND state!='open' "
                "AND NOT (op='record_retire' AND state='rejected') "  # as in `_prune_runs`
                "ORDER BY decided_at DESC,proposal_id LIMIT -1 OFFSET ?)",
                (bot, bot, MAX_DECIDED_PER_BOT),
            )

    def score(self, workspace_id: str, bot_id: str, scores: Iterable[Score], now: str) -> int:
        """Count each verdict once per lesson and episode, in one write transaction: the first
        score for a (lesson, episode) wins; one naming an episode the Bot no longer keeps counts
        nothing. Ledger rows of pruned episodes go. Answers how many were counted."""
        counted = 0
        with self.store._connection(write=True) as connection:
            for item in scores:
                landed = connection.execute(
                    "INSERT OR IGNORE INTO bot_lesson_scores (workspace_id,memory_id,episode_id,"
                    "bot_id,session_id,verdict,scored_at) SELECT ?,?,?,?,?,?,? WHERE EXISTS "
                    "(SELECT 1 FROM bot_episodes WHERE episode_id=? AND bot_id=?)",
                    (
                        workspace_id,
                        item.memory_id,
                        item.episode_id,
                        bot_id,
                        item.session_id,
                        item.verdict,
                        now,
                        item.episode_id,
                        bot_id,
                    ),
                ).rowcount
                if landed != 1:
                    continue
                helpful, harmful = (1, 0) if item.verdict == "helpful" else (0, 1)
                connection.execute(
                    "INSERT INTO bot_lesson_stats VALUES (?,?,?,0,?,?,NULL) "
                    "ON CONFLICT(workspace_id,memory_id) DO UPDATE SET "
                    "helpful=helpful+excluded.helpful,harmful=harmful+excluded.harmful",
                    (workspace_id, item.memory_id, bot_id, helpful, harmful),
                )
                counted += 1
            connection.execute(
                "DELETE FROM bot_lesson_scores WHERE bot_id=? AND episode_id NOT IN "
                "(SELECT episode_id FROM bot_episodes WHERE bot_id=?)",
                (bot_id, bot_id),
            )
        return counted

    def helpful_sessions(self, workspace_id: str, bot_id: str) -> dict[str, int]:
        """Per lesson, how many distinct sessions its kept helpful verdicts came from."""
        with self.store._connection() as connection:
            rows = connection.execute(
                "SELECT memory_id,count(DISTINCT session_id) FROM bot_lesson_scores "
                "WHERE workspace_id=? AND bot_id=? AND verdict='helpful' GROUP BY memory_id",
                (workspace_id, bot_id),
            ).fetchall()
        return {row[0]: row[1] for row in rows}

    def stats(self, workspace_id: str, bot_id: str) -> dict[str, LessonStat]:
        """Per record, its counters and when the owner last rejected retiring it."""
        with self.store._connection() as connection:
            kept = dict(
                connection.execute(
                    "SELECT target_id,max(decided_at) FROM bot_proposals WHERE workspace_id=? AND "
                    "bot_id=? AND op='record_retire' AND state='rejected' GROUP BY target_id",
                    (workspace_id, bot_id),
                ).fetchall()
            )
            rows = connection.execute(
                "SELECT memory_id,uses,helpful,harmful,last_used_at FROM bot_lesson_stats "
                "WHERE workspace_id=? AND bot_id=?",
                (workspace_id, bot_id),
            ).fetchall()
        return {memory_id: LessonStat(0, 0, 0, None, at) for memory_id, at in kept.items()} | {
            row[0]: LessonStat(row[1], row[2], row[3], row[4], kept.get(row[0])) for row in rows
        }


def summary(stored: Stored) -> Mapping[str, Any]:
    """A proposal as the Bot page shows it."""
    body = stored.body
    return {
        "proposal_id": stored.proposal_id,
        "run_id": stored.run_id,
        "op": stored.op,
        "state": stored.state,
        "claim": body.get("claim", ""),
        "target_id": stored.target_id,
        "target_claim": body.get("target_claim", ""),
        "why": body.get("why", ""),
        "evidence": [
            {"session_id": item.get("session_id"), "quote": item.get("quote")}
            for item in body.get("evidence", [])
        ],
        "result_id": stored.result_id,
        "created_at": stored.created_at,
        "decided_at": stored.decided_at,
    }
