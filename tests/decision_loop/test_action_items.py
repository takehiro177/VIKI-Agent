"""A registered action through detect, the rules, the wording and the cycle: the verdict
(notify with the action's name, a mute silences, Later defers, an unregistered name is refused),
the words and buttons rendered from the record, the cycle storing the item with the record's kind,
no work and its level cap, and `detect` raising the action from the picture last. Throwaway records
live in the tests, never in the registry module. Every time is a parameter."""

from __future__ import annotations

from dataclasses import replace
from datetime import datetime, timedelta
from pathlib import Path

import pytest

from tests.decision_loop.fakes import FakeModel, settings_values
from tests.decision_loop.test_cycle import NOW, SCOPE, STRONG, Gate, Rig
from tests.decision_loop.test_engine import observation
from viki_agent.decision_loop import action_registry, contracts, rules, templates
from viki_agent.decision_loop.action_registry import ActionRecord, Step
from viki_agent.decision_loop.agenda import DecisionAgenda
from viki_agent.decision_loop.contracts import Candidate, DecisionLoopError, Outcome
from viki_agent.decision_loop.detectors import detect
from viki_agent.decision_loop.picture import Picture, PictureLine
from viki_agent.decision_loop.store import DecisionLoopStore
from viki_agent.state import AppState, Prefs

FIRST = "act_chat_left_unopened"
CHAT = "00000000-0000-4000-8000-0000000000c1"
TWO_HOURS = timedelta(hours=2)
# The former Kanban name is assembled: the legacy-name guard bans the literal in every file.
BANNED = ("jev", "decision engine", "bo" + "ard")


@pytest.fixture
def rig(tmp_path: Path) -> Rig:
    store = AppState(tmp_path / "state.json", Prefs()).store
    model = FakeModel(STRONG)
    return Rig(store, DecisionLoopStore(store), DecisionAgenda(store), model, Gate(model))


def swap(monkeypatch: pytest.MonkeyPatch, *records: ActionRecord) -> None:
    """Register `records` beside the built-ins for one test."""
    registry = action_registry.registry((*action_registry.BUILT_IN, *records))
    monkeypatch.setattr(action_registry, "REGISTRY", registry)


def throwaway(name: str, **changes: object) -> ActionRecord:
    return replace(action_registry.BUILT_IN[0], name=name, **changes)  # type: ignore[arg-type]


def picture(scope: str = SCOPE, *, since: datetime | None = None) -> Picture:
    """One chat line flagged unopened since two hours before `NOW`, unless `since` says."""
    line = PictureLine(
        kind="chat",
        key=CHAT,
        flag="unopened",
        title="",
        since=NOW - TWO_HOURS if since is None else since,
        source="chat watch",
        action=None,
    )
    return Picture(scope=scope, at=NOW, chats=True, counts={}, lines=(line,))


def raised() -> Candidate:
    """The built-in action's candidate for `picture()` at `NOW`."""
    return next(
        one for one in action_registry.candidates(picture(), SCOPE, NOW) if one.type == FIRST
    )


def outcome() -> Outcome:
    return Outcome(
        level="list",
        timing="now",
        defer_until=None,
        work="none",
        kind="ready",
        reason=f"rules:{FIRST}",
        terms={},
        blocked_by=(),
    )


def render(found: Candidate, *, call_id: str | None = None) -> contracts.ItemBody:
    return templates.render(
        found, outcome(), {}, mission=None, grants={"prepare": "allowed"}, call_id=call_id
    )


# ---- the verdict ------------------------------------------------------------------------------


def test_an_action_notifies_with_its_own_name_as_the_reason() -> None:
    verdict = rules.decide(FIRST, {}, NOW, rules.Prefs())
    assert (verdict.candidate, verdict.attention, verdict.reason) == (FIRST, "notify", FIRST)
    assert verdict.defer_until is None


def test_a_mute_silences_an_action() -> None:
    verdict = rules.decide(FIRST, {}, NOW, rules.Prefs(muted=frozenset({FIRST})))
    assert (verdict.attention, verdict.reason) == ("silent", "muted_by_owner")


def test_later_defers_an_action() -> None:
    until = NOW + timedelta(hours=1)
    verdict = rules.decide(FIRST, {}, NOW, rules.Prefs(later={FIRST: until}))
    assert (verdict.attention, verdict.reason, verdict.defer_until) == (
        "defer",
        "later_by_owner",
        until,
    )


def test_an_unregistered_name_is_refused_by_the_rules() -> None:
    with pytest.raises(ValueError, match="act_nope"):
        rules.decide("act_nope", {}, NOW, rules.Prefs())


def test_a_retired_action_still_decides(monkeypatch: pytest.MonkeyPatch) -> None:
    swap(monkeypatch, throwaway("act_retired_check", status="retired"))
    verdict = rules.decide("act_retired_check", {}, NOW, rules.Prefs())
    assert (verdict.attention, verdict.reason) == ("notify", "act_retired_check")


