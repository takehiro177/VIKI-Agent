"""`WorktreeService.idle_trees` and `reclaim_in` (AC-5, AC-6): which worktrees Reclaim may touch,
and the guard it touches one under. Only an idle, unpinned work-home tree the app manages is
offered; every other `ready` row is skipped with its reason, and neither call fetches the pull
request index. `reclaim_in` runs its act under the spawn block and the whole-root lease, decides
the tree again under that lease, and moves the row's `updated_at` on while it stays `ready`.
Real repositories in `tmp_path`; the project folder comes through `project_folder`."""

from __future__ import annotations

import threading
from collections.abc import AsyncIterator, Callable
from contextlib import asynccontextmanager
from pathlib import Path
from types import SimpleNamespace

import pytest

from tests.app.test_workspaces import protected_at
from tests.workspace_code.test_code_git import _git
from tests.workspace_code.test_worktree_home_cleanup import (
    OLD,
    STAMP,
    Home,
    _home,
    _insert,
    _link,
)
from tests.workspace_code.test_worktree_removal import WINDOWS_ONLY
from tests.workspace_code.test_worktree_sweep import _age, bind_copy
from tests.workspace_code.test_worktrees import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    needs_git,
)
from viki_agent.code import worktrees
from viki_agent.code.code_git import CodeGit
from viki_agent.code.merge_proof import NoPrIndex, PrIndex
from viki_agent.code.worktree_rules import Facts
from viki_agent.code.worktrees import IdleTree, Worktree, WorktreeError
from viki_agent.storage import StateError
from viki_agent.vaults.vault_mutation import OrdinaryMutationRoot

AREA_BRANCH = "viki/20261003-cd34"  # a second auto-named branch for a second area tree


class Watch:
    """The rig's `in_use` and `pr_index` hooks: ids reported live, and every index made."""

    def __init__(self) -> None:
        self.live: set[str] = set()
        self.indexes = 0

    def in_use(self, worktree_id: str) -> bool:
        return worktree_id in self.live

    def pr_index(self) -> PrIndex:
        self.indexes += 1
        return NoPrIndex()


class Act:
    """A stand-in for Reclaim's deletion: records what it was given and what held meanwhile."""

    def __init__(self, home: Home, worktree_id: str, *, fail: bool = False) -> None:
        self.home = home
        self.worktree_id = worktree_id
        self.fail = fail
        self.calls: list[tuple[Path, Path, bool, bool]] = []
        self.answer = {"deleted": 2}

    def __call__(self, tree: Path, code_root: Path) -> dict[str, int]:
        roots = self.home.rig.roots
        on_loop = threading.current_thread() is threading.main_thread()
        self.calls.append((tree, code_root, roots.blocked(self.worktree_id), on_loop))
        if self.fail:
            raise RuntimeError("act failed")
        return self.answer


def _watched(tmp_path: Path) -> tuple[Home, Watch]:
    watch = Watch()
    return _home(tmp_path, in_use=watch.in_use, pr_index=watch.pr_index), watch


async def _idle(home: Home, name: str) -> Worktree:
    """A home tree idle past its tier, with an old `updated_at` so a bump shows."""
    worktree = await home.make(name)
    _age(Path(worktree.path), OLD)
    home.rig.store.update_worktree_state(worktree.worktree_id, "ready", "ready", STAMP)
    return worktree


def _updated_at(home: Home, worktree_id: str) -> str:
    row = home.rig.store.get_worktree(worktree_id)
    assert row is not None
    return row["updated_at"]


def _untouched(home: Home, act: Act, worktree_id: str) -> None:
    """No act ran, the row is `ready` with its old stamp, and no block or claim is left."""
    assert act.calls == []
    assert home.rig.state(worktree_id) == "ready"
    assert _updated_at(home, worktree_id) == STAMP
    assert not home.rig.roots.blocked(worktree_id)
    assert worktree_id not in home.rig.service._removing  # pyright: ignore[reportPrivateUsage]


