"""The agent surface's Git sync operations: a project's or one worktree's health, a fetch of the
project's base, and a worktree's update and merge abort, which act at once on the calling chat's
own `cli` tree and wait for the window's Apply on any other, and the refusal each one answers.

The project service is real (over the rig's store and a tmp work home); the worktree, health and
update services are stand-ins that record each call, so the surface's own admission, ownership,
journal and refusal table are what is under test."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from tests.app.test_agent_api import SESSION, Rig, code, ident
from tests.app.test_agent_api_projects import OID, OTHER, tree
from tests.app.test_agent_api_worktrees import Trees, as_chat, other_chat, trusted_rig
from viki_agent.code import integration_api
from viki_agent.code.code_files import CodeError
from viki_agent.code.code_update import FetchResult, UpdateResult
from viki_agent.code.worktrees import WorktreeView

NEW = "b" * 40
BASE = {"name": "origin/main", "oid": "c" * 40, "remote": "origin"}
# Every refusal §4 names for an update, with the window route's own status and message.
UPDATE_CODES = [
    "bot_copy",
    "checkout_busy",
    "detached_head",
    "identity_missing",
    "stale_review",
    "in_progress",
    "dirty_worktree",
    "no_remote",
    "remote_unsupported",
    "source_missing",
    "update_refused",
    "update_failed",
    "detached_target",
    "trust_required",
    "workspace_changed",
    "vault_locked",
    "worktree_not_ready",
    "unknown_worktree",
    "git_failed",
]
ABORT_CODES = ["no_merge", "other_operation", "abort_failed", "checkout_busy", "stale_review"]
FETCH_CODES = ["no_commits", "unsupported_branch", "detached_target", "remote_unsupported"]


def row(view: WorktreeView, head: str = OID) -> dict[str, Any]:
    return {
        "worktree_id": view.worktree_id,
        "branch": view.branch,
        "head_oid": head,
        "changes": 0,
        "truncated": False,
        "conflicts": 0,
        "operation": None,
        "base_ahead": 1,
        "base_behind": 2,
        "remote": {"name": None, "state": "none", "ahead": None, "behind": None},
    }


class FakeHealth:
    """`CodeHealth.read` over fixed rows; `raises` fails it."""

    def __init__(self, rows: list[dict[str, Any]] | None = None) -> None:
        self.rows = rows or []
        self.raises: Exception | None = None
        self.calls: list[tuple[str, str | None]] = []

    def read(self, workspace_id: str, worktree_id: str | None = None) -> dict[str, Any]:
        self.calls.append((workspace_id, worktree_id))
        if self.raises is not None:
            raise self.raises
        return {
            "workspace_id": workspace_id,
            "base": BASE,
            "main": None if worktree_id else {"branch": "main", "changes": 0, "truncated": False},
            "worktrees": [r for r in self.rows if worktree_id in (None, r["worktree_id"])],
        }


class FakeUpdate:
    """`CodeUpdate`'s three calls; `failing` maps a method name to the exception it raises.
    `running` holds the sessions with a turn running in the tree: update and abort refuse
    `checkout_busy` while one runs that is not their `except_session`, which `excepted` records."""

    def __init__(self) -> None:
        self.calls: list[tuple[Any, ...]] = []
        self.failing: dict[str, Exception] = {}
        self.outcome = UpdateResult("merged", NEW, True, "origin/main")
        self.running: set[str] = set()
        self.excepted: list[str | None] = []

    def _enter(self, method: str, *args: Any) -> None:
        self.calls.append((method, *args))
        if method in self.failing:
            raise self.failing[method]

    def _idle(self, except_session: str | None) -> None:
        self.excepted.append(except_session)
        if self.running - {except_session}:
            raise CodeError("checkout_busy")

    async def fetch_base(
        self, workspace_id: str, policy_revision: int, root_physical_id: str
    ) -> FetchResult:
        self._enter("fetch_base", workspace_id, policy_revision, root_physical_id)
        return FetchResult("fetched", "origin/main", NEW)

    async def update(
        self,
        worktree_id: str,
        policy_revision: int,
        root_physical_id: str,
        head_oid: str,
        source: str,
        *,
        except_session: str | None = None,
    ) -> UpdateResult:
        self._enter("update", worktree_id, policy_revision, root_physical_id, head_oid, source)
        self._idle(except_session)
        return self.outcome

    async def abort(
        self,
        worktree_id: str,
        policy_revision: int,
        root_physical_id: str,
        head_oid: str,
        *,
        except_session: str | None = None,
    ) -> str:
        self._enter("abort", worktree_id, policy_revision, root_physical_id, head_oid)
        self._idle(except_session)
        return NEW


def sync_rig(
    tmp_path: Path, make: Any = None
) -> tuple[Rig, Trees, FakeHealth, FakeUpdate, str, tuple[int, str]]:
    """A trusted project with the stand-ins; `make(workspace_id)` gives its trees. Returns the
    rig, the stand-ins, the project's id and its registration (policy revision, physical id)."""
    trees, health, update = Trees(), FakeHealth(), FakeUpdate()
    rig, _fake, workspace_id, _work = trusted_rig(
        tmp_path, trees, code_health=health, code_update=update
    )
    if make is not None:
        trees.rows = make(workspace_id)
    workspace = rig.workspaces.get(workspace_id, kind="code")
    return (
        rig,
        trees,
        health,
        update,
        workspace_id,
        (
            workspace.policy_revision,
            workspace.root.physical_id,
        ),
    )