# ---- the words --------------------------------------------------------------------------------


@pytest.mark.parametrize(
    "wait",
    ["a few minutes", "about half an hour", "about an hour", "over an hour", "hours", "over a day"],
    ids=["minutes", "half-hour", "hour", "over-hour", "hours", "day"],
)
def test_the_first_action_words_each_wait(wait: str) -> None:
    body = render(replace(raised(), words={"wait": wait}))
    assert body.title == "chat that finished and was left unopened"
    assert body.what == f"A chat finished {wait} ago and is still unopened."
    assert body.why == (
        "Finished work left unopened this long is easy to forget; open it while the context is "
        "fresh."
    )
    assert body.evidence == ()
    text = " ".join([body.title, body.what, body.why, *(a.label for a in body.actions)]).lower()
    assert not any(ch.isdigit() for ch in text)
    assert not any(word in text for word in BANNED)


def test_the_first_action_words_the_wait_the_picture_gives() -> None:
    assert render(raised()).what == "A chat finished over an hour ago and is still unopened."


def test_the_first_action_opens_the_chat_and_reads_a_missing_wait_as_a_while() -> None:
    found = raised()
    (open_chat,) = render(found).actions
    assert (open_chat.type, open_chat.label, open_chat.primary) == (
        "open_chat",
        "Open the chat",
        True,
    )
    assert (open_chat.session_id, open_chat.text) == (CHAT, None)
    assert render(replace(found, words={})).what == (
        "A chat finished a while ago and is still unopened."
    )


def test_a_drafting_step_renders_its_text_and_see_why_follows(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    steps = (
        Step("draft_chat", "Draft a reply", "Please summarise where this stands."),
        Step("open_chat", "Open it"),
    )
    swap(monkeypatch, throwaway("act_draft_check", steps=steps))
    body = render(replace(raised(), type="act_draft_check"), call_id="call-1")
    assert [(a.type, a.label, a.primary) for a in body.actions] == [
        ("draft_chat", "Draft a reply", True),
        ("open_chat", "Open it", False),
        ("open_context", "See why", False),
    ]
    draft, _, why = body.actions
    assert (draft.session_id, draft.text) == (CHAT, "Please summarise where this stands.")
    assert why.call_id == "call-1"


def test_a_grant_or_a_hold_changes_nothing_about_an_action() -> None:
    found = raised()
    held = templates.render(
        found, outcome(), {}, mission=None, grants={"prepare": "ask", "run": "ask"}, hold="limit"
    )
    assert held == render(found)


# ---- the cycle --------------------------------------------------------------------------------


async def test_an_unregistered_name_is_an_invalid_request(rig: Rig) -> None:
    bad = replace(raised(), type="act_nope")
    with pytest.raises(DecisionLoopError, match="invalid_request"):
        await rig.cycle(bad)
    assert rig.rows("decision_items") == []


async def test_the_cycle_stores_an_action_with_its_records_kind_and_no_work(rig: Rig) -> None:
    found = raised()
    result = await rig.cycle(found, model_ok=False)
    record = rig.item(found)
    assert (record.candidate, record.kind, record.state, record.level) == (
        FIRST,
        "ready",
        "open",
        "list",
    )
    assert record.body == render(found)
    (done,) = result.committed
    assert (done.outcome.work, done.outcome.reason) == ("none", f"rules:{FIRST}")
    assert rig.episode(found)["candidate"] == FIRST


async def test_a_record_caps_the_level_the_model_could_reach(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    swap(monkeypatch, throwaway("act_loud_check", level_cap="alert"))
    capped = raised()
    loud = replace(
        capped, type="act_loud_check", item_key=contracts.item_key("act_loud_check", CHAT, "1")
    )
    await rig.cycle(capped, loud)
    assert rig.item(loud).level == "nudge"  # what the answers reach with no cap
    assert rig.item(capped).level == "badge"  # the built-in record's cap
    assert (rig.item(capped).kind, rig.item(loud).kind) == ("ready", "ready")


# ---- detect -----------------------------------------------------------------------------------


def test_detect_raises_the_action_last_from_the_picture() -> None:
    settings = contracts.parse_settings(settings_values())
    bare = observation()
    found = detect(replace(bare, picture=picture(bare.scope)), settings, (), NOW)
    assert (found[-1].type, found[-1].facts["session"], found[-1].work_allowed) == (FIRST, CHAT, ())
    assert FIRST not in [one.type for one in detect(bare, settings, (), NOW)]


def test_detect_raises_nothing_before_the_limit() -> None:
    settings = contracts.parse_settings(settings_values())
    bare = observation()
    young = picture(bare.scope, since=NOW - TWO_HOURS + timedelta(seconds=1))
    found = detect(replace(bare, picture=young), settings, (), NOW)
    assert FIRST not in [one.type for one in found]
