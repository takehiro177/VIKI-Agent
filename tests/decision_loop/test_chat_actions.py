"""The four chat actions after the first (stalled, failed, context nearly full, looping) through
the registry's matcher, the picture that builds their lines and the wording that renders them. Each
is raised at its limit (an hour, ten minutes for looping) and not one second before; it reads only
its own flag, kind, scope and known `since`; and its body holds no digit and no banned word. The
limits are written as numbers here on purpose: a changed constant must break a test. Every time is
a parameter, fixed or injected."""

from __future__ import annotations

import json
from dataclasses import fields, replace
from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from tests.decision_loop.test_chat_watch import TURN, Clock, _strings, fail, fails
from tests.decision_loop.test_picture import MONO, WALL, chat, pic
from viki_agent.decision_loop import action_registry, contracts, templates, wire
from viki_agent.decision_loop.chat_watch import ChatWatch
from viki_agent.decision_loop.contracts import Outcome
from viki_agent.decision_loop.picture import Picture, PictureLine

SCOPE = "ws-vault"
SINCE = datetime(2026, 12, 9, 1, 0, tzinfo=UTC)
ONE_HOUR = timedelta(hours=1)
ONE_SECOND = timedelta(seconds=1)
STALLED = "act_chat_stalled"
FAILED = "act_chat_failed"
NEARLY_FULL = "act_chat_context_nearly_full"
LOOPING = "act_chat_looping"
# The former Kanban name is assembled: the legacy-name guard bans the literal in every file.
BANNED = ("jev", "decision engine", "bo" + "ard")

ACTIONS = [
    pytest.param(STALLED, "stalled", id="stalled"),
    pytest.param(FAILED, "failed", id="failed"),
    pytest.param(NEARLY_FULL, "context_full", id="nearly-full"),
    pytest.param(LOOPING, "looping", id="looping"),
]
LIMITS = {
    STALLED: ONE_HOUR,
    FAILED: ONE_HOUR,
    NEARLY_FULL: ONE_HOUR,
    LOOPING: timedelta(minutes=10),
}


def line(key: str = "c1", flag: str = "stalled", **changes: Any) -> PictureLine:
    base = PictureLine(
        kind="chat",
        key=key,
        flag=flag,
        title="",
        since=SINCE,
        source="chat watch",
        action=None,
    )
    return replace(base, **changes)


def view(*lines: PictureLine, scope: str = SCOPE) -> Picture:
    return Picture(scope=scope, at=SINCE, chats=True, counts={}, lines=lines)


def raised(name: str, picture: Picture | None, now: datetime) -> list[str]:
    """The keys of the chats `name` is raised for."""
    found = action_registry.candidates(picture, SCOPE, now)
    return [str(one.facts["session"]) for one in found if one.type == name]


# ---- AC-2: the limit --------------------------------------------------------------------------


@pytest.mark.parametrize(("name", "flag"), ACTIONS)
def test_an_action_is_raised_at_its_limit_and_not_one_second_before(name: str, flag: str) -> None:
    p = view(line(flag=flag))
    limit = LIMITS[name]
    assert raised(name, p, SINCE) == []
    assert raised(name, p, SINCE + limit - ONE_SECOND) == []
    assert raised(name, p, SINCE + limit) == ["c1"]
    assert raised(name, p, SINCE + ONE_HOUR * 5) == ["c1"]
    assert raised(name, p, SINCE + timedelta(days=3)) == ["c1"]


# ---- AC-3: since as the picture builds it -----------------------------------------------------

_STALLED_QUIET = 2000.0
_FAILED_AGO = 60.0
_FULL_QUIET = 100.0


_LOOPING_AGO = 111.0


def _looping_chat() -> Any:
    """A chat the real watch folded: four failures of one command, the fourth `_LOOPING_AGO`
    seconds before `MONO`."""
    clock = Clock(MONO - _LOOPING_AGO - 9)
    watch = ChatWatch(monotonic=clock)
    for event in (TURN, *fails(4)):
        clock.now += 1
        watch.observe("c1", False, event)
    clock.now = MONO
    (facts,) = watch.snapshot()
    assert facts.looping_since == MONO - _LOOPING_AGO
    return facts


