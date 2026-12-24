"""Move in: an adopted tree moves into the work home (`WorktreeService.move`) with Git's own
`worktree move` and its row takes the new path and name. One test per refusal with the tree, its
Git registration and the row left as they were, a refused Git move putting the row back, the
launch's recovery after a crash on either side of Git's move, and the removal's claim and spawn
block held while a move waits. Real Git repositories in `tmp_path`."""

from __future__ import annotations

import asyncio
import os
import uuid
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import pytest

from tests.workspace_code.test_code_git import _git, _repo
from tests.workspace_code.test_outside_adopt import LATER, Case, _case
from tests.workspace_code.test_worktrees import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    needs_git,
)
from viki_agent.code.session_roots import SessionRoots
from viki_agent.code.worktrees import (
    OutsideRemoval,
    Worktree,
    WorktreeError,
    WorktreeService,
    worktree_area,
)
from viki_agent.session import now_iso
from viki_agent.storage import WorktreeDetailRow
from viki_agent.vaults.vault_mutation import MutationCoordinator
from viki_agent.vaults.workspace_mutation import WorkspaceMutationResolver

pytestmark = needs_git
SESSION = "33333333-3333-4333-8333-333333333333"
OWNER = "11111111-1111-4111-8111-111111111111"
HANG_GUARD_S = 30.0  # a guard on events that fire in milliseconds, never a bound on real work


@dataclass
class FakeActor:
    live: bool


@dataclass
class Rig:
    case: Case
    folder: Path
    actors: dict[str, FakeActor] = field(default_factory=dict)
    in_use: set[str] = field(default_factory=set)
    transcripts: set[str] = field(default_factory=set)

    async def adopt(self, name: str = "wt", branch: str = "feat/one") -> tuple[Worktree, Path]:
        tree = self.case.tree(name, branch)
        return await self.case.adopt(tree), tree

    async def move(self, worktree_id: str, name: str = "moved") -> Worktree:
        workspace = self.case.workspaces.get(self.case.workspace_id, kind="code")
        return await self.case.service.move(
            worktree_id, name, workspace.policy_revision, workspace.root.physical_id
        )

    def listing(self) -> str:
        return _git(self.case.root, "worktree", "list", "--porcelain")

    def row(self, worktree_id: str) -> tuple[str, str, str, str]:
        """The row's path, name, state and origin."""
        found = self.case.store.get_worktree(worktree_id)
        assert found is not None
        detail = self.case.detail(worktree_id)
        return found["path"], detail["name"], found["state"], detail["origin"]

    async def refusal(self, worktree_id: str, name: str = "moved") -> str:
        """The code `move` refuses with; the row, Git's listing and the folders are as before
        and the spawn block is released again."""
        before = (
            self.row(worktree_id),
            self.listing(),
            sorted(p.name for p in self.folder.iterdir()),
        )
        with pytest.raises(WorktreeError) as refused:
            await self.move(worktree_id, name)
        after = (
            self.row(worktree_id),
            self.listing(),
            sorted(p.name for p in self.folder.iterdir()),
        )
        assert after == before
        assert not self.case.service._roots.blocked(worktree_id)
        return refused.value.code

    def session_in(self, worktree: Worktree) -> None:
        self.case.store.put_session_root(
            {
                "session_id": SESSION,
                "workspace_id": self.case.workspace_id,
                "worktree_id": worktree.worktree_id,
                "display_root": worktree.path,
                "created_at": now_iso(),
            }
        )

    def put(self, name: str, path: Path, *, origin: str, state: str = "ready") -> str:
        """A row made straight in the store, of any origin."""
        worktree_id = str(uuid.uuid4())
        detail: WorktreeDetailRow = {
            "name": name,
            "origin": origin,  # type: ignore[typeddict-item]
            "owner_session": OWNER if origin == "cli" else None,
            "purpose": "",
            "pinned": False,
        }
        self.case.store.insert_worktree(
            {
                "worktree_id": worktree_id,
                "workspace_id": self.case.workspace_id,
                "path": str(path),
                "branch": f"held/{name}",
                "base_oid": "0" * 40,
                "state": "creating",
                "created_at": now_iso(),
                "updated_at": now_iso(),
            },
            limit=1000,
            detail=detail,
        )
        if state != "creating":
            self.case.store.update_worktree_state(worktree_id, "creating", state, now_iso())
        return worktree_id


