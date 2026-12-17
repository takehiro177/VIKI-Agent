"""The owner's saved actions as rows of `decision_saved_actions`, one per saved idea.

`load` reads every scope's rows as the saved records `action_registry.install` takes; it does not
install them (the engine does, between cycles). `insert` adds a row inside the caller's write
transaction, so an offer's approval and its row commit together. `turn_on`, `set_by_itself` and
`retire` each change one row in one write transaction, stamp `updated_at` and add one to its
revision; `turn_on` is the only writer of `turned_on_at`, and a retired row is kept. `shadow_tally`
counts what a saved action matched silently, from the scope's episodes rather than its items, so
an item since staled or pruned still counts.

Refusals are `DecisionLoopError` codes: invalid_request, unknown_item, not_applicable, limit, and
unavailable for store and privacy failures. `load` logs one fixed line when it skips rows.
"""

from __future__ import annotations

import contextlib
import dataclasses
import logging
import sqlite3
import time
from collections.abc import Callable, Iterator
from datetime import UTC, datetime

from viki_agent import protection
from viki_agent.automation.routines import parse_stamp, stamp
from viki_agent.conversations.drafts import require_private_store
from viki_agent.decision_loop import rules
from viki_agent.decision_loop.action_registry import MAX_SAVED, ActionRecord, is_saved_name
from viki_agent.decision_loop.contracts import DecisionLoopError
from viki_agent.decision_loop.proposals import _id
from viki_agent.decision_loop.saved_actions import SavedRow, record_of
from viki_agent.storage import SessionStore, StateError

log = logging.getLogger(__name__)

MAX_EXAMPLES = 5  # item keys `shadow_tally` gives
_COLUMNS = ",".join(field.name for field in dataclasses.fields(SavedRow))
_SHADOW_REASON = f"rules:{rules.SAVED_SHADOW}"  # the episode reason of a silent saved match


