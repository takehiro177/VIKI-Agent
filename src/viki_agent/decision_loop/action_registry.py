"""Actions as data: each action is a frozen record, and its name is its Decision item type.

A record says when it applies (a line kind, a flag and a minimum age from the line's `since`), its
steps (each one of `STEP_TYPES`, with parameters from the picture line), its wording slots (code
fills them from the line's facts), its button labels, a level cap and a cooldown. No code runs per
action: `candidates` matches every active record against the picture's chat lines.

Names are kept for good. A record is never removed: a retired one keeps its place with status
"retired", so a stored item, mute, Later mark, learning key or statistic that names it still
reads. `known` is the one test every keyed place asks: one of `contracts.CANDIDATES` or a
registered name, retired included. Callers import this module and read `REGISTRY` at call time, so
a test swaps it with `monkeypatch.setattr`.

Imports only `contracts` and `words`, so no cycle: `picture` imports `rules`, which imports this
module, so `Picture` is named for the type checker only and `CHAT_FLAGS` is copied here (a test
pins the copy to `picture.CHAT_FLAGS`).
"""

from __future__ import annotations

import re
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta
from types import MappingProxyType
from typing import TYPE_CHECKING

from viki_agent.decision_loop import words
from viki_agent.decision_loop.contracts import CANDIDATES, KINDS, LEVELS, Candidate, item_key

if TYPE_CHECKING:
    from viki_agent.decision_loop.picture import Picture

# An action name: `act_` and lower-case words joined by single underscores.
NAME_SHAPE = "act_[a-z]+(?:_[a-z]+)*"
# The item columns' bound on a candidate type.
MAX_NAME = 32
# Registered names, retired included.
MAX_NAMES = 64
# Learned action topics a snapshot keeps: 2,721 bytes plus 102 each stays under 8,192.
MAX_ACTION_TOPICS = 32
# The wording slots a record may use: `{wait}` is filled with `words.wait_words`.
SLOTS = ("wait",)
# The steps an action may take; any other `contracts.ACTIONS` type fails closed.
STEP_TYPES = ("open_chat", "draft_chat")
# Copy of `picture.CHAT_FLAGS`.
CHAT_FLAGS = ("waiting", "failed", "stalled", "unopened", "context_full")
# The chat rail marks a finished chat unopened after `picture.UNOPENED_LIMIT_S` (15 minutes) and
# shows nothing more; two hours is long enough that the result is likely forgotten, not just waiting
# for the owner's next glance.
UNOPENED_LONG = timedelta(hours=2)

_MAX_STEPS = 3
_MAX_LABEL = 120
_MAX_TEXT = 300
_MAX_DRAFT = 4000
_NAME = re.compile(NAME_SHAPE)
_SLOT = re.compile(r"\{([^{}]*)\}")
# Words a record's wording may not hold: the engine's old names and the former Kanban name, which is
# matched as a whole word (so "keyboard" passes) and assembled here because the legacy-name guard
# bans the literal in every file.
_BANNED = re.compile(r"jev|decision engine|\b" + "bo" + "ard\\b", re.IGNORECASE)


@dataclass(frozen=True)
class When:
    """Where an action applies: a picture line of `kind` with `flag`, at least `min_age` old
    measured from the line's `since`."""

    kind: str
    flag: str
    min_age: timedelta


@dataclass(frozen=True)
class Step:
    """One button: `type` is one of `STEP_TYPES`; `text` is the message a `draft_chat` step puts
    in the chat's box and is None for `open_chat`."""

    type: str
    label: str
    text: str | None = None


@dataclass(frozen=True)
class ActionRecord:
    """One action. `title`, `what` and `why` are fixed English sentences: `what` and `why` may hold
    the slots in `SLOTS`, and none holds a digit. `kind` is a `contracts.KINDS` member, `level_cap`
    the highest level the action may reach, `cooldown` the span in which one chat's facts share one
    item, `origin` is "built_in" and `status` "active" or "retired"."""

    name: str
    when: When
    steps: tuple[Step, ...]
    title: str
    what: str
    why: str
    kind: str
    level_cap: str
    cooldown: timedelta
    origin: str = "built_in"
    status: str = "active"


def is_name(value: object) -> bool:
    """Whether `value` has the shape of an action name and fits the item columns."""
    return isinstance(value, str) and len(value) <= MAX_NAME and _NAME.fullmatch(value) is not None


def registry(records: Iterable[ActionRecord]) -> Mapping[str, ActionRecord]:
    """The records by name, read-only and in the order given.

    Raises `ValueError("action <name>: <problem>")` for the first bad record, so a bad record
    stops the app at import rather than reaching a card.
    """
    listed = tuple(records)
    if len(listed) > MAX_NAMES:
        raise ValueError(f"action registry: more than {MAX_NAMES} records")
    by_name: dict[str, ActionRecord] = {}
    for one in listed:
        problem = _problem(one, by_name)
        if problem is not None:
            raise ValueError(f"action {one.name}: {problem}")
        by_name[one.name] = one
    return MappingProxyType(by_name)


