"""The static terminal-agent roster, PATH lookup for each one's program, and the environment a
spawned terminal-agent session gets. `find_program` reads `sys.platform` at call time, with no
injected parameter, so its Windows/POSIX branches are exercised here by monkeypatching it over
real `tmp_path` PATH folders, rather than by skipping either branch on a single host OS."""

from __future__ import annotations

import os
import re
import sys
from pathlib import Path

import pytest

from viki_agent.code.terminal_roster import (
    AGENTS,
    SHELL_ID,
    Agent,
    by_id,
    find_program,
    installed,
    terminal_env,
)

_ID_RE = re.compile(r"^[a-z0-9-]{1,32}$")


def test_agents_roster_is_19_unique_https_ids_with_no_shell_id() -> None:
    ids = [agent.id for agent in AGENTS]
    assert len(AGENTS) == 19
    assert len(set(ids)) == 19
    assert all(_ID_RE.match(agent_id) for agent_id in ids)
    assert all(agent.url.startswith("https://") for agent in AGENTS)
    assert SHELL_ID == "shell"
    assert SHELL_ID not in ids


def test_agents_roster_exact_order_and_spot_entries() -> None:
    assert [agent.id for agent in AGENTS] == [
        "claude",
        "codex",
        "gemini",
        "opencode",
        "copilot",
        "cursor",
        "aider",
        "goose",
        "amp",
        "qwen",
        "kimi",
        "crush",
        "cline",
        "auggie",
        "droid",
        "hermes",
        "vibe",
        "kilo",
        "codebuff",
    ]
    assert by_id("claude") == Agent(
        "claude", "Claude Code", ("claude",), "https://claude.com/claude-code"
    )
    # Cursor's CLI binary is named differently from its id and label.
    assert by_id("cursor") == Agent(
        "cursor", "Cursor CLI", ("cursor-agent",), "https://cursor.com/cli"
    )
    assert by_id("codebuff") == Agent(
        "codebuff", "Codebuff", ("codebuff",), "https://www.codebuff.com"
    )


def test_by_id_unknown_and_shell_id_return_none() -> None:
    assert by_id("nonexistent") is None
    assert by_id(SHELL_ID) is None


