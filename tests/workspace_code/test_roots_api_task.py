"""A task across folders over the routes and real services: a worktree in each folder on one
branch, recorded as one session's root, or nothing made and nothing recorded."""

from __future__ import annotations

import asyncio
import json
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from starlette.applications import Starlette
from starlette.testclient import TestClient

from tests.workspace_code.test_code_api import ORIGIN, ROOT_NAME
from tests.workspace_code.test_code_git import _commit, _git, _repo
from tests.workspace_code.test_roots_api import (  # noqa: F401 (autouse: no GIT_* variable)
    AUTH,
    BRANCH,
    ROOTS,
    SESSION,
    W_KEYS,
    WORKTREES,
    FakeActor,
    Rig,
    _committed,
    _empty_git_environment,
    _no_store,
    _rig,
    needs_git,
    post,
)
from tests.workspace_code.test_workspaces_code import trusted
from viki_agent.code import worktrees
from viki_agent.code.roots_api import root_routes
from viki_agent.code.session_roots import MSG_WORKTREE_UNAVAILABLE
from viki_agent.code.worktrees import WorktreeError
from viki_agent.drivers.base import StartError

TASK = ROOTS  # a root request naming `folders`


def _app(rig: Rig, can_start: Callable[[], bool] = lambda: True) -> Starlette:
    return Starlette(
        routes=root_routes(
            rig.roots,
            rig.service,
            authorized=lambda request: request.headers.get("authorization") == "Bearer secret",
            origins=frozenset({ORIGIN}),
            workers=set(),
            can_start=can_start,
        )
    )


def _folders(rig: Rig, *names: str, git: bool = True) -> list[str]:
    """The rig's own folder, then a trusted folder per name: a repository with one commit."""
    ids = [rig.workspace_id]
    for name in names:
        root = rig.tmp_path / name
        if git:
            _repo(root)
            (root / "readme.txt").write_text(f"{name}\n", encoding="utf-8")
            _commit(root, "first")
        else:
            root.mkdir()
        ids.append(trusted(rig.workspaces, root))
    return ids


def _body(rig: Rig, ids: list[str], branch: str = BRANCH, **changes: Any) -> dict[str, Any]:
    folders = []
    for workspace_id in ids:
        workspace = rig.workspaces.get(workspace_id, kind="code")
        folders.append(
            {
                "workspace_id": workspace_id,
                "policy_revision": workspace.policy_revision,
                "root_physical_id": workspace.root.physical_id,
            }
        )
    return {"session_id": SESSION, "branch": branch, "folders": folders, **changes}


def _task_refused(response: Any, status: int, code: str, workspace_id: str | None) -> None:
    body = _no_store(response, status)
    error = body["error"]
    assert error["code"] == code and error["message"]
    assert error.get("workspace_id") == workspace_id
    assert set(error) == {"code", "message"} | ({"workspace_id"} if workspace_id else set())
    assert ROOT_NAME not in response.text and BRANCH not in response.text


