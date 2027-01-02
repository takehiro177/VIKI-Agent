"""Fetch the base, update a worktree from it or from its branch's own remote copy, and abort a
stopped merge, against real repositories (a bare repository in a short temp folder as the
remote, no network). Every write runs under the whole-root lease."""

from __future__ import annotations

import logging
import os
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest

import viki_agent.code.code_update as code_update
from tests.workspace_code.test_code_checkout import STAMP, Rig, _head, _rig
from tests.workspace_code.test_code_git import _commit, _git, needs_git
from tests.workspace_code.test_code_health import _add, _bare, _fails, _write
from tests.workspace_code.test_code_integration import _add_file, _tree, protected_moved_into
from viki_agent import winproc
from viki_agent.code.code_checkout import operation
from viki_agent.code.code_files import CodeError
from viki_agent.code.code_git import HARDENING, _subcommand_at
from viki_agent.code.code_update import CodeUpdate, FetchResult, Source, UpdateResult

SESSION = "33333333-3333-4333-8333-000000000001"
OTHER_SESSION = "33333333-3333-4333-8333-000000000002"
NO_GC = ("-c", "gc.auto=0", "-c", "maintenance.auto=false")
MERGE = (
    *("merge", "--ff", "--commit", "--no-squash"),
    *("--no-edit", "--no-autostash", "--no-overwrite-ignore"),
)
BANNED = {"stash", "reset", "checkout", "switch", "restore", "rebase", "gc", "clean", "push"}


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


def _service(rig: Rig, busy: Callable[[str], bool] = lambda _session: False) -> CodeUpdate:
    return CodeUpdate(rig.git, rig.store, rig.coordinator, rig.resolver, busy=busy)


def _admission(rig: Rig) -> tuple[int, str]:
    workspace = rig.workspaces.get(rig.workspace_id, kind="code")
    return workspace.policy_revision, workspace.root.physical_id


async def _fetch(rig: Rig, service: CodeUpdate | None = None) -> FetchResult:
    return await (service or _service(rig)).fetch_base(rig.workspace_id, *_admission(rig))


async def _update(
    rig: Rig,
    worktree_id: str,
    path: Path,
    *,
    source: Source = "base",
    head: str | None = None,
    service: CodeUpdate | None = None,
    except_session: str | None = None,
) -> UpdateResult:
    return await (service or _service(rig)).update(
        worktree_id,
        *_admission(rig),
        head or _head(path),
        source,
        except_session=except_session,
    )


async def _abort(
    rig: Rig,
    worktree_id: str,
    path: Path,
    *,
    head: str | None = None,
    service: CodeUpdate | None = None,
    except_session: str | None = None,
) -> str:
    return await (service or _service(rig)).abort(
        worktree_id, *_admission(rig), head or _head(path), except_session=except_session
    )


async def _refused(awaitable: Any) -> str:
    with pytest.raises(CodeError) as refused:
        await awaitable
    return refused.value.code


def _upstream(
    rig: Rig,
    bare: Path,
    branch: str,
    name: str,
    *,
    file: str | None = None,
    text: str | None = None,
    fetch: bool = False,
) -> str:
    """Someone else's commit on `branch` at the remote; the folder fetches it only when told."""
    clone = rig.short / f"clone-{name}"
    _git(rig.short, "clone", "-q", str(bare), str(clone))
    _git(clone, "config", "user.email", "t@example.com")
    _git(clone, "config", "user.name", "t")
    _git(clone, "config", "commit.gpgsign", "false")
    if branch != "main":
        _git(clone, "checkout", "-q", "-B", branch, f"origin/{branch}")
    _write(clone, file or f"{name}.txt", text or f"{name}\n")
    _commit(clone, name)
    _git(clone, "push", "-q", "origin", f"HEAD:refs/heads/{branch}")
    if fetch:
        _git(rig.folder, "fetch", "-q", "origin")
    return _head(clone)


def _own_commit(path: Path, text: str = "worktree\n") -> str:
    _write(path, "a.txt", text)
    _commit(path, "in the worktree")
    return _head(path)


def _bind(rig: Rig, worktree_id: str, session: str = SESSION) -> None:
    rig.store.put_session_root(
        {
            "session_id": session,
            "workspace_id": rig.workspace_id,
            "worktree_id": worktree_id,
            "display_root": "<repo>",
            "created_at": STAMP,
        }
    )


def _hook(rig: Rig, name: str, body: str) -> None:
    """A hook of the folder's own, which its worktrees share."""
    hooks = rig.folder / ".git" / "hooks"
    hooks.mkdir(exist_ok=True)
    path = hooks / name
    path.write_text(f"#!/bin/sh\n{body}\n", encoding="utf-8", newline="\n")
    path.chmod(0o755)


def _admin(path: Path) -> Path:
    return Path(_git(path, "rev-parse", "--absolute-git-dir").strip())


def _bot_copy(rig: Rig, monkeypatch: pytest.MonkeyPatch, worktree_id: str) -> None:
    monkeypatch.setattr(
        rig.store, "copy_states", lambda ids: {i: {} for i in ids if i == worktree_id}
    )