def refusal(code_name: str) -> tuple[int, str]:
    return integration_api._STATUS[code_name], integration_api._MESSAGES[code_name]


def test_project_health_reads_the_whole_project_without_a_bot_copy(tmp_path: Path) -> None:
    views: dict[str, WorktreeView] = {}

    def make(workspace_id: str) -> list[WorktreeView]:
        views["mine"] = tree("mine", workspace_id, owner=SESSION)
        views["bot"] = tree("bot-copy", workspace_id, origin="bot", owner=OTHER)
        return list(views.values())

    rig, _trees, health, _update, workspace_id, _reg = sync_rig(tmp_path, make)
    health.rows = [row(views["mine"]), row(views["bot"])]
    response = rig.send("GET", "projects/demo-app/health")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    body = response.json()
    assert (body["workspace_id"], body["base"]) == (workspace_id, BASE)
    assert body["main"] == {"branch": "main", "changes": 0, "truncated": False}
    # A chat never sees a Bot's copy, in health either.
    assert body["worktrees"] == [row(views["mine"])]
    assert health.calls == [(workspace_id, None)]
    assert rig.journal() == []


def test_worktree_health_reads_one_row(tmp_path: Path) -> None:
    views: list[WorktreeView] = []
    rig, _trees, health, _update, workspace_id, _reg = sync_rig(
        tmp_path, lambda ws: views.append(tree("theirs", ws, owner=OTHER)) or views
    )
    [theirs] = views
    health.rows = [row(theirs)]
    response = rig.send("GET", f"worktrees/{theirs.worktree_id}/health")
    assert response.status_code == 200
    assert response.json()["worktrees"] == [row(theirs)] and response.json()["main"] is None
    assert health.calls == [(workspace_id, theirs.worktree_id)]


def test_health_never_reads_a_bot_copy_or_an_unknown_tree(tmp_path: Path) -> None:
    views: list[WorktreeView] = []
    rig, _trees, health, _update, _ws, _reg = sync_rig(
        tmp_path, lambda ws: views.append(tree("bot", ws, origin="bot")) or views
    )
    [bot] = views
    assert code(rig.send("GET", f"worktrees/{bot.worktree_id}/health")) == (409, "bot_copy_root")
    assert code(rig.send("GET", f"worktrees/{ident()}/health")) == (404, "unknown_worktree")
    assert code(rig.send("GET", "worktrees/not-an-id/health")) == (404, "unknown_worktree")
    assert code(rig.send("GET", "projects/nope/health")) == (404, "unknown_workspace")
    assert health.calls == []


def test_a_health_refusal_is_the_window_routes_own(tmp_path: Path) -> None:
    rig, _trees, health, _update, _ws, _reg = sync_rig(tmp_path)
    health.raises = CodeError("trust_required")
    response = rig.send("GET", "projects/demo-app/health")
    assert code(response) == (409, "trust_required")
    assert response.json()["error"]["message"] == refusal("trust_required")[1]


