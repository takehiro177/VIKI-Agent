"""Tests for the action registry: the built-in record, the checks that refuse a bad record, the
shape of a name, `known` and `record`, and the matcher over the picture's chat lines. Every time
is a parameter, so nothing reads a clock. The limit is written as a number here on purpose: a
changed `UNOPENED_LONG` must break a test."""

from __future__ import annotations

import re
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from viki_agent.decision_loop import action_registry, contracts, picture
from viki_agent.decision_loop.action_registry import ActionRecord, Step, When
from viki_agent.decision_loop.picture import Picture, PictureLine

SCOPE = "ws-vault"
FIRST = "act_chat_left_unopened"
STALLED = "act_chat_stalled"
FAILED = "act_chat_failed"
NEARLY_FULL = "act_chat_context_nearly_full"
LOOPING = "act_chat_looping"
IDEA = "act_idea"
SINCE = datetime(2026, 12, 9, 1, 0, tzinfo=UTC)
TWO_HOURS = timedelta(hours=2)
ONE_HOUR = timedelta(hours=1)
ONE_SECOND = timedelta(seconds=1)


def line(key: str = "c1", **changes: Any) -> PictureLine:
    """A chat line flagged unopened since `SINCE`."""
    base = PictureLine(
        kind="chat",
        key=key,
        flag="unopened",
        title="",
        since=SINCE,
        source="chat watch",
        action=None,
    )
    return replace(base, **changes)


def pic(*lines: PictureLine, scope: str = SCOPE) -> Picture:
    return Picture(scope=scope, at=SINCE, chats=True, counts={}, lines=lines)


def throwaway(name: str = "act_throwaway", **changes: Any) -> ActionRecord:
    base = replace(action_registry.BUILT_IN[0], name=name)
    return replace(base, **changes)


def swap(monkeypatch: pytest.MonkeyPatch, *records: ActionRecord) -> None:
    monkeypatch.setattr(action_registry, "REGISTRY", action_registry.registry(records))


def test_the_built_in_records_pass_the_checks() -> None:
    assert list(action_registry.REGISTRY) == [FIRST, STALLED, FAILED, NEARLY_FULL, LOOPING, IDEA]
    first = action_registry.REGISTRY[FIRST]
    assert first.when == When("chat", "unopened", TWO_HOURS)
    assert first.steps == (Step("open_chat", "Open the chat"),)
    assert (first.kind, first.level_cap, first.cooldown) == ("ready", "badge", timedelta(days=1))
    assert (first.origin, first.status) == ("built_in", "active")
    stalled = action_registry.REGISTRY[STALLED]
    assert stalled.when == When("chat", "stalled", ONE_HOUR)
    assert stalled.steps == (Step("open_chat", "Open the chat"),)
    assert (stalled.kind, stalled.level_cap, stalled.cooldown) == (
        "report",
        "badge",
        timedelta(days=1),
    )
    assert (stalled.origin, stalled.status) == ("built_in", "active")
    failed = action_registry.REGISTRY[FAILED]
    assert failed.when == When("chat", "failed", ONE_HOUR)
    assert failed.steps == (
        Step("open_chat", "Open the chat"),
        Step(
            "draft_chat",
            "Draft a message to carry on",
            "Your last turn stopped with an error. Tell me in a few lines what is done and what "
            "is left, then carry on from where you stopped.",
        ),
    )
    assert (failed.kind, failed.level_cap, failed.cooldown) == (
        "report",
        "badge",
        timedelta(days=1),
    )
    assert (failed.origin, failed.status) == ("built_in", "active")
    full = action_registry.REGISTRY[NEARLY_FULL]
    assert full.when == When("chat", "context_full", ONE_HOUR)
    assert full.steps == (
        Step(
            "draft_chat",
            "Draft a handoff",
            "This chat's context is nearly full. Write a handoff I can take to a fresh chat: the "
            "decisions we made, the open questions and the next steps, each as a short list that "
            "names the files and notes it concerns. Reply with the handoff alone, and do not "
            "create or change any file.",
        ),
        Step("open_chat", "Open the chat"),
    )
    assert (full.kind, full.level_cap, full.cooldown) == ("suggest", "badge", timedelta(days=1))
    assert (full.origin, full.status) == ("built_in", "active")
    looping = action_registry.REGISTRY[LOOPING]
    assert looping.when == When("chat", "looping", timedelta(minutes=10))
    assert [(s.type, s.label) for s in looping.steps] == [
        ("open_chat", "Open the chat"),
        ("draft_chat", "Draft a message to step back"),
    ]
    assert looping.steps[1].text == (
        "You have run the same command several times and it failed each time, with nothing "
        "changed in between. Stop retrying it. Tell me in a few lines what you tried, what the "
        "error says and what you think the cause is, then wait for my reply."
    )
    assert (looping.kind, looping.level_cap, looping.cooldown) == (
        "report",
        "badge",
        timedelta(days=1),
    )
    assert (looping.origin, looping.status) == ("built_in", "active")


