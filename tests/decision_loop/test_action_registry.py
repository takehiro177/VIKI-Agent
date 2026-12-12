"""Tests for the action registry: the built-in record, the checks that refuse a bad record, the
shape of a name, `known` and `record`, the matcher over the picture's chat lines, and saved records
with `install`. Every time
is a parameter, so nothing reads a clock. The limit is written as a number here on purpose: a
changed `UNOPENED_LONG` must break a test."""

from __future__ import annotations

import re
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from itertools import combinations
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
        pytest.param({"origin": "learned"}, "origin", id="origin-other"),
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
        pytest.param(
            {"origin": "learned"}, "origin is not built_in, look or saved", id="origin-other"
        ),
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


# ---- saved records ------------------------------------------------------------------------------

SAVED_SCOPE = "00000000-0000-4000-8000-000000000001"
SAVED = "act_my_chat_failed"
OPEN = Step("open_line", "Open the chat")
DRAFT = Step("draft_chat", "Draft a message to carry on", action_registry.DRAFTS["carry_on"])
PLAN = Step("start_prepare", "Plan the next step")
_STEP_OF = {"open_line": OPEN, "draft_chat": DRAFT, "start_prepare": PLAN}


def saved(name: str = SAVED, **changes: Any) -> ActionRecord:
    """A saved record that passes the checks: a failed chat, all three steps, by itself."""
    base = ActionRecord(
        name=name,
        when=When("chat", "failed", timedelta(minutes=30)),
        steps=(OPEN, DRAFT, PLAN),
        title="my chat whose turn failed",
        what="A chat's turn failed {wait} ago.",
        why="You saved this action from ideas you kept accepting.",
        kind="suggest",
        level_cap="badge",
        cooldown=timedelta(days=1),
        origin="saved",
        scope=SAVED_SCOPE,
        by_itself=True,
    )
    return replace(base, **changes)


def keep_registry(monkeypatch: pytest.MonkeyPatch) -> None:
    """Restore `REGISTRY` after the test, whatever `install` rebinds it to."""
    monkeypatch.setattr(action_registry, "REGISTRY", action_registry.REGISTRY)


def test_the_saved_vocabulary() -> None:
    assert action_registry.ORIGINS == ("built_in", "look", "saved")
    assert action_registry.SAVED_PREFIX == "act_my_"
    assert action_registry.SAVED_STEPS == ("open_line", "draft_chat", "start_prepare")
    assert action_registry.MAX_SAVED == 24
    assert (
        len(action_registry.BUILT_IN) + 1 + action_registry.MAX_SAVED <= action_registry.MAX_NAMES
    )


def test_the_copied_line_flags_equal_the_pictures() -> None:
    assert dict(action_registry.LINE_FLAGS) == dict(picture.FLAGS)
    assert list(action_registry.LINE_FLAGS) == list(picture.FLAGS)
    with pytest.raises(TypeError):
        action_registry.LINE_FLAGS["desk"] = ("open",)  # type: ignore[index]


def test_existing_records_take_the_new_fields_defaults() -> None:
    for one in action_registry.REGISTRY.values():
        assert (one.scope, one.by_itself) == (None, False)


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        pytest.param(SAVED, True, id="saved-name"),
        pytest.param("act_my_a", True, id="one-letter"),
        pytest.param("act_my_" + "a" * 25, True, id="32-characters"),
        pytest.param("act_my_" + "a" * 26, False, id="33-characters"),
        pytest.param("act_my_", False, id="prefix-only"),
        pytest.param("act_my", False, id="no-trailing-underscore"),
        pytest.param("act_myx_a", False, id="longer-first-word"),
        pytest.param("act_my_x1", False, id="digit"),
        pytest.param("act_my_Chat", False, id="upper-case"),
        pytest.param("act_my__a", False, id="double-underscore"),
        pytest.param(FIRST, False, id="built-in-action"),
        pytest.param(None, False, id="none"),
        pytest.param(5, False, id="number"),
    ],
)
def test_is_saved_name_checks_the_prefix_the_shape_and_the_bound(
    value: object, expected: bool
) -> None:
    assert action_registry.is_saved_name(value) is expected


def test_a_good_saved_record_passes_in_every_status() -> None:
    for status in ("active", "shadow", "retired"):
        one = saved(status=status)
        assert action_registry.registry((one,))[SAVED] is one


@pytest.mark.parametrize(
    "types",
    [
        pytest.param(types, id="-".join(types))
        for size in (1, 2, 3)
        for types in combinations(action_registry.SAVED_STEPS, size)
    ],
)
def test_every_ordered_step_set_passes(types: tuple[str, ...]) -> None:
    one = saved(steps=tuple(_STEP_OF[t] for t in types), by_itself="start_prepare" in types)
    assert action_registry.registry((one,))[SAVED] is one


def test_every_line_kind_and_flag_passes_without_a_draft() -> None:
    for kind, flags in picture.FLAGS.items():
        for flag in flags:
            one = saved(when=When(kind, flag, timedelta(minutes=30)), steps=(OPEN, PLAN))
            assert action_registry.registry((one,))[SAVED] is one


