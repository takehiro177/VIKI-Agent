"""Extra tests for rails.py, beside the frozen acceptance suite
(tests/acceptance/test_rails_accept.py): frontmatter edge cases its synthetic agent files don't
happen to exercise, and the read() failure-logging contract on a different broken part.
"""

from __future__ import annotations

import json
import logging
import os
import sys
import threading
import time
from collections.abc import Callable
from dataclasses import asdict
from datetime import datetime
from pathlib import Path

import pytest

from tests.test_server import BEARER, running
from viki_agent import rails, server, winproc
from viki_agent.events import AgentInfo, ChangedPath, GitChip, Rails, VaultChanges, VaultCounts

SID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"


def _write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def _touch_at(path: Path, iso: str) -> None:
    stamp = datetime.fromisoformat(iso).timestamp()
    os.utime(path, (stamp, stamp))


def test_the_rails_route_resolves_the_project_folder_in_the_same_thread_as_the_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """project_dir does realpath on macOS and Linux, a blocking call that must not run on the
    event loop: the route runs it inside the thread that reads the rails."""
    threads: dict[str, int] = {}
    loop_thread = {"ident": 0}

    def project_dir(claude_home: Path, vault: Path) -> Path:
        threads["project"] = threading.get_ident()
        return claude_home

    def rails_read(vault: Path, project: Path) -> Rails:
        threads["read"] = threading.get_ident()
        return Rails(
            agents=[],
            gates=[],
            routines=rails.routines(),
            counts=VaultCounts(knowledge=0, sources=0, inbox=0),
            git=GitChip(branch="", head="", committed_at="", dirty=0),
        )

    monkeypatch.setattr(server, "project_dir", project_dir)
    monkeypatch.setattr(rails, "rails_read", rails_read)
    with running(tmp_path) as app:
        loop_thread["ident"] = app.client.portal.call(threading.get_ident)  # type: ignore[union-attr]
        assert app.client.get("/api/rails", headers=BEARER).status_code == 200

    assert threads["project"] == threads["read"] != loop_thread["ident"]


def test_frontmatter_quotes_are_dropped_but_mismatched_quotes_are_left_alone(
    tmp_path: Path,
) -> None:
    vault = tmp_path / "vault"
    _write(
        vault / ".claude" / "agents" / "a.md",
        "---\nname: a\ndescription: 'single quoted'\nmodel: \"opus\"\n---\nbody\n",
    )
    _write(
        vault / ".claude" / "agents" / "b.md",
        '---\nname: b\ndescription: "unterminated\n---\nbody\n',
    )
    out = {agent.name: agent for agent in rails.agents(vault, {})}
    assert out["a"].description == "single quoted"
    assert out["a"].model == "opus"
    assert out["b"].description == '"unterminated'  # mismatched quotes: left as-is


