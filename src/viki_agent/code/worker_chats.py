"""The worker chats VIKI starts in worktrees a chat made: start, read, send, stop, and the
spawn check that guards every worker.

The caller is the session id of a chat holding the agent CLI key (`AgentGrant.session_id`); the
service derives the rest. `start` refuses, in this order: a caller that is a worker (any
`worker_chats` row names it, ended or not) or a profile session (`SessionStore.session_origin`)
`not_allowed`; Settings › Chat › Worker chats (`chat.worker_mode`) off, unreadable or read-only
`workers_off`; a selected Codex agent without server support `codex_unavailable`;
the bound hold (`bind_hold`: Stop all, the plan pause) holding starts, or unbound,
or failing `workers_held`; a tree that is missing, not of origin `cli` or owned by another chat
`not_your_worktree`; not `ready` `worktree_not_ready`; an active workspace that is not a persistent
vault `vault_unavailable`; a message that is no turn `invalid_input`. Then, under one asyncio lock:
`MAX_LIVE_WORKERS` open rows with an actor held, across every chat, `workers_full`; in one `BEGIN
IMMEDIATE` write, a row for the tree `worktree_taken` and `MAX_WORKERS_PER_CHAT` rows of the caller
`workers_used_up`, else the row is inserted; then the root (`SessionRoots.prepare`, whose codes pass
through), the worker's agent and mode, and creation without a CLI key. A failure before
creation deletes the row; from creation on, a row is never deleted, only ended (`'failed'`
for a chat that never got its first message), so every later spawn of that session stays guarded.
The lock is released before the first message is sent.

Right before each send (start's first message and `send`), with no await between the check and the
send, the Stop-all count read on entry must be unchanged and the row not ended by any stop of this
process; else nothing is sent, the row is ended as the owner's stop and the answer is
`workers_held`. `send` also refuses `unknown_chat` (not the caller's), `chat_ended` (with
`ended_by`), `workers_off`, `workers_held`, `invalid_input`, `worker_mode_changed` (the chat is in
auto mode and the setting no longer allows it), `chat_busy`, and, reopening a closed worker under
the lock, `chat_ended` again (a stop or an end came meanwhile; nothing is reopened), `workers_full`
and `chat_missing` (no transcript). A send held after it reopened the actor closes that actor, and
answers `chat_ended` when the parent's stop is the cause.

Stops: the parent's `stop` interrupts, closes within `CLOSE_S` and ends the row `'chat'`
(idempotent); the owner's `stop_owner` and `stop_all` interrupt any actor (which bumps its
interrupt revision), keep the chat open and end the row `'owner'`, never raising. A store failure
is `unavailable`. Errors carry codes only.
"""

from __future__ import annotations

import asyncio
import logging
import time
import uuid
from collections.abc import Awaitable, Callable, Iterable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal, NamedTuple, Protocol, assert_never

from viki_agent.code.session_roots import RootError
from viki_agent.code.worktrees import WorktreeView
from viki_agent.domain import ActiveWorkspace, EffectiveSettings, Workspace
from viki_agent.drivers.base import StartError
from viki_agent.drivers.provider import AgentProvider
from viki_agent.drivers.roster import PROVIDERS, provider
from viki_agent.messaging.bot_fence import FenceRoots, WriteFence
from viki_agent.session import WorkerLaunch, now_iso
from viki_agent.state import Prefs
from viki_agent.storage import CodexSessionRow, SessionStore, StateError
from viki_agent.turn_input import TurnInput, TurnInputError
from viki_agent.vaults.vault import BOT_MEMORY_FOLDER

log = logging.getLogger(__name__)

