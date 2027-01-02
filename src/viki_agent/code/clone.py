"""One window-initiated GitHub clone at a time, owned by the server until exit."""

from __future__ import annotations

import os
import re
import shutil
import stat
import tempfile
import threading
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from typing import Any

from viki_agent import osfs, winproc
from viki_agent.app.settings import SettingsError, SettingsService
from viki_agent.app.workspace_api import _workspace_json
from viki_agent.code.code_files import CodeError
from viki_agent.code.issues import GhCli
from viki_agent.code.projects import DEFAULT_HOME_NAME, MIN_FREE_BYTES, ProjectError, ProjectService
from viki_agent.workspaces import (
    INSPECTION_DIRS,
    INSPECTION_PATHS,
    INSTRUCTION_FILES,
    RESERVED_NAMES,
    ROOT_COMMITS,
    WorkspaceError,
    WorkspaceService,
    _reparse,
    chain_has_reparse,
    instruction_hashes,
    unlinked,
)

TIMEOUT_S = 30 * 60
_HOST = "github.com"
_ADDRESS = re.compile(
    r"(https://github\.com/|git@github\.com:|ssh://git@github\.com/)?"
    r"([a-zA-Z0-9][a-zA-Z0-9-]*)/([a-zA-Z0-9_][a-zA-Z0-9_.-]*)"
)


def parse_repository(raw: str) -> tuple[str, str]:
    match = _ADDRESS.fullmatch(raw)
    if not match:
        raise CodeError("not_github")
    prefix, owner, name = match.groups()
    name = name.removesuffix(".git")
    if name.endswith(".") or name.split(".", 1)[0].upper() in RESERVED_NAMES:
        raise CodeError("not_github")
    protocol = "" if not prefix else "https" if prefix.startswith("https") else "ssh"
    return f"{owner}/{name}", protocol


@dataclass(frozen=True)
class Repository:
    full_name: str
    private: bool
    archived: bool
    fork: bool
    pushed_at: str | None


@dataclass(frozen=True)
class RepositoryPage:
    repositories: list[Repository]
    full: bool


def _repository(row: object) -> Repository | None:
    if not isinstance(row, dict) or "pushed_at" not in row:
        return None
    name = row.get("full_name")
    if not isinstance(name, str) or len(name) > 512:
        return None
    try:
        if parse_repository(name) != (name, ""):
            return None
    except CodeError:
        return None
    if not all(isinstance(row.get(key), bool) for key in ("private", "archived", "fork")):
        return None
    pushed = row["pushed_at"]
    if pushed is not None:
        if not isinstance(pushed, str) or not re.fullmatch(
            r"[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z", pushed
        ):
            return None
        try:
            datetime.fromisoformat(pushed)
        except ValueError:
            return None
    return Repository(name, row["private"], row["archived"], row["fork"], pushed)


@dataclass
class _Clone:
    request: tuple[str, str]
    parent: Path
    repository: str
    protocol: str
    deadline: float
    clone_id: str = field(default_factory=lambda: str(uuid.uuid4()))
    phase: str = "downloading"
    stop: str | None = None
    result: dict[str, Any] = field(default_factory=dict)

    @property
    def destination(self) -> Path:
        return self.parent / self.repository.split("/")[1]

    def wire(self) -> dict[str, Any]:
        return {
            "clone_id": self.clone_id,
            "repository": self.repository,
            "destination": str(self.destination),
            "phase": self.phase,
            "notes": [],
            **self.result,
        }


