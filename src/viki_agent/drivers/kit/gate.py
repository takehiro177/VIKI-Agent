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

from viki_agent.drivers.kit.hook import ENV as HOOK_ENV
from viki_agent.drivers.provider import ModeReach
from viki_agent.drivers.roster import agent_place
from viki_agent.workspaces import root_key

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
MSG_ODD = (
    "VIKI Agent refused this: it can't check a path that is spelled like this. Name the file by "
    "its ordinary path."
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
    unknown: tuple[str, ...] = ()  # what else a read or an edit was told that nobody here knows
    command: str = ""
    change: str = ""  # what an edit would write
    agent: str = ""  # the subagent that wants it, empty for the chat's own agent


@dataclass(frozen=True)
class Judged:
    """This app's answer to a step, with where the step's paths led as it was given, and which of
    those places are in a folder that was taken away from the chat."""

    verdict: Verdict
    places: tuple[Path, ...] = ()
    away: tuple[Path, ...] = ()


class Kept:
    """What no step may touch in any mode: this app's data, with the agent's private settings in
    it. A guard against a mistake, not a wall: a script can spell a path in ways it cannot see, and
    who could give one of these files a second name elsewhere could read it without this app."""

    def __init__(self, folder: Path, env: Mapping[str, str], open_folders: Sequence[Path]) -> None:
        """`env` is the environment of the agent's process, whose variables can name the folder.
        `open_folders`, inside the folder, are the chat's own."""
        real = folder.resolve()
        self._folders = {_same(folder), _same(real)}
        # Each with where it has to be: a link in its place opens nothing.
        self.open = {own: real / own.relative_to(folder) for own in open_folders}
        spelled, names = {str(folder)}, [HOOK_ENV.casefold()]
        home = Path.home()
        if folder.is_relative_to(home):
            spelled.add(f"~/{folder.relative_to(home).as_posix()}")
        for name, value in env.items():
            if not os.path.isabs(value):
                continue
            place = Path(value)
            if place.is_relative_to(folder):
                if self.holds(place):
                    names.append(name.casefold())
            elif folder.is_relative_to(place):
                rest = folder.relative_to(place).as_posix()
                for start in (f"%{name}%", f"${name}", f"${{{name}}}", f"$env:{name}"):
                    spelled.add(f"{start}/{rest}")
        self._spelled = tuple(_flat(text) for text in spelled)
        self._names = tuple(names)
        self._open_spelled = tuple(_flat(str(own)) for own in open_folders)

    def named_in(self, command: str) -> bool:
        text = _flat(command)
        for own in self._open_spelled:
            text = text.replace(own, "")
        return any(
            re.search(rf"{re.escape(place)}(?![\w.-])", text) for place in self._spelled
        ) or any(re.search(rf"(?<!\w){re.escape(name)}(?!\w)", text) for name in self._names)

    def holds(self, path: Path) -> bool:
        return any(map(_same(path).is_relative_to, self._folders)) and not any(
            path.is_relative_to(own) or path.is_relative_to(real) for own, real in self.open.items()
        )


class Gate:
    def __init__(self, reach: ModeReach, folders: Sequence[Path], kept: Kept) -> None:
        """`folders` are the chat's, its working folder first. What `kept` leaves open is too."""
        self._reach: ModeReach = reach
        self._cwd = folders[0]
        # Each with where it is now. One that leads elsewhere later is none of the chat's any more.
        self._folders = {**{folder: folder.resolve() for folder in folders}, **kept.open}
        self._kept = kept
        self.left_out: tuple[Path, ...] = ()  # within `folders`, yet not this chat's
        self._yes: dict[str, None] = {}  # oldest first

    def refusal(self, step: Step) -> str | None:
        """Why this app refuses a step in any mode, by its words alone: quick, for the hook."""
        if step.kind in ("own", "question"):
            return None
        told = (*step.paths, *step.unknown)
        if any(map(_odd, told)):
            return MSG_ODD
        if any(self._kept.holds(self._named(raw)) for raw in told):
            return MSG_KEPT
        words = "\n".join(filter(None, (step.command, *step.unknown)))
        words = words or ("" if step.paths else step.detail)
        return MSG_KEPT if words and self._kept.named_in(words) else None

    def judge(self, step: Step) -> Judged:
        """This app's answer to the agent's request; "ask" leaves it to the user. Reads the disk."""
        if step.kind == "own":
            return Judged("yes")
        if self.refusal(step) is not None:
            return Judged("no")
        try:
            places = tuple(map(self._leads, step.paths))
            perhaps = [self._leads(raw) for raw in step.unknown if _plain(raw)]
        except OSError, ValueError, RuntimeError:
            return Judged("no")
        if any(map(self._kept.holds, (*places, *perhaps))):
            return Judged("no")
        away = tuple(filter(self._taken_away, places))
        return Judged("ask" if away else self._verdict(step, places), places, away)

    def _verdict(self, step: Step, places: tuple[Path, ...]) -> Verdict:
        if step.kind == "question":
            return "ask"
        if self._reach == "full":
            return "yes"
        if not places or step.unknown or self._reach == "auto":
            return "ask"  # in Auto the agent's own reviewer has already turned this one down
        writes = step.kind == "edit" and self._reach == "edits"
        if (step.kind != "read" and not writes) or not all(map(_plain, step.paths)):
            return "ask"
        return "yes" if all(self._inside(place, writes) for place in places) else "ask"

    def elsewhere(self, step: Step, places: Sequence[Path]) -> tuple[str, ...]:
        """Which of the step's paths lead to another place than they name, for its card."""
        found = []
        for raw, place in zip(step.paths, places, strict=True):
            named = self._named(raw)
            for folder, real in self._folders.items():
                if named.is_relative_to(folder):
                    named = real / named.relative_to(folder)
                    break
            if place != named:
                found.append(f"{raw} → {place}")
        return tuple(found)

    def _named(self, raw: str) -> Path:
        return Path(os.path.normpath(self._cwd / raw))

    def _leads(self, raw: str) -> Path:
        named = self._named(raw)
        if named.drive.startswith("\\\\") and not any(map(named.is_relative_to, self._folders)):
            return named  # to look there would already tell another computer who asks
        return (self._cwd / raw).resolve()

    def note_yes(self, call_id: str) -> None:
        self._yes[call_id] = None
        if len(self._yes) > MAX_REMEMBERED:
            del self._yes[next(iter(self._yes))]

    def spend(self, call_id: str) -> None:
        """The step that had this yes has run. Another one needs its own."""
        self._yes.pop(call_id, None)

    def ran_unasked(self, step: Step) -> bool:
        """Whether a step that ran lacked the yes its chat's mode asks for. In Auto an agent
        reads without asking anyone."""
        return (
            step.kind not in ("own", "question")
            and step.id not in self._yes
            and not (step.kind == "read" and self._reach == "auto")
        )

    def _taken_away(self, path: Path) -> bool:
        return any(_same(path).is_relative_to(_same(folder.resolve())) for folder in self.left_out)

    def _inside(self, path: Path, writes: bool) -> bool:
        """Whether a real path is in one of the chat's folders. An edit must also be of an
        ordinary file, and not where an agent or Git takes its settings from."""
        try:
            within = next(
                (
                    real
                    for folder, real in self._folders.items()
                    if path.is_relative_to(real) and folder.resolve() == real
                ),
                None,
            )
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


def _same(path: Path) -> Path:
    """A path for a refusal to compare: in one spelling, where this system's disks take several for
    one place. What opens a folder compares exactly."""
    return Path(root_key(path))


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


def _odd(raw: str) -> bool:
    """Whether Windows takes this for a device, or for a path that it does not read as usual."""
    return sys.platform == "win32" and bool(re.match(r"[\\/]{2}[?.][\\/]|[\\/]\?\?[\\/]", raw))


def _flat(text: str) -> str:
    """One spelling of a path's separators, quotes and case."""
    return re.sub(r"[\\/]+", "/", re.sub(r"[\"'`^]", "", text)).casefold()