MAX_LIVE_WORKERS = 3
MAX_WORKERS_PER_CHAT = 12
MAX_STARTED = 50  # as the launcher's `started` list (`decision_loop.wire.MAX_STARTED`)
CLOSE_S = 10.0
BUSY_RETRY_S = 0.05
WORKER_PREFACE = (
    "You are a worker chat VIKI started in this worktree. Work only in this folder. "
    "Don't push, open pull requests or change GitHub: VIKI does that.\n\n"
)
MSG_WORKER_STORE_BUSY = "The app store is busy, so this worker chat can't start. Send again."
MSG_WORKER_UNREADABLE = (
    "This worker chat's worktree or vault can't be read, so it can't start. "
    "Check the worktree in Projects, then send again."
)
_CHOICES = ("ask", "auto")  # what **Worker chats** may be set to besides Off
_COLUMNS = "session_id,parent_session,worktree_id,vault_id,created_at,ended_at,ended_by"


class WorkerError(RuntimeError):
    """A refused worker operation; `code` names it, `ended_by` goes with `chat_ended`."""

    def __init__(self, code: str, *, ended_by: str | None = None) -> None:
        super().__init__(code)
        self.code = code
        self.ended_by = ended_by


class WorkerChatRow(NamedTuple):
    session_id: str
    parent_session: str
    worktree_id: str
    vault_id: str
    created_at: str
    ended_at: str | None
    ended_by: str | None


@dataclass(frozen=True)
class WorkerStart:
    """A started worker: `delivery` "unknown" when its first message's write failed partway."""

    session_id: str
    worktree_id: str
    delivery: Literal["sent", "unknown"]


class WorkerSession(Protocol):
    """What the service reaches of `SessionActor`."""

    @property
    def busy(self) -> bool: ...
    @property
    def waiting(self) -> bool: ...
    async def send(self, text: str) -> bool | None: ...
    async def interrupt(self) -> None: ...


@dataclass(frozen=True)
class CodexWorkers:
    """The window's existing Codex account and scoped session factory."""

    scope: str
    ready: Callable[[], Awaitable[bool]]
    attach: Callable[[CodexSessionRow], WorkerSession]


class WorkerHost(Protocol):
    """What the service reaches of `SessionManager`."""

    def get(self, session_id: str) -> WorkerSession | None: ...
    def create(self, session_id: str, *, agent_cli: bool = False) -> WorkerSession: ...
    def open(
        self, session_id: str, *, profile: bool | None = None, agent_cli: bool = False
    ) -> WorkerSession: ...
    async def close(self, session_id: str) -> None: ...


class WorkerState(Protocol):
    def remember(self, session_id: str, **changes: Any) -> object: ...
    def prefs(self, session_id: str) -> Prefs: ...


class WorkerRoots(Protocol):
    async def prepare(
        self, session_id: str, workspace_id: str, worktree_id: str | None
    ) -> object: ...


class WorkerTrees(Protocol):
    def view(self, worktree_id: str) -> WorktreeView | None: ...


class WorkerVaults(Protocol):
    def resolve_active(self) -> ActiveWorkspace: ...
    def get(self, workspace_id: str) -> Workspace: ...


class WorkerSettings(Protocol):
    def read(self) -> EffectiveSettings: ...


def _turn(text: object) -> str:
    """`text` when it makes a turn with something in it, else `invalid_input`."""
    if not isinstance(text, str) or not text.strip():
        raise WorkerError("invalid_input")
    try:
        TurnInput(text)
    except TurnInputError:
        raise WorkerError("invalid_input") from None
    return text


def _stamp(moment: datetime) -> str:
    return moment.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def worker_row(store: SessionStore, session_id: str) -> WorkerChatRow | None:
    """Also used when attaching a chat from the window, including after a stop."""
    with store._connection() as connection:
        found = connection.execute(
            f"SELECT {_COLUMNS} FROM worker_chats WHERE session_id=?", (session_id,)
        ).fetchone()
    return None if found is None else WorkerChatRow(*found)


