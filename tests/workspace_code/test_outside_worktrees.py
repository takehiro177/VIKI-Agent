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
) -> OutsideService:
    extra: dict[str, Any] = {} if clock is None else {"clock": clock}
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
        "clean": ("outside", "clean", None, _head(clean)),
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
    assert rows["plain"].verdict == "clean"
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

    assert (row.verdict, row.count, row.remove) == ("clean", None, True)  # not changes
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

    assert row.verdict == "clean"
    assert not marker.exists()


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
    ticks = iter([0.0, 0.0])  # the start, then the first row; later reads are past the deadline

    def clock() -> float:
        return next(ticks, outside_worktrees.LIST_DEADLINE_S + 1)

    rows = _by_name(_list(rig, _service(rig, clock=clock)))

    assert sorted(row.verdict for row in rows.values()) == ["clean", "not_checked"]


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
