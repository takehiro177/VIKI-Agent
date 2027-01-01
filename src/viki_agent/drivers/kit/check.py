"""Whether an installed version of an agent asks before each step, tried out on this computer."""

from __future__ import annotations

import asyncio
import hashlib
import json
import os
import threading
from collections.abc import Awaitable, Callable
from contextlib import suppress
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Literal

from viki_agent import osfs, protection
from viki_agent.api_json import unique_object
from viki_agent.drivers.base import StartError
from viki_agent.drivers.kit.home import write

REVISION = 2  # Raise when the trial changes: each version is then tried again.
SEEN = 0  # In place of a revision: it happened in a real chat, which no trial takes back.
MAX_BYTES = 128 * 1024
MSG_UNASKED = "A tool ran without VIKI Agent's permission."
MSG_UNSAVED = (
    " VIKI Agent couldn't save that, so this version can start again after a restart. Check "
    "access to the app's data folder."
)
_STORE_ERRORS = (OSError, ValueError, TypeError, RecursionError, protection.ProtectionError)


@dataclass(frozen=True)
class CheckResult:
    state: Literal["passed", "failed", "untried"]
    reason: str = ""


@dataclass(frozen=True)
class _Entry:
    version: str
    revision: int
    failure: str


def _key(cli: Path, version: str) -> str:
    info = cli.stat()
    identity = (os.path.normcase(cli.absolute()), info.st_size, info.st_mtime_ns, version)
    return hashlib.sha256(json.dumps(identity).encode()).hexdigest()


def _read(path: Path) -> dict[str, _Entry]:
    protection.require_private_directory(path.parent)
    try:
        info = path.lstat()
    except FileNotFoundError:
        return {}
    protection.require_private_file(path)
    if info.st_nlink != 1 or info.st_size > MAX_BYTES:
        raise ValueError
    raw = json.loads(
        osfs.read_regular(path, MAX_BYTES, follow_symlinks=False), object_pairs_hook=unique_object
    )
    if not isinstance(raw, dict):
        raise ValueError
    entries = {key: _Entry(**value) for key, value in raw.items()}
    for entry in entries.values():
        if not (
            isinstance(entry.version, str)
            and type(entry.revision) is int
            and isinstance(entry.failure, str)
        ):
            raise ValueError
    return entries


def _save(path: Path, entries: dict[str, _Entry]) -> None:
    passes = [key for key, entry in entries.items() if not entry.failure]
    for discard in passes[:-32]:
        del entries[discard]
    data = json.dumps({key: asdict(entry) for key, entry in entries.items()})
    if len(data) > MAX_BYTES:
        raise ValueError  # never evict a known failure
    write(path.parent, {path.name: data})


