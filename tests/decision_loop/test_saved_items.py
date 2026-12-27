"""A saved action's item (`templates._saved_item`) and where it comes from (`detectors.detect`).
Its words are the record's and its buttons are exactly the record's steps in order: open is the
picture line's own open action, draft is the record's own fixed draft text in that chat, plan is a
plan-only chat. Nothing the candidate's facts claim adds a button or changes the draft. A saved
name with no installed record shows no button at all. Every time is a parameter."""

from __future__ import annotations

from dataclasses import replace
from datetime import timedelta

import pytest

from tests.decision_loop.fakes import settings_values
from tests.decision_loop.test_engine import observation
from tests.decision_loop.test_saved_actions import (
    ALL,
    CHAT,
    FULL,
    NOW,
    SCOPE,
    STAMP,
    line,
    pic,
    record_for,
)
from viki_agent.decision_loop import action_registry, contracts, saved_actions, templates
from viki_agent.decision_loop.action_registry import DRAFTS, ActionRecord
from viki_agent.decision_loop.contracts import ActionSpec, Candidate, Outcome
from viki_agent.decision_loop.detectors import POLICY_WORK, detect
from viki_agent.decision_loop.picture import PictureLine
from viki_agent.decision_loop.saved_actions import Shape

FOLDER = "00000000-0000-4000-8000-0000000000f1"
NOTE = "notes/garden.md"
CALL = "00000000-0000-4000-8000-0000000000e9"
MARKER = "Marker 9e4a"
# Each line kind's own open action, as the picture builds one; a limit line has none.
OPENS: dict[str, ActionSpec | None] = {
    "chat": ActionSpec("open_chat", "Open chat", False, session_id=CHAT),
    "terminal": ActionSpec("open_code", "Open project", False, workspace_id=FOLDER),
    "pull": ActionSpec("open_code", "Open project", False, workspace_id=FOLDER),
    "worktree": ActionSpec("open_code", "Open project", False, workspace_id=FOLDER),
    "check": ActionSpec("open_code", "Open project", False, workspace_id=FOLDER),
    "card": ActionSpec("open_note", "Open note", False, workspace_id=SCOPE, ref=NOTE),
    "task": ActionSpec("open_note", "Open note", False, workspace_id=SCOPE, ref=NOTE),
    "limit": None,
}
GRANTS = {"prepare": "allowed", "run": "allowed"}


@pytest.fixture(autouse=True)
def restore_registry(request: pytest.FixtureRequest) -> None:
    """Every test may install saved records; the built-in and look records alone come back."""
    request.addfinalizer(lambda: action_registry.install(()))


def line_of(shape: Shape) -> PictureLine:
    key = CHAT if shape.kind == "chat" else f"{shape.kind}-1"
    return line(shape.kind, shape.flag, key=key, action=OPENS[shape.kind])


def matched(shape: Shape = FULL, **changes: object) -> tuple[ActionRecord, Candidate]:
    """Install the saved record of `shape` (row `changes` applied) and match its line."""
    record = record_for(shape, **changes)
    action_registry.install([record])
    (found,) = saved_actions.candidates(pic(line_of(shape)), SCOPE, NOW)
    return record, found


def outcome(name: str, work: str = "none") -> Outcome:
    return Outcome(
        level="badge",
        timing="now",
        defer_until=None,
        work=work,
        kind="suggest",
        reason=f"rules:{name}",
        terms={},
        blocked_by=(),
    )


def render(found: Candidate, **keywords: object) -> contracts.ItemBody:
    """`found` as an item, its plan offered as work when the record starts it by itself, as `cycle`
    decides it."""
    options: dict[str, object] = {"mission": None, "grants": GRANTS, **keywords}
    record = action_registry.record(found.type)
    work = "prepare" if record is not None and record.by_itself else "none"
    return templates.render(found, outcome(found.type, work), {}, **options)  # type: ignore[arg-type]


