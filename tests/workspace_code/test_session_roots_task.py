"""A task across folders' root: a worktree as the cwd and a worktree of each other folder as an
additional entry, rechecked at every spawn and turn, named to Claude as text and never as an
argv element."""

from __future__ import annotations

import json
import tempfile
from pathlib import Path

import pytest

from tests.app.test_workspaces import service_at, store_at
from tests.workspace_code.test_session_roots import (
    OTHER_WORKTREE,
    SESSION,
    WORKTREE,
    Env,
    FakeActor,
    bot_copy,
)
from tests.workspace_code.test_session_roots_spawn import _manager
from viki_agent.code.session_roots import (
    MSG_WORKTREE_UNAVAILABLE,
    NamedFolder,
    RootError,
    SessionRoot,
)
from viki_agent.drivers.base import StartError
from viki_agent.session import now_iso

from replay import SID

THIRD_WORKTREE = "12121212-1212-4212-8212-121212121212"


@pytest.fixture
def env(tmp_path: Path) -> Env:
    short = Path(tempfile.mkdtemp(dir=tmp_path.parent, prefix="t"))
    store = store_at(short)
    return Env(short, store, service_at(short, store))


async def _task(env: Env) -> tuple[list[str], list[Path]]:
    """Three folders, a ready worktree in each, recorded as one task's root."""
    folders = [env.code(), env.code("api"), env.code("web")]
    trees = [
        env.worktree(folder, worktree_id)
        for folder, worktree_id in zip(
            folders, (WORKTREE, OTHER_WORKTREE, THIRD_WORKTREE), strict=True
        )
    ]
    await env.roots.prepare(
        SESSION,
        folders[0],
        WORKTREE,
        tuple(folders[1:]),
        additional_worktree_ids=(OTHER_WORKTREE, THIRD_WORKTREE),
    )
    return folders, trees


async def test_a_task_records_its_worktrees_and_spawns_in_the_first(env: Env) -> None:
    folders, trees = await _task(env)
    roots = env.roots
    expected = SessionRoot(
        SESSION, folders[0], WORKTREE, tuple(folders[1:]), (OTHER_WORKTREE, THIRD_WORKTREE)
    )
    assert roots.list() == ([expected], False)
    row = env.store.get_session_root(SESSION)
    assert row is not None and row["display_root"] == str(trees[0])
    assert [entry["worktree_id"] for entry in row["additional_roots"]] == [
        OTHER_WORKTREE,
        THIRD_WORKTREE,
    ]
    # Each entry pins its folder's identity, as a plain additional folder does.
    assert [entry["display_root"] for entry in row["additional_roots"]] == [
        env.display(folder) for folder in folders[1:]
    ]
    assert await roots.resolve(SESSION) == trees[0]
    assert roots.root_of(SESSION) == trees[0]


async def test_each_turn_names_every_other_worktree_path(env: Env) -> None:
    folders, trees = await _task(env)
    context = await env.roots.context(SESSION)
    assert context is not None
    heading, document, permissions = context.splitlines()
    assert heading == "Selected projects for this conversation:"
    assert json.loads(document) == {
        "primary_cwd": str(trees[0]),
        "additional_folders": [str(trees[1]), str(trees[2])],
    }
    assert permissions == "Native permissions govern access to these folders."
    assert all(env.display(folder) not in context for folder in folders)


@pytest.mark.parametrize("change", ["removed", "kept", "folder_gone"])
async def test_an_entry_worktree_no_longer_ready_refuses_the_turn_and_spawn(
    env: Env, change: str
) -> None:
    _, trees = await _task(env)
    if change == "folder_gone":
        trees[2].rmdir()
    else:
        stamp = now_iso()
        env.store.update_worktree_state(THIRD_WORKTREE, "ready", "removing", stamp)
        env.store.update_worktree_state(THIRD_WORKTREE, "removing", change, stamp)
    for method in (env.roots.context, env.roots.resolve):
        with pytest.raises(StartError) as refusal:
            await method(SESSION)
        assert refusal.value.code == "bad_request"
        assert refusal.value.message == MSG_WORKTREE_UNAVAILABLE
        assert str(trees[2]) not in refusal.value.message
    # The row stays as recorded: a restore of the worktree makes the task usable again.
    row = env.store.get_session_root(SESSION)
    assert row is not None and row["additional_roots"][1]["worktree_id"] == THIRD_WORKTREE


async def test_a_removal_holding_an_entry_worktree_refuses_the_spawn(env: Env) -> None:
    await _task(env)
    roots = env.roots
    roots.block(OTHER_WORKTREE)
    with pytest.raises(StartError) as refusal:
        await roots.resolve(SESSION)
    assert refusal.value.message == MSG_WORKTREE_UNAVAILABLE
    roots.unblock(OTHER_WORKTREE)
    assert await roots.resolve(SESSION) is not None


async def test_a_live_task_holds_each_of_its_worktrees(env: Env) -> None:
    await _task(env)
    roots = env.roots
    for worktree_id in (WORKTREE, OTHER_WORKTREE, THIRD_WORKTREE):
        assert not await roots.live_in(worktree_id)
    env.actors[SESSION] = FakeActor(live=True)
    for worktree_id in (WORKTREE, OTHER_WORKTREE, THIRD_WORKTREE):
        assert await roots.live_in(worktree_id)


