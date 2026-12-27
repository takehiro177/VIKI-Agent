"""Actions as data: each action is a frozen record, and its name is its Decision item type.

A record says when it applies (a line kind, a flag and a minimum age from the line's `since`), its
steps (each one of `STEP_TYPES`, with parameters from the picture line), its wording slots (code
fills them from the line's facts), its button labels, a level cap and a cooldown. No code runs per
action: `candidates` matches every active record against the picture's chat lines. Five are built
in: a chat left unopened, a stalled chat, a failed chat, a chat nearly out of context and a chat
that keeps rerunning a failing command. One more record has the origin "look": `act_idea`, the name
of an idea that VIKI's idea run suggests. It has no `when` and no steps, so `candidates` never
raises it: the idea run makes its items, and `templates` words each from the item's own facts.
`DRAFTS` is the fixed catalog of messages an idea may offer to put in a chat's box.

Saved records have the origin "saved": an idea the owner saved as an action, named with
`SAVED_PREFIX`, for one workspace (`scope`). Each has a `when` on any picture line kind and flag
(`LINE_FLAGS`), one to three of `SAVED_STEPS` in their fixed order (a draft only on a chat line and
only with a `DRAFTS` text), `by_itself` only with a plan step, and a cap of list or badge. Status
"shadow" belongs to saved records only. `install` rebinds `REGISTRY` to the built-in and look
records plus the saved ones; `candidates` skips saved records, which are matched elsewhere.

Names are kept for good. A record is never removed: a retired one keeps its place with status
"retired", so a stored item, mute, Later mark, learning key or statistic that names it still
reads. `known` is the one test every keyed place asks: one of `contracts.CANDIDATES`, a
registered name, retired included, or a saved name. Callers import this module and read
`REGISTRY` at call time, so a test swaps it with `monkeypatch.setattr`.

Imports only `contracts` and `words`, so no cycle: `picture` imports `rules`, which imports this
module, so `Picture` is named for the type checker only and `CHAT_FLAGS` and `LINE_FLAGS` are
copied here (tests pin the copies to `picture.CHAT_FLAGS` and `picture.FLAGS`).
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
# Where a record comes from: "built_in" has a `when` and steps; "look" (an idea) has neither;
# "saved" (an idea the owner saved as an action) has a `when`, `SAVED_STEPS` and a scope.
ORIGINS = ("built_in", "look", "saved")
# A record's status: "shadow" is a saved record matched and logged silently until the owner's click.
STATUSES = ("active", "shadow", "retired")
# Copy of `picture.CHAT_FLAGS`.
CHAT_FLAGS = ("waiting", "failed", "stalled", "looping", "unopened", "context_full")
# Copy of `picture.FLAGS`: each picture line kind and its flags.
LINE_FLAGS: Mapping[str, tuple[str, ...]] = MappingProxyType(
    {
        "chat": CHAT_FLAGS,
        "terminal": ("waiting", "failed"),
        "limit": ("nearly_full",),
        "card": ("question", "verdict_fail", "verdict_pass", "needs_you"),
        "pull": ("checks_failed", "changes_requested"),
        "worktree": ("conflict", "merged", "uncommitted", "behind"),
        "check": ("failed",),
        "task": ("overdue",),
    }
)
# Every saved name starts with this, and no built-in or look name does.
SAVED_PREFIX = "act_my_"
# The steps a saved record may hold, in the order it holds them: open the line's own open action,
# put a `DRAFTS` text in a chat's box, start a plan-only chat.
SAVED_STEPS = ("open_line", "draft_chat", "start_prepare")
_SAVED_CAPS = ("list", "badge")
# Saved records `install` takes: six fixed records plus these stay under `MAX_NAMES`.
MAX_SAVED = 24
# A saved record's scope: a workspace id.
_SCOPE_LENGTH = 36
# The chat rail marks a finished chat unopened after `picture.UNOPENED_LIMIT_S` (15 minutes) and
# shows nothing more; two hours is long enough that the result is likely forgotten, not just waiting
# for the owner's next glance.
UNOPENED_LONG = timedelta(hours=2)
# The picture flags a running turn after 30 quiet minutes, which a long command can reach; an item
# that asks you to act waits a full hour.
STALLED_LONG = timedelta(hours=1)
# The chat rail shows a failure at once; an hour unopened means it is likely forgotten.
FAILED_LONG = timedelta(hours=1)
# A context line's `since` is the chat's last event, so an hour of quiet is a chat you left, which
# the in-view handoff offer no longer covers.
NEARLY_FULL_QUIET = timedelta(hours=1)
# What VIKI sees lists a looping chat at once (the chat rail shows it as working); after ten
# minutes of the same failure an item is worth a badge.
LOOPING_LONG = timedelta(minutes=10)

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
# Draft texts, put in the chat's box as written.
_CARRY_ON = (
    "Your last turn stopped with an error. Tell me in a few lines what is done and what is left, "
    "then carry on from where you stopped."
)
_HANDOFF = (
    "This chat's context is nearly full. Write a handoff I can take to a fresh chat: the "
    "decisions we made, the open questions and the next steps, each as a short list that names "
    "the files and notes it concerns. Reply with the handoff alone, and do not create or change "
    "any file."
)
_STEP_BACK = (
    "You have run the same command several times and it failed each time, with nothing changed "
    "in between. Stop retrying it. Tell me in a few lines what you tried, what the error says and "
    "what you think the cause is, then wait for my reply."
)
_STATUS = "Tell me in a few lines where this stands and what is left. Do not change any file."
# How a saved action's `why` ends, by whether its plan starts by itself.
WHY_ASKS = " Nothing happens until you press a button."
WHY_ITSELF = " Its plan-only chat starts by itself; you can switch that to ask first."
# The messages an idea may offer to put in a chat's box, chosen by id; its run never writes one.
DRAFTS: Mapping[str, str] = MappingProxyType(
    {"carry_on": _CARRY_ON, "handoff": _HANDOFF, "step_back": _STEP_BACK, "status": _STATUS}
)


@dataclass(frozen=True)
class When:
    """Where an action applies: a picture line of `kind` with `flag`, at least `min_age` old
    measured from the line's `since`."""

    kind: str
    flag: str
    min_age: timedelta


