"""Bot records kept under app data, separate from the registered vault and Claude Code memory.

The app alone publishes here. Use the vault record grammar, bounded reads and review lifecycle
with a private directory, an exclusive create and a hash-checked replacement.
"""

from __future__ import annotations

import hashlib
import os
import stat
import sys
import threading
import uuid
from collections.abc import Callable, Iterator
from contextlib import ExitStack, contextmanager, suppress
from pathlib import Path

from anyio.to_thread import run_sync

from viki_agent import osfs
from viki_agent.domain import CanonicalRoot
from viki_agent.storage import SessionStore
from viki_agent.vaults.memory import MemoryService
from viki_agent.vaults.memory_record import MAX_RECORD_BYTES
from viki_agent.vaults.proposals import ProposalService
from viki_agent.vaults.vault import (
    DEADLINE_SECONDS,
    ScanResult,
    VaultError,
    VaultService,
    _is_reparse,
)
from viki_agent.vaults.vault_publication import (
    PublicationError,
    PublicationOutcome,
    _canonical_uuid,
    _valid_hash,
)
from viki_agent.workspaces import WorkspaceError, WorkspaceService, canonical_root, root_key

if sys.platform == "win32":
    from viki_agent.vaults.vault import _open_directory, _open_registered_root
else:
    from viki_agent.vaults.vault import _open_dir_at, _open_root_fd, _read_file_at

_LOCK = threading.Lock()


def records_area(data: Path, workspace_id: str) -> Path:
    if not isinstance(workspace_id, str) or not _canonical_uuid(workspace_id):
        raise VaultError("unknown_workspace")
    return data / "bot-records" / workspace_id


def _check_folder(level: Path) -> None:
    try:
        info = level.lstat()
    except FileNotFoundError:
        raise VaultError("missing_folder") from None
    if _is_reparse(info) or not stat.S_ISDIR(info.st_mode):
        raise VaultError("unsafe_path")


def _root_for(path: Path) -> CanonicalRoot:
    try:
        root = canonical_root(str(path), deny=())
    except WorkspaceError as exc:
        raise VaultError("root_unavailable") from exc
    if root.aliased or root.key != root_key(path):
        raise VaultError("unsafe_path")
    return root


@contextmanager
def _held_folder(
    data: Path, workspace_id: str, *, create: bool
) -> Iterator[tuple[Path, int | None]]:
    """Hold each parent through publication. Windows denies renames of held directories.
    On POSIX every operation, including temporary file cleanup, is descriptor-relative."""
    area = records_area(data, workspace_id)
    _check_folder(data)
    root = _root_for(data)
    with ExitStack() as stack:
        if sys.platform == "win32":
            stack.enter_context(_open_registered_root(root))
            for level in (area.parent, area, area / "memory"):
                if create:
                    with suppress(FileExistsError):
                        level.mkdir(mode=0o700)
                _check_folder(level)
                stack.enter_context(_open_directory(level))
            yield area / "memory", None
        else:
            folder = stack.enter_context(_open_root_fd(root))
            for name in (area.parent.name, area.name, "memory"):
                if create:
                    with suppress(FileExistsError):
                        os.mkdir(name, mode=0o700, dir_fd=folder)
                else:
                    try:
                        os.lstat(name, dir_fd=folder)
                    except FileNotFoundError:
                        raise VaultError("missing_folder") from None
                folder = _open_dir_at(folder, name)
                stack.callback(os.close, folder)
            yield Path(), folder


class BotRecordArea(VaultService):
    def __init__(self, workspaces: WorkspaceService, data: Path) -> None:
        super().__init__(workspaces)
        self._data = data

    def _root(self, workspace_id: str) -> CanonicalRoot:
        try:
            self._workspaces.get(workspace_id)
        except WorkspaceError as exc:
            raise VaultError("unknown_workspace") from exc
        try:
            area = records_area(self._data, workspace_id)
            for level in (self._data, area.parent, area, area / "memory"):
                _check_folder(level)
            return _root_for(area)
        except OSError as exc:
            raise VaultError("root_unavailable") from exc

    def scan(self, workspace_id: str, *, deadline: float = DEADLINE_SECONDS) -> ScanResult:
        try:
            return super().scan(workspace_id, deadline=deadline)
        except VaultError as exc:
            if exc.code != "missing_folder":
                raise
            return ScanResult((), False, (), 0, 0, 0)


