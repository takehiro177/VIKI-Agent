"""What a session needs from an agent driver.

A driver runs one agent process for one chat session and reports everything through the
`emit` callback it was built with, as `events.py` events in order. `roster.py` lists the
providers; the session layer imports their drivers.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, Literal, Protocol, runtime_checkable

from viki_agent.events import ErrorCode, Event, ModelOption, SessionsResult, SessionStarted
from viki_agent.turn_input import TurnInput

if TYPE_CHECKING:
    from viki_agent.catalog import HistoryPage
    from viki_agent.conversations.inventory_api import SkillQuery
    from viki_agent.domain import CanonicalRoot
    from viki_agent.session import SessionActor


@dataclass(frozen=True)
class PermissionAnswer:
    """Allow once / Approve (True) or Deny / Keep planning (False).
    An automatic refusal can carry its own explanation for the agent."""

    allow: bool
    stop_at_draft: bool = False  # set only by TaskRunner, for a routine that stops at a draft
    message: str = ""


@dataclass(frozen=True)
class QuestionAnswer:
    """The user's reply to a question card: question text → chosen label(s) or Other text;
    `response` is free text when the user answers without choosing."""

    answers: dict[str, str] = field(default_factory=dict)
    response: str = ""


Answer = PermissionAnswer | QuestionAnswer


class StartError(Exception):
    """The agent could not start; `code` is an events.ErrorCode, `message` is for the user."""

    def __init__(self, code: ErrorCode, message: str) -> None:
        super().__init__(message)
        self.code: ErrorCode = code
        self.message = message


class SessionTargetUnavailable(Exception):
    """A window target lacks a current transcript or eligible prepared profile binding."""


class WorktreesMoved(StartError):
    """The chat's folders are the same and still trusted, but a worktree inside one came or went."""


class WorkerSendStopped(Exception):
    """Stop cancelled a worker turn before dispatch. Its terminal event was already emitted."""


class SteerRefused(Exception):
    """The active turn did not accept this message, and nothing of it was written. Leave that turn
    running: the session keeps the message and sends it as the next turn."""


class SendError(Exception):
    """A terminal send failure with a safe message. `unsent` is True only when the driver
    refused before writing anything to the provider; otherwise native receipt is unknown."""

    def __init__(self, code: ErrorCode, message: str, *, unsent: bool = False) -> None:
        super().__init__(message)
        self.code: ErrorCode = code
        self.message = message
        self.unsent = unsent


class AgentDriver(Protocol):
    @property
    def alive(self) -> bool: ...  # the process has started and not exited

    @property
    def pid(self) -> int | None: ...
    @property
    def busy(self) -> bool: ...

    async def open(self) -> SessionStarted: ...
    async def send(self, text: str, /) -> None: ...
    async def interrupt(self) -> None: ...
    def respond(self, tool_use_id: str, answer: Answer) -> bool: ...
    def pending(self) -> list[str]: ...  # tool_use_ids of cards still waiting for an answer
    async def set_model(self, model: str) -> None: ...
    async def close(self) -> None: ...


@runtime_checkable
class TurnInputDriver(Protocol):
    """Explicit attachment capability; legacy text-only adapters remain type-safe.

    send_turn raises AttachmentUnavailable only before any provider write, so a caller that
    catches it knows nothing of the turn reached the provider.
    """

    async def send_turn(self, turn: TurnInput, /) -> None: ...


@runtime_checkable
class SteerDriver(Protocol):
    """Explicit mid-turn injection capability; not every driver reports one.

    steer writes `turn` into the already-running turn as a CLI steer. It raises exactly as
    send_turn does, or SteerRefused, and never changes `busy`: the turn already running holds that
    flag.

    settle_steers waits until every steer this driver wrote has ended (started or dropped) and
    no turn a steer started is still running, at most `timeout_s`; while it waits, it interrupts
    each turn a steer starts, so it ends cancelled instead of running into a close. It returns at
    once when no steer is pending and no turn a steer started is running.
    """

    async def steer(self, turn: TurnInput, steer_id: str, /) -> None: ...
    async def settle_steers(self, timeout_s: float, /) -> None: ...


# Inventory limits and normalized states shared by drivers and their public projection.
MAX_INVENTORY_ENTRIES = 256
MAX_INVENTORY_SERVERS = 64
MCP_STATUSES = frozenset({"connected", "failed", "needs-auth", "pending", "disabled"})


@runtime_checkable
class InventoryDriver(Protocol):
    """Explicit live-inventory capability; not every driver reports one."""

    async def inventory(self) -> dict[str, object]: ...


