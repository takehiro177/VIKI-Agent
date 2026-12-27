"""Remove and Forget a worktree the app did not make (`WorktreeService.remove_outside`), against
real Git: a clean tree proven merged goes with its local branch (a pushed one too), one whose pull
request is open is kept, any other tree is archived first with its branch kept, a
locked one needs `unlock`, every guard refuses before anything is written, a kept removal never
leaves a `ready` row, and a gone folder is forgotten (Git's record of that one tree only)."""

from __future__ import annotations

import asyncio
import os
import shutil
import sys
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from tests.workspace_code.test_code_git import _commit, _git, _repo
from tests.workspace_code.test_outside_adopt import EVERY, Case, _case
from tests.workspace_code.test_worktree_sweep import Prs
from tests.workspace_code.test_worktrees import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    deleted,
    needs_git,
)
from viki_agent import winproc
from viki_agent.code import worktree_archive
from viki_agent.code.merge_proof import PrAnswer
from viki_agent.code.worktrees import OutsideRemoval, WorktreeError, WorktreeService
from viki_agent.storage import WorktreeDetailRow, WorktreeRow
from viki_agent.vaults.vault_mutation import OrdinaryMutationRoot

pytestmark = needs_git
STAMP = "2026-12-02T00:00:00.000Z"
REMOVED = OutsideRemoval("removed", None, 0)  # no ignored entry went with the tree
ARCHIVED = OutsideRemoval("archived", None, 0)


async def _remove(
    case: Case,
    path: Path | str,
    *,
    head: str | None = None,
    ignored_count: int | None = None,
    unlock: bool = False,
) -> OutsideRemoval:
    """`ignored_count` is the count the owner's list showed; None, the default, is a list that
    did not read it. Waits for the removed folder to be deleted too."""
    workspace = case.workspaces.get(case.workspace_id, kind="code")
    removal = await case.service.remove_outside(
        case.workspace_id,
        workspace.policy_revision,
        workspace.root.physical_id,
        str(path),
        head=_head(case, path) if head is None else head,
        ignored_count=ignored_count,
        unlock=unlock,
    )
    await deleted(case.service)
    return removal


def _head(case: Case, path: Path | str) -> str:
    """The HEAD `worktree list` shows for `path`, gone folders included, as the window has it."""
    want = Path(path).resolve()
    for record in _git(case.root, "worktree", "list", "--porcelain").split("\n\n"):
        fields: dict[str, str] = {}
        for line in record.splitlines():
            name, _, value = line.partition(" ")
            fields[name] = value
        if fields.get("worktree") and Path(fields["worktree"]).resolve() == want:
            return fields["HEAD"]
    return "0" * 40


def _listed(case: Case, path: Path) -> bool:
    return any(
        Path(line.removeprefix("worktree ")).resolve() == path.resolve()
        for line in _git(case.root, "worktree", "list", "--porcelain").splitlines()
        if line.startswith("worktree ")
    )


def _branch(case: Case, name: str) -> str:
    return _git(case.root, "for-each-ref", "--format=%(objectname)", f"refs/heads/{name}").strip()


def _archives(case: Case) -> list[str]:
    raw = _git(case.root, "for-each-ref", "--format=%(refname)", worktree_archive.PREFIX)
    return [line.removeprefix(worktree_archive.PREFIX) for line in raw.splitlines()]


def _lock_reason(case: Case, path: Path) -> str | None:
    """The tree's lock reason, "" for a bare lock, None while unlocked."""
    for record in _git(case.root, "worktree", "list", "--porcelain").split("\n\n"):
        lines = record.splitlines()
        if lines and Path(lines[0].removeprefix("worktree ")).resolve() == path.resolve():
            for line in lines[1:]:
                if line == "locked" or line.startswith("locked "):
                    return line.removeprefix("locked").strip()
            return None
    raise AssertionError("not listed")


async def _refused(case: Case, path: Path | str, **kwargs: object) -> str:
    """The code `remove_outside` refuses with; no row, no lock change, the tree as it was."""
    before = case.rows()
    listing = _git(case.root, "worktree", "list", "--porcelain")
    with pytest.raises(WorktreeError) as refused:
        await _remove(case, path, **kwargs)  # type: ignore[arg-type]
    assert case.rows() == before
    assert _git(case.root, "worktree", "list", "--porcelain") == listing
    return refused.value.code


def _commit_here(tree: Path, text: str = "pushed\n") -> str:
    """A commit on the tree's branch that no base holds; answers its id."""
    (tree / "a.txt").write_text(text, encoding="utf-8")
    _git(tree, "commit", "-q", "-am", "work")
    return _git(tree, "rev-parse", "HEAD").strip()


def _push(case: Case, head: str) -> None:
    """A remote-tracking ref of `feat/one` at `head`: pushed, not merged."""
    _git(case.root, "update-ref", "refs/remotes/origin/feat/one", head)


def _remote(case: Case) -> str:
    raw = _git(case.root, "for-each-ref", "--format=%(objectname)", "refs/remotes/origin/feat/one")
    return raw.strip()


def _prs(case: Case, monkeypatch: pytest.MonkeyPatch, prs: Prs) -> Prs:
    """`prs` as the service's pull request index (every removal's run is this one)."""
    monkeypatch.setattr(case.service, "_pr_index", prs)
    return prs