def test_names_are_kept_for_good() -> None:
    assert {FIRST, STALLED, FAILED, NEARLY_FULL, LOOPING, IDEA} <= set(action_registry.REGISTRY)


def test_the_copied_chat_flags_equal_the_pictures() -> None:
    assert action_registry.CHAT_FLAGS == picture.CHAT_FLAGS


def test_every_step_type_is_a_known_action_type() -> None:
    assert set(action_registry.STEP_TYPES) <= set(contracts.ACTIONS)


def test_the_registry_is_read_only_and_keeps_its_order() -> None:
    made = action_registry.registry((throwaway("act_b"), throwaway("act_a")))
    assert list(made) == ["act_b", "act_a"]
    with pytest.raises(TypeError):
        made["act_c"] = throwaway("act_c")  # type: ignore[index]


def test_an_empty_registry_is_fine() -> None:
    assert dict(action_registry.registry(())) == {}


_FIRST = action_registry.BUILT_IN[0]
_LONG = "x" * 301
# The former Kanban name, assembled because the legacy-name guard bans the literal.
_KANBAN = "bo" + "ard"


@pytest.mark.parametrize(
    ("changes", "problem"),
    [
        pytest.param({"name": "chat_left"}, "the name is not", id="name-without-prefix"),
        pytest.param({"name": "act_Chat"}, "the name is not", id="name-upper-case"),
        pytest.param({"name": "act_x1"}, "the name is not", id="name-digit"),
        pytest.param({"name": "act_a__b"}, "the name is not", id="name-double-underscore"),
        pytest.param({"name": "act_a_"}, "the name is not", id="name-trailing-underscore"),
        pytest.param({"name": "act_"}, "the name is not", id="name-prefix-only"),
        pytest.param({"name": "act_" + "a" * 29}, "the name is not", id="name-33-characters"),
        pytest.param({"when": When("card", "unopened", TWO_HOURS)}, "when.kind", id="kind-card"),
        pytest.param({"when": When("chat", "needs_you", TWO_HOURS)}, "when.flag", id="flag-other"),
        pytest.param(
            {"when": When("chat", "unopened", -ONE_SECOND)}, "when.min_age", id="min-age-negative"
        ),
        pytest.param({"steps": ()}, "steps are not", id="steps-empty"),
        pytest.param({"steps": (Step("open_chat", "a"),) * 4}, "steps are not", id="steps-four"),
        pytest.param(
            {"steps": (Step("open_note", "Open"),)}, "step type open_note", id="step-type-other"
        ),
        pytest.param({"steps": (Step("draft_chat", "Draft"),)}, "needs text", id="draft-no-text"),
        pytest.param(
            {"steps": (Step("draft_chat", "Draft", ""),)}, "needs text", id="draft-empty-text"
        ),
        pytest.param(
            {"steps": (Step("draft_chat", "Draft", "x" * 4001),)},
            "needs text",
            id="draft-text-too-long",
        ),
        pytest.param(
            {"steps": (Step("open_chat", "Open", "hello"),)}, "takes no text", id="open-with-text"
        ),
        pytest.param({"steps": (Step("open_chat", ""),)}, "label is not", id="label-empty"),
        pytest.param(
            {"steps": (Step("open_chat", "x" * 121),)}, "label is not", id="label-too-long"
        ),
        pytest.param({"steps": (Step("open_chat", "Open 2"),)}, "label holds", id="label-digit"),
        pytest.param({"title": ""}, "title is not", id="title-empty"),
        pytest.param({"title": _LONG}, "title is not", id="title-too-long"),
        pytest.param({"what": ""}, "what is not", id="what-empty"),
        pytest.param({"what": _LONG}, "what is not", id="what-too-long"),
        pytest.param({"why": ""}, "why is not", id="why-empty"),
        pytest.param({"why": _LONG}, "why is not", id="why-too-long"),
        pytest.param({"title": "a chat 2"}, "title holds a digit", id="title-digit"),
        pytest.param({"what": "Waited 3 hours."}, "what holds a digit", id="what-digit"),
        pytest.param({"why": "Open it in 5."}, "why holds a digit", id="why-digit"),
        pytest.param({"title": "Ask jev"}, "title holds a banned", id="title-jev"),
        pytest.param({"what": "Jev says open it."}, "what holds a banned", id="what-jev"),
        pytest.param({"why": "JEV wants it."}, "why holds a banned", id="why-jev"),
        pytest.param({"title": "The Decision Engine"}, "title holds a banned", id="title-engine"),
        pytest.param(
            {"what": "The decision engine says so."}, "what holds a banned", id="what-engine"
        ),
        pytest.param({"why": "decision engine"}, "why holds a banned", id="why-engine"),
        pytest.param({"title": "On the " + _KANBAN}, "title holds a banned", id="title-kanban"),
        pytest.param({"what": "See the " + _KANBAN + "."}, "what holds a banned", id="what-kanban"),
        pytest.param({"why": _KANBAN.upper() + " item"}, "why holds a banned", id="why-kanban"),
        pytest.param(
            {"steps": (Step("open_chat", "Open on the " + _KANBAN),)},
            "label holds a banned",
            id="label-kanban",
        ),
        pytest.param(
            {"steps": (Step("open_chat", "Ask jev"),)}, "label holds a banned", id="label-jev"
        ),
        pytest.param(
            {"steps": (Step("open_chat", "Decision engine"),)},
            "label holds a banned",
            id="label-engine",
        ),
        pytest.param({"what": "Waited {who} ago."}, "the slot {who}", id="slot-unknown"),
        pytest.param({"why": "Open {wait"}, "stray brace", id="brace-open"),
        pytest.param({"why": "Open wait}"}, "stray brace", id="brace-close"),
        pytest.param({"kind": "alarm"}, "kind is not", id="kind-unknown"),
        pytest.param({"level_cap": "silent"}, "level_cap", id="level-silent"),
        pytest.param({"level_cap": "loud"}, "level_cap", id="level-unknown"),
        pytest.param({"cooldown": timedelta(0)}, "cooldown", id="cooldown-zero"),
        pytest.param({"cooldown": -ONE_SECOND}, "cooldown", id="cooldown-negative"),
        pytest.param({"origin": "saved"}, "origin", id="origin-other"),
        pytest.param({"status": "paused"}, "status", id="status-other"),
    ],
)
def test_a_bad_record_is_refused(changes: dict[str, Any], problem: str) -> None:
    bad = replace(_FIRST, **changes)
    with pytest.raises(ValueError, match=f"^action {re.escape(bad.name)}: .*{re.escape(problem)}"):
        action_registry.registry((bad,))