@dataclass
class Spy:
    """Every Git process (where, argv, timeout, whether the lease was held) and every lease."""

    calls: list[tuple[Path, tuple[str, ...], float, bool]] = field(
        default_factory=list[tuple[Path, tuple[str, ...], float, bool]]
    )
    leases: int = 0
    held: bool = False

    def subcommands(self) -> list[str]:
        return [args[_subcommand_at(args)] for _, args, _, _ in self.calls]

    def find(self, subcommand: str) -> list[tuple[Path, tuple[str, ...], float, bool]]:
        return [call for call in self.calls if call[1][_subcommand_at(call[1])] == subcommand]


def _spy(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> Spy:
    spy = Spy()
    real_git = winproc.git
    real_lease = rig.coordinator.lease

    def git(cwd: Any, *args: str, timeout: float = 15.0, **kwargs: Any) -> str:
        spy.calls.append((Path(cwd), args, timeout, spy.held))
        return real_git(cwd, *args, timeout=timeout, **kwargs)

    @asynccontextmanager
    async def lease(*args: Any, **kwargs: Any) -> AsyncIterator[Any]:
        async with real_lease(*args, **kwargs) as value:
            spy.leases += 1
            spy.held = True
            try:
                yield value
            finally:
                spy.held = False

    monkeypatch.setattr(winproc, "git", git)
    monkeypatch.setattr(rig.coordinator, "lease", lease)
    return spy


def _pairs(args: tuple[str, ...]) -> set[tuple[str, str]]:
    return set(zip(args, args[1:], strict=False))


def _refspec(branch: str) -> str:
    """What a fetch of `branch` names: the one `+` allowed, into a remote-tracking copy."""
    return f"+refs/heads/{branch}:refs/remotes/origin/{branch}"


def _no_banned_git(spy: Spy) -> None:
    assert not BANNED & set(spy.subcommands()), spy.subcommands()
    for _, args, _, _ in spy.calls:
        assert not {"-f", "--no-verify", "--autostash"} & set(args), args
        forced = {arg for arg in args if arg.startswith(("--force", "+"))}
        if "fetch" in args:
            forced -= {_refspec("main"), _refspec("viki/a")}
        assert not forced, args


@needs_git
async def test_fetch_brings_the_one_base_ref_under_the_lease(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    bare = _bare(rig)
    new = _upstream(rig, bare, "main", "up")
    spy = _spy(rig, monkeypatch)

    found = await _fetch(rig)

    assert found == FetchResult("fetched", "origin/main", new)
    assert found.as_json() == {"outcome": "fetched", "base": "origin/main", "oid": new}
    fetches = spy.find("fetch")
    argv = (*HARDENING, *NO_GC, "fetch", "--no-tags", "--recurse-submodules=no", "origin")
    assert fetches == [(rig.folder, (*argv, _refspec("main")), 30.0, True)]
    assert spy.leases == 1
    assert _head(rig.folder) != new
    _no_banned_git(spy)


@needs_git
async def test_an_unreachable_remote_is_offline_with_the_last_copy(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    rig = _rig(tmp_path)
    _bare(rig)
    last = _head(rig.folder)
    missing = rig.short / "missing"
    _git(rig.folder, "remote", "set-url", "origin", str(missing))
    with caplog.at_level(logging.WARNING):
        assert await _fetch(rig) == FetchResult("offline", "origin/main", last)
    assert "git fetch failed (RuntimeError)" in caplog.text
    assert str(missing) not in caplog.text and "missing" not in caplog.text


@needs_git
async def test_a_remote_without_the_branch_is_local_with_the_checkouts_oid(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    bare = rig.short / "bare.git"
    bare.mkdir()
    _git(bare, "init", "-q", "--bare", "-b", "main")
    _git(rig.folder, "remote", "add", "origin", str(bare))
    spy = _spy(rig, monkeypatch)

    found = await _fetch(rig)

    assert found == FetchResult("local", "main", _head(rig.folder))
    assert found.as_json() == {"outcome": "local", "base": "main", "oid": _head(rig.folder)}
    asked = spy.find("ls-remote")
    assert [(args[-3:], timeout, held) for _, args, timeout, held in asked] == [
        (("--heads", "origin", "refs/heads/main"), 10.0, True)
    ]
    # Only the probe stops a credential helper from asking again: the fetch just ran one.
    assert ("-c", "credential.interactive=never") in _pairs(asked[0][1])
    assert all("credential.interactive=never" not in args for _, args, _, _ in spy.find("fetch"))
    assert spy.subcommands().index("ls-remote") > spy.subcommands().index("fetch")
    _no_banned_git(spy)


@needs_git
async def test_a_remote_with_only_other_branches_is_local(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    bare = rig.short / "bare.git"
    bare.mkdir()
    _git(bare, "init", "-q", "--bare", "-b", "main")
    _git(rig.folder, "remote", "add", "origin", str(bare))
    _git(rig.folder, "push", "-q", "origin", "main:refs/heads/other")
    assert await _fetch(rig) == FetchResult("local", "main", _head(rig.folder))


@needs_git
async def test_a_fetch_that_works_asks_the_remote_nothing_more(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    _bare(rig)
    spy = _spy(rig, monkeypatch)
    assert (await _fetch(rig)).outcome == "fetched"
    assert "ls-remote" not in spy.subcommands()


@needs_git
async def test_a_failed_fetch_from_a_remote_that_has_the_branch_stays_offline(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    _bare(rig)
    last = _head(rig.folder)
    real = rig.git.git

    def failing_fetch(root: Path, *args: str, timeout: float = 5.0, **kwargs: Any) -> str:
        if "fetch" in args:
            raise RuntimeError("git fetch failed")
        return real(root, *args, timeout=timeout, **kwargs)

    monkeypatch.setattr(rig.git, "git", failing_fetch)
    assert await _fetch(rig) == FetchResult("offline", "origin/main", last)


@needs_git
@pytest.mark.parametrize("failure", [RuntimeError("git ls-remote failed"), TimeoutError("x")])
async def test_an_ls_remote_that_fails_or_times_out_stays_offline(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, failure: Exception
) -> None:
    rig = _rig(tmp_path)
    bare = rig.short / "bare.git"
    bare.mkdir()
    _git(bare, "init", "-q", "--bare", "-b", "main")
    _git(rig.folder, "remote", "add", "origin", str(bare))
    real = rig.git.git

    def failing(root: Path, *args: str, timeout: float = 5.0, **kwargs: Any) -> str:
        if "ls-remote" in args:
            raise failure
        return real(root, *args, timeout=timeout, **kwargs)

    monkeypatch.setattr(rig.git, "git", failing)
    assert await _fetch(rig) == FetchResult("offline", "origin/main", None)


@needs_git
async def test_a_remote_never_fetched_is_offline_without_an_oid(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    _git(rig.folder, "remote", "add", "origin", str(rig.short / "nowhere.git"))
    found = await _fetch(rig)
    assert found == FetchResult("offline", "origin/main", None)
    assert found.as_json() == {"outcome": "offline", "base": "origin/main", "oid": None}


@needs_git
async def test_a_fetch_timeout_is_offline(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    rig = _rig(tmp_path)
    _bare(rig)
    last = _head(rig.folder)
    real = rig.git.git

    asked: list[tuple[str, ...]] = []

    def timing_out(root: Path, *args: str, timeout: float = 5.0, **kwargs: Any) -> str:
        asked.append(args)
        if "fetch" in args:
            raise TimeoutError("fetch")
        return real(root, *args, timeout=timeout, **kwargs)

    monkeypatch.setattr(rig.git, "git", timing_out)
    assert await _fetch(rig) == FetchResult("offline", "origin/main", last)
    assert not any("ls-remote" in args for args in asked)


@needs_git
async def test_a_local_base_runs_no_fetch(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    rig = _rig(tmp_path)
    spy = _spy(rig, monkeypatch)
    assert await _fetch(rig) == FetchResult("local", "main", _head(rig.folder))
    assert "fetch" not in spy.subcommands()


@needs_git
async def test_a_fetch_writes_the_tracking_copy_a_clones_refspec_leaves_out(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    bare = rig.short / "bare.git"
    bare.mkdir()
    _git(bare, "init", "-q", "--bare", "-b", "main")
    _git(rig.folder, "remote", "add", "origin", str(bare))
    _git(rig.folder, "config", "--unset-all", "remote.origin.fetch")
    _git(rig.folder, "push", "-q", "origin", "main")  # no refspec: no tracking copy either
    assert await _fetch(rig) == FetchResult("fetched", "origin/main", _head(rig.folder))


@needs_git
async def test_a_detached_main_checkout_has_no_base_to_fetch(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    _git(rig.folder, "switch", "-q", "--detach")
    assert await _refused(_fetch(rig)) == "detached_target"


@needs_git
async def test_an_untrusted_folder_is_refused_before_any_git(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path, trust=False)
    spy = _spy(rig, monkeypatch)
    assert await _refused(_fetch(rig)) == "trust_required"
    assert spy.calls == [] and spy.leases == 0


@needs_git
async def test_update_fetches_and_merges_the_remote_base(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    bare = _bare(rig)
    worktree_id, path = _add(rig, "a")
    mine = _own_commit(path)
    theirs = _upstream(rig, bare, "main", "up")
    spy = _spy(rig, monkeypatch)

    found = await _update(rig, worktree_id, path)

    head = _head(path)
    assert found == UpdateResult("merged", head, True, "origin/main")
    assert found.as_json() == {
        "outcome": "merged",
        "head_oid": head,
        "fetched": True,
        "source": "origin/main",
    }
    assert _git(path, "rev-list", "--parents", "-n", "1", "HEAD").split() == [head, mine, theirs]
    assert (path / "up.txt").read_text(encoding="utf-8") == "up\n"
    assert operation(rig.git, path) is None
    merges = spy.find("merge")
    assert merges == [(path, (*HARDENING, *NO_GC, *MERGE, "refs/remotes/origin/main"), 120.0, True)]
    assert [(cwd, args[-2:], held) for cwd, args, _, held in spy.find("fetch")] == [
        (rig.folder, ("origin", _refspec("main")), True)
    ]
    assert spy.leases == 1
    _no_banned_git(spy)


@needs_git
async def test_a_worktree_already_holding_the_base_is_up_to_date_with_no_merge(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    _bare(rig)
    worktree_id, path = _add(rig, "a")
    mine = _own_commit(path)
    spy = _spy(rig, monkeypatch)

    found = await _update(rig, worktree_id, path)

    assert found == UpdateResult("up_to_date", mine, True, "origin/main")
    assert "conflicts" not in found.as_json()
    assert spy.find("merge") == [] and spy.find("merge-base")
    assert _head(path) == mine


@needs_git
@pytest.mark.parametrize("merge_ff", [None, "only"])
async def test_a_local_base_merges_without_a_fetch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, merge_ff: str | None
) -> None:
    rig = _rig(tmp_path)
    if merge_ff is not None:  # the user's own setting, for their terminal
        _git(rig.folder, "config", "merge.ff", merge_ff)
    worktree_id, path = _add(rig, "a")
    _own_commit(path)
    _write(rig.folder, "main.txt", "m\n")
    _commit(rig.folder, "on main")
    spy = _spy(rig, monkeypatch)

    found = await _update(rig, worktree_id, path)

    assert found == UpdateResult("merged", _head(path), True, "main")
    assert (path / "main.txt").read_text(encoding="utf-8") == "m\n"
    assert spy.find("fetch") == []
    assert spy.find("merge")[0][1][-1] == "refs/heads/main"


@needs_git
@pytest.mark.parametrize("options", ["--squash", "--no-commit"])
async def test_the_users_merge_options_never_leave_the_merge_uncommitted(
    tmp_path: Path, options: str
) -> None:
    rig = _rig(tmp_path)
    worktree_id, path = _add(rig, "a")
    _git(rig.folder, "config", "branch.viki/a.mergeOptions", options)
    _own_commit(path)
    mine = _head(path)
    _write(rig.folder, "main.txt", "m\n")
    _commit(rig.folder, "on main")

    found = await _update(rig, worktree_id, path)

    assert found == UpdateResult("merged", _head(path), True, "main")
    assert _git(path, "rev-parse", "HEAD^1", "HEAD^2").split() == [mine, _head(rig.folder)]
    assert _git(path, "status", "--porcelain") == ""


@needs_git
async def test_offline_update_merges_the_last_fetched_base(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    bare = _bare(rig)
    worktree_id, path = _add(rig, "a")
    _own_commit(path)
    _upstream(rig, bare, "main", "up", fetch=True)
    _git(rig.folder, "remote", "set-url", "origin", str(rig.short / "missing"))

    found = await _update(rig, worktree_id, path)

    assert found == UpdateResult("merged", _head(path), False, "origin/main")
    assert found.as_json()["fetched"] is False
    assert (path / "up.txt").read_text(encoding="utf-8") == "up\n"


@needs_git
async def test_a_conflict_leaves_the_merge_stopped_and_counts_conflicts(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    bare = _bare(rig)
    worktree_id, path = _add(rig, "a")
    mine = _own_commit(path)
    _upstream(rig, bare, "main", "up", file="a.txt", text="upstream\n")

    found = await _update(rig, worktree_id, path)

    assert found == UpdateResult("conflict", mine, True, "origin/main", 1)
    assert found.as_json() == {
        "outcome": "conflict",
        "head_oid": mine,
        "fetched": True,
        "source": "origin/main",
        "conflicts": 1,
    }
    assert operation(rig.git, path) == "merge"
    assert _head(path) == mine


@needs_git
async def test_an_untracked_file_in_the_way_is_update_refused(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    bare = _bare(rig)
    worktree_id, path = _add(rig, "a")
    mine = _own_commit(path)
    _upstream(rig, bare, "main", "up", file="new.txt", text="theirs\n")
    _write(path, "new.txt", "mine\n")

    assert await _refused(_update(rig, worktree_id, path)) == "update_refused"
    assert _head(path) == mine and operation(rig.git, path) is None
    assert (path / "new.txt").read_text(encoding="utf-8") == "mine\n"


@needs_git
async def test_a_merge_that_fails_with_changes_left_is_update_failed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    worktree_id, path = _add(rig, "a")
    _own_commit(path)
    _write(rig.folder, "main.txt", "m\n")
    _commit(rig.folder, "on main")
    real = rig.git.git

    def half(root: Path, *args: str, timeout: float = 5.0, **kwargs: Any) -> str:
        if "--no-edit" in args:
            _write(path, "a.txt", "half\n")
            raise RuntimeError("merge")
        return real(root, *args, timeout=timeout, **kwargs)

    monkeypatch.setattr(rig.git, "git", half)
    assert await _refused(_update(rig, worktree_id, path)) == "update_failed"


@needs_git
async def test_a_post_merge_hook_killed_after_the_commit_is_merged_and_the_marker_cleared(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The timeout stops Git in the post-merge hook, after the merge commit: MERGE_HEAD is
    left behind, but the merge is done, so it answers merged and clears only the marker."""
    rig = _rig(tmp_path)
    bare = _bare(rig)
    worktree_id, path = _add(rig, "a")
    mine = _own_commit(path)
    theirs = _upstream(rig, bare, "main", "up")
    _hook(rig, "post-merge", "sleep 30")
    monkeypatch.setattr(code_update, "MERGE_TIMEOUT_S", 4.0)
    spy = _spy(rig, monkeypatch)

    found = await _update(rig, worktree_id, path)

    head = _head(path)
    assert found == UpdateResult("merged", head, True, "origin/main")
    assert _git(path, "rev-list", "--parents", "-n", "1", "HEAD").split() == [head, mine, theirs]
    assert operation(rig.git, path) is None
    assert [(args[-2:], held) for _, args, _, held in spy.find("merge")] == [
        (("--no-overwrite-ignore", "refs/remotes/origin/main"), True),
        (("merge", "--quit"), True),
    ]
    _no_banned_git(spy)
    (rig.folder / ".git" / "hooks" / "post-merge").unlink()
    assert await _refused(_abort(rig, worktree_id, path, head=head)) == "no_merge"
    assert _head(path) == head


@needs_git
async def test_a_post_merge_hook_killed_after_a_fast_forward_is_merged(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    bare = _bare(rig)
    worktree_id, path = _add(rig, "a")  # no commit of its own: the update fast-forwards
    theirs = _upstream(rig, bare, "main", "up")
    _hook(rig, "post-merge", "sleep 30")
    monkeypatch.setattr(code_update, "MERGE_TIMEOUT_S", 4.0)

    found = await _update(rig, worktree_id, path)

    assert found == UpdateResult("merged", theirs, True, "origin/main")
    assert _head(path) == theirs and operation(rig.git, path) is None


@needs_git
@pytest.mark.parametrize("stop", ["index_lock", "pre_merge_commit"])
async def test_a_merge_stopped_with_no_conflict_is_update_stopped(
    tmp_path: Path, stop: str
) -> None:
    """Another program holds the index lock, or the pre-merge-commit hook refuses: Git leaves
    MERGE_HEAD with no unmerged path and the head unchanged, which is no conflict to fix."""
    rig = _rig(tmp_path)
    bare = _bare(rig)
    worktree_id, path = _add(rig, "a")
    mine = _own_commit(path)
    _upstream(rig, bare, "main", "up")
    lock = _admin(path) / "index.lock"
    if stop == "index_lock":
        lock.write_text("", encoding="utf-8")
    else:
        _hook(rig, "pre-merge-commit", "exit 1")

    refused = await _refused(_update(rig, worktree_id, path))

    assert _head(path) == mine
    # Newer Git sees the index lock before it starts the merge, so nothing is left to abort.
    started = operation(rig.git, path) == "merge"
    assert started or stop == "index_lock"
    assert refused == ("update_stopped" if started else "update_refused")
    lock.unlink(missing_ok=True)
    if started:
        assert await _abort(rig, worktree_id, path, head=mine) == mine
    assert operation(rig.git, path) is None


@needs_git
async def test_pull_merges_the_branchs_own_remote_copy(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    bare = _bare(rig)
    worktree_id, path = _add(rig, "a")
    _git(path, "push", "-q", "origin", "viki/a")
    theirs = _upstream(rig, bare, "viki/a", "up")
    spy = _spy(rig, monkeypatch)

    found = await _update(rig, worktree_id, path, source="remote")

    assert found == UpdateResult("merged", theirs, True, "origin/viki/a")
    assert _head(path) == theirs
    fetches = spy.find("fetch")
    assert [(cwd, args[-2:], held) for cwd, args, _, held in fetches] == [
        (rig.folder, ("origin", _refspec("viki/a")), True)
    ]
    assert spy.find("merge")[0][1][-1] == "refs/remotes/origin/viki/a"
    _no_banned_git(spy)


@needs_git
async def test_pull_works_in_a_single_branch_clone(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    bare = _bare(rig)
    _git(rig.folder, "config", "remote.origin.fetch", _refspec("main"))
    worktree_id, path = _add(rig, "a")
    _git(path, "push", "-q", "origin", "viki/a")
    theirs = _upstream(rig, bare, "viki/a", "up")

    found = await _update(rig, worktree_id, path, source="remote")

    assert found == UpdateResult("merged", theirs, True, "origin/viki/a")
    assert _head(path) == theirs


@needs_git
async def test_pull_of_a_branch_never_pushed_is_source_missing(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    _bare(rig)
    worktree_id, path = _add(rig, "a")
    assert await _refused(_update(rig, worktree_id, path, source="remote")) == "source_missing"


@needs_git
async def test_pull_without_a_remote_or_with_an_unsupported_one(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree_id, path = _add(rig, "a")
    assert await _refused(_update(rig, worktree_id, path, source="remote")) == "no_remote"
    _bare(rig)
    _git(rig.folder, "config", "remote.origin.pushurl", str(rig.short / "other.git"))
    assert await _refused(_update(rig, worktree_id, path, source="remote")) == (
        "remote_unsupported"
    )


@needs_git
async def test_a_bot_copy_is_refused_before_any_git(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    worktree_id, path = _add(rig, "a")
    head = _head(path)
    _bot_copy(rig, monkeypatch, worktree_id)
    spy = _spy(rig, monkeypatch)
    assert await _refused(_update(rig, worktree_id, path, head=head)) == "bot_copy"
    assert await _refused(_abort(rig, worktree_id, path, head=head)) == "bot_copy"
    assert spy.calls == [] and spy.leases == 0


@needs_git
async def test_a_copy_bound_while_waiting_for_the_lease_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    worktree_id, path = _add(rig, "a")
    head = _head(path)
    spy = _spy(rig, monkeypatch)
    real_lease = rig.coordinator.lease

    @asynccontextmanager
    async def binding(*args: Any, **kwargs: Any) -> AsyncIterator[Any]:
        async with real_lease(*args, **kwargs) as value:
            _bot_copy(rig, monkeypatch, worktree_id)
            yield value

    monkeypatch.setattr(rig.coordinator, "lease", binding)
    assert await _refused(_update(rig, worktree_id, path, head=head)) == "bot_copy"
    assert "merge" not in spy.subcommands() and "fetch" not in spy.subcommands()


@needs_git
async def test_a_running_turn_is_checkout_busy_before_the_lease(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    worktree_id, path = _add(rig, "a")
    _bind(rig, worktree_id)
    spy = _spy(rig, monkeypatch)
    service = _service(rig, busy=lambda session: session == SESSION)
    head = _head(path)
    assert await _refused(_update(rig, worktree_id, path, head=head, service=service)) == (
        "checkout_busy"
    )
    assert await _refused(_abort(rig, worktree_id, path, head=head, service=service)) == (
        "checkout_busy"
    )
    assert spy.leases == 0 and spy.calls == []


@needs_git
async def test_a_turn_started_while_waiting_for_the_lease_is_checkout_busy(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    bare = _bare(rig)
    worktree_id, path = _add(rig, "a")
    mine = _own_commit(path)
    _upstream(rig, bare, "main", "up")
    _bind(rig, worktree_id)
    answers = iter([False, True])  # idle before the lease, busy once it is held
    spy = _spy(rig, monkeypatch)
    service = _service(rig, busy=lambda _session: next(answers))

    assert await _refused(_update(rig, worktree_id, path, service=service)) == "checkout_busy"
    assert spy.leases == 1
    assert "merge" not in spy.subcommands() and "fetch" not in spy.subcommands()
    assert _head(path) == mine


@needs_git
async def test_a_turn_started_during_the_fetch_holds_the_merge(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    bare = _bare(rig)
    worktree_id, path = _add(rig, "a")
    mine = _own_commit(path)
    _upstream(rig, bare, "main", "up")
    _bind(rig, worktree_id)
    spy = _spy(rig, monkeypatch)
    # The user sends a chat message while the fetch runs.
    service = _service(rig, busy=lambda session: "fetch" in spy.subcommands())

    assert await _refused(_update(rig, worktree_id, path, service=service)) == "checkout_busy"

    assert "fetch" in spy.subcommands() and spy.find("merge") == []
    assert _head(path) == mine and operation(rig.git, path) is None


@needs_git
async def test_the_callers_own_running_turn_does_not_hold_its_update(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    bare = _bare(rig)
    worktree_id, path = _add(rig, "a")
    mine = _own_commit(path)
    new = _upstream(rig, bare, "main", "up")
    _bind(rig, worktree_id)
    spy = _spy(rig, monkeypatch)
    # The calling chat's own turn runs the command, before, under and after the fetch.
    service = _service(rig, busy=lambda session: session == SESSION)

    found = await _update(rig, worktree_id, path, service=service, except_session=SESSION)

    assert found.outcome == "merged" and found.head_oid == _head(path) != mine
    assert _git(path, "rev-parse", "HEAD^2").strip() == new
    assert spy.leases == 1
    _no_banned_git(spy)


@needs_git
async def test_the_callers_own_running_turn_does_not_hold_its_abort(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    bare = _bare(rig)
    worktree_id, path = _add(rig, "a")
    mine = _own_commit(path)
    _upstream(rig, bare, "main", "up", file="a.txt", text="upstream\n")
    _bind(rig, worktree_id)
    service = _service(rig, busy=lambda session: session == SESSION)
    stopped = await _update(rig, worktree_id, path, service=service, except_session=SESSION)
    assert stopped.outcome == "conflict"

    after = await _abort(rig, worktree_id, path, head=mine, service=service, except_session=SESSION)

    assert after == mine and operation(rig.git, path) is None


@needs_git
async def test_another_sessions_turn_still_holds_the_callers_update_and_abort(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    worktree_id, path = _add(rig, "a")
    _bind(rig, worktree_id)
    _bind(rig, worktree_id, OTHER_SESSION)
    spy = _spy(rig, monkeypatch)
    service = _service(rig, busy=lambda _session: True)
    head = _head(path)
    for awaitable in (
        _update(rig, worktree_id, path, head=head, service=service, except_session=SESSION),
        _abort(rig, worktree_id, path, head=head, service=service, except_session=SESSION),
    ):
        assert await _refused(awaitable) == "checkout_busy"
    assert spy.leases == 0 and spy.calls == []


@needs_git
async def test_another_sessions_turn_started_under_the_lease_still_holds_the_update(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    bare = _bare(rig)
    worktree_id, path = _add(rig, "a")
    mine = _own_commit(path)
    _upstream(rig, bare, "main", "up")
    _bind(rig, worktree_id)
    _bind(rig, worktree_id, OTHER_SESSION)
    spy = _spy(rig, monkeypatch)
    # The caller's turn runs throughout; another chat's starts during the fetch.
    service = _service(
        rig,
        busy=lambda session: session == SESSION or "fetch" in spy.subcommands(),
    )

    refused = _update(rig, worktree_id, path, service=service, except_session=SESSION)
    assert await _refused(refused) == "checkout_busy"

    assert "fetch" in spy.subcommands() and spy.find("merge") == []
    assert _head(path) == mine


@needs_git
async def test_the_callers_turn_started_during_the_fetch_does_not_hold_the_merge(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    bare = _bare(rig)
    worktree_id, path = _add(rig, "a")
    mine = _own_commit(path)
    _upstream(rig, bare, "main", "up")
    _bind(rig, worktree_id)
    _bind(rig, worktree_id, OTHER_SESSION)
    spy = _spy(rig, monkeypatch)
    # The caller's own turn starts while the fetch runs; the other chat stays idle.
    service = _service(
        rig, busy=lambda session: session == SESSION and "fetch" in spy.subcommands()
    )

    found = await _update(rig, worktree_id, path, service=service, except_session=SESSION)

    assert found.outcome == "merged" and _head(path) != mine
    assert len(spy.find("merge")) == 1


@needs_git
async def test_a_commit_made_during_the_fetch_is_stale_review(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    bare = _bare(rig)
    worktree_id, path = _add(rig, "a")
    mine = _own_commit(path)
    _upstream(rig, bare, "main", "up")
    real = rig.git.git

    def committing(root: Path, *args: str, timeout: float = 5.0, **kwargs: Any) -> str:
        found = real(root, *args, timeout=timeout, **kwargs)
        if "fetch" in args:  # a chat's turn ran and ended while the fetch ran
            _own_commit(path, "a turn's\n")
        return found

    monkeypatch.setattr(rig.git, "git", committing)
    spy = _spy(rig, monkeypatch)

    assert await _refused(_update(rig, worktree_id, path, head=mine)) == "stale_review"
    assert spy.find("merge") == []


@needs_git
async def test_a_detached_worktree_is_detached_head(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree_id, path = _add(rig, "a")
    _git(path, "switch", "-q", "--detach")
    assert await _refused(_update(rig, worktree_id, path)) == "detached_head"


@needs_git
async def test_no_git_identity_is_identity_missing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    monkeypatch.delenv("EMAIL", raising=False)
    worktree_id, path = _add(rig, "a")
    _git(rig.folder, "config", "--unset", "user.name")
    _git(rig.folder, "config", "--unset", "user.email")
    _git(rig.folder, "config", "user.useConfigOnly", "true")
    assert await _refused(_update(rig, worktree_id, path)) == "identity_missing"


@needs_git
async def test_a_moved_head_is_stale_review(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree_id, path = _add(rig, "a")
    earlier = _head(path)
    _own_commit(path)
    assert await _refused(_update(rig, worktree_id, path, head=earlier)) == "stale_review"
    assert await _refused(_abort(rig, worktree_id, path, head=earlier)) == "stale_review"


@needs_git
async def test_a_stopped_merge_is_in_progress(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    bare = _bare(rig)
    worktree_id, path = _add(rig, "a")
    _own_commit(path)
    _upstream(rig, bare, "main", "up", file="a.txt", text="upstream\n")
    assert (await _update(rig, worktree_id, path)).outcome == "conflict"
    assert await _refused(_update(rig, worktree_id, path)) == "in_progress"


@needs_git
@pytest.mark.parametrize("change", ["tracked", "staged"])
async def test_a_tracked_change_is_dirty_worktree(tmp_path: Path, change: str) -> None:
    rig = _rig(tmp_path)
    worktree_id, path = _add(rig, "a")
    mine = _own_commit(path)
    _write(rig.folder, "main.txt", "m\n")
    _commit(rig.folder, "on main")
    if change == "tracked":
        _write(path, "a.txt", "edited\n")
    else:
        _write(path, "staged.txt", "staged\n")
        _git(path, "add", "staged.txt")
    assert await _refused(_update(rig, worktree_id, path)) == "dirty_worktree"
    assert _head(path) == mine


@needs_git
async def test_an_unrelated_untracked_file_is_not_a_change(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree_id, path = _add(rig, "a")
    _own_commit(path)
    _write(rig.folder, "main.txt", "m\n")
    _commit(rig.folder, "on main")
    _write(path, "notes.txt", "mine\n")
    assert (await _update(rig, worktree_id, path)).outcome == "merged"
    assert (path / "notes.txt").read_text(encoding="utf-8") == "mine\n"


@needs_git
async def test_a_worktree_that_is_not_ready_or_unknown_is_refused(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree_id, path = _add(rig, "a")
    rig.store.update_worktree_state(worktree_id, "ready", "kept", STAMP)
    assert await _refused(_update(rig, worktree_id, path)) == "worktree_not_ready"
    unknown = "00000000-0000-4000-8000-000000000099"
    assert await _refused(_update(rig, unknown, path)) == "unknown_worktree"


@needs_git
@pytest.mark.parametrize("ref", ["Private/planted.md", "Private/new/deeper/planted.md"])
async def test_an_update_into_a_protected_vault_moved_into_the_worktree_is_refused(
    tmp_path: Path, ref: str
) -> None:
    rig = _rig(tmp_path)
    worktree_id, path = _add(rig, "a")
    mine = _own_commit(path)
    _add_file(rig.folder, ref, "from the base\n")
    vault = protected_moved_into(rig.workspaces, rig.short, path)
    before = _tree(vault)

    assert await _refused(_update(rig, worktree_id, path)) == "trust_required"
    assert _tree(vault) == before
    assert _head(path) == mine and operation(rig.git, path) is None


@needs_git
async def test_an_update_beside_a_protected_vault_in_the_worktree_still_merges(
    tmp_path: Path,
) -> None:
    rig = _rig(tmp_path)
    worktree_id, path = _add(rig, "a")
    _own_commit(path)
    _add_file(rig.folder, "docs/Private/n.md", "a folder of the same name elsewhere\n")
    vault = protected_moved_into(rig.workspaces, rig.short, path)
    before = _tree(vault)

    assert (await _update(rig, worktree_id, path)).outcome == "merged"
    assert (path / "docs" / "Private" / "n.md").is_file()
    assert _tree(vault) == before


@needs_git
async def test_abort_restores_the_head_before_the_merge(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    bare = _bare(rig)
    worktree_id, path = _add(rig, "a")
    mine = _own_commit(path)
    _upstream(rig, bare, "main", "up", file="a.txt", text="upstream\n")
    assert (await _update(rig, worktree_id, path)).outcome == "conflict"
    spy = _spy(rig, monkeypatch)

    assert await _abort(rig, worktree_id, path, head=mine) == mine

    assert operation(rig.git, path) is None
    assert (path / "a.txt").read_text(encoding="utf-8") == "worktree\n"
    assert _git(path, "status", "--porcelain") == ""
    assert [(args[-2:], timeout, held) for _, args, timeout, held in spy.find("merge")] == [
        (("merge", "--abort"), 60.0, True)
    ]
    _no_banned_git(spy)


@needs_git
async def test_abort_of_a_merge_already_committed_is_merge_committed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A stale MERGE_HEAD naming HEAD's second parent: the merge is committed, and
    `merge --abort` would only drop the marker while the window says the merge was undone."""
    rig = _rig(tmp_path)
    bare = _bare(rig)
    worktree_id, path = _add(rig, "a")
    _own_commit(path)
    theirs = _upstream(rig, bare, "main", "up")
    assert (await _update(rig, worktree_id, path)).outcome == "merged"
    head = _head(path)
    (_admin(path) / "MERGE_HEAD").write_text(f"{theirs}\n", encoding="utf-8")
    spy = _spy(rig, monkeypatch)

    assert await _refused(_abort(rig, worktree_id, path, head=head)) == "merge_committed"

    assert spy.find("merge") == []
    assert _head(path) == head and operation(rig.git, path) == "merge"


@needs_git
async def test_abort_without_a_merge_is_no_merge(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree_id, path = _add(rig, "a")
    assert await _refused(_abort(rig, worktree_id, path)) == "no_merge"


@needs_git
async def test_abort_of_a_stopped_cherry_pick_is_other_operation(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree_id, path = _add(rig, "a")
    _git(path, "switch", "-q", "-c", "side")
    _write(path, "a.txt", "side\n")
    _commit(path, "on side")
    picked = _head(path)
    _git(path, "switch", "-q", "viki/a")
    _own_commit(path)
    _fails(path, "cherry-pick", picked)
    assert await _refused(_abort(rig, worktree_id, path)) == "other_operation"
    assert await _refused(_update(rig, worktree_id, path)) == "in_progress"


@needs_git
async def test_a_merge_abort_that_leaves_the_merge_is_abort_failed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    bare = _bare(rig)
    worktree_id, path = _add(rig, "a")
    _own_commit(path)
    _upstream(rig, bare, "main", "up", file="a.txt", text="upstream\n")
    assert (await _update(rig, worktree_id, path)).outcome == "conflict"
    real = rig.git.git

    def refusing(root: Path, *args: str, timeout: float = 5.0, **kwargs: Any) -> str:
        if "--abort" in args:
            raise RuntimeError("abort")
        return real(root, *args, timeout=timeout, **kwargs)

    monkeypatch.setattr(rig.git, "git", refusing)
    assert await _refused(_abort(rig, worktree_id, path)) == "abort_failed"
    assert operation(rig.git, path) == "merge"
