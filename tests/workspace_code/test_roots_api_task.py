"""New worktree › Also in over the routes and real services: a named tree `<home>/<slug>/<name>`
on `viki/<name>` in each ticked project, the window's own (`ui`, no owner), recorded as one
session's root; or nothing recorded. A refusal before the first tree makes nothing; a later
folder's failure removes the trees already made, newest first, and their branches stay."""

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
from viki_agent.code.projects import ProjectError
from viki_agent.code.roots_api import root_routes
from viki_agent.code.session_roots import MSG_WORKTREE_UNAVAILABLE
from viki_agent.code.worktrees import WorktreeError
from viki_agent.drivers.base import StartError
from viki_agent.protection import create_private_directory

TASK = ROOTS  # a root request naming `folders`
NAME = "fix-login"
BRANCH = f"viki/{NAME}"
STAMP = "2026-12-05T00:00:00.000Z"
Place = Callable[[str], tuple[Path, Path] | None]


def _app(
    rig: Rig,
    place: Place | None,
    can_start: Callable[[], bool] = lambda: True,
    require_space: Callable[[Path], None] | None = None,
) -> Starlette:
    return Starlette(
        routes=root_routes(
            rig.roots,
            rig.service,
            authorized=lambda request: request.headers.get("authorization") == "Bearer secret",
            origins=frozenset({ORIGIN}),
            workers=set(),
            can_start=can_start,
            card_of=lambda _ids: {},
            place=place,
            require_space=require_space,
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


def _homes(rig: Rig, ids: list[str]) -> dict[str, Path]:
    """Each folder's project folder in the work home, `<home>/<slug>`, with its `.scratch`."""
    home = rig.tmp_path / "work"
    home.mkdir()
    folders = {}
    for index, workspace_id in enumerate(ids):
        slug = rig.store.ensure_project(workspace_id, [f"proj{index}"], STAMP)
        folder = home / slug
        assert create_private_directory(folder)
        assert create_private_directory(folder / ".scratch")
        folders[workspace_id] = folder
    return folders


def _place(homes: dict[str, Path], asked: list[str] | None = None) -> Place:
    def place(workspace_id: str) -> tuple[Path, Path] | None:
        if asked is not None:
            asked.append(workspace_id)
        folder = homes.get(workspace_id)
        return None if folder is None else (folder, folder / ".scratch")

    return place


def _body(rig: Rig, ids: list[str], name: str = NAME, **changes: Any) -> dict[str, Any]:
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
    return {"session_id": SESSION, "name": name, "folders": folders, **changes}


def _task_refused(response: Any, status: int, code: str, workspace_id: str | None) -> None:
    body = _no_store(response, status)
    error = body["error"]
    assert error["code"] == code and error["message"]
    assert error.get("workspace_id") == workspace_id
    assert set(error) == {"code", "message"} | ({"workspace_id"} if workspace_id else set())
    assert ROOT_NAME not in response.text and BRANCH not in response.text


def _rows(rig: Rig) -> list[dict[str, Any]]:
    states = ("creating", "ready", "removing", "kept", "removed")
    return [dict(row) for row in rig.store.worktrees_in_states(states)]


def _repo_of(rig: Rig, workspace_id: str) -> Path:
    return Path(rig.workspaces.get(workspace_id, kind="code").root.display)


def _made_nothing(rig: Rig, ids: list[str], homes: dict[str, Path]) -> None:
    """No row, no root, no tree or scratch in any project folder, no tree in the private area,
    and no task branch in any repository."""
    assert _rows(rig) == []
    assert rig.store.get_session_root(SESSION) is None
    for folder in homes.values():
        assert sorted(entry.name for entry in folder.iterdir()) == [".scratch"]
        assert list((folder / ".scratch").iterdir()) == []
    assert not rig.area.exists() or list(rig.area.iterdir()) == []
    for workspace_id in ids:
        repo = _repo_of(rig, workspace_id)
        if (repo / ".git").exists():
            assert not _git(repo, "branch", "--list", BRANCH).strip()


@needs_git
def test_one_project_starts_a_session_in_its_named_worktree(tmp_path: Path) -> None:
    rig = _rig(tmp_path, _committed(tmp_path), git=True)
    ids = [rig.workspace_id]
    homes = _homes(rig, ids)
    with TestClient(_app(rig, _place(homes))) as client:
        body = _no_store(post(client, TASK, _body(rig, ids)), 201)
        listed = _no_store(client.get(ROOTS, headers=AUTH), 200)
    (made,) = body["worktrees"]
    tree = homes[rig.workspace_id] / NAME
    assert made["workspace_id"] == rig.workspace_id and made["state"] == "ready"
    assert Path(made["path"]) == tree
    assert _git(tree, "rev-parse", "--abbrev-ref", "HEAD").strip() == BRANCH
    assert body["root"] == {
        "session_id": SESSION,
        "workspace_id": rig.workspace_id,
        "worktree_id": made["worktree_id"],
    }
    assert listed["roots"] == [body["root"]]
    assert asyncio.run(rig.roots.resolve(SESSION)) == tree


@needs_git
def test_also_in_makes_a_named_tree_in_each_project_on_one_branch(tmp_path: Path) -> None:
    rig = _rig(tmp_path, _committed(tmp_path), git=True)
    ids = _folders(rig, "api", "web")
    homes = _homes(rig, ids)
    asked: list[str] = []
    with TestClient(_app(rig, _place(homes, asked))) as client:
        response = post(client, TASK, _body(rig, ids, purpose="Fix the login"))
        listed_roots = client.get(ROOTS, headers=AUTH)
        listed_worktrees = client.get(WORKTREES, headers=AUTH)
    body = _no_store(response, 201)
    made = body["worktrees"]
    assert list(body) == ["root", "worktrees"] and len(made) == 3
    assert all(set(worktree) >= W_KEYS for worktree in made)
    assert [worktree["workspace_id"] for worktree in made] == ids
    assert asked == ids
    for worktree, workspace_id in zip(made, ids, strict=True):
        home = homes[workspace_id]
        assert (worktree["path"], worktree["branch"], worktree["state"]) == (
            str(home / NAME),
            BRANCH,
            "ready",
        )
        assert (worktree["name"], worktree["purpose"], worktree["pinned"]) == (
            NAME,
            "Fix the login",
            False,
        )
        view = rig.service.view(worktree["worktree_id"])
        assert view is not None and (view.origin, view.owner_session) == ("ui", None)
        assert (home / ".scratch" / NAME).is_dir()
        tree = Path(worktree["path"])
        assert _git(tree, "rev-parse", "--abbrev-ref", "HEAD").strip() == BRANCH
    assert not rig.area.exists() or list(rig.area.iterdir()) == []
    root = {
        "session_id": SESSION,
        "workspace_id": ids[0],
        "worktree_id": made[0]["worktree_id"],
        "additional_workspace_ids": ids[1:],
        "additional_worktree_ids": [made[1]["worktree_id"], made[2]["worktree_id"]],
    }
    assert body["root"] == root
    # The listings Review reads: each project's tree of the task, by id.
    assert _no_store(listed_roots, 200) == {"roots": [root], "truncated": False}
    assert {w["worktree_id"] for w in _no_store(listed_worktrees, 200)["worktrees"]} == {
        worktree["worktree_id"] for worktree in made
    }
    # The spawn runs in the first project's tree; each turn names the other two.
    assert asyncio.run(rig.roots.resolve(SESSION)) == Path(made[0]["path"])
    context = asyncio.run(rig.roots.context(SESSION))
    assert context is not None
    assert json.loads(context.splitlines()[1])["additional_folders"] == [
        made[1]["path"],
        made[2]["path"],
    ]


@needs_git
def test_also_in_without_a_purpose_leaves_it_empty(tmp_path: Path) -> None:
    rig = _rig(tmp_path, _committed(tmp_path), git=True)
    ids = _folders(rig, "api")
    homes = _homes(rig, ids)
    with TestClient(_app(rig, _place(homes))) as client:
        made = _no_store(post(client, TASK, _body(rig, ids)), 201)["worktrees"]
    assert [worktree["purpose"] for worktree in made] == ["", ""]


@needs_git
@pytest.mark.parametrize("failing", [1, 2])
def test_a_later_folders_failure_removes_the_trees_already_made_newest_first(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, failing: int
) -> None:
    rig = _rig(tmp_path, _committed(tmp_path), git=True)
    ids = _folders(rig, "api", "web")
    homes = _homes(rig, ids)
    # The branch appears after the per-folder checks (a race): the create refuses only once the
    # earlier trees are made, with branch_exists.
    _git(_repo_of(rig, ids[failing]), "branch", BRANCH)
    monkeypatch.setattr(rig.service, "branch_free", lambda *_args: True)
    removed_order: list[str] = []
    remove = rig.service.remove

    async def spied(worktree_id: str, *args: Any) -> Any:
        removed_order.append(worktree_id)
        return await remove(worktree_id, *args)

    monkeypatch.setattr(rig.service, "remove", spied)
    with TestClient(_app(rig, _place(homes))) as client:
        response = post(client, TASK, _body(rig, ids))
        listed = _no_store(client.get(WORKTREES, headers=AUTH), 200)["worktrees"]
    _task_refused(response, 409, "branch_exists", ids[failing])
    assert rig.store.get_session_root(SESSION) is None
    assert listed == []  # the listing leaves out removed rows
    rows = _rows(rig)
    assert all(row["state"] == "removed" for row in rows)
    assert [row["workspace_id"] for row in rows] == ids[:failing]
    made_ids = [
        row["worktree_id"] for row in sorted(rows, key=lambda row: ids.index(row["workspace_id"]))
    ]
    assert removed_order == list(reversed(made_ids))  # newest first
    for workspace_id in ids:
        folder = homes[workspace_id]
        assert sorted(entry.name for entry in folder.iterdir()) == [".scratch"]
        assert list((folder / ".scratch").iterdir()) == []
    # A removal keeps its branch, and the name stays used: a retry needs another name.
    for workspace_id in ids[:failing]:
        assert _git(_repo_of(rig, workspace_id), "branch", "--list", BRANCH).strip()
    before = _rows(rig)
    with TestClient(_app(rig, _place(homes))) as client:
        retry = post(client, TASK, _body(rig, ids))
    _task_refused(retry, 409, "name_taken", ids[0])
    assert _rows(rig) == before and rig.store.get_session_root(SESSION) is None


@needs_git
@pytest.mark.parametrize("refusal", ["name-taken", "not-a-repository", "no-place", "low-disk"])
def test_a_refusal_before_the_first_tree_makes_nothing_and_names_its_project(
    tmp_path: Path, refusal: str
) -> None:
    rig = _rig(tmp_path, _committed(tmp_path), git=True)
    ids = [*_folders(rig, "api"), *_folders(rig, "web", git=refusal != "not-a-repository")[1:]]
    homes = _homes(rig, ids)
    refused = ids[2]
    place_homes = dict(homes)

    def low_disk(folder: Path) -> None:
        if folder == homes[refused]:
            raise ProjectError("low_disk")

    space = low_disk if refusal == "low-disk" else None
    status, code = {
        "name-taken": (409, "name_taken"),
        "not-a-repository": (409, "not_repository"),
        "no-place": (503, "work_home_unusable"),
        "low-disk": (507, "low_disk"),
    }[refusal]
    if refusal == "name-taken":
        (homes[refused] / ".scratch" / NAME).mkdir()
    elif refusal == "no-place":
        del place_homes[refused]
    with TestClient(_app(rig, _place(place_homes), require_space=space)) as client:
        response = post(client, TASK, _body(rig, ids))
    _task_refused(response, status, code, refused)
    if refusal == "name-taken":
        (homes[refused] / ".scratch" / NAME).rmdir()
    _made_nothing(rig, ids, homes)


@needs_git
@pytest.mark.parametrize("held", [1, 2])
def test_a_branch_a_later_project_holds_is_refused_before_any_tree(
    tmp_path: Path, held: int
) -> None:
    """`viki/<name>` already in a later project: `branch_exists` naming it, with no tree, row or
    branch made in the projects before it, so the name is still free."""
    rig = _rig(tmp_path, _committed(tmp_path), git=True)
    ids = _folders(rig, "api", "web")
    homes = _homes(rig, ids)
    _git(_repo_of(rig, ids[held]), "branch", BRANCH)
    with TestClient(_app(rig, _place(homes))) as client:
        response = post(client, TASK, _body(rig, ids))
    _task_refused(response, 409, "branch_exists", ids[held])
    for workspace_id in ids:
        # Only the branch the test made; no other repository gained one.
        listed = _git(_repo_of(rig, workspace_id), "branch", "--list", BRANCH).strip()
        assert bool(listed) == (workspace_id == ids[held])
    assert _rows(rig) == [] and rig.store.get_session_root(SESSION) is None
    for folder in homes.values():
        assert sorted(entry.name for entry in folder.iterdir()) == [".scratch"]
        assert list((folder / ".scratch").iterdir()) == []
    assert not rig.area.exists() or list(rig.area.iterdir()) == []
    assert all(
        rig.service.name_free(
            workspace_id, homes[workspace_id], homes[workspace_id] / ".scratch", NAME
        )
        for workspace_id in ids
    )


@needs_git
def test_a_name_another_tree_of_a_project_holds_is_refused_before_any_tree(
    tmp_path: Path,
) -> None:
    rig = _rig(tmp_path, _committed(tmp_path), git=True)
    ids = _folders(rig, "api")
    homes = _homes(rig, ids)
    with TestClient(_app(rig, _place(homes))) as client:
        workspace = rig.workspaces.get(ids[1], kind="code")
        held = post(
            client,
            f"/api/v2/code/{ids[1]}/worktrees",
            {
                "policy_revision": workspace.policy_revision,
                "root_physical_id": workspace.root.physical_id,
                "name": NAME,
            },
        )
        assert held.status_code == 201, held.text
        before = _rows(rig)
        response = post(client, TASK, _body(rig, ids))
    _task_refused(response, 409, "name_taken", ids[1])
    assert _rows(rig) == before and rig.store.get_session_root(SESSION) is None
    assert sorted(entry.name for entry in homes[ids[0]].iterdir()) == [".scratch"]


@needs_git
def test_without_a_work_home_a_task_is_work_home_unusable(tmp_path: Path) -> None:
    rig = _rig(tmp_path, _committed(tmp_path), git=True)
    ids = _folders(rig, "api")
    before = rig.state()
    with TestClient(_app(rig, None)) as client:
        response = post(client, TASK, _body(rig, ids))
    _task_refused(response, 503, "work_home_unusable", None)
    assert rig.state() == before and _rows(rig) == []


def test_the_worktree_limit_refuses_before_any_tree(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    ids = _folders(rig, "api", git=False)
    asked: list[str] = []
    for index in range(worktrees.MAX_WORKTREES - 1):
        rig.put_worktree(str(uuid.UUID(int=index + 1)), folder=False)
    before = rig.state()
    with TestClient(_app(rig, _place({}, asked))) as client:
        response = post(client, TASK, _body(rig, ids))
    _task_refused(response, 409, "worktree_limit", None)
    assert rig.state() == before and asked == []


def test_the_live_session_limit_refuses_before_any_tree(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    ids = _folders(rig, "api", git=False)
    asked: list[bool] = []
    placed: list[str] = []

    def full() -> bool:
        asked.append(True)
        return False

    before = rig.state()
    with TestClient(_app(rig, _place({}, placed), full)) as client:
        response = post(client, TASK, _body(rig, ids))
    _task_refused(response, 409, "too_many_sessions", None)
    assert asked == [True] and placed == [] and rig.state() == before


@pytest.mark.parametrize("bad", ["untrusted", "unknown", "missing"])
def test_a_folder_refused_at_admission_is_named_before_any_tree(tmp_path: Path, bad: str) -> None:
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
        refused = str(uuid.UUID(int=0x5555))
    else:
        refused = ids[1]
        (tmp_path / "api").rename(tmp_path / "moved")
    if refused != ids[1]:
        body["folders"][1] = {**body["folders"][1], "workspace_id": refused}
    before = rig.state()
    placed: list[str] = []
    with TestClient(_app(rig, _place({}, placed))) as client:
        response = post(client, TASK, body)
        single = post(client, TASK, {**body, "folders": body["folders"][1:]})
    status, code = {
        "untrusted": (409, "trust_required"),
        "unknown": (404, "unknown_workspace"),
        "missing": (409, "root_unavailable"),
    }[bad]
    _task_refused(response, status, code, refused)
    _task_refused(single, status, code, refused)
    assert rig.state() == before and placed == []


def test_a_session_with_a_root_refuses_a_task(tmp_path: Path) -> None:
    rig = _rig(tmp_path)
    ids = _folders(rig, "api", git=False)
    with TestClient(_app(rig, _place({}))) as client:
        assert post(client, ROOTS, rig.root_fields()).status_code == 201
        before = rig.state()
        response = post(client, TASK, _body(rig, ids))
    _task_refused(response, 409, "session_exists", None)
    assert rig.state() == before


@pytest.mark.parametrize(
    "change",
    [
        lambda body: {
            **body,
            "folders": [
                {**body["folders"][0], "workspace_id": str(uuid.UUID(int=i))} for i in range(9)
            ],
        },
        lambda body: {**body, "folders": [body["folders"][0], body["folders"][0]]},
        lambda body: {**body, "folders": []},
        lambda body: {**body, "folders": None},
        lambda body: {**body, "folders": [{**body["folders"][0], "extra": 1}, body["folders"][1]]},
        lambda body: {
            **body,
            "folders": [{"workspace_id": body["folders"][0]["workspace_id"]}] * 2,
        },
        lambda body: {**body, "folders": [{**body["folders"][0], "policy_revision": 0}]},
        lambda body: {**body, "name": None},
        lambda body: {**body, "name": 7},
        lambda body: {**body, "purpose": 7},
        lambda body: {**body, "branch": BRANCH},  # the old branch-only task body
        lambda body: {**body, "worktree_id": None},
        lambda body: {**body, "additional_workspace_ids": []},
        lambda body: {key: value for key, value in body.items() if key != "name"},
        lambda body: {**body, "session_id": body["session_id"].upper().replace("3", "C")},
    ],
)
def test_a_malformed_task_body_is_invalid_before_any_service(
    tmp_path: Path, change: Callable[[dict[str, Any]], dict[str, Any]]
) -> None:
    rig = _rig(tmp_path)
    ids = _folders(rig, "api", git=False)
    before = rig.state()
    placed: list[str] = []
    with TestClient(_app(rig, _place({}, placed))) as client:
        response = post(client, TASK, change(_body(rig, ids)))
    _task_refused(response, 400, "invalid_body", None)
    assert rig.state() == before and placed == []


@pytest.mark.parametrize(
    ("fields", "code"),
    [({"name": "-x"}, "invalid_name"), ({"purpose": "two\nlines"}, "invalid_purpose")],
    ids=["name", "purpose"],
)
def test_a_name_or_purpose_the_service_refuses_is_refused_before_any_tree(
    tmp_path: Path, fields: dict[str, str], code: str
) -> None:
    rig = _rig(tmp_path)
    ids = _folders(rig, "api", git=False)
    before = rig.state()
    placed: list[str] = []
    with TestClient(_app(rig, _place({}, placed))) as client:
        response = post(client, TASK, _body(rig, ids, **fields))
    _task_refused(response, 400, code, None)
    assert rig.state() == before and placed == []


@needs_git
async def test_a_live_task_holds_its_other_trees_and_a_removed_one_refuses_turns(
    tmp_path: Path,
) -> None:
    rig = _rig(tmp_path, _committed(tmp_path), git=True)
    ids = _folders(rig, "api")
    homes = _homes(rig, ids)
    with TestClient(_app(rig, _place(homes))) as client:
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
