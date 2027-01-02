"""Chats for agents that keep their own threads, bound to the app's session ids."""

from __future__ import annotations

import asyncio
import functools
import hashlib
import json
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Literal, Protocol, TypedDict, Unpack

from anyio.to_thread import run_sync

from viki_agent.app.settings import SettingsService
from viki_agent.catalog import HistoryPage
from viki_agent.code.projects import ProjectService
from viki_agent.code.session_roots import SessionRoots
from viki_agent.code.worker_chats import (
    MSG_WORKERS_UNAVAILABLE,
    WorkerChats,
    WorkerError,
    worker_row,
)
from viki_agent.conversations.inventory_api import SkillQuery
from viki_agent.domain import CanonicalRoot, Workspace
from viki_agent.drivers.account import AskedAccount, model_option, valid_reasoning_effort
from viki_agent.drivers.app_tools import AppTools, reads_results
from viki_agent.drivers.base import (
    AgentDriver,
    NextTurn,
    SessionTargetUnavailable,
    StartError,
)
from viki_agent.drivers.claude.control import Launch
from viki_agent.drivers.images import HistoryMedia, ReadImage
from viki_agent.drivers.provider import Provider
from viki_agent.events import Event, ModelOption, SessionRow, SessionsResult
from viki_agent.llm.connections import PREFIX
from viki_agent.messaging.bot_fence import WriteFence
from viki_agent.profiles.profile_launch import ProfileLaunchService
from viki_agent.profiles.service import ProfileError
from viki_agent.protection import ProtectionError
from viki_agent.session import FolderResolver, RootResolver, SessionActor, SessionManager, now_iso
from viki_agent.state import Prefs
from viki_agent.storage import (
    ProviderSessionRow,
    StateError,
    decode_effort,
    patiently,
    patiently_on_loop,
)
from viki_agent.workspaces import WorkspaceError, WorkspaceService

MAX_BINDINGS = 4096


@dataclass(frozen=True)
class Inside:
    """A ready worktree within a shared folder, and what tells it from another at that path."""

    worktree_id: str
    path: Path
    pin: tuple[object, ...]


@dataclass(frozen=True)
class Scope:
    """The registered folders and worktree identities for one process."""

    cwd: Path
    additional: tuple[Path, ...]
    fingerprint: str
    folders: str  # the fingerprint of the folders alone, without the worktrees inside them
    worktree_ids: tuple[str, ...]  # the chat's own roots
    inside: tuple[Inside, ...]
    excluded: tuple[Path, ...]


class OwnHistory(Protocol):
    async def listing(self, bindings: list[ProviderSessionRow]) -> list[SessionRow]: ...
    async def page(
        self,
        session_id: str,
        thread: str | None,
        generation: str,
        *,
        before_uuid: str | None,
        until: str | None,
    ) -> HistoryPage: ...
    async def whole_history(
        self, session_id: str, thread: str, enough: Callable[[list[Event]], bool], seconds: float
    ) -> HistoryPage: ...
    async def preview_skills(self, cwd: Path) -> dict[str, object] | None: ...


@dataclass(frozen=True, kw_only=True)
class OwnStart:
    cli: Path
    cwd: Path
    thread_id: str | None
    model: str | None
    effort: str | None
    mode: str
    worker: bool
    reader: bool
    bot_prompt: str | None
    guard: WriteFence | None
    app_tools: AppTools | None
    additional_roots: tuple[str, ...]
    check_roots: Callable[[], Awaitable[tuple[Path, ...]]]
    save_thread: Callable[[str], bool]
    read_image: ReadImage | None
    emit: Callable[[Event], None]


@dataclass(frozen=True)
class OwnServices:
    """`roots`, `projects`, `workers` and `profiles` are built later than this: each is asked for
    when a chat is attached."""

    manager: SessionManager
    scope: str
    data_dir: Path
    login: AskedAccount
    workspaces: WorkspaceService
    settings: SettingsService | None
    launch_root: Callable[[WorkspaceService, str], Path]
    roots: Callable[[], SessionRoots | None]
    projects: Callable[[], ProjectService | None]
    workers: Callable[[], WorkerChats | None]
    profiles: Callable[[], ProfileLaunchService | None]
    history_media: HistoryMedia | None = None


