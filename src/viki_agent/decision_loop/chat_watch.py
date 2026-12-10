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
"""

from __future__ import annotations

from collections.abc import Callable, Mapping
from contextlib import suppress
from dataclasses import dataclass, field
from typing import Any

from viki_agent.decision_loop.picture import CONTEXT_FULL_PERCENT, ChatFacts

# Far more chats than one person runs at once; the cap only bounds memory.
MAX_CHATS = 64
# A closed chat's last result stays on the picture this long, then leaves.
CLOSED_TTL_S = 1800
# Decision wakes at most this often for a chat's flag change; its own cadence covers the rest.
WAKE_GAP_S = 30

_TURN_RESULTS = ("success", "cancelled", "error")
_WAKE_TYPES = ("turn.done", "error", "session.closed")


@dataclass(slots=True)
class _Chat:
    read_only: bool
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
    elif kind == "turn.done":
        status = data.get("status")
        if status in _TURN_RESULTS:
            chat.turn_result = status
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

    def observe(self, session_id: str, read_only: bool, envelope: Mapping[str, Any]) -> None:
        if read_only:  # VIKI's own read-only runs never show: no entry to evict a chat, no wake
            return
        mono = self._monotonic()
        chat = self._chats.get(session_id)
        if chat is None:
            if len(self._chats) >= MAX_CHATS:
                self._evict()
            chat = self._chats[session_id] = _Chat(read_only, mono)
        chat.read_only = read_only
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
        read_only=chat.read_only,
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
    )