@needs_git
def test_a_task_across_three_folders_makes_a_worktree_in_each_on_one_branch(
    tmp_path: Path,
) -> None:
    rig = _rig(tmp_path, _committed(tmp_path), git=True)
    ids = _folders(rig, "api", "web")
    with TestClient(_app(rig)) as client:
        response = post(client, TASK, _body(rig, ids))
        listed_roots = client.get(ROOTS, headers=AUTH)
        listed_worktrees = client.get(WORKTREES, headers=AUTH)
    body = _no_store(response, 201)
    made = body["worktrees"]
    assert list(body) == ["root", "worktrees"] and len(made) == 3
    assert all(set(worktree) == W_KEYS for worktree in made)
    assert [worktree["workspace_id"] for worktree in made] == ids
    for worktree in made:
        assert (worktree["branch"], worktree["state"]) == (BRANCH, "ready")
        tree = Path(worktree["path"])
        assert tree.parent == rig.area and tree.is_dir()
        assert _git(tree, "rev-parse", "--abbrev-ref", "HEAD").strip() == BRANCH
    root = {
        "session_id": SESSION,
        "workspace_id": ids[0],
        "worktree_id": made[0]["worktree_id"],
        "additional_workspace_ids": ids[1:],
        "additional_worktree_ids": [made[1]["worktree_id"], made[2]["worktree_id"]],
    }
    assert body["root"] == root
    # The listings Review reads: each folder's worktree of the task, by id.
    assert _no_store(listed_roots, 200) == {"roots": [root], "truncated": False}
    assert {w["worktree_id"] for w in _no_store(listed_worktrees, 200)["worktrees"]} == {
        worktree["worktree_id"] for worktree in made
    }
    # The spawn runs in the first folder's worktree; each turn names the other two.
    assert asyncio.run(rig.roots.resolve(SESSION)) == Path(made[0]["path"])
    context = asyncio.run(rig.roots.context(SESSION))
    assert context is not None
    assert json.loads(context.splitlines()[1])["additional_folders"] == [
        made[1]["path"],
        made[2]["path"],
    ]


@needs_git
@pytest.mark.parametrize("failing", [1, 2])
def test_a_failing_folder_removes_the_worktrees_already_made_and_records_nothing(
    tmp_path: Path, failing: int
) -> None:
    rig = _rig(tmp_path, _committed(tmp_path), git=True)
    ids = _folders(rig, "api", "web")
    refused_root = rig.workspaces.get(ids[failing], kind="code").root.display
    _git(Path(refused_root), "branch", BRANCH)  # so its worktree add refuses: branch_exists
    with TestClient(_app(rig)) as client:
        response = post(client, TASK, _body(rig, ids))
        listed = _no_store(client.get(WORKTREES, headers=AUTH), 200)["worktrees"]
    _task_refused(response, 409, "branch_exists", ids[failing])
    assert rig.store.get_session_root(SESSION) is None
    assert listed == []  # the listing leaves out removed rows
    removed = rig.store.worktrees_in_states(("removed",))
    assert sorted(row["workspace_id"] for row in removed) == sorted(ids[:failing])
    assert not any(Path(row["path"]).exists() for row in removed)
    assert list(rig.area.iterdir()) == []
    # A removal keeps its branch, so a retry needs another branch name.
    assert _git(rig.root, "branch", "--list", BRANCH).strip()


