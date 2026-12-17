"""The Decision wire's saved actions: the owner's acts in a preference body (Turn on, By itself on
and off, Mute and Retire of a saved name; Unmute and Try again also take one) and refused out of
shape, and the page's `saved_actions` field by field against the window's parser: at most
`MAX_SAVED`, ready, shadow, on and retired, then by creation; ready once the shadow week is over;
By itself null for a planless action; muted and paused as given; the shadow week's count and up
to five examples for shadow and ready only. The example row equals examples.json's, and an
offer's Approvals sentences stay inside the window's limits."""

from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from tests.decision_loop.test_saved_store import PLAN, PLANLESS, every_shape, row_for
from tests.decision_loop.test_wire import _client_vocabularies, _examples
from viki_agent.automation.routines import stamp
from viki_agent.decision_loop import action_registry, saved_actions, wire
from viki_agent.decision_loop.action_registry import MAX_SAVED
from viki_agent.decision_loop.contracts import DecisionLoopError, DecisionSettings
from viki_agent.decision_loop.saved_actions import SavedRow
from viki_agent.decision_loop.saved_offers import OfferRecord, SavedOffers

NOW = datetime(2026, 12, 12, 9, 0, tzinfo=UTC)
NAME = "act_my_chat_failed"
ACTS = ("turn_on", "by_itself_on", "by_itself_off", "mute", "retire")
VIEW_KEYS = ["name", "title", "state", "shadow_until", "by_itself", "muted", "paused", "shadow"]


@pytest.fixture(autouse=True)
def keep_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(action_registry, "REGISTRY", action_registry.REGISTRY)


def refused(raw: object) -> None:
    with pytest.raises(DecisionLoopError) as caught:
        wire.parse_preference(raw)
    assert caught.value.code == "invalid_request"


def view(
    *rows: SavedRow,
    now: datetime = NOW,
    muted: tuple[str, ...] = (),
    paused: tuple[str, ...] = (),
    shadow: dict[str, tuple[int, list[tuple[str, str]]]] | None = None,
) -> list[dict[str, Any]]:
    return wire.saved_actions_view(rows, now=now, muted=muted, paused=paused, shadow=shadow or {})


# ---- the owner's acts in a preference body ------------------------------------------------------


@pytest.mark.parametrize("name", ACTS, ids=ACTS)
def test_each_act_takes_a_saved_name(name: str) -> None:
    assert wire.parse_preference({"name": name, "candidate": NAME}) == (name, NAME)


@pytest.mark.parametrize("name", ("unmute", "try_again"), ids=("unmute", "try_again"))
def test_unmute_and_try_again_take_a_saved_name_with_no_record_installed(name: str) -> None:
    action_registry.install(())
    assert wire.parse_preference({"name": name, "candidate": NAME}) == (name, NAME)


@pytest.mark.parametrize(
    "candidate",
    ["act_chat_failed", "tasks_due", "act_my_", "act_my_Chat", "act_my_a__b", "x" * 40, 3, None],
    ids=["built_in", "topic", "bare_prefix", "upper", "double", "long", "number", "null"],
)
@pytest.mark.parametrize("name", ACTS, ids=ACTS)
def test_an_act_refuses_a_candidate_that_is_no_saved_name(name: str, candidate: object) -> None:
    refused({"name": name, "candidate": candidate})


@pytest.mark.parametrize(
    "raw",
    [
        {"name": "turn_on"},
        {"name": "turn_on", "candidate": NAME, "kind": "x"},
        {"name": "turn_off", "candidate": NAME},
        {"name": "by_itself", "candidate": NAME},
        {"name": "TURN_ON", "candidate": NAME},
        {"name": ["turn_on"], "candidate": NAME},
        ["turn_on", NAME],
    ],
    ids=["no_candidate", "extra_key", "unknown_name", "half_name", "upper_name", "list", "array"],
)
def test_a_body_out_of_shape_is_refused(raw: object) -> None:
    refused(raw)


