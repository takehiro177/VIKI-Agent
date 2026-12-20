"""`worktree_ready`: the include copy, the setup start and its state.

Real repositories in `tmp_path`, no network. The copy's safety cases make links with the repo's
own helper.
"""

from __future__ import annotations

import functools
import os
import shutil
import sys
import time
import uuid
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest

from tests.workspace_code.test_check_runs import WORKTREE, Rig, _rig, _settled
from tests.workspace_code.test_code_git import _commit, _git, _repo, _setup, needs_git
from tests.workspace_code.test_projects import link
from viki_agent.code import code_checks, worktree_ready, worktrees
from viki_agent.code.check_runs import CheckRunner
from viki_agent.code.code_checks import CodeRunError
from viki_agent.code.code_files import CodeError
from viki_agent.code.code_git import CodeGit
from viki_agent.code.worktree_ready import (
    Included,
    WorktreeReady,
    copy_included,
    include_list,
)
from viki_agent.code.worktree_rules import Decision
from viki_agent.code.worktrees import WorktreeService
from viki_agent.session import now_iso
from viki_agent.storage import CheckRow

STAMP = "2026-12-03T00:00:00.000Z"
windows_only = pytest.mark.skipif(
    sys.platform != "win32" or shutil.which("git") is None,
    reason="the setup check runs through cmd.exe, and these need git",
)


