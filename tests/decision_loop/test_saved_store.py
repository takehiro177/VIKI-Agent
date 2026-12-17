"""The saved store on a real store at step 55: load as records `action_registry.install` takes,
insert inside the caller's write transaction, Turn on, By itself and Retire with their refusals,
the revision each write moves, and the shadow tally read from episodes."""

from __future__ import annotations

import hashlib
import logging
import uuid
from collections.abc import Callable
from dataclasses import astuple, fields, replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest

from viki_agent import protection
from viki_agent.automation.routines import stamp
from viki_agent.decision_loop import action_registry, saved_actions
from viki_agent.decision_loop.action_registry import DRAFTS, LINE_FLAGS, MAX_SAVED
from viki_agent.decision_loop.contracts import DecisionLoopError
from viki_agent.decision_loop.saved_actions import SavedRow, Shape
from viki_agent.decision_loop.saved_store import MAX_EXAMPLES, SavedActions
from viki_agent.state import AppState, Prefs
from viki_agent.storage import SessionStore, StateError

NOW = datetime(2026, 12, 12, 9, 0, tzinfo=UTC)
SCOPE = "00000000-0000-4000-8000-0000000000a1"
OTHER = "00000000-0000-4000-8000-0000000000b2"
PLAN = Shape("chat", "failed", ("open", "draft", "plan"), "status")
PLANLESS = Shape("chat", "failed", ("open",), None)
COLUMNS = ",".join(field.name for field in fields(SavedRow))
LOGGER = "viki_agent.decision_loop.saved_store"
SKIPPED = "decision saved actions skipped: %d"


@pytest.fixture(autouse=True)
def keep_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    """A test may install; the original `REGISTRY` comes back after it."""
    monkeypatch.setattr(action_registry, "REGISTRY", action_registry.REGISTRY)


@pytest.fixture
def store(tmp_path: Path) -> SessionStore:
    return AppState(tmp_path / "state.json", Prefs()).store


@pytest.fixture
def saved(store: SessionStore) -> SavedActions:
    return SavedActions(store)


def every_shape() -> list[Shape]:
    steps_sets = [("open",), ("plan",), ("open", "plan"), ("draft",), ("open", "draft", "plan")]
    found: list[Shape] = []
    for kind, flags in LINE_FLAGS.items():
        for flag in flags:
            for steps in steps_sets:
                if "draft" not in steps:
                    found.append(Shape(kind, flag, steps, None))
                elif kind == "chat":
                    found.extend(Shape(kind, flag, steps, draft) for draft in DRAFTS)
    return found


def at(minutes: int) -> datetime:
    return NOW + timedelta(minutes=minutes)


def proposal(n: int) -> str:
    return f"00000000-0000-4000-8000-{n:012d}"


def row_for(
    of: Shape = PLAN, n: int = 1, taken: tuple[str, ...] = (), /, **changes: Any
) -> SavedRow:
    """A shadow row every check passes, created `n` minutes after NOW, its shadow week ending
    a day later; `changes` replace its fields."""
    name = saved_actions.name_for(of, taken)
    assert name is not None
    base = SavedRow(
        name=name,
        scope=SCOPE,
        proposal_id=proposal(n),
        shape=saved_actions.shape_hash(of),
        line_kind=of.kind,
        flag=of.flag,
        steps=" ".join(of.steps),
        draft=of.draft,
        state="shadow",
        by_itself=0,
        created_at=stamp(at(n)),
        shadow_until=stamp(at(n) + timedelta(days=1)),
        updated_at=stamp(at(n)),
        turned_on_at=None,
        retired_at=None,
        revision=1,
    )
    return replace(base, **changes)


def many(count: int) -> list[SavedRow]:
    """`count` rows of distinct shapes and names, created a minute apart."""
    made: list[SavedRow] = []
    for n, shape in enumerate(every_shape()[:count], start=1):
        made.append(row_for(shape, n, tuple(row.name for row in made)))
    return made


