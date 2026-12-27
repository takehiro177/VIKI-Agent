"""Card runs: binds, replays, take-overs, pruning and the per-Bot read, in synthetic app state."""

from __future__ import annotations

import sqlite3
import uuid
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast

import pytest

from tests.profiles.test_bot_memory import rig as rig
from tests.profiles.test_profile_launch import setup as setup
from tests.workspace_code.test_bot_code_create import copies as copies
from tests.workspace_code.test_card_line import REF, Line
from tests.workspace_code.test_card_line import line as line
from tests.workspace_code.test_card_line_keyed import (
    keyed,
    keyed_checked,
    keyed_refused,
    ran_before,
    task_rows,
)
from tests.workspace_code.test_card_line_plain import NEWER, plain, vault
from tests.workspace_code.test_worktrees import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    needs_git,
)
from viki_agent.automation.routines import stamp
from viki_agent.messaging import card_runs
from viki_agent.messaging.bot_episodes import Episode, EpisodeStore
from viki_agent.state import AppState, Prefs
from viki_agent.storage import SessionStore

_NOW = datetime(2026, 11, 29, tzinfo=UTC)
_STAMP = stamp(_NOW)
_LATER = stamp(_NOW + timedelta(seconds=1))


def _at(seconds: int) -> str:
    return stamp(_NOW + timedelta(seconds=seconds))


def _id() -> str:
    return str(uuid.uuid4())


@pytest.fixture
def store(tmp_path: Path) -> SessionStore:
    return AppState(tmp_path / "state.json", Prefs()).store


def _insert(connection: sqlite3.Connection, table: str, row: dict[str, Any]) -> None:
    connection.execute(
        f"INSERT INTO {table} ({','.join(row)}) VALUES ({','.join('?' * len(row))})",
        tuple(row.values()),
    )


def _bot(connection: sqlite3.Connection, **overrides: Any) -> dict[str, Any]:
    row = {
        "bot_id": _id(),
        "profile_id": _id(),
        "workspace_id": _id(),
        "chat_session_id": _id(),
        "request_hash": "a" * 64,
        "state_revision": 1,
        "created_at": _STAMP,
        "updated_at": _STAMP,
        **overrides,
    }
    _insert(connection, "bots", row)
    return row


def _binding(connection: sqlite3.Connection, bot: dict[str, Any], **overrides: Any) -> str:
    """A session bound to `bot`'s profile and vault, as `session_profile_bindings` holds it."""
    row = {
        "session_id": _id(),
        "command_id": _id(),
        "request_hash": "a" * 64,
        "profile_id": bot["profile_id"],
        "profile_revision": 1,
        "workspace_id": bot["workspace_id"],
        "workspace_revision": 1,
        "policy": "ordinary",
        "policy_revision": 1,
        "settings_revision": 0,
        "runtime": "claude",
        "capability_key": "b" * 64,
        "launch_spec_hash": "c" * 64,
        "native_started": 1,
        "created_at": _STAMP,
        **overrides,
    }
    _insert(connection, "session_profile_bindings", row)
    return row["session_id"]


def _thread_session(
    connection: sqlite3.Connection, bot: dict[str, Any], *, thread_id: str | None = None
) -> tuple[str, str]:
    """A fresh session bound to `bot`'s profile and vault, paired with `thread_id` (a fresh one
    by default) in `bot_thread_sessions`."""
    thread_id = thread_id or _id()
    session_id = _binding(connection, bot)
    connection.execute("INSERT INTO bot_thread_sessions VALUES (?,?)", (thread_id, session_id))
    return thread_id, session_id


def _seed(connection: sqlite3.Connection, **overrides: Any) -> dict[str, Any]:
    """A valid `card_runs` row, straight through SQLite (no Bot or binding needed)."""
    row = {
        "run_id": _id(),
        "workspace_id": _id(),
        "bot_id": _id(),
        "session_id": _id(),
        "thread_id": None,
        "card_key": "a" * 64,
        "ref": "kanban/card.md",
        "kind": "task",
        "review_key": None,
        "state": "live",
        "started_at": _STAMP,
        "ended_at": None,
        **overrides,
    }
    _insert(connection, "card_runs", row)
    return row


def _row(connection: sqlite3.Connection, run_id: str) -> sqlite3.Row:
    connection.row_factory = sqlite3.Row
    row = connection.execute("SELECT * FROM card_runs WHERE run_id=?", (run_id,)).fetchone()
    assert row is not None
    return row


class _Spy:
    """A pass-through over a real connection: `execute` records each call's exact SQL and params
    while still running it for real, so a function given this in place of the connection gets
    real results and `.calls` afterward holds the exact SQL it issued (not a copy a query-plan
    test could drift from)."""

    def __init__(self, connection: sqlite3.Connection) -> None:
        self._connection = connection
        self.calls: list[tuple[str, tuple[Any, ...]]] = []

    def execute(self, sql: str, params: tuple[Any, ...] = ()) -> sqlite3.Cursor:
        self.calls.append((sql, params))
        return self._connection.execute(sql, params)

    def executemany(self, sql: str, params: Any) -> sqlite3.Cursor:
        return self._connection.executemany(sql, params)

    @property
    def row_factory(self) -> Any:
        return self._connection.row_factory

    @row_factory.setter
    def row_factory(self, value: Any) -> None:
        self._connection.row_factory = value


def _plan(connection: sqlite3.Connection, sql: str, params: tuple[Any, ...]) -> list[str]:
    return [row[-1] for row in connection.execute("EXPLAIN QUERY PLAN " + sql, params)]


def _many_cards(connection: sqlite3.Connection, bot: dict[str, Any], count: int) -> None:
    """`count` ended task rows for `bot`, one card each: a realistic table size (R2's probes
    reach `MAX_CARD_RUNS` per workspace), so a query-plan check is not a trivial-table edge case."""
    for i in range(count):
        _seed(
            connection,
            workspace_id=bot["workspace_id"],
            bot_id=bot["bot_id"],
            card_key=f"{i:064x}",
            kind="task",
            state="ended",
            started_at=_at(i),
            ended_at=_at(i + 1),
        )


@pytest.mark.parametrize(
    "ref",
    [
        "kanban/card.md",
        "kanban/ Spec .md",
        "kanban/Spec.MD",
        "kanban/Spec.markdown",
        "kanban/Spec.MarkDown",
        "kanban/" + "x" * 190 + ".md",  # exactly 200 code points
    ],
)
def test_card_ref_accepts_a_one_level_markdown_card(ref: str) -> None:
    assert card_runs.card_ref(ref) == ref


@pytest.mark.parametrize(
    "ref",
    [
        123,
        None,
        "",
        "kanban/card.txt",
        "kanban/sub/card.md",
        "card.md",
        "kanban2/card.md",
        "/kanban/card.md",
        "kanban/card.md/",
        "kanban/" + "x" * 191 + ".md",  # 201 code points
        "kanban/\x00card.md",
    ],
)
def test_card_ref_refuses_everything_else(ref: object) -> None:
    with pytest.raises(card_runs.CardRunError) as error:
        card_runs.card_ref(ref)
    assert error.value.code == "invalid_input"