@pytest.fixture(autouse=True)
def _empty_git_environment(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """No developer `GIT_*` variable and an empty home, so the user's own Git configuration (an
    excludes file, a protocol setting) is not read."""
    for name in list(os.environ):
        if name.upper().startswith("GIT_"):
            monkeypatch.delenv(name)
    home = tmp_path / "git-home"
    home.mkdir()
    for name in ("HOME", "USERPROFILE", "XDG_CONFIG_HOME"):
        monkeypatch.setenv(name, str(home))


def _write(root: Path, rel: str, text: str = "x\n") -> None:
    path = root / rel
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


# --- the include list ----------------------------------------------------------------------------


def _include_repo(tmp_path: Path) -> Path:
    """A repository whose ignored files exercise each way a name can match and not match."""
    root = _repo(tmp_path / "w")
    _write(root, ".gitignore", ".env*\nnode_modules/\nvendor/\ndata/\nsecrets/\nnested/\n")
    _write(root, "a.txt")
    _write(root, "pkg/.env.local")  # tracked, though the ignore rules name it
    _write(root, "notignored.cfg")
    _git(root, "add", "-f", "pkg/.env.local")
    _commit(root, "first")
    _write(root, ".env.local")
    _write(root, ".env.other")  # ignored, but the include file does not name it
    _write(root, "node_modules/x/.env.local")  # inside a wholly ignored folder
    _write(root, "vendor/a/config.json")
    _write(root, "vendor/a/other.json")
    _write(root, "data/a.bin")
    _write(root, "data/sub/b.bin")
    _write(root, "secrets/key.txt")
    _repo(root / "nested")  # an ignored nested repository
    _write(root, "nested/inner.env")
    _write(
        root,
        ".worktreeinclude",
        ".env.local\n**/.env.local\nvendor/**/config.json\ndata/\nnotignored.cfg\nnested/\n",
    )
    return root


@needs_git
def test_include_list_is_ignored_and_matching_only(tmp_path: Path) -> None:
    root = _include_repo(tmp_path)
    git, _ = _setup(tmp_path, root)

    assert include_list(git, root) == [
        ".env.local",
        "data/a.bin",
        "data/sub/b.bin",
        "node_modules/x/.env.local",
        "vendor/a/config.json",
    ]


@needs_git
def test_a_missing_or_empty_include_file_lists_nothing(tmp_path: Path) -> None:
    root = _include_repo(tmp_path)
    git, _ = _setup(tmp_path, root)
    (root / ".worktreeinclude").write_text("# only a comment\n", encoding="utf-8")
    assert include_list(git, root) == []
    (root / ".worktreeinclude").unlink()
    assert include_list(git, root) == []


@needs_git
def test_an_include_file_over_64_kib_is_unreadable(tmp_path: Path) -> None:
    root = _include_repo(tmp_path)
    git, _ = _setup(tmp_path, root)
    _write(root, ".worktreeinclude", "#" * (64 * 1024 + 1))
    with pytest.raises(CodeError) as refused:
        include_list(git, root)
    assert refused.value.code == "include_unreadable"


@needs_git
def test_an_include_file_that_is_a_link_is_unreadable(tmp_path: Path) -> None:
    root = _include_repo(tmp_path)
    git, _ = _setup(tmp_path, root)
    (root / ".worktreeinclude").unlink()
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    link(root / ".worktreeinclude", elsewhere)
    with pytest.raises(CodeError) as refused:
        include_list(git, root)
    assert refused.value.code == "include_unreadable"


# --- the copy ------------------------------------------------------------------------------------


def _copy_repo(
    tmp_path: Path, include: str = ".env*\nnode_modules/\n"
) -> tuple[Path, Path, CodeGit]:
    """A main checkout with ignored `.env.local` and `node_modules/x/.env.local`, and an empty
    folder standing for the new worktree."""
    root = _repo(tmp_path / "w")
    _write(root, ".gitignore", ".env*\nnode_modules/\n")
    _write(root, "a.txt")
    _commit(root, "first")
    _write(root, ".env.local", "secret one\n")
    _write(root, "node_modules/x/.env.local", "secret two\n")
    _write(root, ".worktreeinclude", include)
    tree = tmp_path / "t"
    tree.mkdir()
    git, _ = _setup(tmp_path, root)
    return root, tree, git


def _tree(tree: Path) -> list[str]:
    return sorted(p.relative_to(tree).as_posix() for p in tree.rglob("*") if p.is_file())


@needs_git
def test_copy_brings_the_listed_files_with_their_folders(tmp_path: Path) -> None:
    root, tree, git = _copy_repo(tmp_path, ".env.local\n**/.env.local\n")

    assert copy_included(git, root, tree) == Included(2, 0, None)

    assert _tree(tree) == [".env.local", "node_modules/x/.env.local"]
    assert (tree / ".env.local").read_text(encoding="utf-8") == "secret one\n"
    assert (tree / "node_modules/x/.env.local").read_text(encoding="utf-8") == "secret two\n"
    assert (root / ".env.local").read_text(encoding="utf-8") == "secret one\n"  # the source stays


@needs_git
def test_copy_never_overwrites_a_name_that_exists(tmp_path: Path) -> None:
    root, tree, git = _copy_repo(tmp_path, ".env.local\n**/.env.local\n")
    _write(tree, ".env.local", "mine\n")
    outside = tmp_path / "outside"
    outside.mkdir()
    (tree / "node_modules").mkdir()
    link(tree / "node_modules" / "x", outside)  # a link already stands at the folder's name

    assert copy_included(git, root, tree) == Included(0, 2, None)

    assert (tree / ".env.local").read_text(encoding="utf-8") == "mine\n"
    assert list(outside.iterdir()) == []


@needs_git
def test_copy_refuses_a_tree_that_is_a_link(tmp_path: Path) -> None:
    root, tree, git = _copy_repo(tmp_path, ".env.local\n")
    real = tmp_path / "real-tree"
    real.mkdir()
    shortcut = tmp_path / "shortcut"
    link(shortcut, real)

    assert copy_included(git, root, shortcut) == Included(0, 0, "unsafe_tree")

    assert list(real.iterdir()) == []
    assert tree.is_dir()


@needs_git
def test_copy_refuses_before_a_byte_when_the_include_file_is_unreadable(tmp_path: Path) -> None:
    root, tree, git = _copy_repo(tmp_path, ".env.local\n")
    _write(root, ".worktreeinclude", "#" * (64 * 1024 + 1))

    assert copy_included(git, root, tree) == Included(0, 0, "include_unreadable")
    assert _tree(tree) == []


@needs_git
def test_copy_skips_a_source_reached_through_a_link(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root, tree, git = _copy_repo(tmp_path)
    outside = tmp_path / "outside"
    _write(outside, "secret.txt", "not yours\n")
    link(root / "node_modules" / "jct", outside)
    monkeypatch.setattr(
        worktree_ready,
        "include_list",
        lambda _git, _root: ["node_modules/jct/secret.txt", ".env.local"],
    )

    assert copy_included(git, root, tree) == Included(1, 1, None)

    assert _tree(tree) == [".env.local"]  # the linked file's content never came across


@needs_git
def test_copy_skips_a_file_that_is_itself_a_link(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root, tree, git = _copy_repo(tmp_path)
    target = tmp_path / "target.txt"
    target.write_text("not yours\n", encoding="utf-8")
    try:
        os.symlink(target, root / "pointer.env")
    except OSError, NotImplementedError:
        pytest.skip("symbolic links need a privilege here")
    monkeypatch.setattr(worktree_ready, "include_list", lambda _git, _root: ["pointer.env"])

    assert copy_included(git, root, tree) == Included(0, 1, None)
    assert _tree(tree) == []


@needs_git
def test_copy_never_writes_through_a_link_in_the_tree(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root, tree, git = _copy_repo(tmp_path)
    outside = tmp_path / "outside"
    outside.mkdir()
    link(tree / "node_modules", outside)  # the new worktree holds a link where a folder belongs
    monkeypatch.setattr(
        worktree_ready, "include_list", lambda _git, _root: ["node_modules/x/.env.local"]
    )

    assert copy_included(git, root, tree) == Included(0, 1, None)

    assert list(outside.iterdir()) == []


@needs_git
def test_a_folder_swapped_for_a_link_after_the_check_leaves_nothing_outside(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root, tree, git = _copy_repo(tmp_path)
    outside = tmp_path / "outside"
    outside.mkdir()
    link(tree / "jct", outside)
    monkeypatch.setattr(worktree_ready, "include_list", lambda _git, _root: [".env.local"])
    # What the folder check would have said before the swap: the file then lands outside, and the
    # copy removes what it made there.
    monkeypatch.setattr(worktree_ready, "_make_parents", lambda t, _dirs: t / "jct")

    assert copy_included(git, root, tree) == Included(0, 1, None)

    assert list(outside.iterdir()) == []


@needs_git
@pytest.mark.parametrize(
    "name",
    [
        pytest.param("../escape.txt", id="parent"),
        pytest.param("a/../../escape.txt", id="parent_deep"),
        pytest.param("/abs.txt", id="absolute"),
        pytest.param("a//b.txt", id="empty_part"),
        pytest.param("./a.env", id="dot"),
        pytest.param(".git/config", id="git_folder"),
        pytest.param("sub/.GIT/config", id="git_folder_cased"),
        pytest.param("GIT~1/config", id="git_short_name"),
        pytest.param("a:stream", id="colon"),
        pytest.param("back\\slash", id="backslash"),
        pytest.param("nul", id="device"),
        pytest.param("trailing.", id="trailing_dot"),
    ],
)
def test_copy_skips_a_name_that_could_leave_the_tree_or_reach_git(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, name: str
) -> None:
    root, tree, git = _copy_repo(tmp_path)
    monkeypatch.setattr(worktree_ready, "include_list", lambda _git, _root: [name])
    before = sorted(p.name for p in tmp_path.iterdir())

    assert copy_included(git, root, tree) == Included(0, 1, None)

    assert _tree(tree) == []
    assert sorted(p.name for p in tmp_path.iterdir()) == before  # nothing beside the tree either


@needs_git
def test_copy_skips_a_name_that_is_no_longer_a_file(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root, tree, git = _copy_repo(tmp_path)
    (root / "folder.env").mkdir()
    monkeypatch.setattr(
        worktree_ready, "include_list", lambda _git, _root: ["folder.env", "gone.env", ".env.local"]
    )

    assert copy_included(git, root, tree) == Included(1, 2, None)


@needs_git
@pytest.mark.parametrize(
    ("caps", "sizes", "refused"),
    [
        pytest.param({"MAX_FILES": 2}, [1, 1, 1], "too_many_files", id="too_many_files"),
        pytest.param({"MAX_TOTAL_BYTES": 10}, [4, 4, 4], "too_large", id="total_bytes"),
        pytest.param({"MAX_FILE_BYTES": 6}, [7, 1, 1], "too_large", id="one_file"),
    ],
)
def test_a_cap_refuses_before_any_copy(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    caps: dict[str, int],
    sizes: list[int],
    refused: str,
) -> None:
    root, tree, git = _copy_repo(tmp_path, ".env_*\n")
    for index, size in enumerate(sizes):
        _write(root, f".env_{index}", "y" * size)
    for name, value in caps.items():
        monkeypatch.setattr(worktree_ready, name, value)

    assert copy_included(git, root, tree) == Included(0, 0, refused)

    assert _tree(tree) == []  # not even the files that fit


@needs_git
def test_the_caps_admit_exactly_their_limit(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root, tree, git = _copy_repo(tmp_path, ".env_*\n")
    for index in range(3):
        _write(root, f".env_{index}", "y" * 4)
    monkeypatch.setattr(worktree_ready, "MAX_FILES", 3)
    monkeypatch.setattr(worktree_ready, "MAX_TOTAL_BYTES", 12)
    monkeypatch.setattr(worktree_ready, "MAX_FILE_BYTES", 4)

    assert copy_included(git, root, tree) == Included(3, 0, None)


@needs_git
def test_a_file_that_grows_past_the_cap_while_copying_is_not_left_behind(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root, tree, git = _copy_repo(tmp_path, "/.env.local\n")
    monkeypatch.setattr(worktree_ready, "COPY_CHUNK", 2)
    monkeypatch.setattr(worktree_ready, "MAX_FILE_BYTES", 11)
    _write(root, ".env.local", "secret one, grown\n")  # 18 bytes now
    measured = os.lstat(root / ".env.local")
    # The size the copy measured before the file grew: it passes the per-file cap.
    earlier = os.stat_result(
        (
            measured.st_mode, measured.st_ino, measured.st_dev, measured.st_nlink, 0, 0, 11,
            int(measured.st_atime), int(measured.st_mtime), int(measured.st_ctime),
        )
    )  # fmt: skip
    monkeypatch.setattr(worktree_ready, "_regular_source", lambda _root, _parts: earlier)

    assert copy_included(git, root, tree) == Included(0, 1, None)
    assert _tree(tree) == []


# --- WorktreeReady -------------------------------------------------------------------------------


def _flagged(rig: Rig, command: str = "exit /b 0", name: str = "setup") -> str:
    check_id = str(uuid.uuid4())
    row: CheckRow = {
        "check_id": check_id,
        "workspace_id": rig.workspace_id,
        "body": code_checks.seal(check_id, name, command),
        "timeout_s": 600,
        "created_at": STAMP,
    }
    rig.store.insert_check(row, limit=32, setup=True)
    return check_id


class StubStore:
    """A store that only knows which check is flagged."""

    def __init__(self, check_id: str | None) -> None:
        self.check_id = check_id

    def setup_check_id(self, _workspace_id: str) -> str | None:
        return self.check_id


class StubRunner:
    def __init__(self, refusal: str | None = None) -> None:
        self.refusal = refusal
        self.started: list[tuple[str, str | None]] = []

    async def start(self, check_id: str, worktree_id: str | None) -> dict[str, str]:
        if self.refusal is not None:
            raise CodeRunError(self.refusal)
        self.started.append((check_id, worktree_id))
        return {"outcome": "running"}


def _stubbed(flagged: str | None, runner: StubRunner) -> WorktreeReady:
    return WorktreeReady(
        cast(Any, StubStore(flagged)), cast(Any, None), cast(Any, None), cast(Any, runner)
    )


def _ready(rig: Rig, runner: CheckRunner | None = None) -> WorktreeReady:
    return WorktreeReady(rig.store, rig.workspaces, rig.git, cast(Any, runner))


@needs_git
def test_setup_check_names_the_flagged_check(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    ready = _ready(rig)
    rig.check("exit /b 0", "other")  # a check that is not flagged
    assert ready.setup_check(rig.workspace_id) is None

    check_id = _flagged(rig, name="uv sync")

    assert ready.setup_check(rig.workspace_id) == (check_id, "uv sync")


@needs_git
def test_setup_check_gives_an_empty_name_for_a_body_that_will_not_open(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    check_id = str(uuid.uuid4())
    row: CheckRow = {
        "check_id": check_id,
        "workspace_id": rig.workspace_id,
        "body": b"not sealed",
        "timeout_s": 600,
        "created_at": STAMP,
    }
    rig.store.insert_check(row, limit=32, setup=True)

    assert _ready(rig).setup_check(rig.workspace_id) == (check_id, "")


@needs_git
async def test_include_copies_into_the_ready_worktree(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    _write(rig.folder, ".gitignore", ".env*\n")
    _write(rig.folder, ".env.local", "secret\n")
    _write(rig.folder, ".worktreeinclude", ".env.local\n")
    path = rig.worktree()

    included = await _ready(rig).include(rig.workspace_id, WORKTREE)

    assert included == Included(1, 0, None)
    assert (path / ".env.local").read_text(encoding="utf-8") == "secret\n"


@needs_git
async def test_include_refuses_what_the_root_gate_refuses(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    _write(rig.folder, ".gitignore", ".env*\n")
    _write(rig.folder, ".env.local", "secret\n")
    _write(rig.folder, ".worktreeinclude", ".env.local\n")
    ready = _ready(rig)

    assert await ready.include(rig.workspace_id, WORKTREE) == Included(0, 0, "unknown_worktree")
    assert await ready.include("no-such-folder", WORKTREE) == Included(0, 0, "unknown_workspace")
    rig.row(rig.short / "not-a-folder")
    assert await ready.include(rig.workspace_id, WORKTREE) == Included(0, 0, "worktree_not_ready")


async def test_start_runs_the_flagged_check_in_the_worktree() -> None:
    runner = StubRunner()

    assert await _stubbed("c", runner).start("folder", WORKTREE, "c") == "running"

    assert runner.started == [("c", WORKTREE)]


async def test_start_refuses_a_check_that_is_no_longer_flagged() -> None:
    runner = StubRunner()

    assert await _stubbed("current", runner).start("folder", WORKTREE, "old") == "not_flagged"
    assert await _stubbed(None, runner).start("folder", WORKTREE, "old") == "not_flagged"

    assert runner.started == []


@pytest.mark.parametrize(
    "code",
    [
        pytest.param("check_running", id="check_running"),
        pytest.param("run_limit", id="run_limit"),
        pytest.param("worktree_not_ready", id="worktree_not_ready"),
    ],
)
async def test_start_answers_the_runners_refusal_code(code: str) -> None:
    assert await _stubbed("c", StubRunner(code)).start("folder", WORKTREE, "c") == code


@windows_only
async def test_a_real_start_runs_the_check_in_the_worktree_and_state_follows_it(
    tmp_path: Path,
) -> None:
    rig = _rig(tmp_path)
    path = rig.worktree()
    check_id = _flagged(rig, "echo ran> setup-ran.txt")
    runner = rig.runner()
    ready = _ready(rig, runner)
    assert ready.state(rig.workspace_id, WORKTREE) == "none"

    assert await ready.start(rig.workspace_id, WORKTREE, check_id) == "running"
    assert ready.state(rig.workspace_id, WORKTREE) == "running"
    await _settled(runner, check_id)

    assert ready.state(rig.workspace_id, WORKTREE) == "passed"
    assert (path / "setup-ran.txt").is_file()
    assert not (rig.folder / "setup-ran.txt").exists()


@windows_only
async def test_state_reports_a_failed_run_and_ignores_other_checkouts(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    rig.worktree()
    check_id = _flagged(rig, "exit /b 3")
    runner = rig.runner()
    ready = _ready(rig, runner)
    await runner.start(check_id, None)  # a run in the folder itself
    await _settled(runner, check_id)
    assert ready.state(rig.workspace_id, WORKTREE) == "none"

    await runner.start(check_id, WORKTREE)
    await _settled(runner, check_id)

    assert ready.state(rig.workspace_id, WORKTREE) == "failed"


@windows_only
async def test_state_ignores_a_run_from_before_the_tree_last_became_ready(tmp_path: Path) -> None:
    """A restore keeps the worktree's id but not its git-ignored dependencies: a setup run from
    before the archive must not read as the restored tree's setup."""
    rig = _rig(tmp_path)
    rig.worktree()
    check_id = _flagged(rig, "echo ran> setup-ran.txt")
    runner = rig.runner()
    ready = _ready(rig, runner)
    await runner.start(check_id, WORKTREE)
    await _settled(runner, check_id)
    assert ready.state(rig.workspace_id, WORKTREE) == "passed"

    time.sleep(0.01)  # the stamps below must come after the run's start, at millisecond grain
    rig.store.update_worktree_state(WORKTREE, "ready", "removing", now_iso())
    rig.store.update_worktree_state(WORKTREE, "removing", "ready", now_iso())

    assert ready.state(rig.workspace_id, WORKTREE) == "none"
    await runner.start(check_id, WORKTREE)
    await _settled(runner, check_id)
    assert ready.state(rig.workspace_id, WORKTREE) == "passed"


@windows_only
async def test_a_kept_removal_keeps_the_passed_setup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A removal claims the row, keeps the tree (dirty, refused by Git, changed) and puts the
    row back: nothing about the tree's files changed, so its setup still counts."""
    rig = _rig(tmp_path)
    rig.worktree()
    check_id = _flagged(rig, "echo ran> setup-ran.txt")
    runner = rig.runner()
    ready = _ready(rig, runner)
    await runner.start(check_id, WORKTREE)
    await _settled(runner, check_id)
    assert ready.state(rig.workspace_id, WORKTREE) == "passed"
    later = "2999-01-01T00:00:00.000Z"  # an injected clock: the removal comes after the run
    monkeypatch.setattr(worktrees, "now_iso", lambda: later)
    row = rig.store.get_worktree(WORKTREE)  # as the removal read it, before it claimed it
    assert row is not None
    rig.store.update_worktree_state(WORKTREE, "ready", "removing", later)
    service: Any = SimpleNamespace(_store=rig.store)
    service._put_back = functools.partial(WorktreeService._put_back, service)
    keep = Decision(WORKTREE, "remove", "merged", None, None, None)

    WorktreeService._kept(service, row, keep, "changed")  # pyright: ignore[reportPrivateUsage]

    assert rig.store.get_worktree(WORKTREE) == row
    assert ready.state(rig.workspace_id, WORKTREE) == "passed"


@needs_git
def test_state_is_none_without_a_flagged_check(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    assert _ready(rig).state(rig.workspace_id, WORKTREE) == "none"
    rig.check("exit /b 0", "other")
    assert _ready(rig).state(rig.workspace_id, WORKTREE) == "none"
