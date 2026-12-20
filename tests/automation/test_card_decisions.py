"""Decision runs bound to Kanban cards: one claim takes a batch of them in one write transaction
(`TaskStore.claim_decision` with cards), each bound to its card by the card's key, within the
day's limit and past any card another open run holds. The user's Start may fill all
`MAX_ACTIVE` slots, VIKI's own start only `VIKI_SHARE`."""

from __future__ import annotations

import hashlib
import sqlite3
from collections.abc import Sequence

import pytest

from tests.automation.card_approvals import approve_cards
from tests.automation.test_routines import WORKSPACE_ID
from tests.automation.test_tasks import (
    CARDS,
    DAY,
    T0,
    Stack,
    _at,
    _code,
    _enabled,
    _ident,
    _made,
    _ready,
    _routine,
    _rows,
    _stored,
)
from tests.automation.test_tasks import service as service_fixture
from tests.automation.test_tasks import stack as stack_fixture
from tests.automation.test_tasks import tasks as tasks_fixture
from viki_agent.automation.kanban import card_key
from viki_agent.automation.routines import RoutineError, RoutineService
from viki_agent.automation.tasks import MAX_ACTIVE, VIKI_SHARE, Attempt, TaskStore

service = service_fixture
stack = stack_fixture
tasks = tasks_fixture


def _card(name: str) -> tuple[str, str]:
    """A card's (ref, key): the key is the SHA-256 of its workspace and ref."""
    ref = f"kanban/{name}.md"
    return ref, hashlib.sha256(f"{WORKSPACE_ID}\0{ref}".encode()).hexdigest()


CARDS_WAITING = tuple(_card(f"Card {n}") for n in range(MAX_ACTIVE + 1))


def _refs(attempts: Sequence[Attempt]) -> list[str | None]:
    return [attempt.card for attempt in attempts]


def _start(
    tasks: TaskStore,
    routine_id: str,
    cards: Sequence[tuple[str, str]],
    *,
    owners: bool = False,
    places: int = MAX_ACTIVE,
    limit: int = 2 * MAX_ACTIVE,
) -> tuple[Attempt, ...]:
    """A start of the routine's runs bound to `cards`: the user's Start (`owners`, no hash) or
    VIKI's own (its cards' hash). By default neither the places nor the day's limit refuses."""
    return tasks.claim_decision(
        routine_id,
        1,
        newest=None,
        request_hash=None if owners else CARDS,
        limit=limit,
        day=DAY,
        now=T0,
        cards=cards,
        places=places,
    )


def test_automatic_decision_requires_approval_of_each_card_before_claiming(
    tasks: TaskStore, service: RoutineService
) -> None:
    routine_id = _ready(tasks, service)
    with pytest.raises(RoutineError) as refusal:
        _start(tasks, routine_id, CARDS_WAITING)
    assert refusal.value.code == "not_ready"
    assert not _rows(tasks, "SELECT * FROM task_attempts")
    with tasks.store._connection(write=True) as connection:
        connection.execute(
            "INSERT INTO card_approvals VALUES (?,?,?)", (WORKSPACE_ID, CARDS_WAITING[2][1], T0)
        )
    assert _refs(_start(tasks, routine_id, CARDS_WAITING)) == [CARDS_WAITING[2][0]]


def test_three_cards_claim_three_decision_runs_in_one_transaction(
    tasks: TaskStore, service: RoutineService, monkeypatch: pytest.MonkeyPatch
) -> None:
    approve_cards(tasks.store, WORKSPACE_ID, (ref for ref, _key in CARDS_WAITING))
    routine_id = _ready(tasks, service)
    cards = CARDS_WAITING[:3]
    prune = tasks.prune
    pruned: list[str] = []

    def failing_once(connection: sqlite3.Connection, routine: str) -> None:
        pruned.append(routine)
        prune(connection, routine)
        if len(pruned) == 1:
            raise RuntimeError("after the last claim")

    monkeypatch.setattr(tasks, "prune", failing_once)
    before = _stored(tasks)
    with pytest.raises(RuntimeError):
        _start(tasks, routine_id, cards, places=3)
    assert _stored(tasks) == before  # a failure after the last claim keeps none of them
    attempts = _start(tasks, routine_id, cards, places=3)
    assert pruned == [routine_id, routine_id]  # one prune per claim, after its last run
    assert [(a.routine_id, a.revision, a.kind, a.card) for a in attempts] == [
        (routine_id, 1, "decision", ref) for ref, _key in cards
    ]
    assert _rows(
        tasks,
        "SELECT o.kind,o.scheduled_for,o.request_hash,a.attempt_id,a.session_id,a.state "
        "FROM routine_occurrences o JOIN task_attempts a ON a.origin_id=o.occurrence_id "
        "ORDER BY o.rowid",
    ) == [
        {
            "kind": "decision",
            "scheduled_for": None,
            "request_hash": key,
            "attempt_id": attempt.attempt_id,
            "session_id": attempt.session_id,
            "state": "claimed",
        }
        for attempt, (_ref, key) in zip(attempts, cards, strict=True)
    ]
    # Each run stores only its card's key: no row names a card.
    stored = repr(_stored(tasks))
    assert not any(ref in stored for ref, _key in cards)


