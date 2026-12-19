"""`OutsideService.list` against real repositories: every worktree Git lists that the app did not
make, with its class and a dry verdict from a light probe (status and unpushed commits only, under
a total deadline). A planted `.git` pointer in a tree starts no program, an unreadable admin folder
reads `unreadable` with no Git run in that tree, and a listing writes nothing."""

from __future__ import annotations

import os
import shutil
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from tests.app.test_workspaces import OTHER_COMMAND
from tests.workspace_code.test_code_git import _commit, _git, _repo, needs_git
from tests.workspace_code.test_worktree_removal import Rig, _rig
from tests.workspace_code.test_worktrees import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
)
from viki_agent import winproc
from viki_agent.code import outside_worktrees, worktrees
from viki_agent.code.code_files import CodeError
from viki_agent.code.issues import GH_TIMEOUT_S
from viki_agent.code.merge_proof import NOT_PROVEN, PrAnswer, PrIndex
from viki_agent.code.outside_worktrees import OutsideListing, OutsideRow, OutsideService
from viki_agent.session import now_iso

pytestmark = needs_git

MANAGED_ID = "44444444-4444-4444-8444-444444444444"


def _tree(rig: Rig, name: str, *args: str, branch: str | None = None) -> Path:
    """A linked worktree of the project at `<tmp>/trees/<name>`, on a new branch `branch` (the
    name by default) unless `args` say otherwise (`--detach`)."""
    path = rig.repo.parent / "trees" / name
    path.parent.mkdir(exist_ok=True)
    flags = args or ("-b", branch or name)
    _git(rig.repo, "worktree", "add", "-q", *flags, str(path))
    return path


def _service(
    rig: Rig,
    *,
    clock: Callable[[], float] | None = None,
    admit: Callable[[Path], bool] = lambda _path: False,
    pr_index: Callable[[], PrIndex] | None = None,
) -> OutsideService:
    extra: dict[str, Any] = {} if clock is None else {"clock": clock}
    if pr_index is not None:
        extra["pr_index"] = pr_index
    return OutsideService(rig.store, rig.workspaces, rig.git, admit_adopt=admit, **extra)


def _list(rig: Rig, service: OutsideService | None = None) -> OutsideListing:
    return (service or _service(rig)).list(rig.workspace_id)


def _by_name(listing: OutsideListing) -> dict[str, OutsideRow]:
    return {Path(row.path).name: row for row in listing.rows}


def _head(path: Path) -> str:
    return _git(path, "rev-parse", "HEAD").strip()


def _commit_in(tree: Path, name: str) -> None:
    (tree / name).write_text(f"{name}\n", encoding="utf-8")
    _commit(tree, f"add {name}")


def _admin(tree: Path) -> Path:
    return Path(_git(tree, "rev-parse", "--path-format=absolute", "--git-dir").strip())


def _manage(rig: Rig, tree: Path) -> None:
    """A row of the app for `tree`, as a tree the app made."""
    stamp = now_iso()
    rig.store.insert_worktree(
        {
            "worktree_id": MANAGED_ID,
            "workspace_id": rig.workspace_id,
            "path": str(tree),
            "branch": tree.name,
            "base_oid": _head(tree),
            "state": "creating",
            "created_at": stamp,
            "updated_at": stamp,
        },
        limit=worktrees.MAX_WORKTREES,
    )
    rig.force(MANAGED_ID, "ready")


# --- classes and verdicts ---------------------------------------------------------------------