async def test_a_proven_tree_is_removed_with_a_branch_a_remote_holds(tmp_path: Path) -> None:
    case = _case(tmp_path)
    tree = case.tree()
    tip = _branch(case, "feat/one")
    _push(case, tip)

    removal = await _remove(case, tree)

    assert removal == REMOVED
    assert removal.as_json() == {"outcome": "removed", "reason": None, "ignored_count": 0}
    assert not tree.exists() and not _listed(case, tree)
    assert _branch(case, "feat/one") == ""  # compare-and-delete, though a remote has the branch
    assert _remote(case) == tip
    assert _archives(case) == []
    [row] = case.rows()
    assert (row["state"], row["path"], row["branch"]) == ("removed", str(tree), "feat/one")
    assert case.detail(row["worktree_id"])["origin"] == "adopted"
    assert not list(case.home.glob(".trash-*"))


async def test_a_clean_tree_whose_branch_only_names_merged_work_loses_it(tmp_path: Path) -> None:
    case = _case(tmp_path)
    tree = case.tree()

    assert await _remove(case, tree) == REMOVED
    assert _branch(case, "feat/one") == ""  # its every commit is on `main`


async def test_a_squash_merged_tree_is_removed_with_its_pushed_branch(tmp_path: Path) -> None:
    """AC-12: no ancestor, but `main` holds the branch's whole change (the tree proof)."""
    case = _case(tmp_path)
    tree = case.tree()
    head = _commit_here(tree)
    _push(case, head)
    _git(case.root, "merge", "--squash", "feat/one")
    _git(case.root, "commit", "-q", "-m", "squashed")

    assert await _remove(case, tree) == REMOVED

    assert not tree.exists() and _branch(case, "feat/one") == ""
    assert _remote(case) == head and _archives(case) == []


async def test_an_unpushed_squash_merged_tree_is_archived_with_its_branch(tmp_path: Path) -> None:
    """Its commit is on no other ref: the tree proof does not hold, so nothing is lost."""
    case = _case(tmp_path)
    tree = case.tree()
    head = _commit_here(tree)
    _git(case.root, "merge", "--squash", "feat/one")
    _git(case.root, "commit", "-q", "-m", "squashed")

    assert await _remove(case, tree) == ARCHIVED

    assert not tree.exists() and _branch(case, "feat/one") == head
    assert len(_archives(case)) == 1


async def test_a_reverted_experiment_is_archived_with_its_branch(tmp_path: Path) -> None:
    """Its net diff is empty, so merge-tree gives main's tree, but its two commits live only
    on the branch."""
    case = _case(tmp_path)
    tree = case.tree()
    _commit_here(tree, "an experiment\n")
    head = _commit_here(tree, (case.root / "a.txt").read_text(encoding="utf-8"))
    (case.root / "z.txt").write_text("unrelated\n", encoding="utf-8")
    _git(case.root, "add", "z.txt")
    _git(case.root, "commit", "-q", "-m", "main moves on")

    assert await _remove(case, tree) == ARCHIVED

    assert not tree.exists() and _branch(case, "feat/one") == head
    assert len(_archives(case)) == 1


@pytest.mark.parametrize(
    ("answers", "fail", "wired"),
    [
        pytest.param(True, False, True, id="merged-pr"),
        pytest.param(False, False, True, id="no-answer"),
        pytest.param(True, True, True, id="gh-failed"),
        pytest.param(True, False, False, id="no-index"),
    ],
)
async def test_only_a_merged_pr_with_the_same_head_proves_a_pushed_tree_git_cannot(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, answers: bool, fail: bool, wired: bool
) -> None:
    """AC-12: a pushed commit no base holds goes only on the PR rule; with no answer (no index,
    `gh` missing, signed out, timed out or busy) it is archived and its branch stays."""
    case = _case(tmp_path)
    tree = case.tree()
    head = _commit_here(tree)
    _push(case, head)
    if wired:
        found = {"feat/one": PrAnswer(merged=7)} if answers else {}
        _prs(case, monkeypatch, Prs(found, fail=fail))
    proven = wired and answers and not fail

    assert await _remove(case, tree) == (REMOVED if proven else ARCHIVED)

    assert not tree.exists() and not _listed(case, tree)
    assert (_branch(case, "feat/one") == "") is proven
    assert (_archives(case) == []) is proven
    assert _remote(case) == head


@pytest.mark.parametrize("dirty", [False, True], ids=["clean", "dirty"])
async def test_a_tree_whose_pr_is_open_is_kept_pr_open(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, dirty: bool
) -> None:
    case = _case(tmp_path)
    tree = case.tree()
    head = _commit_here(tree)
    _push(case, head)
    if dirty:
        (tree / "new.txt").write_text("new\n", encoding="utf-8")
    _prs(case, monkeypatch, Prs({"feat/one": PrAnswer(open=5)}))

    removal = await _remove(case, tree)

    assert removal == OutsideRemoval("kept", "pr_open")
    assert removal.as_json() == {"outcome": "kept", "reason": "pr_open", "ignored_count": None}
    assert tree.is_dir() and _listed(case, tree)
    assert case.rows() == [] and _archives(case) == []
    assert _branch(case, "feat/one") == head and (tree / "a.txt").is_file()


