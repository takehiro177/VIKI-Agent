"""Offers to save an idea the owner keeps accepting as an action, sealed in the app's own store.

`offer` tallies the scope's idea episodes (`act_idea`) of the last `SAVE_WINDOW`, at most
`MAX_EPISODES` of them, grouped by item. An item any episode of which took Not useful or Stop
these (`wrong` or `mute`) is out. An accept is an episode that was opened, had a button pressed
(`acted_at`) or took Useful; an item counts once when all its accepts carry one shape
(`saved_actions.shape_of` of the episode's evidence), on the day, in the zone of `now`, of its
earliest accept. A shape with `SAVE_ACCEPTS` items on `SAVE_DAYS` days is offered, newest accept
first, only when the scope holds no open offer, no offer of that shape in any state and no saved
row of it in any state (the owner said no or retired it), and the saved rows plus the open offers
of every scope stay under `MAX_SAVED`.

An offer is a `decision_proposals` row named `OFFER`, beside `proposals.QuestionProposals`' and
`changes.ChangeProposals`' rows; each class reads its own names only. `proposed_sha256` holds the
shape's hash, and the body seals the canonical JSON of the shape and its items by day under a
context that names the row's scope and id. A row reads back when its id and stamps are in shape,
it has no reason, and its body opens to a shape that hashes to its column with 2 to 31 ascending
days; any other row is left out of `inbox_items` and `act`, but still blocks its shape, holds the
scope's one open offer and counts toward the cap. A row's state comes from its stamps: open,
approved or rejected.

`act` approves or rejects an open offer at the revision the owner saw (`proposals._revision` of
the hash and both stamps). An approval stamps the offer and inserts the shadow row
(`saved_store.SavedActions.insert`) in one write transaction, so a refused insert leaves the offer
open. `item` words an offer for Approvals with the record that row stands for.

Refusals are `DecisionLoopError` codes: invalid_request, unknown_item, not_applicable, limit, and
unavailable for store and protection failures. Nothing here logs.
"""

from __future__ import annotations

import contextlib
import json
import re
import sqlite3
import time
import uuid
from collections import Counter
from collections.abc import Callable, Iterator, Sequence
from dataclasses import dataclass, replace
from datetime import UTC, date, datetime, timedelta, tzinfo
from typing import Any, NamedTuple

from viki_agent import protection
from viki_agent.api_json import unique_object
from viki_agent.automation.routines import RoutineError, _uuid, parse_stamp
from viki_agent.conversations.drafts import require_private_store
from viki_agent.decision_loop import ideas, words
from viki_agent.decision_loop.action_registry import MAX_SAVED, ActionRecord
from viki_agent.decision_loop.agenda import _is_key, _require, _seal, _stamp
from viki_agent.decision_loop.contracts import DecisionLoopError, canonical_json
from viki_agent.decision_loop.proposals import ACTIONS, _id, _open, _revision
from viki_agent.decision_loop.saved_actions import (
    SAVE_ACCEPTS,
    SAVE_DAYS,
    SAVE_WINDOW,
    SHADOW_DAYS,
    SavedRow,
    Shape,
    name_for,
    record_of,
    shape_hash,
    shape_of,
)
from viki_agent.decision_loop.saved_store import SavedActions
from viki_agent.storage import SessionStore, StateError

OFFER = "save_action"  # the `decision_proposals` name of an offer
MAX_EPISODES = 2000  # idea episodes one tally reads
MAX_DAYS = 31  # days an offer lists: a 30-day window touches at most 31 dates

_CONTEXT = b"VIKI decision saved offer v1\x00"
_COLUMNS = "proposal_id,proposed_sha256,created_at,updated_at,approved_at,rejected_at,reason"
_BODY_KEYS = frozenset({"by_day", "draft", "flag", "kind", "steps"})
_BODY_BYTES = 8192  # the most a `decision_proposals` body holds
_DAY = re.compile(r"\d{4}-\d{2}-\d{2}")
_TURNED_DOWN = ("wrong", "mute")
_OPEN = "approved_at IS NULL AND rejected_at IS NULL"
# The record's wait, as the idea card words `ideas.IDEA_WAIT`.
_SINCE = datetime(2000, 1, 1, tzinfo=UTC)
_WAIT = words.wait_words(_SINCE, _SINCE + ideas.IDEA_WAIT)
_TITLE = "Save as an action: "
_COOLDOWN = "One item a day for each thing it matches."
_SHADOW = (
    "It runs silently for a week first. Then you see what it would have raised and turn it on."
)