def test_find_program_windows_tries_extensions_in_order_never_ps1_or_bare(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(sys, "platform", "win32")
    (tmp_path / "name.ps1").write_text("", encoding="utf-8")
    (tmp_path / "name").write_text("", encoding="utf-8")  # the bare name itself
    assert find_program(["name"], str(tmp_path)) is None  # neither counts on Windows

    (tmp_path / "name.cmd").write_text("", encoding="utf-8")
    assert find_program(["name"], str(tmp_path)) == tmp_path / "name.cmd"

    (tmp_path / "name.exe").write_text("", encoding="utf-8")
    assert find_program(["name"], str(tmp_path)) == tmp_path / "name.exe"  # .exe before .cmd


def test_find_program_posix_tries_only_the_bare_name(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    (tmp_path / "name.exe").write_text("", encoding="utf-8")
    (tmp_path / "name.exe").chmod(0o755)  # executable: only its name can rule it out
    assert find_program(["name"], str(tmp_path)) is None  # an extension alone doesn't count

    (tmp_path / "name").write_text("", encoding="utf-8")
    (tmp_path / "name").chmod(0o755)
    assert find_program(["name"], str(tmp_path)) == tmp_path / "name"


@pytest.mark.skipif(sys.platform != "win32", reason="cmd.exe's quoting of PATH entries")
def test_find_program_reads_a_quoted_folder_that_holds_a_semicolon(tmp_path: Path) -> None:
    folder = tmp_path / "a;b"
    folder.mkdir()
    (folder / "name.cmd").write_text("", encoding="utf-8")
    assert find_program(["name"], f'"{folder}"') == folder / "name.cmd"


@pytest.mark.skipif(sys.platform == "win32", reason="Windows files have no execute bit")
def test_find_program_posix_skips_a_file_without_the_execute_bit(tmp_path: Path) -> None:
    assert sys.platform != "win32"
    program = tmp_path / "name"
    program.write_text("", encoding="utf-8")
    program.chmod(0o644)
    assert find_program(["name"], str(tmp_path)) is None
    program.chmod(0o755)
    assert find_program(["name"], str(tmp_path)) == program


def test_find_program_tries_names_in_order_within_one_path_entry(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(sys, "platform", "win32")
    (tmp_path / "second.exe").write_text("", encoding="utf-8")
    assert find_program(["first", "second"], str(tmp_path)) == tmp_path / "second.exe"


def test_find_program_ignores_relative_and_empty_path_entries(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.chdir(tmp_path)
    exe = "name.exe" if sys.platform == "win32" else "name"
    (tmp_path / exe).write_text("", encoding="utf-8")
    (tmp_path / exe).chmod(0o755)
    # "." resolves (as cwd) to tmp_path, which does hold a match; it must still lose because it
    # is not absolute. A trailing empty entry (a doubled separator) must not match either.
    assert find_program(["name"], f".{os.pathsep}{os.pathsep}") is None
    assert find_program(["name"], str(tmp_path)) == tmp_path / exe


def test_installed_pairs_every_agent_in_order(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    monkeypatch.setattr(sys, "platform", "win32")
    (tmp_path / "claude.exe").write_text("", encoding="utf-8")
    pairs = installed(str(tmp_path))
    assert [agent.id for agent, _ in pairs] == [agent.id for agent in AGENTS]
    claude = by_id("claude")
    assert claude is not None
    assert dict(pairs)[claude] == tmp_path / "claude.exe"
    assert all(found_path is None for agent, found_path in pairs if agent.id != "claude")


def test_terminal_env_drops_known_markers_in_any_letter_case() -> None:
    base = {
        "CLAUDECODE": "1",
        "VIKI_AGENT_KEY": "secret",
        "tmux": "1",
        "wt_session": "abc",
        "PATH": "C:\\work\\bin",
    }
    env = terminal_env(base, version="1.2.3")
    assert "VIKI_AGENT_KEY" not in env  # winproc.scrub_env's own job
    assert not any(name.upper() in {"TMUX", "WT_SESSION"} for name in env)
    assert env["PATH"] == "C:\\work\\bin"
    assert env["TERM"] == "xterm-256color"
    assert env["COLORTERM"] == "truecolor"
    assert env["TERM_PROGRAM"] == "viki-agent"
    assert env["TERM_PROGRAM_VERSION"] == "1.2.3"
    assert env["FORCE_HYPERLINK"] == "1"


def test_terminal_env_on_windows_keeps_cmd_from_running_programs_in_the_folder(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(sys, "platform", "win32")
    base = {"nodefaultcurrentdirectoryinexepath": "0", "PATH": "C:\\bin"}
    env = terminal_env(base, version="1", agent=True)
    named = [name for name in env if name.upper() == "NODEFAULTCURRENTDIRECTORYINEXEPATH"]
    assert named == ["NoDefaultCurrentDirectoryInExePath"]
    assert env["NoDefaultCurrentDirectoryInExePath"] == "1"


def test_an_agent_terminal_on_windows_keeps_only_absolute_path_entries(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """An agent's npm shim runs a bare `node`: a relative PATH entry would find one in the
    project. The Shell keeps the user's PATH as it is."""
    monkeypatch.setattr(sys, "platform", "win32")
    path = ';.;node_modules\\.bin; "C:\\Program Files\\nodejs" ;\\tools;C:\\bin'
    base = {"Path": path, "VIKI_KEEP": "1"}
    env = terminal_env(base, version="1", agent=True)
    assert [name for name in env if name.upper() == "PATH"] == ["PATH"]
    assert env["PATH"] == "C:\\Program Files\\nodejs;C:\\bin"
    assert env["VIKI_KEEP"] == "1"
    assert terminal_env(base, version="1")["Path"] == path


def test_terminal_env_for_the_shell_alone_keeps_cmd_as_a_terminal_you_open(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # A batch file in the Shell tab may call a sibling by its bare name, as in any terminal.
    monkeypatch.setattr(sys, "platform", "win32")
    env = terminal_env({"PATH": "C:\\bin"}, version="1")
    assert not any(name.upper() == "NODEFAULTCURRENTDIRECTORYINEXEPATH" for name in env)


def test_terminal_env_elsewhere_adds_no_cmd_setting(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sys, "platform", "linux")
    env = terminal_env({"PATH": "/usr/bin"}, version="1", agent=True)
    assert not any(name.upper() == "NODEFAULTCURRENTDIRECTORYINEXEPATH" for name in env)


def test_terminal_env_version_falls_back_to_0_when_empty() -> None:
    assert terminal_env({}, version="")["TERM_PROGRAM_VERSION"] == "0"


@pytest.mark.parametrize(
    ("base", "expected_lang"),
    [
        ({}, "en_US.UTF-8"),
        ({"LC_CTYPE": ""}, "en_US.UTF-8"),  # present but empty still counts as none set
        ({"LC_ALL": "ja_JP.UTF-8"}, None),
        ({"LANG": "ja_JP.UTF-8"}, "ja_JP.UTF-8"),  # kept, not replaced
    ],
)
def test_terminal_env_lang_rule(base: dict[str, str], expected_lang: str | None) -> None:
    assert terminal_env(base, version="1").get("LANG") == expected_lang