@needs_git
async def test_idle_trees_offers_only_idle_unpinned_managed_work_home_trees(
    tmp_path: Path,
) -> None:
    home, watch = _watched(tmp_path)
    rig = home.rig
    clean = await _idle(home, "clean")
    dirty = await home.make("dirty")
    (Path(dirty.path) / "a.txt").write_text("edited\n", encoding="utf-8")
    _age(Path(dirty.path), OLD)
    pinned = await _idle(home, "pinned")
    rig.store.set_worktree_detail(pinned.worktree_id, pinned=True)
    live = await _idle(home, "live")
    watch.live.add(live.worktree_id)
    locked = await _idle(home, "locked")
    _git(rig.repo, "worktree", "lock", locked.path)
    recent = await home.make("recent")  # touched just now: inside its tier
    switched = await home.make("switched")
    _git(Path(switched.path), "checkout", "-q", "-b", "other")
    _age(Path(switched.path), OLD)
    copy = await rig.create()  # a Bot's copy in the private area
    _age(Path(copy.path), OLD)
    bind_copy(rig, copy.worktree_id)
    window = await rig.create(AREA_BRANCH)  # an unbound tree in the private area
    _age(Path(window.path), OLD)
    adopted = _insert(rig, home.folder / "taken", "taken", "adopted")
    rows = {row["worktree_id"]: row for row in rig.store.worktrees_in_states(("ready",))}

    trees, skips = await rig.service.idle_trees()

    code_root = rig.root().path
    assert trees == [
        IdleTree(rows[dirty.worktree_id], code_root),
        IdleTree(rows[clean.worktree_id], code_root),
    ]
    assert dict(skips) == {
        pinned.worktree_id: "pinned",
        live.worktree_id: "live",
        locked.worktree_id: "locked",
        recent.worktree_id: "recent",
        switched.worktree_id: "branch_changed",
        copy.worktree_id: "bot_chat",
        window.worktree_id: "outside_home",
        adopted: "outside_home",
    }
    assert len(skips) == len(dict(skips))
    assert watch.indexes == 0  # the pull request index is never made, so never fetched
    # Read-only: every row as it was, nothing blocked.
    assert {row["worktree_id"]: row for row in rig.store.worktrees_in_states(("ready",))} == rows
    assert not any(rig.roots.blocked(worktree_id) for worktree_id in rows)