ByDay = tuple[tuple[str, int], ...]  # ("YYYY-MM-DD", items) pairs, days ascending


@dataclass(frozen=True)
class OfferRecord:
    """One offer as read back: the shape it would save and its counted items by day."""

    proposal_id: str
    scope: str
    shape: Shape
    by_day: ByDay
    created_at: str
    updated_at: str
    approved_at: str | None
    rejected_at: str | None

    @property
    def state(self) -> str:
        if self.rejected_at is not None:
            return "rejected"
        return "open" if self.approved_at is None else "approved"

    @property
    def revision(self) -> str:
        """The revision an act names (see the module docstring)."""
        return _revision(shape_hash(self.shape), self.approved_at, self.rejected_at)


class _Row(NamedTuple):
    proposal_id: str
    proposed_sha256: str
    created_at: str
    updated_at: str
    approved_at: str | None
    rejected_at: str | None
    reason: str | None
    body: bytes


class SavedOffers:
    """The offer rows of `decision_proposals`, in every workspace scope."""

    def __init__(
        self, store: SessionStore, saved: SavedActions, *, wall: Callable[[], int] = time.time_ns
    ) -> None:
        self.store = store
        self._saved = saved
        self._wall = wall

    @contextlib.contextmanager
    def _transaction(self, *, write: bool) -> Iterator[sqlite3.Connection]:
        try:
            require_private_store(self.store)
            with self.store._connection(write=write) as connection:
                yield connection
        except StateError, protection.ProtectionError:
            raise DecisionLoopError("unavailable") from None

    def offer(self, scope: str, now: datetime) -> OfferRecord | None:
        """File the scope's next offer, if a shape is ready (see the module docstring); answer
        it, or None. `now` is an aware instant in the engine's zone: it names the days."""
        scope = _id(scope)
        stamped = _stamp(now)
        zone = now.tzinfo or UTC  # `_stamp` takes aware instants only
        with self._transaction(write=False) as connection:
            found = connection.execute(
                "SELECT item_key,evidence,opened_at,acted_at,feedback,feedback_at "
                "FROM decision_episodes WHERE scope=? AND entry='decision' "
                "AND candidate='act_idea' AND item_key IS NOT NULL AND created_at>=? "
                "ORDER BY created_at DESC LIMIT ?",
                (scope, _stamp(now - SAVE_WINDOW), MAX_EPISODES),
            ).fetchall()
        ready = _ready(found, zone)
        if not ready:
            return None
        with self._transaction(write=False) as connection:
            chosen = self._next(connection, scope, ready)
        if chosen is None:
            return None
        shape, by_day = chosen
        proposal_id = str(uuid.uuid4())
        body = _seal(_context(scope, proposal_id), _plain(shape, by_day), _BODY_BYTES)
        with self._transaction(write=True) as connection:
            if self._next(connection, scope, [chosen]) is None:
                return None  # another write came between; the next call looks again
            connection.execute(
                f"INSERT INTO decision_proposals (name,{_COLUMNS},scope,body) "
                "VALUES (?,?,?,?,?,NULL,NULL,NULL,?,?)",
                (OFFER, proposal_id, shape_hash(shape), stamped, stamped, scope, body),
            )
        return OfferRecord(proposal_id, scope, shape, by_day, stamped, stamped, None, None)

    def _next(
        self, connection: sqlite3.Connection, scope: str, ready: Sequence[tuple[Shape, ByDay]]
    ) -> tuple[Shape, ByDay] | None:
        """The first of `ready` the scope may be offered now, or None."""
        open_offers = connection.execute(
            f"SELECT scope FROM decision_proposals WHERE name=? AND {_OPEN}", (OFFER,)
        ).fetchall()
        if any(held == scope for (held,) in open_offers):
            return None
        if self._saved.count(connection) + len(open_offers) >= MAX_SAVED:
            return None
        for shape, by_day in ready:
            digest = shape_hash(shape)
            if not (
                _holds(connection, scope, digest)
                or self._saved.holds_shape(connection, scope, digest)
            ):
                return shape, by_day
        return None

    def holds(self, scope: str, proposal_id: str) -> bool:
        """Whether the scope holds an offer row by that id, whether or not it reads back."""
        scope = _id(scope)
        proposal_id = _id(proposal_id)
        with self._transaction(write=False) as connection:
            return (
                connection.execute(
                    "SELECT 1 FROM decision_proposals WHERE scope=? AND proposal_id=? AND name=?",
                    (scope, proposal_id, OFFER),
                ).fetchone()
                is not None
            )

    def inbox_items(self, scope: str) -> list[dict[str, object]]:
        """The scope's offers that read back, as Approvals inbox items, newest first."""
        scope = _id(scope)
        with self._transaction(write=False) as connection:
            rows = _read(connection, scope)
        return [self.item(record) for record in _records(scope, rows)]

    @staticmethod
    def item(record: OfferRecord) -> dict[str, object]:
        """`record` as an Approvals inbox item, in exactly the shape the client's
        `isActionProposalItem` (`frontend/src/state/decisionsApi.ts`) takes. Its `record` is the
        saved record of the row an approval would insert."""
        built = _action(record, name_for(record.shape, ()), parse_stamp(record.created_at))
        return {
            "kind": "action_proposal",
            "id": record.proposal_id,
            "origin": {"workspace_id": record.scope, "session_id": None},
            "revision": record.revision,
            "state": record.state,
            "attention": record.state == "open",
            "title": _TITLE + built.title,
            "record": {
                "title": built.title,
                "when": _when(record.shape),
                "what": built.what.replace("{wait}", _WAIT),
                "why": built.why,
                "buttons": [
                    {"type": step.type, "label": step.label, "text": step.text}
                    for step in built.steps
                ],
                "cap": built.level_cap,
                "cooldown": _COOLDOWN,
                "shadow": _SHADOW,
                "by_itself": True if built.by_itself else None,
            },
            "accepts": [{"day": day, "count": count} for day, count in record.by_day],
            "created_at": record.created_at,
            "updated_at": record.updated_at,
            "approved_at": record.approved_at,
            "rejected_at": record.rejected_at,
        }

    def act(
        self,
        scope: str,
        proposal_id: str,
        action: str,
        revision: str,
        reason: str | None = None,
        now: datetime | None = None,
    ) -> OfferRecord:
        """Approve or reject an open offer at the `revision` the owner saw; answer it as the
        write left it. An approval inserts the offer's shadow row in the same write transaction.

        The first thing wrong is refused, in this order: a malformed request (invalid_request;
        an offer takes no reason); an id that names no offer of the scope that reads back
        (unknown_item); a revision that moved or an offer no longer open (not_applicable); then
        the insert's own refusals (`SavedActions.insert`), which leave the offer open. *now*
        defaults to the wall clock.
        """
        scope = _id(scope)
        proposal_id = _id(proposal_id)
        _require(action in ACTIONS and _is_key(revision) and reason is None)
        if now is None:
            now = datetime.fromtimestamp(self._wall() / 1_000_000_000, UTC)
        stamped = _stamp(now)
        with self._transaction(write=False) as connection:
            rows = _read(connection, scope, proposal_id=proposal_id)
        found = next(iter(_records(scope, rows)), None)
        if found is None:
            raise DecisionLoopError("unknown_item")
        with self._transaction(write=True) as connection:
            current = connection.execute(
                "SELECT updated_at,approved_at,rejected_at FROM decision_proposals "
                "WHERE scope=? AND proposal_id=? AND name=?",
                (scope, proposal_id, OFFER),
            ).fetchone()
            if current is None:
                raise DecisionLoopError("unknown_item")
            record = replace(
                found, updated_at=current[0], approved_at=current[1], rejected_at=current[2]
            )
            if record.revision != revision or record.state != "open":
                raise DecisionLoopError("not_applicable")
            if action == "approve":
                record = replace(record, updated_at=stamped, approved_at=stamped)
            else:
                record = replace(record, updated_at=stamped, rejected_at=stamped)
            connection.execute(
                "UPDATE decision_proposals SET approved_at=?,rejected_at=?,updated_at=? "
                "WHERE proposal_id=?",
                (record.approved_at, record.rejected_at, record.updated_at, proposal_id),
            )
            if action == "approve":
                taken = [
                    name
                    for (name,) in connection.execute("SELECT name FROM decision_saved_actions")
                ]
                self._saved.insert(connection, _row(record, name_for(record.shape, taken), now))
        return record