def _matches(path: Path, expected: str, folder: int | None) -> bool:
    if sys.platform != "win32":
        assert folder is not None
        try:
            current, _ = _read_file_at(folder, path.name, MAX_RECORD_BYTES)
        except VaultError as exc:
            if exc.code in {"missing_note", "note_too_large"}:
                return False
            raise
        return hashlib.sha256(current).hexdigest() == expected
    try:
        info = path.lstat()
    except FileNotFoundError:
        return False
    if _is_reparse(info) or not stat.S_ISREG(info.st_mode) or info.st_nlink != 1:
        raise PublicationError("unsafe_path")
    if info.st_size > MAX_RECORD_BYTES:
        return False

    def check(fd: int) -> None:
        opened = os.fstat(fd)
        if not os.path.samestat(info, opened) or opened.st_nlink != 1:
            raise PublicationError("unsafe_path")

    current = osfs.read_regular(path, MAX_RECORD_BYTES + 1, follow_symlinks=False, pre_read=check)
    return len(current) == info.st_size and hashlib.sha256(current).hexdigest() == expected


def _publish(
    path: Path, folder: int | None, content: bytes, expected: str | None
) -> PublicationOutcome:
    operation = str(uuid.uuid4())
    stage = path.with_name(f".{operation}.tmp")
    if sys.platform == "win32":
        stream = osfs.open_new_private(stage)
    else:
        assert folder is not None
        flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC
        stream = os.fdopen(os.open(stage, flags, 0o600, dir_fd=folder), "wb")
    published = False
    try:
        with stream:
            stream.write(content)
            stream.flush()
            os.fsync(stream.fileno())
        if expected is None:
            try:
                if sys.platform == "win32":
                    osfs.rename_no_replace(stage, path)
                else:
                    assert folder is not None
                    osfs.rename_at_no_replace(folder, stage.name, folder, path.name)
            except FileExistsError:
                return PublicationOutcome(operation, "conflict")
        else:
            if not _matches(path, expected, folder):
                return PublicationOutcome(operation, "conflict")
            os.replace(stage, path, src_dir_fd=folder, dst_dir_fd=folder)
        published = True
        if folder is not None:
            os.fsync(folder)
        return PublicationOutcome(operation, "saved")
    finally:
        if not published:
            with suppress(FileNotFoundError):
                os.unlink(stage, dir_fd=folder)


class BotRecordWriter:
    """One writer at a time across service instances in the app."""

    def __init__(self, workspaces: WorkspaceService, data: Path) -> None:
        self._workspaces = workspaces
        self._data = data

    async def save(
        self,
        workspace_id: str,
        policy_revision: int,
        root_physical_id: str,
        ref: str,
        content: bytes,
        *,
        expected_sha256: str | None,
        create_folders: bool = False,
        wait_s: float | None = None,
        before_write: Callable[[], None] | None = None,
    ) -> PublicationOutcome:
        if not isinstance(ref, str):
            raise PublicationError("invalid_publication")
        record_id = ref.removeprefix("memory/").removesuffix(".md")
        if (
            not isinstance(workspace_id, str)
            or not _canonical_uuid(workspace_id)
            or not _canonical_uuid(record_id)
            or ref != f"memory/{record_id}.md"
            or type(content) is not bytes
            or len(content) > MAX_RECORD_BYTES
            or (
                expected_sha256 is not None
                and (
                    create_folders
                    or not isinstance(expected_sha256, str)
                    or not _valid_hash(expected_sha256)
                )
            )
        ):
            raise PublicationError("invalid_publication")

        def save_locked() -> PublicationOutcome:
            with _LOCK:
                workspace = self._workspaces.get(workspace_id)
                if (
                    not workspace.persistent
                    or workspace.policy_revision != policy_revision
                    or workspace.root.physical_id != root_physical_id
                ):
                    raise PublicationError("stale_revision")
                with _held_folder(self._data, workspace_id, create=create_folders) as (parent, fd):
                    if before_write is not None:
                        before_write()
                    return _publish(parent / f"{record_id}.md", fd, content, expected_sha256)

        try:
            return await run_sync(save_locked)
        except WorkspaceError as exc:
            raise PublicationError("unknown_workspace") from exc
        except VaultError as exc:
            raise PublicationError(exc.code) from exc
        except OSError as exc:
            raise PublicationError("unavailable") from exc


class AppRecords(MemoryService):
    """Only the app area is writable. Keep approvals scoped to that area, even for the
    same record bytes and ID in the vault, by deriving a separate review key per workspace."""

    def _policy(self, workspace_id: str) -> str:
        super()._policy(workspace_id)
        return "ordinary"

    def _approved(self, workspace_id: str) -> dict[str, str]:
        return super()._approved(_review_key(workspace_id))

    def _review(self, workspace_id: str, memory_id: str, sha256: str) -> None:
        super()._review(_review_key(workspace_id), memory_id, sha256)


def _review_key(workspace_id: str) -> str:
    return str(uuid.uuid5(uuid.UUID(workspace_id), "bot-records"))


def app_records(
    workspaces: WorkspaceService, store: SessionStore, data: Path, proposals: ProposalService
) -> AppRecords:
    return AppRecords(
        workspaces,
        store,
        BotRecordArea(workspaces, data),
        BotRecordWriter(workspaces, data),
        proposals,
        lease_wait_s=0.0,
    )