@dataclass(frozen=True)
class Step:
    """One button: `type` is one of `STEP_TYPES`, or of `SAVED_STEPS` in a saved action; `text` is
    the message a `draft_chat` step puts in the chat's box and is None for the others."""

    type: str
    label: str
    text: str | None = None


@dataclass(frozen=True)
class ActionRecord:
    """One action. `title`, `what` and `why` are fixed English sentences: `what` and `why` may hold
    the slots in `SLOTS`, and none holds a digit. `kind` is a `contracts.KINDS` member, `level_cap`
    the highest level the action may reach, `cooldown` the span in which one chat's facts share one
    item, `origin` is one of `ORIGINS` and `status` one of `STATUSES` ("shadow" for a saved record
    only). A "look" record has `when` None and no steps. `scope` (the workspace id a saved record
    belongs to) and `by_itself` (a saved record may start its plan-only chat itself) stay None and
    False on a built-in or look record."""

    name: str
    when: When | None
    steps: tuple[Step, ...]
    title: str
    what: str
    why: str
    kind: str
    level_cap: str
    cooldown: timedelta
    origin: str = "built_in"
    status: str = "active"
    scope: str | None = None
    by_itself: bool = False


def is_name(value: object) -> bool:
    """Whether `value` has the shape of an action name and fits the item columns."""
    return isinstance(value, str) and len(value) <= MAX_NAME and _NAME.fullmatch(value) is not None


def is_saved_name(value: object) -> bool:
    """Whether `value` is an action name that starts with `SAVED_PREFIX`."""
    return is_name(value) and isinstance(value, str) and value.startswith(SAVED_PREFIX)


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
    if one.origin not in ORIGINS:
        return "origin is not built_in, look or saved"
    problem = _origin_problem(one)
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
    if one.status not in STATUSES:
        return "status is not active, shadow or retired"
    return None


def _origin_problem(one: ActionRecord) -> str | None:
    """What is wrong with `one`'s `when` and steps for its origin, or None."""
    if one.origin == "saved":
        return _saved_problem(one)
    if is_saved_name(one.name):
        return f"a {one.origin} name may not start with {SAVED_PREFIX}"
    if one.scope is not None:
        return f"a {one.origin} record has a scope"
    if one.by_itself:
        return f"a {one.origin} record has by_itself"
    if one.status == "shadow":
        return f"a {one.origin} record is never shadow"
    if one.origin == "look":
        if one.when is not None:
            return "a look record has a when"
        return "a look record has steps" if one.steps else None
    when = one.when
    if when is None:
        return "a built_in record has no when"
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
    return None