def expected(shape: Shape) -> list[ActionSpec]:
    """The buttons of `shape`, built here from the shape alone, the first one primary."""
    built: list[ActionSpec] = []
    for step in shape.steps:
        if step == "open":
            opened = OPENS[shape.kind]
            if opened is not None:
                built.append(opened)
        elif step == "draft":
            assert shape.draft is not None
            text = DRAFTS[shape.draft]
            built.append(
                ActionSpec("draft_chat", "Draft it in this chat", False, session_id=CHAT, text=text)
            )
        else:
            built.append(ActionSpec("start_prepare", "Prepare a plan", False))
    if built:
        built[0] = replace(built[0], primary=True)
    return built


@pytest.mark.parametrize(
    "shape", ALL, ids=[f"{s.kind}-{s.flag}-{'-'.join(s.steps)}-{s.draft}" for s in ALL]
)
def test_every_saved_shape_shows_exactly_its_records_buttons_in_order(shape: Shape) -> None:
    _, found = matched(shape)
    assert list(render(found).actions) == expected(shape)


@pytest.mark.parametrize("kind", sorted(OPENS), ids=sorted(OPENS))
def test_open_is_the_lines_own_open_action_for_each_kind(kind: str) -> None:
    flag = action_registry.LINE_FLAGS[kind][0]
    _, found = matched(Shape(kind, flag, ("open",), None))
    opened = OPENS[kind]
    assert list(render(found).actions) == (
        [] if opened is None else [replace(opened, primary=True)]
    )


def test_a_limit_line_shows_only_its_plan() -> None:
    _, found = matched(
        Shape("limit", action_registry.LINE_FLAGS["limit"][0], ("open", "plan"), None)
    )
    assert [one.type for one in render(found).actions] == ["start_prepare"]


@pytest.mark.parametrize("draft", sorted(DRAFTS), ids=sorted(DRAFTS))
def test_the_draft_is_the_records_own_fixed_text_into_the_chat(draft: str) -> None:
    _, found = matched(Shape("chat", "failed", ("draft",), draft))
    (only,) = render(found).actions
    assert only == ActionSpec(
        "draft_chat", "Draft it in this chat", True, session_id=CHAT, text=DRAFTS[draft]
    )


def test_facts_claiming_more_steps_or_another_draft_change_no_button() -> None:
    shape = Shape("chat", "failed", ("open", "draft"), "status")
    _, found = matched(shape)
    claims = [
        {"steps": ["open", "draft", "plan"], "draft": "carry_on"},
        {"steps": ["plan"], "draft": "handoff"},
        {"steps": [], "draft": None},
        {"steps": "open draft plan", "draft": MARKER},
    ]
    for claim in claims:
        hostile = replace(found, facts={**found.facts, **claim})
        assert list(render(hostile).actions) == expected(shape)
    missing = {key: value for key, value in found.facts.items() if key not in ("steps", "draft")}
    assert list(render(replace(found, facts=missing)).actions) == expected(shape)


def test_a_record_without_a_draft_shows_none_whatever_the_facts_say() -> None:
    shape = Shape("chat", "failed", ("open",), None)
    _, found = matched(shape)
    hostile = replace(found, facts={**found.facts, "steps": ["open", "draft"], "draft": "status"})
    assert list(render(hostile).actions) == expected(shape)


def test_a_call_adds_no_see_why() -> None:
    # A saved record may produce no button outside its three step types, open_context included.
    _, found = matched()
    assert list(render(found, call_id=CALL).actions) == expected(FULL)


def test_a_limit_record_with_only_open_shows_nothing_even_with_a_call() -> None:
    _, found = matched(Shape("limit", action_registry.LINE_FLAGS["limit"][0], ("open",), None))
    assert render(found).actions == ()
    assert render(found, call_id=CALL).actions == ()


@pytest.mark.parametrize(
    "grants",
    [{"prepare": "off", "run": "off"}, {"prepare": "ask"}, {}],
    ids=["off", "ask", "none"],
)
def test_grants_and_holds_change_no_button(grants: dict[str, str]) -> None:
    _, found = matched()
    for hold in (None, "limit", "quiet"):
        body = render(found, grants=grants, hold=hold)
        assert list(body.actions) == expected(FULL)


