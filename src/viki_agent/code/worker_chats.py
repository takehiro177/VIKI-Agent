"""The worker chats VIKI starts for a chat, in a worktree it made (`start`) or in its own folder
(`start_beside`): start, read, send, stop, and the spawn check that guards every worker.

The caller of `start` is the session id of a chat holding the agent CLI key
(`AgentGrant.session_id`); the service derives the rest. `start` refuses, in this order: a caller
that is a worker (any `worker_chats` row names it, ended or not), a profile session
(`SessionStore.session_origin`) or a chat on its own account, which lacks that key, `not_allowed`;
Settings › Chat › Worker chats (`chat.worker_mode`) off, unreadable or read-only `workers_off`; a
selected agent without server support `agent_unavailable`; the bound hold (`bind_hold`: Stop
all, the plan pause) holding starts, or unbound, or failing `workers_held`; a tree that is missing,
not of origin `cli` or owned by another chat `not_your_worktree`; not `ready` `worktree_not_ready`;
an active workspace that is not a persistent vault `vault_unavailable`; a message that is no turn
`invalid_input`. Then, under one asyncio lock:
`MAX_LIVE_WORKERS` others at work, across every chat (`_works`), `workers_full`; in one `BEGIN
IMMEDIATE` write, a row for the tree `worktree_taken` and `MAX_WORKERS_PER_CHAT` rows of the caller
`workers_used_up`, else the row is inserted; then the root (`SessionRoots.prepare`, whose codes pass
through), the worker's agent and mode (`worker_mode_changed`), the hold once more (`workers_held`)
and creation without a CLI key. A failure before creation deletes the row; from creation on, a row
is never deleted, only ended (`'failed'` for a chat that never got its first message), so every
later spawn of that session stays guarded.
The lock is released before the first message is sent.
The worker runs in auto mode only when both the setting and the caller do, else in its agent's ask
mode. One in auto mode is held to that at every later start and turn, also the window's
(`spawn_guard`, `check_worker`).

Right before each send (start's first message and `send`), with no await between the check and the
send, the Stop-all count read on entry must be unchanged and the row not ended by any stop of this
process; else nothing is sent, the row is ended as the owner's stop and the answer is
`workers_held`. `send` also refuses `unknown_chat` (not the caller's), `chat_ended` (with
`ended_by`), `workers_off`, `workers_held`, `invalid_input`, `worker_mode_changed` (the chat is in
auto mode and the setting or the caller's mode no longer allows it), `chat_busy` (a turn runs or
another message is on its way; agents at work in the background don't hold a message), and,
reopening a worker with no process under the lock, `chat_ended` again (a stop or an end came
meanwhile; nothing is reopened), `workers_full` and `chat_missing` (no transcript). A chat this
server can't run answers `agent_unavailable`. A send held after it reopened the actor closes that
actor, and answers `chat_ended` when the parent's stop is the cause.

Stops: the parent's `stop` interrupts, closes within `CLOSE_S` and ends the row `'chat'`
(idempotent); the owner's `stop_owner` and `stop_all` interrupt any actor (which bumps its
interrupt revision), keep the chat open unless an agent or a background command it started still
runs, which only a close ends, and end the row `'owner'`, never raising. A store failure
is `unavailable`. Errors carry codes only.

`start_beside` starts a chat that was handed work (`code/handovers.py`), through the same
admission from the live cap on. Its caller is any chat but a worker or a profile session, its agent
comes from the call, its row names no worktree, its root is the caller's primary folder (none when
the caller has none: both then run in the vault), the hold leaves the plan pause out for an agent
whose plan it does not measure (`Provider.plan_pause`) or does not know yet (`_plan_counts`), and
its mode is `handover_mode`'s, `plan_mode` when no mode is strict enough. A `send` is held to that
mode of now, and so is work without questions (auto) at every later start, also the window's
(`spawn_guard`, `check_worker`). Such a chat counts as at work until its work has ended
(`bind_handovers`' `spare`), and again while something runs in it, not while it is only open: the
window holds the chat of every card on screen. A start and each send first close the ones that are
done, oldest first, until at most `MAX_LIVE_WORKERS` have a process. `check_beside` makes the
refusals of such a start before the owner is asked about it.

One started with the role `review` only reads: a frozen copy of the asking chat's folder
(`review_folders`), with no root of its own, in the one mode its driver holds to reading
(`Provider.reader_mode`), so no mode rule applies to it. Its row says so for good, and every start
and every turn asks the row again, also the window's (`launch`, `check_worker`). The copy is made
inside that start or turn (`reading`): when there is none, and anew for each `send`. The chat then
already counts as at work and can be stopped; a refused copy or a stop meanwhile sends nothing.
"""

from __future__ import annotations

import asyncio
import contextlib
import logging
import time
import uuid
from collections.abc import Awaitable, Callable, Iterable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from functools import partial
from pathlib import Path
from typing import Any, Literal, NamedTuple, Protocol, get_args

from viki_agent.code.review_copy import CopyRefused
from viki_agent.code.review_folders import ReviewFolders
from viki_agent.code.session_roots import NamedFolder, RootError
from viki_agent.code.worktrees import WorktreeView
from viki_agent.domain import ActiveWorkspace, EffectiveSettings, Workspace
from viki_agent.drivers.base import StartError
from viki_agent.drivers.provider import AgentProvider, ModeReach
from viki_agent.drivers.roster import PROVIDERS, lookup, provider
from viki_agent.messaging.bot_fence import FenceRoots, WriteFence
from viki_agent.session import FolderLost, ReaderLaunch, WorkerLaunch, now_iso
from viki_agent.state import Prefs
from viki_agent.storage import (
    SessionRootRow,
    SessionStore,
    StateError,
    patiently,
    patiently_on_loop,
)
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
    "Push, open pull requests or change GitHub only when the task asks for it.\n\n"
)
MSG_WORKER_STORE_BUSY = "The app store is busy, so this worker chat can't start. Send again."
MSG_WORKER_UNREADABLE = (
    "This worker chat's worktree or vault can't be read, so it can't start. "
    "Check the worktree in Projects, then send again."
)
MSG_WORKER_ASKER_NOT_AUTO = (
    "The chat that handed over this work is no longer in Auto or Approve for me, so {agent} can't "
    "approve its own requests here. Put that chat back, then send again."
)
MSG_WORKER_FOLDER_LOST = (
    "The chat that handed over this work can no longer change this folder, so this chat can't "
    "either. Share the project with vault chats again, then send again."
)
MSG_REVIEW_STOPPED = "This check was stopped before it began, so nothing was sent."
Role = Literal["work", "review"]
# What **Worker chats** may be set to besides Off, and how far each lets a worker go.
_CHOICES: Mapping[str, ModeReach] = {"ask": "ask", "auto": "auto"}
_COLUMNS = "session_id,parent_session,worktree_id,vault_id,created_at,ended_at,ended_by,role"


