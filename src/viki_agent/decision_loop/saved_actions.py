"""Saved actions, the pure part: an idea's shape, the saved record a table row stands for, the name
it gets, and the items it matches.

A saved action is an idea the owner kept accepting. It is built from four code facts only: the
picture line's kind, its flag, its buttons (any of open, draft and plan, in that order) and, for a
chat's draft, the id of one of the four fixed `action_registry.DRAFTS`. `ideas.idea_candidates`
writes those four into each idea candidate's `rules_evidence`, and `shape_of` reads them back
strictly. Nothing the idea run wrote, its note included, becomes a condition, a step, a word or a
draft: the record's words come from `ideas.KIND_WORDS` and `ideas.FLAG_WORDS` and fixed sentences.

`record_of` rebuilds a record from a `SavedRow` and answers None for any row the record's own
checks (`action_registry.registry`) would refuse. `candidates` matches the installed saved records
against the picture. Pure: no I/O and no clock read; every time is a parameter.
"""

from __future__ import annotations

import json
import string
from collections.abc import Collection, Mapping
from dataclasses import dataclass
from datetime import datetime, timedelta

from viki_agent.decision_loop import action_registry, ideas, words
from viki_agent.decision_loop.action_registry import ActionRecord, Step, When
from viki_agent.decision_loop.contracts import Candidate, item_key, sha256_hex
from viki_agent.decision_loop.picture import Picture

# A new saved action is matched and logged silently for a week before the owner may turn it on.
SHADOW_DAYS = 7
# An idea of one shape is offered for saving after this many accepts ...
SAVE_ACCEPTS = 3
# ... on at least this many days ...
SAVE_DAYS = 2
# ... within this window: older accepts say little about what the owner wants now.
SAVE_WINDOW = timedelta(days=30)
# One item a day per thing, as every other action: a dismissed one stays dismissed.
COOLDOWN = timedelta(days=1)
# A saved action never rises above a badge: the owner's own pick has no right to interrupt.
LEVEL_CAP = "badge"
# Shadow candidates one pass may make, so a week of silent matching stays small.
MAX_SHADOW = 16

_KEYS = frozenset(("kind", "flag", "steps", "draft"))
# A shape's step words and the record step each one becomes.
_STEP_TYPES = {"open": "open_line", "draft": "draft_chat", "plan": "start_prepare"}
_STEP_WORDS = {step_type: word for word, step_type in _STEP_TYPES.items()}
# The idea card's button labels (`templates.ACTION_LABELS`; this module cannot import `templates`,
# which will word saved items). The open label is the line kind's own open action's.
_OPEN_LABELS = {
    "chat": "Open chat",
    "terminal": "Open in Code",
    "pull": "Open in Code",
    "worktree": "Open in Code",
    "check": "Open in Code",
    "card": "Open note",
    "task": "Open note",
}
_OPEN_PLAIN = "Open it"
_DRAFT_LABEL = "Draft it in this chat"
_PLAN_LABEL = "Prepare a plan"
_WHY = "You saved this from ideas you kept accepting. VIKI raises it again for the same thing."
_WHY_ASKS = " Nothing happens until you press a button."
_WHY_ITSELF = " Its plan-only chat starts by itself; you can switch that to ask first."
_STATUS_OF_STATE = {"shadow": "shadow", "on": "active", "retired": "retired"}
_MAX_REVISION = 1_000_000


@dataclass(frozen=True)
class Shape:
    """What makes two accepted ideas the same: the picture line's `kind` and `flag`, the idea's
    `steps` (words of `ideas.STEPS`, in that order, none twice) and its `draft` (an
    `action_registry.DRAFTS` id with a draft step on a chat line, else None)."""

    kind: str
    flag: str
    steps: tuple[str, ...]
    draft: str | None


@dataclass(frozen=True)
class SavedRow:
    """One row of the saved-actions table, column for column. `by_itself` and `revision` are
    integers, `state` is shadow, on or retired, and the stamps are text; only codes are stored,
    never text a person or a model wrote."""

    name: str
    scope: str
    proposal_id: str
    shape: str
    line_kind: str
    flag: str
    steps: str
    draft: str | None
    state: str
    by_itself: int
    created_at: str
    shadow_until: str
    updated_at: str
    turned_on_at: str | None
    retired_at: str | None
    revision: int


