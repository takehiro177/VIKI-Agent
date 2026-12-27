"""`WorktreeService.set_detail` and `done` (AC-13): a worktree's purpose and pin, and the end of its
work: `done` removes a clean tree, archives one with changes or unpushed commits and keeps its
branch, skips the idle window, acts with cleanup off, and refuses a pinned, Bot-copy, busy, live,
unmanaged or not-ready row, leaving the tree, its scratch and its row as they were. Real
repositories in `tmp_path`; the project folder comes through `project_folder`."""

from __future__ import annotations

import asyncio
import os
import shutil
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from tests.app.test_workspaces import make_junction
from tests.workspace_code.test_code_git import _commit, _git
from tests.workspace_code.test_worktree_home_cleanup import Home, _home, _insert
from tests.workspace_code.test_worktree_removal import WINDOWS_ONLY
from tests.workspace_code.test_worktree_sweep import (
    Prs,
    _archive,
    _branches,
    _vault_intact,
    _vault_moved_in,
    baseline,
    bind_copy,
    change_on_resolve,
    change_settings,
    push_commit,
)
from tests.workspace_code.test_worktrees import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    deleted,
    needs_git,
)
from viki_agent.code import worktrees
from viki_agent.code.merge_proof import PrAnswer
from viki_agent.code.worktree_rules import Decision
from viki_agent.code.worktrees import MAX_PURPOSE, Worktree, WorktreeError, WorktreeView
from viki_agent.storage import StateError


async def _done(home: Home, worktree_id: str) -> Decision:
    decision = await home.rig.service.done(worktree_id)
    await deleted(home.rig.service)
    return decision


async def _refusal(home: Home, worktree_id: str) -> str:
    with pytest.raises(WorktreeError) as refused:
        await _done(home, worktree_id)
    return refused.value.code


def _unchanged(home: Home, worktree: Worktree) -> None:
    """The tree, its scratch, its row, its branch and its block as `done` found them."""
    assert Path(worktree.path).is_dir()
    assert home.rig.state(worktree.worktree_id) == "ready"
    assert worktree.branch in _branches(home.rig)
    assert _archive(home.rig, worktree.worktree_id) == ""
    assert not home.rig.roots.blocked(worktree.worktree_id)


def _view(home: Home, worktree_id: str) -> WorktreeView:
    found = home.rig.service.view(worktree_id)
    assert found is not None
    return found


async def _set(home: Home, worktree_id: str, **kwargs: Any) -> WorktreeView:
    return await home.rig.service.set_detail(worktree_id, **kwargs)


async def _set_refusal(home: Home, worktree_id: str, **kwargs: Any) -> str:
    with pytest.raises(WorktreeError) as refused:
        await _set(home, worktree_id, **kwargs)
    return refused.value.code


@needs_git
async def test_set_detail_sets_the_purpose_and_the_pin_and_answers_the_view(
    tmp_path: Path,
) -> None:
    home = _home(tmp_path)
    worktree = await home.make()
    before = _view(home, worktree.worktree_id)

    both = await _set(home, worktree.worktree_id, purpose="fix the login", pinned=True)

    assert (both.purpose, both.pinned) == ("fix the login", True)
    assert both == _view(home, worktree.worktree_id)
    assert both.updated_at == before.updated_at  # a detail is no activity
    only_pin = await _set(home, worktree.worktree_id, pinned=False)
    assert (only_pin.purpose, only_pin.pinned) == ("fix the login", False)
    cleared = await _set(home, worktree.worktree_id, purpose="")
    assert (cleared.purpose, cleared.pinned) == ("", False)
    assert cleared.name == "proof-1" and cleared.owner_session == before.owner_session


@needs_git
async def test_set_detail_with_nothing_to_set_changes_nothing_but_still_checks_the_row(
    tmp_path: Path,
) -> None:
    home = _home(tmp_path)
    worktree = await home.make()
    before = _view(home, worktree.worktree_id)

    assert await _set(home, worktree.worktree_id) == before
    assert await _set_refusal(home, "no-such-id") == "unknown_worktree"