class OpenOptions(TypedDict):
    root: RootResolver
    folders: FolderResolver
    mode: str
    resolve_scope: Callable[[str], Awaitable[Scope]]
    profile: bool
    worker: bool
    reader: bool


class OwnChats:
    def __init__(self, record: Provider, history: OwnHistory, services: OwnServices) -> None:
        if record.defaults.mode_unset is None or record.defaults.mode_unread is None:
            raise ValueError(f"{record.name} needs default modes for new and stored chats")
        self._mode_unset = record.defaults.mode_unset
        self._mode_unread = record.defaults.mode_unread
        self._record, self._history, self._services = record, history, services
        self._store = services.manager.app_state.store

    def open(self, binding: ProviderSessionRow, **how: Unpack[OpenOptions]) -> SessionActor:
        raise NotImplementedError

    async def rows(self) -> SessionsResult:
        try:
            bindings = await run_sync(
                self._store.provider_sessions,
                self._record.id,
                self._services.scope,
                MAX_BINDINGS + 1,
            )
        except StateError:
            return SessionsResult(sessions=[], state="error", reason="read_failed")
        rows = await self._history.listing(bindings[:MAX_BINDINGS])
        if len(bindings) > MAX_BINDINGS:
            return SessionsResult(sessions=rows, state="partial", reason="scan_budget", omitted=1)
        return SessionsResult(sessions=rows, state="ready")

    async def page(self, chat: SessionActor, before_uuid: str | None) -> HistoryPage:
        return await self._history.page(
            chat.session_id,
            chat.native_id,
            chat.generation,
            before_uuid=before_uuid,
            until=chat.since or now_iso(),
        )

    async def last_page(self, session_id: str) -> HistoryPage:
        binding = await run_sync(self._store.provider_session, session_id, self._record.id)
        if binding is None or binding["scope"] != self._services.scope:
            return HistoryPage([], None, "unreadable")
        return await self._history.page(
            session_id, binding["thread_id"], session_id, before_uuid=None, until=None
        )

    async def whole(
        self, chat: SessionActor, enough: Callable[[list[Event]], bool], seconds: float
    ) -> HistoryPage:
        if chat.native_id is None:
            return HistoryPage([], None, "missing")
        return await self._history.whole_history(chat.session_id, chat.native_id, enough, seconds)

    async def choose(
        self,
        chat: SessionActor,
        kind: Literal["mode", "model", "effort"],
        value: str,
        *,
        expected_generation: str,
        current: Callable[[], bool],
    ) -> tuple[str, str]:
        if kind == "mode":

            async def save_mode(mode: str) -> None:
                await patiently(
                    self._store.save_provider_mode, self._record.id, chat.session_id, mode
                )

            reason = await chat.restart_in_mode(
                value,
                save_mode,
                allowed=() if chat.opened_as_worker else tuple(self._record.modes),
                expected_generation=expected_generation,
                current=current,
            )
        else:
            if kind == "effort" and not valid_reasoning_effort(value):
                return "rejected", "invalid_effort"

            async def read_models() -> list[ModelOption]:
                status = await self._services.login.status()
                return status.models if status.state == "ready" else []

            async def save(models: list[ModelOption], live_model: str | None) -> NextTurn | str:
                model, effort = await patiently(
                    self._store.provider_preferences, self._record.id, chat.session_id
                )
                if kind == "model":
                    model = value
                shown_model = model or live_model
                option = model_option(models, shown_model)
                if kind == "effort":
                    if option is None or value not in option.reasoning_efforts:
                        return "invalid_effort"
                    effort = value
                elif option is None or model is None or model.startswith(PREFIX):
                    return "invalid_model"
                elif effort not in option.reasoning_efforts:
                    effort = None
                await patiently(
                    self._store.save_provider_preferences,
                    self._record.id,
                    chat.session_id,
                    model,
                    effort,
                )
                effective = option.effective_effort(effort) if option is not None else None
                return NextTurn(model, effort, shown_model or "", effective or "")

            reason = await chat.set_next_turn(
                read_models, save, expected_generation=expected_generation, current=current
            )
        return ("rejected", reason) if reason else ("applied", "")

    def attach(
        self, session_id: str, *, profile: bool | None = None, exists: bool = True
    ) -> SessionActor:
        binding = self._store.provider_session(session_id, self._record.id)
        if binding is None:
            raise SessionTargetUnavailable
        return self.attach_row(binding)

    async def create(
        self, session_id: str, *, model: object, effort: str | None, start: bool
    ) -> SessionActor:
        model = model if isinstance(model, str) else None
        if model and model.startswith(PREFIX):
            raise SessionTargetUnavailable
        mode = self._mode_unset
        if self._services.settings is not None:
            # In a thread, since it answers mode_unread for a store that is busy too.
            mode = await run_sync(self._services.settings.chat_mode, self._record.id)
        store = self._store
        try:
            binding = await patiently(
                store.create_provider_session,
                self._record.id,
                session_id,
                self._services.scope,
                model,
                now_iso(),
                effort=effort,
                mode=mode,
            )
        except StateError as exc:
            # Another window can have made this chat while this one waited.
            binding = (
                await run_sync(store.provider_session, session_id, self._record.id)
                if exc.code == "conflict"
                else None
            )
            if binding is None:
                raise
        return await patiently_on_loop(store, functools.partial(self.attach_row, binding))

    def sync_data(self, chat: SessionActor) -> dict[str, Any]:
        model, effort = self._store.provider_preferences(self._record.id, chat.session_id)
        data: dict[str, Any] = {"provider": self._record.id, "model": model}
        if chat.opened_as_worker:
            data["worker"] = True
        if effort is not None:
            data["effort"] = effort
        return data

    async def skills(
        self,
        session_id: str,
        query: SkillQuery,
        folder: CanonicalRoot,
        *,
        rooted: bool,
        chat: SessionActor | None,
    ) -> dict[str, object] | None:
        binding = await run_sync(self._store.provider_session, session_id, self._record.id)
        if binding is not None and (
            binding["scope"] != self._services.scope or binding["rooted"] != rooted
        ):
            return None
        return await self._history.preview_skills(Path(folder.display))

    async def close(self) -> None:
        return

    def attach_row(self, binding: ProviderSessionRow) -> SessionActor:
        """Hold a stored chat without starting it. Each start and turn asks again for the folders
        and the mode it is admitted with here."""
        services = self._services
        manager, scope, settings = services.manager, services.scope, services.settings
        workspace_service, launch_root = services.workspaces, services.launch_root
        session_roots, project_service = services.roots(), services.projects()
        worker_chats, profile_launch = services.workers(), services.profiles()
        if binding["scope"] != scope:
            raise SessionTargetUnavailable
        active_workspace = workspace_service.resolve_active()
        registered = active_workspace.workspace
        prefs = manager.app_state.store.get(binding["session_id"])
        if prefs is None:
            raise SessionTargetUnavailable
        # Old Claude-style modes and grants don't imply consent to unrestricted execution.
        mode = prefs["mode"] if prefs["mode"] in self._record.modes else self._mode_unread

        profile = manager.app_state.store.session_origin(binding["session_id"]) == "profile"
        worker = worker_row(manager.app_state.store, binding["session_id"])
        reader = worker is not None and worker.role == "review"
        if worker is not None and (
            worker_chats is None
            or profile
            or (not binding["rooted"] and worker.worktree_id is not None)
            or prefs["mode"]
            not in (
                (self._record.reader_mode,)
                if reader
                else (self._record.worker_modes or {}).values()
            )
        ):
            raise SessionTargetUnavailable
        own_tree = None if worker is None else worker.worktree_id
        if profile and (
            profile_launch is None or binding["rooted"] or prefs["mode"] not in self._record.modes
        ):
            raise SessionTargetUnavailable

        async def folders(session_id: str) -> tuple[Path, ...]:
            if profile or reader or own_tree is not None or session_roots is None:
                return ()
            return await session_roots.pinned_folders(session_id)

        async def resolve(session_id: str) -> Path:
            if reader:
                if worker_chats is None:
                    raise StartError("bad_request", MSG_WORKERS_UNAVAILABLE)
                return await worker_chats.reading(session_id)
            if not binding["rooted"]:
                return await asyncio.to_thread(
                    launch_root, workspace_service, f"This {self._record.name} chat"
                )
            if session_roots is not None:
                row = await run_sync(manager.app_state.store.get_session_root, session_id)
                if row is not None:
                    root = await session_roots.resolve(session_id)
                    if root is not None:
                        return root
            raise StartError(
                "bad_request", f"{self._record.name} needs this chat's trusted project or worktree."
            )

        def fingerprint(session_id: str, cwd: Path, extra: tuple[Path, ...]) -> Scope:
            # Resolve registrations independently of the launch paths. A path list alone misses
            # a replaced checkout, an in-place policy change, or a changed share at the same path.
            store = manager.app_state.store
            record = store.provider_session(session_id, self._record.id)
            row = store.get_session_root(session_id)
            if (
                record is None
                or record["scope"] != scope
                or record["rooted"] != binding["rooted"]
                or binding["rooted"] != (row is not None)
            ):
                raise StartError(
                    "bad_request", f"This {self._record.name} chat's roots have changed."
                )
            if worker is not None:
                # One handed work gets the folders of the chat that asked, or the one that chat
                # named for it. One in a worktree of its own gets that alone.
                if worker_chats is None or (
                    own_tree is not None
                    and (row is None or row.get("worktree_id") != own_tree or extra)
                ):
                    raise StartError("bad_request", MSG_WORKERS_UNAVAILABLE)
                worker_chats.check_worker(self._record.id, worker, mode)
            places = workspace_service.protected_places()
            pins: list[tuple[object, ...]] = []
            inside: list[Inside] = []
            apart: list[tuple[object, ...]] = []  # as `excluded`, with what makes each one so
            admitted: list[Path] = []
            worktree_ids: list[str] = []
            excluded: list[Path] = []

            def pin(
                workspace: Workspace,
                path: Path,
                tree_id: str | None = None,
                *,
                work_home: bool = False,
                nested: bool = False,
            ) -> None:
                folder = workspace_service.canonicalise(str(path))
                if (
                    workspace.policy != "ordinary"
                    or not workspace.persistent
                    or workspace.bootstrap == "pending"
                    or workspace_service.current_root(workspace) != workspace.root
                    or folder.aliased
                    or Path(folder.display) != path
                    or (tree_id is None and not work_home and folder != workspace.root)
                ):
                    raise StartError(
                        "bad_request",
                        f"This {self._record.name} chat's folder is no longer trusted.",
                    )
                try:
                    workspace_service.refuse_protected_overlap(
                        folder.key, physical_id=folder.physical_id, search=path, places=places
                    )
                except WorkspaceError as exc:
                    raise StartError(
                        "bad_request",
                        exc.message
                        if exc.code == "protected_unresolved"
                        else "The folder overlaps a protected vault.",
                    ) from None
                created = None
                if tree_id is not None:
                    tree = store.get_worktree(tree_id)
                    if (
                        tree is None
                        or tree["state"] != "ready"
                        or tree["workspace_id"] != workspace.workspace_id
                        or Path(tree["path"]) != path
                    ):
                        raise StartError(
                            "bad_request",
                            f"This {self._record.name} chat's worktree is unavailable.",
                        )
                    created = tree["created_at"]
                identity = (
                    workspace.workspace_id,
                    workspace.root.key,
                    workspace.root.physical_id,
                    workspace.created_at,
                    workspace.policy_revision,
                    folder.key,
                    folder.physical_id,
                    tree_id,
                    created,
                )
                if nested and tree_id is not None:
                    inside.append(Inside(tree_id, path, identity))
                    return
                if tree_id is not None:
                    worktree_ids.append(tree_id)
                admitted.append(path)
                pins.append(identity)

            if reader:
                # Its own copy and nothing else: no workspace, no share, no protected place. A
                # root only names the folder that is copied.
                info = cwd.stat()
                admitted.append(cwd)
                pins.append((str(cwd), info.st_dev, info.st_ino))
            elif row is not None:
                # SessionRoots checks the recorded identities and removal holds for the
                # whole selection. Check each worktree against the actual launch as well.
                entries = (row, *row.get("additional_roots", []))
                if len(entries) != 1 + len(extra) or Path(row["display_root"]) != cwd:
                    raise StartError(
                        "bad_request", f"This {self._record.name} chat's roots have changed."
                    )
                for entry, path in zip(entries, (cwd, *extra), strict=True):
                    project = workspace_service.get(entry["workspace_id"], kind="code")
                    pin(project, path, entry.get("worktree_id"))
            else:
                # launch_root already verified the active vault or private chat-only folder.
                current = (
                    workspace_service.get(registered.workspace_id, kind="vault")
                    if registered.persistent
                    else registered
                )
                if current.root != registered.root or current.bootstrap == "pending":
                    raise StartError(
                        "bad_request", f"This {self._record.name} chat's folder has changed."
                    )
                admitted.append(cwd)
                pins.append(
                    (current.workspace_id, current.root.physical_id, current.policy_revision)
                )
                # A project shares its registered root and, when admitted by ProjectService,
                # its work-home folder. Pin ready checkouts inside it without adding any
                # folder to the launch. A replacement invalidates a pending review.
                shared = settings is not None and not profile and own_tree is None
                selected = settings.workspace_ids() if shared and settings is not None else ()
                # The launch leaves out a share that is gone or no longer trusted (`folders`).
                shares = map(session_roots.share, selected) if session_roots is not None else ()
                homes: list[tuple[Workspace, Path]] = []
                for project in shares:
                    if project is None:
                        continue
                    pin(project, Path(project.root.display))
                    home = (
                        project_service.shared_folder(project.workspace_id)
                        if project_service
                        else None
                    )
                    if home is not None:
                        pin(project, home, work_home=True)
                        homes.append((project, home))
                if homes:
                    for tree in store.worktrees_in_states(
                        ("creating", "ready", "removing", "kept")
                    ):
                        path = Path(tree["path"])
                        for project, home in homes:
                            if not path.is_relative_to(home):
                                continue
                            # An unrelated, unavailable or kept checkout must neither
                            # inherit this share nor prevent review in its ready siblings.
                            tree_id = tree["worktree_id"]
                            if (
                                tree["workspace_id"] == project.workspace_id
                                and tree["state"] == "ready"
                            ):
                                try:
                                    pin(project, path, tree_id, nested=True)
                                    continue
                                except WorkspaceError, StartError:
                                    pass
                            excluded.append(path)
                            apart.append((tree_id, tree["workspace_id"], tree["state"], str(path)))
            if admitted != [cwd, *extra]:
                raise StartError(
                    "bad_request", f"This {self._record.name} chat's trusted folders have changed."
                )
            if profile:
                assert profile_launch is not None
                try:
                    owner = profile_launch.own_bot_owner(
                        self._record.id, session_id, registered.workspace_id
                    )
                except ProfileError, ProtectionError:
                    raise StartError(
                        "bad_request", f"This {self._record.name} Bot is unavailable."
                    ) from None
                pins.append((owner,))
            return Scope(
                cwd,
                extra,
                hashlib.sha256(
                    json.dumps(
                        [pins, [tree.pin for tree in inside], apart], separators=(",", ":")
                    ).encode()
                ).hexdigest(),
                hashlib.sha256(json.dumps(pins, separators=(",", ":")).encode()).hexdigest(),
                tuple(worktree_ids),
                tuple(inside),
                tuple(excluded),
            )

        async def resolve_scope(session_id: str) -> Scope:
            try:
                cwd = await resolve(session_id)
                extra = await folders(session_id)
                candidate = await asyncio.to_thread(fingerprint, session_id, cwd, extra)
                # A removal takes this hold on the event loop before changing the row.
                if session_roots is not None and any(
                    session_roots.blocked(tree_id) for tree_id in candidate.worktree_ids
                ):
                    raise StartError(
                        "bad_request", f"This {self._record.name} chat's worktree is unavailable."
                    )
                if session_roots is None:
                    return candidate
                going = {t.path for t in candidate.inside if session_roots.blocked(t.worktree_id)}
                if not going:
                    return candidate
                # As once the row says so: out of bounds itself, and no matter to the rest.
                return replace(
                    candidate,
                    inside=tuple(t for t in candidate.inside if t.path not in going),
                    excluded=(*candidate.excluded, *sorted(going)),
                )
            except StateError, WorkspaceError, WorkerError, OSError:
                raise StartError(
                    "bad_request", f"This {self._record.name} chat's folder is unavailable."
                ) from None

        return self.open(
            binding,
            root=resolve,
            folders=folders,
            mode=mode,
            resolve_scope=resolve_scope,
            profile=profile,
            worker=worker is not None,
            reader=reader,
        )