def shape_of(evidence: object) -> Shape | None:
    """The shape in `evidence`, or None.

    `evidence` is a mapping with exactly the keys kind, flag, steps and draft, as
    `ideas.idea_candidates` writes them: `kind` and `flag` a pair of `action_registry.LINE_FLAGS`;
    `steps` text of one or more of open, draft and plan, in that order, none twice, joined by
    single spaces; `draft` a `DRAFTS` id when "draft" is a step (which needs a chat line), else
    None. Anything else, any wrong type included, answers None."""
    if not isinstance(evidence, Mapping) or set(evidence) != _KEYS:
        return None
    kind, flag, text, draft = (evidence[key] for key in ("kind", "flag", "steps", "draft"))
    if type(kind) is not str or type(flag) is not str or type(text) is not str:
        return None
    if flag not in action_registry.LINE_FLAGS.get(kind, ()):
        return None
    steps = tuple(text.split(" "))
    if steps != tuple(step for step in ideas.STEPS if step in steps):
        return None
    if "draft" in steps:
        if kind != "chat" or type(draft) is not str or draft not in action_registry.DRAFTS:
            return None
    elif draft is not None:
        return None
    return Shape(kind, flag, steps, draft)


def shape_hash(shape: Shape) -> str:
    """64 lower-case hex digits over the shape's four fields as compact JSON; the same shape
    always gives the same hash."""
    encoded = [shape.kind, shape.flag, list(shape.steps), shape.draft]
    return sha256_hex(json.dumps(encoded, separators=(",", ":")))


def name_for(shape: Shape, taken: Collection[str]) -> str | None:
    """`act_my_<kind>_<flag>`, else the same ending `_b` to `_z`, the first not in `taken`; None
    when all are taken or a name would not be a saved name (`action_registry.is_saved_name`:
    32 characters at most and `NAME_SHAPE`)."""
    base = f"{action_registry.SAVED_PREFIX}{shape.kind}_{shape.flag}"
    for suffix in ("", *(f"_{letter}" for letter in string.ascii_lowercase[1:])):
        name = base + suffix
        if not action_registry.is_saved_name(name):
            return None
        if name not in taken:
            return name
    return None


def record_of(row: object) -> ActionRecord | None:
    """The saved record `row` stands for, or None. Never raises.

    None for a value that is not a `SavedRow`, a field of the wrong type, a state, kind, flag,
    steps or draft outside the vocabulary (`shape_of`), a name that is not a saved name, a shape
    hash that is not `shape_hash` of the row's own kind, flag, steps and draft, a state that
    disagrees with its stamps, or a record `action_registry.registry` refuses. The words are
    fixed: the title "My <kind> <flag>" and the sentence "<Kind> <flag>, for {wait}." come from
    `ideas.KIND_WORDS` and `ideas.FLAG_WORDS`, and each button is the idea card's: open, a
    `DRAFTS` text, a plan-only chat."""
    if not isinstance(row, SavedRow) or not _typed(row):
        return None
    shape = shape_of(
        {"kind": row.line_kind, "flag": row.flag, "steps": row.steps, "draft": row.draft}
    )
    status = _STATUS_OF_STATE.get(row.state)
    if shape is None or status is None or row.shape != shape_hash(shape):
        return None
    if not action_registry.is_saved_name(row.name):
        return None
    kind = ideas.KIND_WORDS[shape.kind]
    flag = ideas.FLAG_WORDS[(shape.kind, shape.flag)]
    built = ActionRecord(
        name=row.name,
        when=When(shape.kind, shape.flag, ideas.IDEA_WAIT),
        steps=_steps_of(shape),
        title=f"My {kind} {flag}",
        what=f"{kind[:1].upper()}{kind[1:]} {flag}, for {{wait}}.",
        why=_WHY + (_WHY_ITSELF if row.by_itself == 1 else _WHY_ASKS),
        kind=action_registry.LOOK_ORIGIN[0].kind,
        level_cap=LEVEL_CAP,
        cooldown=COOLDOWN,
        origin="saved",
        status=status,
        scope=row.scope,
        by_itself=row.by_itself == 1,
    )
    try:
        action_registry.registry((built,))
    except ValueError:
        return None
    return built


def _typed(row: SavedRow) -> bool:
    """Whether every field has its column's type and the state agrees with the stamps."""
    texts = (
        row.name,
        row.scope,
        row.proposal_id,
        row.shape,
        row.line_kind,
        row.flag,
        row.steps,
        row.state,
        row.created_at,
        row.shadow_until,
        row.updated_at,
    )
    if not all(type(value) is str for value in texts):
        return False
    for optional in (row.draft, row.turned_on_at, row.retired_at):
        if optional is not None and type(optional) is not str:
            return False
    if type(row.by_itself) is not int or row.by_itself not in (0, 1):
        return False
    if type(row.revision) is not int or not 1 <= row.revision <= _MAX_REVISION:
        return False
    if row.state == "on" and row.turned_on_at is None:
        return False
    return (row.state == "retired") == (row.retired_at is not None)