def _stalled_chat() -> Any:
    return chat(state="working", turn_since=MONO - 4000, last_event=MONO - _STALLED_QUIET)


def _failed_chat() -> Any:
    return chat(state="failed", turn_result="error", turn_ended=MONO - _FAILED_AGO)


def _full_chat() -> Any:
    # Opened since its turn ended, else it would read unopened first.
    return chat(
        state="done",
        turn_result="success",
        turn_ended=MONO - 500,
        last_event=MONO - _FULL_QUIET,
        context_percent=85,
    )


@pytest.mark.parametrize(
    ("name", "facts", "opened", "ago"),
    [
        pytest.param(STALLED, _stalled_chat(), {}, _STALLED_QUIET, id="stalled-last-event"),
        pytest.param(FAILED, _failed_chat(), {}, _FAILED_AGO, id="failed-turn-ended"),
        pytest.param(
            NEARLY_FULL, _full_chat(), {"c1": MONO - 400}, _FULL_QUIET, id="nearly-full-last-event"
        ),
        pytest.param(LOOPING, _looping_chat(), {}, _LOOPING_AGO, id="looping-fourth-failure"),
    ],
)
def test_the_action_follows_the_since_the_picture_builds(
    name: str, facts: Any, opened: dict[str, float], ago: float
) -> None:
    p = pic((facts,), opened=opened)
    (made,) = p.lines
    since = WALL - timedelta(seconds=ago)
    assert made.since == since
    when = action_registry.REGISTRY[name].when
    assert when is not None  # a built-in action always has one; only a look record has none
    assert made.flag == when.flag
    assert raised(name, p, since + LIMITS[name] - ONE_SECOND) == []
    assert raised(name, p, since + LIMITS[name]) == ["c1"]


def test_a_failed_chat_opened_since_its_end_gives_no_action() -> None:
    p = pic((_failed_chat(),), opened={"c1": MONO - _FAILED_AGO})
    assert p.lines == ()
    assert raised(FAILED, p, WALL + timedelta(days=3)) == []


# ---- AC-4: only its own flag, kind, scope and known since ------------------------------------


@pytest.mark.parametrize(("name", "flag"), ACTIONS)
def test_an_action_ignores_other_flags_kinds_scopes_and_unknown_since(name: str, flag: str) -> None:
    late = SINCE + timedelta(days=3)
    for other in action_registry.CHAT_FLAGS:
        if other != flag:
            assert raised(name, view(line(flag=other)), late) == []
    assert raised(name, view(line(flag=flag, kind="terminal")), late) == []
    assert raised(name, view(line(flag=flag, since=None)), late) == []
    assert raised(name, view(line(flag=flag), scope="ws-other"), late) == []
    assert raised(name, None, late) == []
    assert raised(name, view(), late) == []


@pytest.mark.parametrize(("name", "flag"), ACTIONS)
def test_one_chat_per_key_and_the_order_is_the_pictures(name: str, flag: str) -> None:
    late = SINCE + timedelta(days=3)
    p = view(line("c2", flag), line("c1", flag))
    assert raised(name, p, late) == ["c2", "c1"]
    keys = [one.item_key for one in action_registry.candidates(p, SCOPE, late)]
    assert len(set(keys)) == 2


# ---- AC-5: the rendered body ------------------------------------------------------------------


def _outcome(name: str) -> Outcome:
    return Outcome(
        level="list",
        timing="now",
        defer_until=None,
        work="none",
        kind=action_registry.REGISTRY[name].kind,
        reason=f"rules:{name}",
        terms={},
        blocked_by=(),
    )


def _render(name: str, flag: str, wait: timedelta) -> contracts.ItemBody:
    p = view(line("chat-1", flag))
    (found,) = [
        one for one in action_registry.candidates(p, SCOPE, SINCE + wait) if one.type == name
    ]
    return templates.render(
        found, _outcome(name), {}, mission=None, grants={"prepare": "allowed"}, call_id=None
    )