def _problem(one: ActionRecord, seen: Mapping[str, ActionRecord]) -> str | None:
    """What is wrong with `one`, or None."""
    if not is_name(one.name):
        return "the name is not act_ and lower-case words, 32 characters at most"
    if one.name in CANDIDATES:
        return "the name is a built-in type"
    if one.name in seen:
        return "the name is repeated"
    when = one.when
    if when.kind != "chat":
        return "when.kind is not chat"
    if when.flag not in CHAT_FLAGS:
        return "when.flag is not a chat flag"
    if when.min_age < timedelta(0):
        return "when.min_age is negative"
    if not 1 <= len(one.steps) <= _MAX_STEPS:
        return f"steps are not 1 to {_MAX_STEPS}"
    for step in one.steps:
        problem = _step_problem(step)
        if problem is not None:
            return problem
    for field_name, value in (("title", one.title), ("what", one.what), ("why", one.why)):
        if not 1 <= len(value) <= _MAX_TEXT:
            return f"{field_name} is not 1 to {_MAX_TEXT} characters"
        if any(ch.isdigit() for ch in value):
            return f"{field_name} holds a digit"
        if _BANNED.search(value):
            return f"{field_name} holds a banned word"
    for value in (one.what, one.why):
        problem = _slot_problem(value)
        if problem is not None:
            return problem
    if one.kind not in KINDS:
        return "kind is not a kind"
    if one.level_cap not in LEVELS or one.level_cap == "silent":
        return "level_cap is not a level above silent"
    if one.cooldown <= timedelta(0):
        return "cooldown is not positive"
    if one.origin != "built_in":
        return "origin is not built_in"
    if one.status not in ("active", "retired"):
        return "status is not active or retired"
    return None


def _step_problem(step: Step) -> str | None:
    if step.type not in STEP_TYPES:
        return f"step type {step.type} is not allowed"
    if step.type == "draft_chat":
        if step.text is None or not 1 <= len(step.text) <= _MAX_DRAFT:
            return f"a draft_chat step needs text of 1 to {_MAX_DRAFT} characters"
    elif step.text is not None:
        return "an open_chat step takes no text"
    if not 1 <= len(step.label) <= _MAX_LABEL:
        return f"a step label is not 1 to {_MAX_LABEL} characters"
    if any(ch.isdigit() for ch in step.label):
        return "a step label holds a digit"
    if _BANNED.search(step.label):
        return "a step label holds a banned word"
    return None


def _slot_problem(text: str) -> str | None:
    for slot in _SLOT.findall(text):
        if slot not in SLOTS:
            return f"the slot {{{slot}}} is not one of {', '.join(SLOTS)}"
    if "{" in _SLOT.sub("", text) or "}" in _SLOT.sub("", text):
        return "a stray brace"
    return None


BUILT_IN: tuple[ActionRecord, ...] = (
    ActionRecord(
        name="act_chat_left_unopened",
        when=When("chat", "unopened", UNOPENED_LONG),
        steps=(Step("open_chat", "Open the chat"),),
        title="chat that finished and was left unopened",
        what="A chat finished {wait} ago and is still unopened.",
        why="Finished work left unopened this long is easy to forget; open it while the "
        "context is fresh.",
        kind="ready",
        level_cap="badge",
        cooldown=timedelta(days=1),
    ),
)
REGISTRY: Mapping[str, ActionRecord] = registry(BUILT_IN)


def record(name: str) -> ActionRecord | None:
    """The registered record named `name`, retired included, or None."""
    return REGISTRY.get(name)


def known(name: object) -> bool:
    """Whether `name` is one of `contracts.CANDIDATES` or a registered action name, retired
    included."""
    return isinstance(name, str) and (name in CANDIDATES or name in REGISTRY)


def candidates(picture: Picture | None, scope: str, now: datetime) -> list[Candidate]:
    """The actions that apply to `picture`: none for None or another `scope`. For each active
    record in registry order, each line in picture order whose kind and flag match and whose
    `since` is known and at least `min_age` old at `now` gives one candidate.

    The item key holds `since` bucketed by the record's cooldown, so one chat's facts in one
    cooldown window share one item and a dismissed one stays dismissed. `facts` are
    "workspace_id" (the scope) and "session" (the line's key); `words` holds "wait".
    """
    if picture is None or picture.scope != scope:
        return []
    found: list[Candidate] = []
    for one in REGISTRY.values():
        if one.status != "active":
            continue
        for line in picture.lines:
            since = line.since
            if line.kind != one.when.kind or line.flag != one.when.flag or since is None:
                continue
            if now - since < one.when.min_age:
                continue
            window = str(int(since.timestamp() // one.cooldown.total_seconds()))
            found.append(
                Candidate(
                    item_key=item_key(one.name, line.key, window),
                    type=one.name,
                    title=one.title,
                    facts={"workspace_id": scope, "session": line.key},
                    words={"wait": words.wait_words(since, now)},
                    evidence=(),
                    related_chat=None,
                    related_ref=None,
                    deadline=None,
                    shown_elsewhere=(),
                    rules_evidence={},
                    origin_session=None,
                    work_allowed=(),
                )
            )
    return found