def test_bind_run_binds_a_fresh_task_session(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        session_id = _binding(connection, bot)
        run_id, replayed = card_runs.bind_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session_id,
            ref="kanban/card.md",
            kind="task",
            thread_id=None,
            now=_STAMP,
        )
        row = _row(connection, run_id)
    assert replayed is False
    assert row["workspace_id"] == bot["workspace_id"]
    assert row["bot_id"] == bot["bot_id"]
    assert row["session_id"] == session_id
    assert row["thread_id"] is None
    assert row["ref"] == "kanban/card.md"
    assert row["kind"] == "task"
    assert row["review_key"] is None
    assert row["state"] == "live"
    assert row["started_at"] == _STAMP
    assert row["ended_at"] is None


def test_bind_run_binds_a_fresh_thread_session(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        thread_id, session_id = _thread_session(connection, bot)
        run_id, replayed = card_runs.bind_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session_id,
            ref="kanban/card.md",
            kind="thread",
            thread_id=thread_id,
            now=_STAMP,
        )
        row = _row(connection, run_id)
    assert replayed is False
    assert row["thread_id"] == thread_id
    assert row["kind"] == "thread"


def test_bind_run_refuses_an_unknown_bot(store: SessionStore) -> None:
    with (
        store._connection(write=True) as connection,
        pytest.raises(card_runs.CardRunError) as error,
    ):
        card_runs.bind_run(
            connection,
            bot_id=_id(),
            session_id=_id(),
            ref="kanban/card.md",
            kind="task",
            thread_id=None,
            now=_STAMP,
        )
    assert error.value.code == "not_found"


def test_bind_run_refuses_an_unknown_session(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        with pytest.raises(card_runs.CardRunError) as error:
            card_runs.bind_run(
                connection,
                bot_id=bot["bot_id"],
                session_id=_id(),
                ref="kanban/card.md",
                kind="task",
                thread_id=None,
                now=_STAMP,
            )
    assert error.value.code == "not_found"


def test_bind_run_refuses_the_bots_own_main_chat(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        with pytest.raises(card_runs.CardRunError) as error:
            card_runs.bind_run(
                connection,
                bot_id=bot["bot_id"],
                session_id=bot["chat_session_id"],
                ref="kanban/card.md",
                kind="task",
                thread_id=None,
                now=_STAMP,
            )
    assert error.value.code == "main_chat"


@pytest.mark.parametrize("field", ["profile_id", "workspace_id"])
def test_bind_run_refuses_a_session_of_a_different_profile_or_vault(
    store: SessionStore, field: str
) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        session_id = _binding(connection, bot, **{field: _id()})
        with pytest.raises(card_runs.CardRunError) as error:
            card_runs.bind_run(
                connection,
                bot_id=bot["bot_id"],
                session_id=session_id,
                ref="kanban/card.md",
                kind="task",
                thread_id=None,
                now=_STAMP,
            )
    assert error.value.code == "invalid_input"


def test_bind_run_refuses_a_thread_session_bot_thread_sessions_does_not_pair(
    store: SessionStore,
) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        session_id = _binding(connection, bot)  # bound, but never paired with any thread
        with pytest.raises(card_runs.CardRunError) as error:
            card_runs.bind_run(
                connection,
                bot_id=bot["bot_id"],
                session_id=session_id,
                ref="kanban/card.md",
                kind="thread",
                thread_id=_id(),
                now=_STAMP,
            )
    assert error.value.code == "invalid_input"


def test_bind_run_refuses_a_kind_other_than_thread_or_task(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        session_id = _binding(connection, bot)
        with pytest.raises(card_runs.CardRunError) as error:
            card_runs.bind_run(
                connection,
                bot_id=bot["bot_id"],
                session_id=session_id,
                ref="kanban/card.md",
                kind="check",
                thread_id=None,
                now=_STAMP,
            )
    assert error.value.code == "invalid_input"


def test_bind_run_refuses_a_task_naming_a_thread(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        thread_id, session_id = _thread_session(connection, bot)
        with pytest.raises(card_runs.CardRunError) as error:
            card_runs.bind_run(
                connection,
                bot_id=bot["bot_id"],
                session_id=session_id,
                ref="kanban/card.md",
                kind="task",
                thread_id=thread_id,
                now=_STAMP,
            )
    assert error.value.code == "invalid_input"


def test_bind_run_refuses_a_thread_naming_no_thread(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        session_id = _binding(connection, bot)
        with pytest.raises(card_runs.CardRunError) as error:
            card_runs.bind_run(
                connection,
                bot_id=bot["bot_id"],
                session_id=session_id,
                ref="kanban/card.md",
                kind="thread",
                thread_id=None,
                now=_STAMP,
            )
    assert error.value.code == "invalid_input"


@pytest.mark.parametrize("field", ["bot_id", "session_id"])
def test_bind_run_refuses_a_malformed_id(store: SessionStore, field: str) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        session_id = _binding(connection, bot)
        kwargs = {"bot_id": bot["bot_id"], "session_id": session_id, field: "short"}
        with pytest.raises(card_runs.CardRunError) as error:
            card_runs.bind_run(
                connection,
                ref="kanban/card.md",
                kind="task",
                thread_id=None,
                now=_STAMP,
                **kwargs,
            )
    assert error.value.code == "invalid_input"


def test_bind_run_replays_an_identical_request(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        session_id = _binding(connection, bot)
        run_id1, replayed1 = card_runs.bind_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session_id,
            ref="kanban/one.md",
            kind="task",
            thread_id=None,
            now=_STAMP,
        )
    with store._connection(write=True) as connection:
        run_id2, replayed2 = card_runs.bind_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session_id,
            ref="kanban/one.md",
            kind="task",
            thread_id=None,
            now=_LATER,
        )
        (count,) = connection.execute("SELECT count(*) FROM card_runs").fetchone()
    assert replayed1 is False
    assert replayed2 is True
    assert run_id2 == run_id1
    assert count == 1


def test_bind_run_refuses_a_session_already_bound_to_a_different_card(
    store: SessionStore,
) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        session_id = _binding(connection, bot)
        card_runs.bind_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session_id,
            ref="kanban/one.md",
            kind="task",
            thread_id=None,
            now=_STAMP,
        )
    with (
        store._connection(write=True) as connection,
        pytest.raises(card_runs.CardRunError) as error,
    ):
        card_runs.bind_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session_id,
            ref="kanban/two.md",
            kind="task",
            thread_id=None,
            now=_LATER,
        )
    assert error.value.code == "card_held"


def test_bind_run_refuses_another_live_task_run_on_the_card(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        session1 = _binding(connection, bot)
        card_runs.bind_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session1,
            ref="kanban/card.md",
            kind="task",
            thread_id=None,
            now=_STAMP,
        )
    with store._connection(write=True) as connection:
        session2 = _binding(connection, bot)
        with pytest.raises(card_runs.CardRunError) as error:
            card_runs.bind_run(
                connection,
                bot_id=bot["bot_id"],
                session_id=session2,
                ref="kanban/card.md",
                kind="task",
                thread_id=None,
                now=_LATER,
            )
    assert error.value.code == "card_held"


def test_bind_run_same_thread_takes_over_the_cards_live_run(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        thread_id, session1 = _thread_session(connection, bot)
        run_id1, _ = card_runs.bind_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session1,
            ref="kanban/card.md",
            kind="thread",
            thread_id=thread_id,
            now=_STAMP,
        )
    with store._connection(write=True) as connection:
        _, session2 = _thread_session(connection, bot, thread_id=thread_id)
        run_id2, replayed2 = card_runs.bind_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session2,
            ref="kanban/card.md",
            kind="thread",
            thread_id=thread_id,
            now=_LATER,
        )
        first = _row(connection, run_id1)
        second = _row(connection, run_id2)
    assert replayed2 is False
    assert run_id2 != run_id1
    assert first["state"] == "ended"
    assert first["ended_at"] == _LATER
    assert second["state"] == "live"


def test_bind_run_a_different_thread_does_not_take_over(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        thread1, session1 = _thread_session(connection, bot)
        card_runs.bind_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session1,
            ref="kanban/card.md",
            kind="thread",
            thread_id=thread1,
            now=_STAMP,
        )
    with store._connection(write=True) as connection:
        thread2, session2 = _thread_session(connection, bot)
        with pytest.raises(card_runs.CardRunError) as error:
            card_runs.bind_run(
                connection,
                bot_id=bot["bot_id"],
                session_id=session2,
                ref="kanban/card.md",
                kind="thread",
                thread_id=thread2,
                now=_LATER,
            )
    assert error.value.code == "card_held"


def test_bind_run_prunes_the_workspace_after_binding(store: SessionStore) -> None:
    workspace_id = _id()
    with store._connection(write=True) as connection:
        bot = _bot(connection, workspace_id=workspace_id)
        for i in range(card_runs.MAX_CARD_RUNS):
            _seed(
                connection,
                workspace_id=workspace_id,
                card_key=f"{i:064x}",
                kind="thread",
                thread_id=_id(),
                state="ended",
                ended_at=_at(i),
            )
    with store._connection(write=True) as connection:
        session_id = _binding(connection, bot)
        card_runs.bind_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session_id,
            ref="kanban/new.md",
            kind="task",
            thread_id=None,
            now=_LATER,
        )
        (count,) = connection.execute(
            "SELECT count(*) FROM card_runs WHERE workspace_id=?", (workspace_id,)
        ).fetchone()
    assert count == card_runs.MAX_CARD_RUNS  # the new live row plus pruning back to the cap


