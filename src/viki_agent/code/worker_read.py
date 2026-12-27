"""What `chat list` and `chat read` show of a worker chat: a row's state and the newest messages.

Pure: no store, actor or service import beyond types. `row_view` takes a `worker_chats` row, the
live actor's state (None when no actor is held) and the worktree's view (None when the tree is
gone). `history_view` takes one `catalog.history` page.
"""

from __future__ import annotations

import re
from typing import TYPE_CHECKING, Literal, NotRequired, Protocol, TypedDict

from viki_agent.events import TextDone, UserMessage

if TYPE_CHECKING:
    from viki_agent.catalog import HistoryPage
    from viki_agent.code.worktrees import WorktreeView

MAX_READ_MESSAGES = 20
MAX_READ_CHARS = 4000
MAX_LAST_REPLY_CHARS = 32_000  # the newest assistant message, a finished worker's whole report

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
    """What a `SessionActor` exposes: `live` (it has a process), `busy` (a turn runs), `waiting`
    (a card waits) and `agents` (how many work on in the background)."""

    @property
    def live(self) -> bool: ...
    @property
    def busy(self) -> bool: ...
    @property
    def waiting(self) -> bool: ...
    @property
    def agents(self) -> int: ...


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
    truncated: NotRequired[bool]  # True on a text that was cut, else left out


class HistoryView(TypedDict):
    status: str
    messages: list[Message]


def row_view(
    row: WorkerRow,
    actor_state: ActorState | None,
    tree: WorktreeView | None,
    *,
    sending: bool = False,
) -> RowView:
    """One row for the agent surface. An ended row is `ended` with its `ended_by`; an open row
    is `needs_you` (the actor waits on a card), `working` (a message is on its way, which may
    first start the process, a turn runs, or agents it started still work), `closed` when no
    process runs, or `idle`. A background command alone is idle: a dev server never ends."""
    state: WorkerState
    if row.ended_at is not None:
        state = "ended"
    elif actor_state is not None and actor_state.waiting:
        state = "needs_you"
    elif sending:
        state = "working"
    elif actor_state is None or not actor_state.live:
        state = "closed"
    elif actor_state.busy or actor_state.agents > 0:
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


def _message(role: Literal["user", "assistant"], text: str, limit: int) -> Message:
    """At most `limit` characters of `text` (a cut counts code points, so a pair or a multibyte
    character is kept whole), with any lone surrogate replaced so the text encodes."""
    message: Message = {"role": role, "text": _LONE_SURROGATE.sub("�", text[:limit])}
    if len(text) > limit:
        message["truncated"] = True
    return message


def history_view(page: HistoryPage) -> HistoryView:
    """The newest MAX_READ_MESSAGES user and assistant texts of `page`, oldest first, with the
    page's own status. The newest assistant text has the larger limit."""
    texts = [event for event in page.events if isinstance(event, UserMessage | TextDone)]
    texts = texts[-MAX_READ_MESSAGES:]
    last = next((event for event in reversed(texts) if isinstance(event, TextDone)), None)
    return {
        "status": page.status,
        "messages": [
            _message(
                "user" if isinstance(event, UserMessage) else "assistant",
                event.text,
                MAX_LAST_REPLY_CHARS if event is last else MAX_READ_CHARS,
            )
            for event in texts
        ],
    }