@needs_git
async def test_idle_trees_past_its_deadline_skips_the_rest_unlooked_as_not_reached(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home, _watch = _watched(tmp_path)
    for name in ("one", "two", "three"):
        await _idle(home, name)
    clock = [0.0]
    monkeypatch.setattr(worktrees, "time", SimpleNamespace(monotonic=lambda: clock[0]))
    real = worktrees.inspect
    inspected: list[Path] = []

    def slow_inspect(git: CodeGit, tree: Path) -> Facts:
        inspected.append(tree)
        clock[0] += 10  # past the deadline before the next row
        return real(git, tree)

    monkeypatch.setattr(worktrees, "inspect", slow_inspect)

    trees, skips = await home.rig.service.idle_trees(deadline=5)

    assert len(inspected) == 1
    assert [str(found.row["path"]) for found in trees] == [str(inspected[0])]
    assert [reason for _id, reason in skips] == ["not_reached", "not_reached"]
    assert {worktree_id for worktree_id, _reason in skips}.isdisjoint(
        {found.row["worktree_id"] for found in trees}
    )


@needs_git
async def test_idle_trees_skips_a_tree_whose_project_folder_is_not_private(
    tmp_path: Path,
) -> None:
    home, _watch = _watched(tmp_path)
    (tmp_path / "via").mkdir()
    _link(tmp_path / "via" / home.slug, home.folder)  # named as the project, but a link
    linked = _insert(home.rig, tmp_path / "via" / home.slug / "lk", "lk", "cli")

    trees, skips = await home.rig.service.idle_trees()

    assert trees == [] and skips == [(linked, "unknown")]


@needs_git
async def test_idle_trees_skips_rows_it_cannot_place_as_unknown(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home, _watch = _watched(tmp_path)
    clean = await _idle(home, "clean")
    store = home.rig.store

    def unreadable(_ids: object) -> object:
        raise StateError("unavailable")

    monkeypatch.setattr(store, "worktree_details", unreadable)
    trees, skips = await home.rig.service.idle_trees()
    assert trees == [] and skips == [(clean.worktree_id, "unknown")]

    monkeypatch.setattr(store, "worktree_details", lambda _ids: {})  # a row without its detail
    trees, skips = await home.rig.service.idle_trees()
    assert trees == [] and skips == [(clean.worktree_id, "unknown")]


@needs_git
async def test_reclaim_in_acts_in_a_thread_under_the_spawn_block_and_bumps_updated_at(
    tmp_path: Path,
) -> None:
    home, watch = _watched(tmp_path)
    worktree = await _idle(home, "clean")
    act = Act(home, worktree.worktree_id)

    answer = await home.rig.service.reclaim_in(worktree.worktree_id, act)

    assert answer is act.answer
    assert act.calls == [(Path(worktree.path), home.rig.root().path, True, False)]
    assert home.rig.state(worktree.worktree_id) == "ready"
    assert _updated_at(home, worktree.worktree_id) > STAMP
    assert not home.rig.roots.blocked(worktree.worktree_id)
    assert worktree.worktree_id not in home.rig.service._removing  # pyright: ignore[reportPrivateUsage]
    assert watch.indexes == 0
    assert Path(worktree.path).is_dir()  # the guard itself deletes nothing


@needs_git
async def test_reclaim_in_answers_busy_and_leaves_the_other_holders_block(tmp_path: Path) -> None:
    home, _watch = _watched(tmp_path)
    worktree = await _idle(home, "clean")
    act = Act(home, worktree.worktree_id)
    service, roots = home.rig.service, home.rig.roots
    service._removing.add(worktree.worktree_id)  # pyright: ignore[reportPrivateUsage]
    roots.block(worktree.worktree_id)  # a removal under way holds both

    assert await service.reclaim_in(worktree.worktree_id, act) == "busy"

    assert act.calls == []
    assert roots.blocked(worktree.worktree_id)
    assert worktree.worktree_id in service._removing  # pyright: ignore[reportPrivateUsage]
    assert _updated_at(home, worktree.worktree_id) == STAMP


@needs_git
async def test_reclaim_in_answers_live_without_acting(tmp_path: Path) -> None:
    home, watch = _watched(tmp_path)
    worktree = await _idle(home, "clean")
    trees, _skips = await home.rig.service.idle_trees()
    assert [tree.row["worktree_id"] for tree in trees] == [worktree.worktree_id]
    watch.live.add(worktree.worktree_id)  # a check started after the preview
    act = Act(home, worktree.worktree_id)

    assert await home.rig.service.reclaim_in(worktree.worktree_id, act) == "live"

    _untouched(home, act, worktree.worktree_id)


@needs_git
async def test_reclaim_in_answers_live_for_a_posix_process_inside_as_remove_refuses(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home, _watch = _watched(tmp_path)
    worktree = await _idle(home, "clean")
    monkeypatch.setattr(worktrees, "sys", SimpleNamespace(platform="linux"))
    inspected: list[Path] = []

    def inside(tree: Path) -> bool:
        inspected.append(tree)
        return True

    monkeypatch.setattr(worktrees, "has_process_inside", inside)
    act = Act(home, worktree.worktree_id)

    assert await home.rig.service.reclaim_in(worktree.worktree_id, act) == "live"

    assert inspected == [Path(worktree.path)]
    _untouched(home, act, worktree.worktree_id)


def _change_on_lease(
    home: Home, change: Callable[[], None], monkeypatch: pytest.MonkeyPatch
) -> None:
    """Make `change` the first thing that happens once the service holds the whole-root lease,
    so only a verdict taken under the lease can see it."""
    service = home.rig.service
    real = service._lease  # pyright: ignore[reportPrivateUsage]

    @asynccontextmanager
    async def changed(root: OrdinaryMutationRoot) -> AsyncIterator[None]:
        async with real(root):
            change()
            yield

    monkeypatch.setattr(service, "_lease", changed)


@needs_git
@pytest.mark.parametrize(
    "change",
    [
        "recent",
        "pinned",
        "locked",
        "branch_changed",
        pytest.param("protected_inside", marks=WINDOWS_ONLY),
    ],
)
async def test_reclaim_in_decides_again_under_the_lease_and_answers_without_acting(
    tmp_path: Path, change: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    home, watch = _watched(tmp_path)
    worktree = await _idle(home, "clean")
    tree = Path(worktree.path)
    trees, _skips = await home.rig.service.idle_trees()
    assert [found.row["worktree_id"] for found in trees] == [worktree.worktree_id]

    def apply() -> None:
        if change == "recent":
            (tree / "new.txt").write_text("new\n", encoding="utf-8")
        elif change == "pinned":
            home.rig.store.set_worktree_detail(worktree.worktree_id, pinned=True)
        elif change == "locked":
            _git(home.rig.repo, "worktree", "lock", worktree.path)
        elif change == "protected_inside":  # below an ignored folder, where Git names nothing
            exclude = home.rig.repo / ".git" / "info" / "exclude"
            exclude.parent.mkdir(exist_ok=True)
            exclude.write_text("node_modules/\n", encoding="utf-8")
            private = tmp_path / "PrivateSrc"
            private.mkdir()
            protected_at(home.rig.workspaces, private)
            (tree / "node_modules").mkdir()
            private.rename(tree / "node_modules" / "Private")
            _age(tree, OLD)
        else:
            _git(tree, "checkout", "-q", "-b", "other")
            _age(tree, OLD)

    _change_on_lease(home, apply, monkeypatch)
    act = Act(home, worktree.worktree_id)

    assert await home.rig.service.reclaim_in(worktree.worktree_id, act) == change

    _untouched(home, act, worktree.worktree_id)
    assert watch.indexes == 0


@needs_git
async def test_reclaim_in_answers_unknown_for_a_tree_outside_the_work_home(
    tmp_path: Path,
) -> None:
    home, _watch = _watched(tmp_path)
    window = await home.rig.create()  # a window tree in the private area, idle and clean
    _age(Path(window.path), OLD)
    home.rig.store.update_worktree_state(window.worktree_id, "ready", "ready", STAMP)
    adopted = _insert(home.rig, home.folder / "taken", "taken", "adopted")
    home.rig.store.update_worktree_state(adopted, "ready", "ready", STAMP)

    for worktree_id in (window.worktree_id, adopted):
        act = Act(home, worktree_id)
        assert await home.rig.service.reclaim_in(worktree_id, act) == "unknown"
        _untouched(home, act, worktree_id)


@needs_git
async def test_reclaim_in_refuses_as_target_does(tmp_path: Path) -> None:
    home, _watch = _watched(tmp_path)
    copy = await home.rig.create()
    _age(Path(copy.path), OLD)
    bind_copy(home.rig, copy.worktree_id)
    gone = "00000000-0000-4000-8000-0000000000aa"

    for worktree_id, code in ((copy.worktree_id, "bot_copy_root"), (gone, "unknown_worktree")):
        act = Act(home, worktree_id)
        with pytest.raises(WorktreeError) as refused:
            await home.rig.service.reclaim_in(worktree_id, act)
        assert refused.value.code == code
        assert act.calls == [] and not home.rig.roots.blocked(worktree_id)


@needs_git
async def test_a_failing_act_lifts_the_block_and_leaves_updated_at(tmp_path: Path) -> None:
    home, _watch = _watched(tmp_path)
    worktree = await _idle(home, "clean")
    act = Act(home, worktree.worktree_id, fail=True)

    with pytest.raises(RuntimeError):
        await home.rig.service.reclaim_in(worktree.worktree_id, act)

    assert len(act.calls) == 1
    assert home.rig.state(worktree.worktree_id) == "ready"
    assert _updated_at(home, worktree.worktree_id) == STAMP
    assert not home.rig.roots.blocked(worktree.worktree_id)
    assert worktree.worktree_id not in home.rig.service._removing  # pyright: ignore[reportPrivateUsage]
