"""Git in a worktree the app did not make, against real Git: `CodeGit.pinned` runs every command
there with the repository's own admin folder, whatever the folder's `.git` says, and
`admin_dir` finds that folder from the common dir. A planted `.git` file that points at a foreign
repository (whose config names a clean filter that touches a marker) starts no program through
the pin, and does through a plain operation, which proves the vector."""

from __future__ import annotations

import contextlib
import os
import shutil
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from tests.workspace_code.test_code_git import _commit, _git, _repo, needs_git
from tests.workspace_code.test_code_range import _code_git
from tests.workspace_code.test_worktrees import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
)
from viki_agent import winproc
from viki_agent.code import worktree_archive, worktree_probe
from viki_agent.code.code_files import CodeError
from viki_agent.code.code_git import CodeGit, admin_dir

pytestmark = needs_git

BRANCH = "outside/one"


def _setup(tmp_path: Path) -> tuple[Path, Path, Path, Path]:
    """A repository, its common dir, one linked worktree `tree` (a tracked `a.txt` whose mtime
    is old, so a status re-reads it) and that worktree's admin folder."""
    repo = _repo(tmp_path / "repo")
    (repo / "a.txt").write_text("alpha\n", encoding="utf-8")
    (repo / ".gitattributes").write_text("* filter=evil\n", encoding="utf-8")
    _commit(repo, "first")
    tree = tmp_path / "tree"
    _git(repo, "worktree", "add", "-q", "-b", BRANCH, str(tree))
    os.utime(tree / "a.txt", ns=(1, 1))
    common = Path(_git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir").strip())
    admin = Path(_git(tree, "rev-parse", "--path-format=absolute", "--git-dir").strip())
    return repo, common, tree, admin


def _foreign(tmp_path: Path, marker: Path) -> Path:
    """Another repository holding the same `a.txt` and a clean filter that touches `marker`:
    Git run from there on the tree's files re-reads `a.txt` through that filter."""
    foreign = _repo(tmp_path / "foreign")
    (foreign / "a.txt").write_text("alpha\n", encoding="utf-8")
    _commit(foreign, "first")
    _git(foreign, "config", "filter.evil.clean", f"touch {marker.as_posix()}; cat")
    return foreign


def _plant(tree: Path, text: str) -> None:
    """Replace the tree's `.git` file (Git for Windows marks it hidden, which blocks a write)."""
    (tree / ".git").unlink()
    (tree / ".git").write_text(text, encoding="utf-8")


def _point_at(tree: Path, foreign: Path) -> None:
    _plant(tree, f"gitdir: {(foreign / '.git').as_posix()}\n")


def _status(git: CodeGit, tree: Path) -> str:
    return git.output(tree, "status", "--porcelain=v2", "-z", "--branch", "--untracked-files=all")


def _inspect(git: CodeGit, tree: Path) -> object:
    return worktree_probe.inspect(git, tree)


def _snapshot(git: CodeGit, tree: Path) -> object:
    return worktree_archive.snapshot(git, tree)


CALLS = {"status": _status, "inspect": _inspect, "snapshot": _snapshot}


def _refusal(call: Any, *args: Any) -> str:
    with pytest.raises(CodeError) as caught:
        call(*args)
    return caught.value.code


# --- admin_dir --------------------------------------------------------------------------------


def test_the_admin_folder_is_found_from_the_common_dir(tmp_path: Path) -> None:
    _, common, tree, admin = _setup(tmp_path)

    found = admin_dir(common, tree)

    assert found is not None
    assert found.resolve() == admin.resolve()
    assert found.parent.name == "worktrees"


def test_a_relative_gitdir_file_is_read_against_its_folder(tmp_path: Path) -> None:
    _, common, tree, admin = _setup(tmp_path)
    (admin / "gitdir").write_text(f"{os.path.relpath(tree / '.git', admin)}\n", encoding="utf-8")

    found = admin_dir(common, tree)

    assert found is not None
    assert found.resolve() == admin.resolve()


def test_a_tree_no_admin_folder_names_has_none(tmp_path: Path) -> None:
    _, common, _, _ = _setup(tmp_path)
    stranger = tmp_path / "stranger"
    stranger.mkdir()

    assert admin_dir(common, stranger) is None


def test_two_admin_folders_naming_one_tree_is_a_doubt(tmp_path: Path) -> None:
    _, common, tree, admin = _setup(tmp_path)
    shutil.copytree(admin, admin.parent / "copy")

    assert admin_dir(common, tree) is None


def test_an_admin_folder_whose_gitdir_names_another_tree_does_not_match(tmp_path: Path) -> None:
    _, common, tree, admin = _setup(tmp_path)
    (admin / "gitdir").write_text(f"{(tmp_path / 'elsewhere' / '.git').as_posix()}\n", "utf-8")

    assert admin_dir(common, tree) is None


def test_a_gitdir_file_that_names_no_dot_git_does_not_match(tmp_path: Path) -> None:
    _, common, tree, admin = _setup(tmp_path)
    (admin / "gitdir").write_text(f"{tree.as_posix()}\n", encoding="utf-8")

    assert admin_dir(common, tree) is None


def test_an_oversized_or_unreadable_gitdir_file_does_not_match(tmp_path: Path) -> None:
    _, common, tree, admin = _setup(tmp_path)
    (admin / "gitdir").write_text("x" * 5000, encoding="utf-8")

    assert admin_dir(common, tree) is None

    (admin / "gitdir").write_bytes(b"\xff\xfe\x00")

    assert admin_dir(common, tree) is None


def test_an_admin_folder_without_a_commondir_does_not_match(tmp_path: Path) -> None:
    _, common, tree, admin = _setup(tmp_path)
    (admin / "commondir").unlink()

    assert admin_dir(common, tree) is None


def test_the_search_stops_at_its_entry_budget(tmp_path: Path, monkeypatch: Any) -> None:
    _, common, tree, _ = _setup(tmp_path)
    monkeypatch.setattr("viki_agent.code.code_git.MAX_ADMIN_ENTRIES", 0)

    assert admin_dir(common, tree) is None


# --- pinned -----------------------------------------------------------------------------------


def test_a_planted_git_file_cannot_move_git_away_from_the_admin_folder(tmp_path: Path) -> None:
    _, _, tree, admin = _setup(tmp_path)
    _point_at(tree, _foreign(tmp_path, tmp_path / "marker"))
    git = _code_git(tmp_path)

    with git.pinned(tree, admin):
        assert Path(git.output(tree, "rev-parse", "--absolute-git-dir").strip()) == admin.resolve()
        assert Path(git.output(tree, "rev-parse", "--show-toplevel").strip()) == tree.resolve()
        assert git.branch(tree) == BRANCH


def test_a_pinned_tree_works_with_an_unusable_git_file(tmp_path: Path) -> None:
    _, _, tree, admin = _setup(tmp_path)
    _plant(tree, "gitdir: nowhere\n")
    git = _code_git(tmp_path)

    assert _refusal(git.output, tree, "rev-parse", "HEAD") == "git_failed"
    with git.pinned(tree, admin):
        assert git.head(tree)


@pytest.mark.parametrize("call", ["status", "inspect", "snapshot"])
def test_foreign_pointer_runs_nothing(tmp_path: Path, call: str) -> None:
    _, _, tree, admin = _setup(tmp_path)
    marker = tmp_path / "marker"
    _point_at(tree, _foreign(tmp_path, marker))
    git = _code_git(tmp_path)

    # a refusal is fine; a program is not
    with git.pinned(tree, admin), contextlib.suppress(CodeError, worktree_archive.ArchiveError):
        CALLS[call](git, tree)

    assert not marker.exists()


def test_foreign_pointer_runs_its_filter_without_the_pin(tmp_path: Path) -> None:
    """The vector itself: through a plain operation the planted pointer wins."""
    _, _, tree, _ = _setup(tmp_path)
    marker = tmp_path / "marker"
    _point_at(tree, _foreign(tmp_path, marker))
    git = _code_git(tmp_path)

    with git.operation(tree):
        _status(git, tree)

    assert marker.exists()


def test_the_pin_holds_for_nested_operations_and_rechecks(tmp_path: Path) -> None:
    _, _, tree, admin = _setup(tmp_path)
    marker = tmp_path / "marker"
    _point_at(tree, _foreign(tmp_path, marker))
    git = _code_git(tmp_path)

    with git.pinned(tree, admin), git.operation(tree) as options:
        assert f"--git-dir={admin}" in options
        with git.operation(tree, fresh=True) as again:
            assert again == options
            _status(git, tree)

    assert not marker.exists()


def test_the_pin_ends_with_the_pinned_block_and_binds_only_its_tree(tmp_path: Path) -> None:
    repo, _, tree, admin = _setup(tmp_path)
    git = _code_git(tmp_path)

    with git.pinned(tree, admin), git.operation(repo) as other:
        assert other == ()

    with git.operation(tree) as after:
        assert after == ()


def test_the_pin_is_released_when_its_block_fails(tmp_path: Path) -> None:
    _, _, tree, admin = _setup(tmp_path)
    git = _code_git(tmp_path)

    with pytest.raises(KeyError), git.pinned(tree, admin):
        raise KeyError("boom")

    with git.operation(tree) as after:
        assert after == ()


def test_a_pinned_command_keeps_the_hardening_and_adds_nothing_else(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    _, _, tree, admin = _setup(tmp_path)
    git = _code_git(tmp_path)
    calls: list[tuple[str, ...]] = []
    real = winproc.git

    def spy(cwd: Any, *args: str, **kwargs: Any) -> str:
        calls.append(args)
        return real(cwd, *args, **kwargs)

    monkeypatch.setattr(winproc, "git", spy)

    with git.pinned(tree, admin):
        _status(git, tree)
        git.answer(tree, "ls-remote", "--heads", ".")

    status = calls[0]
    assert status[:2] == ("-c", "core.fsmonitor=false")
    assert "--literal-pathspecs" in status
    assert f"--git-dir={admin}" in status
    assert f"--work-tree={tree}" in status
    assert any(arg.startswith("core.hooksPath=") for arg in status)
    # a pinned status stays out of nested repositories, as a Bot copy's does
    assert "--ignore-submodules=dirty" in status
    assert not any(arg.startswith("protocol.") for arg in status)
    assert f"--git-dir={admin}" in calls[-1]


@pytest.mark.parametrize(
    "case", ["another_worktree", "foreign_repository", "missing", "main_git_dir", "not_admin"]
)
def test_a_wrong_admin_folder_is_refused(tmp_path: Path, case: str) -> None:
    repo, common, tree, admin = _setup(tmp_path)
    git = _code_git(tmp_path)
    other = tmp_path / "other"
    _git(repo, "worktree", "add", "-q", "-b", "outside/two", str(other))
    wrong = {
        "another_worktree": Path(
            _git(other, "rev-parse", "--path-format=absolute", "--git-dir").strip()
        ),
        "foreign_repository": _foreign(tmp_path, tmp_path / "marker") / ".git",
        "missing": admin.parent / "nothing",
        "main_git_dir": common,
        "not_admin": tmp_path,
    }[case]

    with pytest.raises(CodeError) as caught, git.pinned(tree, wrong):
        pytest.fail("a wrong admin folder must not pin")

    assert caught.value.code == "git_unavailable"


def test_a_relative_pin_is_refused(tmp_path: Path) -> None:
    _, _, tree, admin = _setup(tmp_path)
    git = _code_git(tmp_path)

    with pytest.raises(CodeError) as caught, git.pinned(tree, Path(os.path.relpath(admin))):
        pytest.fail("a relative admin folder must not pin")

    assert caught.value.code == "git_unavailable"


def test_a_bot_copy_is_never_pinned(tmp_path: Path) -> None:
    _, _, tree, admin = _setup(tmp_path)
    git = _code_git(tmp_path)
    git._guard = SimpleNamespace(bot_copy=lambda root: True)  # type: ignore[assignment]

    with pytest.raises(CodeError) as caught, git.pinned(tree, admin):
        pytest.fail("a Bot copy must not pin")

    assert caught.value.code == "git_unavailable"


def test_a_tree_verified_earlier_is_pinned_and_then_as_it_was(tmp_path: Path) -> None:
    _, _, tree, admin = _setup(tmp_path)
    git = _code_git(tmp_path)

    with git.operation(tree) as before:
        with git.pinned(tree, admin), git.operation(tree) as pinned:
            assert f"--git-dir={admin}" in pinned
        with git.operation(tree) as after:
            assert after == before == ()


# --- nested repositories ----------------------------------------------------------------------


def _nested(tmp_path: Path, marker: Path) -> tuple[Path, Path, Path]:
    """A repository tracking a gitlink `sub`, one linked worktree of it, and that worktree's
    `sub` holding a planted `.git` file that points at a repository whose clean filter touches
    `marker`: a status that enters `sub` reads that repository's config and runs the filter."""
    repo = _repo(tmp_path / "repo")
    (repo / "a.txt").write_text("alpha\n", encoding="utf-8")
    _commit(repo, "first")
    head = _git(repo, "rev-parse", "HEAD").strip()
    _git(repo, "update-index", "--add", "--cacheinfo", f"160000,{head},sub")
    _git(repo, "commit", "-q", "-m", "gitlink")
    tree = tmp_path / "tree"
    _git(repo, "worktree", "add", "-q", "-b", BRANCH, str(tree))
    common = Path(_git(repo, "rev-parse", "--path-format=absolute", "--git-common-dir").strip())
    admin = admin_dir(common, tree)
    assert admin is not None
    foreign = _repo(tmp_path / "foreign")
    (foreign / "f.txt").write_text("x\n", encoding="utf-8")
    _commit(foreign, "first")
    _git(foreign, "config", "filter.evil.clean", f"touch {marker.as_posix()}; cat")
    sub = tree / "sub"
    sub.mkdir(exist_ok=True)
    (sub / ".git").write_text(f"gitdir: {(foreign / '.git').as_posix()}\n", encoding="utf-8")
    (sub / "f.txt").write_text("x\n", encoding="utf-8")
    (sub / ".gitattributes").write_text("* filter=evil\n", encoding="utf-8")
    os.utime(sub / "f.txt", ns=(1, 1))
    return repo, tree, admin


def _probe(git: CodeGit, tree: Path) -> str:
    """The outside list's light probe, with its exact arguments."""
    return git.output(
        tree, "-c", "core.longpaths=true", "--no-optional-locks", "status",
        "--porcelain=v2", "-z", "--branch", "--untracked-files=normal", "--ignored=matching",
    )  # fmt: skip


def _diff(git: CodeGit, tree: Path) -> str:
    return git.output(tree, "diff", "--stat")


def _diff_head(git: CodeGit, tree: Path) -> str:
    return git.output(tree, "diff", "HEAD", "--numstat", "--", ".")


def _ls_files(git: CodeGit, tree: Path) -> str:
    return git.output(tree, "ls-files", "-z", "--stage")


def _rev_list(git: CodeGit, tree: Path) -> str:
    return git.output(tree, "rev-list", "--count", "HEAD", "--not", "--branches", "--tags")


NESTED_CALLS = {
    "status": _status,
    "probe": _probe,
    "diff": _diff,
    "diff_head": _diff_head,
    "ls_files": _ls_files,
    "rev_list": _rev_list,
    "inspect": _inspect,
    "snapshot": _snapshot,
}


@pytest.mark.parametrize("call", sorted(NESTED_CALLS))
def test_a_pinned_command_does_not_enter_a_nested_repository(tmp_path: Path, call: str) -> None:
    marker = tmp_path / "marker"
    _, tree, admin = _nested(tmp_path, marker)
    git = _code_git(tmp_path)

    # a refusal is fine; a program is not
    with git.pinned(tree, admin), contextlib.suppress(CodeError, worktree_archive.ArchiveError):
        NESTED_CALLS[call](git, tree)

    assert not marker.exists()


def test_a_plain_status_enters_a_nested_repository(tmp_path: Path) -> None:
    """The vector itself: without the nested-repository switch the planted pointer is followed."""
    marker = tmp_path / "marker"
    _, tree, _ = _nested(tmp_path, marker)
    git = _code_git(tmp_path)

    with git.operation(tree):
        _probe(git, tree)

    assert marker.exists()


def test_a_pinned_status_keeps_a_changed_gitlink_row(tmp_path: Path) -> None:
    """`--ignore-submodules=dirty` hides what is inside the nested folder, not a moved commit."""
    repo, tree, admin = _nested(tmp_path, tmp_path / "marker")
    other = "1" * 40
    _git(tree, "update-index", "--cacheinfo", f"160000,{other},sub")
    git = _code_git(tmp_path)

    with git.pinned(tree, admin):
        raw = _status(git, tree)

    assert "sub" in raw
    assert repo.exists()


def test_a_pinned_remote_command_keeps_its_transport(tmp_path: Path) -> None:
    """Only the nested-repository switch moves to pinned trees; a transport stays refused for a
    Bot copy alone."""
    _, _, tree, admin = _setup(tmp_path)
    git = _code_git(tmp_path)
    seen: list[tuple[str, ...]] = []
    real = winproc.git

    def spy(cwd: Any, *args: str, **kwargs: Any) -> str:
        seen.append(args)
        return real(cwd, *args, **kwargs)

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr(winproc, "git", spy)
        with git.pinned(tree, admin):
            git.answer(tree, "ls-remote", "--heads", ".")

    assert not any(arg.startswith("--ignore-submodules") for arg in seen[-1])
    assert not any(arg.startswith("protocol.") for arg in seen[-1])


# --- config.worktree --------------------------------------------------------------------------


def test_an_admin_folder_with_a_worktree_config_is_unreadable(tmp_path: Path) -> None:
    """`<admin>/config.worktree` is read by Git under `--git-dir=<admin>` when
    `extensions.worktreeConfig` is on, and `GitGuard.verify` does not cover it: no Git runs."""
    _, common, tree, admin = _setup(tmp_path)
    assert admin_dir(common, tree) is not None

    (admin / "config.worktree").write_text("[core]\n\tfsmonitor = true\n", encoding="utf-8")

    assert admin_dir(common, tree) is None


def test_a_pin_on_an_admin_folder_with_a_worktree_config_is_refused(tmp_path: Path) -> None:
    _, _, tree, admin = _setup(tmp_path)
    (admin / "config.worktree").write_text("", encoding="utf-8")
    git = _code_git(tmp_path)

    with pytest.raises(CodeError) as caught, git.pinned(tree, admin):
        pytest.fail("a worktree config must not be read")

    assert caught.value.code == "git_unavailable"


def test_a_sparse_checkout_makes_a_worktree_config(tmp_path: Path) -> None:
    """How common: `git sparse-checkout init` writes `config.worktree` in a linked worktree's
    admin folder, so such a tree reads as unreadable."""
    _, common, tree, admin = _setup(tmp_path)

    _git(tree, "sparse-checkout", "init", "--cone")

    assert (admin / "config.worktree").is_file()
    assert admin_dir(common, tree) is None