def write(store: SessionStore, *rows: SavedRow) -> None:
    """Rows written past the store's checks, as an older build or a hand edit might."""
    with store._connection(write=True) as connection:
        connection.executemany(
            f"INSERT INTO decision_saved_actions ({COLUMNS}) VALUES ({','.join('?' * 16)})",
            [astuple(row) for row in rows],
        )


def insert(store: SessionStore, row: SavedRow) -> None:
    with store._connection(write=True) as connection:
        SavedActions.insert(connection, row)


def table(store: SessionStore) -> list[SavedRow]:
    with store._connection() as connection:
        found = connection.execute(
            f"SELECT {COLUMNS} FROM decision_saved_actions ORDER BY created_at,name"
        ).fetchall()
    return [SavedRow(*values) for values in found]


def refused(code: str, operation: Callable[[], object]) -> None:
    with pytest.raises(DecisionLoopError) as caught:
        operation()
    assert caught.value.code == code


def skip_lines(caplog: pytest.LogCaptureFixture) -> list[tuple[str, tuple[object, ...]]]:
    return [
        (record.msg, tuple(record.args or ())) for record in caplog.records if record.name == LOGGER
    ]


# ---- load


def test_an_inserted_row_loads_as_the_record_install_takes(
    store: SessionStore, saved: SavedActions
) -> None:
    row = row_for()
    insert(store, row)
    loaded = saved.load()
    assert loaded == (saved_actions.record_of(row),)
    assert action_registry.REGISTRY.get(row.name) is None  # load does not install
    action_registry.install(loaded)
    assert action_registry.REGISTRY[row.name] == loaded[0]


def test_load_reads_every_scope_and_state_by_creation_then_name(
    store: SessionStore, saved: SavedActions
) -> None:
    first, second, third = many(3)
    write(
        store,
        replace(third, created_at=first.created_at, scope=OTHER),
        replace(second, state="retired", retired_at=stamp(at(9))),
        first,
    )
    names = [one.name for one in saved.load()]
    assert names == sorted([first.name, third.name]) + [second.name]
    assert [one.status for one in saved.load()][-1] == "retired"


def test_a_row_record_of_refuses_is_skipped_with_one_line_and_the_rest_load(
    store: SessionStore, saved: SavedActions, caplog: pytest.LogCaptureFixture
) -> None:
    good, bad, also = many(3)
    write(store, good, replace(bad, shape="0" * 64), also)
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        loaded = saved.load()
    assert [one.name for one in loaded] == [good.name, also.name]
    assert skip_lines(caplog) == [(SKIPPED, (1,))]
    action_registry.install(loaded)


def test_rows_past_max_saved_are_skipped_so_install_never_raises(
    store: SessionStore, saved: SavedActions, caplog: pytest.LogCaptureFixture
) -> None:
    rows = many(MAX_SAVED + 2)
    write(store, replace(rows[0], shape="0" * 64), *rows[1:])
    with caplog.at_level(logging.WARNING, logger=LOGGER):
        loaded = saved.load()
    assert [one.name for one in loaded] == [row.name for row in rows[1 : MAX_SAVED + 1]]
    assert skip_lines(caplog) == [(SKIPPED, (2,))]
    action_registry.install(loaded)


def test_a_clean_load_logs_nothing(
    store: SessionStore, saved: SavedActions, caplog: pytest.LogCaptureFixture
) -> None:
    write(store, *many(2))
    with caplog.at_level(logging.DEBUG, logger=LOGGER):
        assert len(saved.load()) == 2
        assert saved.load() == saved.load()
    assert skip_lines(caplog) == []


def test_an_empty_table_loads_nothing(saved: SavedActions) -> None:
    assert saved.load() == ()


# ---- rows, count, holds_shape