class WorkerChats:
    """Worker chats over the store's `worker_chats` table. `start`, `send` and the stops run on
    the event loop and reach the store in worker threads except for actor attachment.
    `row`, `rows`, `running` and `started_since` read it on the caller's thread.
    `spawn_guard` blocks (call it in a thread).
    `exists(session_id)` says whether a transcript exists (`catalog.exists`), asked in a worker
    thread; `now` stamps rows; `claude_homes` (`bot_fence.claude_code_homes`) go into every
    worker's fence and guard."""

    def __init__(
        self,
        store: SessionStore,
        workspaces: WorkerVaults,
        roots: WorkerRoots,
        manager: WorkerHost,
        state: WorkerState,
        worktrees: WorkerTrees,
        settings: WorkerSettings,
        data_dir: Path,
        *,
        exists: Callable[[str], bool],
        codex: CodexWorkers | None = None,
        now: Callable[[], str] = now_iso,
        claude_homes: tuple[Path, ...] = (),
    ) -> None:
        self._store = store
        self._workspaces = workspaces
        self._roots = roots
        self._manager = manager
        self._state = state
        self._worktrees = worktrees
        self._settings = settings
        self._data_dir = data_dir
        self._exists = exists
        self._codex = codex
        self._now = now
        self._claude_homes = claude_homes
        self._lock = asyncio.Lock()
        self._held: Callable[[], bool] | None = None
        self._stops: Callable[[], int] | None = None
        # Workers a stop of this process ended or is ending, to who: set on the loop before the
        # stop's first await, so a send's last check sees it. Rows are end-only, so it stays true.
        self._ending: dict[str, str] = {}
        self._closing: set[asyncio.Task[None]] = set()

    def bind_hold(self, held: Callable[[], bool], stops: Callable[[], int]) -> None:
        """Bind whether VIKI's starts are held now (`starts_held`) and how many Stop alls ran
        since launch (`stop_alls`)."""
        self._held = held
        self._stops = stops

    async def start(self, caller: str, worktree_id: str, message: str) -> WorkerStart:
        """Start a worker in the caller's ready tree and send it `message` after the preface."""
        admitted = self._stop_count()
        if await self._read(self._not_allowed, caller):
            raise WorkerError("not_allowed")
        agent, choice = await self._start_settings()
        match agent:
            case "claude":
                codex = None
            case "codex":
                codex = self._codex
                if codex is None:
                    raise WorkerError("codex_unavailable")
            case _:
                assert_never(agent)
        modes = provider(agent).worker_modes
        if modes is None:
            raise WorkerError("workers_off")
        if await asyncio.to_thread(self._holds):
            raise WorkerError("workers_held")
        tree = await self._read(self._worktrees.view, worktree_id)
        if tree is None or tree.origin != "cli" or tree.owner_session != caller:
            raise WorkerError("not_your_worktree")
        if tree.state != "ready":
            raise WorkerError("worktree_not_ready")
        vault_id = await asyncio.to_thread(self._vault_id)
        text = WORKER_PREFACE + _turn(message)
        _turn(text)
        # A failed start after binding still owns its tree. Check the account before
        # claiming it, without holding up other workers while the native probe runs.
        if codex is not None and not await codex.ready():
            raise WorkerError("codex_unavailable")
        async with self._lock:
            if await self._live() >= MAX_LIVE_WORKERS:
                raise WorkerError("workers_full")
            # Both account preflight and the wait for another worker can outlast a change.
            await self._recheck_start(agent, choice, admitted)
            session_id = str(uuid.uuid4())
            await self._read(self._claim, caller, session_id, worktree_id, vault_id)
            try:
                await self._roots.prepare(session_id, tree.workspace_id, worktree_id)
                await self._recheck_start(agent, choice, admitted)
                if codex is None:
                    await asyncio.to_thread(
                        self._state.remember, session_id, new_session=True, mode=modes[choice]
                    )
            except Exception as exc:
                await self._forget(session_id)
                if isinstance(exc, WorkerError):
                    raise
                if isinstance(exc, RootError):
                    raise WorkerError(exc.code) from None
                log.warning("worker chat not prepared: %s", type(exc).__name__)
                raise WorkerError("not_sent") from None
            except BaseException:
                self._forget_now(session_id)
                raise
            try:
                if codex is None:
                    session = self._manager.create(session_id, agent_cli=False)
                else:
                    # Bind after root preparation. Once the binding can commit, keep the worker
                    # guard even if attachment fails. As for window chats, bind and attach
                    # without yielding or inheriting ordinary Codex Full access.
                    binding = self._store.create_codex_session(
                        session_id, codex.scope, None, self._now(), mode=modes[choice]
                    )
                    session = codex.attach(binding)
            except Exception as exc:
                log.warning("worker chat not created: %s", type(exc).__name__)
                await self._fail(session_id)
                raise WorkerError("not_sent") from None
        if not self._still_admitted(admitted, session_id):
            await self._held_off(session_id)
            await self._close(session_id)
            raise WorkerError("workers_held")
        sent = await self._send(session, text)
        if sent is False:
            if session_id in self._ending:  # a stop came while it was being sent
                raise WorkerError("workers_held")
            await self._fail(session_id)
            await self._close(session_id)
            raise WorkerError("not_sent")
        return WorkerStart(session_id, worktree_id, "sent" if sent else "unknown")

    async def send(self, caller: str, session_id: str, message: str) -> Literal["sent", "unknown"]:
        """Send `message` to the caller's idle worker, reopening it when closed."""
        admitted = self._stop_count()
        row = await self._read(self._row, session_id)
        if row is None or row.parent_session != caller:
            raise WorkerError("unknown_chat")
        self._refuse_ended(row)
        settings = await self._send_settings()
        text = _turn(message)
        binding = await self._read(self._store.codex_session, session_id)
        if binding is not None:
            if self._codex is None or binding["scope"] != self._codex.scope:
                raise WorkerError("codex_unavailable")
            if not binding["thread_id"]:
                raise WorkerError("chat_missing")
            # AppState.prefs normalizes unknown modes against Claude defaults.
            stored = await self._read(self._store.get, session_id)
            if stored is None:
                raise WorkerError("worker_mode_changed")
            mode = stored["mode"]
        else:
            mode = (await self._read(self._state.prefs, session_id)).mode

        def check_mode(current: EffectiveSettings) -> None:
            if binding is not None:
                if not _codex_allowed(mode, current):
                    raise WorkerError("worker_mode_changed")
            elif mode == "auto" and not _auto_allowed(current):
                raise WorkerError("worker_mode_changed")

        check_mode(settings)
        session = self._manager.get(session_id)
        if session is not None and session.busy:
            raise WorkerError("chat_busy")
        reopened = False
        if session is None:
            async with self._lock:
                session = self._manager.get(session_id)
                if session is None:
                    current = await self._read(self._row, session_id)
                    if current is None:
                        raise WorkerError("unknown_chat")
                    self._refuse_ended(current)  # a stop or an end while the lock was waited for
                    if await self._live() >= MAX_LIVE_WORKERS:
                        raise WorkerError("workers_full")
                    if binding is None and not await asyncio.to_thread(self._exists, session_id):
                        raise WorkerError("chat_missing")
                    check_mode(await self._send_settings())
                    self._refuse_ended(current)  # a stop that landed during the awaits above
                    if binding is None:
                        session = self._manager.open(session_id, profile=False, agent_cli=False)
                    else:
                        assert self._codex is not None
                        try:
                            session = self._codex.attach(binding)
                        except Exception:
                            raise WorkerError("codex_unavailable") from None
                    reopened = True
        if not reopened:
            check_mode(await self._send_settings())
        if not self._still_admitted(admitted, session_id):
            if self._ending.get(session_id) == "chat":  # `stop` ends the row itself
                if reopened:
                    await self._close(session_id)
                raise WorkerError("chat_ended", ended_by="chat")
            await self._held_off(session_id)
            if reopened:
                await self._close(session_id)
            raise WorkerError("workers_held")
        sent = await self._send(session, text)
        if sent is False:
            raise WorkerError("not_sent")
        return "sent" if sent else "unknown"

    async def stop(self, caller: str, session_id: str) -> WorkerChatRow:
        """The parent's stop: interrupt, close within `CLOSE_S`, end the row `'chat'`; a row
        already ended is answered as it is."""
        row = await self._read(self._row, session_id)
        if row is None or row.parent_session != caller:
            raise WorkerError("unknown_chat")
        if row.ended_at is not None:
            return row
        self._ending.setdefault(session_id, "chat")
        await self._interrupt(session_id)
        await self._close(session_id)
        await self._read(self._end, (session_id,), "chat")
        ended = await self._read(self._row, session_id)
        return row if ended is None else ended

    async def stop_owner(self, session_id: str) -> bool:
        """The owner's Stop of one worker: interrupt it, keep its chat open, end the row
        `'owner'`; whether this call ended it. Logs instead of raising."""
        try:
            row = await asyncio.to_thread(self._row, session_id)
        except Exception as exc:
            log.warning("worker chat not stopped: %s", type(exc).__name__)
            return False
        if row is None or row.ended_at is not None:
            return False
        self._ending.setdefault(session_id, "owner")
        await self._interrupt(session_id)
        try:
            return await asyncio.to_thread(self._end, (session_id,), "owner") == 1
        except Exception as exc:
            log.warning("worker chat not stopped: %s", type(exc).__name__)
            return False

    async def stop_all(self) -> int:
        """The owner's Stop all: every open worker, as `stop_owner`; how many it ended."""
        try:
            rows = await asyncio.to_thread(self._open_rows)
        except Exception as exc:
            log.warning("worker chats not stopped: %s", type(exc).__name__)
            return 0
        ids = [row.session_id for row in rows]
        for session_id in ids:
            self._ending.setdefault(session_id, "owner")
        for session_id in ids:
            await self._interrupt(session_id)
        if not ids:
            return 0
        try:
            return await asyncio.to_thread(self._end, ids, "owner")
        except Exception as exc:
            log.warning("worker chats not stopped: %s", type(exc).__name__)
            return 0

    def session(self, session_id: str) -> WorkerSession | None:
        """The worker's actor when one is held (for `worker_read.row_view`)."""
        return self._manager.get(session_id)

    def row(self, caller: str, session_id: str) -> WorkerChatRow:
        """The caller's worker row, else `unknown_chat`."""
        found = self._guarded(self._row, session_id)
        if found is None or found.parent_session != caller:
            raise WorkerError("unknown_chat")
        return found

    def rows(self, caller: str) -> list[WorkerChatRow]:
        """The caller's worker rows, newest first."""
        return self._guarded(
            self._select,
            "WHERE parent_session=? ORDER BY created_at DESC,session_id DESC",
            (caller,),
        )

    def running(self) -> list[WorkerChatRow]:
        """The open rows with an actor held, oldest first."""
        return [
            row
            for row in self._guarded(self._open_rows)
            if self._manager.get(row.session_id) is not None
        ]

    def started_since(self, since: datetime) -> list[str]:
        """The workers started at or after `since`, newest first, at most `MAX_STARTED`."""
        rows = self._guarded(
            self._select,
            "WHERE created_at>=? ORDER BY created_at DESC,session_id DESC LIMIT ?",
            (_stamp(since), MAX_STARTED),
        )
        return [row.session_id for row in rows]

    def spawn_guard(self, session_id: str) -> WorkerLaunch | None:
        """The worker launch of a session a row names, ended or not; None for any other. A busy
        store is read once more after `BUSY_RETRY_S`; a store, tree or vault that cannot be read
        refuses (`StartError`), the tree and vault read only for a worker."""
        try:
            try:
                row = self._row(session_id)
            except StateError as exc:
                if exc.code != "busy":
                    raise
                time.sleep(BUSY_RETRY_S)
                row = self._row(session_id)
        except StateError as exc:
            message = MSG_WORKER_STORE_BUSY if exc.code == "busy" else MSG_WORKER_UNREADABLE
            raise StartError("bad_request", message) from None
        if row is None:
            return None
        try:
            tree = self._worktrees.view(row.worktree_id)
            vault = Path(self._workspaces.get(row.vault_id).root.display)
        except Exception as exc:
            log.warning("worker chat not readable: %s", type(exc).__name__)
            raise StartError("bad_request", MSG_WORKER_UNREADABLE) from None
        if tree is None:
            raise StartError("bad_request", MSG_WORKER_UNREADABLE)
        fence = WriteFence.for_worker(
            FenceRoots(
                cwd=Path(tree.path),
                vault=vault,
                app_memory=self._data_dir / BOT_MEMORY_FOLDER,
                claude_homes=self._claude_homes,
            )
        )
        settings = self._settings_or_none()
        return WorkerLaunch(fence, settings is not None and _auto_allowed(settings))

    async def _read[**P, R](self, read: Callable[P, R], *args: P.args, **kwargs: P.kwargs) -> R:
        """`read` in a worker thread, a store failure `unavailable`."""
        try:
            return await asyncio.to_thread(read, *args, **kwargs)
        except StateError:
            raise WorkerError("unavailable") from None

    def _guarded[**P, R](self, read: Callable[P, R], *args: P.args, **kwargs: P.kwargs) -> R:
        try:
            return read(*args, **kwargs)
        except StateError:
            raise WorkerError("unavailable") from None

    def _row(self, session_id: str) -> WorkerChatRow | None:
        return worker_row(self._store, session_id)

    def _select(self, where: str, params: tuple[object, ...] = ()) -> list[WorkerChatRow]:
        with self._store._connection() as connection:
            found = connection.execute(
                f"SELECT {_COLUMNS} FROM worker_chats {where}", params
            ).fetchall()
        return [WorkerChatRow(*row) for row in found]

    def _open_rows(self) -> list[WorkerChatRow]:
        return self._select("WHERE ended_at IS NULL ORDER BY created_at,session_id")

    def _not_allowed(self, caller: str) -> bool:
        """Only ordinary Claude Code chats can hold the parent CLI grant."""
        return (
            self._row(caller) is not None
            or self._store.session_origin(caller) == "profile"
            or self._store.codex_session(caller) is not None
        )

    def _claim(self, caller: str, session_id: str, worktree_id: str, vault_id: str) -> None:
        """In one write: the tree has no worker and the caller fewer than the total, then the
        row."""
        with self._store._connection(write=True) as connection:
            if connection.execute(
                "SELECT 1 FROM worker_chats WHERE worktree_id=?", (worktree_id,)
            ).fetchone():
                raise WorkerError("worktree_taken")
            (count,) = connection.execute(
                "SELECT COUNT(*) FROM worker_chats WHERE parent_session=?", (caller,)
            ).fetchone()
            if count >= MAX_WORKERS_PER_CHAT:
                raise WorkerError("workers_used_up")
            connection.execute(
                f"INSERT INTO worker_chats ({_COLUMNS}) VALUES (?,?,?,?,?,NULL,NULL)",
                (session_id, caller, worktree_id, vault_id, self._now()),
            )

    def _refuse_ended(self, row: WorkerChatRow) -> None:
        """`chat_ended` with who ended it when the row has ended or a stop of this process is
        ending it. On the loop, so a stop that has begun is seen."""
        if row.ended_at is not None or row.session_id in self._ending:
            raise WorkerError(
                "chat_ended", ended_by=row.ended_by or self._ending.get(row.session_id)
            )

    def _delete(self, session_id: str) -> None:
        with self._store._connection(write=True) as connection:
            connection.execute("DELETE FROM worker_chats WHERE session_id=?", (session_id,))

    async def _forget(self, session_id: str) -> None:
        """Delete the row of a start that failed before `create`; logs on failure."""
        try:
            await asyncio.to_thread(self._delete, session_id)
        except Exception as exc:
            log.warning("worker chat row not deleted: %s", type(exc).__name__)

    def _forget_now(self, session_id: str) -> None:
        """`_forget` on the loop, for a start cancelled before `create`."""
        try:
            self._delete(session_id)
        except Exception as exc:
            log.warning("worker chat row not deleted: %s", type(exc).__name__)

    def _end(self, session_ids: Iterable[str], ended_by: str) -> int:
        """End the open rows among `session_ids`; how many."""
        ended = 0
        with self._store._connection(write=True) as connection:
            stamp = self._now()
            for session_id in session_ids:
                ended += connection.execute(
                    "UPDATE worker_chats SET ended_at=?,ended_by=? "
                    "WHERE session_id=? AND ended_at IS NULL",
                    (stamp, ended_by, session_id),
                ).rowcount
        return ended

    async def _end_quietly(self, session_id: str, ended_by: str) -> None:
        try:
            await asyncio.to_thread(self._end, (session_id,), ended_by)
        except Exception as exc:
            log.warning("worker chat not ended: %s", type(exc).__name__)

    async def _fail(self, session_id: str) -> None:
        """A worker that never got its first message: ended `'failed'`, never deleted."""
        await self._end_quietly(session_id, "failed")

    async def _held_off(self, session_id: str) -> None:
        """A send held by a Stop all or a stop: the row ends as the owner's stop."""
        self._ending.setdefault(session_id, "owner")
        await self._end_quietly(session_id, "owner")

    async def _live(self) -> int:
        """Every chat's open workers with an actor held: the cap is 3 at once in all."""
        rows = await self._read(self._open_rows)
        return sum(
            1
            for row in rows
            if row.session_id not in self._ending and self._manager.get(row.session_id)
        )

    def _vault_id(self) -> str:
        try:
            active = self._workspaces.resolve_active().workspace
        except Exception:
            raise WorkerError("vault_unavailable") from None
        if active.kind != "vault" or not active.persistent:
            raise WorkerError("vault_unavailable")
        return active.workspace_id

    def _settings_or_none(self) -> EffectiveSettings | None:
        """The settings when readable and not read-only, else None."""
        try:
            settings = self._settings.read()
        except Exception:
            return None
        return None if settings.document.read_only else settings

    async def _read_settings(self) -> EffectiveSettings | None:
        return await asyncio.to_thread(self._settings_or_none)

    async def _start_settings(self) -> tuple[AgentProvider, str]:
        settings = await self._read_settings()
        if settings is None:
            raise WorkerError("workers_off")
        chosen = settings.effective.get("chat.worker_agent", "claude")
        record = next((row for row in PROVIDERS if row.id == chosen), None)
        choice = str(settings.effective["chat.worker_mode"])
        # Invalid saved enums normally fall back to the default. Do not silently send work
        # to a different provider. An absent key is a legacy Claude Code preference.
        raw = settings.document.values or {}
        if (
            choice not in _CHOICES
            or record is None
            or raw.get("chat.worker_agent", record.id) != record.id
        ):
            raise WorkerError("workers_off")
        return record.id, choice

    async def _recheck_start(self, agent: AgentProvider, choice: str, admitted: int | None) -> None:
        if await self._start_settings() != (agent, choice):
            raise WorkerError("worker_mode_changed")
        if await asyncio.to_thread(self._holds) or (
            agent == "codex" and self._stop_count() != admitted
        ):
            raise WorkerError("workers_held")

    async def _send_settings(self) -> EffectiveSettings:
        # Follow-ups keep the bound agent, even when the default has since changed.
        settings = await self._read_settings()
        if settings is None or str(settings.effective["chat.worker_mode"]) not in _CHOICES:
            raise WorkerError("workers_off")
        if await asyncio.to_thread(self._holds):
            raise WorkerError("workers_held")
        return settings

    def check_codex(self, worker: WorkerChatRow, mode: str) -> None:
        """Recheck the worker on native launch, turn and approval, even on a window reopen."""
        current = self._row(worker.session_id)
        detail = self._store.worktree_details([worker.worktree_id]).get(worker.worktree_id)
        if (
            current is None
            or current.worktree_id != worker.worktree_id
            or current.parent_session != worker.parent_session
            or current.vault_id != worker.vault_id
            or not detail
            or detail["origin"] != "cli"
            or detail["owner_session"] != worker.parent_session
            or self._vault_id() != worker.vault_id
        ):
            raise StartError("bad_request", MSG_WORKER_UNREADABLE)
        settings = self._settings_or_none()
        if settings is None or not _codex_allowed(mode, settings):
            raise StartError("bad_request", "Check Worker permissions in Settings › Chat.")

    def _stop_count(self) -> int | None:
        try:
            return None if self._stops is None else self._stops()
        except Exception as exc:
            log.warning("worker chats held: %s", type(exc).__name__)
            return None

    def _holds(self) -> bool:
        """Whether starts are held now; unbound or failing holds. In a worker thread."""
        if self._held is None or self._stop_count() is None:
            return True
        try:
            return bool(self._held())
        except Exception as exc:
            log.warning("worker chats held: %s", type(exc).__name__)
            return True

    def _still_admitted(self, admitted: int | None, session_id: str) -> bool:
        """On the loop, right before a send: no Stop all ran since `admitted` and no stop of
        this process ended the worker."""
        return (
            admitted is not None
            and self._stop_count() == admitted
            and session_id not in self._ending
        )

    async def _send(self, session: WorkerSession, text: str) -> bool | None:
        try:
            return await session.send(text)
        except Exception as exc:
            log.warning("worker chat message not sent: %s", type(exc).__name__)
            return False

    async def _interrupt(self, session_id: str) -> None:
        """Interrupt the worker's actor whenever one is held; logs instead of raising."""
        session = self._manager.get(session_id)
        if session is None:
            return
        try:
            await session.interrupt()
        except Exception as exc:
            log.warning("worker chat interrupt failed: %s", type(exc).__name__)

    async def _close(self, session_id: str) -> None:
        """Close the worker's actor, waiting at most `CLOSE_S`; the close goes on after."""
        task = asyncio.ensure_future(self._manager.close(session_id))
        self._closing.add(task)
        task.add_done_callback(self._closed)
        try:
            await asyncio.wait_for(asyncio.shield(task), CLOSE_S)
        except TimeoutError:
            log.warning("worker chat close still running")
        except Exception as exc:
            log.warning("worker chat close failed: %s", type(exc).__name__)

    def _closed(self, task: asyncio.Task[None]) -> None:
        self._closing.discard(task)
        if not task.cancelled() and task.exception() is not None:
            log.warning("worker chat close failed: %s", type(task.exception()).__name__)


def _codex_allowed(mode: str, settings: EffectiveSettings) -> bool:
    # Claude's default mode cannot authorize unattended Codex reviews.
    return mode == "ask" or (
        mode == "auto_review" and settings.effective["chat.worker_mode"] == "auto"
    )


def _auto_allowed(settings: EffectiveSettings) -> bool:
    """A worker may run in auto mode: Worker chats or the default chat mode is Auto.
    The caller passes only readable, writable settings."""
    effective = settings.effective
    return effective["chat.worker_mode"] == "auto" or effective["chat.default_mode"] == "auto"