def test_project_fetch_fetches_the_base_at_the_registration_and_is_journaled(
    tmp_path: Path,
) -> None:
    rig, _trees, _health, update, workspace_id, (revision, physical_id) = sync_rig(tmp_path)
    response = rig.send("POST", "projects/demo-app/fetch")
    assert response.status_code == 200
    assert response.json() == {"outcome": "fetched", "base": "origin/main", "oid": NEW}
    assert update.calls == [("fetch_base", workspace_id, revision, physical_id)]
    assert rig.held() == []
    assert [(entry["operation"], entry["target"]) for entry in rig.journal()] == [
        ("projects.fetch", workspace_id)
    ]


@pytest.mark.parametrize("code_name", FETCH_CODES)
def test_each_fetch_refusal_is_the_window_routes_own(tmp_path: Path, code_name: str) -> None:
    rig, _trees, _health, update, _ws, _reg = sync_rig(tmp_path)
    update.failing["fetch_base"] = CodeError(code_name)
    response = rig.send("POST", "projects/demo-app/fetch")
    status, message = refusal(code_name)
    assert code(response) == (status, code_name)
    assert response.json()["error"]["message"] == message
    assert rig.journal() == []


def test_update_on_the_chats_own_cli_tree_merges_at_once(tmp_path: Path) -> None:
    views: list[WorktreeView] = []
    rig, _trees, _health, update, _ws, (revision, physical_id) = sync_rig(
        tmp_path, lambda ws: views.append(tree("mine", ws, owner=SESSION)) or views
    )
    [mine] = views
    body = {"source": "remote", "head_oid": OID}
    response = rig.send("POST", f"worktrees/{mine.worktree_id}/update", body)
    assert response.status_code == 200
    assert response.json() == {
        "outcome": "merged",
        "head_oid": NEW,
        "fetched": True,
        "source": "origin/main",
    }
    assert update.calls == [("update", mine.worktree_id, revision, physical_id, OID, "remote")]
    assert rig.held() == []
    assert [(entry["operation"], entry["target"]) for entry in rig.journal()] == [
        ("worktrees.update", mine.worktree_id)
    ]


def test_a_conflict_answers_its_count(tmp_path: Path) -> None:
    views: list[WorktreeView] = []
    rig, _trees, _health, update, _ws, _reg = sync_rig(
        tmp_path, lambda ws: views.append(tree("mine", ws, owner=SESSION)) or views
    )
    update.outcome = UpdateResult("conflict", OID, False, "origin/main", 2)
    body = {"source": "base", "head_oid": OID}
    response = rig.send("POST", f"worktrees/{views[0].worktree_id}/update", body)
    assert response.json() == {
        "outcome": "conflict",
        "head_oid": OID,
        "fetched": False,
        "source": "origin/main",
        "conflicts": 2,
    }


def test_abort_on_the_chats_own_cli_tree_aborts_at_once(tmp_path: Path) -> None:
    views: list[WorktreeView] = []
    rig, _trees, _health, update, _ws, (revision, physical_id) = sync_rig(
        tmp_path, lambda ws: views.append(tree("mine", ws, owner=SESSION)) or views
    )
    [mine] = views
    response = rig.send("POST", f"worktrees/{mine.worktree_id}/abort", {"head_oid": OID})
    assert response.status_code == 200
    assert response.json() == {"outcome": "aborted", "head_oid": NEW}
    assert update.calls == [("abort", mine.worktree_id, revision, physical_id, OID)]
    assert [entry["operation"] for entry in rig.journal()] == ["worktrees.abort"]