def test_rows_are_the_scopes_own_in_creation_order_as_stored(
    store: SessionStore, saved: SavedActions
) -> None:
    first, second, third = many(3)
    bad = replace(second, shape="0" * 64)
    write(store, third, replace(first, scope=OTHER), bad)
    assert saved.rows(SCOPE) == [bad, third]
    assert saved.rows(OTHER) == [replace(first, scope=OTHER)]


def test_count_and_holds_shape_read_all_states_on_the_callers_connection(
    store: SessionStore,
) -> None:
    first, second = many(2)
    write(store, first, replace(second, scope=OTHER, state="retired", retired_at=stamp(NOW)))
    with store._connection() as connection:
        assert SavedActions.count(connection) == 2
        assert SavedActions.holds_shape(connection, SCOPE, first.shape)
        assert SavedActions.holds_shape(connection, OTHER, second.shape)
        assert not SavedActions.holds_shape(connection, SCOPE, second.shape)
        assert not SavedActions.holds_shape(connection, OTHER, first.shape)
        refused("invalid_request", lambda: SavedActions.holds_shape(connection, "x", first.shape))


# ---- insert


@pytest.mark.parametrize(
    "changes",
    [
        {"shape": "0" * 64},
        {"name": "act_chat_failed"},
        {"state": "on"},  # on without turned_on_at
        {"scope": SCOPE.upper()},
        {"scope": " " * 36},
        {"proposal_id": "0000000A-0000-4000-8000-000000000001"},
        {"proposal_id": "not-an-id"},
    ],
    ids=["shape", "name", "state", "upper-scope", "blank-scope", "upper-proposal", "bad-proposal"],
)
def test_insert_refuses_a_row_out_of_shape(store: SessionStore, changes: dict[str, Any]) -> None:
    refused("invalid_request", lambda: insert(store, row_for(**changes)))
    assert table(store) == []


def test_insert_refuses_what_is_not_a_row(store: SessionStore) -> None:
    refused("invalid_request", lambda: insert(store, astuple(row_for())))  # type: ignore[arg-type]


def test_insert_refuses_past_max_saved_over_all_scopes(store: SessionStore) -> None:
    rows = many(MAX_SAVED + 1)
    write(store, *(replace(row, scope=OTHER) for row in rows[:1]), *rows[1:MAX_SAVED])
    refused("limit", lambda: insert(store, rows[MAX_SAVED]))
    assert len(table(store)) == MAX_SAVED


def test_insert_takes_the_last_row_under_max_saved(store: SessionStore) -> None:
    rows = many(MAX_SAVED)
    write(store, *rows[:-1])
    insert(store, rows[-1])
    assert table(store)[-1] == rows[-1]


@pytest.mark.parametrize(
    "clash", ["name", "scope-shape", "proposal"], ids=["name", "scope-shape", "proposal"]
)
def test_insert_refuses_a_row_the_table_already_holds(store: SessionStore, clash: str) -> None:
    held = row_for(PLAN, 1)
    insert(store, held)
    other = row_for(PLANLESS, 2, (held.name,))
    clashing = {
        "name": replace(other, name=held.name),
        "scope-shape": replace(held, name=other.name, proposal_id=proposal(2)),
        "proposal": replace(other, proposal_id=held.proposal_id),
    }[clash]
    refused("not_applicable", lambda: insert(store, clashing))
    assert table(store) == [held]


def test_insert_commits_and_rolls_back_with_the_callers_transaction(store: SessionStore) -> None:
    row = row_for()

    def fail_after_insert() -> None:
        with store._connection(write=True) as connection:
            SavedActions.insert(connection, row)
            raise DecisionLoopError("not_applicable")

    refused("not_applicable", fail_after_insert)
    assert table(store) == []
    insert(store, row)
    assert table(store) == [row]


# ---- turn_on, set_by_itself, retire


def test_turn_on_before_the_shadow_week_ends_is_refused(
    store: SessionStore, saved: SavedActions
) -> None:
    row = row_for()
    write(store, row)
    early = NOW + timedelta(minutes=1, days=1) - timedelta(milliseconds=1)
    refused("not_applicable", lambda: saved.turn_on(SCOPE, row.name, early))
    assert table(store) == [row]