@runtime_checkable
class SkillsDriver(Protocol):
    """Resolve window skills but treat the text of a worker task literally."""

    async def skills(self) -> dict[str, object]: ...
    async def send_task(self, text: str, /) -> None: ...


@runtime_checkable
class TurnChoiceDriver(Protocol):
    """A running process that takes the saved model and effort on its next turn."""

    @property
    def models(self) -> list[ModelOption]: ...
    @property
    def model(self) -> str | None: ...
    def configure(self, model: str | None, effort: str | None) -> None: ...


@dataclass(frozen=True)
class NextTurn:
    """Saved choices for the driver and their effective values for the window."""

    model: str | None
    effort: str | None
    shown_model: str
    shown_effort: str


@runtime_checkable
class ContextDriver(Protocol):
    """Explicit live-context-report capability; not every driver reports one."""

    async def context(self) -> dict[str, object]: ...


@runtime_checkable
class ModeDriver(Protocol):
    """Explicit live permission-mode switch; not every driver reports one."""

    async def set_permission_mode(self, mode: str) -> None: ...


@dataclass(frozen=True)
class StartFacts:
    """What the provider itself reported for one process, before any text was sent."""

    version: str | None  # the provider's own validated version report; None when it sent none
    mode: str | None  # the permission mode it says it is in; None when it sent none
    models: tuple[str, ...]  # its model menu's values
    mcp_servers: tuple[str, ...] | None  # app MCP servers it lists; None if unasked or unreadable


@runtime_checkable
class StartFactsDriver(Protocol):
    """Explicit start-report capability; not every driver reports one.

    Never raises except CancelledError: an unreadable part reads None.
    """

    async def start_facts(self) -> StartFacts: ...


@runtime_checkable
class PermissionDetailsDriver(Protocol):
    """Complete live card details, or None when unavailable within 8 KiB ASCII JSON."""

    def permission_details(self, tool_use_id: str) -> dict[str, Any] | None: ...


RunStopCode = Literal["unknown_run", "not_running", "refused", "timeout"]


class RunStopError(Exception):
    """`stop_run` could not stop the run; `.code` says why, one of `RunStopCode`."""

    def __init__(self, code: RunStopCode) -> None:
        super().__init__(code)
        self.code: RunStopCode = code


@runtime_checkable
class RunsDriver(Protocol):
    """Explicit live-requests/stop capability; not every driver reports one."""

    def requests(self) -> list[dict[str, object]]: ...
    async def stop_run(self, block_id: str) -> None: ...


McpControlCode = Literal[
    "not_running",
    "busy",
    "unknown_server",
    "managed",
    "not_approved",
    "blocked",
    "refused",
    "not_connected",
    "timeout",
]


class McpControlError(Exception):
    """`set_mcp_server` or `reconnect_mcp_server` did not succeed; `.code` says why, one of
    `McpControlCode`."""

    def __init__(self, code: McpControlCode) -> None:
        super().__init__(code)
        self.code: McpControlCode = code


@runtime_checkable
class McpControlDriver(Protocol):
    """Explicit MCP server switch/reconnect capability; not every driver reports one."""

    async def set_mcp_server(self, name: str, enabled: bool) -> None: ...
    async def reconnect_mcp_server(self, name: str) -> None: ...


class ChatProvider(Protocol):
    """One provider's chats, as the server asks for them; `drivers/<id>/chats.py` answers."""

    async def rows(self) -> SessionsResult: ...
    async def page(self, chat: SessionActor, before_uuid: str | None) -> HistoryPage: ...
    async def last_page(self, session_id: str) -> HistoryPage: ...
    async def whole(
        self, chat: SessionActor, enough: Callable[[list[Event]], bool], seconds: float
    ) -> HistoryPage: ...
    async def choose(
        self,
        chat: SessionActor,
        kind: Literal["mode", "model", "effort"],
        value: str,
        *,
        expected_generation: str,
        current: Callable[[], bool],
    ) -> tuple[str, str]: ...
    def attach(
        self, session_id: str, *, profile: bool | None = None, exists: bool = True
    ) -> SessionActor: ...
    async def create(
        self, session_id: str, *, model: object, effort: str | None, start: bool
    ) -> SessionActor: ...
    def sync_data(self, chat: SessionActor) -> dict[str, Any]: ...
    async def skills(
        self,
        session_id: str,
        query: SkillQuery,
        folder: CanonicalRoot,
        *,
        rooted: bool,
        chat: SessionActor | None,
    ) -> dict[str, object] | None: ...