def test_update_on_another_chats_tree_waits_for_apply_and_applies_the_same_update(
    tmp_path: Path,
) -> None:
    views: list[WorktreeView] = []
    rig, _trees, _health, update, _ws, (revision, physical_id) = sync_rig(
        tmp_path, lambda ws: views.append(tree("theirs", ws, owner=OTHER)) or views
    )
    [theirs] = views
    body = {"source": "base", "head_oid": OID}
    response = rig.send("POST", f"worktrees/{theirs.worktree_id}/update", body)
    assert response.status_code == 202
    pending = response.json()["pending"]
    assert update.calls == []
    [hold] = rig.held()
    assert hold["change_id"] == pending["change_id"] and hold["kind"] == "worktree_change"
    assert hold["summary"] == {
        "action": "update",
        "name": "theirs",
        "project": "proj",
        "branch": "viki/theirs",
        "path": "/work/proj/theirs",
        "ignored": "",
        "source": "base",
    }
    listed = rig.send("GET", "status").json()["changes"]["pending"]
    assert [(item["kind"], item["action"], item["name"]) for item in listed] == [
        ("worktree_change", "update", "theirs")
    ]
    applied = rig.decide(pending["change_id"])
    assert applied.status_code == 200
    assert applied.json()["result"] == {
        "worktree_id": theirs.worktree_id,
        "outcome": "merged",
        "head_oid": NEW,
        "fetched": True,
        "source": "origin/main",
    }
    # The head the chat read, at the registration it asked under.
    assert update.calls == [("update", theirs.worktree_id, revision, physical_id, OID, "base")]


@pytest.mark.parametrize(
    ("conflicts", "message"),
    [
        (1, "The merge stopped with 1 conflict. Fix it in a chat."),
        (2, "The merge stopped with 2 conflicts. Fix them in a chat."),
    ],
)
def test_an_applied_update_that_stops_with_conflicts_ends_failed(
    tmp_path: Path, conflicts: int, message: str
) -> None:
    views: list[WorktreeView] = []
    rig, _trees, _health, update, _ws, _reg = sync_rig(
        tmp_path, lambda ws: views.append(tree("theirs", ws, owner=OTHER)) or views
    )
    update.outcome = UpdateResult("conflict", OID, True, "origin/main", conflicts)
    body = {"source": "base", "head_oid": OID}
    held = rig.send("POST", f"worktrees/{views[0].worktree_id}/update", body)
    stopped = rig.decide(held.json()["pending"]["change_id"])
    assert code(stopped) == (409, "update_conflict")
    assert stopped.json()["error"]["message"] == message
    assert [entry["state"] for entry in rig.journal()] == ["failed"]


def test_abort_on_a_window_tree_waits_for_apply(tmp_path: Path) -> None:
    views: list[WorktreeView] = []
    rig, _trees, _health, update, _ws, _reg = sync_rig(
        tmp_path, lambda ws: views.append(tree("window", ws, origin="ui")) or views
    )
    [window] = views
    response = rig.send("POST", f"worktrees/{window.worktree_id}/abort", {"head_oid": OID})
    assert response.status_code == 202 and update.calls == []
    [hold] = rig.held()
    assert (hold["summary"]["action"], "source" in hold["summary"]) == ("abort", False)
    applied = rig.decide(response.json()["pending"]["change_id"])
    assert applied.json()["result"] == {
        "worktree_id": window.worktree_id,
        "outcome": "aborted",
        "head_oid": NEW,
    }


def test_the_same_tree_acts_for_its_owner_and_is_held_for_another_chat(tmp_path: Path) -> None:
    views: list[WorktreeView] = []
    rig, _trees, _health, update, _ws, _reg = sync_rig(
        tmp_path, lambda ws: views.append(tree("mine", ws, owner=SESSION)) or views
    )
    [mine] = views
    second = other_chat(rig)
    with rig.client:
        held = as_chat(rig, second, f"worktrees/{mine.worktree_id}/abort", {"head_oid": OID})
    assert held.status_code == 202 and update.calls == []
    mine_abort = rig.send("POST", f"worktrees/{mine.worktree_id}/abort", {"head_oid": OID})
    assert mine_abort.status_code == 200
    assert [call[0] for call in update.calls] == ["abort"]


def test_own_tree_update_and_abort_act_while_the_calling_chats_own_turn_runs(
    tmp_path: Path,
) -> None:
    views: list[WorktreeView] = []
    rig, _trees, _health, update, _ws, _reg = sync_rig(
        tmp_path, lambda ws: views.append(tree("mine", ws, owner=SESSION)) or views
    )
    [mine] = views
    update.running = {SESSION}  # the turn that ran the command
    body = {"source": "base", "head_oid": OID}
    updated = rig.send("POST", f"worktrees/{mine.worktree_id}/update", body)
    assert updated.status_code == 200 and updated.json()["outcome"] == "merged"
    aborted = rig.send("POST", f"worktrees/{mine.worktree_id}/abort", {"head_oid": OID})
    assert aborted.status_code == 200 and aborted.json()["outcome"] == "aborted"
    assert update.excepted == [SESSION, SESSION] and rig.held() == []
    assert sorted(entry["operation"] for entry in rig.journal()) == [
        "worktrees.abort",
        "worktrees.update",
    ]
    # Another chat's turn in the same tree still holds it.
    update.running = {SESSION, OTHER}
    busy = rig.send("POST", f"worktrees/{mine.worktree_id}/update", body)
    assert code(busy) == (409, "checkout_busy")