_IDEA = action_registry.REGISTRY[IDEA]


@pytest.mark.parametrize(
    ("changes", "problem"),
    [
        pytest.param(
            {"when": When("chat", "unopened", TWO_HOURS)}, "a look record has a when", id="when"
        ),
        pytest.param({"steps": (Step("open_chat", "Open"),)}, "has steps", id="steps"),
        pytest.param({"origin": "saved"}, "origin is not built_in or look", id="origin-other"),
        pytest.param({"name": "idea"}, "the name is not", id="name-without-prefix"),
        pytest.param({"title": "idea 2"}, "title holds a digit", id="title-digit"),
        pytest.param({"what": ""}, "what is not", id="what-empty"),
        pytest.param({"why": "Ask jev"}, "why holds a banned", id="why-jev"),
        pytest.param({"what": "Wait {who}."}, "the slot {who}", id="slot-unknown"),
        pytest.param({"kind": "alarm"}, "kind is not", id="kind-unknown"),
        pytest.param({"level_cap": "silent"}, "level_cap", id="level-silent"),
        pytest.param({"cooldown": timedelta(0)}, "cooldown", id="cooldown-zero"),
        pytest.param({"status": "paused"}, "status", id="status-other"),
    ],
)
def test_a_bad_look_record_is_refused(changes: dict[str, Any], problem: str) -> None:
    bad = replace(_IDEA, **changes)
    with pytest.raises(ValueError, match=f"^action {re.escape(bad.name)}: .*{re.escape(problem)}"):
        action_registry.registry((bad,))


