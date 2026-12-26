"""The frozen copies that reviewing chats read (`review_copy`), one folder a chat, named by its
session id in `<data>/review-runs`.

Beside a copy, `<session id>.json` keeps when it was made and what `moved` compares the asking
chat's folder with. It holds file names, so it stays out of the store. The copy goes when its chat
closes, that file with the next launch (`sweep`): what changed can still be told after the chat
was closed.

All of it blocks for seconds, so it runs in threads. The calls of one chat run one after the other,
also when whoever asked is gone: a thread can't be cancelled, and two must not meet in one folder.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
from collections import defaultdict
from collections.abc import Callable, Coroutine
from pathlib import Path
from typing import Any

from viki_agent import osfs
from viki_agent.code import review_copy
from viki_agent.code.code_git import CodeGit
from viki_agent.code.review_copy import CHANGES, CopyRefused
from viki_agent.code.worktree_archive import _UUID
from viki_agent.session_temp import _plain_folder

log = logging.getLogger(__name__)

CLOSE_S = 10.0
_STATE = ".json"


class ReviewFolders:
    def __init__(self, folder: Path, git: CodeGit) -> None:
        self._folder = folder
        self._git = git
        self._made: dict[str, str] = {}
        self._turns: defaultdict[str, asyncio.Lock] = defaultdict(asyncio.Lock)
        self._tasks: set[asyncio.Task[Any]] = set()
        self._sweeping: asyncio.Task[None] | None = None

    def folder(self, session_id: str) -> Path:
        return self._folder / session_id

    def made_at(self, session_id: str) -> str | None:
        """When the chat's newest copy of this launch was made."""
        return self._made.get(session_id)

    async def ready(self, session_id: str) -> bool:
        """Whether the chat's copy is there and whole."""
        whole = self.folder(session_id) / CHANGES
        return session_id in self._made and await asyncio.to_thread(whole.is_file)

    async def check(self, root: Path) -> None:
        """Raises `CopyRefused` for a folder that no copy can be made of."""
        await asyncio.to_thread(review_copy.check, self._git, root)

    async def make(self, session_id: str, root: Path, base: str | None) -> None:
        """Copy `root` for the chat, or bring its copy to `root`'s state of now. Raises
        `CopyRefused`; an older copy may then still be there."""
        made_at = await self._in_turn(session_id, lambda: self._make(session_id, root, base))
        self._made[session_id] = made_at  # not for a caller that is gone: its chat may be too

    async def moved(self, session_id: str, root: Path, made_at: str) -> list[str] | None:
        """The files of `root` that changed since the chat's copy of `made_at`; None when that
        can't be told, also because another copy has taken its place."""
        return await self._in_turn(session_id, lambda: self._moved(session_id, root, made_at))

    def closed(self, session_id: str) -> None:
        """Any chat closed, on the loop. Its copy is gone from now on, for a chat that is opened
        again at once too, and its folder is deleted once nothing else works in it."""
        if session_id in self._turns:  # else it never had one
            self._made.pop(session_id, None)
            folder = self.folder(session_id)
            self._spawn(self._in_turn(session_id, lambda: review_copy.delete(folder)))

    def sweep(self) -> None:
        """At launch, on the loop: delete what an earlier one left. A copy made meanwhile waits."""
        self._sweeping = self._spawn(asyncio.to_thread(self._sweep))

    async def close(self) -> None:
        """At shutdown, once the chats are closed."""
        if self._tasks:
            await asyncio.wait(self._tasks, timeout=CLOSE_S)

    async def _in_turn[T](self, session_id: str, work: Callable[[], T]) -> T:
        async def run() -> T:
            async with self._turns[session_id]:
                if self._sweeping is not None:
                    await asyncio.wait({self._sweeping})
                return await asyncio.to_thread(work)

        return await asyncio.shield(self._spawn(run()))

    def _spawn[T](self, work: Coroutine[Any, Any, T]) -> asyncio.Task[T]:
        task = asyncio.create_task(work)
        self._tasks.add(task)
        task.add_done_callback(self._ended)
        return task

    def _ended(self, task: asyncio.Task[Any]) -> None:
        self._tasks.discard(task)
        if not task.cancelled():
            task.exception()  # a refusal whose call is gone was heard by nobody

    # --- in a thread

    def _state(self, session_id: str) -> Path:
        return self._folder / f"{session_id}{_STATE}"

    def _make(self, session_id: str, root: Path, base: str | None) -> str:
        copy = review_copy.make(self._git, root, self.folder(session_id), base=base)
        state = self._state(session_id)
        try:
            state.unlink(missing_ok=True)
            with osfs.open_new_private(state) as out:
                kept = {"made_at": copy.made_at, "state": copy.state}
                out.write(json.dumps(kept).encode())
        except OSError as exc:
            log.warning("review copy: state not kept (%s)", type(exc).__name__)
            review_copy.delete(self.folder(session_id))
            raise CopyRefused("git_failed") from None
        return copy.made_at

    def _moved(self, session_id: str, root: Path, made_at: str) -> list[str] | None:
        try:
            kept = json.loads(self._state(session_id).read_bytes())
            if kept["made_at"] != made_at:
                return None
            return review_copy.changed_since(self._git, root, kept["state"])
        except OSError, ValueError, CopyRefused:
            return None

    def _sweep(self) -> None:
        try:
            review_copy.sweep(self._folder, ())
            if _plain_folder(self._folder):
                for name in os.listdir(self._folder):
                    if name.endswith(_STATE) and _UUID.fullmatch(name.removesuffix(_STATE)):
                        (self._folder / name).unlink(missing_ok=True)
        except Exception as exc:
            log.warning("review copies not swept (%s)", type(exc).__name__)