def test_agent_name_field_overrides_the_file_stem(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    _write(
        vault / ".claude" / "agents" / "connector.md",
        "---\nname: link-finder\ndescription: Connects notes.\n---\nbody\n",
    )
    assert rails.agents(vault, {"link-finder": "2026-09-01T00:00:00Z"}) == [
        AgentInfo(
            name="link-finder",
            description="Connects notes.",
            tools=[],
            model="",
            last_run="2026-09-01T00:00:00Z",
        )
    ]


def test_agent_frontmatter_without_a_closing_marker_is_skipped(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    _write(vault / ".claude" / "agents" / "broken.md", "---\nname: broken\ndescription: x\n")
    assert rails.agents(vault, {}) == []


def test_agent_frontmatter_with_a_yaml_block_scalar_description(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    _write(
        vault / ".claude" / "agents" / "researcher.md",
        "---\nname: researcher\ndescription: >-\n  Deep-dives a topic on the web and writes it\n"
        "  up as evergreen notes.\ntools: Read\n---\nbody\n",
    )
    assert rails.agents(vault, {}) == [
        AgentInfo(
            name="researcher",
            description="Deep-dives a topic on the web and writes it up as evergreen notes.",
            tools=["Read"],
            model="",
            last_run="",
        )
    ]


def test_agent_frontmatter_with_a_yaml_pipe_scalar_description(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    _write(
        vault / ".claude" / "agents" / "librarian.md",
        "---\nname: librarian\ndescription: |\n  Files inbox items.\n---\nbody\n",
    )
    out = rails.agents(vault, {})
    assert out[0].description == "Files inbox items."


def test_agent_frontmatter_with_a_yaml_sequence_for_tools(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    _write(
        vault / ".claude" / "agents" / "connector.md",
        "---\nname: connector\ndescription: Connects notes.\ntools:\n  - Read\n  - Glob\n"
        "  - Grep\n---\nbody\n",
    )
    out = rails.agents(vault, {})
    assert out[0].tools == ["Read", "Glob", "Grep"]


@pytest.mark.parametrize(
    ("lines", "tools"),
    [
        ('tools: ["Read", "Grep"]', ["Read", "Grep"]),
        ("tools: [Read, Grep]", ["Read", "Grep"]),
        ("tools:\n- Read\n- 'Grep'\nmodel: opus", ["Read", "Grep"]),
        ("disallowedTools: Write, Edit", ["all but Write, Edit"]),
        ("tools: Read\ndisallowedTools: Write", ["Read"]),
        ("tools:\nmodel: opus", []),
    ],
)
def test_agent_tools_in_every_spelling_claude_code_takes(
    tmp_path: Path, lines: str, tools: list[str]
) -> None:
    vault = tmp_path / "vault"
    _write(vault / ".claude" / "agents" / "a.md", f"---\nname: a\n{lines}\n---\nbody\n")
    assert [agent.tools for agent in rails.agents(vault, {})] == [tools]


def test_agents_in_subfolders_are_listed(tmp_path: Path) -> None:
    folder = tmp_path / "vault" / ".claude" / "agents"
    _write(folder / "z.md", "---\nname: z\n---\n")
    _write(folder / "review" / "deep" / "security.md", "---\nname: security\n---\n")
    assert [agent.name for agent in rails.agents(tmp_path / "vault", {})] == ["security", "z"]


def test_agent_frontmatter_survives_crlf_and_a_bom(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    path = vault / ".claude" / "agents" / "crlf.md"
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(
        b"\xef\xbb\xbf---\r\n"
        b"name: crlf\r\n"
        b"description: One line\r\n"
        b"  continued.\r\n"
        b"tools: Read\r\n"
        b"---\r\n"
        b"body\r\n"
    )
    assert rails.agents(vault, {}) == [
        AgentInfo(
            name="crlf", description="One line continued.", tools=["Read"], model="", last_run=""
        )
    ]


def test_last_runs_picks_the_newest_file_and_ignores_a_non_string_agent_type(
    tmp_path: Path,
) -> None:
    project = tmp_path / "project"
    older = project / SID / "subagents" / "a.meta.json"
    newer = project / SID / "subagents" / "b.meta.json"
    non_string = project / SID / "subagents" / "c.meta.json"
    _write(older, json.dumps({"agentType": "curator"}))
    _touch_at(older, "2026-09-01T00:00:00+00:00")
    _write(newer, json.dumps({"agentType": "curator"}))
    _touch_at(newer, "2026-09-05T12:00:00+00:00")
    _write(non_string, json.dumps({"agentType": None}))
    _touch_at(non_string, "2026-09-09T00:00:00+00:00")
    assert rails.last_runs(project) == {"curator": "2026-09-05T12:00:00Z"}


def test_last_runs_skips_a_meta_file_nested_too_deep(tmp_path: Path) -> None:
    """json.loads raises RecursionError, not ValueError, on JSON nested this deep. It must be
    skipped the same way any other unparseable meta file is, never crash the rails route."""
    project = tmp_path / "project"
    nested = project / SID / "subagents" / "nested.meta.json"
    kept = project / SID / "subagents" / "kept.meta.json"
    _write(nested, "[" * 200_000)
    _touch_at(nested, "2026-09-09T00:00:00+00:00")
    _write(kept, json.dumps({"agentType": "curator"}))
    _touch_at(kept, "2026-09-05T12:00:00+00:00")
    assert rails.last_runs(project) == {"curator": "2026-09-05T12:00:00Z"}


def _spy_meta_reads(monkeypatch: pytest.MonkeyPatch, *, miss: Path | None = None) -> list[Path]:
    """Record every `_read_text_or_none` call; `miss` gives None once, as a locked file would."""
    reads: list[Path] = []
    real = rails._read_text_or_none
    pending = [miss] if miss is not None else []

    def spy(path: Path) -> str | None:
        reads.append(path)
        if path in pending:
            pending.remove(path)
            return None
        return real(path)

    monkeypatch.setattr(rails, "_read_text_or_none", spy)
    return reads


def test_last_runs_reads_only_new_or_changed_meta_files(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    project = tmp_path / "project"
    first = project / SID / "subagents" / "a.meta.json"
    second = project / SID / "subagents" / "b.meta.json"
    _write(first, json.dumps({"agentType": "curator"}))
    _touch_at(first, "2026-09-01T00:00:00+00:00")
    _write(second, json.dumps({"agentType": "librarian"}))
    _touch_at(second, "2026-09-02T00:00:00+00:00")
    reads = _spy_meta_reads(monkeypatch)

    result = rails.last_runs(project)
    assert sorted(reads) == sorted([first, second])
    assert result == {"curator": "2026-09-01T00:00:00Z", "librarian": "2026-09-02T00:00:00Z"}

    reads.clear()
    assert rails.last_runs(project) == result
    assert reads == []

    _write(second, json.dumps({"agentType": "reviewer"}))  # another size than "librarian"
    os.utime(second, (1_788_000_000, 1_788_000_000))
    reads.clear()
    changed = rails.last_runs(project)
    assert reads == [second]
    assert changed == {
        "curator": "2026-09-01T00:00:00Z",
        "reviewer": rails._iso_seconds(1_788_000_000),
    }


def test_last_runs_tries_an_unreadable_meta_file_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    project = tmp_path / "project"
    first = project / SID / "subagents" / "a.meta.json"
    locked = project / SID / "subagents" / "b.meta.json"
    _write(first, json.dumps({"agentType": "curator"}))
    _touch_at(first, "2026-09-01T00:00:00+00:00")
    _write(locked, json.dumps({"agentType": "librarian"}))
    _touch_at(locked, "2026-09-02T00:00:00+00:00")
    _spy_meta_reads(monkeypatch, miss=locked)

    assert rails.last_runs(project) == {"curator": "2026-09-01T00:00:00Z"}
    assert rails.last_runs(project) == {
        "curator": "2026-09-01T00:00:00Z",
        "librarian": "2026-09-02T00:00:00Z",
    }


def test_last_runs_keeps_the_newest_run_of_every_account_home(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    default, work = tmp_path / "default", tmp_path / "work"
    for project, agent, when in (
        (default, "curator", "2026-09-01T00:00:00"),
        (work, "curator", "2026-09-03T00:00:00"),
        (work, "librarian", "2026-09-02T00:00:00"),
    ):
        meta = project / SID / "subagents" / f"{agent}.meta.json"
        _write(meta, json.dumps({"agentType": agent}))
        _touch_at(meta, f"{when}+00:00")
    reads = _spy_meta_reads(monkeypatch)
    expected = {"curator": "2026-09-03T00:00:00Z", "librarian": "2026-09-02T00:00:00Z"}
    assert rails.last_runs(default, work) == expected
    assert len(reads) == 3
    assert rails.last_runs(default, work) == expected
    assert len(reads) == 3  # both folders stay cached


def test_last_runs_forgets_a_deleted_meta_file(tmp_path: Path) -> None:
    project = tmp_path / "project"
    first = project / SID / "subagents" / "a.meta.json"
    gone = project / SID / "subagents" / "b.meta.json"
    _write(first, json.dumps({"agentType": "curator"}))
    _touch_at(first, "2026-09-01T00:00:00+00:00")
    _write(gone, json.dumps({"agentType": "librarian"}))
    _touch_at(gone, "2026-09-02T00:00:00+00:00")
    assert set(rails.last_runs(project)) == {"curator", "librarian"}

    gone.unlink()
    assert rails.last_runs(project) == {"curator": "2026-09-01T00:00:00Z"}


def test_counts_skips_any_file_with_a_hidden_path_part(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    _write(vault / "30-knowledge" / ".obsidian" / "normal.md", "x")  # under a dot directory
    _write(vault / "30-knowledge" / "deep" / ".hidden.md", "x")  # nested dotfile
    _write(vault / "30-knowledge" / "deep" / "ok.md", "x")
    assert rails.counts(vault) == VaultCounts(knowledge=1, sources=0, inbox=0)


def _git(cwd: Path, *args: str) -> None:
    """Repo setup (init, config, commit): the acceptance file's helper, since winproc.git is
    the read-only path."""
    done = winproc.run(["git", *args], cwd=cwd)
    assert done.returncode == 0, done.stderr


def test_git_chip_on_a_fresh_repo_before_any_commit(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    vault.mkdir()
    _git(vault, "init", "-q", "-b", "trunk")
    assert rails.git_chip(vault) == GitChip(
        branch="trunk", head="", committed_at="", dirty=0, state="known", ref_state="branch"
    )


def _init_repo_with_one_commit(vault: Path) -> None:
    vault.mkdir()
    _git(vault, "init", "-q", "-b", "main")
    _git(vault, "config", "user.email", "t@example.com")
    _git(vault, "config", "user.name", "t")
    _write(vault / "Home.md", "# Home\n")
    _git(vault, "add", "Home.md")
    _git(vault, "-c", "commit.gpgsign=false", "commit", "-q", "-m", "first")


def test_git_chip_keeps_head_committed_at_and_dirty_when_head_is_detached(
    tmp_path: Path,
) -> None:
    vault = tmp_path / "vault"
    _init_repo_with_one_commit(vault)
    _git(vault, "checkout", "-q", "--detach", "HEAD")
    _write(vault / "00-inbox" / "new.md", "x")
    chip = rails.git_chip(vault)
    assert chip.branch == "" and chip.ref_state == "detached"
    assert chip.head != "" and chip.committed_at != ""
    assert chip.dirty == 1 and chip.state == "known"


class _SimulatedTimeout(Exception):
    """Stands in for subprocess.TimeoutExpired: a plain Exception, not a RuntimeError or
    OSError, since rails.py may not import subprocess (ruff TID251)."""


def test_git_chip_degrades_only_the_field_whose_lookup_raises_a_non_standard_exception(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A failed status read preserves independent metadata without certifying clean."""
    vault = tmp_path / "vault"
    _init_repo_with_one_commit(vault)
    _write(vault / "00-inbox" / "new.md", "x")
    assert rails.git_chip(vault).dirty == 1  # real git sees the uncommitted file
    real_git = winproc.git

    def flaky_git(cwd: Path, *args: str, timeout: float = 15.0) -> str:
        if args and args[0] == "status":
            raise _SimulatedTimeout("git status wedged")
        return real_git(cwd, *args, timeout=timeout)

    monkeypatch.setattr(rails.winproc, "git", flaky_git)
    chip = rails.git_chip(vault)
    assert chip.branch == "main"
    assert chip.head != "" and chip.committed_at != ""
    assert chip.dirty is None and chip.state == "unknown"


def test_git_chip_caps_every_lookup_so_a_wedged_repo_cannot_outlast_the_refresh(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The rail re-reads the chip every 60 s and each read runs in a pooled thread shared with
    the history and search reads. winproc.git's 15 s default would let four wedged lookups hold
    one of those threads for the whole interval, so the next poll parks another thread on top of
    the last; git_chip passes its own cap to keep the worst case inside one interval."""
    vault = tmp_path / "vault"
    _init_repo_with_one_commit(vault)
    real_git = winproc.git
    timeouts: list[float] = []

    def recording_git(cwd: Path, *args: str, timeout: float = 15.0) -> str:
        timeouts.append(timeout)
        return real_git(cwd, *args, timeout=timeout)

    monkeypatch.setattr(rails.winproc, "git", recording_git)
    chip = rails.git_chip(vault)
    assert chip.branch == "main" and chip.head != ""  # the cap does not blank a healthy repo
    assert len(timeouts) == 4
    assert sum(timeouts) < 60.0  # the rail's refresh interval; winproc's default would hit it


def test_git_chip_logs_a_failed_lookup_with_its_subcommand_and_type_and_nothing_else(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """A vault that is not a repo blanks the whole chip, and a blank chip is simply absent from
    the top bar — so viki-agent.log is the only place that can say git was asked and failed.
    The line carries the subcommand and the exception type and nothing else: comparing the whole
    list is what proves no vault path and no git stderr got in."""
    monkeypatch.setattr(rails, "_LOGGED_GIT_FAILURES", set())  # per launch, not per test
    vault = tmp_path / "vault"
    vault.mkdir()
    with caplog.at_level(logging.WARNING):
        chip = rails.git_chip(vault)
    assert chip == GitChip(branch="", head="", committed_at="", dirty=None, state="not_repository")
    assert [record.getMessage() for record in caplog.records] == [
        "rails: git branch failed (RuntimeError)",
        "rails: git rev-parse failed (RuntimeError)",
        "rails: git log failed (RuntimeError)",
        "rails: git status failed (RuntimeError)",
    ]


def test_git_chip_logs_one_line_per_subcommand_and_exception_type_per_launch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """The rail re-reads the chip every 60 s, so a vault that is not a repo fails four lookups a
    minute for as long as the app runs. viki-agent.log is a size-capped rotating file
    (__main__.py), and logging each failure would evict every other warning from it within
    hours; one line per distinct failure is the evidence, not a stream. A failure mode that
    changes is a different failure, so it gets its own line."""
    monkeypatch.setattr(rails, "_LOGGED_GIT_FAILURES", set())
    vault = tmp_path / "vault"
    vault.mkdir()
    with caplog.at_level(logging.WARNING):
        rails.git_chip(vault)
        rails.git_chip(vault)
        rails.git_chip(vault)
        assert len(caplog.records) == 4  # three polls, four lookups each, four lines

        def wedged_git(cwd: Path, *args: str, timeout: float = 15.0) -> str:
            raise _SimulatedTimeout("git wedged")

        monkeypatch.setattr(rails.winproc, "git", wedged_git)
        rails.git_chip(vault)
    assert [record.getMessage() for record in caplog.records][4:] == [
        "rails: git branch failed (_SimulatedTimeout)",
        "rails: git rev-parse failed (_SimulatedTimeout)",
        "rails: git log failed (_SimulatedTimeout)",
        "rails: git status failed (_SimulatedTimeout)",
    ]


def _commit(vault: Path, message: str) -> None:
    _git(vault, "add", "-A")
    _git(vault, "-c", "commit.gpgsign=false", "commit", "-q", "-m", message)


def _by_path(changes: VaultChanges | None) -> dict[str, str]:
    assert changes is not None
    return {row.path: row.change for row in changes.paths}


def _fake_git(monkeypatch: pytest.MonkeyPatch, status: str | Exception) -> list[str]:
    """winproc.git answering the three metadata lookups with fixed text and `status` as given.
    Returns the subcommands it was asked, in order."""
    asked: list[str] = []
    metadata = {"branch": "main\n", "rev-parse": "abc1234\n", "log": "2026-01-01T00:00:00+00:00\n"}

    def fake(cwd: Path, *args: str, timeout: float = 15.0) -> str:
        asked.append(args[0])
        if args[0] != "status":
            return metadata[args[0]]
        if isinstance(status, Exception):
            raise status
        return status

    monkeypatch.setattr(rails.winproc, "git", fake)
    return asked


def _record_git(monkeypatch: pytest.MonkeyPatch, *, fail_branch_once: bool = False) -> list[str]:
    """winproc.git calling through, recording each subcommand; `branch` raises on its first call
    when asked."""
    asked: list[str] = []
    real = winproc.git
    failures = [True] if fail_branch_once else []

    def record(cwd: Path, *args: str, timeout: float = 15.0) -> str:
        asked.append(args[0])
        if args[0] == "branch" and failures:
            failures.pop()
            raise OSError("boom")
        return real(cwd, *args, timeout=timeout)

    monkeypatch.setattr(rails.winproc, "git", record)
    return asked


def test_vault_git_reuses_branch_and_time_while_head_stays(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    vault = tmp_path / "vault"
    _init_repo_with_one_commit(vault)
    asked = _record_git(monkeypatch)

    first = rails.git_chip(vault)
    assert asked == ["branch", "rev-parse", "log", "status"]
    assert first.branch == "main" and first.committed_at != ""

    asked.clear()
    assert rails.git_chip(vault) == first
    assert asked == ["rev-parse", "status"]

    _write(vault / "More.md", "more")
    _commit(vault, "second")
    asked.clear()
    after_commit = rails.git_chip(vault)
    assert asked == ["rev-parse", "log", "status"]
    assert after_commit.head != first.head
    assert after_commit.committed_at == winproc.git(vault, "log", "-1", "--format=%cI").strip()

    _git(vault, "switch", "-q", "-c", "other")
    asked.clear()
    switched = rails.git_chip(vault)
    assert asked == ["branch", "rev-parse", "status"]
    assert switched.branch == "other"


def test_vault_git_asks_everything_when_head_cannot_be_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    asked = _fake_git(monkeypatch, "")
    file_vault = tmp_path / "file"
    file_vault.mkdir()
    (file_vault / ".git").write_text("gitdir: elsewhere\n", encoding="utf-8")
    bare_vault = tmp_path / "bare"
    (bare_vault / ".git").mkdir(parents=True)
    for vault in (file_vault, bare_vault):
        for _ in range(2):
            asked.clear()
            rails.vault_git(vault)
            assert asked == ["branch", "rev-parse", "log", "status"]


@pytest.mark.parametrize("head", ["ref: refs/heads/.invalid\n", "ref: refs/heads/main\n"])
def test_vault_git_asks_the_branch_every_time_in_a_reftable_repository(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, head: str
) -> None:
    """Under reftable `.git/HEAD` is a fixed stub, so its text says nothing about the branch."""
    vault = tmp_path / "vault"
    _write(vault / ".git" / "HEAD", head)
    (vault / ".git" / "reftable").mkdir()
    asked = _fake_git(monkeypatch, "")
    for _ in range(3):
        asked.clear()
        rails.vault_git(vault)
        assert asked[0] == "branch"


def test_vault_git_stores_no_branch_when_head_moved_during_the_lookup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    vault = tmp_path / "vault"
    _write(vault / ".git" / "HEAD", "ref: refs/heads/main\n")
    asked = _fake_git(monkeypatch, "")
    inner = rails.winproc.git

    def moving(cwd: Path, *args: str, timeout: float = 15.0) -> str:
        if args[0] == "branch":
            _write(vault / ".git" / "HEAD", "ref: refs/heads/other\n")
            asked.append("branch")
            return "other\n"
        return inner(cwd, *args, timeout=timeout)

    monkeypatch.setattr(rails.winproc, "git", moving)
    rails.vault_git(vault)
    _write(vault / ".git" / "HEAD", "ref: refs/heads/main\n")  # moved back before the next refresh
    asked.clear()
    rails.vault_git(vault)
    assert asked[0] == "branch"


def _fake_git_with_log(monkeypatch: pytest.MonkeyPatch, log_answer: str) -> list[str]:
    asked = _fake_git(monkeypatch, "")
    inner = rails.winproc.git

    def fake(cwd: Path, *args: str, timeout: float = 15.0) -> str:
        if args[0] == "log":
            asked.append("log")
            return log_answer
        return inner(cwd, *args, timeout=timeout)

    monkeypatch.setattr(rails.winproc, "git", fake)
    return asked


def test_vault_git_stores_no_time_when_the_log_head_differs_from_rev_parse(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    vault = tmp_path / "vault"
    _write(vault / ".git" / "HEAD", "ref: refs/heads/main\n")
    asked = _fake_git_with_log(monkeypatch, "def5678 2026-06-06T06:06:06+00:00\n")
    chip, _ = rails.vault_git(vault)
    assert chip.committed_at == "2026-06-06T06:06:06+00:00"
    asked.clear()
    rails.vault_git(vault)
    assert "log" in asked


def test_vault_git_reuses_a_time_whose_log_head_matches_rev_parse(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    vault = tmp_path / "vault"
    _write(vault / ".git" / "HEAD", "ref: refs/heads/main\n")
    asked = _fake_git_with_log(monkeypatch, "abc1234 2026-06-06T06:06:06+00:00\n")
    chip, _ = rails.vault_git(vault)
    assert chip.committed_at == "2026-06-06T06:06:06+00:00"
    asked.clear()
    assert rails.vault_git(vault)[0].committed_at == chip.committed_at
    assert "log" not in asked


def test_a_failed_lookup_is_never_reused(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    vault = tmp_path / "vault"
    _init_repo_with_one_commit(vault)
    asked = _record_git(monkeypatch, fail_branch_once=True)

    assert rails.git_chip(vault).branch == ""
    asked.clear()
    assert rails.git_chip(vault).branch == "main"
    assert asked == ["branch", "rev-parse", "status"]


def _shown_branch(vault: Path) -> str:
    done = winproc.run(["git", "branch", "--show-current"], cwd=vault)
    assert done.returncode == 0, done.stderr
    return done.stdout.strip()


def test_vault_git_asks_the_branch_every_time_when_head_names_a_symbolic_branch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A branch can itself be a symbolic ref, which `--show-current` follows: retargeting it
    changes git's answer while HEAD's text stays the same, so that text decides nothing here."""
    vault = tmp_path / "vault"
    _init_repo_with_one_commit(vault)
    _git(vault, "branch", "dev")
    _git(vault, "symbolic-ref", "refs/heads/alias", "refs/heads/main")
    _git(vault, "symbolic-ref", "HEAD", "refs/heads/alias")
    asked = _record_git(monkeypatch)
    assert rails.git_chip(vault).branch == _shown_branch(vault)

    _git(vault, "symbolic-ref", "refs/heads/alias", "refs/heads/dev")
    asked.clear()
    assert rails.git_chip(vault).branch == _shown_branch(vault)
    assert asked[0] == "branch"


def test_a_cached_branch_is_not_shown_when_the_head_lookup_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """When git answers nothing else, the chip is what every lookup failing gives, as before
    the cache: no remembered branch beside an empty head."""
    vault = tmp_path / "vault"
    _init_repo_with_one_commit(vault)
    _record_git(monkeypatch)
    assert rails.git_chip(vault).branch == "main"

    asked: list[str] = []

    def failing(cwd: Path, *args: str, timeout: float = 15.0) -> str:
        asked.append(args[0])
        raise OSError("boom")

    monkeypatch.setattr(rails.winproc, "git", failing)
    chip = rails.git_chip(vault)
    assert chip.branch == "" and chip.head == "" and chip.ref_state == "unknown"
    assert "branch" in asked


def test_vault_git_lists_each_changed_path_with_its_kind(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    _init_repo_with_one_commit(vault)
    _write(vault / "Gone.md", "gone")
    _write(vault / "30-knowledge" / "Deny rules hold.md", "old")
    _commit(vault, "more")
    _write(vault / "30-knowledge" / "Deny rules hold.md", "new")  # modified, unstaged
    (vault / "Gone.md").unlink()  # deleted
    _write(vault / "Added.md", "a")
    _git(vault, "add", "Added.md")  # added, staged
    _write(vault / "00-inbox" / "capture.md", "c")  # untracked folder, listed as the folder
    _write(vault / "Loose.md", "l")  # untracked file
    chip, changes = rails.vault_git(vault)
    assert _by_path(changes) == {
        "30-knowledge/Deny rules hold.md": "modified",
        "Gone.md": "deleted",
        "Added.md": "added",
        "00-inbox/": "untracked",
        "Loose.md": "untracked",
    }
    assert changes is not None and changes.truncated is False
    assert chip.dirty == 5 and chip.state == "known"


def test_vault_git_marks_a_merge_conflict_as_conflicted(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    _init_repo_with_one_commit(vault)
    _git(vault, "checkout", "-q", "-b", "other")
    _write(vault / "Home.md", "# Theirs\n")
    _commit(vault, "theirs")
    _git(vault, "checkout", "-q", "main")
    _write(vault / "Home.md", "# Mine\n")
    _commit(vault, "mine")
    winproc.run(["git", "merge", "other"], cwd=vault)  # stops on the conflict, by design
    _, changes = rails.vault_git(vault)
    assert _by_path(changes) == {"Home.md": "conflicted"}


def test_vault_git_leaves_private_names_out_of_the_list_but_keeps_them_in_the_count(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    vault = tmp_path / "vault"
    _init_repo_with_one_commit(vault)
    _write(vault / "notes" / "a.md", "a")
    _commit(vault, "notes")
    _write(vault / ".env", "TOKEN=x")
    _write(vault / ".claude" / "settings.json", "{}")
    _write(vault / "notes" / ".env.local", "x")
    _write(vault / "Visible.md", "v")
    _write(vault / "AGENTS.md", "a")  # write-only for the app's editor, but readable: listed
    with caplog.at_level(logging.WARNING):
        chip, changes = rails.vault_git(vault)
    assert _by_path(changes) == {"Visible.md": "untracked", "AGENTS.md": "untracked"}
    assert chip.dirty == 5  # `.env`, `.claude/`, `notes/.env.local`, `Visible.md`, `AGENTS.md`
    assert changes is not None
    leaked = json.dumps([asdict(row) for row in changes.paths])
    leaked += " ".join(record.getMessage() for record in caplog.records)
    assert ".env" not in leaked and ".claude" not in leaked


@pytest.mark.parametrize(("count", "truncated"), [(200, False), (201, True)])
def test_vault_git_caps_the_list_at_200_and_says_so_while_counting_every_path(
    tmp_path: Path, count: int, truncated: bool
) -> None:
    vault = tmp_path / "vault"
    _init_repo_with_one_commit(vault)
    _write(vault / "many" / "keep.md", "k")
    _commit(vault, "keep")
    for number in range(count):
        _write(vault / "many" / f"n{number:03}.md", "x")
    chip, changes = rails.vault_git(vault)
    assert changes is not None and len(changes.paths) == 200
    assert changes.truncated is truncated
    assert chip.dirty == count


def test_vault_git_drops_paths_that_are_too_long_or_hold_control_or_surrogate_characters(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    status = "\0".join(
        [
            " M " + "x" * 1025,  # one over the 1024-character cap
            "?? ctl\x07.md",
            "?? lone\ud800.md",
            "A  " + "y" * 1024,  # exactly at the cap: kept
            "?? ok.md",
            "",
        ]
    )
    _fake_git(monkeypatch, status)
    chip, changes = rails.vault_git(_top_of_a_work_tree(tmp_path))
    assert chip.dirty == 5
    assert changes is not None
    assert [row.change for row in changes.paths] == ["added", "untracked"]
    assert changes.paths[1].path == "ok.md"


def _top_of_a_work_tree(tmp_path: Path) -> Path:
    """A vault folder holding a `.git` entry, for the tests whose git answers are faked: the
    list is only offered when the vault itself is the top of its work tree."""
    vault = tmp_path / "vault"
    (vault / ".git").mkdir(parents=True)
    return vault


def test_vault_git_counts_the_paths_it_filters_but_never_lists_or_logs_them(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """The list names every changed file, so the private-name rule of the code reader applies,
    not only the vault reader's: credential files and key files stay out of it. An untracked
    folder arrives with a trailing slash (an empty last part) and must neither raise nor hide."""
    status = "\0".join(
        [
            "?? .npmrc",
            "?? .netrc",
            "?? .ssh/",
            "?? .aws/",
            "?? keys/a.pem",
            "?? deep/id_ed25519.key",
            "?? deep/.git-credentials",
            "?? ok.md",
            "?? docs/",
            "",
        ]
    )
    _fake_git(monkeypatch, status)
    with caplog.at_level(logging.WARNING):
        chip, changes = rails.vault_git(_top_of_a_work_tree(tmp_path))
    assert chip.dirty == 9
    assert _by_path(changes) == {"ok.md": "untracked", "docs/": "untracked"}
    assert changes is not None and changes.truncated is False
    leaked = json.dumps([asdict(row) for row in changes.paths])
    leaked += " ".join(record.getMessage() for record in caplog.records)
    for name in (".npmrc", ".netrc", ".ssh", ".aws", ".pem", "id_ed25519", ".git-credentials"):
        assert name not in leaked


def test_vault_git_says_not_truncated_when_the_only_surplus_path_is_private(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`truncated` counts the paths that qualified for the list, so 200 listed plus one filtered
    path has nothing the list left out."""
    status = "\0".join([*(f"?? n{number:03}.md" for number in range(200)), "?? .env", ""])
    _fake_git(monkeypatch, status)
    chip, changes = rails.vault_git(_top_of_a_work_tree(tmp_path))
    assert chip.dirty == 201
    assert changes is not None and len(changes.paths) == 200 and changes.truncated is False


@pytest.mark.parametrize("xy", ["AA", "DD", "UU", "AU", "UD"])
def test_vault_git_reads_both_added_both_deleted_and_any_unmerged_pair_as_conflicted(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, xy: str
) -> None:
    _fake_git(monkeypatch, f"{xy} Home.md\0")
    _, changes = rails.vault_git(_top_of_a_work_tree(tmp_path))
    assert _by_path(changes) == {"Home.md": "conflicted"}


@pytest.mark.parametrize(
    "status", ["ab\0", "XYZabc\0", "?? ok.md\0\0", "?? ok.md\0?!x.md\0"], ids=lambda s: repr(s)
)
def test_vault_git_counts_a_malformed_status_as_a_failed_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, status: str
) -> None:
    _fake_git(monkeypatch, status)
    chip, changes = rails.vault_git(_top_of_a_work_tree(tmp_path))
    assert chip.dirty is None and chip.state == "unknown"
    assert chip.branch == "main"  # the independent lookups keep their answers
    assert changes is None


def test_vault_git_logs_no_record_text_when_the_status_answer_is_malformed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    monkeypatch.setattr(rails, "_LOGGED_GIT_FAILURES", set())  # per launch, not per test
    _fake_git(monkeypatch, "?? fine.md\0zz-record-text-from-git\0")
    with caplog.at_level(logging.DEBUG):
        chip, changes = rails.vault_git(_top_of_a_work_tree(tmp_path))
    assert chip.dirty is None and changes is None
    assert [record.getMessage() for record in caplog.records] == [
        "rails: git status failed (ValueError)"
    ]
    assert "zz-record-text" not in caplog.text and "fine.md" not in caplog.text


def test_vault_git_reads_a_clean_status_as_an_empty_list_and_a_failed_one_as_none(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    vault = _top_of_a_work_tree(tmp_path)
    _fake_git(monkeypatch, "")
    chip, changes = rails.vault_git(vault)
    assert chip.dirty == 0 and changes == VaultChanges(paths=[], truncated=False)
    asked = _fake_git(monkeypatch, _SimulatedTimeout("git status wedged"))
    chip, changes = rails.vault_git(vault)
    assert chip.dirty is None and changes is None
    assert asked == ["branch", "rev-parse", "log", "status"]


def test_vault_git_lists_nothing_but_keeps_the_chip_when_the_vault_is_not_the_top(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Porcelain prints paths relative to the repository's root, so a vault inside a bigger
    repository would list files outside itself. The chip stays what it is."""
    vault = tmp_path / "vault"
    vault.mkdir()  # no `.git` of its own
    asked = _fake_git(monkeypatch, "?? sibling.md\0 M vault/Home.md\0")
    chip, changes = rails.vault_git(vault)
    assert changes is None
    assert chip == GitChip(
        branch="main",
        head="abc1234",
        committed_at="2026-01-01T00:00:00+00:00",
        dirty=2,
        state="known",
        ref_state="branch",
    )
    assert asked == ["branch", "rev-parse", "log", "status"]


def test_vault_git_counts_a_git_file_as_the_top_of_a_linked_work_tree(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    vault = tmp_path / "vault"
    _write(vault / ".git", "gitdir: C:/code/elsewhere\n")  # a linked worktree's marker is a file
    _fake_git(monkeypatch, "?? ok.md\0")
    assert _by_path(rails.vault_git(vault)[1]) == {"ok.md": "untracked"}


def test_vault_git_inside_a_bigger_repository_lists_no_file_from_outside_it(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    outer = tmp_path / "outer"
    _init_repo_with_one_commit(outer)
    vault = outer / "inner"
    _write(vault / "Note.md", "n")
    _write(outer / "sibling-zq.md", "s")
    with caplog.at_level(logging.DEBUG):
        chip, changes = rails.vault_git(vault)
        route_json = json.dumps(asdict(rails.rails_read(vault, tmp_path / "project")))
    assert changes is None
    assert chip.state == "known" and chip.dirty is not None
    assert "sibling-zq" not in json.dumps(asdict(chip)) + route_json + caplog.text


def test_the_rails_route_lists_no_file_from_outside_a_vault_inside_a_bigger_repository(
    tmp_path: Path,
) -> None:
    _git(tmp_path, "init", "-q", "-b", "main")  # the folder `running` puts the vault in
    _write(tmp_path / "sibling-zq.md", "s")
    with running(tmp_path) as app:
        response = app.client.get("/api/rails", headers=BEARER)
    assert response.status_code == 200
    assert "sibling-zq" not in response.text
    assert "changes" not in response.json()


def test_git_chip_is_the_first_item_of_vault_git(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    _init_repo_with_one_commit(vault)
    _write(vault / "Loose.md", "l")
    assert rails.git_chip(vault) == rails.vault_git(vault)[0]


def test_rails_read_carries_the_changes_and_leaves_them_none_when_git_is_absent(
    tmp_path: Path,
) -> None:
    vault = tmp_path / "vault"
    _init_repo_with_one_commit(vault)
    _write(vault / "Loose.md", "l")
    assert rails.rails_read(vault, tmp_path / "project").changes == VaultChanges(
        paths=[ChangedPath(path="Loose.md", change="untracked")], truncated=False
    )
    plain = tmp_path / "plain"
    plain.mkdir()
    assert rails.rails_read(plain, tmp_path / "project").changes is None


def test_rails_read_has_no_gates_beside_a_pending_retro_row(tmp_path: Path) -> None:
    """The wire's gates field is always []: a retro report's gate-summary table may carry a
    pending row, but nothing parses the table."""
    vault = tmp_path / "vault"
    _write(
        vault / "system" / "retro" / "2026-09-10.md",
        "# Retro\n\n## Gate summary\n\n| # | Item | Conf. | Owner action |\n"
        "|---|---|---|---|\n| H1 | Needs a decision | medium | approve/reject |\n",
    )
    out = rails.rails_read(vault, tmp_path / "project")
    assert out.gates == []


def test_rails_read_logs_the_exception_type_never_a_path_for_any_failing_part(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    vault = tmp_path / "vault"
    _write(vault / ".claude" / "agents", "a file where the folder should be")  # agents() raises
    with caplog.at_level(logging.WARNING):
        out = rails.rails_read(vault, tmp_path / "project")
    assert out.agents == []
    messages = [record.getMessage() for record in caplog.records]
    assert any("agents" in message and "NotADirectoryError" in message for message in messages)
    assert not any(str(vault) in message for message in messages)


def test_rails_read_keeps_the_other_parts_when_vault_git_itself_raises(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """vault_git catches each lookup failure itself and degrades field by field, so nothing it
    does today reaches rails_read's git handler — this is what that handler is kept for, and
    the only way to reach it is to make vault_git raise. A chip that goes down must not take the
    agents, gates and counts beside it down too."""
    vault = tmp_path / "vault"
    _write(vault / "30-knowledge" / "a.md", "x")

    def boom(_: Path, **_kwargs: object) -> tuple[GitChip, VaultChanges | None]:
        raise MemoryError("no room for a chip")

    monkeypatch.setattr(rails, "vault_git", boom)
    with caplog.at_level(logging.WARNING):
        out = rails.rails_read(vault, tmp_path / "project")
    assert out.git == GitChip(branch="", head="", committed_at="", dirty=None)
    assert out.changes is None
    assert out.counts == VaultCounts(knowledge=1, sources=0, inbox=0)
    assert out.agents == [] and out.gates == [] and out.routines == rails.routines()
    messages = [record.getMessage() for record in caplog.records]
    assert "rails: git failed (MemoryError)" in messages
    assert not any(str(vault) in message for message in messages)


@pytest.mark.parametrize("populated", [False, True], ids=["returned-zero", "returned-files"])
def test_count_observation_reports_the_single_existing_file_count(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, populated: bool
) -> None:
    vault = tmp_path / "vault"
    vault.mkdir()
    if populated:
        _write(vault / "30-knowledge" / "one.md", "# one")
        _write(vault / "30-knowledge" / "nested" / "two.txt", "two")
        _write(vault / "30-knowledge" / ".hidden.md", "hidden")
        _write(vault / "30-knowledge" / ".private" / "hidden.md", "hidden")
        _write(vault / "40-sources" / "source.txt", "source")
        _write(vault / "00-inbox" / "item.md", "item")
        (vault / "00-inbox" / "empty-directory").mkdir()
    original = rails.counts
    seen: list[Path] = []

    def observed(root: Path) -> VaultCounts:
        seen.append(root)
        return original(root)

    monkeypatch.setattr(rails, "counts", observed)
    monkeypatch.setattr(
        rails,
        "vault_git",
        lambda *_args, **_kwargs: (GitChip(branch="", head="", committed_at="", dirty=0), None),
    )
    out = rails.rails_read(vault, tmp_path / "project")
    assert seen == [vault]
    assert out.counts_state == "ready"
    assert out.counts == (
        VaultCounts(knowledge=2, sources=1, inbox=1)
        if populated
        else VaultCounts(knowledge=0, sources=0, inbox=0)
    )


def test_failed_count_observation_keeps_raw_fallback_and_other_parts_without_retry(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    vault = tmp_path / "vault"
    agent_list = [AgentInfo(name="Author", description="literal", tools=[], model="", last_run="")]
    chip = GitChip(branch="main", head="abc123", committed_at="", dirty=3)
    seen: list[Path] = []

    def failed(root: Path) -> VaultCounts:
        seen.append(root)
        raise PermissionError(f"synthetic private text at {root}")

    monkeypatch.setattr(rails, "last_runs", lambda _project: {})
    monkeypatch.setattr(rails, "agents", lambda *_args: agent_list)
    monkeypatch.setattr(rails, "vault_git", lambda *_args, **_kwargs: (chip, None))
    monkeypatch.setattr(rails, "counts", failed)
    with caplog.at_level(logging.WARNING):
        out = rails.rails_read(vault, tmp_path / "project")
    assert seen == [vault]
    assert out.counts_state == "error"
    assert out.counts == VaultCounts(knowledge=0, sources=0, inbox=0)
    assert out.agents is agent_list and out.git is chip
    assert out.routines == rails.routines()
    assert [record.getMessage() for record in caplog.records] == [
        "rails: counts failed (PermissionError)"
    ]


@pytest.mark.parametrize("part", ["agents", "vault_git"])
def test_other_part_failure_cannot_invalidate_returned_count_observation(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, part: str
) -> None:
    vault = tmp_path / "vault"
    _write(vault / "30-knowledge" / "one.md", "one")
    original = rails.counts
    seen: list[Path] = []

    def observed(root: Path) -> VaultCounts:
        seen.append(root)
        return original(root)

    def failed(*_args: object, **_kwargs: object) -> None:
        raise RuntimeError("synthetic unrelated failure")

    monkeypatch.setattr(rails, "counts", observed)
    monkeypatch.setattr(
        rails,
        "vault_git",
        lambda *_args, **_kwargs: (GitChip(branch="", head="", committed_at="", dirty=0), None),
    )
    monkeypatch.setattr(rails, part, failed)
    out = rails.rails_read(vault, tmp_path / "project")
    assert seen == [vault]
    assert out.counts_state == "ready"
    assert out.counts == VaultCounts(knowledge=1, sources=0, inbox=0)


# Every walk runs in a pooled thread the server shares with the chat list, search and history
# reads, and a thread cannot be cancelled: a walk must end by itself. It never descends a link
# or a junction, and it stops at an entry cap and a deadline whatever the folder holds.


def _make_folder_link(link: Path, target: Path) -> None:
    """A directory junction on Windows (`mklink /J` needs no special right), a directory
    symbolic link elsewhere."""
    if sys.platform != "win32":
        link.symlink_to(target, target_is_directory=True)
        return
    done = winproc.run(
        ["cmd", "/c", "mklink", "/J", str(link), str(target)], cwd=str(link.parent), timeout=10.0
    )
    if done.returncode != 0:
        pytest.skip("this volume refuses junctions")
    assert link.is_junction()


def _drop_folder_links(links: list[Path]) -> None:
    """Remove the links only, never their targets (a walk still running then ends)."""
    for link in links:
        try:
            if sys.platform == "win32":
                os.rmdir(link)
            else:
                os.unlink(link)
        except OSError:
            pass


def _finish_within(seconds: float, work: Callable[[], object]) -> tuple[object, float]:
    """Run `work` in a daemon thread; fail when it is still running after `seconds`."""
    result: list[object] = []

    def run() -> None:
        try:
            result.append(work())
        except BaseException as exc:
            result.append(exc)

    started = time.monotonic()
    worker = threading.Thread(target=run, daemon=True)
    worker.start()
    worker.join(seconds)
    assert not worker.is_alive(), f"still walking after {seconds} s"
    return result[0], time.monotonic() - started


def _looping_vault(tmp_path: Path) -> tuple[Path, list[Path]]:
    """`30-knowledge` holding one note, two links back to itself and one to the vault."""
    vault = tmp_path / "vault"
    knowledge = vault / "30-knowledge"
    _write(knowledge / "only note.md", "x")
    links = [knowledge / "link0", knowledge / "link1", knowledge / "up"]
    _make_folder_link(links[0], knowledge)
    _make_folder_link(links[1], knowledge)
    _make_folder_link(links[2], vault)
    return vault, links


def test_counts_never_descend_a_folder_link_and_count_a_note_once(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    knowledge = vault / "30-knowledge"
    _write(knowledge / "only note.md", "x")
    links = [knowledge / "self"]
    _make_folder_link(links[0], knowledge)
    try:
        assert rails.counts(vault) == VaultCounts(knowledge=1, sources=0, inbox=0)
    finally:
        _drop_folder_links(links)


def test_counts_end_quickly_and_exactly_in_a_vault_whose_links_loop(tmp_path: Path) -> None:
    vault, links = _looping_vault(tmp_path)
    try:
        counted, _ = _finish_within(10.0, lambda: rails.counts(vault))
        assert counted == VaultCounts(knowledge=1, sources=0, inbox=0)
    finally:
        _drop_folder_links(links)


def test_counts_leave_out_files_reached_only_through_a_link_to_another_folder(
    tmp_path: Path,
) -> None:
    vault = tmp_path / "vault"
    outside = tmp_path / "outside"
    for number in range(30):
        _write(outside / f"n{number}.md", "x")
    _write(vault / "40-sources" / "own.md", "x")
    links = [vault / "40-sources" / "linked"]
    _make_folder_link(links[0], outside)
    try:
        assert rails.counts(vault) == VaultCounts(knowledge=0, sources=1, inbox=0)
    finally:
        _drop_folder_links(links)


def test_counts_give_zero_for_a_counted_folder_that_is_itself_a_link(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    elsewhere = tmp_path / "elsewhere"
    _write(elsewhere / "a.md", "x")
    vault.mkdir()
    links = [vault / "30-knowledge"]
    _make_folder_link(links[0], elsewhere)
    try:
        assert rails.counts(vault) == VaultCounts(knowledge=0, sources=0, inbox=0)
    finally:
        _drop_folder_links(links)


def test_counts_skip_a_subfolder_that_cannot_be_listed_and_count_the_rest(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    vault = tmp_path / "vault"
    _write(vault / "30-knowledge" / "a.md", "x")
    _write(vault / "30-knowledge" / "locked" / "b.md", "x")
    _write(vault / "30-knowledge" / "open" / "c.md", "x")
    locked = str(vault / "30-knowledge" / "locked")
    real_scandir = os.scandir

    def scandir(path: str) -> object:
        if os.fspath(path) == locked:
            raise PermissionError(13, "denied")
        return real_scandir(path)

    monkeypatch.setattr(rails, "_scandir", scandir)
    assert rails.counts(vault) == VaultCounts(knowledge=2, sources=0, inbox=0)


def test_counts_stop_at_the_entry_cap_and_read_as_unavailable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    """One cap covers the three folders of a call; past it the counts are not partial numbers
    but unavailable, which the rail already shows."""
    vault = tmp_path / "vault"
    for number in range(4):
        _write(vault / "30-knowledge" / f"k{number}.md", "x")
        _write(vault / "00-inbox" / f"i{number}.md", "x")
    monkeypatch.setattr(rails, "_COUNTS_ENTRIES", 6)
    with pytest.raises(rails._WalkBudget):
        rails.counts(vault)
    chip = GitChip(branch="", head="", committed_at="", dirty=None)
    monkeypatch.setattr(rails, "vault_git", lambda *_a, **_k: (chip, None))
    monkeypatch.setattr(rails, "_LOGGED_BUDGETS", set())
    with caplog.at_level(logging.WARNING):
        first = rails.rails_read(vault, tmp_path / "project")
        second = rails.rails_read(vault, tmp_path / "project")
    assert first.counts_state == second.counts_state == "error"
    assert first.counts == VaultCounts(knowledge=0, sources=0, inbox=0)
    # Once per launch: a vault over the cap would otherwise log a line every refresh.
    assert [record.getMessage() for record in caplog.records] == ["rails: counts budget"]


def test_counts_stop_at_the_deadline(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    vault = tmp_path / "vault"
    _write(vault / "30-knowledge" / "a.md", "x")
    monkeypatch.setattr(rails, "_COUNTS_SECONDS", 0.0)
    with pytest.raises(rails._WalkBudget):
        rails.counts(vault)


def test_a_link_the_folder_check_misses_still_costs_at_most_the_bound(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The bound holds even if a link kind ever slips past the folder check: the walk is made
    to follow every link into the loop and must still end inside its own deadline."""
    vault, links = _looping_vault(tmp_path)
    monkeypatch.setattr(rails, "_is_real_folder", lambda entry: entry.is_dir())
    try:
        outcome, seconds = _finish_within(10.0, lambda: rails.counts(vault))
        assert isinstance(outcome, rails._WalkBudget)
        assert seconds < rails._COUNTS_SECONDS + 2.0
    finally:
        _drop_folder_links(links)


def _looping_project(tmp_path: Path) -> tuple[Path, list[Path]]:
    project = tmp_path / "project"
    subagents = project / SID / "subagents"
    meta = subagents / "agent-a.meta.json"
    _write(meta, json.dumps({"agentType": "curator"}))
    _touch_at(meta, "2026-09-01T00:00:00+00:00")
    links = [subagents / "l0", subagents / "l1"]
    _make_folder_link(links[0], subagents)
    _make_folder_link(links[1], subagents)
    return project, links


def test_last_runs_never_descend_a_folder_link(tmp_path: Path) -> None:
    project, links = _looping_project(tmp_path)
    try:
        runs, _ = _finish_within(10.0, lambda: rails.last_runs(project))
        assert runs == {"curator": "2026-09-01T00:00:00Z"}
    finally:
        _drop_folder_links(links)


def test_last_runs_leave_out_meta_files_reached_only_through_a_link(tmp_path: Path) -> None:
    """A meta file with its own agentType sits behind each kind of link, so a walk that followed
    one would list it: a session folder, the `subagents` folder and a folder under it."""
    project = tmp_path / "project"
    _write(project / SID / "subagents" / "own.meta.json", json.dumps({"agentType": "own"}))
    outside = tmp_path / "outside"
    _write(outside / "x.meta.json", json.dumps({"agentType": "under-subagents-link"}))
    _write(outside / "subagents" / "y.meta.json", json.dumps({"agentType": "session-link"}))
    other = tmp_path / "other"
    _write(other / "z.meta.json", json.dumps({"agentType": "subagents-is-link"}))
    (project / "plain-session").mkdir()
    links = [
        project / SID / "subagents" / "ext",
        project / "linked-session",
        project / "plain-session" / "subagents",
    ]
    _make_folder_link(links[0], outside)
    _make_folder_link(links[1], outside)
    _make_folder_link(links[2], other)
    try:
        runs, _ = _finish_within(10.0, lambda: rails.last_runs(project))
        assert isinstance(runs, dict)
        assert set(runs) == {"own"}
    finally:
        _drop_folder_links(links)


def test_last_runs_keep_the_newest_stamps_found_when_the_bound_is_hit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    project = tmp_path / "project"
    first = project / SID / "subagents" / "a.meta.json"
    _write(first, json.dumps({"agentType": "curator"}))
    _touch_at(first, "2026-09-01T00:00:00+00:00")
    for number in range(20):
        _write(project / SID / "subagents" / "zz" / f"n{number}.txt", "x")
    monkeypatch.setattr(rails, "_LAST_RUNS_ENTRIES", 6)
    monkeypatch.setattr(rails, "_LOGGED_BUDGETS", set())
    with caplog.at_level(logging.WARNING):
        assert rails.last_runs(project) == {"curator": "2026-09-01T00:00:00Z"}
        assert rails.last_runs(project) == {"curator": "2026-09-01T00:00:00Z"}
    assert [record.getMessage() for record in caplog.records] == ["rails: last_runs budget"]
    monkeypatch.setattr(rails, "_LAST_RUNS_SECONDS", 0.0)
    assert rails.last_runs(project) == {}


def test_agents_skip_an_agent_file_that_is_a_link(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    outside = tmp_path / "outside.md"
    _write(outside, "---\nname: borrowed\ndescription: lives elsewhere\n---\n")
    _write(vault / ".claude" / "agents" / "own.md", "---\nname: own\n---\n")
    try:
        (vault / ".claude" / "agents" / "borrowed.md").symlink_to(outside)
    except OSError as exc:
        pytest.skip(f"this account cannot make a file symbolic link here ({type(exc).__name__})")
    assert [agent.name for agent in rails.agents(vault, {})] == ["own"]


@pytest.mark.parametrize("linked", [".claude", ".claude/agents"])
def test_agents_read_nothing_when_their_folder_is_a_link_to_another_folder(
    tmp_path: Path, linked: str
) -> None:
    """The roster comes from a real folder inside the vault, never from one a link points to."""
    vault = tmp_path / "vault"
    vault.mkdir()
    outside = tmp_path / "outside"
    _write(outside / "agents" / "elsewhere.md", "---\nname: elsewhere\n---\n")
    _write(outside / "elsewhere.md", "---\nname: elsewhere\n---\n")
    if linked == ".claude":
        link, target = vault / ".claude", outside
    else:
        (vault / ".claude").mkdir()
        link, target = vault / ".claude" / "agents", outside
    _make_folder_link(link, target)
    try:
        assert rails.agents(vault, {}) == []
    finally:
        _drop_folder_links([link])


def test_agents_skip_a_file_swapped_after_it_was_checked(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The file that is read is the file that was checked: here the entry is replaced between the
    listing and the read (the read is wrapped to do it), and nothing of the new file is read."""
    folder = tmp_path / "vault" / ".claude" / "agents"
    _write(folder / "own.md", "---\nname: own\n---\n")
    _write(folder / "swapped.md", "---\nname: swapped\n---\n")
    _write(tmp_path / "other.md", "---\nname: stranger\n---\n")
    real_read = rails.osfs.read_regular
    read_back: list[bytes] = []

    def read_after_a_swap(path: str, limit: int, **kwargs: object) -> bytes:
        if Path(path).name == "swapped.md":
            os.replace(tmp_path / "other.md", path)
        data = real_read(path, limit, **kwargs)  # type: ignore[arg-type]
        read_back.append(data)
        return data

    monkeypatch.setattr(rails.osfs, "read_regular", read_after_a_swap)
    assert [agent.name for agent in rails.agents(tmp_path / "vault", {})] == ["own"]
    assert all(b"stranger" not in data for data in read_back)


def test_agents_read_at_most_256_kib_of_each_file(tmp_path: Path) -> None:
    vault = tmp_path / "vault"
    _write(vault / ".claude" / "agents" / "small.md", "---\nname: small\n---\n")
    padding = "x" * (256 * 1024)
    _write(
        vault / ".claude" / "agents" / "huge.md",
        f"---\nname: huge\ndescription: {padding}\n---\nbody\n",
    )
    assert [agent.name for agent in rails.agents(vault, {})] == ["small"]


def test_agents_stop_at_their_bound_and_keep_the_agents_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    vault = tmp_path / "vault"
    for name in ("a", "b", "c", "d"):
        _write(vault / ".claude" / "agents" / f"{name}.md", f"---\nname: {name}\n---\n")
    monkeypatch.setattr(rails, "_AGENTS_ENTRIES", 2)
    monkeypatch.setattr(rails, "_LOGGED_BUDGETS", set())
    assert len(rails.agents(vault, {})) == 2


def test_vault_git_lists_a_new_note_when_git_is_set_to_hide_untracked_files(
    tmp_path: Path,
) -> None:
    vault = tmp_path / "vault"
    _init_repo_with_one_commit(vault)
    _git(vault, "config", "status.showUntrackedFiles", "no")
    _write(vault / "30-knowledge" / "brandnew.md", "n\n")
    chip, changes = rails.vault_git(vault)
    assert chip.dirty == 1
    assert _by_path(changes) == {"30-knowledge/": "untracked"}