def test_a_built_in_record_without_a_when_is_refused() -> None:
    bad = replace(_FIRST, when=None)
    with pytest.raises(ValueError, match=f"^action {FIRST}: a built_in record has no when"):
        action_registry.registry((bad,))


def test_a_look_record_with_no_when_and_no_steps_passes_and_is_never_raised(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    other = replace(_IDEA, name="act_other_idea")
    swap(monkeypatch, other, _IDEA)
    assert list(action_registry.REGISTRY) == ["act_other_idea", IDEA]
    late = SINCE + timedelta(days=3)
    assert action_registry.candidates(pic(line()), SCOPE, late) == []


def test_words_that_only_contain_the_former_kanban_name_pass() -> None:
    words = " ".join(w + _KANBAN for w in ("key", "clip", "dash"))
    ok = replace(_FIRST, title=words, steps=(Step("open_chat", "Open the keyboard"),))
    assert action_registry.registry((ok,))[ok.name] == ok


def test_a_repeated_name_is_refused() -> None:
    with pytest.raises(ValueError, match=f"^action {FIRST}: the name is repeated"):
        action_registry.registry((_FIRST, _FIRST))


def test_a_built_in_type_name_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(action_registry, "CANDIDATES", (*contracts.CANDIDATES, "act_taken"))
    with pytest.raises(ValueError, match="^action act_taken: the name is a built-in type"):
        action_registry.registry((throwaway("act_taken"),))


def test_more_than_the_limit_of_records_is_refused() -> None:
    letters = "abcdefghij"
    names = [f"act_{a}{b}" for a in letters for b in letters]
    assert len(names) >= action_registry.MAX_NAMES + 1
    ok = action_registry.registry(throwaway(n) for n in names[: action_registry.MAX_NAMES])
    assert len(ok) == action_registry.MAX_NAMES
    with pytest.raises(ValueError, match="more than 64"):
        action_registry.registry(throwaway(n) for n in names[: action_registry.MAX_NAMES + 1])


def test_a_slot_the_registry_fills_is_accepted() -> None:
    made = action_registry.registry((throwaway(what="Done {wait} ago, {wait}."),))
    assert "act_throwaway" in made


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        pytest.param(FIRST, True, id="first-action"),
        pytest.param("act_a", True, id="one-letter"),
        pytest.param("act_" + "a" * 28, True, id="32-characters"),
        pytest.param("act_" + "a" * 29, False, id="33-characters"),
        pytest.param("act_", False, id="prefix-only"),
        pytest.param("act_x1", False, id="digit"),
        pytest.param("act_Chat", False, id="upper-case"),
        pytest.param("approvals", False, id="built-in-type"),
        pytest.param("", False, id="empty"),
        pytest.param(None, False, id="none"),
        pytest.param(5, False, id="number"),
    ],
)
def test_is_name_checks_the_shape_and_the_bound(value: object, expected: bool) -> None:
    assert action_registry.is_name(value) is expected


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        pytest.param(FIRST, True, id="registered-action"),
        pytest.param("approvals", True, id="built-in-type"),
        pytest.param("unwatched", False, id="topic-only-name"),
        pytest.param("act_nope", False, id="unregistered-action"),
        pytest.param("", False, id="empty"),
        pytest.param(None, False, id="none"),
        pytest.param(["approvals"], False, id="list"),
    ],
)
def test_known_is_a_built_in_type_or_a_registered_name(value: object, expected: bool) -> None:
    assert action_registry.known(value) is expected


def test_record_finds_a_registered_name_only() -> None:
    assert action_registry.record(FIRST) is action_registry.REGISTRY[FIRST]
    assert action_registry.record("act_nope") is None
    assert action_registry.record("approvals") is None