@needs_git
async def test_set_detail_refuses_an_unknown_and_a_removed_row(tmp_path: Path) -> None:
    home = _home(tmp_path)
    worktree = await home.make()
    assert await _set_refusal(home, "00000000-0000-4000-8000-000000000001", pinned=True) == (
        "unknown_worktree"
    )
    for expected, state in (("ready", "removing"), ("removing", "removed")):
        home.rig.store.update_worktree_state(
            worktree.worktree_id, expected, state, "2026-11-02T00:00:00.000Z"
        )

    assert await _set_refusal(home, worktree.worktree_id, pinned=True) == "worktree_not_ready"
    assert not _view(home, worktree.worktree_id).pinned


@needs_git
async def test_set_detail_refuses_a_bot_copy_by_origin_or_by_binding(tmp_path: Path) -> None:
    home = _home(tmp_path)
    by_origin = _insert(home.rig, home.folder / "bot-made", "bot-made", "bot")
    bound = await home.rig.create()  # a window-shaped row that a Bot copy binding names
    bind_copy(home.rig, bound.worktree_id)
    former = await home.rig.create("viki/20261003-cd34")
    bind_copy(home.rig, former.worktree_id, "former")

    for worktree_id in (by_origin, bound.worktree_id, former.worktree_id):
        assert await _set_refusal(home, worktree_id, purpose="x", pinned=True) == "bot_copy_root"
        view = _view(home, worktree_id)
        assert (view.purpose, view.pinned) == ("", False)


@needs_git
@pytest.mark.parametrize(
    "purpose", ["x" * (MAX_PURPOSE + 1), "two\nlines", "tab\there", "\x00", "bell\x07"]
)
async def test_set_detail_refuses_an_invalid_purpose_before_any_write(
    tmp_path: Path, purpose: str
) -> None:
    home = _home(tmp_path)
    worktree = await home.make()
    await _set(home, worktree.worktree_id, purpose="kept")

    assert await _set_refusal(home, worktree.worktree_id, purpose=purpose, pinned=True) == (
        "invalid_purpose"
    )

    view = _view(home, worktree.worktree_id)
    assert (view.purpose, view.pinned) == ("kept", False)
    japanese = "決済\u3000画面の修正 \U0001f469\u200d\U0001f4bb"
    assert (await _set(home, worktree.worktree_id, purpose=japanese)).purpose == japanese
    assert (await _set(home, worktree.worktree_id, purpose="x" * MAX_PURPOSE)).purpose == (
        "x" * MAX_PURPOSE
    )


@needs_git
@pytest.mark.parametrize(
    ("raised", "code"),
    [
        ("conflict", "worktree_not_ready"),  # removed between the read and the write
        ("busy", "worktree_busy"),  # being removed between the read and the write
        ("not_found", "unknown_worktree"),
        ("invalid_input", "invalid_purpose"),
        ("unavailable", "unavailable"),
    ],
)
async def test_set_detail_names_a_refusal_of_the_store_by_its_own_code(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, raised: str, code: str
) -> None:
    home = _home(tmp_path)
    worktree = await home.make()

    def refusing(*_args: Any, **_kwargs: Any) -> None:
        raise StateError(raised)

    monkeypatch.setattr(home.rig.store, "set_worktree_detail", refusing)

    assert await _set_refusal(home, worktree.worktree_id, pinned=True) == code


@needs_git
async def test_set_detail_on_a_row_being_removed_is_worktree_busy_and_changes_nothing(
    tmp_path: Path,
) -> None:
    home = _home(tmp_path)
    worktree = await home.make()
    home.rig.store.update_worktree_state(
        worktree.worktree_id, "ready", "removing", "2026-11-02T00:00:00.000Z"
    )

    assert await _set_refusal(home, worktree.worktree_id, pinned=True) == "worktree_busy"
    assert await _set_refusal(home, worktree.worktree_id, purpose="late") == "worktree_busy"

    view = _view(home, worktree.worktree_id)
    assert (view.purpose, view.pinned) == ("", False)