class CloneService:
    def __init__(
        self,
        spaces: WorkspaceService,
        settings: SettingsService,
        gh: GhCli,
        bot_area: Path,
        *,
        clock: Callable[[], float] = time.monotonic,
        free_bytes: Callable[[Path], int] = lambda path: shutil.disk_usage(path).free,
    ) -> None:
        self._spaces = spaces
        self._settings = settings
        self._gh = gh
        self._bot_area = bot_area
        self._clock = clock
        self._free = free_bytes
        self._default = spaces.home / "viki-projects"
        self._lock = threading.Lock()
        self._commands: dict[str, _Clone] = {}
        self._latest: _Clone | None = None
        self._worker: threading.Thread | None = None
        self._closing = False

    def repositories(self) -> RepositoryPage:
        with self._gh.slot(), tempfile.TemporaryDirectory() as empty:
            rows = self._gh.read(
                Path(empty),
                [
                    "api",
                    "user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,"
                    "organization_member",
                    "--jq",
                    "map({full_name,private,archived,fork,pushed_at})",
                ],
            )
        if not isinstance(rows, list) or len(rows) > 100:
            raise CodeError("gh_invalid_output")
        checked = [repo for row in rows if (repo := _repository(row)) is not None]
        checked.sort(key=lambda repo: repo.pushed_at or "", reverse=True)
        return RepositoryPage(checked, full=len(rows) == 100)

    def _parent(self) -> str:
        return str(self._settings.read().effective["code.clone_folder"] or self._default)

    def status(self) -> dict[str, Any]:
        parent = self._parent()
        with self._lock:
            job = self._latest
            snapshot = job.wire() if job else None
            if job and snapshot and self._worker:
                snapshot["elapsed_seconds"] = int(self._clock() - (job.deadline - TIMEOUT_S))
            return {"clone": snapshot, "default_parent": parent}

    def busy(self) -> bool:
        with self._lock:
            return self._worker is not None

    def start(self, command_id: str, repository: str, parent: str) -> dict[str, Any]:
        default = self._parent()
        name, protocol = parse_repository(repository)
        try:
            folder = ProjectService._shaped(parent)
        except ProjectError:
            raise CodeError("denied_location") from None
        with self._lock:
            if previous := self._commands.get(command_id):
                if previous.request != (repository, parent):
                    raise CodeError("command_conflict")
                return {"clone": previous.wire(), "default_parent": default}
            if self._worker or self._closing:
                raise CodeError("clone_busy")
            job = _Clone((repository, parent), folder, name, protocol, self._clock() + TIMEOUT_S)
            self._latest = self._commands[command_id] = job
            self._worker = threading.Thread(target=self._run, args=(job, command_id))
            self._worker.start()
            return {"clone": job.wire(), "default_parent": default}

    def wait(self, timeout: float | None = None) -> None:
        with self._lock:
            worker = self._worker
        if worker:
            worker.join(timeout)

    def cancel(self, clone_id: str) -> dict[str, Any]:
        with self._lock:
            job = self._latest
            if not job or job.clone_id != clone_id:
                raise CodeError("unknown_clone")
            if not self._worker or job.phase == "adding" or job.stop not in (None, "cancelled"):
                raise CodeError("too_late")
            job.stop = "cancelled"
            worker = self._worker
        worker.join()
        return {"clone": job.wire(), "default_parent": self._parent()}

    def close(self) -> None:
        with self._lock:
            self._closing = True
            if self._worker and (job := self._latest) and job.phase != "adding":
                job.stop = job.stop or "cancelled"
        self.wait()

    def _stopped(self, job: _Clone) -> bool:
        try:
            if self._clock() >= job.deadline:
                job.stop = job.stop or "timed_out"
            elif (
                self._free(job.parent if job.parent.exists() else job.parent.parent)
                < MIN_FREE_BYTES
            ):
                job.stop = job.stop or "low_disk"
        except OSError:
            job.stop = job.stop or "denied_location"
        return job.stop is not None

    def _reserve(self, job: _Clone, temp: Path) -> None:
        configured = self._settings.work_home()
        if configured is None:
            raise CodeError("denied_location")
        try:
            self._spaces.reserve_clone(
                temp,
                job.destination,
                work_home=Path(configured or self._spaces.home / DEFAULT_HOME_NAME),
                bot_area=self._bot_area,
            )
        except OSError:
            raise CodeError("denied_location") from None
        except WorkspaceError as exc:
            raise CodeError(
                "destination_exists" if exc.code == "destination_not_empty" else "denied_location"
            ) from None

    def _run(self, job: _Clone, command_id: str) -> None:
        temp = job.parent / f".viki-clone-{job.clone_id}"
        owned = None
        reserved = False
        kept = temp
        code = "clone_failed"
        result: dict[str, Any] = {}
        try:
            with self._spaces.registration_lock:
                self._reserve(job, temp)
                reserved = True
                if self._stopped(job):
                    raise InterruptedError
                if job.parent == self._default:
                    job.parent.mkdir(exist_ok=True)
                elif not job.parent.is_dir():
                    raise CodeError("denied_location")
                temp.mkdir()
                owned = temp.lstat()
            with tempfile.TemporaryDirectory() as empty:
                roots, hashes, notes = self._download(job, temp, Path(empty))
            with self._spaces.registration_lock:
                self._reserve(job, temp)
                if not _ours(temp, owned) or self._stopped(job):
                    raise InterruptedError
                with self._lock:
                    if job.stop:
                        raise InterruptedError
                    job.phase = "adding"
                try:
                    osfs.rename_no_replace(temp, job.destination)
                except FileExistsError:
                    raise CodeError("destination_exists") from None
                kept = job.destination
                self._spaces.release_clone()
                reserved = False
                workspace, created = self._spaces.register_clone(command_id, kept, roots, hashes)
            result = {
                "workspace": _workspace_json(workspace, self._spaces),
                "created": created,
                "notes": notes,
            }
            try:
                revision = self._settings.read().document.revision
                self._settings.patch(
                    str(uuid.uuid4()), revision, {"code.clone_folder": str(job.parent)}
                )
            except SettingsError:
                pass  # A conflicting settings edit cannot undo a successful registration.
        except CodeError as exc:
            code = exc.code
        except TimeoutError:
            code = "timed_out"
        except RuntimeError as exc:
            if str(exc) in ("not_found_or_no_access", "sign_in_needed"):
                code = str(exc)
        except Exception:
            pass  # No native exception, address or Git output leaves the worker.
        finally:
            if not result:
                # Freeze the failure before cleanup. A late Cancel cannot change its cause.
                with self._lock:
                    job.stop = job.stop or code
                    result["code"] = job.stop
                if owned is not None:
                    try:
                        if job.phase != "adding" and _ours(temp, owned):
                            osfs.remove_tree(temp)
                        else:
                            result["destination"] = str(kept)
                    except OSError:
                        result["destination"] = str(kept)
                # wire() also names the planned destination after successful cleanup.
                result["kept"] = "destination" in result
            if reserved:
                self._spaces.release_clone()
            with self._lock:
                job.result = result
                job.phase = (
                    "done"
                    if "workspace" in result
                    else "cancelled"
                    if job.stop == "cancelled"
                    else "failed"
                )
                self._worker = None

    def _download(
        self, job: _Clone, temp: Path, empty: Path
    ) -> tuple[tuple[str, ...], dict[str, str], list[str]]:
        protocol = job.protocol
        if not protocol:
            try:
                with self._gh.slot():
                    choice = self._gh.output(
                        empty, ["config", "get", "git_protocol", "-h", _HOST], 32, timeout=3.0
                    )
                    protocol = choice.strip()
            except CodeError:
                pass
        ssh = protocol == "ssh"
        url = (f"git@{_HOST}:" if ssh else f"https://{_HOST}/") + job.repository + ".git"
        options = (
            "-c",
            f"core.hooksPath={empty.as_posix()}",
            "-c",
            "core.fsmonitor=false",
            "-c",
            "core.longpaths=true",
        )

        def git(*args: str, download: bool = False) -> str:
            try:
                return winproc.git(
                    job.parent if download else temp,
                    *options,
                    *args,
                    allowed_protocol=("ssh" if ssh else "https") if download else None,
                    timeout=max(0, job.deadline - self._clock()),
                    cancel=lambda: self._stopped(job),
                )
            except FileNotFoundError:
                raise CodeError("git_missing") from None

        # Persist the Windows setting and override any conditional config at checkout.
        no_links = ("-c", "core.symlinks=false") if os.name == "nt" else ()
        git(
            "clone",
            *no_links,
            "--no-checkout",
            "--origin=origin",
            "--no-recurse-submodules",
            f"--template={empty.as_posix()}",
            "--",
            url,
            str(temp),
            download=True,
        )
        with self._lock:
            job.phase = "writing"
        with winproc.untrusted_git():
            if not git("for-each-ref", "--count=1", "--format=%(objectname)"):
                return (), {}, []
            git(*no_links, "checkout", "-f", "--no-recurse-submodules")
            if os.path.lexists(temp / "commondir"):
                raise CodeError("clone_failed")
            hashes = _check_links(temp)
            roots = tuple(git(*ROOT_COMMITS).split())
            if not roots:
                raise CodeError("clone_failed")
            notes = []
            if any(
                entry.startswith("160000 ")
                for entry in git("ls-files", "--stage", "-z").split("\0")
            ):
                notes.append("submodules")
            if git("ls-files", "--", ":(attr:filter=lfs)"):
                notes.append("lfs")
            return roots, hashes, notes


