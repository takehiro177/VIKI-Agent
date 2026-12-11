"""The overlap rule: an action or idea is dropped when another candidate of the same pass names
the same chat for the same fact.

A candidate's chat is `related_chat`, else `facts["session"]`, else `facts["session_id"]`; on a
line that is not a chat it is the line's key, in `facts["session"]`. Its fact is the flag it
answers: `context_handoff` answers `context_full`, a `seat_report` whose reason is `failed`
answers `failed`, `chat_waiting` answers `waiting`, a registered action answers its `when.flag`,
and an idea answers `facts["flag"]`. A seat's working item answers no flag, so it never hides
Chat stalled. A candidate outside a chat's line kind (anything but "chat") says so in
`facts["line_kind"]`.

Among candidates that name one chat and fact, a fixed type wins, then a registered action, then
an idea; ties go to the earlier one. A candidate whose type the owner muted wins over none, so a
muted item never hides an action. Only `act_*` candidates are ever dropped. Pure: no I/O and no
clock. Imports `action_registry` and `contracts` only.
"""

from __future__ import annotations

from collections.abc import Iterable
from collections.abc import Set as AbstractSet

from viki_agent.decision_loop import action_registry
from viki_agent.decision_loop.contracts import Candidate

IDEA = "act_idea"
_ACTION_PREFIX = "act_"
# A chat's id and the fact it is named for, with the kind of line they belong to.
_Slot = tuple[str, str, str]

_FACT_OF = {"context_handoff": "context_full", "chat_waiting": "waiting"}


def chat_of(candidate: Candidate) -> str | None:
    """The chat (or other line key) `candidate` names, or None."""
    if candidate.related_chat:
        return candidate.related_chat
    for name in ("session", "session_id"):
        value = candidate.facts.get(name)
        if isinstance(value, str) and value:
            return value
    return None


def fact_of(candidate: Candidate) -> str | None:
    """The flag `candidate` answers, or None when it answers none."""
    kind = candidate.type
    if kind in _FACT_OF:
        return _FACT_OF[kind]
    if kind == "seat_report":
        return "failed" if candidate.facts.get("reason") == "failed" else None
    if kind == IDEA:
        flag = candidate.facts.get("flag")
        return flag if isinstance(flag, str) and flag else None
    found = action_registry.record(kind)
    when = found.when if found is not None else None
    return when.flag if when else None


def _line_kind(candidate: Candidate) -> str:
    value = candidate.facts.get("line_kind")
    return value if isinstance(value, str) and value else "chat"


def _slot(candidate: Candidate) -> _Slot | None:
    chat, fact = chat_of(candidate), fact_of(candidate)
    return None if chat is None or fact is None else (_line_kind(candidate), chat, fact)


def serves(candidates: Iterable[Candidate], kind: str, key: str, flag: str) -> bool:
    """Whether a candidate names the `kind` line `key` for `flag`."""
    return any(_slot(candidate) == (kind, key, flag) for candidate in candidates)


def _rank(candidate: Candidate) -> int:
    if not candidate.type.startswith(_ACTION_PREFIX):
        return 0
    return 2 if candidate.type == IDEA else 1


def drop_repeats(
    candidates: Iterable[Candidate], *, muted: AbstractSet[str] = frozenset()
) -> list[Candidate]:
    """`candidates` in their order without each `act_*` candidate that a better one (a fixed type,
    then a registered action, then an idea; earlier first) serves for the same chat and fact. A
    candidate whose type is in `muted` serves nothing, so it drops no other."""
    listed = list(candidates)
    slots = [_slot(candidate) for candidate in listed]
    best: dict[_Slot, tuple[int, int]] = {}
    for position, (candidate, slot) in enumerate(zip(listed, slots, strict=True)):
        if slot is not None and candidate.type not in muted:
            best[slot] = min(best.get(slot, (3, position)), (_rank(candidate), position))
    return [
        candidate
        for position, (candidate, slot) in enumerate(zip(listed, slots, strict=True))
        if slot is None
        or not candidate.type.startswith(_ACTION_PREFIX)
        or best.get(slot, (_rank(candidate), position)) == (_rank(candidate), position)
    ]
