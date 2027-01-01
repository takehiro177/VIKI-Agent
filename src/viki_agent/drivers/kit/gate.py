"""Who says yes to a step of an agent that asks before each one.

Such an agent runs in its own asking mode whatever the user picked, and this app answers by that
pick. A step is judged by the agent's own name of the tool and by what it touches, never by what
the agent says it is: one agent reports every call to a server as a read.

The gate also remembers each yes, so that a step that ran without one is found. It finds such a
step, it cannot prevent it.
"""

from __future__ import annotations

import os
import re
import stat
import sys
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from viki_agent.drivers.provider import ModeReach
from viki_agent.drivers.roster import agent_place

MAX_REMEMBERED = 4096

StepKind = Literal[
    "read",  # reads `paths`
    "edit",  # writes, moves or deletes `paths`
    "command",  # runs `command`
    "web",  # fetches a page or searches the web
    "server",  # a tool of an MCP server
    "own",  # its notes, its helpers and its running work, whose steps ask for themselves
    "question",  # asks the user, on a card of its own
    "other",
]
Verdict = Literal["yes", "ask", "no"]

MSG_KEPT = (
    "VIKI Agent refused this: its own data and this agent's settings are not for chats to read or "
    "change. Go on without it, and say in your reply what should change."
)


@dataclass(frozen=True, kw_only=True)
class Step:
    """One thing an agent wants to do."""

    id: str  # the agent's own id of the call
    kind: StepKind
    tool: str  # the agent's own name of the tool
    label: str = ""  # the window's name for such a tool; without one it shows no row
    detail: str = ""  # one line about it, for its row and its card
    paths: tuple[str, ...] = ()  # as the agent wrote them, from the working folder
    command: str = ""
    change: str = ""  # what an edit would write
    agent: str = ""  # the subagent that wants it, empty for the chat's own agent


class Kept:
    """What no step may touch in any mode: this app's data, with the agent's private settings in
    it. A guard against a mistake, not a wall: a script can spell a path in ways it cannot see."""

    def __init__(self, folder: Path, env: Mapping[str, str], open_folders: Sequence[Path]) -> None:
        """`env` is the environment of the agent's process, whose variables can name the folder.
        `open_folders`, inside the folder, are the chat's own."""
        self._folder, self._open = folder, tuple(open_folders)
        spelled, names = {str(folder)}, []
        home = Path.home()
        if folder.is_relative_to(home):
            spelled.add(f"~/{folder.relative_to(home).as_posix()}")
        for name, value in env.items():
            if not os.path.isabs(value):
                continue
            place = Path(value)
            if place.is_relative_to(folder):
                if not any(map(place.is_relative_to, self._open)):
                    names.append(name.casefold())
            elif folder.is_relative_to(place):
                rest = folder.relative_to(place).as_posix()
                for start in (f"%{name}%", f"${name}", f"${{{name}}}", f"$env:{name}"):
                    spelled.add(f"{start}/{rest}")
        self._spelled = tuple(_flat(text) for text in spelled)
        self._names = tuple(names)
        self._open_spelled = tuple(_flat(str(own)) for own in self._open)

    def named_in(self, command: str) -> bool:
        text = _flat(command)
        for own in self._open_spelled:
            text = text.replace(own, "")
        return any(
            re.search(rf"{re.escape(place)}(?![\w.-])", text) for place in self._spelled
        ) or any(re.search(rf"(?<!\w){re.escape(name)}(?!\w)", text) for name in self._names)

    def holds(self, path: Path) -> bool:
        return path.is_relative_to(self._folder) and not any(map(path.is_relative_to, self._open))


class Gate:
    def __init__(self, reach: ModeReach, folders: Sequence[Path], kept: Kept) -> None:
        """`folders` are the chat's, its working folder first."""
        self._reach: ModeReach = reach
        self._folders = tuple(folders)
        self._kept = kept
        self.left_out: tuple[Path, ...] = ()  # within `folders`, yet not this chat's
        self._yes: dict[str, None] = {}  # oldest first

    def refusal(self, step: Step) -> str | None:
        """Why this app refuses a step in any mode, by its words alone: quick, for the hook."""
        if step.kind in ("own", "question"):
            return None
        cwd = self._folders[0]
        if any(self._kept.holds(Path(os.path.normpath(cwd / raw))) for raw in step.paths):
            return MSG_KEPT
        told = step.command or ("" if step.paths else step.detail)
        return MSG_KEPT if told and self._kept.named_in(told) else None

    def judge(self, step: Step) -> Verdict:
        """This app's answer to the agent's request; "ask" leaves it to the user. Reads the disk."""
        if step.kind == "own":
            return "yes"
        try:
            places = [(self._folders[0] / raw).resolve() for raw in step.paths]
        except OSError, ValueError, RuntimeError:
            return "no"
        if self.refusal(step) is not None or any(map(self._kept.holds, places)):
            return "no"
        if step.kind == "question" or any(map(self._taken_away, places)):
            return "ask"
        if self._reach == "full":
            return "yes"
        if not places or self._reach == "auto":
            return "ask"  # in Auto the agent's own reviewer has already turned this one down
        writes = step.kind == "edit" and self._reach == "edits"
        if (step.kind != "read" and not writes) or not all(map(_plain, step.paths)):
            return "ask"
        return "yes" if all(self._inside(place, writes) for place in places) else "ask"

    def note_yes(self, call_id: str) -> None:
        self._yes[call_id] = None
        if len(self._yes) > MAX_REMEMBERED:
            del self._yes[next(iter(self._yes))]

    def ran_unasked(self, step: Step) -> bool:
        """Whether a step that ran lacked the yes its chat's mode asks for. In Auto an agent
        reads without asking anyone."""
        return (
            step.kind not in ("own", "question")
            and step.id not in self._yes
            and not (step.kind == "read" and self._reach == "auto")
        )

    def _taken_away(self, path: Path) -> bool:
        return any(path.is_relative_to(folder.resolve()) for folder in self.left_out)

    def _inside(self, path: Path, writes: bool) -> bool:
        """Whether a real path is in one of the chat's folders. An edit must also be of an
        ordinary file, and not where an agent or Git takes its settings from."""
        try:
            roots = (folder.resolve(strict=True) for folder in self._folders)
            within = next(filter(path.is_relative_to, roots), None)
            if within is None or not writes:
                return within is not None
            relative = path.relative_to(within).as_posix()
            if agent_place(relative) or ".git" in relative.casefold().split("/"):
                return False
            try:
                info = path.lstat()
            except FileNotFoundError:
                return True
            return stat.S_ISREG(info.st_mode) and info.st_nlink == 1
        except OSError, ValueError, RuntimeError:
            return False


def _plain(raw: str) -> bool:
    """Whether every program reads this path the same way: no `~`, `..` or wildcard, and on Windows
    no stream, device, share or end that the system drops."""
    if not raw or raw != raw.strip() or not raw.isprintable() or raw[0] in "~$%":
        return False
    if re.search(r"[*?<>|\"]", raw) or raw.startswith(("\\\\", "//")):
        return False
    parts = [part for part in re.split(r"[\\/]", raw) if part]
    if ".." in parts:
        return False
    if sys.platform != "win32":
        return True
    if parts and re.fullmatch(r"[A-Za-z]:", parts[0]):
        parts = parts[1:]
    return not any(
        part != "." and (":" in part or part[-1] in ". " or os.path.isreserved(part))
        for part in parts
    )


def _flat(text: str) -> str:
    """One spelling of a path's separators, quotes and case."""
    return re.sub(r"[\\/]+", "/", re.sub(r"[\"'`^]", "", text)).casefold()