class SavedActions:
    """The `decision_saved_actions` rows of every workspace scope."""

    def __init__(self, store: SessionStore, *, wall: Callable[[], int] = time.time_ns) -> None:
        self.store = store
        self._wall = wall

    @contextlib.contextmanager
    def _transaction(self, *, write: bool) -> Iterator[sqlite3.Connection]:
        try:
            require_private_store(self.store)
            with self.store._connection(write=write) as connection:
                yield connection
        except StateError, protection.ProtectionError:
            raise DecisionLoopError("unavailable") from None

    def load(self) -> tuple[ActionRecord, ...]:
        """Every scope's saved records in creation order, then name: each row through
        `record_of`. A row it refuses, and any row past the first `MAX_SAVED` records, is
        skipped, with one log line a load, so `action_registry.install` takes the result."""
        with self._transaction(write=False) as connection:
            found = connection.execute(
                f"SELECT {_COLUMNS} FROM decision_saved_actions ORDER BY created_at,name"
            ).fetchall()
        records: list[ActionRecord] = []
        skipped = 0
        for values in found:
            built = record_of(SavedRow(*values))
            if built is None or len(records) >= MAX_SAVED:
                skipped += 1
            else:
                records.append(built)
        if skipped:
            log.warning("decision saved actions skipped: %d", skipped)
        return tuple(records)

    def rows(self, scope: str) -> list[SavedRow]:
        """The scope's rows in creation order, then name, every state, read as stored."""
        scope = _id(scope)
        with self._transaction(write=False) as connection:
            found = connection.execute(
                f"SELECT {_COLUMNS} FROM decision_saved_actions WHERE scope=? "
                "ORDER BY created_at,name",
                (scope,),
            ).fetchall()
        return [SavedRow(*values) for values in found]

    @staticmethod
    def count(connection: sqlite3.Connection) -> int:
        """The rows of all scopes in every state, read on the caller's `connection`."""
        (total,) = connection.execute("SELECT count(*) FROM decision_saved_actions").fetchone()
        return int(total)

    @staticmethod
    def holds_shape(connection: sqlite3.Connection, scope: str, shape: str) -> bool:
        """Whether the scope holds a row of `shape` (a `shape_hash`) in any state."""
        scope = _id(scope)
        return (
            connection.execute(
                "SELECT 1 FROM decision_saved_actions WHERE scope=? AND shape=?", (scope, shape)
            ).fetchone()
            is not None
        )

    @classmethod
    def insert(cls, connection: sqlite3.Connection, row: SavedRow) -> None:
        """Add `row` inside the caller's write transaction on `connection`.

        The first thing wrong is refused, in this order: a row `record_of` refuses, or whose
        scope or proposal id is not a lower-case UUID (invalid_request); `MAX_SAVED` rows
        already held over all scopes (limit); a row the table refuses, such as a name, shape
        in its scope or proposal id already held (not_applicable)."""
        if record_of(row) is None:
            raise DecisionLoopError("invalid_request")
        _id(row.scope)
        _id(row.proposal_id)
        if cls.count(connection) >= MAX_SAVED:
            raise DecisionLoopError("limit")
        try:
            connection.execute(
                f"INSERT INTO decision_saved_actions ({_COLUMNS}) "
                f"VALUES ({','.join('?' * len(dataclasses.fields(SavedRow)))})",
                dataclasses.astuple(row),
            )
        except sqlite3.IntegrityError:
            raise DecisionLoopError("not_applicable") from None

    def turn_on(self, scope: str, name: str, now: datetime | None = None) -> SavedRow:
        """Turn a shadow row on once its shadow week is over (`now` at or past
        `shadow_until`); answer the row as written. unknown_item when the scope holds no row
        named `name`; not_applicable for any other state or before `shadow_until`."""

        def change(row: SavedRow, stamped: str) -> SavedRow:
            try:
                ready = stamped >= stamp(parse_stamp(row.shadow_until))
            except ValueError:
                ready = False
            if row.state != "shadow" or not ready:
                raise DecisionLoopError("not_applicable")
            return dataclasses.replace(row, state="on", turned_on_at=stamped)

        return self._change(scope, name, now, change)

    def set_by_itself(
        self, scope: str, name: str, on: bool, now: datetime | None = None
    ) -> SavedRow:
        """Set whether the row's plan chat starts by itself; answer the row as written.
        invalid_request unless `on` is a bool; unknown_item without the row; not_applicable
        when it is retired or has no plan step."""
        if type(on) is not bool:
            raise DecisionLoopError("invalid_request")

        def change(row: SavedRow, _stamped: str) -> SavedRow:
            if row.state == "retired" or "plan" not in row.steps.split(" "):
                raise DecisionLoopError("not_applicable")
            return dataclasses.replace(row, by_itself=int(on))

        return self._change(scope, name, now, change)

    def retire(self, scope: str, name: str, now: datetime | None = None) -> SavedRow:
        """Retire the row for good, keeping it; answer the row as written. unknown_item
        without the row; not_applicable when it is already retired."""

        def change(row: SavedRow, stamped: str) -> SavedRow:
            if row.state == "retired":
                raise DecisionLoopError("not_applicable")
            return dataclasses.replace(row, state="retired", retired_at=stamped)

        return self._change(scope, name, now, change)

    def shadow_tally(self, scope: str, name: str, since: datetime) -> tuple[int, tuple[str, ...]]:
        """How many distinct items saved action `name` matched silently in the scope since
        `since`, and the newest `MAX_EXAMPLES` of their item keys, newest first. Read from the
        decision episodes the rules held as shadow, so an item since staled or pruned counts."""
        scope = _id(scope)
        if not is_saved_name(name):
            raise DecisionLoopError("invalid_request")
        where = (
            "FROM decision_episodes WHERE scope=? AND candidate=? AND entry='decision' "
            "AND reason=? AND created_at>=? AND item_key IS NOT NULL"
        )
        values = (scope, name, _SHADOW_REASON, stamp(since))
        with self._transaction(write=False) as connection:
            (total,) = connection.execute(
                f"SELECT count(DISTINCT item_key) {where}", values
            ).fetchone()
            keys = connection.execute(
                f"SELECT item_key {where} GROUP BY item_key "
                "ORDER BY max(created_at) DESC,item_key LIMIT ?",
                (*values, MAX_EXAMPLES),
            ).fetchall()
        return int(total), tuple(key for (key,) in keys)

    def _change(
        self,
        scope: str,
        name: str,
        now: datetime | None,
        change: Callable[[SavedRow, str], SavedRow],
    ) -> SavedRow:
        """Read the scope's row `name`, let `change` refuse it or answer it changed, and write
        that with `updated_at` stamped and the revision one higher, in one write transaction."""
        scope = _id(scope)
        if not is_saved_name(name):
            raise DecisionLoopError("invalid_request")
        if now is None:
            now = datetime.fromtimestamp(self._wall() / 1_000_000_000, UTC)
        stamped = stamp(now)
        with self._transaction(write=True) as connection:
            found = connection.execute(
                f"SELECT {_COLUMNS} FROM decision_saved_actions WHERE scope=? AND name=?",
                (scope, name),
            ).fetchone()
            if found is None:
                raise DecisionLoopError("unknown_item")
            row = SavedRow(*found)
            written = dataclasses.replace(
                change(row, stamped), updated_at=stamped, revision=row.revision + 1
            )
            try:
                connection.execute(
                    "UPDATE decision_saved_actions SET state=?,by_itself=?,updated_at=?,"
                    "turned_on_at=?,retired_at=?,revision=? WHERE name=?",
                    (
                        written.state,
                        written.by_itself,
                        written.updated_at,
                        written.turned_on_at,
                        written.retired_at,
                        written.revision,
                        name,
                    ),
                )
            except sqlite3.IntegrityError:
                raise DecisionLoopError("not_applicable") from None
        return written