@pytest.mark.parametrize(
    ("wait", "words"),
    [
        pytest.param(timedelta(hours=1), "about an hour", id="one-hour"),
        pytest.param(timedelta(hours=2), "over an hour", id="two-hours"),
        pytest.param(timedelta(hours=4), "hours", id="four-hours"),
        pytest.param(timedelta(days=2), "over a day", id="two-days"),
    ],
)
@pytest.mark.parametrize(("name", "flag"), ACTIONS)
def test_the_body_has_no_digit_or_banned_word_and_reads_with_each_wait(
    name: str, flag: str, wait: timedelta, words: str
) -> None:
    body = _render(name, flag, wait)
    record = action_registry.REGISTRY[name]
    labels = [a.label for a in body.actions]
    text = " ".join([body.title, body.what, body.why, *labels])
    assert not any(ch.isdigit() for ch in text)
    assert not any(word in text.lower() for word in BANNED)
    assert "{" not in text
    assert body.title == record.title
    assert words in body.what


@pytest.mark.parametrize(("name", "flag"), ACTIONS)
def test_the_buttons_are_the_steps_in_order_and_the_first_is_primary(name: str, flag: str) -> None:
    body = _render(name, flag, ONE_HOUR)
    steps = action_registry.REGISTRY[name].steps
    assert [(a.type, a.label, a.text) for a in body.actions] == [
        (s.type, s.label, s.text) for s in steps
    ]
    assert [a.primary for a in body.actions] == [True] + [False] * (len(steps) - 1)
    assert {a.session_id for a in body.actions} == {"chat-1"}


def test_the_failed_action_offers_open_then_a_carry_on_draft() -> None:
    body = _render(FAILED, "failed", ONE_HOUR)
    assert [(a.type, a.label) for a in body.actions] == [
        ("open_chat", "Open the chat"),
        ("draft_chat", "Draft a message to carry on"),
    ]


def test_the_context_action_offers_the_handoff_draft_first_and_it_is_the_one_in_templates() -> None:
    assert action_registry._HANDOFF == templates._HANDOFF_DRAFT
    body = _render(NEARLY_FULL, "context_full", ONE_HOUR)
    assert [(a.type, a.label, a.text) for a in body.actions] == [
        ("draft_chat", "Draft a handoff", templates._HANDOFF_DRAFT),
        ("open_chat", "Open the chat", None),
    ]


def test_the_stalled_action_only_opens_the_chat() -> None:
    body = _render(STALLED, "stalled", ONE_HOUR)
    assert [(a.type, a.label) for a in body.actions] == [("open_chat", "Open the chat")]


def test_the_looping_action_offers_open_then_the_step_back_draft() -> None:
    body = _render(LOOPING, "looping", LIMITS[LOOPING])
    assert [(a.type, a.label, a.text) for a in body.actions] == [
        ("open_chat", "Open the chat", None),
        ("draft_chat", "Draft a message to step back", action_registry._STEP_BACK),
    ]
    assert body.title == "chat that keeps rerunning a failing command"


def test_no_command_text_reaches_the_picture_the_wire_or_the_item() -> None:
    marker = "marker-q7z"
    row: dict[str, Any] = {"head": marker, "rest": f"--{marker} x"}
    clock = Clock(MONO - _LOOPING_AGO - 9)
    watch = ChatWatch(monotonic=clock)
    for event in (TURN, *fails(4, **row), fail(9, **row)[0]):  # the last awaits its result
        clock.now += 1
        watch.observe("c1", False, event)
    clock.now = MONO
    record = watch._chats["c1"]
    held = [s for f in fields(record) for s in _strings(getattr(record, f.name))]
    assert held  # the walk reaches the record's text, such as an awaited call's id
    assert not [s for s in held if marker in s]
    facts = watch.snapshot()
    assert marker not in repr(facts)
    p = pic(facts)
    (made,) = p.lines
    assert made.flag == "looping"
    assert marker not in repr(p.lines)
    sent = wire._picture_line(made)
    assert sent is not None
    assert marker not in json.dumps(sent)
    now = WALL + LIMITS[LOOPING]
    found = [one for one in action_registry.candidates(p, SCOPE, now) if one.type == LOOPING]
    assert [one.facts["session"] for one in found] == ["c1"]
    assert marker not in repr(found)
    body = templates.render(
        found[0], _outcome(LOOPING), {}, mission=None, grants={"prepare": "allowed"}, call_id=None
    )
    assert marker not in repr(body)