@needs_git
async def test_a_pin_set_during_the_probe_keeps_the_tree_its_scratch_and_the_row(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The owner pins after the verdict was read but before the act: `done` re-reads the pin
    under the lease and keeps everything."""
    home = _home(tmp_path, enabled=lambda: False)
    worktree = await home.make()
    note = home.write_scratch("proof-1")
    real = worktrees.inspect
    store = home.rig.store

    def inspect_then_pin(git: Any, tree: Path) -> Any:
        facts = real(git, tree)
        store.set_worktree_detail(worktree.worktree_id, pinned=True)
        return facts

    monkeypatch.setattr(worktrees, "inspect", inspect_then_pin)

    assert await _refusal(home, worktree.worktree_id) == "pinned"

    _unchanged(home, worktree)
    assert note.exists()
    assert store.worktree_details([worktree.worktree_id])[worktree.worktree_id]["pinned"]


@needs_git
async def test_set_detail_names_an_unreadable_store_unavailable(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = _home(tmp_path)
    worktree = await home.make()

    def unreadable(*_args: Any, **_kwargs: Any) -> Any:
        raise StateError("unavailable")

    monkeypatch.setattr(home.rig.store, "worktree_details", unreadable)

    assert await _set_refusal(home, worktree.worktree_id, pinned=True) == "unavailable"


@needs_git
async def test_done_removes_a_clean_tree_at_once_with_cleanup_off_and_its_scratch_and_branch(
    tmp_path: Path,
) -> None:
    home = _home(tmp_path, enabled=lambda: False)  # cleanup off; the tree is minutes old
    worktree = await home.make()
    note = home.write_scratch("proof-1")

    decision = await _done(home, worktree.worktree_id)

    assert (decision.worktree_id, decision.action, decision.reason) == (
        worktree.worktree_id,
        "remove",
        "merged",
    )
    assert not Path(worktree.path).exists() and not note.exists()
    assert home.names() == [".scratch"] and list(home.scratch_root.iterdir()) == []
    assert home.rig.state(worktree.worktree_id) == "removed"
    assert _branches(home.rig) == {"main"}
    assert _archive(home.rig, worktree.worktree_id) == ""
    assert not home.rig.roots.blocked(worktree.worktree_id)


@needs_git
@pytest.mark.parametrize("change", ["unpushed", "dirty"])
async def test_done_archives_a_tree_with_work_in_it_and_keeps_its_branch(
    tmp_path: Path, change: str
) -> None:
    home = _home(tmp_path)
    worktree = await home.make()
    tree = Path(worktree.path)
    (tree / "a.txt").write_text("committed\n", encoding="utf-8")
    if change == "unpushed":
        _commit(tree, "work")
    else:
        (tree / "new.txt").write_text("new\n", encoding="utf-8")
    note = home.write_scratch("proof-1")

    decision = await _done(home, worktree.worktree_id)

    assert (decision.action, decision.reason) == ("archive", change)
    archive = _archive(home.rig, worktree.worktree_id)
    assert archive != ""
    assert _git(home.rig.repo, "show", f"{archive}:a.txt") == "committed\n"
    assert "note.txt" not in _git(home.rig.repo, "ls-tree", "-r", "--name-only", archive)
    assert "viki/proof-1" in _branches(home.rig)
    if change == "unpushed":
        assert _git(home.rig.repo, "show", "viki/proof-1:a.txt") == "committed\n"
    assert not tree.exists() and not note.exists()
    assert home.rig.state(worktree.worktree_id) == "removed"
    assert not home.rig.roots.blocked(worktree.worktree_id)


@needs_git
async def test_done_archives_a_tree_whose_work_only_a_merge_ours_driver_hides(
    tmp_path: Path,
) -> None:
    """The branch's pushed CHANGELOG entry is on no base, though merging with the repository's
    `merge=ours` driver would give the base's own tree: archived, its branch kept."""
    home = _home(tmp_path)
    repo = home.rig.repo
    _git(repo, "config", "merge.ours.driver", "true")
    (repo / ".gitattributes").write_bytes(b"CHANGELOG.md merge=ours\n")
    (repo / "CHANGELOG.md").write_bytes(b"v1\n")
    _commit(repo, "changelog")
    worktree = await home.make()
    tree = Path(worktree.path)
    (tree / "CHANGELOG.md").write_bytes(b"v1\n- the branch's own entry\n")
    _commit(tree, "branch work")
    head = _git(tree, "rev-parse", "HEAD").strip()
    _git(repo, "update-ref", f"refs/remotes/origin/{worktree.branch}", head)
    (repo / "CHANGELOG.md").write_bytes(b"v1\n- main's entry\n")
    _commit(repo, "main moves on")

    decision = await _done(home, worktree.worktree_id)

    assert (decision.action, decision.reason) == ("archive", "not_merged")
    assert worktree.branch in _branches(home.rig)


@needs_git
async def test_done_finishes_a_window_tree_in_the_private_area_too(tmp_path: Path) -> None:
    home = _home(tmp_path)
    window = await home.rig.create()

    decision = await _done(home, window.worktree_id)

    assert (decision.action, decision.reason) == ("remove", "merged")
    assert not Path(window.path).exists()
    assert home.rig.state(window.worktree_id) == "removed"


@needs_git
async def test_done_unregisters_a_tree_whose_folder_was_deleted_by_hand(tmp_path: Path) -> None:
    home = _home(tmp_path)
    worktree = await home.make()
    shutil.rmtree(worktree.path)

    decision = await _done(home, worktree.worktree_id)

    assert (decision.action, decision.reason) == ("remove", "missing")
    assert home.rig.state(worktree.worktree_id) == "removed"
    assert "viki/proof-1" in _branches(home.rig)


@needs_git
async def test_two_done_calls_at_once_finish_the_tree_once(tmp_path: Path) -> None:
    home = _home(tmp_path)
    worktree = await home.make()

    results = await asyncio.gather(
        _done(home, worktree.worktree_id),
        _done(home, worktree.worktree_id),
        return_exceptions=True,
    )

    finished = [result for result in results if isinstance(result, Decision)]
    refused = [result for result in results if isinstance(result, WorktreeError)]
    assert len(finished) == 1 and len(refused) == 1, results
    assert refused[0].code in {"worktree_busy", "worktree_not_ready"}
    assert (finished[0].action, finished[0].reason) == ("remove", "merged")
    assert not Path(worktree.path).exists()
    assert home.rig.state(worktree.worktree_id) == "removed"


@needs_git
async def test_done_refuses_a_pinned_tree_until_it_is_unpinned(tmp_path: Path) -> None:
    home = _home(tmp_path)
    worktree = await home.make()
    (Path(worktree.path) / "a.txt").write_text("edited\n", encoding="utf-8")
    await _set(home, worktree.worktree_id, pinned=True)

    assert await _refusal(home, worktree.worktree_id) == "pinned"

    assert Path(worktree.path).is_dir() and home.scratch("proof-1").is_dir()
    assert home.rig.state(worktree.worktree_id) == "ready"
    assert _archive(home.rig, worktree.worktree_id) == ""
    await _set(home, worktree.worktree_id, pinned=False)
    assert (await _done(home, worktree.worktree_id)).action == "archive"


@needs_git
async def test_done_archives_a_tree_whose_changed_file_is_dated_1601(tmp_path: Path) -> None:
    home = _home(tmp_path)
    worktree = await home.make()
    edited = Path(worktree.path) / "a.txt"
    edited.write_text("edited\n", encoding="utf-8")
    os.utime(edited, (-11_644_400_000, -11_644_400_000))  # Windows cannot convert such a time
    assert (await _done(home, worktree.worktree_id)).action == "archive"


@needs_git
async def test_done_refuses_a_bot_copy_by_origin_or_by_binding(tmp_path: Path) -> None:
    home = _home(tmp_path)
    by_origin = _insert(home.rig, home.folder / "bot-made", "bot-made", "bot")
    bound = await home.rig.create()
    bind_copy(home.rig, bound.worktree_id)
    former = await home.rig.create("viki/20261003-cd34")
    bind_copy(home.rig, former.worktree_id, "former")

    assert await _refusal(home, by_origin) == "bot_copy_root"
    for copy in (bound, former):
        assert await _refusal(home, copy.worktree_id) == "bot_copy_root"
        _unchanged(home, copy)
    assert home.rig.state(by_origin) == "ready"


@needs_git
async def test_done_refuses_an_unknown_and_a_not_ready_row(tmp_path: Path) -> None:
    home = _home(tmp_path)
    assert await _refusal(home, "00000000-0000-4000-8000-000000000001") == "unknown_worktree"
    moves = {"removing": ["removing"], "kept": ["kept"], "removed": ["removing", "removed"]}
    for name, path in moves.items():
        worktree = await home.make(name)
        previous = "ready"
        for state in path:
            home.rig.store.update_worktree_state(
                worktree.worktree_id, previous, state, "2026-11-02T00:00:00.000Z"
            )
            previous = state

        assert await _refusal(home, worktree.worktree_id) == "worktree_not_ready"

        assert Path(worktree.path).is_dir() and home.rig.state(worktree.worktree_id) == name


@needs_git
async def test_done_refuses_a_row_the_app_does_not_manage(tmp_path: Path) -> None:
    home = _home(tmp_path)
    folder = tmp_path / "adopted-folder"
    folder.mkdir()
    (folder / "tree").mkdir()
    adopted = _insert(home.rig, folder / "tree", "tree", "adopted")

    assert await _refusal(home, adopted) == "adopted"

    assert (folder / "tree").is_dir() and home.rig.state(adopted) == "ready"


@needs_git
@pytest.mark.parametrize("when", ["before", "under-the-lease"])
async def test_done_names_changed_git_settings_and_the_sweep_does_not_raise(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, when: str
) -> None:
    home = _home(tmp_path)
    worktree = await home.make()
    baseline(home.rig)
    if when == "before":
        change_settings(home.rig.repo)
    else:
        change_on_resolve(home.rig, monkeypatch, 2)  # 1: the folder's load, 2: the lease wait

    assert await _refusal(home, worktree.worktree_id) == "git_settings_changed"

    _unchanged(home, worktree)
    decisions = await home.rig.service.sweep()
    assert [(d.action, d.reason) for d in decisions] == [("keep", "unknown")]
    _unchanged(home, worktree)


@needs_git
async def test_done_refuses_a_tree_in_use_by_a_check_or_terminal(tmp_path: Path) -> None:
    live: set[str] = set()
    home = _home(tmp_path, in_use=lambda worktree_id: worktree_id in live)
    worktree = await home.make()
    live.add(worktree.worktree_id)

    assert await _refusal(home, worktree.worktree_id) == "worktree_in_use"

    _unchanged(home, worktree)
    assert home.scratch("proof-1").is_dir()


@needs_git
async def test_done_asks_the_chats_that_are_done_there_to_leave_and_the_sweep_does_not(
    tmp_path: Path,
) -> None:
    live: set[str] = set()

    async def leave(worktree_id: str) -> None:
        live.remove(worktree_id)

    home = _home(tmp_path, in_use=lambda worktree_id: worktree_id in live, leave=leave)
    worktree = await home.make()
    live.add(worktree.worktree_id)
    [swept] = await home.rig.service.sweep()
    assert swept.action == "keep" and live == {worktree.worktree_id}
    assert (await _done(home, worktree.worktree_id)).action == "remove"
    assert not live and not Path(worktree.path).exists()


@needs_git
async def test_done_refuses_a_check_that_starts_after_the_verdict(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    live: set[str] = set()
    home = _home(tmp_path, in_use=lambda worktree_id: worktree_id in live)
    worktree = await home.make()
    real = worktrees.inspect

    def inspect_then_start(git: Any, tree: Path) -> Any:
        facts = real(git, tree)
        live.add(worktree.worktree_id)
        return facts

    monkeypatch.setattr(worktrees, "inspect", inspect_then_start)

    assert await _refusal(home, worktree.worktree_id) == "worktree_in_use"

    _unchanged(home, worktree)


@needs_git
async def test_done_refuses_a_tree_a_process_has_open(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = _home(tmp_path)
    worktree = await home.make()
    monkeypatch.setattr(worktrees, "has_process_inside", lambda _tree: True)

    assert await _refusal(home, worktree.worktree_id) == "in_use"

    _unchanged(home, worktree)
    assert home.scratch("proof-1").is_dir()


@needs_git
async def test_done_refuses_while_the_folder_is_leased_elsewhere(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    home = _home(tmp_path)
    worktree = await home.make()
    monkeypatch.setattr(worktrees, "LEASE_WAIT_S", 0.05)

    async with home.rig.coordinator.lease(home.rig.root(), ()):
        assert await _refusal(home, worktree.worktree_id) == "worktree_busy"

    _unchanged(home, worktree)
    assert (await _done(home, worktree.worktree_id)).action == "remove"


@needs_git
async def test_done_keeps_a_tree_on_another_branch_and_names_the_reason(tmp_path: Path) -> None:
    home = _home(tmp_path)
    worktree = await home.make()
    _git(Path(worktree.path), "switch", "-q", "-c", "elsewhere")

    assert await _refusal(home, worktree.worktree_id) == "branch_changed"

    assert Path(worktree.path).is_dir() and home.rig.state(worktree.worktree_id) == "ready"
    assert _archive(home.rig, worktree.worktree_id) == ""


@needs_git
async def test_done_keeps_a_tree_of_an_untrusted_folder(tmp_path: Path) -> None:
    home = _home(tmp_path)
    worktree = await home.make()
    real: Callable[[str], Any] = home.rig.service._load_folder  # pyright: ignore[reportPrivateUsage]

    def untrusted(workspace_id: str) -> Any:
        return replace_folder(real(workspace_id))

    def replace_folder(folder: Any) -> Any:
        return type(folder)(trusted=False, listing=None)

    home.rig.service._load_folder = untrusted  # type: ignore[method-assign]  # pyright: ignore[reportPrivateUsage]

    assert await _refusal(home, worktree.worktree_id) == "trust_required"

    assert Path(worktree.path).is_dir() and home.rig.state(worktree.worktree_id) == "ready"


def _reclaim_leftover(tree: Path, worktree_id: str) -> Path:
    """What `worktree_reclaim.delete_folder` leaves when its delete fails part way."""
    trash = tree.parent / f".trash-{worktree_id}"
    (trash / "lib").mkdir(parents=True)
    (trash / "lib" / "held.bin").write_bytes(b"x")
    return trash


@needs_git
async def test_done_deletes_a_reclaim_leftover_before_it_renames_the_tree(tmp_path: Path) -> None:
    home = _home(tmp_path)
    worktree = await home.make()
    trash = _reclaim_leftover(Path(worktree.path), worktree.worktree_id)

    try:
        decision, code = await _done(home, worktree.worktree_id), None
    except WorktreeError as exc:
        decision, code = None, exc.code

    assert code is None and decision is not None and decision.action == "remove"
    assert not Path(worktree.path).exists() and not os.path.lexists(trash)
    assert home.rig.state(worktree.worktree_id) == "removed"


@needs_git
async def test_done_archives_a_dirty_tree_and_deletes_the_reclaim_leftover_beside_it(
    tmp_path: Path,
) -> None:
    """Done's own leftover drop holds only a folder with a `.git` at its top level: the archive
    it has just saved does not hold a reclaim's leftover, so the tree is archived and removed."""
    home = _home(tmp_path)
    worktree = await home.make()
    tree = Path(worktree.path)
    (tree / "a.txt").write_text("work\n", encoding="utf-8")
    trash = _reclaim_leftover(tree, worktree.worktree_id)

    decision = await _done(home, worktree.worktree_id)

    assert (decision.action, decision.reason) == ("archive", "dirty")
    assert _archive(home.rig, worktree.worktree_id) != ""
    assert not tree.exists() and not os.path.lexists(trash)
    assert home.rig.state(worktree.worktree_id) == "removed"


@needs_git
@pytest.mark.parametrize(
    "how", ["untracked", pytest.param("in-ignored-folder", marks=WINDOWS_ONLY)]
)
async def test_done_keeps_a_tree_a_protected_vault_was_moved_into(tmp_path: Path, how: str) -> None:
    """A protected vault's folder inside the tree, whether Git lists it or lists only the
    ignored folder it is below: Done refuses (`protected_inside`) before anything is archived or
    renamed, the vault and every file in it as they were."""
    home = _home(tmp_path)
    if how == "in-ignored-folder":
        (home.rig.repo / ".gitignore").write_text("node_modules/\n", encoding="utf-8")
        _commit(home.rig.repo, "ignore node_modules")
    worktree = await home.make()
    vault = _vault_moved_in(
        home.rig,
        tmp_path,
        Path(worktree.path),
        below="node_modules/x" if how == "in-ignored-folder" else "",
    )

    assert await _refusal(home, worktree.worktree_id) == "protected_inside"

    _unchanged(home, worktree)
    assert _vault_intact(vault)
    assert not os.path.lexists(home.folder / f".trash-{worktree.worktree_id}")


@needs_git
@WINDOWS_ONLY
async def test_done_removes_a_tree_with_an_ignored_junction_in_it(tmp_path: Path) -> None:
    """A junction the repository ignores, to an ordinary folder, does not keep the tree: removing
    it never follows the junction, and the folder it points to stays as it was."""
    home = _home(tmp_path)
    (home.rig.repo / ".gitignore").write_text("link\n", encoding="utf-8")
    _commit(home.rig.repo, "ignore the link")
    worktree = await home.make()
    dataset = tmp_path / "dataset"
    dataset.mkdir()
    (dataset / "keep.txt").write_bytes(b"data\n")
    make_junction(Path(worktree.path) / "link", dataset)

    decision = await _done(home, worktree.worktree_id)

    assert decision.action == "remove"
    assert not Path(worktree.path).exists()
    assert home.rig.state(worktree.worktree_id) == "removed"
    assert (dataset / "keep.txt").read_bytes() == b"data\n"


@needs_git
async def test_merge_cleanup_deletes_a_reclaim_leftover_before_it_renames_the_tree(
    tmp_path: Path,
) -> None:
    home = _home(tmp_path)
    worktree = await home.make()  # no commit of its own: proven merged by the tree proof
    trash = _reclaim_leftover(Path(worktree.path), worktree.worktree_id)

    decision = await home.rig.service.finish_merged(worktree.worktree_id, Prs())

    assert decision.action == "remove", decision
    await deleted(home.rig.service)
    assert not Path(worktree.path).exists() and not os.path.lexists(trash)


@needs_git
async def test_done_keeps_a_tree_whose_trash_name_is_taken_and_renames_nothing(
    tmp_path: Path,
) -> None:
    """A `.trash-<id>` that is not a plain folder is not deleted; the tree is not renamed onto
    it and stays as it was."""
    home = _home(tmp_path)
    worktree = await home.make()
    taken = Path(worktree.path).parent / f".trash-{worktree.worktree_id}"
    taken.write_text("not a folder\n", encoding="utf-8")

    assert await _refusal(home, worktree.worktree_id) == "in_use"

    _unchanged(home, worktree)
    assert taken.read_text(encoding="utf-8") == "not a folder\n"


@needs_git
@pytest.mark.parametrize("dirty", [False, True], ids=["clean", "dirty"])
async def test_done_refuses_a_tree_whose_pull_request_is_open(tmp_path: Path, dirty: bool) -> None:
    prs = Prs({"viki/proof-1": PrAnswer(open=4)})
    home = _home(tmp_path, pr_index=prs)
    worktree = await home.make()
    push_commit(home.rig, worktree)
    if dirty:
        (Path(worktree.path) / "new.txt").write_text("new\n", encoding="utf-8")
    note = home.write_scratch("proof-1")

    assert await _refusal(home, worktree.worktree_id) == "pr_open"

    _unchanged(home, worktree)
    assert note.exists()
    assert prs.runs == 1 and [branch for branch, _held, _look in prs.fetched] == ["viki/proof-1"]


@needs_git
async def test_done_archives_a_pushed_unmerged_clean_tree_and_keeps_its_branch(
    tmp_path: Path,
) -> None:
    home = _home(tmp_path)
    worktree = await home.make()
    head = push_commit(home.rig, worktree)

    decision = await _done(home, worktree.worktree_id)

    assert (decision.action, decision.reason) == ("archive", "not_merged")
    assert _archive(home.rig, worktree.worktree_id) != ""
    assert _git(home.rig.repo, "rev-parse", "refs/heads/viki/proof-1").strip() == head
    assert not Path(worktree.path).exists()
    assert home.rig.state(worktree.worktree_id) == "removed"


@needs_git
async def test_done_removes_a_tree_its_merged_pr_proves_and_deletes_its_pushed_branch(
    tmp_path: Path,
) -> None:
    home = _home(tmp_path, pr_index=Prs({"viki/proof-1": PrAnswer(merged=12)}))
    worktree = await home.make()
    push_commit(home.rig, worktree)

    decision = await _done(home, worktree.worktree_id)

    assert (decision.action, decision.reason) == ("remove", "merged")
    assert _branches(home.rig) == {"main"}
    assert _archive(home.rig, worktree.worktree_id) == ""
    assert home.rig.state(worktree.worktree_id) == "removed"