def _link_target(root: Path, path: Path) -> Path:
    """Refuse Windows reparse points. On POSIX expand links before consuming '..'."""
    current = path.parent
    pending = [path.name]
    hops = 0
    while pending:
        part = pending.pop()
        if part in ("", "."):
            continue
        if part == "..":
            if current == root:
                raise CodeError("clone_failed")
            current = current.parent
            continue
        child = current / part
        info = child.lstat()
        if not _reparse(info):
            current = child
            continue
        hops += 1
        if os.name == "nt" or hops > 40:
            raise CodeError("clone_failed")
        target = os.readlink(child)
        if target.startswith("/"):
            raise CodeError("clone_failed")
        pending.extend(reversed(target.split("/")))
    return current


def _checked(root: Path, name: str) -> Path | None:
    """Where an entry of the clone leads, None without one. An entry in a folder of its own, such
    as `.github`, is looked at only once that folder is checked."""
    place = root
    for part in name.split("/"):
        entry = place / part
        try:
            entry.lstat()
        except FileNotFoundError, NotADirectoryError:
            return None
        place = _link_target(root, entry)
    return place


def _check_links(root: Path) -> dict[str, str]:
    files = {}
    for name in INSPECTION_PATHS:
        target = _checked(root, name)
        if target is None:
            continue
        if name in INSTRUCTION_FILES and unlinked(root, name) is not None:
            files[name] = target
        if name not in INSPECTION_DIRS:
            continue
        # Descend only through checked, plain directories. A relative directory
        # link can reach another subtree, or point back at one of its ancestors.
        pending = [(target, frozenset({root}))]
        seen: set[Path] = set()
        while pending:
            folder, ancestors = pending.pop()
            if folder in ancestors:
                raise CodeError("clone_failed")
            if folder in seen or not stat.S_ISDIR(folder.lstat().st_mode):
                continue
            seen.add(folder)
            for child in folder.iterdir():
                pending.append((_link_target(root, child), ancestors | {folder}))
    return instruction_hashes(files)


def _ours(temp: Path, owned: os.stat_result) -> bool:
    return not chain_has_reparse(temp, strict=True) and os.path.samestat(owned, temp.lstat())