@pytest.mark.parametrize(
    "bad", ["folder_root", "count", "other_folder", "not_ready", "unknown", "bot_copy"]
)
async def test_a_task_root_with_a_bad_entry_records_nothing(env: Env, bad: str) -> None:
    primary, other = env.code(), env.code("api")
    env.worktree(primary)
    env.worktree(other, OTHER_WORKTREE, state="kept" if bad == "not_ready" else "ready")
    if bad == "bot_copy":
        bot_copy(env.store, other, OTHER_WORKTREE)
    entry = {"unknown": THIRD_WORKTREE, "other_folder": WORKTREE}.get(bad, OTHER_WORKTREE)
    worktree_ids = (entry, THIRD_WORKTREE) if bad == "count" else (entry,)
    with pytest.raises(RootError) as refusal:
        await env.roots.prepare(
            SESSION,
            primary,
            None if bad == "folder_root" else WORKTREE,
            (other,),
            additional_worktree_ids=worktree_ids,
        )
    assert (
        refusal.value.code
        == {
            "folder_root": "invalid_body",
            "count": "invalid_body",
            "other_folder": "unknown_worktree",
            "not_ready": "worktree_not_ready",
            "unknown": "unknown_worktree",
            "bot_copy": "bot_copy_root",
        }[bad]
    )
    assert env.store.get_session_root(SESSION) is None


async def test_plain_extra_folders_beside_a_worktree_are_still_refused(env: Env) -> None:
    primary, other = env.code(), env.code("api")
    env.worktree(primary)
    with pytest.raises(RootError) as refusal:
        await env.roots.prepare(SESSION, primary, WORKTREE, (other,))
    assert refusal.value.code == "invalid_body"
    assert env.store.get_session_root(SESSION) is None


async def test_argv_is_the_same_with_and_without_worktree_entries(env: Env, tmp_path: Path) -> None:
    """Hard rule 4: the other worktrees reach Claude as turn text, never as `--add-dir`."""
    folders, trees = await _task(env)
    single = "13131313-1313-4313-8313-131313131313"  # the first worktree alone, no entries
    roots = env.roots
    await roots.prepare(single, folders[0], WORKTREE)
    argvs: list[list[str]] = []
    cwds: list[Path] = []
    for session_id in (SESSION, single):

        async def resolve(_sid: str, session_id: str = session_id) -> Path | None:
            return await roots.resolve(session_id)

        async def context(_sid: str, session_id: str = session_id) -> str | None:
            return await roots.context(session_id)

        manager, spawner = _manager(tmp_path / session_id[:8], [])
        manager.bind_roots(resolve, context=context)
        actor = manager.create(SID)
        assert await actor.start()
        argvs.append(list(spawner.children[0].argv))
        cwds.extend(spawner.cwds)
        await actor.close()
    assert argvs[0] == argvs[1]
    assert not any(element.startswith("--add-dir") for element in argvs[0])
    assert cwds == [trees[0], trees[0]]


async def test_reassigned_additional_worktree_refuses_resume_and_continuation(
    env: Env, monkeypatch: pytest.MonkeyPatch
) -> None:
    folders, trees = await _task(env)
    assert await env.roots.pinned_folders(SESSION) == tuple(trees[1:])
    original = env.store.get_worktree

    def reassigned(worktree_id: str):
        row = original(worktree_id)
        if row is not None and worktree_id == OTHER_WORKTREE:
            return {**row, "workspace_id": folders[2]}
        return row

    monkeypatch.setattr(env.store, "get_worktree", reassigned)
    with pytest.raises(StartError):
        await env.roots.resolve(SESSION)
    with pytest.raises(StartError):
        await env.roots.pinned_folders(SESSION)
    with pytest.raises(RootError):
        await env.roots.continue_in(SESSION, SID)
    assert env.store.get_session_root(SID) is None


async def test_a_chat_handed_work_gets_every_folder_of_the_task(env: Env) -> None:
    folders, trees = await _task(env)
    await env.roots.continue_in(SESSION, SID)
    assert await env.roots.resolve(SID) == trees[0]
    assert await env.roots.pinned_folders(SID) == env.roots.beside(SID) == tuple(trees[1:])
    # Or the one that the asking chat names, by any folder in it.
    inside = trees[1] / "src"
    inside.mkdir()
    named = env.roots.named(SESSION, str(inside))
    assert named == NamedFolder(folders[1], OTHER_WORKTREE, trees[1])


@pytest.mark.parametrize("slot", [0, 1])
async def test_redirected_worktree_blocks_launch_and_continuation(
    env: Env, monkeypatch: pytest.MonkeyPatch, slot: int
) -> None:
    _, trees = await _task(env)
    assert await env.roots.pinned_folders(SESSION) == tuple(trees[1:])
    monkeypatch.setattr(
        "viki_agent.code.session_roots.chain_has_reparse",
        lambda path, *, strict: path == trees[slot] and strict,
    )
    with pytest.raises(StartError):
        await env.roots.resolve(SESSION)
    with pytest.raises(StartError):
        await env.roots.pinned_folders(SESSION)
    with pytest.raises(RootError):
        await env.roots.continue_in(SESSION, SID)
    assert env.store.get_session_root(SID) is None