def test_turn_on_at_the_end_of_the_shadow_week_turns_it_on(
    store: SessionStore, saved: SavedActions
) -> None:
    row = row_for()
    write(store, row)
    end = NOW + timedelta(minutes=1, days=1)
    done = saved.turn_on(SCOPE, row.name, end)
    expected = replace(row, state="on", turned_on_at=stamp(end), updated_at=stamp(end), revision=2)
    assert done == expected and table(store) == [expected]
    (record,) = saved.load()
    assert record.status == "active"


def test_turn_on_reads_the_wall_clock_by_default(store: SessionStore) -> None:
    row = row_for()
    write(store, row)
    end = NOW + timedelta(minutes=1, days=1)
    saved = SavedActions(store, wall=lambda: int(end.timestamp()) * 1_000_000_000)
    assert saved.turn_on(SCOPE, row.name).turned_on_at == stamp(end)


@pytest.mark.parametrize("state", ["on", "retired"], ids=["on", "retired"])
def test_turn_on_refuses_a_row_out_of_shadow(
    store: SessionStore, saved: SavedActions, state: str
) -> None:
    stamped = "turned_on_at" if state == "on" else "retired_at"
    row = row_for(state=state, **{stamped: stamp(at(5))})
    write(store, row)
    refused("not_applicable", lambda: saved.turn_on(SCOPE, row.name, at(60 * 24 * 30)))
    assert table(store) == [row]


def test_set_by_itself_switches_a_plan_row_both_ways(
    store: SessionStore, saved: SavedActions
) -> None:
    row = row_for()
    write(store, row)
    on = saved.set_by_itself(SCOPE, row.name, True, at(10))
    assert on == replace(row, by_itself=1, updated_at=stamp(at(10)), revision=2)
    off = saved.set_by_itself(SCOPE, row.name, False, at(11))
    assert off == replace(row, updated_at=stamp(at(11)), revision=3)
    assert table(store) == [off]
    assert on.turned_on_at is None and off.turned_on_at is None


@pytest.mark.parametrize("on", [True, False], ids=["on", "off"])
@pytest.mark.parametrize("case", ["planless", "retired"], ids=["planless", "retired"])
def test_set_by_itself_refuses_a_planless_or_retired_row(
    store: SessionStore, saved: SavedActions, on: bool, case: str
) -> None:
    row = (
        row_for(PLANLESS)
        if case == "planless"
        else row_for(state="retired", retired_at=stamp(at(2)), by_itself=int(not on))
    )
    write(store, row)
    refused("not_applicable", lambda: saved.set_by_itself(SCOPE, row.name, on, at(10)))
    assert table(store) == [row]


@pytest.mark.parametrize("value", [1, 0, None, "true"], ids=["one", "zero", "none", "text"])
def test_set_by_itself_takes_only_a_bool(
    store: SessionStore, saved: SavedActions, value: object
) -> None:
    row = row_for()
    write(store, row)
    refused("invalid_request", lambda: saved.set_by_itself(SCOPE, row.name, value, NOW))  # type: ignore[arg-type]
    assert table(store) == [row]


@pytest.mark.parametrize("state", ["shadow", "on"], ids=["shadow", "on"])
def test_retire_keeps_the_row_and_refuses_a_second_time(
    store: SessionStore, saved: SavedActions, state: str
) -> None:
    turned = stamp(at(5)) if state == "on" else None
    row = row_for(state=state, turned_on_at=turned, by_itself=1)
    write(store, row)
    done = saved.retire(SCOPE, row.name, at(20))
    expected = replace(
        row, state="retired", retired_at=stamp(at(20)), updated_at=stamp(at(20)), revision=2
    )
    assert done == expected and table(store) == [expected]
    refused("not_applicable", lambda: saved.retire(SCOPE, row.name, at(30)))
    assert table(store) == [expected]
    (record,) = saved.load()
    assert record.status == "retired"