def test_the_level_cap_may_be_list_or_badge() -> None:
    for level in ("list", "badge"):
        assert action_registry.registry((saved(level_cap=level),))[SAVED].level_cap == level


@pytest.mark.parametrize(
    ("changes", "problem"),
    [
        pytest.param({"name": "act_chat_failed_again"}, "not start with act_my_", id="no-prefix"),
        pytest.param({"scope": None}, "scope is not", id="scope-none"),
        pytest.param({"scope": SAVED_SCOPE[:-1]}, "scope is not", id="scope-35"),
        pytest.param({"scope": SAVED_SCOPE + "1"}, "scope is not", id="scope-37"),
        pytest.param({"when": None}, "a saved record has no when", id="when-none"),
        pytest.param({"when": When("desk", "failed", ONE_HOUR)}, "when.kind", id="kind-other"),
        pytest.param(
            {"when": When("chat", "nearly_full", ONE_HOUR)}, "when.flag", id="flag-of-other-kind"
        ),
        pytest.param({"when": When("chat", "failed", -ONE_SECOND)}, "min_age", id="age-negative"),
        pytest.param({"steps": (), "by_itself": False}, "steps are not", id="steps-empty"),
        pytest.param({"steps": (OPEN, DRAFT, PLAN, OPEN)}, "steps are not", id="steps-four"),
        pytest.param(
            {"steps": (Step("open_chat", "Open the chat"),), "by_itself": False},
            "step type open_chat",
            id="type-open-chat",
        ),
        pytest.param(
            {"steps": (Step("start_run", "Run it"),), "by_itself": False},
            "step type start_run",
            id="type-start-run",
        ),
        pytest.param(
            {"steps": (OPEN, Step("open_note", "Open the note"))},
            "step type open_note",
            id="type-open-note",
        ),
        pytest.param({"steps": (OPEN, OPEN), "by_itself": False}, "order", id="repeated"),
        pytest.param({"steps": (PLAN, PLAN)}, "order", id="repeated-plan"),
        pytest.param({"steps": (PLAN, OPEN)}, "order", id="plan-before-open"),
        pytest.param({"steps": (DRAFT, OPEN), "by_itself": False}, "order", id="draft-first"),
        pytest.param({"steps": (OPEN, PLAN, DRAFT)}, "order", id="draft-last"),
        pytest.param(
            {"when": When("terminal", "failed", ONE_HOUR)}, "needs a chat line", id="draft-terminal"
        ),
        pytest.param(
            {"steps": (Step("draft_chat", "Draft"),), "by_itself": False},
            "not one of the drafts",
            id="draft-no-text",
        ),
        pytest.param(
            {"steps": (Step("draft_chat", "Draft", "Send this now."),), "by_itself": False},
            "not one of the drafts",
            id="draft-own-text",
        ),
        pytest.param(
            {
                "steps": (Step("draft_chat", "Draft", action_registry.DRAFTS["status"] + " "),),
                "by_itself": False,
            },
            "not one of the drafts",
            id="draft-near-text",
        ),
        pytest.param(
            {"steps": (Step("open_line", "Open", "hello"),), "by_itself": False},
            "takes no text",
            id="open-with-text",
        ),
        pytest.param(
            {"steps": (Step("start_prepare", "Plan", "hello"),)},
            "takes no text",
            id="plan-with-text",
        ),
        pytest.param({"steps": (Step("open_line", ""),)}, "label is not", id="label-empty"),
        pytest.param({"steps": (Step("open_line", "Open 2"),)}, "label holds", id="label-digit"),
        pytest.param(
            {"steps": (Step("open_line", "Ask jev"),)}, "label holds a banned", id="label-jev"
        ),
        pytest.param({"steps": (OPEN, DRAFT)}, "by_itself needs", id="by-itself-without-plan"),
        pytest.param({"level_cap": "nudge"}, "level_cap", id="cap-nudge"),
        pytest.param({"level_cap": "alert"}, "level_cap", id="cap-alert"),
        pytest.param({"level_cap": "silent"}, "level_cap", id="cap-silent"),
        pytest.param({"status": "paused"}, "status", id="status-other"),
        pytest.param({"what": "Failed 3 times."}, "what holds a digit", id="what-digit"),
        pytest.param({"kind": "alarm"}, "kind is not", id="kind-unknown"),
        pytest.param({"cooldown": timedelta(0)}, "cooldown", id="cooldown-zero"),
    ],
)
def test_a_bad_saved_record_is_refused(changes: dict[str, Any], problem: str) -> None:
    bad = saved(**changes)
    with pytest.raises(ValueError, match=f"^action {re.escape(bad.name)}: .*{re.escape(problem)}"):
        action_registry.registry((bad,))