def test_apply_of_a_held_change_never_excepts_the_requesters_running_turn(
    tmp_path: Path,
) -> None:
    views: list[WorktreeView] = []
    rig, _trees, _health, update, _ws, _reg = sync_rig(
        tmp_path, lambda ws: views.append(tree("theirs", ws, owner=OTHER)) or views
    )
    [theirs] = views
    update.running = {SESSION}  # the chat that asked is still in its turn
    for operation, body in (
        ("update", {"source": "base", "head_oid": OID}),
        ("abort", {"head_oid": OID}),
    ):
        response = rig.send("POST", f"worktrees/{theirs.worktree_id}/{operation}", body)
        assert response.status_code == 202, operation
        applied = rig.decide(response.json()["pending"]["change_id"])
        assert code(applied) == (409, "checkout_busy"), operation
    assert update.excepted == [None, None]


def test_a_held_update_whose_tree_changed_is_refused_at_apply(tmp_path: Path) -> None:
    views: list[WorktreeView] = []
    rig, trees, _health, update, _ws, _reg = sync_rig(
        tmp_path, lambda ws: views.append(tree("theirs", ws, owner=OTHER)) or views
    )
    [theirs] = views
    body = {"source": "base", "head_oid": OID}
    change = rig.send("POST", f"worktrees/{theirs.worktree_id}/update", body).json()["pending"]
    trees.rows = [trees._swap(theirs, state="removed")]
    assert code(rig.decide(change["change_id"])) == (409, "worktree_not_ready")
    assert update.calls == []


def test_a_held_update_the_service_then_refuses_is_the_window_routes_refusal(
    tmp_path: Path,
) -> None:
    views: list[WorktreeView] = []
    rig, _trees, _health, update, _ws, _reg = sync_rig(
        tmp_path, lambda ws: views.append(tree("theirs", ws, owner=OTHER)) or views
    )
    update.failing["update"] = CodeError("stale_review")
    body = {"source": "base", "head_oid": OID}
    change = rig.send("POST", f"worktrees/{views[0].worktree_id}/update", body).json()["pending"]
    refused = rig.decide(change["change_id"])
    assert code(refused) == (409, "stale_review")
    assert refused.json()["error"]["message"] == refusal("stale_review")[1]


def test_update_and_abort_never_reach_a_bot_copy(tmp_path: Path) -> None:
    views: list[WorktreeView] = []
    rig, _trees, _health, update, _ws, _reg = sync_rig(
        tmp_path, lambda ws: views.append(tree("bot", ws, origin="bot", owner=SESSION)) or views
    )
    [bot] = views
    for operation, body in (
        ("update", {"source": "base", "head_oid": OID}),
        ("abort", {"head_oid": OID}),
    ):
        response = rig.send("POST", f"worktrees/{bot.worktree_id}/{operation}", body)
        assert code(response) == (409, "bot_copy_root"), operation
    assert update.calls == [] and rig.held() == [] and rig.journal() == []


@pytest.mark.parametrize("state", ["removed", "creating", "kept"])
def test_update_on_a_tree_that_is_not_ready_is_refused_not_held(tmp_path: Path, state: str) -> None:
    views: list[WorktreeView] = []
    rig, _trees, _health, update, _ws, _reg = sync_rig(
        tmp_path,
        lambda ws: (
            views.extend(
                [
                    tree("mine", ws, owner=SESSION, state=state),
                    tree("x", ws, owner=OTHER, state=state),
                ]
            )
            or views
        ),
    )
    for found in views:
        response = rig.send(
            "POST", f"worktrees/{found.worktree_id}/update", {"source": "base", "head_oid": OID}
        )
        assert code(response) == (409, "worktree_not_ready")
    assert update.calls == [] and rig.held() == []