def test_each_write_moves_the_revision_by_one(store: SessionStore, saved: SavedActions) -> None:
    row = row_for(revision=7)
    write(store, row)
    end = NOW + timedelta(minutes=1, days=1)
    assert saved.turn_on(SCOPE, row.name, end).revision == 8
    assert saved.set_by_itself(SCOPE, row.name, True, end).revision == 9
    assert saved.set_by_itself(SCOPE, row.name, True, end).revision == 10
    assert saved.retire(SCOPE, row.name, end).revision == 11
    assert [found.revision for found in table(store)] == [11]


def test_a_revision_at_its_ceiling_is_refused_unchanged(
    store: SessionStore, saved: SavedActions
) -> None:
    row = row_for(revision=1_000_000)
    write(store, row)
    refused("not_applicable", lambda: saved.retire(SCOPE, row.name, at(20)))
    assert table(store) == [row]


OWNER_ACTS: dict[str, Callable[[SavedActions, str, str], object]] = {
    "turn_on": lambda saved, scope, name: saved.turn_on(scope, name, at(60 * 24 * 30)),
    "set_by_itself": lambda saved, scope, name: saved.set_by_itself(scope, name, True, NOW),
    "retire": lambda saved, scope, name: saved.retire(scope, name, NOW),
}


@pytest.mark.parametrize("act", OWNER_ACTS)
def test_an_owner_act_without_the_row_is_unknown(
    store: SessionStore, saved: SavedActions, act: str
) -> None:
    row = row_for()
    write(store, row)
    refused("unknown_item", lambda: OWNER_ACTS[act](saved, OTHER, row.name))
    refused("unknown_item", lambda: OWNER_ACTS[act](saved, SCOPE, "act_my_chat_failed_z"))
    assert table(store) == [row]


@pytest.mark.parametrize("act", OWNER_ACTS)
@pytest.mark.parametrize(
    ("scope", "name"),
    [
        (SCOPE.upper(), "act_my_chat_failed"),
        ("x", "act_my_chat_failed"),
        (SCOPE, "act_chat_failed"),
        (SCOPE, "act_my_Chat"),
        (SCOPE, None),
    ],
    ids=["upper-scope", "bad-scope", "built-in-name", "bad-name", "no-name"],
)
def test_an_owner_act_checks_the_scope_and_the_name(
    saved: SavedActions, act: str, scope: str, name: Any
) -> None:
    refused("invalid_request", lambda: OWNER_ACTS[act](saved, scope, name))


# ---- shadow_tally


def episode(n: int, key: str | None, **changes: Any) -> dict[str, Any]:
    episode_id = str(uuid.UUID(int=n))
    digest = hashlib.sha256(episode_id.encode()).hexdigest()
    return {
        "episode_id": episode_id,
        "scope": SCOPE,
        "entry": "decision",
        "created_at": stamp(at(n)),
        "day": "2026-12-12",
        "trigger": "app_open",
        "candidate": "act_my_chat_failed",
        "item_key": None if key is None else hashlib.sha256(key.encode()).hexdigest(),
        "evidence": "{}",
        "evidence_key": digest,
        "policy": "rules",
        "policy_version": "rules-1",
        "work": "none",
        "level": "silent",
        "timing": "now",
        "reason": "rules:saved_shadow",
        "exposures": 0,
        "observed_until": stamp(at(n)),
        "feedback_revision": 0,
        "dedupe_key": digest,
        **changes,
    }


def seed(store: SessionStore, *episodes: dict[str, Any]) -> None:
    with store._connection(write=True) as connection:
        for one in episodes:
            connection.execute(
                f"INSERT INTO decision_episodes ({','.join(one)}) "
                f"VALUES ({','.join('?' * len(one))})",
                tuple(one.values()),
            )