def test_try_again_still_refuses_a_built_in_action_and_unmute_a_stranger() -> None:
    refused({"name": "try_again", "candidate": "act_chat_failed"})
    refused({"name": "unmute", "candidate": "act_nobody_knows"})
    assert wire.parse_preference({"name": "unmute", "candidate": "act_chat_failed"}) == (
        "unmute",
        "act_chat_failed",
    )


# ---- the page's saved actions -------------------------------------------------------------------


def test_a_row_is_shown_field_by_field() -> None:
    row = row_for(PLAN, 1, by_itself=1)
    (shown,) = view(row, now=NOW, muted=(row.name,), paused=(row.name,), shadow={})
    assert list(shown) == VIEW_KEYS
    record = saved_actions.record_of(row)
    assert record is not None
    assert shown == {
        "name": row.name,
        "title": record.title,
        "state": "shadow",
        "shadow_until": row.shadow_until,
        "by_itself": True,
        "muted": True,
        "paused": True,
        "shadow": {"count": 0, "examples": []},
    }


def test_by_itself_is_the_rows_own_and_null_without_a_plan() -> None:
    off = row_for(PLAN, 1)
    planless = row_for(PLANLESS, 2, by_itself=0)
    assert [one["by_itself"] for one in view(off, planless)] == [False, None]


def test_muted_and_paused_are_each_names_own() -> None:
    first = row_for(PLAN, 1)
    second = row_for(PLANLESS, 2, (first.name,))
    shown = view(first, second, muted=(second.name, "act_chat_failed"), paused=(first.name,))
    assert [(one["muted"], one["paused"]) for one in shown] == [(False, True), (True, False)]


def test_a_shadow_row_is_ready_from_the_end_of_its_shadow_week() -> None:
    row = row_for(PLAN, 1)
    until = datetime.fromisoformat(row.shadow_until)
    assert view(row, now=until - timedelta(milliseconds=1))[0]["state"] == "shadow"
    assert view(row, now=until)[0]["state"] == "ready"
    on = replace(row, state="on", turned_on_at=row.shadow_until)
    retired = replace(row, state="retired", retired_at=row.shadow_until)
    assert view(on, now=until)[0]["state"] == "on"
    assert view(retired, now=until)[0]["state"] == "retired"


def test_the_shadow_week_shows_for_shadow_and_ready_only() -> None:
    row = row_for(PLAN, 1)
    until = datetime.fromisoformat(row.shadow_until)
    tally = {row.name: (2, [("Chat failed and not opened, for an hour.", stamp(NOW))])}
    expected = {
        "count": 2,
        "examples": [{"what": "Chat failed and not opened, for an hour.", "at": stamp(NOW)}],
    }
    assert view(row, now=until - timedelta(seconds=1), shadow=tally)[0]["shadow"] == expected
    assert view(row, now=until, shadow=tally)[0]["shadow"] == expected
    on = replace(row, state="on", turned_on_at=row.shadow_until)
    retired = replace(row, state="retired", retired_at=row.shadow_until)
    assert view(on, now=until, shadow=tally)[0]["shadow"] is None
    assert view(retired, now=until, shadow=tally)[0]["shadow"] is None


def test_the_shadow_week_keeps_the_window_limits() -> None:
    row = row_for(PLAN, 1)
    examples = [(f"Example {n}", stamp(NOW - timedelta(minutes=n))) for n in range(7)]
    examples.insert(1, ("", stamp(NOW)))  # a body with nothing to show is skipped
    examples.insert(2, ("w" * 400, stamp(NOW)))
    tally = {row.name: (20_000, examples)}
    shadow = view(row, shadow=tally)[0]["shadow"]
    assert shadow["count"] == 10_000
    whats = [one["what"] for one in shadow["examples"]]
    assert len(whats) == 5 and whats[0] == "Example 0" and whats[2] == "Example 1"
    assert len(whats[1]) == 300 and whats[1].endswith("…")


