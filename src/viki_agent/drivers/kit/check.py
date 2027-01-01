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
        chats = self._chats.setdefault(key, [])
        chats.append(stop)

        def leave() -> None:
            if stop in chats:
                chats.remove(stop)

        return leave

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
        if result.state != "untried":
            await asyncio.to_thread(self._stored, key, version, result)
        return result

    def _stored(
        self, key: str, version: str, result: CheckResult | None = None, *, seen: bool = False
    ) -> CheckResult | None:
        # A running chat can withdraw a pass while another chat is checking this file.
        with self._lock:
            entries = _read(self._path)
            old = entries.get(key)
            if old and old.version != version:
                raise ValueError
            if old and old.revision not in (REVISION, SEEN):
                old = None
            if old and old.failure:
                result, seen = CheckResult("failed", old.failure), old.revision == SEEN
            if result is None:
                return CheckResult("passed") if old else None
            failure = ""
            if result.state == "failed":
                failure = result.reason or "A step ran without permission."
            if failure:
                message = f"Version {version} failed its permission check. {failure}"
                for other, entry in reversed(entries.items()):
                    if other != key and not entry.failure:
                        message += f" The last version that passed was {entry.version}."
                        break
                self._failed[key] = message
            entry = _Entry(version, SEEN if seen else REVISION, failure)
            if old != entry:
                entries.pop(key, None)
                entries[key] = entry
                _save(self._path, entries)
            return result

    def distrust(self, key: str, version: str) -> None:
        """What was let in as `key` ran a tool without asking. Every chat that runs it ends now,
        and none starts with it again. No disk error stops this."""
        result = CheckResult("failed", "A tool ran without VIKI Agent's permission.")
        try:
            self._stored(key, version, result, seen=True)
        except _STORE_ERRORS:
            self._failed[key] = f"Version {version} ran a tool without permission."
            if not self._kept_failures(key, _Entry(version, SEEN, result.reason)):
                self._failed[key] += (
                    " VIKI Agent couldn't save that failure. Check access to the app's data folder."
                )
        for stop in tuple(self._chats.pop(key, ())):
            stop(self._failed[key])

    def _kept_failures(self, key: str, failure: _Entry) -> bool:
        """Take back a pass that the store could not change: start it anew with the failures alone.
        Returns whether they are saved."""
        with self._lock:
            entries: dict[str, _Entry] = {}
            with suppress(*_STORE_ERRORS):
                entries = {
                    name: entry for name, entry in _read(self._path).items() if entry.failure
                }
            try:
                self._path.unlink(missing_ok=True)  # even if nothing can be written in its place
                _save(self._path, {**entries, key: failure})
            except _STORE_ERRORS:
                return False
            return True

    async def close(self) -> None:
        self._closed = "VIKI Agent is closing."
        tasks = tuple(self._running.values())
        for task in tasks:
            task.cancel()
        await asyncio.gather(*tasks, *self._early.values(), return_exceptions=True)
