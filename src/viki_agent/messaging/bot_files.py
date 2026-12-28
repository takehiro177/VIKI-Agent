"""The files a Bot wrote: one row per file across its main chat and its listed threads.

The chats are the ones the sidebar shows under the Bot (`BotService.threads`); routine runs and
shared-thread turns are not among them. A chat in provider_sessions has no Claude transcript
to read: it is left out, and the answer says so (`agent_chats`). The writes come from
`Catalog.written_files`, one bounded scan per call, and nothing is cached or stored.
The window route and the CLI operation both serve `BotFiles.read`'s answer as it is.
"""

from __future__ import annotations

import json
import ntpath
import sys
import time
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

from viki_agent.catalog import Catalog
from viki_agent.conversations.artifacts import _posix_key, _workspace_path
from viki_agent.messaging.bots import BotError, BotService
from viki_agent.messaging.bots_api import MAX_RESPONSE

FILES_LIMIT = 100
MAX_FOLDER_NAME = 255

Place = Literal["vault", "folder", "outside"]
_PRECEDENCE = (
    "cancelled",
    "time_budget",
    "scan_budget",
    "chat_cap",
    "file_budget",
    "row_cap",
    "response_budget",
    "read_failed",
    "agent_chats",  # last: it stays true, so it would hide every other one
)


def _encoded(value: object) -> int:
    """The byte length Starlette's JSONResponse gives `value`."""
    return len(
        json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode(
            "utf-8"
        )
    )


def _folder_name(root: Path) -> str | None:
    name = root.name
    if not 1 <= len(name) <= MAX_FOLDER_NAME or any(ord(c) < 32 for c in name):
        return None
    try:
        name.encode("utf-8")  # a lone surrogate from the filesystem has no text form
    except UnicodeEncodeError:
        return None
    return name


def place(raw: str, root: Path | None, vault: Path) -> tuple[Place, str, str | None]:
    """Where `raw` lies for a chat run in `root` (None: the vault): its place, its path ("/"-joined
    and relative for vault and folder, else `raw` as written) and, for a folder, the folder's last
    name only. `_workspace_path` decides inside or not, so a path through a private folder
    (`.claude`, `.git`, `.env`) is `outside`."""
    if root is None:
        display, state = _workspace_path(raw, vault)
        if state == "workspace_relative":
            return "vault", display, None
        return "outside", raw, None
    display, state = _workspace_path(raw, root)
    name = _folder_name(root)
    if state == "workspace_relative" and name is not None:
        return "folder", display, name
    return "outside", raw, None


def _merge_key(where: str, root: str, path: str) -> tuple[str, str, str]:
    """What makes two rows one file: the place, the folder's root and the path, each as the
    platform compares names, so one file spelled two ways is one row (the row keeps the newest
    write's own spelling). Windows ignores case and treats "/" as "\\"; macOS ignores case, and
    Unicode normalization, in the paths `_workspace_path` made relative; Linux is exact. An
    outside path is a raw string from the transcript, so macOS leaves it exact."""
    if sys.platform == "win32":
        if where == "outside":
            return where, "", ntpath.normcase(path)
        return where, ntpath.normcase(root), path.casefold()
    if where == "outside":
        return where, "", path
    return where, _posix_key(root), _posix_key(path)


def _reason(flags: set[str]) -> str:
    return next((reason for reason in _PRECEDENCE if reason in flags), "")


@dataclass(frozen=True)
class BotFiles:
    bots: BotService
    catalog: Catalog
    active_vault: Callable[[], str]

    def read(
        self,
        bot_id: str,
        cancelled: Callable[[], bool] = lambda: False,
        *,
        clock: Callable[[], float] = time.monotonic,
    ) -> dict[str, Any]:
        bot = self.bots.record(bot_id)
        # The catalog reads the active vault's projects: another vault's Bot would read the wrong
        # transcripts, as its chat would run in the wrong vault (server.bot_chat_status).
        if bot["workspace_id"] != self.active_vault():
            raise BotError("workspace_restart_required")
        listed = self.bots.threads(bot["bot_id"])
        titles: dict[str, str | None] = {bot["chat_session_id"]: None}
        for thread in listed["threads"]:
            titles.setdefault(thread["session_id"], thread["title"])
        with self.bots.store._connection() as connection:
            excluded = {
                session_id: provider
                for session_id, provider in connection.execute(
                    "SELECT session_id, provider FROM provider_sessions "
                    "WHERE session_id IN (SELECT value FROM json_each(?))",
                    (json.dumps(list(titles)),),
                )
            }
        agents = sorted(set(excluded.values()))
        read = [chat for chat in titles if chat not in excluded]
        scan = self.catalog.written_files(read, cancelled=cancelled, clock=clock)
        flags: set[str] = {scan.reason} if scan.reason else set()
        if agents:
            flags.add("agent_chats")
        if listed["has_more"]:
            flags.add("chat_cap")
        if scan.reason == "cancelled":
            return self._answer(bot["bot_id"], [], _reason(flags), agents, scan.scanned, scan.total)

        newest: dict[tuple[str, str, str], dict[str, Any]] = {}
        for written in scan.files:
            where, path, folder = place(written.path, written.root, self.catalog.vault)
            # An outside row names no root on the wire, so its raw path alone is the file.
            root = "" if where == "outside" or written.root is None else str(written.root)
            key = _merge_key(where, root, path)
            row = {
                "place": where,
                "path": path,
                "folder": folder,
                "at": written.at,
                "session_id": written.session_id,
                "title": titles[written.session_id],
                "writes": written.writes,
            }
            kept = newest.get(key)
            if kept is None:
                newest[key] = row
                continue
            total = kept["writes"] + written.writes
            # The newest write names the row. Files arrive in chat order, so on a tie the chat
            # listed first, already held, keeps it.
            if written.at > kept["at"]:
                newest[key] = {**row, "writes": total}
            else:
                kept["writes"] = total

        rows = list(newest.values())
        rows.sort(key=lambda r: (r["path"], r["session_id"], r["place"], r["folder"] or ""))
        rows.sort(key=lambda r: r["at"], reverse=True)  # stable: ties keep the order above
        if len(rows) > FILES_LIMIT:
            rows = rows[:FILES_LIMIT]
            flags.add("row_cap")
        return self._answer(
            bot["bot_id"], rows, _reason(flags), agents, scan.scanned, scan.total, flags
        )

    @staticmethod
    def _answer(
        bot_id: str,
        rows: list[dict[str, Any]],
        reason: str,
        agents: list[str],
        scanned: int,
        total: int,
        flags: set[str] | None = None,
    ) -> dict[str, Any]:
        def framed(files: list[dict[str, Any]], why: str) -> dict[str, Any]:
            return {
                "bot_id": bot_id,
                "files": files,
                "state": "partial" if why else "ready",
                "reason": why,
                "agents": agents,
                "scanned": scanned,
                "total": total,
            }

        sizes = [_encoded(row) for row in rows]

        def fits(count: int, why: str) -> bool:
            return _encoded(framed([], why)) + sum(sizes[:count]) + max(count - 1, 0) <= (
                MAX_RESPONSE
            )

        if fits(len(rows), reason):
            return framed(rows, reason)
        reason = _reason({*(flags or set()), "response_budget"})
        count = len(rows)
        while count and not fits(count, reason):
            count -= 1  # the oldest row goes first
        return framed(rows[:count], reason)