def _prune_after_other_threads(line: Line) -> None:
    """The vault fills up with newer thread runs on other cards."""
    with line.copies.store._connection(write=True) as connection:
        for i in range(card_runs.MAX_CARD_RUNS):
            _seed(
                connection,
                workspace_id=line.copies.wid,
                bot_id=line.copies.bot_id,
                card_key=f"{i:064x}",
                ref=f"kanban/Other {i}.md",
                kind="thread",
                thread_id=_id(),
                state="ended",
                started_at=NEWER,
                ended_at=NEWER,
            )
        card_runs.prune(connection, line.copies.wid)


@needs_git
async def test_prune_keeps_a_vault_cards_spent_start_budget(line: Line) -> None:
    await ran_before(line, "plain")
    task_rows(line, 6)
    await keyed(line)  # the eighth task run
    line.end_runs()
    assert await keyed_refused(line, "a") == "auto_budget"
    _prune_after_other_threads(line)
    assert await keyed_checked(line, "b") == "auto_budget"
    assert await keyed_refused(line, "b") == "auto_budget"


@needs_git
async def test_prune_counts_a_vault_cards_only_routine_as_a_start(line: Line) -> None:
    plain(line)
    vault(line)
    with line.copies.store._connection(write=True) as connection:
        _seed(
            connection,
            workspace_id=line.copies.wid,
            bot_id=line.copies.bot_id,
            card_key=line.key,
            ref=REF,
            kind="routine",
            state="ended",
            ended_at=_LATER,
        )
        connection.execute(
            "INSERT OR IGNORE INTO card_approvals VALUES (?,?,?)",
            (line.copies.wid, line.key, _LATER),
        )
    assert await line.checked(auto=True) == "card_started"
    _prune_after_other_threads(line)
    assert await line.checked(auto=True) == "card_started"
    assert await line.refused(auto=True) == "card_started"


def test_prune_is_a_noop_under_the_cap(store: SessionStore) -> None:
    workspace_id = _id()
    with store._connection(write=True) as connection:
        row = _seed(connection, workspace_id=workspace_id, state="ended", ended_at=_at(0))
        card_runs.prune(connection, workspace_id)
        remaining = connection.execute("SELECT run_id FROM card_runs").fetchall()
    assert [item["run_id"] for item in remaining] == [row["run_id"]]