def test_a_plan_that_starts_by_itself_says_when_it_does_not() -> None:
    _, found = matched(by_itself=1)
    assert "starts by itself" in render(found).why
    asked = render(found, grants={"prepare": "ask", "run": "off"}).why
    assert "starts by itself" not in asked and "until you press a button" in asked
    # Under a hold the cycle shows the grant as "ask", and the plan starts once the hold ends.
    held = render(found, grants={"prepare": "ask", "run": "off"}, hold="quiet").why
    assert "starts by itself" in held and held.endswith(templates.HOLD_WHY["quiet"])
    # A vault whose policy keeps the plan from being work never starts it.
    kept = templates.render(found, outcome(found.type), {}, mission=None, grants=GRANTS).why
    assert "starts by itself" not in kept and "until you press a button" in kept
    _, asks = matched(by_itself=0)
    assert "starts by itself" not in render(asks).why


def test_the_words_are_the_records_with_the_wait_filled_and_no_evidence() -> None:
    record, found = matched(FULL, by_itself=1, state="on", turned_on_at=STAMP)
    body = render(replace(found, title=f"{MARKER} title"))
    wait = found.words["wait"]
    assert body.title == record.title == "My chat failed and not opened"
    assert (
        body.what
        == record.what.replace("{wait}", wait)
        == f"Chat failed and not opened, for {wait}."
    )
    assert body.why == record.why
    assert body.evidence == ()


def test_a_missing_wait_reads_a_while() -> None:
    _, found = matched()
    words = {key: value for key, value in found.words.items() if key != "wait"}
    assert render(replace(found, words=words)).what == "Chat failed and not opened, for a while."


def test_nothing_from_the_facts_reaches_the_body() -> None:
    _, found = matched()
    hostile = replace(
        found,
        facts={**found.facts, "note": MARKER, "cited": [MARKER], "sentence": MARKER},
        evidence=(contracts.Evidence(None, MARKER, True, None),),
    )
    body = render(hostile, call_id=CALL)
    texts = [body.title, body.what, body.why, *(one.label for one in body.evidence)]
    texts += [str(one.text) for one in body.actions] + [one.label for one in body.actions]
    assert all(MARKER not in text for text in texts)


def test_a_saved_name_with_no_record_shows_no_button() -> None:
    _, found = matched()
    action_registry.install(())
    assert action_registry.record(found.type) is None
    hostile = replace(found, title=f"{MARKER} title", facts={**found.facts, "note": MARKER})
    for call_id in (None, CALL):
        body = render(hostile, call_id=call_id)
        assert body.actions == ()
        assert body.title == f"{MARKER} title"
        assert body.what == templates._SAVED_UNKNOWN_WHAT
        assert MARKER not in body.what and MARKER not in body.why
        assert body.evidence == ()


def test_a_retired_record_still_renders_its_buttons() -> None:
    # Retired records match nothing; a stored item of one still reads in its own words.
    _, found = matched()
    action_registry.install([record_for(FULL, state="retired", retired_at=STAMP)])
    assert list(render(found).actions) == expected(FULL)


def chat_failed() -> PictureLine:
    return PictureLine(
        "chat", CHAT, "failed", "", NOW - timedelta(hours=2), "chat watch", OPENS["chat"]
    )


def test_detect_raises_saved_candidates_only_with_a_record_installed() -> None:
    settings = contracts.parse_settings(settings_values())
    bare = observation()
    seen = replace(bare, picture=pic(chat_failed(), scope=bare.scope))
    before = detect(seen, settings, (), NOW)
    assert not any(action_registry.is_saved_name(one.type) for one in before)

    record = record_for(FULL, scope=bare.scope)
    action_registry.install([record])
    after = detect(seen, settings, (), NOW)
    assert [one.type for one in after[: len(before)]] == [one.type for one in before]
    (saved,) = after[len(before) :]
    assert saved.type == record.name
    assert saved.facts["session"] == CHAT
    allowed = POLICY_WORK.get(bare.policy or "", ())
    assert saved.work_allowed == tuple(work for work in ("prepare",) if work in allowed)


def test_detect_raises_no_saved_candidate_for_another_scope() -> None:
    settings = contracts.parse_settings(settings_values())
    bare = observation()
    action_registry.install([record_for(FULL, scope=SCOPE)])
    assert bare.scope != SCOPE
    seen = replace(bare, picture=pic(chat_failed(), scope=bare.scope))
    assert not any(
        action_registry.is_saved_name(one.type) for one in detect(seen, settings, (), NOW)
    )