class WorkerError(RuntimeError):
    """A refused worker operation; `code` names it, `ended_by` goes with `chat_ended`."""

    def __init__(
        self, code: str, *, ended_by: str | None = None, agent: AgentProvider | None = None
    ) -> None:
        super().__init__(code)
        self.code = code
        self.ended_by = ended_by
        self.agent: AgentProvider | None = agent


class WorkerChatRow(NamedTuple):
    session_id: str
    parent_session: str
    worktree_id: str | None  # None: it runs in the asking chat's own folder
    vault_id: str
    created_at: str
    ended_at: str | None
    ended_by: str | None
    role: Role


@dataclass(frozen=True)
class WorkerStart:
    """A started worker: `delivery` "unknown" when its first message's write failed partway."""

    session_id: str
    worktree_id: str | None
    delivery: Literal["sent", "unknown"]


class Cleared(NamedTuple):
    """A start beside the asking chat that nothing refuses."""

    must_ask: bool  # the owner agrees to it first
    folder: Path | None = None  # the one project or worktree it is for; None: the caller's own


@dataclass(frozen=True)
class _Launch:
    """What a start settled before it takes the lock; `own` None for Claude Code, which runs on
    `account`, None for the folder's pick."""

    caller: str
    session_id: str
    worktree_id: str | None
    vault_id: str
    text: str
    own: AgentWorkers | None
    mode: str
    model: str | None = None
    effort: str | None = None
    account: str | None = None
    role: Role = "work"


class WorkerSession(Protocol):
    """What the service reaches of `SessionActor`."""

    @property
    def live(self) -> bool: ...
    @property
    def busy(self) -> bool: ...
    @property
    def waiting(self) -> bool: ...
    @property
    def agents(self) -> int: ...
    @property
    def background(self) -> bool: ...
    async def send(self, text: str) -> bool | None: ...
    async def interrupt(self) -> None: ...


@dataclass(frozen=True)
class AgentWorkers:
    """The window's existing agent account and scoped session factory."""

    agent: AgentProvider
    scope: str
    ready: Callable[[], Awaitable[bool]]
    attach: Callable[[str], WorkerSession]


class WorkerHost(Protocol):
    """What the service reaches of `SessionManager`."""

    def get(self, session_id: str) -> WorkerSession | None: ...
    async def create_patiently(
        self, session_id: str, *, agent_cli: bool = False
    ) -> WorkerSession: ...
    def open(
        self, session_id: str, *, profile: bool | None = None, agent_cli: bool = False
    ) -> WorkerSession: ...
    def choose_account(self, session_id: str, account: str | None) -> None: ...
    async def close(self, session_id: str, *, idle_only: bool = False) -> None: ...


class WorkerState(Protocol):
    def remember(self, session_id: str, **changes: Any) -> object: ...
    def prefs(self, session_id: str) -> Prefs: ...


class WorkerRoots(Protocol):
    async def prepare(
        self, session_id: str, workspace_id: str, worktree_id: str | None
    ) -> object: ...
    async def continue_in(self, source_id: str, target_id: str) -> object: ...
    async def resolve(self, session_id: str) -> Path | None: ...
    def beside(self, session_id: str) -> tuple[Path, ...]: ...
    def named(self, session_id: str, folder: str) -> NamedFolder | None: ...
    def reaches(self, session_id: str, root: SessionRootRow) -> bool: ...


class WorkerTrees(Protocol):
    def view(self, worktree_id: str) -> WorktreeView | None: ...


class WorkerVaults(Protocol):
    def resolve_active(self) -> ActiveWorkspace: ...
    def get(self, workspace_id: str) -> Workspace: ...


class WorkerSettings(Protocol):
    def read(self) -> EffectiveSettings: ...


def _reach(reach: ModeReach) -> int:
    return get_args(ModeReach).index(reach)  # listed lowest first


def handover_mode(
    asking: AgentProvider, mode: str, agent: AgentProvider, setting: str
) -> str | None:
    """The mode `agent` runs in for a chat of `asking` in `mode`: the one that reaches furthest
    without passing that chat, **Hand work to other agents** (`setting`) or auto. None when there
    is none that strict, or when `mode` is unknown."""
    record = provider(agent)
    reach = provider(asking).modes.get(mode)
    choice = _CHOICES.get(setting)
    if reach is None or choice is None or record.worker_modes is None:
        return None
    limit = min(_reach(reach), _reach(choice))
    usual = record.worker_modes.values()
    fits = [
        (level, name in usual, name)
        # `OwnChats.attach_row` opens a worker in its usual modes only.
        for name in (usual if record.own_account else record.modes)
        if (level := _reach(record.modes[name])) <= limit
    ]
    return max(fits)[2] if fits else None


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


MSG_WORKERS_UNAVAILABLE = (
    "Worker chats aren't available in this launch, so this worker chat can't start. "
    "Restart VIKI Agent, then open it again."
)


def worker_row(store: SessionStore, session_id: str) -> WorkerChatRow | None:
    """Also used when attaching a chat from the window, including after a stop."""
    with store._connection() as connection:
        found = connection.execute(
            f"SELECT {_COLUMNS} FROM worker_chats WHERE session_id=?", (session_id,)
        ).fetchone()
    return None if found is None else WorkerChatRow(*found)


def worker_sessions(store: SessionStore) -> set[str]:
    """The session id of every worker chat. Blocks."""
    with store._connection() as connection:
        rows = connection.execute("SELECT session_id FROM worker_chats").fetchall()
    return {session_id for (session_id,) in rows}