def test_prune_preserves_task_limit_and_newer_completion_charges(
    store: SessionStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(card_runs, "MAX_CARD_RUNS", 1)
    vault, bot = _id(), _id()
    with store._connection(write=True) as db:
        for index in range(card_runs.MAX_CARD_STARTS + 1):
            _seed(
                db,
                workspace_id=vault,
                bot_id=bot,
                state="ended",
                started_at=_at(index),
                ended_at=_at(index),
                proof_key="b" * 64,
                auto_kind="start",
            )
        check = _seed(
            db,
            workspace_id=vault,
            kind="check",
            review_key="1" * 64,
            state="ended",
            ended_at=_STAMP,
            completion_at=_at(86400),
            auto_kind="check",
        )
        _seed(
            db,
            workspace_id=vault,
            kind="check",
            review_key="2" * 64,
            state="ended",
            ended_at=_STAMP,
        )
        card_runs.prune(db, vault)
        assert db.execute("SELECT count(*) FROM card_runs WHERE kind='task'").fetchone()[0] == (
            card_runs.MAX_CARD_STARTS
        )
        assert _row(db, check["run_id"])["completion_at"] == _at(86400)


def test_prune_never_deletes_live_rows(store: SessionStore) -> None:
    workspace_id = _id()
    with store._connection(write=True) as connection:
        live_rows = [
            _seed(
                connection,
                workspace_id=workspace_id,
                card_key=f"{i:064x}",
                state="live",
                ended_at=None,
            )
            for i in range(card_runs.MAX_CARD_RUNS + 5)
        ]
        card_runs.prune(connection, workspace_id)
        (count,) = connection.execute(
            "SELECT count(*) FROM card_runs WHERE workspace_id=?", (workspace_id,)
        ).fetchone()
    assert count == len(live_rows)  # over the cap, but nothing ended, so nothing prunable


def test_prune_deletes_the_oldest_ended_thread_task_and_routine_rows_first(
    store: SessionStore,
) -> None:
    workspace_id = _id()
    with store._connection(write=True) as connection:
        # Each card has a former copy, so its history is eligible for pruning.
        for letter in "ebc":
            _card_copy(connection, workspace_id, letter * 64, "former")
        oldest = _seed(
            connection,
            workspace_id=workspace_id,
            card_key="e" * 64,
            kind="task",
            state="ended",
            ended_at=_at(1),
        )
        second_oldest = _seed(
            connection,
            workspace_id=workspace_id,
            card_key="b" * 64,
            kind="routine",
            state="ended",
            ended_at=_at(2),
        )
        oldest_check = _seed(
            connection,
            workspace_id=workspace_id,
            card_key="c" * 64,
            kind="check",
            review_key="d" * 64,
            state="ended",
            ended_at=_at(0),
        )
        newer_task = _seed(
            connection,
            workspace_id=workspace_id,
            card_key="e" * 64,
            kind="task",
            state="ended",
            started_at=_at(99),
            ended_at=_at(100),
        )
        filler = [
            _seed(
                connection,
                workspace_id=workspace_id,
                card_key=f"{i:064x}",
                kind="task",
                state="ended",
                ended_at=_at(200 + i),
            )
            for i in range(card_runs.MAX_CARD_RUNS - 2)
        ]
        card_runs.prune(connection, workspace_id)
        remaining = {
            item["run_id"]
            for item in connection.execute(
                "SELECT run_id FROM card_runs WHERE workspace_id=?", (workspace_id,)
            ).fetchall()
        }
    assert oldest["run_id"] not in remaining
    assert second_oldest["run_id"] not in remaining
    assert oldest_check["run_id"] in remaining
    assert newer_task["run_id"] in remaining
    assert all(item["run_id"] in remaining for item in filler)
    assert len(remaining) == card_runs.MAX_CARD_RUNS


def test_prune_deletes_ended_check_and_fix_rows_once_no_others_remain(
    store: SessionStore,
) -> None:
    workspace_id = _id()
    with store._connection(write=True) as connection:
        for letter in "fbd":
            _card_copy(connection, workspace_id, letter * 64, "former")
        old_task = _seed(
            connection,
            workspace_id=workspace_id,
            card_key="f" * 64,
            kind="routine",
            state="ended",
            ended_at=_at(0),
        )
        old_check = _seed(
            connection,
            workspace_id=workspace_id,
            card_key="b" * 64,
            kind="check",
            review_key="c" * 64,
            state="ended",
            ended_at=_at(1),
        )
        newer_fix = _seed(
            connection,
            workspace_id=workspace_id,
            card_key="d" * 64,
            kind="fix",
            review_key="e" * 64,
            state="ended",
            ended_at=_at(50),
        )
        live = _seed(
            connection,
            workspace_id=workspace_id,
            card_key="f" * 64,
            kind="task",
            state="live",
            started_at=_at(10),
            ended_at=None,
        )
        filler = [
            _seed(
                connection,
                workspace_id=workspace_id,
                card_key=f"{i:064x}",
                kind="fix",
                review_key=f"{i:064x}",
                state="ended",
                ended_at=_at(100 + i),
            )
            for i in range(card_runs.MAX_CARD_RUNS - 2)
        ]
        card_runs.prune(connection, workspace_id)
        remaining = {
            item["run_id"]
            for item in connection.execute(
                "SELECT run_id FROM card_runs WHERE workspace_id=?", (workspace_id,)
            ).fetchall()
        }
    assert old_task["run_id"] not in remaining
    assert old_check["run_id"] not in remaining
    assert newer_fix["run_id"] in remaining
    assert live["run_id"] in remaining
    assert all(item["run_id"] in remaining for item in filler)
    assert len(remaining) == card_runs.MAX_CARD_RUNS


def test_prune_is_scoped_to_its_workspace(store: SessionStore) -> None:
    workspace_a, workspace_b = _id(), _id()
    with store._connection(write=True) as connection:
        a_rows = [
            _seed(
                connection,
                workspace_id=workspace_a,
                card_key=f"{i:064x}",
                kind="thread",
                thread_id=_id(),
                state="ended",
                ended_at=_at(i),
            )
            for i in range(card_runs.MAX_CARD_RUNS + 1)
        ]
        b_row = _seed(
            connection, workspace_id=workspace_b, card_key="a" * 64, state="ended", ended_at=_at(0)
        )
        card_runs.prune(connection, workspace_a)
        remaining_a = {
            item["run_id"]
            for item in connection.execute(
                "SELECT run_id FROM card_runs WHERE workspace_id=?", (workspace_a,)
            ).fetchall()
        }
        remaining_b = {
            item["run_id"]
            for item in connection.execute(
                "SELECT run_id FROM card_runs WHERE workspace_id=?", (workspace_b,)
            ).fetchall()
        }
    assert len(remaining_a) == card_runs.MAX_CARD_RUNS
    assert a_rows[0]["run_id"] not in remaining_a  # the oldest of workspace_a's own rows
    assert remaining_b == {b_row["run_id"]}


def _card_copy(connection: sqlite3.Connection, vault_id: str, key: str, state: str) -> None:
    """A Bot copy in `state` linked to the card `key` of `vault_id` (`worktree_cards`)."""
    worktree_id = _id()
    _insert(
        connection,
        "worktree_cards",
        {
            "worktree_id": worktree_id,
            "vault_id": vault_id,
            "card_ref": "kanban/card.md",
            "card_key": key,
            "linked_at": _STAMP,
        },
    )
    _insert(
        connection,
        "bot_code_copies",
        {
            "worktree_id": worktree_id,
            "workspace_id": _id(),
            "bot_id": _id(),
            "session_id": _id(),
            "thread_id": None,
            "state": state,
            "created_at": _STAMP,
        },
    )


def test_prune_keeps_the_task_check_and_fix_rows_of_a_card_whose_copy_is_not_former(
    store: SessionStore,
) -> None:
    """A card's task, check and fix rows decide which sessions reach its Bot copy or are refused
    it, so prune keeps them, even the oldest, while the card has a copy not yet `former`, and
    deletes the next oldest rows in the usual order instead: the card's thread row, and the rows
    of a card whose copies are all `former`."""
    workspace_id = _id()
    held, settled = "a" * 64, "b" * 64
    with store._connection(write=True) as connection:
        _card_copy(connection, workspace_id, held, "released")
        _card_copy(connection, workspace_id, settled, "former")
        _card_copy(connection, workspace_id, settled, "former")
        kept = [
            _seed(
                connection,
                workspace_id=workspace_id,
                card_key=held,
                kind=kind,
                review_key=None if kind == "task" else f"{i:064x}",
                state="ended",
                ended_at=_at(i),
            )
            for i, kind in enumerate(("task", "check", "fix"))
        ]
        held_thread = _seed(
            connection,
            workspace_id=workspace_id,
            card_key=held,
            kind="thread",
            thread_id=_id(),
            state="ended",
            ended_at=_at(3),
        )
        settled_task = _seed(
            connection,
            workspace_id=workspace_id,
            card_key=settled,
            kind="task",
            state="ended",
            ended_at=_at(4),
        )
        settled_check = _seed(
            connection,
            workspace_id=workspace_id,
            card_key=settled,
            kind="check",
            review_key="d" * 64,
            state="ended",
            ended_at=_at(5),
        )
        filler = [
            _seed(
                connection,
                workspace_id=workspace_id,
                card_key=f"{i:064x}",
                kind="task",
                state="ended",
                ended_at=_at(100 + i),
            )
            for i in range(card_runs.MAX_CARD_RUNS - 4)
        ]
        card_runs.prune(connection, workspace_id)
        remaining = {
            item["run_id"]
            for item in connection.execute(
                "SELECT run_id FROM card_runs WHERE workspace_id=?", (workspace_id,)
            ).fetchall()
        }
    assert all(row["run_id"] in remaining for row in kept)
    assert held_thread["run_id"] not in remaining
    assert settled_task["run_id"] not in remaining
    assert settled_check["run_id"] in remaining  # check and fix rows go after the others
    assert all(row["run_id"] in remaining for row in filler)
    assert len(remaining) == card_runs.MAX_CARD_RUNS


@pytest.mark.parametrize(("kind", "keep"), [("task", 8), ("routine", 1), ("check", 1), ("fix", 2)])
def test_prune_keeps_a_vault_cards_newest_ended_runs_by_kind(
    store: SessionStore, kind: str, keep: int
) -> None:
    """A live claim may be given back. Rank the ended runs by start time, then run id."""
    workspace_id = _id()
    with store._connection(write=True) as connection:
        # The oldest two starts tie at the cutoff. The lower id ends last.
        ended = [
            _seed(
                connection,
                workspace_id=workspace_id,
                run_id=f"{i:036d}",
                kind=kind,
                review_key=f"{i:064x}" if kind in ("check", "fix") else None,
                state="ended",
                started_at=_at(max(i, 1)),
                ended_at=_at(100 - i),
            )
            for i in range(keep + 1)
        ]
        live = _seed(
            connection,
            workspace_id=workspace_id,
            kind=kind,
            review_key="a" * 64 if kind in ("check", "fix") else None,
            started_at=_at(101),
        )
        for i in range(card_runs.MAX_CARD_RUNS - keep - 1):
            _seed(
                connection,
                workspace_id=workspace_id,
                card_key=f"{i:064x}",
                kind="task",
                state="ended",
                ended_at=_at(200 + i),
            )
        card_runs.prune(connection, workspace_id)
        remaining = {
            row["run_id"]
            for row in connection.execute(
                "SELECT run_id FROM card_runs WHERE card_key=?", ("a" * 64,)
            )
        }
    assert remaining == {row["run_id"] for row in [*ended[1:], live]}


def test_bind_routine_binds_when_a_bot_has_the_profile_and_vault(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        session_id = _id()
        run_id = card_runs.bind_routine(
            connection,
            session_id=session_id,
            workspace_id=bot["workspace_id"],
            profile_id=bot["profile_id"],
            ref="kanban/card.md",
            now=_STAMP,
        )
        assert run_id is not None
        row = _row(connection, run_id)
    assert row["bot_id"] == bot["bot_id"]
    assert row["kind"] == "routine"
    assert row["thread_id"] is None
    assert row["state"] == "live"
    assert row["session_id"] == session_id


def test_bind_routine_returns_none_without_a_matching_bot(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        result = card_runs.bind_routine(
            connection,
            session_id=_id(),
            workspace_id=_id(),
            profile_id=_id(),
            ref="kanban/card.md",
            now=_STAMP,
        )
    assert result is None


def test_bind_routine_replays_the_same_session(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        session_id = _id()
        run_id1 = card_runs.bind_routine(
            connection,
            session_id=session_id,
            workspace_id=bot["workspace_id"],
            profile_id=bot["profile_id"],
            ref="kanban/card.md",
            now=_STAMP,
        )
    with store._connection(write=True) as connection:
        run_id2 = card_runs.bind_routine(
            connection,
            session_id=session_id,
            workspace_id=bot["workspace_id"],
            profile_id=bot["profile_id"],
            ref="kanban/card.md",
            now=_LATER,
        )
        (count,) = connection.execute("SELECT count(*) FROM card_runs").fetchone()
    assert run_id1 == run_id2
    assert count == 1


def test_bind_routine_refuses_a_session_already_bound_to_a_different_card(
    store: SessionStore,
) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        session_id = _id()
        card_runs.bind_routine(
            connection,
            session_id=session_id,
            workspace_id=bot["workspace_id"],
            profile_id=bot["profile_id"],
            ref="kanban/one.md",
            now=_STAMP,
        )
    with (
        store._connection(write=True) as connection,
        pytest.raises(card_runs.CardRunError) as error,
    ):
        card_runs.bind_routine(
            connection,
            session_id=session_id,
            workspace_id=bot["workspace_id"],
            profile_id=bot["profile_id"],
            ref="kanban/two.md",
            now=_LATER,
        )
    assert error.value.code == "card_held"


def test_bind_routine_refuses_when_another_live_run_holds_the_card(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        task_session = _binding(connection, bot)
        card_runs.bind_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=task_session,
            ref="kanban/card.md",
            kind="task",
            thread_id=None,
            now=_STAMP,
        )
    with (
        store._connection(write=True) as connection,
        pytest.raises(card_runs.CardRunError) as error,
    ):
        card_runs.bind_routine(
            connection,
            session_id=_id(),
            workspace_id=bot["workspace_id"],
            profile_id=bot["profile_id"],
            ref="kanban/card.md",
            now=_LATER,
        )
    assert error.value.code == "card_held"


def test_set_live_ends_a_live_run(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        session_id = _binding(connection, bot)
        run_id, _ = card_runs.bind_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session_id,
            ref="kanban/card.md",
            kind="task",
            thread_id=None,
            now=_STAMP,
        )
    with store._connection(write=True) as connection:
        applied = card_runs.set_live(connection, run_id, False, _LATER)
        row = _row(connection, run_id)
    assert applied is True
    assert row["state"] == "ended"
    assert row["ended_at"] == _LATER


def test_set_live_ending_an_already_ended_run_is_a_noop_success(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        session_id = _binding(connection, bot)
        run_id, _ = card_runs.bind_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session_id,
            ref="kanban/card.md",
            kind="task",
            thread_id=None,
            now=_STAMP,
        )
    with store._connection(write=True) as connection:
        card_runs.set_live(connection, run_id, False, _LATER)
    with store._connection(write=True) as connection:
        applied = card_runs.set_live(connection, run_id, False, _at(2))
        row = _row(connection, run_id)
    assert applied is True
    assert row["ended_at"] == _LATER


def test_a_reopened_older_run_is_its_cards_row(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
    runs: list[tuple[str, str]] = []
    for start in (_STAMP, _LATER):
        with store._connection(write=True) as connection:
            session_id = _binding(connection, bot)
            run_id, _ = card_runs.bind_run(
                connection,
                bot_id=bot["bot_id"],
                session_id=session_id,
                ref="kanban/card.md",
                kind="task",
                thread_id=None,
                now=start,
            )
            runs.append((run_id, session_id))
            card_runs.set_live(connection, run_id, False, start)
    first, chat = runs[0]
    with store._connection(write=True) as connection:
        assert card_runs.set_live(connection, first, True, _at(2))
        (row,) = card_runs.rows_for_bot(connection, bot["bot_id"])
    assert (row["state"], row["session_id"], row["starts"]) == ("live", chat, 2)


def test_set_live_reopens_an_ended_run(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        session_id = _binding(connection, bot)
        run_id, _ = card_runs.bind_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session_id,
            ref="kanban/card.md",
            kind="task",
            thread_id=None,
            now=_STAMP,
        )
    with store._connection(write=True) as connection:
        card_runs.set_live(connection, run_id, False, _LATER)
    with store._connection(write=True) as connection:
        applied = card_runs.set_live(connection, run_id, True, _at(2))
        row = _row(connection, run_id)
    assert applied is True
    assert row["state"] == "live"
    assert row["ended_at"] is None


def test_set_live_reopening_an_already_live_run_is_a_noop_success(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        session_id = _binding(connection, bot)
        run_id, _ = card_runs.bind_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session_id,
            ref="kanban/card.md",
            kind="task",
            thread_id=None,
            now=_STAMP,
        )
        applied = card_runs.set_live(connection, run_id, True, _LATER)
    assert applied is True


def test_set_live_refuses_a_reopen_while_another_live_run_holds_the_card(
    store: SessionStore,
) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        session1 = _binding(connection, bot)
        run_id1, _ = card_runs.bind_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session1,
            ref="kanban/card.md",
            kind="task",
            thread_id=None,
            now=_STAMP,
        )
    with store._connection(write=True) as connection:
        card_runs.set_live(connection, run_id1, False, _LATER)
        session2 = _binding(connection, bot)
        card_runs.bind_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session2,
            ref="kanban/card.md",
            kind="task",
            thread_id=None,
            now=_at(2),
        )
    with store._connection(write=True) as connection:
        refused = card_runs.set_live(connection, run_id1, True, _at(3))
        row = _row(connection, run_id1)
    assert refused is False
    assert row["state"] == "ended"


def test_set_live_returns_false_for_an_unknown_run_id(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        assert card_runs.set_live(connection, _id(), True, _STAMP) is False
        assert card_runs.set_live(connection, _id(), False, _STAMP) is False


def test_end_live_ends_every_live_row_and_returns_its_workspaces(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot1 = _bot(connection)
        bot2 = _bot(connection)
        session1 = _binding(connection, bot1)
        session2 = _binding(connection, bot2)
        run_id1, _ = card_runs.bind_run(
            connection,
            bot_id=bot1["bot_id"],
            session_id=session1,
            ref="kanban/one.md",
            kind="task",
            thread_id=None,
            now=_STAMP,
        )
        run_id2, _ = card_runs.bind_run(
            connection,
            bot_id=bot2["bot_id"],
            session_id=session2,
            ref="kanban/two.md",
            kind="task",
            thread_id=None,
            now=_STAMP,
        )
    with store._connection(write=True) as connection:
        card_runs.set_live(connection, run_id2, False, _LATER)  # already ended beforehand
    with store._connection(write=True) as connection:
        workspaces = card_runs.end_live(connection, _at(5))
        by_id = {
            item["run_id"]: item
            for item in connection.execute("SELECT run_id,state,ended_at FROM card_runs").fetchall()
        }
    assert workspaces == [bot1["workspace_id"]]  # bot2's run was already ended, not live
    assert by_id[run_id1]["state"] == "ended"
    assert by_id[run_id1]["ended_at"] == _at(5)
    assert by_id[run_id2]["ended_at"] == _LATER  # untouched: it was not live


def test_end_live_is_a_noop_without_live_rows(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        assert card_runs.end_live(connection, _STAMP) == []


def test_rows_for_bot_returns_the_newest_run_per_card_newest_first(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        _seed(
            connection,
            bot_id=bot["bot_id"],
            card_key="a" * 64,
            ref="kanban/old-on-a.md",
            kind="task",
            state="ended",
            started_at=_at(0),
            ended_at=_at(1),
        )
        newest_a = _seed(
            connection,
            bot_id=bot["bot_id"],
            card_key="a" * 64,
            ref="kanban/a.md",
            kind="task",
            state="ended",
            started_at=_at(5),
            ended_at=_at(6),
        )
        newest_b = _seed(
            connection,
            bot_id=bot["bot_id"],
            card_key="b" * 64,
            ref="kanban/b.md",
            kind="thread",
            thread_id=_id(),
            state="live",
            started_at=_at(10),
            ended_at=None,
        )
        rows = card_runs.rows_for_bot(connection, bot["bot_id"])
    assert [row["ref"] for row in rows] == [newest_b["ref"], newest_a["ref"]]
    assert rows[0]["state"] == "live"
    assert rows[1]["started_at"] == _at(5)


def test_rows_for_bot_marks_only_remembered_cards_auto(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        auto = _seed(connection, bot_id=bot["bot_id"], card_key="a" * 64, ref="kanban/a.md")
        _seed(
            connection,
            bot_id=bot["bot_id"],
            card_key="b" * 64,
            ref="kanban/b.md",
            started_at=_at(1),
        )
        # Same key under another workspace id is not the remembered pair.
        _seed(
            connection,
            bot_id=bot["bot_id"],
            card_key="c" * 64,
            ref="kanban/c.md",
            started_at=_at(2),
        )
        remembered = frozenset({(auto["workspace_id"], "a" * 64), (_id(), "c" * 64)})
        rows = card_runs.rows_for_bot(connection, bot["bot_id"], auto=remembered)
        plain = card_runs.rows_for_bot(connection, bot["bot_id"])
    by_ref = {row["ref"]: row for row in rows}
    assert by_ref["kanban/a.md"]["auto"] is True
    assert "auto" not in by_ref["kanban/b.md"]
    assert "auto" not in by_ref["kanban/c.md"]
    assert all("auto" not in row for row in plain)


def test_rows_for_bot_marks_only_published_cards_auto_published(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        pub = _seed(connection, bot_id=bot["bot_id"], card_key="a" * 64, ref="kanban/a.md")
        _seed(
            connection,
            bot_id=bot["bot_id"],
            card_key="b" * 64,
            ref="kanban/b.md",
            started_at=_at(1),
        )
        _seed(
            connection,
            bot_id=bot["bot_id"],
            card_key="c" * 64,
            ref="kanban/c.md",
            started_at=_at(2),
        )
        published = frozenset({(pub["workspace_id"], "a" * 64), (_id(), "c" * 64)})
        rows = card_runs.rows_for_bot(connection, bot["bot_id"], published=published)
        plain = card_runs.rows_for_bot(connection, bot["bot_id"])
    by_ref = {row["ref"]: row for row in rows}
    assert by_ref["kanban/a.md"]["auto_published"] is True
    assert "auto_published" not in by_ref["kanban/b.md"]
    assert "auto_published" not in by_ref["kanban/c.md"]
    assert all("auto_published" not in row for row in plain)


def test_rows_for_bot_counts_fix_rows_as_fixes_for_the_card_across_bots(
    store: SessionStore,
) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        # Same vault as `bot`: the fix count now names the workspace (A-9), and a card_key is
        # only ever shared within one workspace in practice (it hashes workspace_id with ref).
        other_bot = _bot(connection, workspace_id=bot["workspace_id"])
        _seed(
            connection,
            workspace_id=bot["workspace_id"],
            bot_id=bot["bot_id"],
            card_key="a" * 64,
            ref="kanban/a.md",
            kind="task",
            state="ended",
            started_at=_at(0),
            ended_at=_at(1),
        )
        _seed(
            connection,
            workspace_id=bot["workspace_id"],
            bot_id=other_bot["bot_id"],
            card_key="a" * 64,
            ref="kanban/a.md",
            kind="fix",
            review_key="c" * 64,
            state="ended",
            started_at=_at(2),
            ended_at=_at(3),
        )
        newest = _seed(
            connection,
            workspace_id=bot["workspace_id"],
            bot_id=bot["bot_id"],
            card_key="a" * 64,
            ref="kanban/a.md",
            kind="fix",
            review_key="d" * 64,
            state="ended",
            started_at=_at(4),
            ended_at=_at(5),
        )
        rows = card_runs.rows_for_bot(connection, bot["bot_id"])
    assert len(rows) == 1
    assert rows[0]["kind"] == "fix"
    assert rows[0]["started_at"] == newest["started_at"]
    assert rows[0]["fixes"] == 2  # both fix rows on the card, across both Bots


def test_rows_for_bot_caps_at_max_bot_rows(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        for i in range(card_runs.MAX_BOT_ROWS + 3):
            _seed(
                connection,
                bot_id=bot["bot_id"],
                card_key=f"{i:064x}",
                ref=f"kanban/c{i}.md",
                kind="task",
                state="ended",
                started_at=_at(i),
                ended_at=_at(i + 1),
            )
        rows = card_runs.rows_for_bot(connection, bot["bot_id"])
    assert len(rows) == card_runs.MAX_BOT_ROWS
    assert rows[0]["ref"] == f"kanban/c{card_runs.MAX_BOT_ROWS + 2}.md"


def test_rows_for_bot_keeps_a_card_kanban_shows_past_the_newest(store: SessionStore) -> None:
    """One Verifier serves the whole vault: a card that waits in review keeps its check however
    many newer cards that Bot ran on, and an old card that left Kanban still drops out."""
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        for i in range(card_runs.MAX_BOT_ROWS + 2):
            _seed(
                connection,
                bot_id=bot["bot_id"],
                card_key=f"{i:064x}",
                ref=f"kanban/c{i}.md",
                kind="check",
                review_key=f"{i:064x}",
                state="ended",
                started_at=_at(i),
                ended_at=_at(i + 1),
            )
        rows = card_runs.rows_for_bot(
            connection, bot["bot_id"], kanban=frozenset({"kanban/c0.md", "kanban/c9.md"})
        )
    assert [row["ref"] for row in rows[-2:]] == ["kanban/c2.md", "kanban/c0.md"]
    assert len(rows) == card_runs.MAX_BOT_ROWS + 1
    assert rows[-1]["review_key"] == "0" * 64


def test_rows_for_bot_is_scoped_to_the_bot(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        other = _bot(connection)
        _seed(connection, bot_id=other["bot_id"], card_key="a" * 64)
        rows = card_runs.rows_for_bot(connection, bot["bot_id"])
    assert rows == []


def _turn_ended(store: SessionStore, bot: dict[str, Any], session_id: str, status: str) -> None:
    """One recorded turn of `session_id` under `bot`, as the Bot learning recorder writes it."""
    EpisodeStore(store).record(
        Episode(
            _id(),
            bot["workspace_id"],
            bot["bot_id"],
            session_id,
            "task",
            _at(1),
            _at(2),
            cast(Any, status),
            False,
            0,
            (),
            False,
        )
    )


def test_prune_releases_the_removed_bots_stop_with_its_run(
    store: SessionStore, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(card_runs, "MAX_CARD_RUNS", 1)
    with store._connection(write=True) as connection:
        old = _bot(connection)
        workspace = old["workspace_id"]
        current = _bot(connection, workspace_id=workspace)
        first = _seed(
            connection,
            workspace_id=workspace,
            bot_id=old["bot_id"],
            kind="check",
            review_key="b" * 64,
        )
    _turn_ended(store, old, first["session_id"], "cancelled")
    _turn_ended(store, old, _id(), "cancelled")
    episodes = EpisodeStore(store)
    with store._connection(write=True) as connection:
        card_runs.end_removed_bot(connection, old["bot_id"], _at(3))
        connection.execute("DELETE FROM bots WHERE bot_id=?", (old["bot_id"],))
        second = _seed(
            connection,
            workspace_id=workspace,
            bot_id=current["bot_id"],
            kind="check",
            review_key="c" * 64,
            started_at=_at(4),
        )
        card_runs.prune(connection, workspace)
    assert [e.session_id for e in episodes.episodes(old["bot_id"], limit=5)] == [
        first["session_id"]
    ]
    with store._connection(write=True) as connection:
        assert card_runs.set_live(connection, second["run_id"], False, _at(5))
        card_runs.prune(connection, workspace)
        assert connection.execute("SELECT run_id FROM card_runs").fetchone()[0] == second["run_id"]
    assert episodes.episodes(old["bot_id"], limit=5) == []


def test_rows_for_bot_keys_match_exactly(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        seeded = _seed(
            connection,
            bot_id=bot["bot_id"],
            card_key="a" * 64,
            state="ended",
            started_at=_at(0),
            ended_at=_at(3),
        )
    _turn_ended(store, bot, seeded["session_id"], "cancelled")
    with store._connection() as connection:
        rows = card_runs.rows_for_bot(connection, bot["bot_id"])
    assert set(rows[0]) == {
        "ref",
        "kind",
        "review_key",
        "fixes",
        "state",
        "started_at",
        "ended_at",
        "session_id",
        "starts",
        "stopped",
    }
    assert rows[0]["session_id"] == seeded["session_id"]


def test_rows_for_bot_marks_a_run_its_owner_stopped(store: SessionStore) -> None:
    seeded: dict[str, dict[str, Any]] = {}
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        for letter, kind, state in (
            ("a", "task", "ended"),
            ("b", "task", "ended"),
            ("c", "task", "live"),
            ("d", "thread", "ended"),
            ("e", "task", "ended"),
            ("f", "check", "ended"),
        ):
            seeded[letter] = _seed(
                connection,
                workspace_id=bot["workspace_id"],
                bot_id=bot["bot_id"],
                card_key=letter * 64,
                ref=f"kanban/{letter}.md",
                kind=kind,
                review_key="d" * 64 if kind == "check" else None,
                thread_id=_id() if kind == "thread" else None,
                state=state,
                started_at=_at(0),
                ended_at=_at(3) if state == "ended" else None,
            )
    for letter, status in (
        ("a", "cancelled"),
        ("b", "success"),
        ("c", "cancelled"),
        ("d", "cancelled"),
        ("f", "cancelled"),
    ):
        _turn_ended(store, bot, seeded[letter]["session_id"], status)
    with store._connection() as connection:
        rows = card_runs.rows_for_bot(connection, bot["bot_id"])
    by_ref = {row["ref"]: row for row in rows}
    assert by_ref["kanban/a.md"]["stopped"] is True
    assert by_ref["kanban/f.md"]["stopped"] is True  # any ended run but a thread, not only a task
    for letter in "bcde":  # a success, a live run, a thread, no episode (history is whole)
        assert "stopped" not in by_ref[f"kanban/{letter}.md"], letter


def test_rows_for_bot_caps_starts_at_max_card_runs(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        for i in range(card_runs.MAX_CARD_RUNS + 1):
            _seed(
                connection,
                workspace_id=bot["workspace_id"],
                bot_id=bot["bot_id"],
                card_key="a" * 64,
                kind="task",
                state="ended",
                started_at=_at(i),
                ended_at=_at(i + 1),
            )
        rows = card_runs.rows_for_bot(connection, bot["bot_id"])
    assert rows[0]["starts"] == card_runs.MAX_CARD_RUNS


def test_rows_for_bot_counts_each_cards_task_rows_as_starts(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        other = _bot(connection, workspace_id=bot["workspace_id"])
        for i in range(3):
            _seed(
                connection,
                workspace_id=bot["workspace_id"],
                bot_id=bot["bot_id"],
                card_key="a" * 64,
                ref="kanban/a.md",
                kind="task",
                state="ended",
                started_at=_at(i),
                ended_at=_at(i + 1),
            )
        # A thread row hides the newest run's kind but not the card's start count.
        _seed(
            connection,
            workspace_id=bot["workspace_id"],
            bot_id=bot["bot_id"],
            card_key="a" * 64,
            ref="kanban/a.md",
            kind="thread",
            thread_id=_id(),
            state="ended",
            started_at=_at(5),
            ended_at=_at(6),
        )
        _seed(
            connection,
            workspace_id=bot["workspace_id"],
            bot_id=other["bot_id"],
            card_key="a" * 64,
            ref="kanban/a.md",
            kind="task",
            state="ended",
            started_at=_at(7),
            ended_at=_at(8),
        )
        _seed(
            connection,
            workspace_id=bot["workspace_id"],
            bot_id=bot["bot_id"],
            card_key="b" * 64,
            ref="kanban/b.md",
            kind="task",
            started_at=_at(9),
        )
        _seed(
            connection,
            workspace_id=bot["workspace_id"],
            bot_id=bot["bot_id"],
            card_key="c" * 64,
            ref="kanban/c.md",
            kind="thread",
            thread_id=_id(),
            started_at=_at(10),
        )
        rows = card_runs.rows_for_bot(connection, bot["bot_id"])
    by_ref = {row["ref"]: row for row in rows}
    assert by_ref["kanban/a.md"]["starts"] == 3
    assert by_ref["kanban/b.md"]["starts"] == 1
    assert "starts" not in by_ref["kanban/c.md"]


def test_rows_for_bot_per_bot_read_searches_the_bot_index(store: SessionStore) -> None:
    """R2-3 (A-9): the per-Bot scan must use `card_runs_bot (bot_id, started_at)`, not scan the
    whole table, so a 64-Bot list stays cheap at the reachable maximum (MAX_BOTS x MAX_CARD_RUNS
    rows per workspace)."""
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        _many_cards(connection, bot, card_runs.MAX_CARD_RUNS)
        spy = _Spy(connection)
        card_runs.rows_for_bot(cast(sqlite3.Connection, spy), bot["bot_id"])
        sql, params = next(call for call in spy.calls if "WHERE bot_id=?" in call[0])
        plan = _plan(connection, sql, params)
    assert any("SEARCH card_runs" in step and "card_runs_bot" in step for step in plan), plan
    assert not any("SCAN card_runs" in step for step in plan), plan


def test_rows_for_bot_fix_count_searches_the_review_index(store: SessionStore) -> None:
    """R2-3 (A-9): the fix count must name the workspace and `review_key IS NOT NULL`, so it
    searches the covering partial index `card_runs_review`, never a table scan."""
    with store._connection(write=True) as connection:
        bot = _bot(connection)
        _many_cards(connection, bot, card_runs.MAX_CARD_RUNS - 1)
        _seed(
            connection,
            workspace_id=bot["workspace_id"],
            bot_id=bot["bot_id"],
            card_key="f" * 64,
            ref="kanban/f.md",
            kind="fix",
            review_key="a" * 64,
            state="ended",
            started_at=_at(500),
            ended_at=_at(501),
        )
        spy = _Spy(connection)
        card_runs.rows_for_bot(cast(sqlite3.Connection, spy), bot["bot_id"])
        sql, params = next(call for call in spy.calls if "kind='fix'" in call[0])
        plan = _plan(connection, sql, params)
    assert any("SEARCH card_runs" in step and "card_runs_review" in step for step in plan), plan
    assert not any("SCAN card_runs" in step for step in plan), plan


def test_app_card_run_counts_task_check_fix_and_routine_rows(store: SessionStore) -> None:
    assert card_runs.GUARDED_KINDS == ("task", "check", "fix", "routine")
    thread = _id()
    with store._connection(write=True) as connection:
        sessions = {}
        for n, kind in enumerate(("task", "check", "fix", "routine", "thread")):
            extra: dict[str, Any] = {"card_key": f"{n:064x}"}
            if kind in ("check", "fix"):
                extra["review_key"] = f"{n + 9:064x}"
            if kind == "thread":
                extra["thread_id"] = thread
            row = _seed(connection, kind=kind, **extra)
            sessions[kind] = row["session_id"]
        ended = _seed(connection, kind="task", state="ended", ended_at=_LATER, card_key="e" * 64)
        connection.row_factory = sqlite3.Row
        for kind in ("task", "check", "fix", "routine"):
            assert card_runs.app_card_run(connection, sessions[kind]), kind
        assert not card_runs.app_card_run(connection, sessions["thread"])
        assert card_runs.app_card_run(connection, ended["session_id"])  # ended still counts
        assert not card_runs.app_card_run(connection, _id())


def test_app_card_run_reads_with_one_indexed_lookup(store: SessionStore) -> None:
    with store._connection(write=True) as connection:
        row = _seed(connection, kind="task")
        spy = _Spy(connection)
        assert card_runs.app_card_run(cast(sqlite3.Connection, spy), row["session_id"])
        (sql, params) = spy.calls[0]
        assert len(spy.calls) == 1 and "LIMIT 1" in sql
        plan = _plan(connection, sql, params)
    assert not any("SCAN card_runs" in step for step in plan), plan


def test_card_run_error_carries_its_code() -> None:
    error = card_runs.CardRunError("card_held")
    assert error.code == "card_held"
    assert str(error) == "card_held"