def test_rows_are_ordered_ready_shadow_on_retired_then_by_creation() -> None:
    shapes = every_shape()
    names: list[str] = []

    def made(n: int, **changes: Any) -> SavedRow:
        row = row_for(shapes[n], n, tuple(names), **changes)
        names.append(row.name)
        return row

    late = stamp(NOW + timedelta(days=30))
    early = stamp(NOW - timedelta(days=1))
    rows = [
        made(1, state="retired", retired_at=stamp(NOW)),
        made(2, state="on", turned_on_at=stamp(NOW)),
        made(3, shadow_until=late),
        made(4, shadow_until=early),
        made(5, state="on", turned_on_at=stamp(NOW)),
        made(6, shadow_until=late),
        made(7, shadow_until=early),
        made(8, state="retired", retired_at=stamp(NOW)),
    ]
    shown = view(*reversed(rows))
    assert [(one["state"], one["name"]) for one in shown] == [
        ("ready", rows[3].name),
        ("ready", rows[6].name),
        ("shadow", rows[2].name),
        ("shadow", rows[5].name),
        ("on", rows[1].name),
        ("on", rows[4].name),
        ("retired", rows[0].name),
        ("retired", rows[7].name),
    ]


def test_at_most_max_saved_rows_are_shown() -> None:
    names: list[str] = []
    rows = []
    for n, shape in enumerate(every_shape()[: MAX_SAVED + 2], start=1):
        rows.append(row_for(shape, n, tuple(names)))
        names.append(rows[-1].name)
    shown = view(*rows)
    assert [one["name"] for one in shown] == names[:MAX_SAVED]


def test_a_row_that_does_not_read_back_is_left_out() -> None:
    good = row_for(PLAN, 1)
    bad_shape = row_for(PLANLESS, 2, shape="0" * 64)
    bad_until = row_for(PLANLESS, 3, shadow_until="2026-13-40T99:00:00.000Z")
    assert [one["name"] for one in view(good, bad_shape, bad_until)] == [good.name]


def test_the_states_are_the_clients_and_each_has_its_place_in_the_order() -> None:
    assert _client_vocabularies()["SAVED_ACTION_STATES"] == wire.SAVED_ACTION_STATES
    assert sorted(wire._SAVED_ORDER) == sorted(wire.SAVED_ACTION_STATES)


def test_every_shape_fits_the_windows_limits() -> None:
    for shape in every_shape():
        (shown,) = view(row_for(shape, 1))
        assert 1 <= len(shown["title"]) <= 300
        assert action_registry.is_saved_name(shown["name"])
        assert shown["by_itself"] is (None if "plan" not in shape.steps else False)


def test_the_page_embeds_the_saved_actions_as_given() -> None:
    settings = DecisionSettings(enabled=True)
    shown = view(row_for(PLAN, 1))
    page = wire.page_view(
        settings,
        now=NOW,
        key_saved=False,
        model_state="ready",
        last_error=None,
        last_test=None,
        checked_at=None,
        open_items=0,
        decisions_today=0,
        model_calls_today=0,
        tokens_today=0,
        spent_micro_usd=0,
        last_call=None,
        held_back_today=0,
        muted=(),
        held_back=(),
        recent=(),
        counts={},
        running=(),
        prepare_today=0,
        run_today=0,
        episodes=0,
        oldest=None,
        learning={},
        saved_actions=shown,
    )
    assert page["saved_actions"] == shown


def test_the_example_row_is_the_clients() -> None:
    built = wire.example_views()["page"]["saved_actions"]
    assert built == _examples()["page"]["saved_actions"]


def test_an_offers_sentences_stay_inside_the_windows_limits() -> None:
    """The window takes `when`, `cooldown` and `shadow` of 1 to 400 characters."""
    for shape in every_shape():
        record = OfferRecord(
            "00000000-0000-4000-8000-000000000001",
            "00000000-0000-4000-8000-0000000000a1",
            shape,
            (("2026-12-01", 2), ("2026-12-02", 1)),
            stamp(NOW),
            stamp(NOW),
            None,
            None,
        )
        record_view: Any = SavedOffers.item(record)["record"]
        for key in ("when", "cooldown", "shadow"):
            assert 1 <= len(record_view[key]) <= 400
