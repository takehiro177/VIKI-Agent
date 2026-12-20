"""Routine runs bound to one Kanban card each: the room a batch of card claims finds
(`TaskStore.card_room`), card claims a millisecond apart in one slot, the app-wide cap on open
runs, the card line and the refs it may name, and the first message of a bound run."""

from __future__ import annotations

import hashlib
import json
from datetime import timedelta
from typing import Literal

import pytest

from tests.automation.test_routines import _document_raw
from tests.automation.test_scheduler import _settings
from tests.automation.test_tasks import (
    NOW,
    T0,
    Stack,
    _at,
    _code,
    _ended,
    _ident,
    _made,
    _ordinary,
    _routine,
    _rows,
)
from tests.automation.test_tasks import service as service_fixture
from tests.automation.test_tasks import stack as stack_fixture
from tests.automation.test_tasks import tasks as tasks_fixture
from tests.profiles.test_profile_document import document as profile_document
from viki_agent.automation.routines import (
    CARD_REF_CAP,
    RoutineService,
    card_line,
    card_nameable,
    stamp,
)
from viki_agent.automation.tasks import MAX_ACTIVE, Attempt, TaskStore
from viki_agent.profiles.service import ProfileService
from viki_agent.storage import StateError

service = service_fixture
stack = stack_fixture
tasks = tasks_fixture

WORKSPACE_ID = "77777777-7777-4777-8777-7777777777ab"
Kind = Literal["schedule", "manual", "decision"]


def _key(ref: str) -> str:
    """A card's stored key: the SHA-256 of its workspace and ref, never the ref itself."""
    return hashlib.sha256(f"{WORKSPACE_ID}\0{ref}".encode()).hexdigest()


REFS = ("kanban/Draft the brief.md", "kanban/Fix the login page.md", "kanban/Plan the launch.md")
KEYS = tuple(_key(ref) for ref in REFS)
# `card_line(REFS[1])` spelled out: the fixed instruction, then the ref alone as a JSON string.
NAMED = (
    "Your Kanban card for this run is named on the next line, as a JSON string. Work only this "
    'card; if its status is no longer `todo`, reply "No card" and stop.\n'
    '"kanban/Fix the login page.md"'
)


def _claim(
    tasks: TaskStore,
    routine_id: str,
    minute: int,
    *,
    ref: str | None = None,
    kind: Kind = "schedule",
) -> Attempt:
    """An open claim bound to `ref` by its card's key, or unbound: a manual run keeps its request
    digest, any other unbound run stores no hash."""
    manual = kind == "manual"
    with tasks.store._connection(write=True) as connection:
        return tasks.insert_claim(
            connection,
            routine_id=routine_id,
            kind=kind,
            revision=1,
            now=_at(minute),
            scheduled_for=_at(minute) if kind == "schedule" else None,
            trigger_id=_ident() if manual else None,
            request_hash=_key(ref) if ref is not None else "0" * 64 if manual else None,
            card=ref,
        )


def _room(
    tasks: TaskStore, routine_id: str, keys: tuple[str, ...] = KEYS, *, places: int = 5
) -> tuple[tuple[int, ...], str | None]:
    with tasks.store._connection(write=True) as connection:
        return tasks.card_room(
            connection, routine_id, keys, workspace_id=WORKSPACE_ID, places=places
        )


def test_card_room_gives_the_free_cards_in_order_up_to_the_places(
    tasks: TaskStore, service: RoutineService
) -> None:
    routine_id = _routine(service)
    assert _room(tasks, routine_id) == ((0, 1, 2), None)
    assert _room(tasks, routine_id, places=2) == ((0, 1), None)
    assert _room(tasks, routine_id, KEYS[2:]) == ((0,), None)
    assert _rows(tasks, "SELECT * FROM routine_occurrences") == []  # the room only reads


def test_card_room_skips_a_card_another_open_run_holds(
    tasks: TaskStore, service: RoutineService
) -> None:
    routine_id, scheduled, decided, manual = (_routine(service) for _ in range(4))
    held = _claim(tasks, scheduled, 0, ref=REFS[1])
    assert _room(tasks, routine_id) == ((0, 2), None)
    # A Decision run holds its card as a scheduled run does; a manual run holds none, whatever
    # its request digest.
    _claim(tasks, decided, 1, ref=REFS[0], kind="decision")
    with tasks.store._connection(write=True) as connection:
        tasks.insert_claim(
            connection,
            routine_id=manual,
            kind="manual",
            revision=1,
            now=_at(2),
            trigger_id=_ident(),
            request_hash=KEYS[2],
        )
    assert _room(tasks, routine_id) == ((2,), None)
    # With every card held, nothing is free: the routine's slot is an overlap.
    assert _room(tasks, routine_id, KEYS[:2]) == ((), "run_active")
    assert tasks.finish(held.attempt_id, "succeeded", "", _at(3))
    assert _room(tasks, routine_id, KEYS[:2]) == ((1,), None)