async def test_the_pr_index_is_fetched_once_before_the_lease_never_under_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-12: `fetch` (it may wait for `gh`) runs before the lease is taken, once per removal and
    for the branch listed at the path; the decision under the lease only reads the cache."""
    case = _case(tmp_path)
    tree = case.tree()
    head = _commit_here(tree)
    _push(case, head)
    prs = _prs(case, monkeypatch, Prs({"feat/one": PrAnswer(merged=7)}))
    leases = {"held": 0, "taken": 0}
    real = case.service._lease

    @asynccontextmanager
    async def watched(root: OrdinaryMutationRoot) -> AsyncIterator[None]:
        async with real(root):
            leases["held"] += 1
            leases["taken"] += 1
            try:
                yield
            finally:
                leases["held"] -= 1

    monkeypatch.setattr(case.service, "_lease", watched)
    fetch = prs.fetch
    held_at_fetch: list[int] = []

    def recording(code_root: Path, branch: str) -> None:
        held_at_fetch.append(leases["held"])
        fetch(code_root, branch)

    monkeypatch.setattr(prs, "fetch", recording)

    assert await _remove(case, tree) == REMOVED  # the merged PR answered from the cache

    assert (prs.runs, [branch for branch, _held, _seen in prs.fetched]) == (1, ["feat/one"])
    assert held_at_fetch == [0] and leases["taken"] == 1


@pytest.mark.parametrize("folder", ["home", "elsewhere"])
async def test_a_dirty_tree_is_archived_restorably_and_keeps_its_branch(
    tmp_path: Path, folder: str
) -> None:
    """Also outside the home, where a tree can be removed but not adopted."""
    case = _case(tmp_path)
    tree = case.tree(parent=None if folder == "home" else tmp_path / "elsewhere")
    tip = _branch(case, "feat/one")
    (tree / "a.txt").write_text("edited\n", encoding="utf-8")
    (tree / "new.txt").write_text("untracked\n", encoding="utf-8")

    assert await _remove(case, tree) == ARCHIVED

    assert not tree.exists() and not _listed(case, tree)
    assert _branch(case, "feat/one") == tip
    [row] = case.rows()
    assert row["state"] == "removed" and _archives(case) == [row["worktree_id"]]
    assert [each.worktree_id for each in case.service.archives(case.workspace_id)] == [
        row["worktree_id"]
    ]
    workspace = case.workspaces.get(case.workspace_id, kind="code")
    restored = await case.service.restore(
        row["worktree_id"], workspace.policy_revision, workspace.root.physical_id
    )
    assert restored.state == "ready" and Path(restored.path) == tree
    assert (tree / "a.txt").read_text(encoding="utf-8") == "edited\n"
    assert (tree / "new.txt").read_text(encoding="utf-8") == "untracked\n"


async def test_a_removed_tree_is_not_restored_into_a_folder_registered_since(
    tmp_path: Path,
) -> None:
    case = _case(tmp_path)
    tree = case.tree(parent=tmp_path / "elsewhere")
    (tree / "a.txt").write_text("edited\n", encoding="utf-8")
    assert await _remove(case, tree) == ARCHIVED
    [row] = case.rows()
    case.register(tmp_path / "elsewhere", kind="vault")
    workspace = case.workspaces.get(case.workspace_id, kind="code")

    with pytest.raises(WorktreeError) as refused:
        await case.service.restore(
            row["worktree_id"], workspace.policy_revision, workspace.root.physical_id
        )

    assert refused.value.code == "denied_location"
    assert not tree.exists() and _archives(case) == [row["worktree_id"]]


async def test_commits_only_this_tree_has_are_archived_with_the_branch(tmp_path: Path) -> None:
    case = _case(tmp_path)
    tree = case.tree()
    (tree / "a.txt").write_text("committed here\n", encoding="utf-8")
    _git(tree, "commit", "-q", "-am", "only here")
    tip = _git(tree, "rev-parse", "HEAD").strip()

    assert await _remove(case, tree) == ARCHIVED
    assert not tree.exists() and _branch(case, "feat/one") == tip


def _ignore_docs_work(case: Case) -> Path:
    """A tree of a repository that ignores `docs/work/` and `.env`, holding one of each."""
    (case.root / ".gitignore").write_text("docs/work/\n.env\n", encoding="utf-8")
    _git(case.root, "add", "-A")
    _git(case.root, "commit", "-q", "-m", "ignore")
    tree = case.tree()
    (tree / "docs" / "work").mkdir(parents=True)
    (tree / "docs" / "work" / "plan.md").write_text("the only copy\n", encoding="utf-8")
    (tree / ".env").write_text("LOCAL=1\n", encoding="utf-8")
    return tree


async def test_a_removal_says_how_many_ignored_entries_went_with_the_tree(tmp_path: Path) -> None:
    case = _case(tmp_path)
    tree = _ignore_docs_work(case)

    removal = await _remove(case, tree)

    assert removal == OutsideRemoval("removed", None, 2)
    assert removal.as_json() == {"outcome": "removed", "reason": None, "ignored_count": 2}
    assert not tree.exists() and _archives(case) == []  # by design: ignored files never archive


async def test_an_archived_tree_counts_the_ignored_entries_its_archive_lacks(
    tmp_path: Path,
) -> None:
    case = _case(tmp_path)
    tree = _ignore_docs_work(case)
    (tree / "a.txt").write_text("edited\n", encoding="utf-8")

    assert await _remove(case, tree) == OutsideRemoval("archived", None, 2)

    [row] = case.rows()
    workspace = case.workspaces.get(case.workspace_id, kind="code")
    await case.service.restore(
        row["worktree_id"], workspace.policy_revision, workspace.root.physical_id
    )
    assert (tree / "a.txt").read_text(encoding="utf-8") == "edited\n"
    assert not (tree / "docs" / "work" / "plan.md").exists()


async def test_an_ignored_entry_written_after_the_listing_keeps_the_tree_as_changed(
    tmp_path: Path,
) -> None:
    case = _case(tmp_path)
    tree = _ignore_docs_work(case)  # 2 ignored entries now; the owner's list showed 1
    (tree / "a.txt").write_text("edited\n", encoding="utf-8")

    assert await _remove(case, tree, ignored_count=1) == OutsideRemoval("kept", "changed")

    assert (tree / ".env").is_file() and (tree / "docs" / "work" / "plan.md").is_file()
    assert _listed(case, tree) and case.rows() == [] and _archives(case) == []
    # As many as listed may go: the owner was told as much.
    assert await _remove(case, tree, ignored_count=2) == OutsideRemoval("archived", None, 2)


@pytest.mark.parametrize("listed", [3, None], ids=["fewer-than-listed", "not-read-by-the-list"])
async def test_a_removal_with_no_more_ignored_entries_than_listed_goes_ahead(
    tmp_path: Path, listed: int | None
) -> None:
    case = _case(tmp_path)
    tree = _ignore_docs_work(case)

    assert await _remove(case, tree, ignored_count=listed) == OutsideRemoval("removed", None, 2)
    assert not tree.exists()


async def test_a_removal_takes_no_name_an_adopt_would_want(tmp_path: Path) -> None:
    case = _case(tmp_path)
    tree = case.tree("wt", "feat/login")

    assert await _remove(case, tree) == REMOVED

    [row] = case.rows()
    assert case.detail(row["worktree_id"])["name"] == f"outside-{row['worktree_id'][:8]}"
    assert not case.store.worktree_name_used(case.workspace_id, "login", "")
    adopted = await case.adopt(case.tree("t1", "other/login"))
    assert case.detail(adopted.worktree_id)["name"] == "login"


async def test_a_tree_holding_a_nested_repository_is_kept_with_no_row(tmp_path: Path) -> None:
    case = _case(tmp_path)
    tree = case.tree()
    _git(tree, "init", "-q", "inner")

    assert await _remove(case, tree) == OutsideRemoval("kept", "unknown")
    assert tree.is_dir() and _listed(case, tree)
    assert case.rows() == [] and _archives(case) == []


async def test_a_moved_head_is_kept_as_changed(tmp_path: Path) -> None:
    case = _case(tmp_path)
    tree = case.tree()
    seen = _head(case, tree)
    (tree / "a.txt").write_text("moved on\n", encoding="utf-8")
    _git(tree, "commit", "-q", "-am", "since the listing")

    assert await _remove(case, tree, head=seen) == OutsideRemoval("kept", "changed")
    assert await _remove(case, tree, head="not an id") == OutsideRemoval("kept", "changed")
    assert tree.is_dir() and case.rows() == [] and _archives(case) == []


async def test_a_tree_on_another_branch_than_listed_is_kept_as_changed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path)
    tree = case.tree()
    head = _head(case, tree)
    inspect = WorktreeService.__module__ + ".inspect"
    real = sys.modules[WorktreeService.__module__].inspect

    def switched(git: object, path: Path) -> object:
        _git(path, "switch", "-q", "-c", "feat/other")  # same HEAD, another branch
        return real(git, path)  # type: ignore[arg-type]

    monkeypatch.setattr(inspect, switched)

    assert await _remove(case, tree, head=head) == OutsideRemoval("kept", "changed")
    assert tree.is_dir() and case.rows() == []


async def test_a_locked_tree_is_kept_without_unlock_and_removed_with_it(tmp_path: Path) -> None:
    case = _case(tmp_path)
    tree = case.tree()
    _git(case.root, "worktree", "lock", "--reason", "on a stick", str(tree))

    assert await _remove(case, tree) == OutsideRemoval("kept", "locked")
    assert tree.is_dir() and _lock_reason(case, tree) == "on a stick" and case.rows() == []

    assert await _remove(case, tree, unlock=True) == REMOVED
    assert not tree.exists() and not _listed(case, tree)


async def test_an_unlocked_tree_that_is_kept_is_locked_again(tmp_path: Path) -> None:
    case = _case(tmp_path)
    tree = case.tree()
    _git(tree, "init", "-q", "inner")  # kept after the full look
    _git(case.root, "worktree", "lock", "--reason", "on a stick", str(tree))

    assert await _remove(case, tree, unlock=True) == OutsideRemoval("kept", "unknown")
    assert _lock_reason(case, tree) == "on a stick" and case.rows() == []

    bare = case.tree("t2", "feat/two")
    _git(bare, "init", "-q", "inner")
    _git(case.root, "worktree", "lock", str(bare))
    assert await _remove(case, bare, unlock=True) == OutsideRemoval("kept", "unknown")
    assert _lock_reason(case, bare) == ""


async def test_holds_base_refuses_before_write(tmp_path: Path) -> None:
    case = _case(tmp_path)
    tree = case.tree("t0", "master")
    (tree / "a.txt").write_text("edited\n", encoding="utf-8")
    assert await _refused(case, tree) == "holds_base"
    assert (tree / "a.txt").read_text(encoding="utf-8") == "edited\n" and _archives(case) == []


async def test_a_remote_head_branch_refuses_as_holds_base(tmp_path: Path) -> None:
    case = _case(tmp_path)
    _git(case.root, "update-ref", "refs/remotes/origin/trunk", "HEAD")
    _git(case.root, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk")
    assert await _refused(case, case.tree("t0", "trunk")) == "holds_base"


def _main(case: Case) -> Path:
    return case.root


def _registered(case: Case) -> Path:
    tree = case.tree()
    case.register(tree)
    return tree


def _claude(case: Case) -> Path:
    return case.tree("t1", parent=case.home / "proj" / ".claude" / "worktrees")


def _in_vault(case: Case) -> Path:
    case.register(case.home / "vault", kind="vault")
    return case.tree(parent=case.home / "vault")


def _around_vault(case: Case) -> Path:
    tree = case.tree("holds")
    case.register(tree / "notes", kind="vault")
    return tree


def _in_registration(case: Case) -> Path:
    return case.tree(parent=case.root)


def _in_data_folder(case: Case) -> Path:
    return case.tree(parent=case.tmp / "data")


def _recorded(case: Case) -> Path:
    tree = case.tree()
    case.insert("old", tree, state="removed")  # `path` is UNIQUE across removed rows too
    return tree


def _detached(case: Case) -> Path:
    return case.tree(detach=True)


def _plain(case: Case) -> Path:
    plain = case.home / "plain"
    plain.mkdir()
    return plain


def _bad_branch(case: Case) -> Path:
    return case.tree("t0", "feat/ä-x")


@pytest.mark.parametrize(
    ("make", "code"),
    [
        pytest.param(_main, "main_worktree", id="main-checkout"),
        pytest.param(_registered, "denied_location", id="registered-folder"),
        pytest.param(_claude, "denied_location", id="claude-worktrees"),
        pytest.param(_in_vault, "denied_location", id="in-a-vault"),
        pytest.param(_around_vault, "denied_location", id="around-a-vault"),
        pytest.param(_in_registration, "denied_location", id="in-a-registration"),
        pytest.param(_in_data_folder, "denied_location", id="in-the-data-folder"),
        pytest.param(_recorded, "already_managed", id="recorded-path"),
        pytest.param(_detached, "detached_head", id="detached"),
        pytest.param(_plain, "not_listed", id="not-listed"),
        pytest.param(_bad_branch, "invalid_branch", id="unnameable-branch"),
    ],
)
async def test_a_guarded_tree_refuses_before_any_write(
    tmp_path: Path, make: object, code: str
) -> None:
    case = _case(tmp_path)
    path = make(case)  # type: ignore[operator]
    assert await _refused(case, path) == code
    assert path.is_dir()


async def test_a_managed_row_refuses_as_already_managed(tmp_path: Path) -> None:
    case = _case(tmp_path, real=False)
    tree = case.tree()
    adopted = await case.adopt(tree)
    assert await _refused(case, tree) == "already_managed"
    row = case.store.get_worktree(adopted.worktree_id)
    assert row is not None and row["state"] == "ready" and tree.is_dir()


async def test_an_unreadable_admin_folder_takes_no_action(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path)
    tree = case.tree()
    monkeypatch.setattr(WorktreeService.__module__ + ".admin_dir", lambda _common, _tree: None)
    assert await _remove(case, tree) == OutsideRemoval("kept", "unknown_state")
    assert tree.is_dir() and case.rows() == []


async def test_a_foreign_git_pointer_runs_nothing_during_a_removal(tmp_path: Path) -> None:
    case = _case(tmp_path)
    (case.root / ".gitattributes").write_text("* filter=evil\n", encoding="utf-8")
    _git(case.root, "add", "-A")
    _git(case.root, "commit", "-q", "-m", "attributes")
    tree = case.tree()
    marker = tmp_path / "marker"
    foreign = tmp_path / "foreign"
    _git(tmp_path, "init", "-q", "-b", "main", str(foreign))
    _git(foreign, "config", "filter.evil.clean", f"touch {marker.as_posix()}; cat")
    (tree / ".git").unlink()
    (tree / ".git").write_text(f"gitdir: {(foreign / '.git').as_posix()}\n", encoding="utf-8")
    (tree / "a.txt").write_text("edited\n", encoding="utf-8")

    # Its `.git` does not point back at the repository's admin folder: nothing is renamed.
    assert await _remove(case, tree) == OutsideRemoval("kept", "unknown_state")
    assert not marker.exists() and (tree / "a.txt").is_file()
    assert case.rows() == []


async def test_a_folder_holding_another_repository_at_a_listed_path_is_kept(
    tmp_path: Path,
) -> None:
    """The owner deleted the worktree's folder by hand and made another repository at
    the same path, which Git still lists for the first one. Its `.git` and history stay."""
    case = _case(tmp_path)
    tree = case.tree()
    shutil.rmtree(tree)
    tree.mkdir()
    _git(tree, "init", "-q")
    _git(tree, "config", "user.email", "b@b")
    _git(tree, "config", "user.name", "b")
    (tree / "b.txt").write_text("other repo\n", encoding="utf-8")
    _git(tree, "add", "b.txt")
    _git(tree, "commit", "-qm", "only copy of this history")
    own = _git(tree, "rev-parse", "HEAD").strip()

    assert await _remove(case, tree) == OutsideRemoval("kept", "unknown_state")
    assert (tree / ".git").is_dir() and (tree / "b.txt").is_file()
    assert _git(tree, "rev-parse", "HEAD").strip() == own
    assert _listed(case, tree) and case.rows() == []


async def test_a_process_inside_keeps_the_tree(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path)
    tree = case.tree()
    monkeypatch.setattr(WorktreeService.__module__ + ".has_process_inside", lambda _path: True)
    assert await _remove(case, tree) == OutsideRemoval("kept", "in_use")
    assert tree.is_dir() and _listed(case, tree) and case.rows() == []


@pytest.mark.skipif(sys.platform != "win32", reason="Windows refuses the rename of an open tree")
async def test_an_open_file_inside_keeps_the_tree_on_windows(tmp_path: Path) -> None:
    case = _case(tmp_path)
    tree = case.tree()
    with (tree / "a.txt").open("rb"):
        assert await _remove(case, tree) == OutsideRemoval("kept", "in_use")
    assert tree.is_dir() and _listed(case, tree) and case.rows() == []
    assert not list(case.home.glob(".trash-*"))


async def test_kept_removal_leaves_no_chat_root(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path)
    tree = case.tree()
    (tree / "a.txt").write_text("edited\n", encoding="utf-8")
    real = worktree_archive.snapshot
    calls: list[Path] = []

    def moving(git: object, path: Path) -> worktree_archive.Snapshot:
        calls.append(path)
        snap = real(git, path)  # type: ignore[arg-type]
        return snap if len(calls) < 2 else worktree_archive.Snapshot("0" * 40, None, "", "")

    monkeypatch.setattr(worktree_archive, "snapshot", moving)

    assert await _remove(case, tree) == OutsideRemoval("kept", "changed")

    # Nothing was renamed and the tree is listed where it was: its just-saved archive and its
    # row go, so it is an outside tree again, never a chat root and never stuck.
    assert case.rows() == [] and _archives(case) == []
    assert tree.is_dir() and _listed(case, tree)
    assert (tree / "a.txt").read_text(encoding="utf-8") == "edited\n"


async def test_a_removal_kept_after_its_archive_leaves_an_outside_tree_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path)
    tree = case.tree()
    (tree / "a.txt").write_text("edited\n", encoding="utf-8")
    _git(case.root, "worktree", "lock", "--reason", "on a stick", str(tree))
    answers = iter([False, True])  # idle before the row, then busy once the archive is saved
    monkeypatch.setattr(
        WorktreeService.__module__ + ".has_process_inside", lambda _path: next(answers, False)
    )

    assert await _remove(case, tree, unlock=True) == OutsideRemoval("kept", "in_use")

    assert case.rows() == [] and _archives(case) == []
    assert tree.is_dir() and _listed(case, tree) and _lock_reason(case, tree) == "on a stick"
    assert await _remove(case, tree, unlock=True) == ARCHIVED


@pytest.mark.skipif(sys.platform != "win32", reason="Windows refuses the rename of an open tree")
async def test_an_open_dirty_tree_is_kept_with_no_row_or_archive_on_windows(
    tmp_path: Path,
) -> None:
    case = _case(tmp_path)
    tree = case.tree()
    (tree / "a.txt").write_text("edited\n", encoding="utf-8")
    with (tree / "a.txt").open("rb"):
        assert await _remove(case, tree) == OutsideRemoval("kept", "in_use")
    assert case.rows() == [] and _archives(case) == []
    assert await _remove(case, tree) == ARCHIVED


async def test_recovery_of_removal_row(tmp_path: Path) -> None:
    case = _case(tmp_path)
    present = case.tree("t0", "feat/a")
    gone = case.tree("t1", "feat/b")
    rows = {path: _removal_row(case, path) for path in (present, gone)}
    shutil.rmtree(gone)
    _git(case.root, "worktree", "prune")

    await case.service.recover()

    states = {path: case.store.get_worktree(worktree_id) for path, worktree_id in rows.items()}
    assert {path: row and row["state"] for path, row in states.items()} == {
        present: None,  # its row goes: an outside tree again, removable again
        gone: "removed",
    }
    assert await _remove(case, present) == REMOVED


async def test_recovery_settles_a_removal_renamed_aside_with_an_archive_and_keeps_an_adopted_one(
    tmp_path: Path,
) -> None:
    """Changed on purpose in 0.3.0: a removal cut short after its archive was saved and its tree
    renamed aside (or gone) has its work in the archive, so the launch unregisters the path and
    settles the row `removed`, its archive listed for restore. An adopted tree still in place
    is `ready` again."""
    case = _case(tmp_path, real=False)
    aside = case.tree("t0", "feat/a")
    gone = case.tree("t2", "feat/c")
    archived = [_removal_row(case, aside), _removal_row(case, gone)]
    for worktree_id in archived:
        _git(case.root, "update-ref", worktree_archive.PREFIX + worktree_id, "HEAD")
    os.rename(aside, aside.parent / f".trash-{archived[0]}")  # renamed aside, not yet deleted
    shutil.rmtree(gone)
    adopted = await case.adopt(case.tree("t1", "feat/b"))
    case.store.update_worktree_state(adopted.worktree_id, "ready", "removing", STAMP)

    await case.service.recover()

    for removed in archived:
        row = case.store.get_worktree(removed)
        assert row is not None and row["state"] == "removed"
    row = case.store.get_worktree(adopted.worktree_id)
    assert row is not None and row["state"] == "ready"
    assert sorted(_archives(case)) == sorted(archived)
    listed = case.service.archives(case.workspace_id)
    assert sorted(found.worktree_id for found in listed) == sorted(archived)
    assert not _listed(case, aside) and not _listed(case, gone)
    assert (aside.parent / f".trash-{archived[0]}").is_dir()
    assert _listed(case, Path(adopted.path))


async def test_recovery_drops_the_archive_of_a_removal_cut_short_with_its_tree_in_place(
    tmp_path: Path,
) -> None:
    case = _case(tmp_path, real=False)
    tree = case.tree("t0", "feat/a")
    (tree / "a.txt").write_text("edited\n", encoding="utf-8")
    worktree_id = _removal_row(case, tree)
    _save(case, tree, worktree_id)

    await case.service.recover()

    # Cut short after the archive was saved, nothing renamed: as a kept removal leaves it.
    assert case.store.get_worktree(worktree_id) is None and _archives(case) == []
    assert (tree / "a.txt").read_text(encoding="utf-8") == "edited\n" and _listed(case, tree)
    assert await _remove(case, tree) == ARCHIVED


async def test_recovery_keeps_an_archive_that_holds_work_its_outside_tree_does_not(
    tmp_path: Path,
) -> None:
    """As a Remove cut short leaves the half-restored tree of an earlier outside removal."""
    case = _case(tmp_path, real=False)
    tree = case.tree("t0", "feat/a")
    (tree / "a.txt").write_text("edited\n", encoding="utf-8")
    worktree_id = _removal_row(case, tree)
    _save(case, tree, worktree_id)
    (tree / "a.txt").unlink()

    await case.service.recover()

    row = case.store.get_worktree(worktree_id)
    assert row is not None and row["state"] == "kept"
    assert _archives(case) == [worktree_id]


async def test_recovery_keeps_an_archive_whose_ref_moved_since_it_was_listed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, real=False)
    tree = case.tree("t0", "feat/a")
    worktree_id = _removal_row(case, tree)
    ref = worktree_archive.PREFIX + worktree_id
    _save(case, tree, worktree_id)
    real = worktree_archive.list_archives

    def then_moved(git: Any, code_root: Path) -> list[worktree_archive.Archive]:
        listed = real(git, code_root)
        _git(case.root, "commit", "-q", "--allow-empty", "-m", "elsewhere")
        _git(case.root, "update-ref", ref, "HEAD")
        return listed

    monkeypatch.setattr(worktree_archive, "list_archives", then_moved)

    await case.service.recover()

    row = case.store.get_worktree(worktree_id)
    assert row is not None and row["state"] == "kept"  # compare-and-delete refused: it stays
    assert _archives(case) == [worktree_id]


def _save(case: Case, tree: Path, worktree_id: str) -> None:
    git = case.service._git
    snap = worktree_archive.snapshot(git, tree)
    worktree_archive.save(git, case.root, worktree_id, snap, branch=None)


def _removal_row(case: Case, tree: Path) -> str:
    """A row as `remove_outside` records it, left `removing` as a crash would leave it."""
    worktree_id = str(__import__("uuid").uuid4())
    row: WorktreeRow = {
        "worktree_id": worktree_id,
        "workspace_id": case.workspace_id,
        "path": str(tree),
        "branch": "feat/x",
        "base_oid": "0" * 40,
        "state": "removing",
        "created_at": STAMP,
        "updated_at": STAMP,
    }
    detail: WorktreeDetailRow = {
        "name": f"outside-{worktree_id[:8]}",
        "origin": "adopted",
        "owner_session": None,
        "purpose": "",
        "pinned": False,
    }
    case.store.insert_removal(row, detail)
    return worktree_id


def test_insert_removal_takes_only_a_removing_adopted_row(tmp_path: Path) -> None:
    from viki_agent.storage import StateError

    case = _case(tmp_path)
    base: WorktreeRow = {
        "worktree_id": "00000000-0000-4000-8000-000000000001",
        "workspace_id": case.workspace_id,
        "path": str(case.home / "wt"),
        "branch": "feat/x",
        "base_oid": "0" * 40,
        "state": "removing",
        "created_at": STAMP,
        "updated_at": STAMP,
    }
    detail: WorktreeDetailRow = {
        "name": "wt",
        "origin": "adopted",
        "owner_session": None,
        "purpose": "",
        "pinned": False,
    }
    for bad_row, bad_detail in (
        ({**base, "state": "ready"}, detail),
        (base, {**detail, "origin": "ui"}),
    ):
        with pytest.raises(StateError) as refused:
            case.store.insert_removal(bad_row, bad_detail)  # type: ignore[arg-type]
        assert refused.value.code == "invalid_input"
    case.store.insert_removal(base, detail)
    with pytest.raises(StateError) as taken:
        case.store.insert_removal({**base, "worktree_id": base["worktree_id"][:-1] + "2"}, detail)
    assert taken.value.code == "name_taken"
    with pytest.raises(StateError) as held:
        case.store.insert_removal(
            {**base, "worktree_id": base["worktree_id"][:-1] + "3"}, {**detail, "name": "wt2"}
        )
    assert held.value.code == "invalid_input"  # the path
    assert [row["state"] for row in case.store.worktrees_in_states(EVERY)] == ["removing"]


async def test_forget_unregisters_a_gone_folder_and_keeps_its_branch(tmp_path: Path) -> None:
    case = _case(tmp_path)
    tree = case.tree()
    (tree / "a.txt").write_text("committed\n", encoding="utf-8")
    _git(tree, "commit", "-q", "-am", "on the branch")
    tip = _branch(case, "feat/one")
    head = _head(case, tree)
    shutil.rmtree(tree)

    assert await _remove(case, tree, head=head) == OutsideRemoval("forgotten", None)
    assert not _listed(case, tree) and _branch(case, "feat/one") == tip
    assert case.rows() == []


async def test_forget_refuses_a_gone_unique_head(tmp_path: Path) -> None:
    case = _case(tmp_path)
    tree = case.tree(detach=True)
    (tree / "a.txt").write_text("only here\n", encoding="utf-8")
    _git(tree, "commit", "-q", "-am", "detached work")
    head = _head(case, tree)
    shutil.rmtree(tree)

    assert await _refused(case, tree, head=head) == "detached_head"
    assert _listed(case, tree)


async def test_forget_takes_a_gone_detached_head_another_ref_has(tmp_path: Path) -> None:
    case = _case(tmp_path)
    tree = case.tree(detach=True)
    head = _head(case, tree)
    shutil.rmtree(tree)

    assert await _remove(case, tree, head=head) == OutsideRemoval("forgotten", None)
    assert not _listed(case, tree)


async def test_forget_of_a_locked_gone_tree_needs_unlock(tmp_path: Path) -> None:
    case = _case(tmp_path)
    tree = case.tree()
    head = _head(case, tree)
    _git(case.root, "worktree", "lock", "--reason", "usb", str(tree))
    shutil.rmtree(tree)

    assert await _remove(case, tree, head=head) == OutsideRemoval("kept", "locked")
    assert _listed(case, tree)
    assert await _remove(case, tree, head=head, unlock=True) == OutsideRemoval("forgotten", None)
    assert not _listed(case, tree) and _branch(case, "feat/one") != ""


async def test_forget_keeps_a_record_git_does_not_call_prunable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path)
    tree = case.tree()
    head = _head(case, tree)
    shutil.rmtree(tree)
    module = sys.modules[WorktreeService.__module__]
    real = module.parse_worktree_list

    def unprunable(raw: str) -> dict[str, object]:
        return {key: replace(entry, prunable=False) for key, entry in real(raw).items()}

    monkeypatch.setattr(module, "parse_worktree_list", unprunable)

    assert await _remove(case, tree, head=head) == OutsideRemoval("kept", "changed")
    assert _listed(case, tree)


def _plant_pointer(case: Case, tree: Path) -> Path:
    """Point `tree`'s `.git` at a foreign repository whose clean filter touches the answered
    marker, with `a.txt` stat-dirty there, so an unpinned `status` in the tree runs it."""
    marker = case.tmp / "marker"
    foreign = _repo(case.tmp / "foreign")
    (foreign / "a.txt").write_text("alpha\n", encoding="utf-8")
    _commit(foreign, "first")
    _git(foreign, "config", "filter.evil.clean", f"touch {marker.as_posix()}; cat")
    os.utime(tree / "a.txt", ns=(1, 1))
    (tree / ".git").unlink()  # Git for Windows marks the file hidden, which blocks a write
    (tree / ".git").write_text(f"gitdir: {(foreign / '.git').as_posix()}\n", encoding="utf-8")
    return marker


def _evil_attributes(case: Case) -> None:
    (case.root / ".gitattributes").write_text("* filter=evil\n", encoding="utf-8")
    _git(case.root, "add", "-A")
    _git(case.root, "commit", "-q", "-m", "attributes")


async def test_the_windows_remove_of_an_adopted_tree_runs_no_planted_program(
    tmp_path: Path,
) -> None:
    case = _case(tmp_path, real=False)
    _evil_attributes(case)
    tree = case.tree()
    adopted = await case.adopt(tree)
    marker = _plant_pointer(case, tree)
    workspace = case.workspaces.get(case.workspace_id, kind="code")

    removal = await case.service.remove(
        adopted.worktree_id, workspace.policy_revision, workspace.root.physical_id
    )

    assert not marker.exists()
    assert removal.outcome == "kept" and tree.is_dir()  # Git refuses a pointer to elsewhere
    row = case.store.get_worktree(adopted.worktree_id)
    assert row is not None and row["state"] in ("ready", "kept")


async def test_the_windows_remove_of_an_adopted_tree_without_its_admin_takes_no_action(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path, real=False)
    tree = case.tree()
    adopted = await case.adopt(tree)
    monkeypatch.setattr(WorktreeService.__module__ + ".admin_dir", lambda _common, _tree: None)
    workspace = case.workspaces.get(case.workspace_id, kind="code")

    removal = await case.service.remove(
        adopted.worktree_id, workspace.policy_revision, workspace.root.physical_id
    )

    assert (removal.outcome, removal.reason) == ("kept", "unknown_state")
    assert tree.is_dir() and _listed(case, tree)
    row = case.store.get_worktree(adopted.worktree_id)
    assert row is not None and row["state"] == "ready"


async def test_the_restore_of_an_adopted_tree_runs_git_there_pinned(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    case = _case(tmp_path)
    tree = case.tree()
    (tree / "a.txt").write_text("edited\n", encoding="utf-8")
    assert await _remove(case, tree) == ARCHIVED
    [row] = case.rows()
    inside: list[tuple[str, ...]] = []
    real = winproc.git

    def spy(cwd: Any, *args: str, **kwargs: Any) -> str:
        if os.path.normcase(os.path.realpath(cwd)) == os.path.normcase(os.path.realpath(tree)):
            inside.append(args)
        return real(cwd, *args, **kwargs)

    monkeypatch.setattr(winproc, "git", spy)
    workspace = case.workspaces.get(case.workspace_id, kind="code")

    restored = await case.service.restore(
        row["worktree_id"], workspace.policy_revision, workspace.root.physical_id
    )

    assert restored.state == "ready"
    assert (tree / "a.txt").read_text(encoding="utf-8") == "edited\n"
    assert inside and all(any(a.startswith("--git-dir=") for a in args) for args in inside)


async def test_two_removals_of_one_path_admit_one(tmp_path: Path) -> None:
    case = _case(tmp_path)
    tree = case.tree()
    head = _head(case, tree)

    results = await asyncio.gather(
        _remove(case, tree, head=head), _remove(case, tree, head=head), return_exceptions=True
    )

    removed = [each for each in results if each == REMOVED]
    refused = [each for each in results if isinstance(each, WorktreeError)]
    assert len(removed) == 1 and len(refused) == 1, results
    assert refused[0].code in ("worktree_busy", "not_listed")
    assert len(case.rows()) == 1 and not tree.exists()


async def test_a_removal_racing_an_adopt_admits_one(tmp_path: Path) -> None:
    case = _case(tmp_path, real=False)
    tree = case.tree()
    head = _head(case, tree)

    results = await asyncio.gather(
        _remove(case, tree, head=head), case.adopt(tree), return_exceptions=True
    )

    failed = [each for each in results if isinstance(each, BaseException)]
    assert len(failed) == 1 and isinstance(failed[0], WorktreeError), results
    assert failed[0].code in ("already_managed", "not_listed")
    assert len(case.rows()) == 1