@pytest.mark.parametrize("code_name", UPDATE_CODES)
def test_each_update_refusal_is_the_window_routes_own(tmp_path: Path, code_name: str) -> None:
    views: list[WorktreeView] = []
    rig, _trees, _health, update, _ws, _reg = sync_rig(
        tmp_path, lambda ws: views.append(tree("mine", ws, owner=SESSION)) or views
    )
    update.failing["update"] = CodeError(code_name)
    body = {"source": "base", "head_oid": OID}
    response = rig.send("POST", f"worktrees/{views[0].worktree_id}/update", body)
    status, message = refusal(code_name)
    assert code(response) == (status, code_name)
    assert response.json()["error"]["message"] == message
    assert rig.journal() == []


@pytest.mark.parametrize("code_name", ABORT_CODES)
def test_each_abort_refusal_is_the_window_routes_own(tmp_path: Path, code_name: str) -> None:
    views: list[WorktreeView] = []
    rig, _trees, _health, update, _ws, _reg = sync_rig(
        tmp_path, lambda ws: views.append(tree("mine", ws, owner=SESSION)) or views
    )
    update.failing["abort"] = CodeError(code_name)
    response = rig.send("POST", f"worktrees/{views[0].worktree_id}/abort", {"head_oid": OID})
    status, message = refusal(code_name)
    assert code(response) == (status, code_name)
    assert response.json()["error"]["message"] == message


def test_a_code_the_window_table_does_not_know_is_unavailable(tmp_path: Path) -> None:
    views: list[WorktreeView] = []
    rig, _trees, _health, update, _ws, _reg = sync_rig(
        tmp_path, lambda ws: views.append(tree("mine", ws, owner=SESSION)) or views
    )
    update.failing["abort"] = CodeError("something_new")
    response = rig.send("POST", f"worktrees/{views[0].worktree_id}/abort", {"head_oid": OID})
    assert code(response) == (503, "unavailable")


def test_update_and_abort_take_exactly_their_bodies(tmp_path: Path) -> None:
    views: list[WorktreeView] = []
    rig, _trees, _health, update, _ws, _reg = sync_rig(
        tmp_path, lambda ws: views.append(tree("mine", ws, owner=SESSION)) or views
    )
    tree_path = f"worktrees/{views[0].worktree_id}"
    for operation, body in (
        ("update", {"source": "main", "head_oid": OID}),
        ("update", {"source": "base", "head_oid": "HEAD"}),
        ("update", {"source": "base", "head_oid": OID[:39]}),
        ("update", {"source": "base"}),
        ("update", {"source": "base", "head_oid": OID, "ref": "x"}),
        ("abort", {"head_oid": None}),
        ("abort", {}),
        ("abort", {"head_oid": OID, "source": "base"}),
    ):
        response = rig.send("POST", f"{tree_path}/{operation}", body)
        assert code(response) == (400, "invalid_input"), (operation, body)
    for method, operation in (
        ("GET", f"{tree_path}/update"),
        ("POST", f"{tree_path}/health"),
        ("GET", "projects/demo-app/fetch"),
        ("POST", "projects/demo-app/health"),
    ):
        assert code(rig.send(method, operation)) == (404, "not_found"), (method, operation)
    assert update.calls == []


def test_without_the_services_each_sync_operation_gets_503(tmp_path: Path) -> None:
    views: list[WorktreeView] = []
    trees = Trees()
    rig, _fake, workspace_id, _work = trusted_rig(tmp_path, trees)
    views.append(tree("mine", workspace_id, owner=SESSION))
    trees.rows = views
    tree_path = f"worktrees/{views[0].worktree_id}"
    for method, operation, body in (
        ("GET", "projects/demo-app/health", None),
        ("GET", f"{tree_path}/health", None),
        ("POST", "projects/demo-app/fetch", None),
        ("POST", f"{tree_path}/update", {"source": "base", "head_oid": OID}),
        ("POST", f"{tree_path}/abort", {"head_oid": OID}),
    ):
        response = rig.send(method, operation, body)
        assert code(response) == (503, "unavailable"), operation
        assert response.json()["error"]["message"] == "Projects aren't available."