def test_the_worktree_limit_refuses_before_any_worktree(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    ids = _folders(rig, "api", git=False)
    for index in range(worktrees.MAX_WORKTREES - 1):
        rig.put_worktree(str(uuid.UUID(int=index + 1)), folder=False)
    before = rig.state()
    with TestClient(_app(rig)) as client:
        response = post(client, TASK, _body(rig, ids))
    _task_refused(response, 409, "worktree_limit", None)
    assert rig.state() == before


def test_the_live_session_limit_refuses_before_any_worktree(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    ids = _folders(rig, "api", git=False)
    asked: list[bool] = []

    def full() -> bool:
        asked.append(True)
        return False

    before = rig.state()
    with TestClient(_app(rig, full)) as client:
        response = post(client, TASK, _body(rig, ids))
    _task_refused(response, 409, "too_many_sessions", None)
    assert asked == [True] and rig.state() == before


@pytest.mark.parametrize("bad", ["untrusted", "unknown", "missing"])
def test_a_folder_refused_at_admission_is_named_before_any_worktree(
    tmp_path: Path, bad: str
) -> None:
    rig = _rig(tmp_path)
    ids = _folders(rig, "api", git=False)
    body = _body(rig, ids)
    if bad == "untrusted":
        root = tmp_path / "plain"
        root.mkdir()
        refused = rig.workspaces.register_existing(
            "77777777-7777-4777-8777-777777777777", str(root), kind="code"
        )[0].workspace_id
    elif bad == "unknown":
        refused = str(uuid.uuid4())
    else:
        refused = ids[1]
        (tmp_path / "api").rename(tmp_path / "moved")
    if refused != ids[1]:
        body["folders"][1] = {**body["folders"][1], "workspace_id": refused}
    before = rig.state()
    with TestClient(_app(rig)) as client:
        response = post(client, TASK, body)
    status, code = {
        "untrusted": (409, "trust_required"),
        "unknown": (404, "unknown_workspace"),
        "missing": (409, "root_unavailable"),
    }[bad]
    _task_refused(response, status, code, refused)
    assert rig.state() == before


def test_a_session_with_a_root_refuses_a_task(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    ids = _folders(rig, "api", git=False)
    with TestClient(_app(rig)) as client:
        assert post(client, ROOTS, rig.root_fields()).status_code == 201
        before = rig.state()
        response = post(client, TASK, _body(rig, ids))
    _task_refused(response, 409, "session_exists", None)
    assert rig.state() == before


@pytest.mark.parametrize(
    "change",
    [
        lambda body: {**body, "folders": body["folders"][:1]},
        lambda body: {**body, "folders": body["folders"] * 5},
        lambda body: {**body, "folders": [body["folders"][0], body["folders"][0]]},
        lambda body: {**body, "folders": []},
        lambda body: {**body, "folders": None},
        lambda body: {**body, "folders": [{**body["folders"][0], "extra": 1}, body["folders"][1]]},
        lambda body: {
            **body,
            "folders": [{"workspace_id": body["folders"][0]["workspace_id"]}] * 2,
        },
        lambda body: {**body, "folders": [{**body["folders"][0], "policy_revision": 0}] * 2},
        lambda body: {**body, "branch": ""},
        lambda body: {**body, "worktree_id": None},
        lambda body: {key: value for key, value in body.items() if key != "branch"},
        lambda body: {**body, "session_id": body["session_id"].upper().replace("3", "C")},
    ],
)
def test_a_malformed_task_body_is_invalid_before_any_service(
    tmp_path: Path, change: Callable[[dict[str, Any]], dict[str, Any]]
) -> None:
    rig = _rig(tmp_path)
    ids = _folders(rig, "api", git=False)
    before = rig.state()
    with TestClient(_app(rig)) as client:
        response = post(client, TASK, change(_body(rig, ids)))
    _task_refused(response, 400, "invalid_body", None)
    assert rig.state() == before


def test_a_branch_name_git_could_misread_is_refused_before_any_worktree(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    ids = _folders(rig, "api", git=False)
    before = rig.state()
    with TestClient(_app(rig)) as client:
        response = post(client, TASK, _body(rig, ids, branch="-x"))
    _task_refused(response, 400, "invalid_branch", None)
    assert rig.state() == before


@needs_git
async def test_a_live_task_holds_its_other_worktrees_and_a_removed_one_refuses_turns(
    tmp_path: Path,
) -> None:
    rig = _rig(tmp_path, _committed(tmp_path), git=True)
    ids = _folders(rig, "api")
    with TestClient(_app(rig)) as client:
        made = _no_store(post(client, TASK, _body(rig, ids)), 201)["worktrees"]
    other = rig.workspaces.get(ids[1], kind="code")
    remove = (made[1]["worktree_id"], other.policy_revision, other.root.physical_id)
    rig.actors[SESSION] = FakeActor(live=True)
    with pytest.raises(WorktreeError) as refused:
        await rig.service.remove(*remove)
    assert refused.value.code == "worktree_in_use"
    held = rig.store.get_worktree(made[1]["worktree_id"])
    assert held is not None and held["state"] == "ready"
    rig.actors[SESSION] = FakeActor(live=False)
    assert (await rig.service.remove(*remove)).outcome == "removed"
    for check in (rig.roots.context, rig.roots.resolve):
        with pytest.raises(StartError) as unavailable:
            await check(SESSION)
        assert unavailable.value.message == MSG_WORKTREE_UNAVAILABLE