class WorkerChats:
    """Worker chats over the store's `worker_chats` table. `start`, `send` and the stops run on
    the event loop and reach the store in worker threads except for actor attachment.
    `row`, `rows`, `running` and `started_since` read it on the caller's thread.
    `spawn_guard` blocks (call it in a thread).
    `exists(session_id)` says whether a transcript exists (`catalog.exists`), asked in a worker
    thread; `now` stamps rows; `claude_homes` (`bot_fence.claude_code_homes`) go into every
    worker's fence and guard; `account_of(caller)` is the Claude account a caller runs on, which
    a chat of its own agent that it hands work to runs on too; `copies` are what reviewing chats
    read, None where none can be made."""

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
        agents: Mapping[AgentProvider, AgentWorkers | None],
        now: Callable[[], str] = now_iso,
        claude_homes: tuple[Path, ...] = (),
        account_of: Callable[[str], str | None] = lambda _session_id: None,
        copies: ReviewFolders | None = None,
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
        self._agents: Mapping[AgentProvider, AgentWorkers | None] = agents
        self._now = now
        self._claude_homes = claude_homes
        self._account_of = account_of
        self._copies = copies
        self._renew: set[str] = set()  # reviewers whose next turn needs a new copy
        self._refused: dict[str, str] = {}  # why a reviewer's copy was refused, till it is told
        self._lock = asyncio.Lock()
        self._held: Callable[..., bool] | None = None
        self._stops: Callable[[], int] | None = None
        self._plan_of: Callable[[str], Mapping[str, object] | None] = lambda _session_id: None
        # Workers a stop of this process ended or is ending, to who: set on the loop before the
        # stop's first await, so a send's last check sees it. Rows are end-only, so it stays true.
        self._ending: dict[str, str] = {}
        # Workers a message is on its way to: `busy` counts from the turn it starts.
        self._sending: set[str] = set()
        self._closing: set[asyncio.Task[None]] = set()
        self._spare: Callable[[str], bool] = lambda _session_id: False
        self._stopped: Callable[[str], None] = lambda _session_id: None

    def bind_hold(
        self,
        held: Callable[..., bool],
        stops: Callable[[], int],
        plan_of: Callable[[str], Mapping[str, object] | None] = lambda _session_id: None,
    ) -> None:
        """Bind whether VIKI's starts in a project are held now (`starts_held`, asked with
        `plan=False` for a handed-over chat whose agent spends another plan), how many Stop alls
        ran since launch (`stop_alls`) and the plan reading of the Claude account a chat runs on,
        or that a Claude chat it starts would."""
        self._held = held
        self._stops = stops
        self._plan_of = plan_of

    def bind_handovers(self, spare: Callable[[str], bool], stopped: Callable[[str], None]) -> None:
        """Bind whether a chat without a worktree has given its result, so that it may be closed to
        make room, and who is told, on the loop, that a stop reached a worker."""
        self._spare = spare
        self._stopped = stopped

    async def start(self, caller: str, worktree_id: str, message: str) -> WorkerStart:
        """Start a worker in the caller's ready tree and send it `message` after the preface."""
        admitted = self._stop_count()
        if (
            await self._read(self._not_allowed, caller)
            or await self._read(self._store.provider_of, caller) is not None
        ):
            raise WorkerError("not_allowed")
        agent, choice = await self._start_settings()
        own = self._agent(agent)
        modes = provider(agent).worker_modes
        if modes is None:
            raise WorkerError("workers_off")
        if await self._read(self._holds_start, caller, agent, worktree_id):
            raise WorkerError("workers_held")
        tree = await self._read(self._worktrees.view, worktree_id)
        if tree is None or tree.origin != "cli" or tree.owner_session != caller:
            raise WorkerError("not_your_worktree")
        if tree.state != "ready":
            raise WorkerError("worktree_not_ready")
        vault_id = await asyncio.to_thread(self._vault_id)
        text = WORKER_PREFACE + _turn(message)
        _turn(text)
        auto = choice == "auto" and await self._read(self._asks_in_auto, caller)

        async def recheck() -> None:
            await self._recheck_start(caller, agent, choice, admitted, worktree_id)
            if auto and not await self._read(self._asks_in_auto, caller):
                raise WorkerError("worker_mode_changed")

        mode = modes["auto" if auto else "ask"]
        place = partial(
            self._roots.prepare, workspace_id=tree.workspace_id, worktree_id=worktree_id
        )
        return await self._launch(
            _Launch(caller, str(uuid.uuid4()), worktree_id, vault_id, text, own, mode),
            admitted,
            recheck,
            place,
        )

    async def start_beside(
        self,
        caller: str,
        session_id: str,
        message: str,
        *,
        agent: AgentProvider,
        model: str | None = None,
        effort: str | None = None,
        role: Role = "work",
        folder: str | None = None,
    ) -> WorkerStart:
        """Start `session_id`, a chat of `agent`, and send it `message` as it is. It gets the
        caller's folders, or only the project or worktree at `folder`, the path `check_beside`
        answered, and for a `review` a copy of the first."""
        admitted = self._stop_count()
        own, choice, mode, vault_id = await self._admit_beside(caller, message, agent, role)
        named = await self._named(caller, folder)
        if folder is not None and (named is None or str(named.path) != folder):
            # Gone since the owner agreed to it: what holds that path now is another folder.
            raise WorkerError("unknown_folder")
        rooted = await self._read(self._store.get_session_root, caller) is not None
        asking, _ = await self._read(self._asking, caller)
        account = self._account_of(caller) if asking == agent else None

        async def recheck() -> None:
            await self._recheck_start(caller, agent, choice, admitted)
            if role == "work" and (
                await self._read(self._mode_beside, caller, agent, choice) != mode
            ):
                raise WorkerError("worker_mode_changed")

        async def place(target: str) -> None:
            if named is not None:
                await self._roots.prepare(target, named.workspace_id, named.worktree_id)
            elif rooted and role == "work":
                await self._roots.continue_in(caller, target)

        return await self._launch(
            _Launch(
                caller,
                session_id,
                None,
                vault_id,
                message,
                own,
                mode,
                model,
                effort,
                account,
                role,
            ),
            admitted,
            recheck,
            place,
        )

    async def _named(self, caller: str, folder: str | None) -> NamedFolder | None:
        """The one project or worktree that work goes to, None for the caller's own folders."""
        if folder is None:
            return None
        try:
            return await self._read(self._roots.named, caller, folder)
        except RootError, StartError:
            raise WorkerError("unknown_folder") from None

    async def works_in(self, caller: str, session_id: str, folder: str) -> bool:
        """Whether a chat the caller handed work to runs in the folder that `folder` names."""
        named = await self._named(caller, folder)
        root = await self._read(self._store.get_session_root, session_id)
        if named is None or root is None:
            return named is root
        return (named.workspace_id, named.worktree_id) == (
            root["workspace_id"], root["worktree_id"],
        )  # fmt: skip

    def _check_folder(self, row: WorkerChatRow) -> None:
        """Blocks. Refuse (`FolderLost`) a chat that was handed work for one project or worktree
        once the chat that asked can't change that one any more, as when its project is no longer
        shared."""
        if row.worktree_id is not None:
            return
        root = self._store.get_session_root(row.session_id)
        if root is not None and not self._roots.reaches(row.parent_session, root):
            raise FolderLost("bad_request", MSG_WORKER_FOLDER_LOST)

    async def check_beside(
        self,
        caller: str,
        message: str,
        agent: AgentProvider,
        role: Role = "work",
        folder: str | None = None,
    ) -> Cleared:
        """Refuse a `start_beside` that cannot happen now. Else the owner must agree to it first
        under Ask, and under Auto for a caller that itself asks before it changes something or
        while the plan is not known (`_plan_counts`). Starts and closes nothing."""
        _, choice, _, vault_id = await self._admit_beside(caller, message, agent, role)
        named = await self._named(caller, folder)
        if sum(works for _, _, works in await self._others()) >= MAX_LIVE_WORKERS:
            raise WorkerError("workers_full")
        if len(await self._read(self.rows, caller)) >= MAX_WORKERS_PER_CHAT:
            raise WorkerError("workers_used_up")
        if role == "review":
            await self._check_copy(caller, vault_id, named)
        must_ask = (
            _CHOICES[choice] != "auto"
            or not await self._read(self._asks_in_auto, caller)
            or (
                provider(agent).plan_pause
                and not await self._read(self._plan_counts, caller, agent, caller)
            )
        )
        return Cleared(must_ask, None if named is None else named.path)

    async def _admit_beside(
        self, caller: str, message: str, agent: AgentProvider, role: Role
    ) -> tuple[AgentWorkers | None, str, str, str]:
        """What a `start_beside` needs before the live cap: the agent's factory, the setting, the
        mode and the vault."""
        if await self._read(self._not_allowed, caller):
            raise WorkerError("not_allowed")
        _, choice = await self._start_settings(agent)
        own = self._agent(agent)
        if role == "review":
            mode = provider(agent).reader_mode
            if mode is None:
                raise WorkerError("worker_unsupported")
            if self._copies is None:
                raise WorkerError("workers_off")
        else:
            if provider(agent).worker_modes is None:
                raise WorkerError("worker_unsupported")
            mode = await self._read(self._mode_beside, caller, agent, choice)
            if mode is None:
                raise WorkerError("plan_mode")
        if await self._read(self._holds_start, caller, agent, None):
            raise WorkerError("workers_held")
        vault_id = await asyncio.to_thread(self._vault_id)
        _turn(message)
        return own, choice, mode, vault_id

    async def _launch(
        self,
        new: _Launch,
        admitted: int | None,
        recheck: Callable[[], Awaitable[None]],
        place: Callable[[str], Awaitable[object]],
    ) -> WorkerStart:
        """The part of a start both kinds share: claim a row, place and create the chat, send."""
        session_id, own = new.session_id, new.own
        # A failed start after binding still owns its tree. Check the account before
        # claiming it, without holding up other workers while the native probe runs.
        if own is not None and not await own.ready():
            raise WorkerError("agent_unavailable", agent=own.agent)
        async with self._lock:
            if await self._full():
                raise WorkerError("workers_full")
            # Both account preflight and the wait for another worker can outlast a change.
            await recheck()
            await self._read(self._claim, new)
            try:
                await place(session_id)
                await recheck()
                if own is None:
                    chosen = {"model": new.model, "effort": new.effort}
                    await asyncio.to_thread(
                        self._state.remember,
                        session_id,
                        new_session=True,
                        mode=new.mode,
                        **{name: value for name, value in chosen.items() if value is not None},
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
                if own is None:
                    if new.worktree_id is None:
                        self._manager.choose_account(session_id, new.account)
                    session = await self._manager.create_patiently(session_id, agent_cli=False)
                else:
                    # Bind after root preparation. Once the binding can commit, keep the worker
                    # guard even if attachment fails: whoever attaches this chat reads its row,
                    # so it never inherits the agent's ordinary permissions.
                    await patiently(
                        self._store.create_provider_session,
                        own.agent,
                        session_id,
                        own.scope,
                        new.model,
                        self._now(),
                        effort=new.effort,
                        mode=new.mode,
                    )
                    session = await patiently_on_loop(self._store, partial(own.attach, session_id))
            except Exception as exc:
                log.warning("worker chat not created: %s", type(exc).__name__)
                await self._fail(session_id)
                raise WorkerError("not_sent") from None
        if not self._still_admitted(admitted, session_id):
            await self._held_off(session_id)
            await self._close(session_id)
            raise WorkerError("workers_held")
        sent = await self._send(session_id, session, new.text)
        if sent is False:
            stopped = session_id in self._ending  # a stop came while it was being sent
            await (self._held_off if stopped else self._fail)(session_id)
            await self._close(session_id)
            refused = self._refused.pop(session_id, "not_sent")
            raise WorkerError("workers_held" if stopped else refused)
        return WorkerStart(session_id, new.worktree_id, "sent" if sent else "unknown")

    async def send(self, caller: str, session_id: str, message: str) -> Literal["sent", "unknown"]:
        """Send `message` to the caller's idle worker, reopening it when closed."""
        admitted = self._stop_count()
        row = await self._read(self._row, session_id)
        if row is None or row.parent_session != caller:
            raise WorkerError("unknown_chat")
        self._refuse_ended(row)
        binding = await self._read(self._store.provider_session, session_id)
        agent: AgentProvider = "claude" if binding is None else binding["provider"]
        # A chat that was handed work stays on its account, whatever its folder's pick is now.
        held = partial(self._holds_start, caller, agent, row.worktree_id, session_id)
        settings = await self._send_settings(held)
        text = _turn(message)
        own = self._agents.get(agent)
        if binding is not None:
            if own is None or binding["scope"] != own.scope:
                raise WorkerError("agent_unavailable", agent=agent)
            if not binding["thread_id"]:
                raise WorkerError("chat_missing")
            # AppState.prefs normalizes unknown modes against Claude defaults.
            stored = await self._read(self._store.get, session_id)
            if stored is None:
                raise WorkerError("worker_mode_changed")
            mode = stored["mode"]
        else:
            if agent not in self._agents:
                raise WorkerError("worker_unsupported")
            mode = (await self._read(self._state.prefs, session_id)).mode

        async def check_mode(current: EffectiveSettings) -> None:
            if binding is not None and not _own_mode_allowed(agent, mode, row.role, current):
                raise WorkerError("worker_mode_changed")
            if row.role == "review":
                return  # it has one mode, which holds it to reading
            if binding is None and mode == "auto" and not _auto_allowed(current):
                raise WorkerError("worker_mode_changed")
            if row.worktree_id is None:
                # The asking chat may be in a stricter mode than when it started this one.
                setting = str(current.effective["chat.worker_mode"])
                allowed = await self._read(self._mode_beside, caller, agent, setting)
                if allowed is None:
                    raise WorkerError("plan_mode")
                modes = provider(agent).modes
                if mode not in modes or _reach(modes[mode]) > _reach(modes[allowed]):
                    raise WorkerError("worker_mode_changed")
            elif provider(agent).modes.get(mode) == "auto" and not (
                await self._read(self._asks_in_auto, caller)
            ):
                raise WorkerError("worker_mode_changed")

        await check_mode(settings)
        try:
            await self._read(self._check_folder, row)
        except StartError:
            await self._close(session_id, idle_only=True)  # its process still can change it
            raise WorkerError("folder_lost") from None
        session = self._idle_session(session_id)
        reopened = False
        if session is None or not session.live or row.worktree_id is None:
            async with self._lock:
                current = await self._read(self._row, session_id)
                if current is None:
                    raise WorkerError("unknown_chat")
                self._refuse_ended(current)  # a stop or an end while the lock was waited for
                if await self._full(session_id):
                    raise WorkerError("workers_full")
                session = self._idle_session(session_id)
                if session is None or not session.live:
                    if (
                        session is None
                        and binding is None
                        and not await asyncio.to_thread(self._exists, session_id)
                    ):
                        raise WorkerError("chat_missing")
                    await check_mode(await self._send_settings(held))
                    self._refuse_ended(current)  # a stop that landed during the awaits above
                    if session is not None:
                        pass  # still held after its process ended: the send starts a new one
                    elif binding is None:
                        session = self._manager.open(session_id, profile=False, agent_cli=False)
                    else:
                        assert own is not None
                        try:
                            session = await patiently_on_loop(
                                self._store, partial(own.attach, session_id)
                            )
                        except Exception:
                            raise WorkerError("agent_unavailable", agent=agent) from None
                    reopened = True
        if not reopened:
            await check_mode(await self._send_settings(held))
        if not self._still_admitted(admitted, session_id):
            if self._ending.get(session_id) == "chat":  # `stop` ends the row itself
                if reopened:
                    await self._close(session_id)
                raise WorkerError("chat_ended", ended_by="chat")
            await self._held_off(session_id)
            if reopened:
                await self._close(session_id)
            raise WorkerError("workers_held")
        self._idle_session(session_id)  # another send may have passed the awaits above first
        if row.role == "review":
            self._refused.pop(session_id, None)
            self._renew.add(session_id)
        try:
            sent = await self._send(session_id, session, text)
        finally:
            self._renew.discard(session_id)
        if sent is False:
            refused = self._refused.pop(session_id, "not_sent")
            raise WorkerError("workers_held" if session_id in self._ending else refused)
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
        self._stopped(session_id)
        await self._close(session_id)
        await self._read(self._end, (session_id,), "chat")
        ended = await self._read(self._row, session_id)
        return row if ended is None else ended

    async def stop_owner(self, session_id: str) -> bool:
        """The owner's Stop of one worker: stop its work (`_halt`), end the row `'owner'`; whether
        this call ended it. Logs instead of raising."""
        try:
            row = await asyncio.to_thread(self._row, session_id)
        except Exception as exc:
            log.warning("worker chat not stopped: %s", type(exc).__name__)
            return False
        if row is None or row.ended_at is not None:
            return False
        self._ending.setdefault(session_id, "owner")
        await self._halt(session_id, tell=True)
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
        if not ids:
            return 0
        await asyncio.gather(*(self._halt(session_id, tell=True) for session_id in ids))
        try:
            return await asyncio.to_thread(self._end, ids, "owner")
        except Exception as exc:
            log.warning("worker chats not stopped: %s", type(exc).__name__)
            return 0

    def withdraw(self, session_id: str) -> None:
        """Hold back a start or a send under way for this worker: it sends nothing more. For a
        call that ended before its worker's row could be stopped."""
        self._ending.setdefault(session_id, "owner")

    def session(self, session_id: str) -> WorkerSession | None:
        """The worker's actor when one is held (for `worker_read.row_view`)."""
        return self._manager.get(session_id)

    def sending(self, session_id: str) -> bool:
        """A message to the worker is on its way (for `worker_read.row_view`)."""
        return session_id in self._sending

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
        """The open rows whose chat is at work (`_works`), oldest first."""
        return [
            row
            for row in self._guarded(self._open_rows)
            if (held := self._manager.get(row.session_id)) is not None and self._works(row, held)
        ]

    def started_since(self, since: datetime) -> list[str]:
        """The workers started at or after `since`, newest first, at most `MAX_STARTED`."""
        rows = self._guarded(
            self._select,
            "WHERE created_at>=? ORDER BY created_at DESC,session_id DESC LIMIT ?",
            (_stamp(since), MAX_STARTED),
        )
        return [row.session_id for row in rows]

    async def launch(self, session_id: str) -> WorkerLaunch | ReaderLaunch | None:
        """What a worker's next start or turn runs with (`spawn_guard`), a reviewer's copy in
        place."""
        found = await asyncio.to_thread(self.spawn_guard, session_id)
        if isinstance(found, ReaderLaunch):
            await self.reading(session_id)
        return found

    async def reading(self, session_id: str) -> Path:
        """A reviewer's folder, its copy in place: made now when there is none, as after the chat
        was closed, or when `send` wants a new one. Asked inside each start and turn of the chat,
        so no reply runs in it; a refused copy or a stop meanwhile refuses that turn
        (`StartError`)."""
        if self._copies is None:
            raise StartError("bad_request", MSG_WORKER_UNREADABLE)
        folder, held = self._copies.folder(session_id), self._manager.get(session_id)
        if (held is not None and held.busy) or (
            session_id not in self._renew and await self._copies.ready(session_id)
        ):
            return folder
        self._renew.discard(session_id)
        stopped = session_id in self._ending  # by a stop that came before
        try:
            await self._copies.make(session_id, *await self._copied_folder(session_id))
        except CopyRefused as exc:
            self._refused[session_id] = exc.code
            raise StartError("bad_request", str(exc)) from None
        if session_id in self._ending and not stopped:
            raise StartError("bad_request", MSG_REVIEW_STOPPED)
        return folder

    async def _check_copy(self, caller: str, vault_id: str, named: NamedFolder | None) -> None:
        """Refuse a review of a folder that no copy can be made of, before the owner is asked
        about it."""
        assert self._copies is not None  # `_admit_beside`, just now
        try:
            if named is None:
                folder, _ = await self._folder_to_copy(caller, vault_id)
            else:
                folder = named.path
            await self._copies.check(folder)
        except CopyRefused as exc:
            raise WorkerError(exc.code) from None
        except StartError:
            raise WorkerError("not_sent") from None

    async def _copied_folder(self, session_id: str) -> tuple[Path, str | None]:
        """What a reviewer reads a copy of: the folder its own root names, else the asking
        chat's."""
        try:
            row = await asyncio.to_thread(self._row, session_id)
            root = await asyncio.to_thread(self._store.get_session_root, session_id)
        except StateError:
            row = root = None
        if row is None:
            raise StartError("bad_request", MSG_WORKER_UNREADABLE)
        await asyncio.to_thread(self._check_folder, row)
        chat = row.parent_session if root is None else session_id
        return await self._folder_to_copy(chat, row.vault_id)

    async def _folder_to_copy(self, asking: str, vault_id: str) -> tuple[Path, str | None]:
        """The asking chat's primary folder, else the vault, and the commit an app-made worktree
        there started from."""
        try:
            root = await self._roots.resolve(asking)
            return await asyncio.to_thread(self._with_base, asking, vault_id, root)
        except StartError:
            raise
        except Exception as exc:
            log.warning("asking chat's folder not readable: %s", type(exc).__name__)
            raise StartError("bad_request", MSG_WORKER_UNREADABLE) from None

    def _with_base(self, asking: str, vault_id: str, root: Path | None) -> tuple[Path, str | None]:
        if root is None:
            if self._vault_id() != vault_id:
                raise StartError("bad_request", MSG_WORKER_UNREADABLE)
            return Path(self._workspaces.get(vault_id).root.display), None
        pinned = self._store.get_session_root(asking)
        tree_id = None if pinned is None else pinned["worktree_id"]
        tree = None if tree_id is None else self._worktrees.view(tree_id)
        # A worktree the app only took over has no start of its own on record.
        return root, None if tree is None or tree.origin == "adopted" else tree.base_oid

    def copied_at(self, session_id: str) -> str | None:
        """When a reviewer's newest copy was made."""
        return None if self._copies is None else self._copies.made_at(session_id)

    async def moved(self, session_id: str, copied_at: str) -> list[str] | None:
        """The files of the asking chat's folder that changed since a reviewer's copy of
        `copied_at`; None when that can't be told, whatever the reason: a review's result waits
        for this answer."""
        if self._copies is None:
            return None
        try:
            root, _ = await self._copied_folder(session_id)
            return await self._copies.moved(session_id, root, copied_at)
        except StartError:
            return None
        except Exception as exc:
            log.warning("changes since a review's copy not read: %s", type(exc).__name__)
            return None

    def spawn_guard(self, session_id: str) -> WorkerLaunch | ReaderLaunch | None:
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
        if row.role == "review":
            mode = provider("claude").reader_mode
            if self._copies is None or mode is None:
                raise StartError("bad_request", MSG_WORKER_UNREADABLE)
            return ReaderLaunch(self._copies.folder(session_id), mode)
        try:
            vault = Path(self._workspaces.get(row.vault_id).root.display)
            folder = self._folder(row, vault)
            # One in a worktree of its own gets no other folder.
            beside = () if row.worktree_id is not None else self._roots.beside(session_id)
            self._check_folder(row)
            settings = self._settings_or_none()
            auto = (
                settings is not None
                and _auto_allowed(settings)
                and self._auto_beside(row, "claude", settings)
            )
        except StartError:
            raise  # one of its folders, by its own words
        except Exception as exc:
            log.warning("worker chat not readable: %s", type(exc).__name__)
            raise StartError("bad_request", MSG_WORKER_UNREADABLE) from None
        if folder is None:
            raise StartError("bad_request", MSG_WORKER_UNREADABLE)
        fence = WriteFence.for_worker(
            FenceRoots(
                cwd=folder,
                vault=vault,
                app_memory=self._data_dir / BOT_MEMORY_FOLDER,
                claude_homes=self._claude_homes,
                beside=beside,
            )
        )
        return WorkerLaunch(fence, auto)

    def _folder(self, row: WorkerChatRow, vault: Path) -> Path | None:
        """Where the worker runs: its worktree, or the root it shares with the chat that asked,
        which without one runs in the vault. None for a tree that is gone or another vault."""
        if row.worktree_id is not None:
            tree = self._worktrees.view(row.worktree_id)
            return None if tree is None else Path(tree.path)
        root = self._store.get_session_root(row.session_id)
        if root is not None:
            return Path(root["display_root"])
        return vault if self._vault_id() == row.vault_id else None

    def _mode_beside(self, caller: str, agent: AgentProvider, setting: str) -> str | None:
        return handover_mode(*self._asking(caller), agent, setting)

    def _auto_beside(
        self, row: WorkerChatRow, agent: AgentProvider, settings: EffectiveSettings
    ) -> bool:
        """Whether a worker may still run without asking: the asking chat's mode reaches auto now
        and, for a chat that was handed its work, so does the setting. What the setting means for
        one in a worktree is `_auto_allowed`'s and `_own_mode_allowed`'s to say."""
        if row.worktree_id is not None:
            return self._asks_in_auto(row.parent_session)
        setting = str(settings.effective["chat.worker_mode"])
        mode = self._mode_beside(row.parent_session, agent, setting)
        return mode is not None and provider(agent).modes[mode] == "auto"

    def _asks_in_auto(self, caller: str) -> bool:
        """Whether the asking chat itself runs without asking now."""
        asking, mode = self._asking(caller)
        reach = provider(asking).modes.get(mode)
        return reach is not None and _reach(reach) >= _reach("auto")

    def _asking(self, caller: str) -> tuple[AgentProvider, str]:
        """The agent of a chat that hands work over, and its mode now."""
        agent: AgentProvider = self._store.provider_of(caller) or "claude"
        # `prefs` puts the default in place of a mode it does not know, which would guess here.
        stored = self._store.get(caller)
        return agent, self._state.prefs(caller).mode if stored is None else stored["mode"]

    def _plan_counts(self, caller: str, agent: AgentProvider, chat: str) -> bool:
        """Whether the plan pause is asked about work that `caller` hands to `agent`. It holds
        while no chat of that agent has reported the plan in this launch. A caller of that agent
        brings the report itself. For one of another agent it would wait for a report that may
        never come, so until there is one the owner agrees to each start (`check_beside`)."""
        return provider(agent).plan_pause and (
            provider(self._asking(caller)[0]).plan_pause or self._plan_of(chat) is not None
        )

    def _holds_start(
        self,
        caller: str,
        agent: AgentProvider,
        worktree_id: str | None,
        session_id: str | None = None,
    ) -> bool:
        """Whether work of `caller`'s is held now; unbound or failing holds. In a worker thread.
        A worker in a worktree starts on its project's Claude account and a chat beside its caller
        on the caller's; once it is there (`session_id`), it stays on its own."""
        if self._held is None or self._stop_count() is None:
            return True
        chat = session_id or caller
        if worktree_id is not None and session_id is None:
            tree = self._worktrees.view(worktree_id)
            held = partial(self._held, None if tree is None else tree.workspace_id, None)
        elif worktree_id is not None or self._plan_counts(caller, agent, chat):
            held = partial(self._held, reading=partial(self._plan_of, chat))
        else:
            held = partial(self._held, plan=False)
        try:
            return bool(held())
        except Exception as exc:
            log.warning("worker chats held: %s", type(exc).__name__)
            return True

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
        """Work goes one level down, and only from an ordinary chat."""
        return self._row(caller) is not None or self._store.session_origin(caller) == "profile"

    def _claim(self, new: _Launch) -> None:
        """In one write: the tree has no worker and the caller fewer than the total, then the
        row."""
        with self._store._connection(write=True) as connection:
            if connection.execute(
                "SELECT 1 FROM worker_chats WHERE worktree_id=?", (new.worktree_id,)
            ).fetchone():
                raise WorkerError("worktree_taken")
            (count,) = connection.execute(
                "SELECT COUNT(*) FROM worker_chats WHERE parent_session=?", (new.caller,)
            ).fetchone()
            if count >= MAX_WORKERS_PER_CHAT:
                raise WorkerError("workers_used_up")
            connection.execute(
                f"INSERT INTO worker_chats ({_COLUMNS}) VALUES (?,?,?,?,?,NULL,NULL,?)",
                (
                    new.session_id, new.caller, new.worktree_id, new.vault_id, self._now(),
                    new.role,
                ),
            )  # fmt: skip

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
        """A send held by a Stop all or a stop: the row ends as the owner's stop. The worker's
        work stops here, since the Stop all under way finds only open rows."""
        self._ending.setdefault(session_id, "owner")
        await self._halt(session_id)
        await self._end_quietly(session_id, "owner")

    def _idle_session(self, session_id: str) -> WorkerSession | None:
        """The worker's actor when one is held; `chat_busy` while a turn runs or another
        message is on its way."""
        session = self._manager.get(session_id)
        if session_id in self._sending or (session is not None and session.busy):
            raise WorkerError("chat_busy")
        return session

    def _works(self, row: WorkerChatRow, held: WorkerSession) -> bool:
        """One in a worktree works while it has a process, or a message on its way that may start
        one. One that was handed its work does until that work has ended, and again while
        something runs in it."""
        if row.session_id in self._sending:
            return True
        if row.worktree_id is not None:
            return held.live
        return held.busy or held.waiting or held.agents > 0 or not self._spare(row.session_id)

    async def _others(self, but: str = "") -> list[tuple[str, bool, bool]]:
        """Each open worker with an actor held, `but` left out, oldest first: its id, whether it
        has a process, whether it is at work."""
        return [
            (row.session_id, held.live, self._works(row, held))
            for row in await self._read(self._open_rows)
            if row.session_id != but
            and row.session_id not in self._ending
            and (held := self._manager.get(row.session_id)) is not None
        ]

    async def leave(self, worktree_id: str) -> None:
        """Close the chats that were handed work in this worktree and are done with it, also one
        the owner stopped, since it is about to go. One at work stays, and keeps the worktree, as
        all do while the store cannot be read."""

        def workers() -> list[WorkerChatRow]:
            rows = map(self._row, self._store.sessions_using_worktree(worktree_id))
            return [row for row in rows if row is not None]

        with contextlib.suppress(WorkerError):
            there = await self._read(workers)
            async with self._lock:
                done = [
                    row.session_id
                    for row in there
                    if (held := self._manager.get(row.session_id)) is not None
                    and held.live
                    and not self._works(row, held)
                ]
                await asyncio.gather(*(self._close(x, idle_only=True) for x in done))

    async def _full(self, but: str = "") -> bool:
        """Whether 3 others are at work, over every chat; `but` is the one that would be the next.
        If not, those that are done are closed until its process is the third at most. Under the
        lock."""
        others = await self._others(but)
        if sum(works for _, _, works in others) >= MAX_LIVE_WORKERS:
            return True
        over = sum(live or works for _, live, works in others) - MAX_LIVE_WORKERS + 1
        done = [session_id for session_id, live, works in others if live and not works]
        # Idle only: the owner may have just written there.
        await asyncio.gather(*(self._close(x, idle_only=True) for x in done[: max(over, 0)]))
        return False

    def _agent(self, agent: AgentProvider) -> AgentWorkers | None:
        """The agent's factory (None for the session manager)."""
        if agent not in self._agents:
            record = lookup(agent)
            if record is not None and record.own_account:
                raise WorkerError("agent_unavailable", agent=agent)
            raise WorkerError("worker_unsupported")
        return self._agents[agent]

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

    async def _start_settings(
        self, named: AgentProvider | None = None
    ) -> tuple[AgentProvider, str]:
        """The agent and mode choice a start uses; `named` stands in for the agent's setting."""
        settings = await self._read_settings()
        if settings is None:
            raise WorkerError("workers_off")
        if named is not None:
            choice = str(settings.effective["chat.worker_mode"])
            if choice not in _CHOICES:
                raise WorkerError("workers_off")
            return named, choice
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

    async def _recheck_start(
        self,
        caller: str,
        agent: AgentProvider,
        choice: str,
        admitted: int | None,
        worktree_id: str | None = None,
    ) -> None:
        if await self._start_settings(None if worktree_id else agent) != (agent, choice):
            raise WorkerError("worker_mode_changed")
        if await self._read(self._holds_start, caller, agent, worktree_id) or (
            provider(agent).own_account and self._stop_count() != admitted
        ):
            raise WorkerError("workers_held")

    async def _send_settings(self, held: Callable[[], bool]) -> EffectiveSettings:
        # Follow-ups keep the bound agent, even when the default has since changed.
        settings = await self._read_settings()
        if settings is None or str(settings.effective["chat.worker_mode"]) not in _CHOICES:
            raise WorkerError("workers_off")
        if await self._read(held):
            raise WorkerError("workers_held")
        return settings

    def check_worker(self, agent: AgentProvider, worker: WorkerChatRow, mode: str) -> None:
        """Recheck the worker on native launch, turn and approval, even on a window reopen."""
        current = self._row(worker.session_id)
        if (
            current is None
            or current.worktree_id != worker.worktree_id
            # Work that was handed over goes with its chat to that chat's next agent.
            or (worker.worktree_id and current.parent_session != worker.parent_session)
            or current.vault_id != worker.vault_id
            or current.role != worker.role
            or not self._own_tree(worker)
            or self._vault_id() != worker.vault_id
        ):
            raise StartError("bad_request", MSG_WORKER_UNREADABLE)
        if current.role != "review":  # whose copy is refused instead (`_copied_folder`)
            self._check_folder(current)
        settings = self._settings_or_none()
        if settings is None or not _own_mode_allowed(agent, mode, current.role, settings):
            raise StartError("bad_request", "Check Hand work to other agents in Settings › Chat.")
        record = provider(agent)
        if record.modes[mode] == "auto" and not self._auto_beside(current, agent, settings):
            raise StartError("bad_request", MSG_WORKER_ASKER_NOT_AUTO.format(agent=record.name))

    def _own_tree(self, worker: WorkerChatRow) -> bool:
        """The worker's worktree is still its parent's; one without a worktree has none to lose."""
        if worker.worktree_id is None:
            return True
        detail = self._store.worktree_details([worker.worktree_id]).get(worker.worktree_id)
        return (
            detail is not None
            and detail["origin"] == "cli"
            and detail["owner_session"] == worker.parent_session
        )

    def _stop_count(self) -> int | None:
        try:
            return None if self._stops is None else self._stops()
        except Exception as exc:
            log.warning("worker chats held: %s", type(exc).__name__)
            return None

    def _still_admitted(self, admitted: int | None, session_id: str) -> bool:
        """On the loop, right before a send: no Stop all ran since `admitted` and no stop of
        this process ended the worker."""
        return (
            admitted is not None
            and self._stop_count() == admitted
            and session_id not in self._ending
        )

    async def _send(self, session_id: str, session: WorkerSession, text: str) -> bool | None:
        self._sending.add(session_id)
        try:
            return await session.send(text)
        except Exception as exc:
            log.warning("worker chat message not sent: %s", type(exc).__name__)
            return False
        finally:
            self._sending.discard(session_id)

    async def _halt(self, session_id: str, *, tell: bool = False) -> None:
        """The owner's stop of the worker's work: interrupt its turn, then close its process
        when an agent or a background command still runs, which would go on and wake the chat.
        With `tell`, the hand-over it serves hears of the stop in between. Never raises; the chat
        reopens from its transcript."""
        await self._interrupt(session_id)
        if tell:
            self._stopped(session_id)
        session = self._manager.get(session_id)
        if session is not None and session.background:
            await self._close(session_id)

    async def _interrupt(self, session_id: str) -> None:
        """Interrupt the worker's actor whenever one is held; logs instead of raising."""
        session = self._manager.get(session_id)
        if session is None:
            return
        try:
            await session.interrupt()
        except Exception as exc:
            log.warning("worker chat interrupt failed: %s", type(exc).__name__)

    async def _close(self, session_id: str, *, idle_only: bool = False) -> None:
        """Close the worker's actor, waiting at most `CLOSE_S`; the close goes on after."""
        task = asyncio.ensure_future(self._manager.close(session_id, idle_only=idle_only))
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


def _own_mode_allowed(
    agent: AgentProvider, mode: str, role: Role, settings: EffectiveSettings
) -> bool:
    record = provider(agent)
    if role == "review":
        return mode == record.reader_mode
    # Claude's default mode cannot authorize unattended work on another account.
    modes = record.worker_modes
    return modes is not None and (
        mode == modes["ask"]
        or (mode == modes["auto"] and settings.effective["chat.worker_mode"] == "auto")
    )


def _auto_allowed(settings: EffectiveSettings) -> bool:
    """A worker may run in auto mode: Worker chats or the default chat mode is Auto.
    The caller passes only readable, writable settings."""
    effective = settings.effective
    return effective["chat.worker_mode"] == "auto" or effective["chat.default_mode"] == "auto"