def test_list_names_every_class_and_verdict(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    clean = _tree(rig, "clean")
    dirty = _tree(rig, "dirty")
    (dirty / "a.txt").write_text("changed\n", encoding="utf-8")
    (dirty / "new.txt").write_text("new\n", encoding="utf-8")
    here = _tree(rig, "here")
    _commit_in(here, "only-here.txt")
    holds = _tree(rig, "holds", branch="master")
    gone = _tree(rig, "gone")
    gone_head = _head(gone)
    _git(rig.repo, "worktree", "lock", "--reason", "on a usb stick", str(gone))
    shutil.rmtree(gone)
    managed = _tree(rig, "managed")
    _manage(rig, managed)
    registered = _tree(rig, "registered")
    rig.workspaces.register_existing(OTHER_COMMAND, str(registered), kind="code")
    claude = rig.repo / ".claude" / "worktrees" / "agent"
    _git(rig.repo, "worktree", "add", "-q", "-b", "agent", str(claude))

    listing = _list(rig)
    rows = _by_name(listing)

    assert set(rows) == {"clean", "dirty", "here", "holds", "gone"}
    assert listing.claude_count == 1
    assert {"main", "master"} <= set(listing.base)
    expected = {
        "clean": ("outside", "merged", None, _head(clean)),
        "dirty": ("outside", "has_changes", 2, _head(dirty)),
        "here": ("outside", "only_here", 1, _head(here)),
        "holds": ("outside", "holds_base", None, _head(holds)),
        "gone": ("missing", "locked", None, gone_head),
    }
    for name, (kind, verdict, count, head) in expected.items():
        row = rows[name]
        assert (row.kind, row.verdict, row.count, row.head) == (kind, verdict, count, head), name
    assert rows["gone"].lock_reason == "on a usb stick"
    assert rows["gone"].forget and rows["gone"].unlock_needed and not rows["gone"].remove
    assert rows["clean"].branch == "clean"


def test_a_clean_tree_may_be_removed_or_adopted_as_admission_says(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    _tree(rig, "clean")

    refused = _by_name(_list(rig))["clean"]
    admitted = _by_name(_list(rig, _service(rig, admit=lambda _path: True)))["clean"]

    assert (refused.remove, refused.adopt, refused.forget, refused.unlock_needed) == (
        True,
        False,
        False,
        False,
    )
    assert (admitted.remove, admitted.adopt) == (True, True)


def test_admission_is_asked_only_for_a_tree_that_may_be_removed(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    _tree(rig, "clean")
    _tree(rig, "holds", branch="master")
    asked: list[str] = []

    def admit(path: Path) -> bool:
        asked.append(path.name)
        return True

    _list(rig, _service(rig, admit=admit))

    assert asked == ["clean"]


def test_a_locked_tree_that_is_present_reads_locked_and_needs_unlock(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    tree = _tree(rig, "locked")
    _git(rig.repo, "worktree", "lock", "--reason", "keep\x1b[31m me", str(tree))

    row = _by_name(_list(rig))["locked"]

    assert row.verdict == "locked"
    assert row.lock_reason == "keep [31m me"
    assert row.remove and row.unlock_needed


def test_a_folder_that_is_gone_reads_gone_and_may_be_forgotten(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    tree = _tree(rig, "vanished")
    shutil.rmtree(tree)

    row = _by_name(_list(rig))["vanished"]

    assert (row.kind, row.verdict) == ("missing", "gone")
    assert row.forget and not row.remove and not row.unlock_needed


def test_a_gone_detached_head_nothing_else_has_is_kept(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    unique = _tree(rig, "unique", "--detach")
    _commit_in(unique, "only.txt")
    shared = _tree(rig, "shared", "--detach")
    shutil.rmtree(unique)
    shutil.rmtree(shared)

    rows = _by_name(_list(rig))

    assert rows["unique"].verdict == "gone_unique"
    assert not rows["unique"].forget
    assert rows["shared"].verdict == "gone"
    assert rows["shared"].forget


def test_a_gone_tree_whose_admin_folder_cannot_be_found_offers_no_forget(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    sparse = _tree(rig, "sparse")
    _git(sparse, "sparse-checkout", "init", "--cone")  # writes `config.worktree` in its admin
    plain = _tree(rig, "plain")
    shutil.rmtree(sparse)
    shutil.rmtree(plain)

    rows = _by_name(_list(rig))

    # A Forget finds no admin folder for it (`admin_dir`), so the row offers none.
    assert (rows["sparse"].kind, rows["sparse"].verdict) == ("missing", "unreadable")
    assert not (rows["sparse"].remove or rows["sparse"].forget or rows["sparse"].unlock_needed)
    assert (rows["plain"].verdict, rows["plain"].forget) == ("gone", True)


def test_a_tree_with_a_submodule_reads_submodule_with_no_action_and_runs_nothing_in_it(
    tmp_path: Path,
) -> None:
    rig = _rig(tmp_path)
    _tree(rig, "plain")
    nested = _repo(tmp_path / "nested")
    (nested / "f.txt").write_text("x\n", encoding="utf-8")
    _commit(nested, "nested")
    _git(rig.repo, "update-index", "--add", "--cacheinfo", f"160000,{_head(nested)},sub")
    _git(rig.repo, "commit", "-q", "-m", "a gitlink")
    tree = _tree(rig, "with-sub")
    shutil.rmtree(tree / "sub", ignore_errors=True)
    _git(tmp_path, "clone", "-q", str(nested), str(tree / "sub"))
    marker = tmp_path / "marker"
    _git(tree / "sub", "config", "filter.evil.clean", f"touch {marker.as_posix()}; cat")
    (tree / "sub" / ".gitattributes").write_text("* filter=evil\n", encoding="utf-8")
    (tree / "sub" / "f.txt").write_text("y\n", encoding="utf-8")  # uncommitted, same gitlink
    os.utime(tree / "sub" / "f.txt", ns=(1, 1))

    rows = _by_name(_list(rig))

    # Pinned commands skip a dirty submodule, so its status alone would read `clean`.
    row = rows["with-sub"]
    assert (row.verdict, row.count) == ("submodule", None)
    assert not (row.remove or row.adopt or row.forget or row.unlock_needed)
    assert rows["plain"].verdict == "merged"
    assert not marker.exists()


def test_a_detached_tree_that_is_present_has_no_action(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    _tree(rig, "loose", "--detach")

    row = _by_name(_list(rig))["loose"]

    assert row.verdict == "detached"
    assert not (row.remove or row.adopt or row.forget or row.unlock_needed)


def test_a_row_names_its_ignored_entries_collapsed_and_counts_them_all(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    (rig.repo / ".gitignore").write_text("build/\ndocs/work/\n.env\n*.pyc\n", encoding="utf-8")
    _commit(rig.repo, "ignore")
    tree = _tree(rig, "keeps")
    (tree / "docs" / "work" / "deep").mkdir(parents=True)
    (tree / "docs" / "work" / "plan.md").write_text("the only copy\n", encoding="utf-8")
    (tree / "docs" / "work" / "deep" / "more.md").write_text("more\n", encoding="utf-8")
    (tree / ".env").write_text("LOCAL=1\n", encoding="utf-8")
    for index in range(1, 6):
        (tree / f"a{index}.pyc").write_bytes(b"\0")
    _tree(rig, "plain")

    rows = _by_name(_list(rig))
    row = rows["keeps"]

    assert (row.verdict, row.count, row.remove) == ("merged", None, True)  # not changes
    assert row.ignored_count == 7  # `docs/work/` is one entry, never walked into
    # `.env` is dot-prefixed, so it comes after the rest; each group keeps Git's order.
    assert row.ignored == ("a1.pyc", "a2.pyc", "a3.pyc", "a4.pyc", "a5.pyc")
    assert row.as_json()["ignored_count"] == 7
    assert row.as_json()["ignored"] == ["a1.pyc", "a2.pyc", "a3.pyc", "a4.pyc", "a5.pyc"]
    assert (rows["plain"].ignored_count, rows["plain"].ignored) == (0, ())


def test_a_row_names_the_ignored_entries_that_matter_before_caches_and_dependencies(
    tmp_path: Path,
) -> None:
    rig = _rig(tmp_path)
    (rig.repo / ".gitignore").write_text(
        ".linux-check/\n.pytest_cache/\n.ruff_cache/\n.venv/\n.env\n__pycache__/\n"
        "node_modules/\ndist/\nbuild/\ntarget/\nvenv/\n.cache/\ndocs/work/\n*.local\n",
        encoding="utf-8",
    )
    _commit(rig.repo, "ignore")
    tree = _tree(rig, "repo-like")
    for folder in (
        ".linux-check",
        ".pytest_cache",
        ".ruff_cache",
        ".venv",
        "docs/work",
        "frontend/node_modules",
        "frontend/dist",
        "src/pkg/__pycache__",
        "tools/build",
        "rust/target",
        "venv",
        "config/.cache",
    ):
        (tree / folder).mkdir(parents=True)
        (tree / folder / "x.txt").write_text("x\n", encoding="utf-8")
    (tree / ".env").write_text("LOCAL=1\n", encoding="utf-8")
    (tree / "notes.local").write_text("mine\n", encoding="utf-8")
    (tree / "config" / "app.local").write_text("mine\n", encoding="utf-8")

    row = _by_name(_list(rig))["repo-like"]

    assert row.ignored_count == 15  # every entry still counts
    assert row.ignored == (
        "config/app.local",
        "docs/work/",
        "notes.local",
        ".env",
        ".linux-check/",
    )


def test_ignored_entries_not_read_are_null_and_the_row_stays_removable(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    late = _tree(rig, "late")
    (late / "build").mkdir()
    (late / "build" / "out.bin").write_bytes(b"\0")
    gone = _tree(rig, "gone")
    shutil.rmtree(gone)

    rows = _by_name(_list(rig, _service(rig, clock=_late())))

    assert (rows["late"].verdict, rows["late"].remove) == ("not_checked", True)
    assert (rows["late"].ignored_count, rows["late"].ignored) == (None, ())
    assert rows["late"].as_json()["ignored_count"] is None
    assert (rows["gone"].ignored_count, rows["gone"].ignored) == (None, ())


def test_row_probes_only_the_tree_it_names(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    rig = _rig(tmp_path)
    one, two, three = (_tree(rig, name) for name in ("one", "two", "three"))
    (two / "a.txt").write_text("changed\n", encoding="utf-8")
    managed = _tree(rig, "managed")
    _manage(rig, managed)
    expected = _by_name(_list(rig))["two"]
    ran: list[str] = []
    real = winproc.git

    def spy(cwd: Any, *args: str, **kwargs: Any) -> str:
        ran.append(os.path.normcase(os.path.realpath(cwd)))
        return real(cwd, *args, **kwargs)

    monkeypatch.setattr(winproc, "git", spy)
    service = _service(rig)

    assert service.row(rig.workspace_id, str(two)) == expected
    assert expected.verdict == "has_changes"
    trees = {os.path.normcase(os.path.realpath(path)) for path in (one, two, three)}
    assert set(ran) & trees == {os.path.normcase(os.path.realpath(two))}
    assert service.row(rig.workspace_id, str(managed)) is None
    assert service.row(rig.workspace_id, str(rig.repo)) is None
    assert service.row(rig.workspace_id, str(tmp_path / "nowhere")) is None


def test_a_tree_in_the_apps_data_folder_is_protected(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    path = tmp_path / "data" / "elsewhere" / "tree"
    path.parent.mkdir(parents=True)
    _git(rig.repo, "worktree", "add", "-q", "-b", "inside", str(path))

    row = _by_name(_list(rig))["tree"]

    assert row.verdict == "protected"
    assert not (row.remove or row.adopt or row.forget)


def test_a_tree_on_the_branch_a_remote_head_names_holds_the_base(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    _git(rig.repo, "update-ref", "refs/remotes/origin/trunk", "HEAD")
    _git(rig.repo, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk")
    _tree(rig, "trunk")

    listing = _list(rig)

    assert _by_name(listing)["trunk"].verdict == "holds_base"
    assert "trunk" in listing.base


# --- Git in a tree the app did not make -------------------------------------------------------


def test_a_planted_git_pointer_starts_no_program(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    (rig.repo / ".gitattributes").write_text("* filter=evil\n", encoding="utf-8")
    _commit(rig.repo, "attributes")
    tree = _tree(rig, "planted")
    os.utime(tree / "a.txt", ns=(1, 1))  # so a status re-reads it
    marker = tmp_path / "marker"
    foreign = _repo(tmp_path / "foreign")
    (foreign / "a.txt").write_text("alpha\n", encoding="utf-8")
    _commit(foreign, "first")
    _git(foreign, "config", "filter.evil.clean", f"touch {marker.as_posix()}; cat")
    (tree / ".git").unlink()  # Git for Windows marks the file hidden, which blocks a write
    (tree / ".git").write_text(f"gitdir: {(foreign / '.git').as_posix()}\n", encoding="utf-8")

    row = _by_name(_list(rig))["planted"]

    assert row.verdict == "unreadable"  # its `.git` does not point back at its admin folder
    assert not (row.remove or row.adopt or row.forget)
    assert not marker.exists()


def test_a_folder_holding_another_repository_reads_unreadable_with_no_action(
    tmp_path: Path,
) -> None:
    """RV2-R1: the tree's folder was deleted by hand and another repository made at its path;
    Git still lists the path, but the folder's `.git` does not point back at its admin folder."""
    rig = _rig(tmp_path)
    tree = _tree(rig, "replaced")
    shutil.rmtree(tree)
    other = _repo(tree)
    (other / "b.txt").write_text("other\n", encoding="utf-8")
    _commit(other, "only copy")

    row = _by_name(_list(rig))["replaced"]

    assert (row.kind, row.verdict) == ("outside", "unreadable")
    assert not (row.remove or row.adopt or row.forget)


def test_an_unreadable_admin_folder_reads_unreadable_and_runs_no_git_there(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    tree = _tree(rig, "stray")
    admin = _admin(tree)
    shutil.copytree(admin, admin.parent / "copy")  # two admin folders name one tree: a doubt
    ran: list[str] = []
    real = winproc.git

    def spy(cwd: Any, *args: str, **kwargs: Any) -> str:
        ran.append(os.path.normcase(os.path.realpath(cwd)))
        return real(cwd, *args, **kwargs)

    monkeypatch.setattr(winproc, "git", spy)

    row = _by_name(_list(rig))["stray"]

    assert row.verdict == "unreadable"
    assert not (row.remove or row.adopt or row.forget)
    assert os.path.normcase(os.path.realpath(tree)) not in ran
    assert ran  # the project's own commands did run


def test_the_probe_is_read_only(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    rig = _rig(tmp_path)
    tree = _tree(rig, "clean")
    calls: list[tuple[str, ...]] = []
    real = winproc.git

    def spy(cwd: Any, *args: str, **kwargs: Any) -> str:
        calls.append(args)
        return real(cwd, *args, **kwargs)

    monkeypatch.setattr(winproc, "git", spy)

    _list(rig)

    status = next(args for args in calls if "status" in args)
    assert "--no-optional-locks" in status[: status.index("status")]
    assert not any("prune" in args or "remove" in args or "lock" in args for args in calls)
    assert tree.exists()


def test_a_listing_changes_nothing(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    clean = _tree(rig, "clean")
    gone = _tree(rig, "gone")
    shutil.rmtree(gone)
    before = (
        _git(rig.repo, "worktree", "list", "--porcelain"),
        sorted(p.name for p in (rig.repo / ".git" / "worktrees").iterdir()),
        rig.store.worktrees_in_states(("creating", "ready", "removing", "kept", "removed")),
        sorted(p.name for p in clean.iterdir()),
    )

    _list(rig)

    assert before == (
        _git(rig.repo, "worktree", "list", "--porcelain"),
        sorted(p.name for p in (rig.repo / ".git" / "worktrees").iterdir()),
        rig.store.worktrees_in_states(("creating", "ready", "removing", "kept", "removed")),
        sorted(p.name for p in clean.iterdir()),
    )
    assert (rig.repo / ".git" / "worktrees" / "gone").is_dir()  # nothing pruned


# --- deadline and failures --------------------------------------------------------------------


def _late() -> Callable[[], float]:
    """A clock that reads 0 once (the start) and is past the deadline ever after."""
    ticks = iter([0.0])
    return lambda: next(ticks, outside_worktrees.LIST_DEADLINE_S + 1)


def test_slow_probe_reads_not_checked(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    _tree(rig, "one")
    _tree(rig, "two")
    # The start, the gate before each tree's PR index fetch, then the first row; later reads are
    # past the deadline.
    ticks = iter([0.0, 0.0, 0.0, 0.0])

    def clock() -> float:
        return next(ticks, outside_worktrees.LIST_DEADLINE_S + 1)

    rows = _by_name(_list(rig, _service(rig, clock=clock)))

    assert sorted(row.verdict for row in rows.values()) == ["merged", "not_checked"]


def test_a_gone_detached_tree_not_reached_in_time_is_not_forgotten(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    shared = _tree(rig, "shared", "--detach")
    shutil.rmtree(shared)
    service = _service(rig, clock=_late())

    row = _by_name(_list(rig, service))["shared"]

    assert row.verdict == "not_checked"
    assert not row.forget


def test_a_row_not_checked_may_still_be_removed_by_a_later_full_check(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    _tree(rig, "one")
    service = _service(rig, clock=_late())

    row = _by_name(_list(rig, service))["one"]

    assert row.verdict == "not_checked"
    assert row.remove


def test_an_unreadable_listing_is_git_failed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    _tree(rig, "clean")

    def garbled(_raw: str) -> dict[str, Any]:
        raise ValueError("unknown field")

    monkeypatch.setattr(worktrees, "parse_worktree_list", garbled)

    with pytest.raises(CodeError) as refused:
        _list(rig)

    assert refused.value.code == "git_failed"


def test_an_untrusted_folder_is_refused_before_any_listing(tmp_path: Path) -> None:
    rig = _rig(tmp_path, trust=False)

    with pytest.raises(CodeError) as refused:
        _list(rig)

    assert refused.value.code == "trust_required"


# --- the merge proof --------------------------------------------------------------------------


class FakeIndex:
    """A `PrIndex` over fixed answers by branch. `events` is shared with a Git spy so a test can
    see when `fetch` ran; `on_fetch` runs inside it (a slow `gh`)."""

    def __init__(
        self,
        answers: dict[str, PrAnswer] | None = None,
        *,
        events: list[str] | None = None,
        on_fetch: Callable[[], None] | None = None,
        fail: str | None = None,
    ) -> None:
        self.answers = answers or {}
        self.events = events if events is not None else []
        self.on_fetch = on_fetch
        self.fail = fail
        self.fetched: list[tuple[Path, str]] = []
        self.asked: list[tuple[str, str]] = []
        self.runs = 0

    def factory(self) -> PrIndex:
        self.runs += 1
        return self

    def fetch(self, code_root: Path, branch: str) -> None:
        self.events.append("fetch")
        self.fetched.append((code_root, branch))
        if self.on_fetch is not None:
            self.on_fetch()
        if self.fail == "fetch":
            raise RuntimeError("gh is down")

    def answer(
        self, code_root: Path, branch: str, head: str, names: frozenset[str]
    ) -> PrAnswer | None:
        self.asked.append((branch, head))
        if self.fail == "answer":
            raise RuntimeError("the cache is broken")
        return self.answers.get(branch)


def _squash_merged(rig: Rig, name: str = "feat") -> Path:
    """A tree on `name` with two commits that `main` took as one squash commit."""
    tree = _tree(rig, name)
    (tree / "b.txt").write_text("feature\n", encoding="utf-8")
    _commit(tree, "feature one")
    (tree / "a.txt").write_text("feature\n", encoding="utf-8")
    _commit(tree, "feature two")
    _git(rig.repo, "merge", "--squash", name)
    _commit(rig.repo, f"squash {name}")
    return tree


def _conflict_on_main(rig: Rig) -> None:
    (rig.repo / "a.txt").write_text("main\n", encoding="utf-8")
    _commit(rig.repo, "main changes a.txt another way")


def _pushed(rig: Rig, name: str) -> None:
    """A remote-tracking ref for `name`, so its tree has no unpushed commit."""
    _git(rig.repo, "update-ref", f"refs/remotes/origin/{name}", name)


def _unmerged(rig: Rig, name: str = "side") -> Path:
    """A clean, pushed tree whose commit conflicts with `main`: no git proof can hold."""
    tree = _tree(rig, name)
    (tree / "a.txt").write_text("side\n", encoding="utf-8")
    _commit(tree, f"{name} changes a.txt")
    _conflict_on_main(rig)
    _pushed(rig, name)
    return tree


def _spy_git(monkeypatch: pytest.MonkeyPatch, events: list[str] | None = None) -> list[Any]:
    """Every Git call as (resolved cwd, args); a `status` goes into `events` too."""
    calls: list[Any] = []
    real = winproc.git

    def spy(cwd: Any, *args: str, **kwargs: Any) -> str:
        calls.append((os.path.normcase(os.path.realpath(cwd)), args))
        if events is not None and "status" in args:
            events.append("status")
        return real(cwd, *args, **kwargs)

    monkeypatch.setattr(winproc, "git", spy)
    return calls


def _proves(args: tuple[str, ...]) -> bool:
    """Whether a Git call is one of the merge proof's (the global options come first)."""
    return "merge-base" in args or "merge-tree" in args


def _proof_json(row: OutsideRow) -> tuple[object, object, object]:
    wire = row.as_json()
    return wire["merge"], wire["pr_number"], wire["pr_open"]


def test_a_tree_at_the_base_commit_reads_merged_by_git_proof(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    _tree(rig, "clean")

    row = _by_name(_list(rig))["clean"]

    assert (row.verdict, row.count, row.remove) == ("merged", None, True)
    assert (row.merge, row.pr_number, row.pr_open) == ("git", None, False)
    assert _proof_json(row) == ("git", None, False)


def test_a_squash_merged_tree_reads_merged_until_the_base_conflicts(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    _squash_merged(rig)
    _pushed(rig, "feat")

    merged = _by_name(_list(rig))["feat"]
    _conflict_on_main(rig)
    later = _by_name(_list(rig))["feat"]

    assert (merged.verdict, merged.merge, merged.remove) == ("merged", "git", True)
    assert (later.verdict, later.count, later.merge) == ("clean", None, None)
    assert later.remove


def test_an_unpushed_squash_merged_tree_reads_only_here(tmp_path: Path) -> None:
    """Its two commits are on no other ref, so the tree proof does not hold: Remove would
    archive it, and the list does not call it merged."""
    rig = _rig(tmp_path)
    _squash_merged(rig)

    row = _by_name(_list(rig))["feat"]

    assert (row.verdict, row.count, row.merge) == ("only_here", 2, None)


def test_a_reverted_experiment_on_no_other_ref_reads_only_here(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    tree = _tree(rig, "exp")
    (tree / "exp.py").write_text("an experiment\n", encoding="utf-8")
    _commit(tree, "experiment")
    (tree / "exp.py").unlink()
    _commit(tree, "revert experiment")
    (rig.repo / "z.txt").write_text("unrelated\n", encoding="utf-8")
    _commit(rig.repo, "main moves on")

    row = _by_name(_list(rig))["exp"]

    assert (row.verdict, row.count, row.merge) == ("only_here", 2, None)


def test_a_pushed_tree_that_is_not_proven_reads_clean_as_before(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    _unmerged(rig)

    row = _by_name(_list(rig))["side"]

    assert (row.verdict, row.count, row.remove) == ("clean", None, True)
    assert (row.merge, row.pr_number, row.pr_open) == (None, None, False)
    assert _proof_json(row) == (None, None, False)


def test_a_merged_pull_request_proves_a_tree_git_cannot(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    _unmerged(rig)
    index = FakeIndex({"side": PrAnswer(merged=7)})

    row = _by_name(_list(rig, _service(rig, pr_index=index.factory)))["side"]

    assert (row.verdict, row.merge, row.pr_number, row.pr_open) == ("merged", "pr", 7, False)
    assert row.remove
    assert _proof_json(row) == ("pr", 7, False)


def test_a_merged_pull_request_is_named_even_when_git_proved_first(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    _tree(rig, "clean")
    index = FakeIndex({"clean": PrAnswer(merged=3)})

    row = _by_name(_list(rig, _service(rig, pr_index=index.factory)))["clean"]

    assert (row.verdict, row.merge, row.pr_number) == ("merged", "pr", 3)


def test_an_open_pull_request_shows_on_a_tree_that_is_not_proven(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    _unmerged(rig)
    index = FakeIndex({"side": PrAnswer(open=5)})

    row = _by_name(_list(rig, _service(rig, pr_index=index.factory)))["side"]

    assert (row.verdict, row.merge, row.pr_number, row.pr_open) == ("clean", None, 5, True)
    assert _proof_json(row) == (None, 5, True)


def test_a_tree_with_changes_shows_its_open_pull_request_and_runs_no_git_proof(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    tree = _tree(rig, "dirty")
    (tree / "a.txt").write_text("changed\n", encoding="utf-8")
    index = FakeIndex({"dirty": PrAnswer(open=4)})
    calls = _spy_git(monkeypatch)

    row = _by_name(_list(rig, _service(rig, pr_index=index.factory)))["dirty"]

    assert (row.verdict, row.count) == ("has_changes", 1)
    assert (row.merge, row.pr_number, row.pr_open) == (None, 4, True)
    assert not any(_proves(args) for _cwd, args in calls)
    assert not any("%(tree)" in part for _cwd, args in calls for part in args)


def test_a_tree_with_changes_is_never_merged_even_when_its_pull_request_is(
    tmp_path: Path,
) -> None:
    rig = _rig(tmp_path)
    tree = _tree(rig, "dirty")
    (tree / "a.txt").write_text("changed\n", encoding="utf-8")
    index = FakeIndex({"dirty": PrAnswer(merged=6)})

    row = _by_name(_list(rig, _service(rig, pr_index=index.factory)))["dirty"]

    assert row.verdict == "has_changes"
    assert (row.merge, row.pr_number, row.pr_open) == (None, None, False)
    assert row.remove


def test_a_locked_tree_keeps_locked_and_carries_the_proof(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    tree = _tree(rig, "locked")
    _git(rig.repo, "worktree", "lock", "--reason", "keep me", str(tree))
    plain = _by_name(_list(rig))["locked"]
    index = FakeIndex({"locked": PrAnswer(merged=9)})

    row = _by_name(_list(rig, _service(rig, pr_index=index.factory)))["locked"]

    assert (plain.verdict, plain.merge, plain.pr_number) == ("locked", "git", None)
    assert (row.verdict, row.merge, row.pr_number, row.pr_open) == ("locked", "pr", 9, False)
    assert row.remove and row.unlock_needed
    assert _proof_json(row) == ("pr", 9, False)


def test_a_tree_the_list_cannot_judge_carries_no_proof(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    tree = _tree(rig, "stray")
    shutil.copytree(_admin(tree), _admin(tree).parent / "copy")  # an unreadable admin folder
    _tree(rig, "holds", branch="master")
    gone = _tree(rig, "gone")
    shutil.rmtree(gone)
    index = FakeIndex({name: PrAnswer(merged=1, open=2) for name in ("stray", "holds", "gone")})

    rows = _by_name(_list(rig, _service(rig, pr_index=index.factory)))

    assert rows["stray"].verdict == "unreadable"
    assert rows["holds"].verdict == "holds_base"
    assert rows["gone"].verdict == "gone"
    for row in rows.values():
        assert (row.merge, row.pr_number, row.pr_open) == (None, None, False), row.path
    assert [branch for _root, branch in index.fetched] == ["stray"]


def test_bases_are_read_once_and_the_index_runs_once_before_any_probe(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    for name in ("one", "two", "three"):
        _tree(rig, name)
    _tree(rig, "holds", branch="master")
    events: list[str] = []
    index = FakeIndex(events=events)
    calls = _spy_git(monkeypatch, events)

    listing = _list(rig, _service(rig, pr_index=index.factory))

    assert index.runs == 1
    assert sorted(branch for _root, branch in index.fetched) == ["one", "three", "two"]
    assert {root for root, _branch in index.fetched} == {rig.repo}
    assert events[:3] == ["fetch"] * 3  # every fetch precedes the first probe
    assert "status" in events[3:]
    bases = [args for _cwd, args in calls if any("%(tree)" in part for part in args)]
    assert len(bases) == 1
    assert sorted(branch for branch, _head in index.asked) == ["one", "three", "two"]
    assert len(listing.rows) == 4


def test_the_proof_runs_at_the_code_root_never_in_a_tree(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    tree = _tree(rig, "clean")
    calls = _spy_git(monkeypatch)

    row = _by_name(_list(rig))["clean"]

    assert row.verdict == "merged"
    proof = [(cwd, args) for cwd, args in calls if _proves(args)]
    assert proof
    root = os.path.normcase(os.path.realpath(rig.repo))
    assert {cwd for cwd, _args in proof} == {root}
    assert os.path.normcase(os.path.realpath(tree)) not in {cwd for cwd, _args in proof}
    assert not any(
        "--git-dir" in part or "--work-tree" in part for _cwd, args in proof for part in args
    )


def test_the_index_is_fetched_only_while_a_gh_wait_still_fits_the_deadline(
    tmp_path: Path,
) -> None:
    rig = _rig(tmp_path)
    _tree(rig, "clean")
    fits = FakeIndex()
    late = FakeIndex()
    edge = outside_worktrees.LIST_DEADLINE_S - GH_TIMEOUT_S

    def clock_at(elapsed: float) -> Callable[[], float]:
        ticks = iter([0.0])
        return lambda: next(ticks, elapsed)

    on_time = _by_name(_list(rig, _service(rig, clock=clock_at(edge), pr_index=fits.factory)))
    too_late = _by_name(_list(rig, _service(rig, clock=clock_at(edge + 1), pr_index=late.factory)))

    assert [branch for _root, branch in fits.fetched] == ["clean"]
    assert late.fetched == []
    assert on_time["clean"].verdict == "merged"
    # A proof by git still runs inside the deadline when the index was skipped.
    assert (too_late["clean"].verdict, too_late["clean"].merge) == ("merged", "git")


def test_a_wait_for_a_gh_slot_counts_against_the_deadline(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    _tree(rig, "one")
    now = [0.0]
    waits = FakeIndex(on_fetch=lambda: now.__setitem__(0, GH_TIMEOUT_S + 1))
    row = _by_name(_list(rig, _service(rig, clock=lambda: now[0], pr_index=waits.factory)))["one"]

    # The fetch waited, yet the 40 s budget had room left, so the row is still probed.
    assert (row.verdict, now[0]) == ("merged", GH_TIMEOUT_S + 1)

    now[0] = 0.0
    spent = FakeIndex(on_fetch=lambda: now.__setitem__(0, outside_worktrees.LIST_DEADLINE_S + 1))
    row = _by_name(_list(rig, _service(rig, clock=lambda: now[0], pr_index=spent.factory)))["one"]

    assert row.verdict == "not_checked"
    assert row.remove


def test_each_fetch_checks_the_deadline_and_the_rest_are_skipped(tmp_path: Path) -> None:
    """Every fetch costs more than `GH_TIMEOUT_S` here: the first fits, a second would pass the
    deadline, so no other runs, and every row is still probed inside it."""
    rig = _rig(tmp_path)
    for name in ("a", "b", "c"):
        _tree(rig, name)
    now = [0.0]

    def slow() -> None:
        now[0] += GH_TIMEOUT_S + 1

    index = FakeIndex(on_fetch=slow)
    rows = _by_name(_list(rig, _service(rig, clock=lambda: now[0], pr_index=index.factory)))

    assert len(index.fetched) == 1
    assert now[0] == GH_TIMEOUT_S + 1
    assert [rows[name].verdict for name in ("a", "b", "c")] == ["merged"] * 3


@pytest.mark.parametrize("fail", ["fetch", "answer"], ids=["fetch-fails", "answer-fails"])
def test_a_failing_index_leaves_the_rows_as_they_were(tmp_path: Path, fail: str) -> None:
    rig = _rig(tmp_path)
    _tree(rig, "clean")
    _unmerged(rig)
    plain = _list(rig)

    listing = _list(rig, _service(rig, pr_index=FakeIndex(fail=fail).factory))

    rows = _by_name(listing)
    assert (rows["side"].verdict, rows["side"].merge, rows["side"].pr_number) == (
        "clean",
        None,
        None,
    )
    assert rows["clean"].verdict == "merged"  # git still proves it
    assert listing == plain


def test_a_proof_that_fails_leaves_the_row_as_the_old_list_showed_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    _tree(rig, "clean")

    def failing(*_args: Any, **_kwargs: Any) -> Any:
        raise CodeError("git_failed")

    monkeypatch.setattr(outside_worktrees, "prove", failing)

    row = _by_name(_list(rig))["clean"]

    assert (row.verdict, row.merge, row.pr_number, row.pr_open) == ("clean", None, None, False)
    assert row.remove


def test_a_settings_refusal_from_the_proof_is_not_swallowed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    _tree(rig, "clean")

    def refused(*_args: Any, **_kwargs: Any) -> Any:
        raise CodeError("git_settings_changed")

    monkeypatch.setattr(outside_worktrees, "prove", refused)

    with pytest.raises(CodeError) as raised:
        _list(rig)

    assert raised.value.code == "git_settings_changed"


def test_row_gives_the_same_answer_for_its_one_tree_and_fetches_only_for_it(
    tmp_path: Path,
) -> None:
    rig = _rig(tmp_path)
    _squash_merged(rig)
    _unmerged(rig)
    _tree(rig, "other")
    answers = {"side": PrAnswer(merged=7), "feat": PrAnswer(open=2), "other": PrAnswer(open=8)}
    expected = _by_name(_list(rig, _service(rig, pr_index=FakeIndex(answers).factory)))
    one = FakeIndex(answers)

    for name in ("side", "feat", "other"):
        service = _service(rig, pr_index=one.factory)
        found = service.row(rig.workspace_id, str(rig.repo.parent / "trees" / name))
        assert found == expected[name], name

    assert [branch for _root, branch in one.fetched] == ["side", "feat", "other"]
    assert one.runs == 3
    assert (expected["side"].verdict, expected["side"].merge) == ("merged", "pr")
    assert (expected["feat"].verdict, expected["feat"].pr_open) == ("only_here", True)


def test_the_default_index_answers_nothing_so_the_list_runs_without_one(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    _squash_merged(rig)
    _unmerged(rig)

    service = OutsideService(rig.store, rig.workspaces, rig.git)
    rows = _by_name(service.list(rig.workspace_id))

    assert (rows["side"].verdict, rows["side"].merge) == ("clean", None)
    assert NOT_PROVEN.merge is None