def test_card_room_counts_the_routines_own_open_runs_against_its_places(
    tasks: TaskStore, service: RoutineService
) -> None:
    routine_id = _routine(service)
    _claim(tasks, routine_id, 0, ref=REFS[0])
    # Its own run holds its card too, and takes one of the routine's places.
    assert _room(tasks, routine_id, places=3) == ((1, 2), None)
    assert _room(tasks, routine_id, places=2) == ((1,), None)
    _claim(tasks, routine_id, 1, ref=REFS[1], kind="decision")
    assert _room(tasks, routine_id, places=2) == ((), "run_active")
    assert _room(tasks, routine_id, places=3) == ((2,), None)


@pytest.mark.parametrize("kind", ["manual", "schedule", "decision"])
def test_card_room_refuses_while_the_routine_has_an_unbound_open_run(
    tasks: TaskStore, service: RoutineService, kind: Kind
) -> None:
    """A manual run, a scheduled run that names no card (Kanban unreadable) or a Decision run
    that names none refuses every card run of its routine."""
    routine_id, other = _routine(service), _routine(service)
    _claim(tasks, routine_id, 0, kind=kind)
    assert _room(tasks, routine_id, places=10) == ((), "run_active")
    # Another routine's unbound run holds no card: it only takes one of the app's slots.
    assert _room(tasks, other) == ((0, 1, 2), None)


def test_card_room_takes_a_repeated_card_once(tasks: TaskStore, service: RoutineService) -> None:
    routine_id, other = _routine(service), _routine(service)
    repeated = (KEYS[0], KEYS[1], KEYS[0], KEYS[2], KEYS[1])
    assert _room(tasks, routine_id, repeated) == ((0, 1, 3), None)
    _claim(tasks, other, 0, ref=REFS[0])
    assert _room(tasks, routine_id, repeated) == ((1, 3), None)


def test_the_eleventh_open_run_is_busy(tasks: TaskStore, service: RoutineService) -> None:
    """Ten routine runs may be open across the app, however each started; a batch takes what
    fits beneath that cap."""
    assert MAX_ACTIVE == 10
    *others, batch, late = (_routine(service) for _ in range(MAX_ACTIVE + 1))
    kinds: tuple[Kind, ...] = ("schedule", "manual", "decision")
    for minute, routine_id in enumerate(others):
        _claim(tasks, routine_id, minute, kind=kinds[minute % 3])
    assert _room(tasks, batch) == ((0,), None)  # one of the ten is left
    _claim(tasks, batch, len(others), ref=REFS[0])
    assert _room(tasks, batch) == ((), "busy")  # within its places, beyond the app's
    assert _room(tasks, late) == ((), "busy")
    # A routine's own refusals come first: its unbound run, or no free card.
    assert _room(tasks, others[0]) == ((), "run_active")
    assert _room(tasks, late, KEYS[:1]) == ((), "run_active")
    with tasks.store._connection() as connection:
        assert tasks.occupancy(connection, late) == "busy"
    assert _code(lambda: tasks.claim_manual(late, _ident(), 1, T0)) == "busy"
    assert len(_rows(tasks, "SELECT * FROM task_attempts")) == MAX_ACTIVE