def open_own(
    record: Provider,
    manager: SessionManager,
    binding: ProviderSessionRow,
    *,
    root: RootResolver,
    find_cli: Callable[[], Path | None],
    driver: Callable[[OwnStart], AgentDriver],
    folders: FolderResolver | None = None,
    mode: str | None = None,
    resolve_scope: Callable[[str], Awaitable[Scope]] | None = None,
    profile: bool = False,
    worker: bool = False,
    reader: bool = False,
) -> SessionActor:
    """Attach a committed binding with its own admitted root and driver. `reader`: a
    worker that only reads, whose `root` puts its copy in place before each start and turn."""
    session_id = binding["session_id"]
    actor = manager.get(session_id)
    if actor is not None:
        if (
            actor.provider != record.id
            or actor._profile != profile
            or actor.opened_as_worker != worker
        ):
            raise StateError("conflict")
        return actor
    if mode is None:
        mode = record.defaults.mode_unset
        if mode is None:
            raise ValueError(f"{record.name} needs a default mode")
    app_tools = None if profile or worker else manager.app_tools

    # The actor lock serializes starts and preference changes. Prepare fresh inputs
    # off the event loop before checking roots, so a brief SQLite lock can clear
    # without an await between admission and attaching the driver.
    pending: tuple[str | None, str | None, str | None, WriteFence | None] | None = None

    def read_launch() -> tuple[str | None, str | None, str | None]:
        stored = manager.app_state.store.provider_session(session_id, record.id)
        if stored is None:
            raise StartError("bad_request", f"This {record.name} chat is unavailable.")
        if profile:
            # The driver must use the same snapshot that passed the profile guard.
            return stored["thread_id"], None, None
        return stored["thread_id"], *manager.app_state.store.provider_preferences(
            record.id, session_id
        )

    async def prepare_launch(target: str) -> Path | None:
        nonlocal pending
        pending = None
        inputs = await asyncio.to_thread(read_launch)
        fence = None
        if profile:
            # Approve for me also needs the fence to record external sources.
            try:
                fence = await manager._resolve_bot_fence(session_id)
            except StartError, StateError:
                raise
            except Exception:
                fence = None
            if fence is None:
                raise StartError(
                    "bad_request",
                    "This Bot's safety checks couldn't start. Restart VIKI Agent and try again.",
                )
        cwd = await root(target)
        pending = (*inputs, fence)
        return cwd

    def make_driver(launch: Launch, prefs: Prefs, emit: Callable[[Event], None]) -> AgentDriver:
        nonlocal pending
        if pending is None or launch.cwd is None:
            raise StartError("bad_request", f"This {record.name} chat is unavailable.")
        thread_id, model, effort, fence = pending
        pending = None
        cwd = launch.cwd
        cli = find_cli()
        if cli is None:
            raise StartError(
                "bad_request", f"Install {record.name} CLI and check Settings › Providers."
            )
        if profile:
            if (
                not launch.append_system_prompt
                or own_actor.kept_mode not in record.modes
                or prefs.mode != own_actor.kept_mode
            ):
                raise StartError(
                    "bad_request", f"This Bot's {record.name} settings are unavailable."
                )
            model, effort = prefs.model, decode_effort(record.id, prefs.effort)
        pinned: Scope | None = None
        checking = asyncio.Lock()  # one after another, so the driver's last answer is the newest

        async def look() -> tuple[bool, Scope | None]:
            """Whether all is as at the launch. The scope now, while the folders themselves are."""
            # Keep one fingerprint for the process, including across a pending review.
            nonlocal pinned
            if resolve_scope is None:
                same = await root(session_id) == cwd and (
                    folders is None or tuple(map(str, await folders(session_id))) == launch.add_dirs
                )
                return same, None
            current = await resolve_scope(session_id)
            if current.cwd != cwd or tuple(map(str, current.additional)) != launch.add_dirs:
                return False, None
            if pinned is None:
                pinned = current
            return current == pinned, current if current.folders == pinned.folders else None

        async def check_roots() -> tuple[Path, ...]:
            async with checking:
                same, now = await look()
                # Once the process runs, a worktree that only came or went inside a shared folder
                # stops nothing: the folders it was given are the same. The pin stays, so that
                # the next message still takes a new process (`scope_changed`).
                if not same and (now is None or own_actor.started is None):
                    raise StartError(
                        "bad_request", "This chat's trusted folders changed. Reopen the chat."
                    )
                if now is None or pinned is None:
                    return ()
                # One made, replaced or gone since the launch is not what this process was given,
                # and a card can have been shown before that.
                was = {(tree.path, tree.pin) for tree in pinned.inside}
                changed = was ^ {(tree.path, tree.pin) for tree in now.inside}
                return tuple(sorted({*now.excluded, *(path for path, _pin in changed)}))

        async def scope_changed() -> bool:
            try:
                return not (await look())[0]
            except StartError:
                return False  # no longer allowed: the driver refuses the send and says why

        own_actor.scope_changed = scope_changed
        tools = None if app_tools is None else app_tools.for_chat(session_id, record.id)
        if thread_id is None:
            own_actor.has_app_tools = reads_results(tools)
        return driver(
            OwnStart(
                cli=cli,
                cwd=launch.cwd,
                model=model,
                effort=effort,
                thread_id=thread_id,
                save_thread=save_thread,
                read_image=manager.read_image,
                emit=emit,
                mode=own_actor.kept_mode or mode,
                worker=worker,
                reader=reader,
                bot_prompt=launch.append_system_prompt if profile else None,
                additional_roots=launch.add_dirs,
                check_roots=check_roots,
                app_tools=tools,
                guard=fence,
            )
        )

    async def check_root(target: str) -> None:
        await root(target)

    def save_thread(thread_id: str) -> bool:
        """False when another commit holds the store: nothing is saved yet."""
        try:
            manager.app_state.store.bind_provider_thread(
                record.id, session_id, thread_id, app_tools=own_actor.has_app_tools
            )
        except StateError as exc:
            if exc.code == "busy":
                return False
            raise
        own_actor.native_id = thread_id
        return True

    own_actor = manager.attach(
        session_id,
        record.id,
        make_driver,
        root=prepare_launch,
        context=check_root,
        folders=folders,
        native_id=binding["thread_id"],
        mode=mode,
        worker=worker,
        profile=profile,
        app_tools=app_tools,
    )
    if binding["thread_id"] is not None:
        own_actor.has_app_tools = binding["app_tools"]
    return own_actor
