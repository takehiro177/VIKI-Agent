"""The chat watch: an in-memory record per chat, folded from the envelopes `SessionActor._emit`
fans out, which the picture reads as `ChatFacts`.

`observe` runs on the event loop inside `_emit`, so it does constant work per envelope (apart from
the bounded eviction), takes no lock, awaits nothing, does no I/O and logs nothing. It reads only
an envelope's `type` and a few `data` fields; a field of the wrong shape is skipped, never raised
on. A read-only session (VIKI's own inbox suggestion, reflect and dream runs) is left out
altogether: it takes no entry and wakes nothing. Every time comes from the `monotonic` clock it
is built with, the one the presence tracker's focus times use too, so the two compare.

State follows the window's `derivedState` (`frontend/src/state/liveNow.ts`) without "unseen":
an open card is `needs`; a running turn or a background agent is `working`; an error or a last
turn that failed is `failed`; a last turn that succeeded is `done`; anything else is `ready`.

The loop record counts, per top-level shell command, the results that failed (`is_error`) since
the last reset: a turn's start or end, the chat's close, a steer that started, or the start of any
edit tool. A command is known by `hash((tool, head, rest))` of its row, an int that stays in the
record; its text is not kept. A success of that command drops its count. When a count reaches
`LOOP_REPEATS`, `looping_since` and `looping_last` give the picture its `looping` flag.
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from contextlib import suppress
from dataclasses import dataclass, field
from typing import Any

from viki_agent.decision_loop.picture import (
    CONTEXT_FULL_PERCENT,
    LOOP_FRESH_S,
    LOOP_REPEATS,
    ChatFacts,
)

# Far more chats than one person runs at once; the cap only bounds memory.
MAX_CHATS = 64
# A closed chat's last result stays on the picture this long, then leaves.
CLOSED_TTL_S = 1800
# Decision wakes at most this often for a chat's flag change; its own cadence covers the rest.
WAKE_GAP_S = 30
# `mapper.ROW_REST_LIMIT` (a test pins it): a row field this long was cut, so it is not compared.
ROW_LIMIT = 160
# The most awaited shell calls, and the most failing commands, one chat's loop record keeps.
MAX_LOOP_KEYS = 16

_TURN_RESULTS = ("success", "cancelled", "error")
_WAKE_TYPES = ("turn.done", "error", "session.closed")
# The tools whose row holds the whole command, so two calls compare. "Shell" is Codex's.
_SHELLS = ("Bash", "PowerShell", "Shell")
# `catalog.WRITE_TOOLS` (a test pins it): a start of one resets the loop record.
_EDITS = ("Edit", "Write", "MultiEdit", "NotebookEdit")


@dataclass(slots=True)
class _Chat:
    last_event: float
    # tool_use_id → (kind, raised at, asking agent or "")
    cards: dict[str, tuple[str, float, str]] = field(default_factory=dict)
    turn_since: float | None = None
    turn_result: str | None = None
    turn_ended: float | None = None
    context_percent: int | None = None
    agents: int = 0
    mode: str | None = None
    model: str | None = None
    closed_at: float | None = None
    error: str | None = None
    # The loop record: block id → digest of a top-level shell call awaiting its result, and
    # digest → failed results since the last reset.
    pending: dict[str, int] = field(default_factory=dict)
    fails: dict[int, int] = field(default_factory=dict)
    looping_since: float | None = None
    looping_last: float | None = None


def _int(value: object) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) else None


def _text(value: object) -> str | None:
    return value if isinstance(value, str) else None


def _state(chat: _Chat) -> str:
    if chat.cards:
        return "needs"
    if chat.turn_since is not None or chat.agents > 0:
        return "working"
    if chat.error is not None or chat.turn_result == "error":
        return "failed"
    if chat.turn_result == "success":
        return "done"
    return "ready"


def _flags(chat: _Chat) -> tuple[bool, bool]:
    """The flags that can change in an instant: failed and context full."""
    percent = chat.context_percent
    return _state(chat) == "failed", percent is not None and percent >= CONTEXT_FULL_PERCENT


def _reset_loop(chat: _Chat) -> None:
    chat.pending.clear()
    chat.fails.clear()
    chat.looping_since = None
    chat.looping_last = None


def _make_room(record: dict[Any, int], key: object) -> None:
    """Drop the oldest key when a new `key` would pass `MAX_LOOP_KEYS`."""
    if key not in record and len(record) >= MAX_LOOP_KEYS:
        del record[next(iter(record))]


def _tool_started(chat: _Chat, data: Mapping[str, Any]) -> None:
    tool = data.get("tool")
    if tool in _EDITS:  # a subagent's edit changes files too
        _reset_loop(chat)
        return
    block_id = _text(data.get("block_id"))
    row = data.get("row")
    if tool not in _SHELLS or data.get("parent_id") != "" or block_id is None:
        return
    if not isinstance(row, Mapping):
        return
    head, rest = _text(row.get("head")), _text(row.get("rest"))
    if not head or rest is None or len(head) >= ROW_LIMIT or len(rest) >= ROW_LIMIT:
        return
    _make_room(chat.pending, block_id)
    chat.pending[block_id] = hash((tool, head, rest))


def _tool_done(chat: _Chat, data: Mapping[str, Any], mono: float) -> None:
    block_id = _text(data.get("block_id"))
    digest = None if block_id is None else chat.pending.pop(block_id, None)
    if digest is None:
        return
    is_error = data.get("is_error")
    if is_error is True:
        _make_room(chat.fails, digest)
        count = chat.fails[digest] = chat.fails.get(digest, 0) + 1
        if count >= LOOP_REPEATS:
            last = chat.looping_last
            if chat.looping_since is None or last is None or mono - last >= LOOP_FRESH_S:
                chat.looping_since = mono
            chat.looping_last = mono
    elif is_error is False:
        chat.fails.pop(digest, None)
        if all(count < LOOP_REPEATS for count in chat.fails.values()):
            chat.looping_since = None
            chat.looping_last = None


def _fold(chat: _Chat, kind: str, data: Mapping[str, Any], mono: float) -> None:
    if kind == "session.started" or kind == "status":
        mode = _text(data.get("mode"))
        if mode:
            chat.mode = mode
        if kind == "session.started":
            chat.model = _text(data.get("model")) or chat.model
            chat.closed_at = None
            chat.error = None
    elif kind == "turn.started":
        chat.turn_since = mono
        chat.error = None
        _reset_loop(chat)
    elif kind == "tool.started":
        _tool_started(chat, data)
    elif kind == "tool.done":
        _tool_done(chat, data, mono)
    elif kind == "steer.ended":
        if data.get("outcome") == "started":  # the owner stepped in
            _reset_loop(chat)
    elif kind == "turn.done":
        _reset_loop(chat)
        status = data.get("status")
        if status in _TURN_RESULTS:
            chat.turn_result = status
        if status == "success":
            chat.error = None  # refused inside the turn; what ends a turn comes after its end
        chat.turn_ended = mono
        chat.turn_since = None
        percent = _int(data.get("context_percent"))
        if percent is not None:
            chat.context_percent = percent
        # The actor drops the chat's own cards here without an event; a run's cards stay.
        chat.cards = {key: card for key, card in chat.cards.items() if card[2]}
    elif kind == "question.asked" or kind == "permission.requested":
        tool_use_id = _text(data.get("tool_use_id"))
        if tool_use_id is not None:
            card_kind = "question"
            if kind == "permission.requested":
                card_kind = "plan" if data.get("kind") == "plan" else "permission"
            chat.cards[tool_use_id] = (card_kind, mono, _text(data.get("agent")) or "")
    elif kind == "request.answered" or kind == "request.cancelled":
        tool_use_id = _text(data.get("tool_use_id"))
        if tool_use_id is not None:
            chat.cards.pop(tool_use_id, None)
    elif kind == "background.changed":
        agents = _int(data.get("agents"))
        if agents is not None:
            chat.agents = agents
    elif kind == "error":
        code = _text(data.get("code"))
        if data.get("recoverable") is False and code is not None:
            chat.error = code
    elif kind == "session.closed":
        _reset_loop(chat)
        chat.cards = {}
        chat.agents = 0
        chat.closed_at = mono


class ChatWatch:
    """What the app's chats are doing now, for the picture. `waking` is set by the engine each
    pass; while it is false a flag change wakes nothing."""

    def __init__(self, *, monotonic: Callable[[], float]) -> None:
        self._monotonic = monotonic
        self._chats: dict[str, _Chat] = {}
        self._wake: Callable[[], None] | None = None
        self._last_wake = float("-inf")
        self.waking = False

    def bind_wake(self, fn: Callable[[], None]) -> None:
        self._wake = fn

    def observe(self, session_id: str, own_run: bool, envelope: Mapping[str, Any]) -> None:
        if own_run:  # VIKI's own read-only runs never show: no entry to evict a chat, no wake
            return
        mono = self._monotonic()
        chat = self._chats.get(session_id)
        if chat is None:
            if len(self._chats) >= MAX_CHATS:
                self._evict()
            chat = self._chats[session_id] = _Chat(mono)
        chat.last_event = mono
        kind = envelope.get("type")
        if not isinstance(kind, str):
            return
        data = envelope.get("data")
        if not isinstance(data, Mapping):
            data = {}
        before = _flags(chat)
        _fold(chat, kind, data, mono)
        boundary = kind in _WAKE_TYPES and (kind != "error" or data.get("recoverable") is False)
        if boundary and _flags(chat) != before:
            self._maybe_wake(mono)

    def snapshot(self) -> tuple[ChatFacts, ...]:
        mono = self._monotonic()
        gone = [
            key
            for key, chat in self._chats.items()
            if chat.closed_at is not None and mono - chat.closed_at >= CLOSED_TTL_S
        ]
        for key in gone:
            del self._chats[key]
        return tuple(_facts(key, chat) for key, chat in self._chats.items())

    def _evict(self) -> None:
        """Drop the stalest closed chat, else the stalest chat."""
        closed = [item for item in self._chats.items() if item[1].closed_at is not None]
        pool = closed or list(self._chats.items())
        key, _ = min(pool, key=lambda item: item[1].last_event)
        del self._chats[key]

    def _maybe_wake(self, mono: float) -> None:
        wake = self._wake
        if wake is None or not self.waking or mono - self._last_wake < WAKE_GAP_S:
            return
        self._last_wake = mono
        with suppress(Exception):  # the emit path must not fail; the cadence still runs
            wake()


def _facts(session_id: str, chat: _Chat) -> ChatFacts:
    oldest = min(chat.cards.values(), key=lambda card: card[1], default=None)
    return ChatFacts(
        session_id=session_id,
        state=_state(chat),
        card_kind=None if oldest is None else oldest[0],
        card_since=None if oldest is None else oldest[1],
        turn_since=chat.turn_since,
        turn_result=chat.turn_result,
        turn_ended=chat.turn_ended,
        last_event=chat.last_event,
        context_percent=chat.context_percent,
        mode=chat.mode,
        model=chat.model,
        closed=chat.closed_at is not None,
        error=chat.error,
        looping_since=chat.looping_since,
        looping_last=chat.looping_last,
    )