def _rig(
    tmp_path: Path,
    *,
    project_folder: Callable[[str], tuple[Path, Path] | None] | None = None,
    enabled: bool = False,
) -> Rig:
    case = _case(tmp_path, work_home=str(tmp_path / "work"))
    placed = case.projects.place_for(case.workspace_id)
    assert placed is not None
    rig = Rig(case, placed[0])
    roots = SessionRoots(case.store, case.workspaces, exists=lambda _: False, actor=rig.actors.get)
    git = case.git
    case.service = WorktreeService(
        case.store,
        case.workspaces,
        git,
        MutationCoordinator(),
        WorkspaceMutationResolver(case.workspaces, git_available=lambda: True),
        roots,
        area=worktree_area(tmp_path / "data"),
        in_use=lambda worktree_id: worktree_id in rig.in_use,
        enabled=lambda: enabled,
        now=lambda: LATER,
        project_folder=project_folder or case.projects.place_for,
        admit_adopt=case.projects.admit_adopt,
        has_transcripts=lambda path: str(path) in rig.transcripts,
    )
    return rig


# --- the move -----------------------------------------------------------------------------------


async def test_move_in_moves_the_tree_and_the_row_takes_its_new_path_and_name(
    tmp_path: Path,
) -> None:
    rig = _rig(tmp_path)
    worktree, tree = await rig.adopt()
    (tree / "dirty.txt").write_text("untracked\n", encoding="utf-8")
    (tree / "a.txt").write_text("edited\n", encoding="utf-8")
    new = rig.folder / "moved"

    moved = await rig.move(worktree.worktree_id)

    assert (moved.worktree_id, moved.path, moved.state) == (worktree.worktree_id, str(new), "ready")
    assert not tree.exists() and new.is_dir()
    assert (new / "dirty.txt").read_text(encoding="utf-8") == "untracked\n"  # no copy, no loss
    assert (new / "a.txt").read_text(encoding="utf-8") == "edited\n"
    assert rig.row(worktree.worktree_id) == (str(new), "moved", "ready", "adopted")
    assert _git(new, "rev-parse", "--abbrev-ref", "HEAD").strip() == "feat/one"
    assert not (rig.folder / ".scratch" / "moved").exists()  # a moved-in tree has no scratch
    assert Path(new).resolve() in {
        Path(line.removeprefix("worktree ")).resolve()
        for line in rig.listing().splitlines()
        if line.startswith("worktree ")
    }
    assert not rig.case.service._roots.blocked(worktree.worktree_id)


async def test_a_moved_tree_stays_adopted_uncounted_and_is_never_swept(tmp_path: Path) -> None:
    rig = _rig(tmp_path, enabled=True)
    worktree, _tree = await rig.adopt()
    held = rig.case.service.slots_left()
    await rig.move(worktree.worktree_id)

    assert rig.case.service.slots_left() == held
    await rig.case.service.sweep()
    assert Path(rig.row(worktree.worktree_id)[0]).is_dir()
    assert rig.row(worktree.worktree_id)[2:] == ("ready", "adopted")
    [view] = rig.case.service.views(workspace_id=rig.case.workspace_id)[0]
    assert (view.name, view.origin, view.scratch) == ("moved", "adopted", None)


# --- refusals ----------------------------------------------------------------------------------