def _context(scope: str, proposal_id: str) -> bytes:
    return _CONTEXT + scope.encode("ascii") + proposal_id.encode("ascii")


def _plain(shape: Shape, by_day: ByDay) -> bytes:
    """An offer's body before sealing: the shape as `shape_of` reads it, and its items by day."""
    return canonical_json(
        {
            "by_day": [list(pair) for pair in by_day],
            "draft": shape.draft,
            "flag": shape.flag,
            "kind": shape.kind,
            "steps": " ".join(shape.steps),
        }
    ).encode("ascii")


def _by_day(value: object) -> ByDay | None:
    """`value` as items by day: 2 to `MAX_DAYS` pairs of a calendar day "YYYY-MM-DD", strictly
    ascending, and a count of 1 to `MAX_EPISODES`; None for anything else."""
    if not isinstance(value, list) or not SAVE_DAYS <= len(value) <= MAX_DAYS:
        return None
    pairs: list[tuple[str, int]] = []
    for pair in value:
        if not isinstance(pair, list) or len(pair) != 2:
            return None
        day, count = pair
        if type(day) is not str or not _DAY.fullmatch(day) or type(count) is not int:
            return None
        try:
            date.fromisoformat(day)
        except ValueError:
            return None
        if not 1 <= count <= MAX_EPISODES or (pairs and pairs[-1][0] >= day):
            return None
        pairs.append((day, count))
    return tuple(pairs)