def test_card_claims_a_millisecond_apart_share_one_slot(
    tasks: TaskStore, service: RoutineService
) -> None:
    routine_id = _routine(service)

    def claim(offset: int, index: int) -> Attempt:
        with tasks.store._connection(write=True) as connection:
            return tasks.insert_claim(
                connection,
                routine_id=routine_id,
                kind="schedule",
                revision=1,
                now=T0,
                scheduled_for=stamp(NOW + timedelta(milliseconds=offset)),
                request_hash=KEYS[index],
                card=REFS[index],
            )

    claims = [claim(0, 0), claim(1, 1)]
    assert [attempt.card for attempt in claims] == list(REFS[:2])
    assert _rows(
        tasks, "SELECT kind,scheduled_for,request_hash FROM routine_occurrences ORDER BY rowid"
    ) == [
        {"kind": "schedule", "scheduled_for": T0, "request_hash": KEYS[0]},
        {
            "kind": "schedule",
            "scheduled_for": stamp(NOW + timedelta(milliseconds=1)),
            "request_hash": KEYS[1],
        },
    ]
    assert _rows(tasks, "PRAGMA integrity_check") == [{"integrity_check": "ok"}]
    # Only the key is stored: no row names the card.
    stored = repr(
        [
            _rows(tasks, f"SELECT * FROM {table}")
            for table in ("routine_occurrences", "task_attempts")
        ]
    )
    assert not any(ref in stored for ref in REFS)
    # A second claim at a taken instant breaks the slot's unique key and stores nothing.
    with pytest.raises(StateError) as refused:
        claim(1, 2)
    assert refused.value.code == "invalid_input"
    assert len(_rows(tasks, "SELECT * FROM task_attempts")) == 2


def test_the_card_line_is_the_instruction_then_the_ref_alone() -> None:
    """F11: the ref, a file name a Bot can write, shares no line with template text."""
    assert card_line(REFS[1]) == NAMED


@pytest.mark.parametrize(
    ("ref", "line"),
    [
        ('kanban/a "quoted" \\ name.md', r'"kanban/a \"quoted\" \\ name.md"'),
        # "Fix the login screen" in Japanese stays unescaped, as `JSON.stringify` leaves it.
        (
            "kanban/\u30ed\u30b0\u30a4\u30f3\u753b\u9762\u3092\u76f4\u3059.md",
            '"kanban/\u30ed\u30b0\u30a4\u30f3\u753b\u9762\u3092\u76f4\u3059.md"',
        ),
    ],
    ids=["quote and backslash", "japanese"],
)
def test_the_card_line_names_each_ref_on_its_own_line(ref: str, line: str) -> None:
    assert card_line(ref).splitlines() == [NAMED.splitlines()[0], line]
    assert json.loads(line) == ref


def test_a_ref_is_nameable_up_to_200_code_points() -> None:
    """Counted in code points, as the frontend's `[...ref].length`: a character outside the Basic
    Multilingual Plane counts once."""
    assert CARD_REF_CAP == 200
    assert card_nameable("kanban/" + "\U0001f4dd" * 190 + ".md")
    assert not card_nameable("kanban/" + "\U0001f4dd" * 191 + ".md")


@pytest.mark.parametrize(
    "hidden",
    [
        "\u202e",
        "\u200b",
        "\U000e0041",
        "\u2028",
        "\t",
        "\ufeff",
        "\u034f",
        "\ufe0f",
        "\ue000",
        "\u3164",
        "\uffa0",
        "\u115f",
        "\u17b4",
        "\u180b",
        "\U000e0100",
    ],
    ids=[
        "bidi override",
        "zero-width space",
        "tag",
        "line separator",
        "tab",
        "byte order mark",
        "grapheme joiner",
        "variation selector",
        "private use",
        "hangul filler",
        "halfwidth hangul filler",
        "hangul choseong filler",
        "khmer inherent vowel",
        "mongolian variation selector",
        "variation selector 17",
    ],
)
def test_a_ref_holding_a_hidden_character_is_not_nameable(hidden: str) -> None:
    ref = f"kanban/Fix the {hidden}login page.md"
    assert not card_nameable(ref)
    with pytest.raises(ValueError, match="unnameable_card"):
        card_line(ref)


def test_a_routines_places_follow_the_bot_setting_or_are_one_without_settings(
    service: RoutineService,
) -> None:
    assert service.max_tasks() == 1  # this service reads no settings
    settings = _settings(service.store)
    reader = RoutineService(service.store, ProfileService(service.store), settings, None)
    assert reader.max_tasks() == 5
    settings.patch(_ident(), 0, {"bots.max_tasks": 3})
    assert reader.max_tasks() == 3


async def test_a_card_bound_run_names_its_card_last(stack: Stack) -> None:
    runner, routine_id = _made(stack)
    _ordinary(stack.rig)
    sent = []
    for minute, ref in enumerate((REFS[1], None)):
        attempt = _claim(runner.store, routine_id, minute, ref=ref)
        runner.start(attempt)
        assert (await _ended(runner, attempt))["outcome"] == "succeeded"
        sent.append((await runner.commands.get(attempt.attempt_id)).text)
    first = f"{profile_document()['instructions']}\n\n{_document_raw()['prompt']}"
    assert sent == [f"{first}\n\n{NAMED}", first]
    assert stack.texts == sent