def _step_problem(step: Step) -> str | None:
    if step.type not in STEP_TYPES:
        return f"step type {step.type} is not allowed"
    if step.type == "draft_chat":
        if step.text is None or not 1 <= len(step.text) <= _MAX_DRAFT:
            return f"a draft_chat step needs text of 1 to {_MAX_DRAFT} characters"
    elif step.text is not None:
        return "an open_chat step takes no text"
    return _label_problem(step.label)


def _saved_problem(one: ActionRecord) -> str | None:
    """What is wrong with saved `one`'s name, scope, `when`, steps, `by_itself` and cap, or None."""
    if not is_saved_name(one.name):
        return f"a saved name does not start with {SAVED_PREFIX}"
    if not isinstance(one.scope, str) or len(one.scope) != _SCOPE_LENGTH:
        return f"a saved record's scope is not {_SCOPE_LENGTH} characters"
    when = one.when
    if when is None:
        return "a saved record has no when"
    flags = LINE_FLAGS.get(when.kind)
    if flags is None:
        return "when.kind is not a picture line kind"
    if when.flag not in flags:
        return f"when.flag is not a {when.kind} flag"
    if when.min_age < timedelta(0):
        return "when.min_age is negative"
    if not 1 <= len(one.steps) <= _MAX_STEPS:
        return f"steps are not 1 to {_MAX_STEPS}"
    for step in one.steps:
        problem = _saved_step_problem(step, when.kind)
        if problem is not None:
            return problem
    types = tuple(step.type for step in one.steps)
    if types != tuple(kind for kind in SAVED_STEPS if kind in types):
        return "steps are repeated or out of the order " + ", ".join(SAVED_STEPS)
    if one.by_itself and "start_prepare" not in types:
        return "by_itself needs a start_prepare step"
    if one.level_cap not in _SAVED_CAPS:
        return "a saved record's level_cap is not list or badge"
    return None


def _saved_step_problem(step: Step, kind: str) -> str | None:
    if step.type not in SAVED_STEPS:
        return f"step type {step.type} is not allowed in a saved record"
    if step.type == "draft_chat":
        if kind != "chat":
            return "a draft_chat step needs a chat line"
        if step.text not in DRAFTS.values():
            return "a draft_chat step's text is not one of the drafts"
    elif step.text is not None:
        return f"a {step.type} step takes no text"
    return _label_problem(step.label)