async def test_run_decision_starts_each_run_of_the_batch_it_claims(
    stack: Stack, monkeypatch: pytest.MonkeyPatch
) -> None:
    runner, routine_id = _made(stack)
    _enabled(runner, routine_id)
    wid = stack.rig.workspace_id
    cards = [(ref, card_key(wid, ref)) for ref, _key in CARDS_WAITING]
    approve_cards(runner.store.store, wid, (ref for ref, _key in cards))
    started: list[Attempt] = []
    monkeypatch.setattr(runner, "start", started.append)
    attempts = await runner.run_decision(
        routine_id,
        1,
        newest=None,
        request_hash=CARDS,
        limit=4,
        day=DAY,
        cards=cards,
        places=2,
    )
    assert _refs(attempts) == [ref for ref, _key in CARDS_WAITING[:2]]  # the routine's two places
    assert started == list(attempts)


def test_a_batch_takes_only_the_runs_the_day_has_left(
    tasks: TaskStore, service: RoutineService
) -> None:
    approve_cards(tasks.store, WORKSPACE_ID, (ref for ref, _key in CARDS_WAITING))
    first, second = _ready(tasks, service), _ready(tasks, service)
    assert _refs(_start(tasks, first, CARDS_WAITING[:3], limit=2)) == [
        CARDS_WAITING[0][0],
        CARDS_WAITING[1][0],
    ]
    # Each open run counts against the day's limit: with none left, the claim stores nothing.
    before = _stored(tasks)
    assert _code(lambda: _start(tasks, second, CARDS_WAITING[3:6], limit=2)) == "limit"
    assert _stored(tasks) == before
    assert _refs(_start(tasks, second, CARDS_WAITING[3:6], limit=3)) == [CARDS_WAITING[3][0]]


def test_a_card_another_open_run_holds_is_skipped(
    tasks: TaskStore, service: RoutineService
) -> None:
    approve_cards(tasks.store, WORKSPACE_ID, (ref for ref, _key in CARDS_WAITING))
    holder, routine_id, late = (_ready(tasks, service) for _ in range(3))
    (held,) = _start(tasks, holder, CARDS_WAITING[1:2])
    assert _refs(_start(tasks, routine_id, CARDS_WAITING[:3])) == [
        CARDS_WAITING[0][0],
        CARDS_WAITING[2][0],
    ]
    # With every card held, no run is free: the claim refuses and stores nothing.
    before = _stored(tasks)
    assert _code(lambda: _start(tasks, late, CARDS_WAITING[:3])) == "run_active"
    assert _stored(tasks) == before
    # A run's end frees its card.
    assert tasks.finish(held.attempt_id, "succeeded", "", _at(1))
    assert _refs(_start(tasks, late, CARDS_WAITING[:3])) == [CARDS_WAITING[1][0]]


def test_the_users_start_may_fill_every_slot(tasks: TaskStore, service: RoutineService) -> None:
    """The user's Start takes cards up to `MAX_ACTIVE` runs open across the app, beside runs of
    any kind."""
    routine_id, late = _ready(tasks, service), _ready(tasks, service)
    for _ in range(3):
        tasks.claim_manual(_routine(service), _ident(), 1, T0)
    taken = _start(tasks, routine_id, CARDS_WAITING, owners=True)
    assert _refs(taken) == [ref for ref, _key in CARDS_WAITING[: MAX_ACTIVE - 3]]
    before = _stored(tasks)
    assert _code(lambda: _start(tasks, late, CARDS_WAITING[-1:], owners=True)) == "busy"
    assert _stored(tasks) == before


def test_vikis_own_start_stops_at_its_share_of_the_slots(
    tasks: TaskStore, service: RoutineService
) -> None:
    """VIKI's own start takes cards only up to `VIKI_SHARE` runs open across the app, so a
    scheduled slot finds room; the user's Start still finds the slots past it."""
    approve_cards(tasks.store, WORKSPACE_ID, (ref for ref, _key in CARDS_WAITING))
    routine_id, late = _ready(tasks, service), _ready(tasks, service)
    tasks.claim_manual(_routine(service), _ident(), 1, T0)  # a run of any kind counts
    taken = _start(tasks, routine_id, CARDS_WAITING)
    assert _refs(taken) == [ref for ref, _key in CARDS_WAITING[: VIKI_SHARE - 1]]
    before = _stored(tasks)
    assert _code(lambda: _start(tasks, late, CARDS_WAITING[VIKI_SHARE:])) == "busy"
    assert _stored(tasks) == before
    assert (
        len(_start(tasks, late, CARDS_WAITING[VIKI_SHARE:], owners=True)) == MAX_ACTIVE - VIKI_SHARE
    )