@pytest.mark.parametrize(
    ("base", "changes", "problem"),
    [
        pytest.param(_FIRST, {"name": "act_my_chat"}, "may not start with act_my_", id="built-in"),
        pytest.param(_IDEA, {"name": "act_my_idea"}, "may not start with act_my_", id="look"),
        pytest.param(_FIRST, {"scope": SAVED_SCOPE}, "has a scope", id="built-in-scope"),
        pytest.param(_IDEA, {"scope": SAVED_SCOPE}, "has a scope", id="look-scope"),
        pytest.param(_FIRST, {"by_itself": True}, "has by_itself", id="built-in-by-itself"),
        pytest.param(_IDEA, {"by_itself": True}, "has by_itself", id="look-by-itself"),
        pytest.param(_FIRST, {"status": "shadow"}, "is never shadow", id="built-in-shadow"),
        pytest.param(_IDEA, {"status": "shadow"}, "is never shadow", id="look-shadow"),
        pytest.param(_FIRST, {"origin": "saved"}, "act_my_", id="built-in-as-saved"),
    ],
)
def test_built_in_and_look_records_keep_out_of_the_saved_fields(
    base: ActionRecord, changes: dict[str, Any], problem: str
) -> None:
    bad = replace(base, **changes)
    with pytest.raises(ValueError, match=f"^action {re.escape(bad.name)}: .*{re.escape(problem)}"):
        action_registry.registry((bad,))


def test_candidates_never_raise_a_saved_record(monkeypatch: pytest.MonkeyPatch) -> None:
    unopened = When("chat", "unopened", timedelta(0))
    active = saved(when=unopened, steps=(OPEN,), by_itself=False)
    shadow = saved("act_my_chat_shadow", when=unopened, steps=(OPEN,), by_itself=False)
    swap(monkeypatch, active, replace(shadow, status="shadow"), _FIRST)
    p = Picture(scope=SAVED_SCOPE, at=SINCE, chats=True, counts={}, lines=(line(),))
    found = action_registry.candidates(p, SAVED_SCOPE, SINCE + timedelta(days=3))
    assert [c.type for c in found] == [FIRST]


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        pytest.param(SAVED, True, id="unregistered-saved-name"),
        pytest.param("act_my_a", True, id="short-saved-name"),
        pytest.param("act_my_", False, id="prefix-only"),
        pytest.param("act_myx_a", False, id="other-prefix"),
        pytest.param("act_my_" + "a" * 26, False, id="too-long"),
    ],
)
def test_known_answers_for_a_saved_name_without_a_record(value: object, expected: bool) -> None:
    assert action_registry.record(SAVED) is None
    assert action_registry.known(value) is expected


def test_install_rebinds_the_registry_to_the_built_ins_the_look_and_the_saved(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    keep_registry(monkeypatch)
    before = action_registry.REGISTRY
    one = saved()
    action_registry.install((one,))
    after = action_registry.REGISTRY
    assert after is not before
    assert list(after) == [FIRST, STALLED, FAILED, NEARLY_FULL, LOOPING, IDEA, SAVED]
    assert list(before) == [FIRST, STALLED, FAILED, NEARLY_FULL, LOOPING, IDEA]
    assert action_registry.record(SAVED) is one
    assert action_registry.known(SAVED)
    with pytest.raises(TypeError):
        after["act_my_other"] = one  # type: ignore[index]
    action_registry.install(())
    assert list(action_registry.REGISTRY) == list(before)
    assert before == action_registry.REGISTRY
    assert action_registry.record(SAVED) is None


def test_install_takes_any_iterable_once(monkeypatch: pytest.MonkeyPatch) -> None:
    keep_registry(monkeypatch)
    action_registry.install(one for one in (saved(), saved("act_my_other", status="shadow")))
    assert list(action_registry.REGISTRY)[-2:] == [SAVED, "act_my_other"]


def test_install_takes_up_to_the_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    keep_registry(monkeypatch)
    letters = "abcdefghij"
    names = [f"act_my_{a}{b}" for a in letters for b in letters]
    action_registry.install(saved(n) for n in names[: action_registry.MAX_SAVED])
    assert len(action_registry.REGISTRY) == 6 + action_registry.MAX_SAVED
    before = action_registry.REGISTRY
    with pytest.raises(ValueError, match="more than 24 saved"):
        action_registry.install(saved(n) for n in names[: action_registry.MAX_SAVED + 1])
    assert action_registry.REGISTRY is before


@pytest.mark.parametrize(
    ("records", "problem"),
    [
        pytest.param((replace(_FIRST, name="act_other"),), "install takes saved", id="built-in"),
        pytest.param((replace(_IDEA, name="act_other_idea"),), "install takes saved", id="look"),
        pytest.param((saved(), _FIRST), "install takes saved", id="built-in-after-saved"),
        pytest.param((saved(scope=None),), "scope is not", id="bad-scope"),
        pytest.param((saved(steps=(OPEN, DRAFT)),), "by_itself needs", id="bad-by-itself"),
        pytest.param((saved(), saved()), "the name is repeated", id="repeated"),
        pytest.param((saved(title="a chat 2"),), "title holds a digit", id="bad-title"),
    ],
)
def test_install_raises_before_rebinding(
    monkeypatch: pytest.MonkeyPatch, records: tuple[ActionRecord, ...], problem: str
) -> None:
    keep_registry(monkeypatch)
    before = action_registry.REGISTRY
    with pytest.raises(ValueError, match=re.escape(problem)):
        action_registry.install(records)
    assert action_registry.REGISTRY is before