def _steps_of(shape: Shape) -> tuple[Step, ...]:
    built: list[Step] = []
    for word in shape.steps:
        if word == "open":
            built.append(Step("open_line", _OPEN_LABELS.get(shape.kind, _OPEN_PLAIN)))
        elif word == "draft":
            text = action_registry.DRAFTS[shape.draft] if shape.draft is not None else None
            built.append(Step("draft_chat", _DRAFT_LABEL, text))
        else:
            built.append(Step("start_prepare", _PLAN_LABEL))
    return tuple(built)


def _shape_of_record(one: ActionRecord) -> Shape | None:
    """The shape a registered saved record stands for, read back from its `when` and steps."""
    when = one.when
    if when is None:
        return None
    draft = next(
        (
            draft_id
            for step in one.steps
            if step.type == "draft_chat"
            for draft_id, text in action_registry.DRAFTS.items()
            if step.text == text
        ),
        None,
    )
    step_words = " ".join(_STEP_WORDS[step.type] for step in one.steps if step.type in _STEP_WORDS)
    return shape_of({"kind": when.kind, "flag": when.flag, "steps": step_words, "draft": draft})


def candidates(picture: Picture | None, scope: str, now: datetime) -> list[Candidate]:
    """The saved actions that apply to `picture`: none for None or another `scope`. For each
    record of `action_registry.REGISTRY` with origin "saved", this scope and status active or
    shadow, in registry order, each picture line in picture order whose kind and flag match and
    whose `since` is known and at least `min_age` old at `now` gives one candidate. A shadow
    record's candidates stop at `MAX_SHADOW` in all.

    The item key holds the line's key and `since` bucketed by the record's cooldown, as
    `action_registry.candidates` does. `facts` are an idea's: "workspace_id", "flag", "session"
    (the line's key), "line_kind" (a line that is not a chat), "sentence", "steps" (the shape's
    words), "draft" and "open"; `words` are "kind", "flag" and "wait"; `rules_evidence` is the
    record's shape; `work_allowed` is "prepare" when the record has a plan step.

    `detectors.detect` calls it on every pass. It gives nothing until a saved record is
    installed, and nothing in the app installs one yet (6b's saved store will)."""
    if picture is None or picture.scope != scope:
        return []
    found: list[Candidate] = []
    shadow = 0
    for one in action_registry.REGISTRY.values():
        when = one.when
        if one.origin != "saved" or one.scope != scope or when is None:
            continue
        if one.status not in ("active", "shadow"):
            continue
        shape = _shape_of_record(one)
        if shape is None:
            continue
        for line in picture.lines:
            since = line.since
            if line.kind != when.kind or line.flag != when.flag or since is None:
                continue
            if now - since < when.min_age:
                continue
            if one.status == "shadow":
                if shadow >= MAX_SHADOW:
                    break
                shadow += 1
            window = str(int(since.timestamp() // one.cooldown.total_seconds()))
            facts: dict[str, object] = {
                "workspace_id": scope,
                "flag": line.flag,
                "session": line.key,
                "sentence": ideas.sentence(line, now),
                "steps": list(shape.steps),
                "draft": shape.draft,
                "open": ideas.open_of(line),
            }
            if line.kind != "chat":
                facts["line_kind"] = line.kind
            found.append(
                Candidate(
                    item_key=item_key(one.name, line.key, window),
                    type=one.name,
                    title=one.title,
                    facts=facts,
                    words={
                        "kind": ideas.KIND_WORDS[line.kind],
                        "flag": ideas.FLAG_WORDS[(line.kind, line.flag)],
                        "wait": words.wait_words(since, now),
                    },
                    evidence=(),
                    related_chat=None,
                    related_ref=None,
                    deadline=None,
                    shown_elsewhere=(),
                    rules_evidence={
                        "kind": shape.kind,
                        "flag": shape.flag,
                        "steps": " ".join(shape.steps),
                        "draft": shape.draft,
                    },
                    origin_session=None,
                    work_allowed=("prepare",) if "plan" in shape.steps else (),
                )
            )
    return found