def _item(episodes: Sequence[Sequence[Any]]) -> tuple[Shape, datetime, datetime] | None:
    """One item's shape and its earliest and newest accept, or None when it does not count:
    any episode turned down, no accept, an accept without one readable shape or stamp, or
    accepts of different shapes."""
    shapes: set[Shape | None] = set()
    accepted: list[datetime] = []
    for _key, evidence, opened_at, acted_at, feedback, feedback_at in episodes:
        if feedback in _TURNED_DOWN:
            return None
        useful = feedback == "useful"
        if opened_at is None and acted_at is None and not useful:
            continue
        shapes.add(_shape(evidence))
        marks = [opened_at, acted_at, feedback_at if useful else None]
        try:
            accepted.extend(parse_stamp(mark) for mark in marks if mark is not None)
        except ValueError:
            return None
    if len(shapes) != 1 or not accepted:
        return None
    (shape,) = shapes
    return None if shape is None else (shape, min(accepted), max(accepted))


def _shape(evidence: object) -> Shape | None:
    try:
        return shape_of(json.loads(str(evidence), object_pairs_hook=unique_object))
    except ValueError, RecursionError:
        return None


def _ready(found: Sequence[Sequence[Any]], zone: tzinfo) -> list[tuple[Shape, ByDay]]:
    """The shapes ready to offer from the episode rows `found`, newest accept first, each with
    its counted items by day in `zone`."""
    by_item: dict[str, list[Sequence[Any]]] = {}
    for row in found:
        by_item.setdefault(row[0], []).append(row)
    by_shape: dict[Shape, list[tuple[datetime, datetime]]] = {}
    for episodes in by_item.values():
        counted = _item(episodes)
        if counted is not None:
            by_shape.setdefault(counted[0], []).append(counted[1:])
    ready: list[tuple[datetime, str, Shape, ByDay]] = []
    for shape, items in by_shape.items():
        days = Counter(first.astimezone(zone).date().isoformat() for first, _last in items)
        by_day = _by_day([[day, days[day]] for day in sorted(days)])
        if len(items) >= SAVE_ACCEPTS and by_day is not None:
            newest = max(last for _first, last in items)
            ready.append((newest, shape_hash(shape), shape, by_day))
    ready.sort(key=lambda one: one[:2], reverse=True)
    return [(shape, by_day) for _newest, _digest, shape, by_day in ready]