async def test_an_invalid_name_is_refused_before_anything(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree, _tree = await rig.adopt()

    assert await rig.refusal(worktree.worktree_id, "Not A Name") == "invalid_name"


async def test_a_ui_row_is_not_adopted(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree_id = rig.put("made", rig.case.home / "made", origin="ui")

    assert await rig.refusal(worktree_id) == "not_adopted"


async def test_a_cli_row_is_not_adopted(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree_id = rig.put("made", rig.folder / "made", origin="cli")

    assert await rig.refusal(worktree_id) == "not_adopted"


async def test_a_bot_copy_is_refused(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree_id = rig.put("made", rig.case.home / "made", origin="bot")

    assert await rig.refusal(worktree_id) == "bot_copy_root"


@pytest.mark.parametrize("state", ["creating", "removing", "kept", "removed"])
async def test_only_a_ready_row_moves(tmp_path: Path, state: str) -> None:
    rig = _rig(tmp_path)
    worktree_id = rig.put("held", rig.case.home / "held", origin="adopted", state=state)

    assert await rig.refusal(worktree_id) == "worktree_not_ready"


async def test_an_unknown_row_is_refused(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    with pytest.raises(WorktreeError) as refused:
        await rig.move("00000000-0000-4000-8000-000000000000")
    assert refused.value.code == "unknown_worktree"


async def test_a_locked_tree_is_refused_and_stays_locked(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree, tree = await rig.adopt()
    _git(rig.case.root, "worktree", "lock", "--reason", "keep me", str(tree))

    assert await rig.refusal(worktree.worktree_id) == "locked"
    assert tree.is_dir() and "locked keep me" in rig.listing()


async def test_a_tree_with_a_submodule_is_refused(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree, tree = await rig.adopt()
    oid = _git(tree, "rev-parse", "HEAD").strip()
    _git(tree, "update-index", "--add", "--cacheinfo", f"160000,{oid},sub")

    assert await rig.refusal(worktree.worktree_id) == "submodule"


async def test_a_tree_with_an_embedded_repository_is_refused(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree, tree = await rig.adopt()
    inner = _repo(tree / "inner")
    (inner / "x.txt").write_text("x\n", encoding="utf-8")
    _git(inner, "add", "-A")
    _git(inner, "commit", "-q", "-m", "inner")

    assert await rig.refusal(worktree.worktree_id) == "embedded_repo"


async def test_a_tree_with_an_operation_in_progress_is_refused(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree, tree = await rig.adopt()
    marker = Path(
        _git(tree, "rev-parse", "--path-format=absolute", "--git-path", "MERGE_HEAD").strip()
    )
    marker.write_text(_git(tree, "rev-parse", "HEAD"), encoding="utf-8")

    assert await rig.refusal(worktree.worktree_id) == "in_progress"


async def test_a_name_a_row_holds_is_taken(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    first, _ = await rig.adopt("one", "feat/one")
    second, _ = await rig.adopt("two", "feat/two")
    await rig.move(first.worktree_id, "moved")

    assert await rig.refusal(second.worktree_id, "moved") == "name_taken"


async def test_move_in_keeps_the_adopted_trees_own_name(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree, _tree = await rig.adopt(branch="feat/one")
    own = rig.row(worktree.worktree_id)[1]
    assert own == "one"  # `_adopt_names`: the branch's last segment
    assert not (rig.folder / own).exists()  # nothing at the destination

    moved = await rig.move(worktree.worktree_id, own)

    assert moved.path == str(rig.folder / own)
    assert rig.row(worktree.worktree_id)[:3] == (str(rig.folder / own), own, "ready")


async def test_another_rows_name_stays_taken_beside_the_own_name_rule(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    one, _ = await rig.adopt("a", "feat/one")
    two, _ = await rig.adopt("b", "feat/two")

    assert await rig.refusal(one.worktree_id, rig.row(two.worktree_id)[1]) == "name_taken"


async def test_a_destination_that_exists_is_taken(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree, _tree = await rig.adopt()
    (rig.folder / "moved").mkdir()

    assert await rig.refusal(worktree.worktree_id) == "name_taken"


async def test_a_destination_made_while_the_move_waits_is_taken_and_left_as_it_was(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A folder that appears at the destination after the first checks, under the lease and
    before Git (Git would move the tree into it): `name_taken`, the folder holds only its own
    files, and the row and the tree are as they were."""
    rig = _rig(tmp_path)
    worktree, tree = await rig.adopt()
    service = rig.case.service
    destination = rig.folder / "moved"
    real = service._move_checked

    def checked(code_root: Path, row: Any) -> None:
        real(code_root, row)
        destination.mkdir()
        (destination / "secret.md").write_bytes(b"mine\n")

    monkeypatch.setattr(service, "_move_checked", checked)

    with pytest.raises(WorktreeError) as refused:
        await rig.move(worktree.worktree_id)

    assert refused.value.code == "name_taken"
    assert sorted(p.name for p in destination.iterdir()) == ["secret.md"]
    assert rig.row(worktree.worktree_id) == (str(tree), "one", "ready", "adopted")
    assert tree.is_dir()
    assert not service._roots.blocked(worktree.worktree_id)


async def test_a_project_without_a_usable_work_home_is_refused(tmp_path: Path) -> None:
    rig = _rig(tmp_path, project_folder=lambda _workspace_id: None)
    worktree, _tree = await rig.adopt()

    assert await rig.refusal(worktree.worktree_id) == "work_home_unusable"


async def test_another_volume_is_refused(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    rig = _rig(tmp_path)
    worktree, _tree = await rig.adopt()
    real = os.stat

    def other_volume(path: str | Path, *args: object, **kwargs: object) -> os.stat_result:
        found = real(path, *args, **kwargs)  # type: ignore[arg-type]
        if Path(path) != rig.folder:
            return found
        return os.stat_result(
            (found.st_mode, found.st_ino, found.st_dev + 1, found.st_nlink, found.st_uid,
             found.st_gid, found.st_size, int(found.st_atime), int(found.st_mtime),
             int(found.st_ctime))
        )  # fmt: skip

    monkeypatch.setattr(os, "stat", other_volume)
    assert await rig.refusal(worktree.worktree_id) == "other_volume"


async def test_a_live_chat_refuses_and_releases_the_block(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree, _tree = await rig.adopt()
    rig.session_in(worktree)
    rig.actors[SESSION] = FakeActor(live=True)

    assert await rig.refusal(worktree.worktree_id) == "worktree_in_use"
    assert await rig.case.service._roots.resolve(SESSION) == Path(worktree.path)


async def test_a_live_check_or_terminal_refuses(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree, _tree = await rig.adopt()
    rig.in_use.add(worktree.worktree_id)

    assert await rig.refusal(worktree.worktree_id) == "worktree_in_use"


async def test_a_chat_keyed_to_the_old_path_is_refused(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree, _tree = await rig.adopt()
    rig.session_in(worktree)  # not live: still keyed to the old path

    assert await rig.refusal(worktree.worktree_id) == "has_chats"


async def test_a_transcript_keyed_to_the_old_path_is_refused(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree, tree = await rig.adopt()
    rig.transcripts.add(str(tree))

    assert await rig.refusal(worktree.worktree_id) == "has_chats"


# --- Git refuses ---------------------------------------------------------------------------------


async def test_failed_git_move_reverts_row(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    rig = _rig(tmp_path)
    worktree, tree = await rig.adopt()
    real = rig.case.git.git

    def refuse(root: Path, *args: str, **kwargs: Any) -> str:
        if "move" in args:
            raise RuntimeError("fatal: refused")
        return real(root, *args, **kwargs)

    monkeypatch.setattr(rig.case.git, "git", refuse)

    assert await rig.refusal(worktree.worktree_id) == "git_failed"

    assert rig.row(worktree.worktree_id) == (str(tree), "one", "ready", "adopted")
    assert tree.is_dir() and not (rig.folder / "moved").exists()


async def test_a_move_cut_short_after_the_rename_still_settles_the_row(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    worktree, _tree = await rig.adopt()
    real = rig.case.git.git

    def timed_out(root: Path, *args: str, **kwargs: Any) -> str:
        done = real(root, *args, **kwargs)
        if "move" in args:
            raise RuntimeError("cut short after the rename")
        return done

    monkeypatch.setattr(rig.case.git, "git", timed_out)

    moved = await rig.move(worktree.worktree_id)

    assert rig.row(worktree.worktree_id) == (str(rig.folder / "moved"), "moved", "ready", "adopted")
    assert moved.path == str(rig.folder / "moved")


# --- recovery ------------------------------------------------------------------------------------


async def test_recovery_finishes_a_move_whose_row_write_was_lost(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree, tree = await rig.adopt()
    new = rig.folder / "moved"
    store = rig.case.store
    store.move_worktree(
        worktree.worktree_id, "ready", "creating", path=str(new), name="moved", stamp=now_iso()
    )
    _git(rig.case.root, "worktree", "move", str(tree), str(new))  # the app died here

    await rig.case.service.recover()

    assert rig.row(worktree.worktree_id) == (str(new), "moved", "ready", "adopted")
    assert new.is_dir() and not tree.exists()


async def test_recovery_after_a_crash_before_gits_move_leaves_the_tree_outside(
    tmp_path: Path,
) -> None:
    rig = _rig(tmp_path)
    worktree, tree = await rig.adopt()
    rig.case.store.move_worktree(
        worktree.worktree_id,
        "ready",
        "creating",
        path=str(rig.folder / "moved"),
        name="moved",
        stamp=now_iso(),
    )  # the app died before Git moved anything

    await rig.case.service.recover()

    assert rig.case.store.get_worktree(worktree.worktree_id) is None
    assert tree.is_dir() and not (rig.folder / "moved").exists()
    again = await rig.case.adopt(tree)  # outside again, so adoptable again
    assert again.path == str(tree)


async def test_forget_refuses_the_old_path_of_a_move_git_left_half_done(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    worktree, tree = await rig.adopt()
    new = rig.folder / "moved"
    head = _git(tree, "rev-parse", "HEAD").strip()
    admin = Path(_git(tree, "rev-parse", "--path-format=absolute", "--git-dir").strip())
    rig.case.store.move_worktree(
        worktree.worktree_id, "ready", "creating", path=str(new), name="moved", stamp=now_iso()
    )
    os.rename(tree, new)  # Git renamed the folder and was killed before it rewrote `gitdir`
    assert "prunable" in rig.listing()  # Git itself calls the old path's record prunable
    workspace = rig.case.workspaces.get(rig.case.workspace_id, kind="code")

    removal = await rig.case.service.remove_outside(
        rig.case.workspace_id,
        workspace.policy_revision,
        workspace.root.physical_id,
        str(tree),
        head=head,
        ignored_count=None,
    )

    assert removal == OutsideRemoval("kept", "changed")
    assert admin.is_dir()  # the live, moved tree keeps its admin folder
    assert _git(new, "rev-parse", "--abbrev-ref", "HEAD").strip() == "feat/one"


# --- the removal's claim and spawn block ---------------------------------------------------------


async def test_a_remove_and_a_second_move_are_busy_while_a_move_waits(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig = _rig(tmp_path)
    worktree, tree = await rig.adopt()
    service = rig.case.service
    entered, release = asyncio.Event(), asyncio.Event()
    real = service._roots.live_in

    async def held_live_in(worktree_id: str) -> bool:
        if not entered.is_set():
            entered.set()
            await release.wait()
        return await real(worktree_id)

    monkeypatch.setattr(service._roots, "live_in", held_live_in)
    first = asyncio.create_task(rig.move(worktree.worktree_id))
    await asyncio.wait_for(entered.wait(), HANG_GUARD_S)
    workspace = rig.case.workspaces.get(rig.case.workspace_id, kind="code")

    assert service._roots.blocked(worktree.worktree_id)
    with pytest.raises(WorktreeError) as removal:
        await service.remove(
            worktree.worktree_id, workspace.policy_revision, workspace.root.physical_id
        )
    assert removal.value.code == "worktree_busy"
    with pytest.raises(WorktreeError) as second:
        await rig.move(worktree.worktree_id, "other")
    assert second.value.code == "worktree_busy"
    assert tree.is_dir()  # nothing moved yet

    release.set()
    assert (await asyncio.wait_for(first, HANG_GUARD_S)).path == str(rig.folder / "moved")
    assert not service._roots.blocked(worktree.worktree_id)


async def test_two_moves_to_one_name_admit_exactly_one(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    one, _ = await rig.adopt("one", "feat/one")
    two, _ = await rig.adopt("two", "feat/two")

    results = await asyncio.gather(
        rig.move(one.worktree_id, "shared"),
        rig.move(two.worktree_id, "shared"),
        return_exceptions=True,
    )

    moved = [each for each in results if isinstance(each, Worktree)]
    refused = [each for each in results if isinstance(each, WorktreeError)]
    assert len(moved) == 1 and [each.code for each in refused] == ["name_taken"]
    assert (rig.folder / "shared").is_dir()
    assert {rig.row(one.worktree_id)[0], rig.row(two.worktree_id)[0]} - {
        str(rig.folder / "shared")
    } != set()
