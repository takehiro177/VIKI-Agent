"""Git health of a code folder's worktrees, against real repositories (a bare repository in
`tmp_path` as the remote, no network): the base, the row facts, the operation, the budget and the
read-only promise."""

from __future__ import annotations

import os
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from tests.workspace_code.test_code_checkout import STAMP, Rig, _head, _rig
from tests.workspace_code.test_code_git import _commit, _git, needs_git
from viki_agent import winproc
from viki_agent.code import code_health
from viki_agent.code.code_checkout import operation
from viki_agent.code.code_files import CodeError, CodeFiles
from viki_agent.code.code_git import CodeGit, _subcommand_at
from viki_agent.code.code_health import CodeHealth, counted_base, sync_base

READ_ONLY = {"rev-parse", "status", "rev-list", "config", "remote", "symbolic-ref"}
NO_REMOTE = {
    "name": None,
    "state": "none",
    "ahead": None,
    "behind": None,
    "compare_url": None,
}


@pytest.fixture(autouse=True)
def _empty_git_environment(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """No developer `GIT_*` variable (each turns the gate into `git_unavailable`), and an empty
    home, so the user's global Git config is not read."""
    for name in list(os.environ):
        if name.upper().startswith("GIT_"):
            monkeypatch.delenv(name)
    home = tmp_path / "git-home"
    home.mkdir()
    for name in ("HOME", "USERPROFILE", "XDG_CONFIG_HOME"):
        monkeypatch.setenv(name, str(home))


def _wid(number: int) -> str:
    return f"00000000-0000-4000-8000-{number:012d}"


def _insert(rig: Rig, path: Path, number: int, *, branch: str, state: str = "ready") -> str:
    worktree_id = _wid(number)
    rig.store.insert_worktree(
        {
            "worktree_id": worktree_id,
            "workspace_id": rig.workspace_id,
            "path": str(path),
            "branch": branch,
            "base_oid": "a" * 40,
            "state": "creating",
            "created_at": STAMP,
            "updated_at": STAMP,
        },
        limit=32,
    )
    if state != "creating":
        rig.store.update_worktree_state(worktree_id, "creating", state, STAMP)
    return worktree_id


def _add(rig: Rig, name: str, number: int = 1) -> tuple[str, Path]:
    """A real `git worktree add` of the folder's HEAD on branch `viki/<name>`, and its row."""
    path = rig.short / name
    branch = f"viki/{name}"
    _git(rig.folder, "worktree", "add", "-q", "-b", branch, str(path), "HEAD")
    return _insert(rig, path, number, branch=branch), path


def _fake_rows(rig: Rig, count: int) -> list[str]:
    return [
        _insert(rig, rig.short / f"fake{number}", 100 + number, branch=f"viki/fake{number}")
        for number in range(count)
    ]


def _fails(cwd: Path, *args: str) -> None:
    done = winproc.run(["git", *args], cwd=cwd)
    assert done.returncode != 0, done.stdout


def _write(root: Path, name: str, text: str) -> None:
    (root / name).write_text(text, encoding="utf-8")


def _bare(rig: Rig) -> Path:
    """A bare `origin` holding the folder's `main`; the push also writes `refs/remotes/origin`."""
    bare = rig.short / "bare.git"
    bare.mkdir()
    _git(bare, "init", "-q", "--bare", "-b", "main")
    _git(rig.folder, "remote", "add", "origin", str(bare))
    _git(rig.folder, "push", "-q", "origin", "main")
    return bare


def _advance(rig: Rig, bare: Path, branch: str, name: str) -> str:
    """Someone else's commit on `branch` at the remote, then the folder fetches it."""
    clone = rig.short / f"clone-{name}"
    _git(rig.short, "clone", "-q", str(bare), str(clone))
    _git(clone, "config", "user.email", "t@example.com")
    _git(clone, "config", "user.name", "t")
    _git(clone, "config", "commit.gpgsign", "false")
    if branch != "main":
        _git(clone, "checkout", "-q", "-B", branch, f"origin/{branch}")
    _write(clone, f"{name}.txt", name)
    _commit(clone, name)
    _git(clone, "push", "-q", "origin", f"HEAD:refs/heads/{branch}")
    _git(rig.folder, "fetch", "-q", "origin")
    return _head(clone)


def _read(rig: Rig, worktree_id: str | None = None, **options: Any) -> dict[str, Any]:
    return CodeHealth(rig.store, rig.git).read(rig.workspace_id, worktree_id, **options)


def _rows(found: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {row["worktree_id"]: row for row in found["worktrees"]}


def _spy(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str | None, tuple[str, ...]]]:
    """Every Git process: the row it ran for (None outside a row), and its argv."""
    calls: list[tuple[str | None, tuple[str, ...]]] = []
    here = threading.local()
    real_row = code_health._row
    real_git = winproc.git

    def row(
        git: CodeGit,
        store: Any,
        base: Any,
        base_oid: str | None,
        workspace_id: str,
        folder: Path,
        wid: str,
    ) -> Any:
        here.row = wid
        try:
            return real_row(git, store, base, base_oid, workspace_id, folder, wid)
        finally:
            here.row = None

    def git(cwd: Any, *args: str, timeout: float = 15.0) -> str:
        calls.append((getattr(here, "row", None), args))
        return real_git(cwd, *args, timeout=timeout)

    monkeypatch.setattr(code_health, "_row", row)
    monkeypatch.setattr(winproc, "git", git)
    return calls


@needs_git
def test_the_base_is_the_remote_copy_of_the_main_branch_when_the_remote_is_ready(
    tmp_path: Path,
) -> None:
    rig = _rig(tmp_path)
    _bare(rig)
    base = sync_base(rig.git, rig.folder)
    assert base == code_health.Base("main", "origin", _head(rig.folder))
    assert base is not None
    assert base.as_json() == {"name": "origin/main", "oid": _head(rig.folder), "remote": "origin"}
    assert base.ref == "refs/remotes/origin/main"


@needs_git
def test_a_remote_never_fetched_is_a_base_without_an_oid(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    _git(rig.folder, "remote", "add", "origin", str(rig.short / "nowhere.git"))
    base = sync_base(rig.git, rig.folder)
    assert base is not None
    assert base.as_json() == {"name": "origin/main", "oid": None, "remote": "origin"}


@needs_git
def test_the_base_is_the_local_branch_without_a_ready_remote(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    head = _head(rig.folder)
    base = sync_base(rig.git, rig.folder)
    assert base is not None
    assert base.as_json() == {"name": "main", "oid": head, "remote": None}
    assert base.ref == "refs/heads/main"
    # A remote that is not ready (a push URL that differs) is no base either.
    _bare(rig)
    _git(rig.folder, "config", "remote.origin.pushurl", str(rig.short / "other.git"))
    again = sync_base(rig.git, rig.folder)
    assert again is not None and again.as_json() == base.as_json()


@needs_git
def test_a_detached_main_checkout_has_no_base(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    _git(rig.folder, "switch", "-q", "--detach")
    assert sync_base(rig.git, rig.folder) is None


@needs_git
def test_a_branch_viki_cannot_name_has_no_base(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    _git(rig.folder, "switch", "-q", "-c", "a+b")
    assert sync_base(rig.git, rig.folder) is None


@needs_git
def test_a_clean_row_and_the_main_checkout(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree_id, path = _add(rig, "a")
    head = _head(path)
    assert _read(rig) == {
        "workspace_id": rig.workspace_id,
        "base": {"name": "main", "oid": head, "remote": None},
        "main": {"branch": "main", "changes": 0, "truncated": False},
        "worktrees": [
            {
                "worktree_id": worktree_id,
                "branch": "viki/a",
                "head_oid": head,
                "changes": 0,
                "truncated": False,
                "conflicts": 0,
                "operation": None,
                "base_ahead": 0,
                "base_behind": 0,
                "remote": NO_REMOTE,
            }
        ],
    }


@needs_git
def test_a_dirty_row_counts_changed_and_untracked_files(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree_id, path = _add(rig, "a")
    _write(path, "a.txt", "changed\n")
    _write(path, "new.txt", "new\n")
    _write(rig.folder, "stray.txt", "stray\n")
    found = _read(rig)
    row = _rows(found)[worktree_id]
    assert (row["changes"], row["truncated"], row["conflicts"]) == (2, False, 0)
    assert found["main"] == {"branch": "main", "changes": 1, "truncated": False}


@needs_git
def test_changes_are_capped_at_the_most_a_status_lists(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    worktree_id, path = _add(rig, "a")
    for name in ("x", "y", "z"):
        _write(path, f"{name}.txt", name)
    monkeypatch.setattr(code_health, "MAX_CHANGES", 2)
    row = _rows(_read(rig))[worktree_id]
    assert (row["changes"], row["truncated"]) == (2, True)


@needs_git
def test_ahead_and_behind_the_local_base(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree_id, path = _add(rig, "a")
    _write(path, "one.txt", "1")
    _commit(path, "one")
    _write(path, "two.txt", "2")
    _commit(path, "two")
    _write(rig.folder, "main.txt", "m")
    _commit(rig.folder, "on main")
    row = _rows(_read(rig))[worktree_id]
    assert (row["base_ahead"], row["base_behind"]) == (2, 1)
    assert row["head_oid"] == _head(path)


@needs_git
def test_ahead_and_behind_the_remote_base(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    bare = _bare(rig)
    worktree_id, path = _add(rig, "a")
    _write(path, "one.txt", "1")
    _commit(path, "one")
    new = _advance(rig, bare, "main", "up")
    found = _read(rig)
    assert found["base"] == {"name": "origin/main", "oid": new, "remote": "origin"}
    row = _rows(found)[worktree_id]
    assert (row["base_ahead"], row["base_behind"]) == (1, 1)


@needs_git
def test_a_base_with_no_copy_from_the_remote_counts_against_the_local_branch(
    tmp_path: Path,
) -> None:
    rig = _rig(tmp_path)
    _bare(rig)
    _git(rig.folder, "switch", "-q", "-c", "feature")  # never pushed
    worktree_id, path = _add(rig, "a")
    _git(path, "push", "-q", "origin", "viki/a")
    _write(path, "one.txt", "1")
    _commit(path, "one")
    _write(path, "two.txt", "2")
    _commit(path, "two")
    _write(rig.folder, "feature.txt", "f")
    _commit(rig.folder, "on feature")
    _git(rig.folder, "remote", "set-url", "origin", "https://github.com/octo/repo.git")
    found = _read(rig)
    row = _rows(found)[worktree_id]
    assert (row["base_ahead"], row["base_behind"]) == (2, 1)
    # The base still says the remote's copy is not here, and GitHub has nothing to compare with.
    assert found["base"] == {"name": "origin/feature", "oid": None, "remote": "origin"}
    assert (row["remote"]["ahead"], row["remote"]["compare_url"]) == (2, None)


@needs_git
def test_a_base_with_no_commit_anywhere_gives_null_counts(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree_id, _ = _add(rig, "a")
    _git(rig.folder, "remote", "add", "origin", str(rig.short / "nowhere.git"))
    _git(rig.folder, "switch", "-q", "--orphan", "empty")
    row = _rows(_read(rig))[worktree_id]
    assert (row["base_ahead"], row["base_behind"]) == (None, None)


@needs_git
def test_only_a_missing_remote_copy_is_counted_against_the_local_branch(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    _bare(rig)
    pushed = sync_base(rig.git, rig.folder)
    _write(rig.folder, "later.txt", "l")
    _commit(rig.folder, "not pushed")
    assert pushed is not None and counted_base(rig.git, rig.folder, pushed) is pushed
    assert counted_base(rig.git, rig.folder, None) is None


@needs_git
def test_a_local_only_base_has_a_compare_url_once_its_copy_on_the_branchs_remote_is_here(
    tmp_path: Path,
) -> None:
    rig = _rig(tmp_path)
    _bare(rig)
    worktree_id, _ = _add(rig, "a")
    _git(rig.folder, "remote", "set-url", "origin", "https://github.com/octo/repo.git")
    _git(rig.folder, "config", "branch.main.remote", ".")  # as `git switch -c` may leave it
    found = _read(rig)
    assert found["base"]["remote"] is None
    page = "https://github.com/octo/repo/compare/main...viki/a?quick_pull=1"
    assert _rows(found)[worktree_id]["remote"]["compare_url"] == page
    _git(rig.folder, "update-ref", "-d", "refs/remotes/origin/main")
    assert _rows(_read(rig))[worktree_id]["remote"]["compare_url"] is None


@needs_git
def test_a_detached_main_checkout_gives_no_base_and_null_counts(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree_id, _ = _add(rig, "a")
    _git(rig.folder, "switch", "-q", "--detach")
    found = _read(rig)
    row = _rows(found)[worktree_id]
    assert found["base"] is None and found["main"]["branch"] is None
    assert (row["base_ahead"], row["base_behind"]) == (None, None)


@needs_git
def test_a_never_pushed_branch_is_ready_with_null_counts(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    _bare(rig)
    worktree_id, _ = _add(rig, "a")
    remote = _rows(_read(rig))[worktree_id]["remote"]
    assert remote == {
        "name": "origin",
        "state": "ready",
        "ahead": None,
        "behind": None,
        "compare_url": None,
    }


@needs_git
def test_a_pushed_branch_counts_against_its_own_remote_copy(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    bare = _bare(rig)
    worktree_id, path = _add(rig, "a")
    _git(path, "push", "-q", "origin", "viki/a")
    _write(path, "one.txt", "1")
    _commit(path, "one")
    _advance(rig, bare, "viki/a", "up1")
    _advance(rig, bare, "viki/a", "up2")
    remote = _rows(_read(rig))[worktree_id]["remote"]
    assert remote == {
        "name": "origin",
        "state": "ready",
        "ahead": 1,
        "behind": 2,
        "compare_url": None,
    }


@needs_git
def test_an_unsupported_remote_has_its_name_and_null_counts(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    _bare(rig)
    worktree_id, _ = _add(rig, "a")
    _git(rig.folder, "config", "remote.origin.pushurl", str(rig.short / "other.git"))
    remote = _rows(_read(rig))[worktree_id]["remote"]
    assert remote == {
        "name": "origin",
        "state": "unsupported",
        "ahead": None,
        "behind": None,
        "compare_url": None,
    }


@needs_git
def test_a_detached_row_has_no_branch_and_no_remote(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    _bare(rig)
    worktree_id, path = _add(rig, "a")
    _git(path, "switch", "-q", "--detach")
    row = _rows(_read(rig))[worktree_id]
    assert row["branch"] is None and row["remote"] == NO_REMOTE
    assert (row["base_ahead"], row["base_behind"]) == (0, 0)


def _conflict(rig: Rig, path: Path) -> None:
    _write(path, "a.txt", "worktree\n")
    _commit(path, "in the worktree")
    _write(rig.folder, "a.txt", "main\n")
    _commit(rig.folder, "on main")


@needs_git
def test_a_stopped_merge_has_conflicts_and_an_operation(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree_id, path = _add(rig, "a")
    _conflict(rig, path)
    _fails(path, "merge", "--no-edit", "main")
    row = _rows(_read(rig))[worktree_id]
    assert (row["operation"], row["conflicts"], row["changes"]) == ("merge", 1, 1)
    assert operation(rig.git, path) == "merge"


@needs_git
def test_a_stopped_rebase_is_a_rebase(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree_id, path = _add(rig, "a")
    _conflict(rig, path)
    _fails(path, "rebase", "main")
    row = _rows(_read(rig))[worktree_id]
    assert (row["operation"], row["conflicts"]) == ("rebase", 1)


@needs_git
def test_operation_names_the_cherry_pick_and_none_when_idle(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    _, path = _add(rig, "a")
    assert operation(rig.git, path) is None
    _git(path, "switch", "-q", "-c", "side")
    _write(path, "a.txt", "side\n")
    _commit(path, "on side")
    picked = _head(path)
    _git(path, "switch", "-q", "viki/a")
    _write(path, "a.txt", "worktree\n")
    _commit(path, "in the worktree")
    _fails(path, "cherry-pick", picked)
    assert operation(rig.git, path) == "cherry_pick"


@needs_git
def test_a_bot_copy_row_reads_with_its_hooks_off(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    rig.git = CodeGit(
        rig.workspaces,
        CodeFiles(rig.workspaces),
        git_available=lambda: True,
        bot_code_store=rig.store,
    )
    worktree_id, path = _add(rig, "a")
    monkeypatch.setattr(
        rig.store, "copy_states", lambda ids: {i: {} for i in ids if i == worktree_id}
    )
    _write(path, "new.txt", "n")
    calls = _spy(monkeypatch)
    row = _rows(_read(rig))[worktree_id]
    assert (row["changes"], row["operation"], row["remote"]) == (1, None, NO_REMOTE)
    assert any(any(a.startswith("core.hooksPath=") for a in args) for _, args in calls)
    assert sum(1 for who, _ in calls if who == worktree_id) <= 14


@needs_git
def test_a_main_checkout_on_a_branch_viki_cannot_name_still_reads_its_rows(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree_id, _ = _add(rig, "a")
    _write(rig.folder, "dirty.txt", "x")
    _git(rig.folder, "switch", "-q", "-c", "a+b")
    found = _read(rig)
    assert found["base"] is None
    assert found["main"] == {"branch": None, "changes": 1, "truncated": False}
    assert list(_rows(found)) == [worktree_id]
    assert "error" not in found["worktrees"][0]


@needs_git
def test_a_ready_github_remote_has_a_compare_url_and_a_baseless_row_has_none(
    tmp_path: Path,
) -> None:
    rig = _rig(tmp_path)
    _bare(rig)
    worktree_id, _ = _add(rig, "a")
    _git(rig.folder, "remote", "set-url", "origin", "https://github.com/octo/repo.git")
    remote = _rows(_read(rig))[worktree_id]["remote"]
    assert (
        remote["compare_url"] == "https://github.com/octo/repo/compare/main...viki/a?quick_pull=1"
    )
    _git(rig.folder, "switch", "-q", "--detach")
    assert _rows(_read(rig))[worktree_id]["remote"]["compare_url"] is None


@needs_git
@pytest.mark.parametrize(
    "failure", [CodeError("git_failed"), ValueError("bad"), OSError("gone")], ids=repr
)
def test_a_main_status_failure_is_no_main_block_and_the_rows_still_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, failure: Exception
) -> None:
    rig = _rig(tmp_path)
    worktree_id, _ = _add(rig, "a")

    def fail(git: CodeGit, folder: Path) -> Any:
        raise failure

    monkeypatch.setattr(code_health, "_main", fail)
    found = _read(rig)
    assert found["main"] is None
    assert list(_rows(found)) == [worktree_id]
    assert "error" not in found["worktrees"][0]


@needs_git
def test_a_changed_git_setting_in_the_main_status_still_raises(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    _add(rig, "a")

    def fail(git: CodeGit, folder: Path) -> Any:
        raise CodeError("git_settings_changed")

    monkeypatch.setattr(code_health, "_main", fail)
    with pytest.raises(CodeError) as raised:
        _read(rig)
    assert raised.value.code == "git_settings_changed"


@needs_git
def test_a_ready_row_stays_in_health_under_32_newer_rows_elsewhere(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree_id, _ = _add(rig, "a")
    other = "11111111-1111-4111-8111-111111111111"
    for number in range(32):
        rig.store.insert_worktree(
            {
                "worktree_id": f"00000000-0000-4000-7000-{number:012d}",
                "workspace_id": other,
                "path": str(rig.short / f"other{number}"),
                "branch": f"viki/o{number}",
                "base_oid": "a" * 40,
                "state": "creating",
                "created_at": "2026-10-05T00:00:00.000Z",
                "updated_at": "2026-10-05T00:00:00.000Z",
            },
            limit=1 << 31,
        )
    assert list(_rows(_read(rig))) == [worktree_id]


@needs_git
def test_one_worktree_read_has_no_main_block(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree_id, path = _add(rig, "a")
    _add(rig, "b", 2)
    found = _read(rig, worktree_id)
    assert found["main"] is None
    assert [row["worktree_id"] for row in found["worktrees"]] == [worktree_id]
    assert found["worktrees"][0]["head_oid"] == _head(path)


@needs_git
def test_only_ready_rows_of_this_folder_are_listed(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    ready, _ = _add(rig, "a")
    kept = rig.short / "k"
    _git(rig.folder, "worktree", "add", "-q", "-b", "viki/k", str(kept), "HEAD")
    _insert(rig, kept, 2, branch="viki/k", state="kept")
    assert list(_rows(_read(rig))) == [ready]


@needs_git
def test_an_unknown_worktree_or_another_folders_row_is_refused(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    with pytest.raises(CodeError) as refused:
        _read(rig, _wid(9))
    assert refused.value.code == "unknown_worktree"


@needs_git
def test_an_untrusted_folder_is_refused_before_any_git(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path, trust=False)
    calls = _spy(monkeypatch)
    with pytest.raises(CodeError) as refused:
        _read(rig)
    assert refused.value.code == "trust_required" and calls == []


@needs_git
def test_a_failing_row_answers_its_code_and_the_rest_go_on(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    good, _ = _add(rig, "a")
    gone = _insert(rig, rig.short / "gone", 2, branch="viki/gone")
    elsewhere = rig.short / "else"
    _git(rig.short, "init", "-q", "-b", "main", str(elsewhere))
    moved = _insert(rig, elsewhere, 3, branch="viki/else")
    rows = _rows(_read(rig))
    assert rows[gone] == {"worktree_id": gone, "error": "worktree_not_ready"}
    assert rows[moved] == {"worktree_id": moved, "error": "worktree_moved"}
    assert rows[good]["branch"] == "viki/a" and "error" not in rows[good]


@needs_git
def test_a_row_whose_git_fails_answers_git_failed_and_others_go_on(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    good, _ = _add(rig, "a")
    bad, _ = _add(rig, "b", 2)
    real = code_health._status

    def status(git: CodeGit, root: Path) -> Any:
        if root.name == "b":
            raise ValueError("garbled")
        return real(git, root)

    monkeypatch.setattr(code_health, "_status", status)
    rows = _rows(_read(rig))
    assert rows[bad] == {"worktree_id": bad, "error": "git_failed"}
    assert "error" not in rows[good]


@needs_git
def test_a_row_costs_at_most_14_git_processes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    bare = _bare(rig)
    worktree_id, path = _add(rig, "a")
    _git(path, "push", "-q", "origin", "viki/a")
    _advance(rig, bare, "viki/a", "up")
    _write(path, "new.txt", "n")
    calls = _spy(monkeypatch)
    row = _rows(_read(rig))[worktree_id]
    assert row["remote"]["behind"] == 1  # the dearest row: every optional read ran
    ran = [args for who, args in calls if who == worktree_id]
    assert 0 < len(ran) <= 14


@needs_git
def test_a_read_runs_only_read_subcommands_and_asks_for_no_lease(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    bare = _bare(rig)
    worktree_id, path = _add(rig, "a")
    _git(path, "push", "-q", "origin", "viki/a")
    _conflict(rig, path)
    _fails(path, "merge", "--no-edit", "main")
    calls = _spy(monkeypatch)
    _read(rig)
    _advance(rig, bare, "main", "up")  # setup, after the read it does not belong to
    seen = {args[_subcommand_at(args)] for _, args in calls}
    assert seen <= READ_ONLY and {"status", "rev-list"} <= seen
    # No coordinator reaches the module: there is no lease to take.
    assert CodeHealth.__init__.__code__.co_varnames[:3] == ("self", "store", "git")
    assert "coordinator" not in CodeHealth.__init__.__code__.co_varnames


@needs_git
def test_at_most_4_rows_run_at_once(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    rig = _rig(tmp_path)
    ids = _fake_rows(rig, 9)
    lock = threading.Lock()
    live = {"now": 0, "peak": 0}

    def row(
        git: CodeGit,
        store: Any,
        base: Any,
        base_oid: str | None,
        workspace_id: str,
        folder: Path,
        wid: str,
    ) -> dict[str, Any]:
        with lock:
            live["now"] += 1
            live["peak"] = max(live["peak"], live["now"])
        time.sleep(0.05)
        with lock:
            live["now"] -= 1
        return {"worktree_id": wid}

    monkeypatch.setattr(code_health, "_row", row)
    found = _read(rig)
    assert sorted(_rows(found)) == sorted(ids)
    assert 2 <= live["peak"] <= 4


@needs_git
def test_rows_not_started_20_seconds_in_answer_skipped(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    _fake_rows(rig, 6)
    now = [0.0]
    started = threading.Barrier(4)
    rows = [0]

    def row(
        git: CodeGit,
        store: Any,
        base: Any,
        base_oid: str | None,
        workspace_id: str,
        folder: Path,
        wid: str,
    ) -> dict[str, Any]:
        rows[0] += 1
        started.wait(timeout=10)  # the first 4 are all running before any one finishes
        now[0] = 21.0
        return {"worktree_id": wid}

    monkeypatch.setattr(code_health, "_row", row)
    clock: Callable[[], float] = lambda: now[0]  # noqa: E731
    found = _read(rig, clock=clock)
    errors = [row.get("error") for row in found["worktrees"]]
    assert errors.count("skipped") == 2 and errors.count(None) == 4
    assert rows[0] == 4