def _holds(connection: sqlite3.Connection, scope: str, digest: str) -> bool:
    """Whether the scope holds an offer of that shape hash in any state, read back or not."""
    return (
        connection.execute(
            "SELECT 1 FROM decision_proposals WHERE scope=? AND name=? AND proposed_sha256=?",
            (scope, OFFER, digest),
        ).fetchone()
        is not None
    )


def _read(
    connection: sqlite3.Connection, scope: str, *, proposal_id: str | None = None
) -> list[_Row]:
    """The scope's offer rows with their bodies, newest first; only `proposal_id`'s when given."""
    sql = f"SELECT {_COLUMNS},body FROM decision_proposals WHERE scope=? AND name=?"
    values: list[object] = [scope, OFFER]
    if proposal_id is not None:
        sql += " AND proposal_id=?"
        values.append(proposal_id)
    found = connection.execute(f"{sql} ORDER BY created_at DESC,proposal_id DESC", values)
    return [_Row(*row) for row in found.fetchall()]


def _records(scope: str, rows: Sequence[_Row]) -> list[OfferRecord]:
    return [record for row in rows if (record := _record(scope, row)) is not None]


def _record(scope: str, row: _Row) -> OfferRecord | None:
    """The offer a stored row holds, or None when it does not read back (see the module
    docstring)."""
    try:
        _uuid(row.proposal_id)
        for value in (row.created_at, row.updated_at, row.approved_at, row.rejected_at):
            if value is not None:
                parse_stamp(value)
    except RoutineError, ValueError:
        return None
    if row.reason is not None:
        return None
    plain = _open(_context(scope, row.proposal_id), row.body)
    if plain is None:
        return None
    try:
        fields: Any = json.loads(plain, object_pairs_hook=unique_object)
    except ValueError, RecursionError:
        return None
    if not isinstance(fields, dict) or set(fields) != _BODY_KEYS:
        return None
    shape = shape_of({key: fields[key] for key in ("kind", "flag", "steps", "draft")})
    by_day = _by_day(fields["by_day"])
    if shape is None or by_day is None or shape_hash(shape) != row.proposed_sha256:
        return None
    return OfferRecord(
        proposal_id=row.proposal_id,
        scope=scope,
        shape=shape,
        by_day=by_day,
        created_at=row.created_at,
        updated_at=row.updated_at,
        approved_at=row.approved_at,
        rejected_at=row.rejected_at,
    )


def _row(record: OfferRecord, name: str | None, now: datetime) -> SavedRow:
    """The shadow row an approval of `record` at `now` inserts, named `name`: by itself when it
    has a plan step, its shadow week from `now`. A name None (every name of the shape taken)
    is a row `SavedActions.insert` refuses."""
    stamped = _stamp(now)
    shape = record.shape
    return SavedRow(
        name=name or "",
        scope=record.scope,
        proposal_id=record.proposal_id,
        shape=shape_hash(shape),
        line_kind=shape.kind,
        flag=shape.flag,
        steps=" ".join(shape.steps),
        draft=shape.draft,
        state="shadow",
        by_itself=int("plan" in shape.steps),
        created_at=stamped,
        shadow_until=_stamp(now + timedelta(days=SHADOW_DAYS)),
        updated_at=stamped,
        turned_on_at=None,
        retired_at=None,
        revision=1,
    )


def _action(record: OfferRecord, name: str | None, now: datetime) -> ActionRecord:
    """The saved record of the row an approval of `record` at `now` would insert."""
    built = record_of(_row(record, name, now))
    if built is None:  # every shape that reads back builds (`saved_actions.record_of`)
        raise DecisionLoopError("unknown_item")
    return built


def _when(shape: Shape) -> str:
    kind = ideas.KIND_WORDS[shape.kind]
    flag = ideas.FLAG_WORDS[(shape.kind, shape.flag)]
    return f"A {kind} {flag}, after {_WAIT} or longer."