def test_the_first_action_fires_at_its_limit_and_not_before() -> None:
    p = pic(line())
    just_before = SINCE + TWO_HOURS - ONE_SECOND
    at_limit = SINCE + TWO_HOURS
    assert action_registry.candidates(p, SCOPE, just_before) == []
    assert [c.type for c in action_registry.candidates(p, SCOPE, at_limit)] == [FIRST]
    assert [c.type for c in action_registry.candidates(p, SCOPE, at_limit + TWO_HOURS)] == [FIRST]


def test_the_first_action_ignores_other_flags_kinds_scopes_and_unknown_since(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    swap(monkeypatch, action_registry.BUILT_IN[0])
    late = SINCE + timedelta(days=3)
    for flag in ("waiting", "failed", "stalled", "context_full"):
        assert action_registry.candidates(pic(line(flag=flag)), SCOPE, late) == []
    assert action_registry.candidates(pic(line(kind="terminal")), SCOPE, late) == []
    assert action_registry.candidates(pic(line(since=None)), SCOPE, late) == []
    assert action_registry.candidates(pic(line(), scope="ws-other"), SCOPE, late) == []
    assert action_registry.candidates(None, SCOPE, late) == []
    assert action_registry.candidates(pic(), SCOPE, late) == []


def test_a_candidate_carries_the_fields_the_design_names() -> None:
    now = SINCE + timedelta(hours=3)
    (found,) = action_registry.candidates(pic(line("chat-1")), SCOPE, now)
    first = action_registry.REGISTRY[FIRST]
    assert found.type == FIRST
    assert found.title == first.title
    assert found.facts == {"workspace_id": SCOPE, "session": "chat-1"}
    assert found.words == {"wait": "hours"}
    assert found.evidence == ()
    assert found.related_chat is None
    assert found.related_ref is None
    assert found.deadline is None
    assert found.shown_elsewhere == ()
    assert found.rules_evidence == {}
    assert found.origin_session is None
    assert found.work_allowed == ()
    assert found.item_key == contracts.item_key(
        FIRST, "chat-1", str(int(SINCE.timestamp() // 86400))
    )


def test_the_wait_word_follows_now_but_the_key_does_not() -> None:
    p = pic(line())
    (soon,) = action_registry.candidates(p, SCOPE, SINCE + timedelta(hours=3))
    (later,) = action_registry.candidates(p, SCOPE, SINCE + timedelta(hours=26))
    assert soon.words["wait"] == "hours"
    assert later.words["wait"] == "over a day"
    assert soon.item_key == later.item_key


def test_two_sinces_in_one_cooldown_window_share_a_key_and_across_windows_differ() -> None:
    now = SINCE + timedelta(days=3)
    same_day = SINCE.replace(hour=22)
    next_day = SINCE + timedelta(days=1)
    (a,) = action_registry.candidates(pic(line(since=SINCE)), SCOPE, now)
    (b,) = action_registry.candidates(pic(line(since=same_day)), SCOPE, now)
    (c,) = action_registry.candidates(pic(line(since=next_day)), SCOPE, now)
    assert a.item_key == b.item_key
    assert a.item_key != c.item_key


def test_one_chat_per_key_and_the_order_is_the_pictures() -> None:
    now = SINCE + timedelta(days=3)
    found = action_registry.candidates(pic(line("c2"), line("c1")), SCOPE, now)
    assert [c.facts["session"] for c in found] == ["c2", "c1"]
    assert found[0].item_key != found[1].item_key


def test_records_run_in_registry_order_then_lines_in_picture_order(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    other = throwaway("act_chat_waited", when=When("chat", "waiting", timedelta(0)))
    swap(monkeypatch, other, action_registry.BUILT_IN[0])
    now = SINCE + timedelta(days=3)
    found = action_registry.candidates(pic(line("c1"), line("c2", flag="waiting")), SCOPE, now)
    assert [(c.type, c.facts["session"]) for c in found] == [
        ("act_chat_waited", "c2"),
        (FIRST, "c1"),
    ]


def test_a_retired_action_is_known_and_never_raised(monkeypatch: pytest.MonkeyPatch) -> None:
    retired = replace(action_registry.BUILT_IN[0], status="retired")
    swap(monkeypatch, retired)
    assert action_registry.known(FIRST)
    assert action_registry.record(FIRST) is retired
    late = SINCE + timedelta(days=3)
    assert action_registry.candidates(pic(line()), SCOPE, late) == []