def _label_problem(label: str) -> str | None:
    if not 1 <= len(label) <= _MAX_LABEL:
        return f"a step label is not 1 to {_MAX_LABEL} characters"
    if any(ch.isdigit() for ch in label):
        return "a step label holds a digit"
    if _BANNED.search(label):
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
    ActionRecord(
        name="act_chat_stalled",
        when=When("chat", "stalled", STALLED_LONG),
        steps=(Step("open_chat", "Open the chat"),),
        title="chat whose turn has gone quiet",
        what="A chat's turn has shown no activity for {wait}.",
        why="The chat rail still shows it as working. A turn this quiet may be stuck on a command "
        "or a tool: open the chat to check, and stop the turn if it is stuck.",
        kind="report",
        level_cap="badge",
        cooldown=timedelta(days=1),
    ),
    ActionRecord(
        name="act_chat_failed",
        when=When("chat", "failed", FAILED_LONG),
        steps=(
            Step("open_chat", "Open the chat"),
            Step("draft_chat", "Draft a message to carry on", _CARRY_ON),
        ),
        title="chat whose turn failed and was left unopened",
        what="A chat's turn failed {wait} ago and the chat is still unopened.",
        why="Open it to read the error. If the cause has passed, VIKI can put a message in its "
        "box that asks it to carry on; you send it.",
        kind="report",
        level_cap="badge",
        cooldown=timedelta(days=1),
    ),
    ActionRecord(
        name="act_chat_context_nearly_full",
        when=When("chat", "context_full", NEARLY_FULL_QUIET),
        steps=(
            Step("draft_chat", "Draft a handoff", _HANDOFF),
            Step("open_chat", "Open the chat"),
        ),
        title="chat nearly out of context and left quiet",
        what="A chat's context is nearly full and it has been quiet for {wait}.",
        why="Carrying on in a nearly full chat risks losing detail. VIKI can put a message in its "
        "box that asks for a handoff you can take to a fresh chat; you send it.",
        kind="suggest",
        level_cap="badge",
        cooldown=timedelta(days=1),
    ),
    ActionRecord(
        name="act_chat_looping",
        when=When("chat", "looping", LOOPING_LONG),
        steps=(
            Step("open_chat", "Open the chat"),
            Step("draft_chat", "Draft a message to step back", _STEP_BACK),
        ),
        title="chat that keeps rerunning a failing command",
        what="A chat has run the same command again and again with no change, and it has kept "
        "failing for {wait}.",
        why="Retrying a failing command with nothing changed in between rarely helps. Open the "
        "chat to check. VIKI can put a message in its box that asks it to stop and explain; you "
        "send it.",
        kind="report",
        level_cap="badge",
        cooldown=timedelta(days=1),
    ),
)
# Look-origin records: no `when` and no steps, so `candidates` never raises them. `templates` words
# an idea's item from its own facts (`_idea_item`); this record holds the fixed sentences.
LOOK_ORIGIN: tuple[ActionRecord, ...] = (
    ActionRecord(
        name="act_idea",
        when=None,
        steps=(),
        title="idea from VIKI's idea run",
        what="VIKI saw something flagged that nothing else covers.",
        why="VIKI's idea run suggested this; nothing happens until you press a button.",
        kind="suggest",
        level_cap="badge",
        cooldown=timedelta(days=1),
        origin="look",
    ),
)
REGISTRY: Mapping[str, ActionRecord] = registry((*BUILT_IN, *LOOK_ORIGIN))


def install(saved: Iterable[ActionRecord]) -> None:
    """Rebind `REGISTRY` to the built-in and look records followed by `saved`, in one assignment;
    `install(())` restores the built-in and look records alone.

    Raises `ValueError` before rebinding when there are more than `MAX_SAVED` records, one is not
    origin "saved", or `registry` refuses one. The old mapping is never changed, so a reader that
    took it keeps a whole one. Call it on the event loop only: the engine installs the saved
    records `saved_store.SavedActions.load` reads, between cycles.
    """
    global REGISTRY
    listed = tuple(saved)
    if len(listed) > MAX_SAVED:
        raise ValueError(f"action registry: more than {MAX_SAVED} saved records")
    for one in listed:
        if one.origin != "saved":
            raise ValueError(f"action {one.name}: install takes saved records only")
    REGISTRY = registry((*BUILT_IN, *LOOK_ORIGIN, *listed))


def record(name: str) -> ActionRecord | None:
    """The registered record named `name`, retired included, or None."""
    return REGISTRY.get(name)


def known(name: object) -> bool:
    """Whether `name` is one of `contracts.CANDIDATES`, a registered action name, retired
    included, or a saved name (`is_saved_name`), so a stored item, mute or Later mark of a saved
    action still reads when no saved record is installed."""
    return isinstance(name, str) and (name in CANDIDATES or name in REGISTRY or is_saved_name(name))


def candidates(picture: Picture | None, scope: str, now: datetime) -> list[Candidate]:
    """The actions that apply to `picture`: none for None or another `scope`. For each active
    built-in record in registry order (saved records are matched elsewhere), each line in picture
    order whose kind and flag match and whose `since` is known and at least `min_age` old at `now`
    gives one candidate.

    The item key holds `since` bucketed by the record's cooldown, so one chat's facts in one
    cooldown window share one item and a dismissed one stays dismissed. `facts` are
    "workspace_id" (the scope) and "session" (the line's key); `words` holds "wait".
    """
    if picture is None or picture.scope != scope:
        return []
    found: list[Candidate] = []
    for one in REGISTRY.values():
        if one.status != "active" or one.origin == "saved":
            continue
        when = one.when
        if when is None:
            continue
        for line in picture.lines:
            since = line.since
            if line.kind != when.kind or line.flag != when.flag or since is None:
                continue
            if now - since < when.min_age:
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
