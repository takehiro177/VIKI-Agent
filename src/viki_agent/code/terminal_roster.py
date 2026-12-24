"""Static roster of supported terminal coding agents: who they are, how to find each one's
program on PATH, and the environment a terminal-agent session gets.

The 19 `AGENTS` entries are editorial data: one launch command and one homepage or repository
URL each, hand-checked with `curl` against a live 200 response when this module was written
(see the package report; nothing here makes a network call). `SHELL_ID` names the plain-shell
choice the UI offers beside them; it is reserved and is never one of their ids.

`find_program` exists because `winproc.find_on_path` (through `winproc.resolve_exe`) refuses
`.cmd`/`.bat` shims, and that is exactly how npm installs most of these agents' Windows
commands.
"""

from __future__ import annotations

import os
import sys
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path

from viki_agent import winproc

SHELL_ID = "shell"


@dataclass(frozen=True)
class Agent:
    id: str
    label: str
    commands: tuple[str, ...]
    url: str


AGENTS: tuple[Agent, ...] = (
    Agent("claude", "Claude Code", ("claude",), "https://claude.com/claude-code"),
    Agent("codex", "Codex", ("codex",), "https://github.com/openai/codex"),
    Agent("gemini", "Gemini CLI", ("gemini",), "https://github.com/google-gemini/gemini-cli"),
    Agent("opencode", "OpenCode", ("opencode",), "https://opencode.ai"),
    Agent("copilot", "GitHub Copilot CLI", ("copilot",), "https://github.com/github/copilot-cli"),
    Agent("cursor", "Cursor CLI", ("cursor-agent",), "https://cursor.com/cli"),
    Agent("aider", "Aider", ("aider",), "https://aider.chat"),
    Agent("goose", "Goose", ("goose",), "https://github.com/block/goose"),
    Agent("amp", "Amp", ("amp",), "https://ampcode.com"),
    Agent("qwen", "Qwen Code", ("qwen",), "https://github.com/QwenLM/qwen-code"),
    Agent("kimi", "Kimi Code", ("kimi",), "https://github.com/MoonshotAI/kimi-cli"),
    Agent("crush", "Crush", ("crush",), "https://github.com/charmbracelet/crush"),
    Agent("cline", "Cline", ("cline",), "https://cline.bot"),
    Agent("auggie", "Auggie", ("auggie",), "https://www.augmentcode.com"),
    Agent("droid", "Droid", ("droid",), "https://factory.ai"),
    Agent("hermes", "Hermes Agent", ("hermes",), "https://github.com/NousResearch/hermes-agent"),
    Agent("vibe", "Mistral Vibe", ("vibe",), "https://github.com/mistralai/mistral-vibe"),
    Agent("kilo", "Kilo Code", ("kilo",), "https://kilocode.ai"),
    Agent("codebuff", "Codebuff", ("codebuff",), "https://www.codebuff.com"),
)


def by_id(agent_id: str) -> Agent | None:
    return next((agent for agent in AGENTS if agent.id == agent_id), None)


_WINDOWS_EXTS = (".com", ".exe", ".bat", ".cmd")  # never .ps1, never the bare name


def find_program(names: Sequence[str], path: str | None) -> Path | None:
    """The first installed program file among `names` on an absolute entry of `path` (a PATH
    value). Windows tries each name with `_WINDOWS_EXTS` in turn; POSIX tries the bare name as
    an executable regular file. PATH entries are tried in order, then each name in order
    (Windows then each extension in order); the first match wins.

    Mirrors `winproc.find_on_path`'s own entry normalization (surrounding whitespace stripped,
    Windows quotes stripped, empty and relative entries skipped) because `find_on_path` cannot
    be reused here: it routes through `winproc.resolve_exe`, which refuses `.cmd`/`.bat`, the
    shim most of these agents install as on Windows.
    """
    windows = sys.platform == "win32"
    for raw in (path or "").split(os.pathsep):
        entry = raw.strip()
        if windows:
            entry = entry.strip('"')
        if not os.path.isabs(entry):  # an empty entry is not absolute either
            continue
        folder = Path(entry)
        for name in names:
            candidates = (f"{name}{ext}" for ext in _WINDOWS_EXTS) if windows else (name,)
            for candidate in candidates:
                found = folder / candidate
                if found.is_file() and (windows or os.access(found, os.X_OK)):
                    return found
    return None


def installed(path: str | None) -> list[tuple[Agent, Path | None]]:
    """Every `AGENTS` entry paired with `find_program` of its `commands` on `path`, in `AGENTS`
    order; the second item is None where nothing on `path` matches."""
    return [(agent, find_program(agent.commands, path)) for agent in AGENTS]


# Markers from the environment a terminal is opened in (a Windows Terminal, tmux or screen
# session, a stale size or color-capability hint) that must not leak into one VIKI opens;
# matched in any letter case, like winproc's own provider markers.
_DROP = frozenset(
    {
        "WT_SESSION",
        "WT_PROFILE_ID",
        "TMUX",
        "TMUX_PANE",
        "STY",
        "COLUMNS",
        "LINES",
        "TERM",
        "COLORTERM",
        "TERM_PROGRAM",
        "TERM_PROGRAM_VERSION",
        "FORCE_HYPERLINK",
    }
)
_LOCALE = frozenset({"LC_ALL", "LC_CTYPE", "LANG"})


_NO_CWD_LOOKUP = "NoDefaultCurrentDirectoryInExePath"


def terminal_env(base: Mapping[str, str], *, version: str, agent: bool = False) -> dict[str, str]:
    """The environment for a spawned terminal session: `winproc.scrub_env`'s provider-safe
    copy, cleared of any inherited terminal identity named in `_DROP` and given VIKI's own in
    its place, plus a UTF-8 locale fallback when `base` names none of `_LOCALE`. An agent's
    session on Windows also gets `_NO_CWD_LOOKUP` and a PATH of absolute entries only
    (`winproc.absolute_path`), so neither the working folder nor a relative entry such as
    `node_modules\\.bin` can answer for a program; the Shell alone stays as a terminal you
    opened yourself, where a batch file may still call a sibling by its bare name, with the
    user's own PATH."""
    env = winproc.scrub_env(base)
    env = {name: value for name, value in env.items() if name.upper() not in _DROP}
    env.update(
        TERM="xterm-256color",
        COLORTERM="truecolor",
        TERM_PROGRAM="viki-agent",
        TERM_PROGRAM_VERSION=version or "0",
        FORCE_HYPERLINK="1",
    )
    if not any(value for name, value in env.items() if name.upper() in _LOCALE):
        env["LANG"] = "en_US.UTF-8"
    if agent and sys.platform == "win32":
        # An npm `.cmd` shim runs a bare `node`, which cmd.exe looks for in the working folder
        # before PATH unless this is set: a `node.bat` in the project would run instead.
        path = next((value for name, value in env.items() if name.upper() == "PATH"), None)
        dropped = {_NO_CWD_LOOKUP.upper(), "PATH"}
        env = {name: value for name, value in env.items() if name.upper() not in dropped}
        env["PATH"] = winproc.absolute_path(path)
        env[_NO_CWD_LOOKUP] = "1"
    return env
