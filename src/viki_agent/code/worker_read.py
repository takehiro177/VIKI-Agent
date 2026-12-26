"""What `chat list` and `chat read` show of a worker chat: a row's state and the newest messages.

Pure: no store, actor or service import beyond types. `row_view` takes a `worker_chats` row, the
live actor's state (None when no actor is held) and the worktree's view (None when the tree is
gone). `history_view` takes one `catalog.history` page.
"""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Literal, Protocol, TypedDict

from viki_agent.events import TextDone, UserMessage

if TYPE_CHECKING:
    from viki_agent.catalog import HistoryPage
    from viki_agent.code.worktrees import WorktreeView

MAX_READ_MESSAGES = 20
MAX_READ_CHARS = 4000

_LONE_SURROGATE = re.compile("[\ud800-\udfff]")

WorkerState = Literal["working", "needs_you", "idle", "closed", "ended"]


class WorkerRow(Protocol):
    """The columns of a `worker_chats` row this module reads."""

    @property
    def session_id(self) -> str: ...
    @property
    def worktree_id(self) -> str | None: ...
    @property
    def created_at(self) -> str: ...
    @property
    def ended_at(self) -> str | None: ...
    @property
    def ended_by(self) -> str | None: ...


class ActorState(Protocol):
    """What a live `SessionActor` exposes: `busy` (a turn runs) and `waiting` (a card waits)."""

    @property
    def busy(self) -> bool: ...
    @property
    def waiting(self) -> bool: ...


class RowView(TypedDict):
    session_id: str
    worktree_id: str | None
    worktree: str | None
    project: str | None
    state: WorkerState
    ended_by: str | None
    created_at: str


class Message(TypedDict):
    role: Literal["user", "assistant"]
    text: str


class HistoryView(TypedDict):
    status: str
    messages: list[Message]


def row_view(row: WorkerRow, actor_state: ActorState | None, tree: WorktreeView | None) -> RowView:
    """One row for the agent surface. An ended row is `ended` with its `ended_by`; an open row
    is `needs_you` (the actor waits on a card), `working` (a turn runs), `idle`, or `closed`
    when no actor is held."""
    state: WorkerState
    if row.ended_at is not None:
        state = "ended"
    elif actor_state is None:
        state = "closed"
    elif actor_state.waiting:
        state = "needs_you"
    elif actor_state.busy:
        state = "working"
    else:
        state = "idle"
    return {
        "session_id": row.session_id,
        "worktree_id": row.worktree_id,
        "worktree": tree.name if tree is not None else None,
        "project": tree.project if tree is not None else None,
        "state": state,
        "ended_by": row.ended_by,
        "created_at": row.created_at,
    }


def _cut(text: str) -> str:
    """At most MAX_READ_CHARS characters (a cut counts code points, so a pair or a multibyte
    character is kept whole), with any lone surrogate replaced so the text encodes."""
    return _LONE_SURROGATE.sub("�", text[:MAX_READ_CHARS])


def history_view(page: HistoryPage) -> HistoryView:
    """The newest MAX_READ_MESSAGES user and assistant texts of `page`, oldest first, with the
    page's own status."""
    messages: list[Message] = []
    for event in page.events:
        if isinstance(event, UserMessage):
            messages.append({"role": "user", "text": _cut(event.text)})
        elif isinstance(event, TextDone):
            messages.append({"role": "assistant", "text": _cut(event.text)})
    return {"status": page.status, "messages": messages[-MAX_READ_MESSAGES:]}