def key(name: str) -> str:
    return hashlib.sha256(name.encode()).hexdigest()


def test_the_tally_counts_distinct_items_from_episodes_since_a_time(
    store: SessionStore, saved: SavedActions
) -> None:
    seed(
        store,
        episode(1, "before"),  # before `since`
        episode(10, "a"),
        episode(11, "a"),  # the same item again: counted once
        episode(12, "b"),  # its item was staled or pruned: there is no item row at all
        episode(13, None),  # no item key
        episode(14, "c", reason="rules:saved_holds"),
        episode(15, "d", candidate="act_my_chat_failed_b"),
        episode(16, "e", scope=OTHER),
        episode(17, "f", level="badge", reason="waiting_on_you"),
    )
    assert saved.shadow_tally(SCOPE, "act_my_chat_failed", at(10)) == (2, (key("b"), key("a")))
    assert saved.shadow_tally(SCOPE, "act_my_chat_failed", at(11)) == (2, (key("b"), key("a")))
    assert saved.shadow_tally(SCOPE, "act_my_chat_failed", at(1))[0] == 3
    assert saved.shadow_tally(OTHER, "act_my_chat_failed", NOW) == (1, (key("e"),))
    assert saved.shadow_tally(SCOPE, "act_my_chat_failed_b", NOW) == (1, (key("d"),))
    assert saved.shadow_tally(SCOPE, "act_my_chat_failed_c", NOW) == (0, ())


def test_the_tally_gives_the_five_newest_keys_by_their_newest_episode(
    store: SessionStore, saved: SavedActions
) -> None:
    names = ["k0", "k1", "k2", "k3", "k4", "k5", "k6"]
    seed(store, *(episode(n + 1, name) for n, name in enumerate(names)), episode(20, "k0"))
    count, keys = saved.shadow_tally(SCOPE, "act_my_chat_failed", NOW)
    assert MAX_EXAMPLES == 5
    assert count == 7
    assert keys == tuple(key(name) for name in ["k0", "k6", "k5", "k4", "k3"])


def test_the_tally_checks_the_scope_and_the_name(saved: SavedActions) -> None:
    refused("invalid_request", lambda: saved.shadow_tally("x", "act_my_chat_failed", NOW))
    refused("invalid_request", lambda: saved.shadow_tally(SCOPE, "act_chat_failed", NOW))


# ---- a store that does not work


OPERATIONS: dict[str, Callable[[SavedActions, str], object]] = {
    "load": lambda saved, _name: saved.load(),
    "rows": lambda saved, _name: saved.rows(SCOPE),
    "tally": lambda saved, name: saved.shadow_tally(SCOPE, name, NOW),
    "turn_on": lambda saved, name: OWNER_ACTS["turn_on"](saved, SCOPE, name),
    "set_by_itself": lambda saved, name: OWNER_ACTS["set_by_itself"](saved, SCOPE, name),
    "retire": lambda saved, name: OWNER_ACTS["retire"](saved, SCOPE, name),
}


@pytest.mark.parametrize("operation", OPERATIONS)
@pytest.mark.parametrize("fault", ["private", "store"])
def test_a_store_that_does_not_work_reads_unavailable(
    store: SessionStore,
    saved: SavedActions,
    monkeypatch: pytest.MonkeyPatch,
    operation: str,
    fault: str,
) -> None:
    row = row_for()
    write(store, row)

    def not_private(store: object) -> None:
        raise protection.ProtectionError()

    def broken(self: SessionStore, **kwargs: object) -> object:
        raise StateError("busy")

    if fault == "private":
        monkeypatch.setattr(
            "viki_agent.decision_loop.saved_store.require_private_store", not_private
        )
    else:
        monkeypatch.setattr(SessionStore, "_connection", broken)
    refused("unavailable", lambda: OPERATIONS[operation](saved, row.name))
    monkeypatch.undo()
    assert table(store) == [row]