class VersionChecks:
    """One agent's checks. A chat can leave while others still need the answer."""

    def __init__(
        self,
        path: Path,
        trial: Callable[[Path, str], Awaitable[CheckResult]],
        unchecked: Callable[[], bool | None],
    ) -> None:
        self._path, self._trial, self._unchecked = path, trial, unchecked
        self._running: dict[str, asyncio.Task[CheckResult]] = {}
        self._lock = threading.Lock()
        self._failed: dict[str, str] = {}
        # Every failure that was ever read or seen here: the store can fail while the app runs.
        self._kept: dict[str, _Entry] = {}
        self._unsaved = False  # the disk does not hold all of them
        self._chats: dict[str, list[Callable[[str], None]]] = {}  # how to end each that runs
        self._closed = ""  # why no check is left to wait for
        self._early: dict[tuple[Path, str], asyncio.Task[None]] = {}

    async def admit(self, cli: Path, version: str) -> str:
        """Wait until it is known that this version asks before each step. Returns the name for
        what was let in, which the file keeps when another takes its place. Raises `StartError`."""
        try:
            key = await asyncio.to_thread(_key, cli, version)
            if failure := self._closed or self._failed.get(key):
                raise StartError("bad_request", failure)
            task = self._running.get(key)
            if task is None:
                task = asyncio.create_task(self._check(cli, version, key))
                self._running[key] = task
                task.add_done_callback(lambda done: self._finished(key, done))
            result = await asyncio.shield(task)
            allowed = result.state == "passed" or (
                result.state == "untried" and await asyncio.to_thread(self._unchecked) is True
            )
            if await asyncio.to_thread(_key, cli, version) != key:
                raise StartError("bad_request", "The program changed during the check. Try again.")
        except _STORE_ERRORS:
            raise StartError(
                "bad_request",
                f"VIKI Agent couldn't read the program or keep its checks for version {version}. "
                "Check access to the program and the app's data folder, then try again.",
            ) from None
        if failure := self._failed.get(key) or self._closed:
            raise StartError("bad_request", failure)
        if not allowed:
            raise StartError(
                "bad_request",
                f"VIKI Agent couldn't check version {version}. {result.reason} Try again or "
                'turn on "Use versions that could not be checked" in Settings.',
            )
        return key

    def watch(self, key: str, stop: Callable[[str], None]) -> Callable[[], None]:
        """Have `stop` told why as soon as what was let in as `key` loses its pass. Returns what a
        chat calls when it closes. Raises `StartError` when the pass is lost already."""
        if failure := self._failed.get(key):
            raise StartError("bad_request", failure)
        self._chats.setdefault(key, []).append(stop)

        def leave() -> None:
            chats = self._chats.get(key, [])
            if stop in chats:
                chats.remove(stop)
                if not chats:
                    del self._chats[key]

        return leave

    def _stop_chats(self, key: str) -> None:
        """A version that failed ends in every chat, whoever found it out."""
        for stop in tuple(self._chats.pop(key, ())):
            stop(self._failed[key])

    def expect(self, cli: Path, version: str) -> None:
        """Check a version before a chat has to wait for it. Once: a chat that gets no yes from
        this asks anew, and is told why."""
        if (cli, version) not in self._early:
            self._early[cli, version] = asyncio.create_task(self._quietly(cli, version))

    async def _quietly(self, cli: Path, version: str) -> None:
        with suppress(StartError):
            await self.admit(cli, version)

    def _finished(self, key: str, task: asyncio.Task[CheckResult]) -> None:
        self._running.pop(key)
        if not task.cancelled():
            task.exception()  # the last chat to wait for it may have left
        if key in self._failed:  # a chat can run what could not be checked until now
            self._stop_chats(key)

    async def _check(self, cli: Path, version: str, key: str) -> CheckResult:
        known = await asyncio.to_thread(self._stored, key, version)
        if known is not None:
            return known
        try:
            result = await self._trial(cli, version)
        except asyncio.CancelledError:
            # Only `close` cancels this. The chats that wait for it hear why.
            return CheckResult("untried", self._closed)
        except Exception:
            result = CheckResult("untried", "The check stopped before it finished.")
        if await asyncio.to_thread(_key, cli, version) != key:
            raise StartError("bad_request", "The program changed during the check. Try again.")
        if result.state == "failed":
            failure = result.reason or "A step ran without permission."
            await asyncio.to_thread(self._keep, key, _Entry(version, REVISION, failure))
        elif result.state == "passed":
            await asyncio.to_thread(self._stored, key, version, passed=True)
        return result

    def _stored(self, key: str, version: str, *, passed: bool = False) -> CheckResult | None:
        """What is known of this version, which has now `passed` or not. What the store could not
        take before goes into it too."""
        # A running chat can withdraw a pass while another chat is checking this file.
        with self._lock:
            saved = _read(self._path)
            self._kept = {**{k: e for k, e in saved.items() if e.failure}, **self._kept}
            entries = {**saved, **self._kept}
            known = entries.get(key)
            if known and known.version != version:
                raise ValueError
            if known and known.revision not in (REVISION, SEEN):
                known = None
            if passed and not (known and known.failure):
                known = _Entry(version, REVISION, "")
                entries.pop(key, None)  # the newest stands last
                entries[key] = known
                self._kept.pop(key, None)
            if known and known.failure:
                self._kept[key] = known
                message = f"Version {version} failed its permission check. {known.failure}"
                for other, entry in reversed(entries.items()):
                    if other != key and not entry.failure:
                        message += f" The last version that passed was {entry.version}."
                        break
                self._failed[key] = message
            if entries != saved:
                _save(self._path, entries)
            self._unsaved = False
            if known is None:
                return None
            return CheckResult("failed" if known.failure else "passed", known.failure)

    def distrust(self, key: str, version: str) -> str:
        """What was let in as `key` ran a tool without asking. Every chat that runs it ends now,
        and none starts with it again. Returns what the user has to know of it besides."""
        unsaved = self._keep(key, _Entry(version, SEEN, MSG_UNASKED))
        self._stop_chats(key)
        return unsaved

    def _keep(self, key: str, failure: _Entry) -> str:
        """Remember that a version failed, whatever the disk does. Returns what the user has to
        know of it besides."""
        with self._lock:
            known = self._kept.get(key)
            if known is not None and known.revision == SEEN:
                failure = known  # what a real chat did says more than a trial
            self._kept[key] = failure
        said = f"Version {failure.version} failed its permission check. {failure.failure}"
        self._failed[key] = said
        try:
            self._stored(key, failure.version)
        except _STORE_ERRORS:
            self._save_failures()
        unsaved = MSG_UNSAVED if self._unsaved else ""
        self._failed[key] += unsaved
        return unsaved

    def _save_failures(self) -> None:
        """Put a new store in the place of one that takes no change, with every failure that is
        known. What passed is found out anew."""
        with self._lock:
            self._unsaved = True
            with suppress(*_STORE_ERRORS):
                _save(self._path, dict(self._kept))
                self._unsaved = False

    async def close(self) -> None:
        self._closed = "VIKI Agent is closing."
        tasks = tuple(self._running.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, *self._early.values(), return_exceptions=True)
        if self._unsaved:
            await asyncio.to_thread(self._save_failures)
