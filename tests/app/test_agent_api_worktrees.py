"""The agent surface's worktree change operations: make, set, finish and restore a worktree, whose
owner a chat's session fixes and whose `done` waits for the window's Apply unless it is the chat's
own tree, and the refusal each one answers.

The project service is real (over the rig's store and a tmp work home); the worktree service is a
stand-in that records each call and answers `WorktreeView` rows, so the surface's own admission,
ownership and journal are what is under test."""

from __future__ import annotations

from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from tests.app.test_agent_api import SESSION, Rig, code, ident
from tests.app.test_agent_api_projects import OID, OTHER, FakeWorktrees, rig_with, tree
from viki_agent.app import agent_api
from viki_agent.code.projects import ProjectError, ProjectService
from viki_agent.code.worktree_rules import REASONS, Decision
from viki_agent.code.worktrees import CardLink, Worktree, WorktreeError, WorktreeView
from viki_agent.storage import WorkspaceRow
from viki_agent.workspaces import _with_policy  # pyright: ignore[reportPrivateUsage]

STAMP = "2026-12-01T00:00:00.000Z"
# Every keep verdict `WorktreeService.done` raises as its own code: a refusal, never a failure.
KEEP_CODES = [
    "pinned",
    "worktree_in_use",
    "worktree_busy",
    "trust_required",
    "unknown",
    "locked",
    "submodule",
    "embedded_repo",
    "worktree_refs",
    "hidden_changes",
    "in_progress",
    "branch_changed",
    "pr_open",
    "filtered",
    "large_untracked",
    "changed",
    "git_refused",
    "bot_chat",
    "worktree_not_ready",
    "bot_copy_root",
]


class Trees(FakeWorktrees):
    """`FakeWorktrees` that also makes, sets, finishes and restores. `failing` maps a method
    name to the exception it raises; `verdict` is what `done` acts on."""

    def __init__(self, views: list[WorktreeView] | None = None) -> None:
        super().__init__(views)
        self.failing: dict[str, Exception] = {}
        self.verdict = "remove"

    def _enter(self, method: str, *args: Any) -> None:
        self.calls.append((method, *args))
        if method in self.failing:
            raise self.failing[method]

    def _swap(self, found: WorktreeView, **changes: Any) -> WorktreeView:
        changed = replace(found, **changes)
        self.rows = [changed if row.worktree_id == found.worktree_id else row for row in self.rows]
        return changed

    def _get(self, worktree_id: str) -> WorktreeView:
        found = self.view(worktree_id)
        assert found is not None
        return found

    async def create_named(
        self,
        workspace_id: str,
        policy_revision: int,
        root_physical_id: str,
        folder: Path,
        scratch_root: Path,
        name: str,
        *,
        base: str | None,
        branch: str | None,
        purpose: str,
        owner_session: str,
        card: CardLink | None = None,
    ) -> Worktree:
        self._enter(
            "create_named",
            workspace_id,
            policy_revision,
            root_physical_id,
            folder,
            scratch_root,
            name,
            base,
            branch,
            purpose,
            owner_session,
            card,
        )
        made = replace(
            tree(name, workspace_id, owner=owner_session, purpose=purpose),
            branch=branch or f"viki/{name}",
            path=str(folder / name),
            scratch=str(scratch_root / name),
            card=card,
        )
        self.rows.append(made)
        return Worktree(
            made.worktree_id, workspace_id, made.path, made.branch, OID, "ready", STAMP, STAMP
        )

    async def set_detail(
        self, worktree_id: str, *, purpose: str | None = None, pinned: bool | None = None
    ) -> WorktreeView:
        self._enter("set_detail", worktree_id, purpose, pinned)
        found = self._get(worktree_id)
        return self._swap(
            found,
            purpose=found.purpose if purpose is None else purpose,
            pinned=found.pinned if pinned is None else pinned,
        )

    async def done(self, worktree_id: str) -> Decision:
        self._enter("done", worktree_id)
        self._swap(self._get(worktree_id), state="removed")
        return Decision(worktree_id, self.verdict, "merged", None, None, None)  # type: ignore[arg-type]

    async def restore(
        self, worktree_id: str, policy_revision: int, root_physical_id: str
    ) -> Worktree:
        self._enter("restore", worktree_id, policy_revision, root_physical_id)
        found = self._swap(self._get(worktree_id), state="ready")
        return Worktree(
            found.worktree_id,
            found.workspace_id,
            found.path,
            found.branch,
            OID,
            "ready",
            STAMP,
            STAMP,
        )

    def calls_of(self, method: str) -> list[tuple[Any, ...]]:
        return [call for call in self.calls if call[0] == method]


def trusted_rig(
    tmp_path: Path,
    fake: Trees | None = None,
    *,
    configured: str | None = "",
    code_health: object | None = None,
    code_update: object | None = None,
) -> tuple[Rig, Trees, str, Path]:
    """`rig_with` whose code folder is trusted (ordinary), with its id and the work home."""
    fake = fake or Trees()
    rig, workspace_id, work, _root = rig_with(
        tmp_path, fake, configured=configured, code_health=code_health, code_update=code_update
    )

    def trust(current: WorkspaceRow | None, _rows: list[WorkspaceRow]) -> WorkspaceRow:
        assert current is not None
        return _with_policy(current, "ordinary", ident())

    rig.state.store.update_workspace(workspace_id, trust)
    return rig, fake, workspace_id, work


def new_body(**given: Any) -> dict[str, Any]:
    return {
        "project": "demo-app",
        "name": "fix-1",
        "from": None,
        "branch": None,
        "purpose": None,
        "card": None,
        **given,
    }


def post(rig: Rig, operation: str, body: dict[str, Any] | None = None) -> Any:
    return rig.send("POST", operation, body)


def other_chat(rig: Rig) -> Any:
    """A second live grant, for the chat `OTHER`; its requests are that chat's."""
    grant = rig.grants.issue(OTHER)
    assert grant is not None
    return grant


def as_chat(rig: Rig, grant: Any, operation: str, body: dict[str, Any] | None = None) -> Any:
    return rig.client.post(
        f"/api/agent/{grant.id}/{operation}",
        headers={"authorization": f"Bearer {grant.token}"},
        json=body,
    )


def test_new_makes_a_worktree_in_the_work_home_owned_by_the_calling_chat(tmp_path: Path) -> None:
    rig, fake, workspace_id, work = trusted_rig(tmp_path)
    workspace = rig.workspaces.get(workspace_id, kind="code")
    response = post(
        rig,
        "worktrees",
        new_body(**{"from": "main", "branch": "viki/x", "purpose": "try the fix"}),
    )
    assert response.status_code == 201
    assert response.headers["cache-control"] == "no-store"
    [made] = fake.rows
    assert fake.calls_of("create_named") == [
        (
            "create_named",
            workspace_id,
            workspace.policy_revision,
            workspace.root.physical_id,
            work / "demo-app",
            work / "demo-app" / ".scratch",
            "fix-1",
            "main",
            "viki/x",
            "try the fix",
            SESSION,
            None,
        )
    ]
    body = response.json()["worktree"]
    assert (body["worktree_id"], body["name"], body["mine"]) == (made.worktree_id, "fix-1", True)
    assert body["purpose"] == "try the fix" and body["branch"] == "viki/x"
    assert "owner_session" not in response.text and SESSION not in response.text
    assert (work / "demo-app" / ".scratch").is_dir()
    assert [(entry["operation"], entry["target"]) for entry in rig.journal()] == [
        ("worktrees.new", made.worktree_id)
    ]
    assert rig.held() == []


def test_new_defaults_leave_the_base_branch_and_purpose_to_the_service(tmp_path: Path) -> None:
    rig, fake, _workspace_id, _work = trusted_rig(tmp_path)
    assert post(rig, "worktrees", new_body()).status_code == 201
    [call] = fake.calls_of("create_named")
    assert call[6:12] == ("fix-1", None, None, "", SESSION, None)


def test_new_owner_is_the_chat_that_asked_never_a_field_of_the_request(tmp_path: Path) -> None:
    rig, fake, _workspace_id, _work = trusted_rig(tmp_path)
    smuggled = post(rig, "worktrees", {**new_body(), "owner_session": OTHER})
    assert code(smuggled) == (400, "invalid_input")
    assert fake.calls == []
    second = other_chat(rig)
    with rig.client:
        asked = as_chat(rig, second, "worktrees", new_body(name="theirs"))
    assert asked.status_code == 201
    assert asked.json()["worktree"]["mine"] is True
    assert fake.calls_of("create_named")[0][-2] == OTHER
    # This chat sees the other's tree as not its own.
    listed = rig.send("GET", "worktrees").json()["worktrees"]
    assert [(row["name"], row["mine"]) for row in listed] == [("theirs", False)]
    assert rig.journal() == []  # the journal is per chat


@pytest.mark.parametrize(
    "body",
    [
        {"project": "demo-app", "name": "a", "from": None, "branch": None},
        {"project": "demo-app", "name": "a", "from": None, "branch": None, "purpose": None},
        {**new_body(), "extra": 1},
        new_body(project=5),
        new_body(project=None),
        new_body(name=None),
        new_body(name=["a"]),
        new_body(**{"from": 5}),
        new_body(branch=["viki/a"]),
        new_body(purpose=7),
    ],
)
def test_new_refuses_a_malformed_body_before_anything(tmp_path: Path, body: dict[str, Any]) -> None:
    rig, fake, _workspace_id, work = trusted_rig(tmp_path)
    assert code(post(rig, "worktrees", body)) == (400, "invalid_input")
    assert fake.calls == [] and not work.exists()
    assert rig.journal() == []


@pytest.mark.parametrize(
    ("given", "status", "refusal"),
    [
        ({"name": "Bad Name"}, 400, "invalid_name"),
        ({"name": ""}, 400, "invalid_name"),
        ({"name": "../x"}, 400, "invalid_name"),
        ({"branch": "bad branch"}, 400, "invalid_branch"),
        ({"purpose": "two\nlines"}, 400, "invalid_purpose"),
        ({"purpose": "x" * 201}, 400, "invalid_purpose"),
        ({"project": "other"}, 404, "unknown_workspace"),
    ],
)
def test_new_refuses_a_bad_request_before_it_makes_any_folder(
    tmp_path: Path, given: dict[str, Any], status: int, refusal: str
) -> None:
    rig, fake, _workspace_id, work = trusted_rig(tmp_path)
    response = post(rig, "worktrees", new_body(**given))
    assert code(response) == (status, refusal)
    assert response.json()["error"]["message"] == agent_api._TREE_MESSAGES[refusal]
    assert fake.calls == [] and not work.exists()
    assert rig.journal() == [] and rig.held() == []


def test_new_refuses_an_untrusted_folder_before_it_makes_any_folder(tmp_path: Path) -> None:
    rig, _workspace_id, work, _root = rig_with(tmp_path, fake := Trees())
    response = post(rig, "worktrees", new_body())
    assert code(response) == (409, "trust_required")
    assert fake.calls == [] and not work.exists()
    assert rig.journal() == []


@pytest.mark.parametrize("configured", ["relative", None])
def test_new_refuses_an_unusable_work_home_and_makes_nothing(
    tmp_path: Path, configured: str | None
) -> None:
    rig, fake, _workspace_id, _work = trusted_rig(tmp_path, configured=configured)
    response = post(rig, "worktrees", new_body())
    assert code(response) == (409, "work_home_unusable")
    assert fake.calls == [] and not (tmp_path / "relative").exists()


def test_new_refuses_a_low_disk_with_the_folders_made_and_no_tree(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def short(_self: ProjectService, _path: Path) -> None:
        raise ProjectError("low_disk")

    monkeypatch.setattr(ProjectService, "require_space", short)
    rig, fake, _workspace_id, _work = trusted_rig(tmp_path)
    response = post(rig, "worktrees", new_body())
    assert code(response) == (507, "low_disk")
    assert response.json()["error"]["message"] == agent_api._TREE_MESSAGES["low_disk"]
    assert fake.calls == [] and fake.rows == [] and rig.journal() == []


@pytest.mark.parametrize(
    ("raised", "status"),
    [
        ("invalid_name", 400),
        ("invalid_branch", 400),
        ("invalid_purpose", 400),
        ("invalid_base", 400),
        ("ref_not_found", 404),
        ("name_taken", 409),
        ("branch_exists", 409),
        ("worktree_limit", 409),
        ("trust_required", 409),
        ("ordinary_workspace_required", 409),
        ("not_repository", 409),
        ("no_commits", 409),
        ("unavailable", 503),
        ("git_failed", 503),
    ],
)
def test_new_keeps_each_service_refusal_its_status_and_fixed_message(
    tmp_path: Path, raised: str, status: int
) -> None:
    fake = Trees()
    fake.failing["create_named"] = WorktreeError(raised)
    rig, _fake, _workspace_id, _work = trusted_rig(tmp_path, fake)
    response = post(rig, "worktrees", new_body())
    expected = {"ordinary_workspace_required": "trust_required"}.get(raised, raised)
    assert code(response) == (status, expected)
    assert response.json()["error"]["message"] == agent_api._TREE_MESSAGES[expected]
    assert rig.journal() == [] and rig.held() == []


def test_new_with_an_unlisted_failure_is_a_503_that_names_nothing_of_its_cause(
    tmp_path: Path,
) -> None:
    fake = Trees()
    fake.failing["create_named"] = OSError("C:/secret/place failed")
    rig, _fake, _workspace_id, _work = trusted_rig(tmp_path, fake)
    response = post(rig, "worktrees", new_body())
    assert code(response) == (503, "unavailable")
    assert "secret" not in response.text and rig.journal() == []


def test_new_needs_both_services(tmp_path: Path) -> None:
    for rig in (
        Rig(tmp_path / "none"),
        Rig(tmp_path / "trees", worktrees=Trees()),
        Rig(tmp_path / "projects", projects=object()),
    ):
        response = post(rig, "worktrees", new_body())
        assert code(response) == (503, "unavailable")


def set_body(purpose: Any = None, pinned: Any = None) -> dict[str, Any]:
    return {"purpose": purpose, "pinned": pinned}


def test_set_changes_the_purpose_and_the_pin_and_journals_it(tmp_path: Path) -> None:
    mine = tree("mine", ident(), owner=SESSION)
    rig, fake, _workspace_id, _work = trusted_rig(tmp_path, Trees([mine]))
    response = post(rig, f"worktrees/{mine.worktree_id}/set", set_body("keep this", True))
    assert response.status_code == 200
    shown = response.json()["worktree"]
    assert (shown["purpose"], shown["pinned"], shown["mine"]) == ("keep this", True, True)
    assert "owner_session" not in response.text
    assert fake.calls_of("set_detail") == [("set_detail", mine.worktree_id, "keep this", True)]
    # One alone leaves the other as it was; an unpin is a real False, not a missing value.
    assert post(rig, f"worktrees/{mine.worktree_id}/set", set_body(pinned=False)).status_code == 200
    assert fake.calls_of("set_detail")[-1] == ("set_detail", mine.worktree_id, None, False)
    assert [entry["operation"] for entry in rig.journal()] == ["worktrees.set", "worktrees.set"]


def test_set_names_the_window_trees_and_other_chats_too_as_the_spec_says(tmp_path: Path) -> None:
    window, theirs = tree("w", ident(), origin="ui"), tree("t", ident(), owner=OTHER)
    rig, fake, _workspace_id, _work = trusted_rig(tmp_path, Trees([window, theirs]))
    for found in (window, theirs):
        response = post(rig, f"worktrees/{found.worktree_id}/set", set_body(pinned=True))
        assert response.status_code == 200
        assert response.json()["worktree"]["mine"] is False


@pytest.mark.parametrize(
    "body",
    [
        {"purpose": None, "pinned": None},
        {"purpose": "x"},
        {"pinned": True},
        {"purpose": "x", "pinned": True, "extra": 1},
        {"purpose": 3, "pinned": None},
        {"purpose": None, "pinned": "yes"},
        {"purpose": None, "pinned": 1},
    ],
)
def test_set_refuses_a_malformed_body_before_calling_the_service(
    tmp_path: Path, body: dict[str, Any]
) -> None:
    mine = tree("mine", ident(), owner=SESSION)
    rig, fake, _workspace_id, _work = trusted_rig(tmp_path, Trees([mine]))
    assert code(post(rig, f"worktrees/{mine.worktree_id}/set", body)) == (400, "invalid_input")
    assert fake.calls == [] and rig.journal() == []


@pytest.mark.parametrize(
    "target",
    # A fixed id: a random one would give each xdist worker a different test name.
    ["abc", "-", "A" * 36, "165A2030-9EE0-4F35-BBB7-233AB3765876"],
)
def test_a_change_to_an_id_that_is_not_canonical_names_no_worktree(
    tmp_path: Path, target: str
) -> None:
    rig, fake, _workspace_id, _work = trusted_rig(tmp_path)
    for operation, body in (("set", set_body(pinned=True)), ("done", None), ("restore", None)):
        response = post(rig, f"worktrees/{target}/{operation}", body)
        assert code(response) == (404, "unknown_worktree"), (target, operation)
    assert fake.calls == []


@pytest.mark.parametrize(
    ("raised", "status"),
    [
        ("unknown_worktree", 404),
        ("worktree_not_ready", 409),
        ("bot_copy_root", 409),
        ("invalid_purpose", 400),
        ("unavailable", 503),
    ],
)
def test_set_keeps_each_service_refusal_its_status_and_fixed_message(
    tmp_path: Path, raised: str, status: int
) -> None:
    mine = tree("mine", ident(), owner=SESSION)
    fake = Trees([mine])
    fake.failing["set_detail"] = WorktreeError(raised)
    rig, _fake, _workspace_id, _work = trusted_rig(tmp_path, fake)
    response = post(rig, f"worktrees/{mine.worktree_id}/set", set_body("x"))
    assert code(response) == (status, raised)
    assert response.json()["error"]["message"] == agent_api._TREE_MESSAGES[raised]
    assert rig.journal() == []


@pytest.mark.parametrize(("verdict", "outcome"), [("remove", "removed"), ("archive", "archived")])
def test_done_on_the_chats_own_cli_tree_applies_at_once(
    tmp_path: Path, verdict: str, outcome: str
) -> None:
    mine = tree("mine", ident(), owner=SESSION)
    fake = Trees([mine])
    fake.verdict = verdict
    rig, _fake, _workspace_id, _work = trusted_rig(tmp_path, fake)
    response = post(rig, f"worktrees/{mine.worktree_id}/done")
    assert response.status_code == 200
    body = response.json()
    assert (body["outcome"], body["reason"]) == (outcome, "merged")
    assert (body["worktree"]["worktree_id"], body["worktree"]["state"]) == (
        mine.worktree_id,
        "removed",
    )
    assert fake.calls_of("done") == [("done", mine.worktree_id)]
    assert rig.held() == []
    assert [(entry["operation"], entry["target"]) for entry in rig.journal()] == [
        ("worktrees.done", mine.worktree_id)
    ]


def test_done_on_another_chats_tree_waits_for_apply_and_applies_the_same_done(
    tmp_path: Path,
) -> None:
    theirs = tree("theirs", ident(), owner=OTHER)
    rig, fake, _workspace_id, _work = trusted_rig(tmp_path, Trees([theirs]))
    response = post(rig, f"worktrees/{theirs.worktree_id}/done")
    assert response.status_code == 202
    pending = response.json()["pending"]
    assert fake.calls_of("done") == []
    [hold] = rig.held()
    assert hold["change_id"] == pending["change_id"] and hold["kind"] == "worktree_done"
    assert hold["summary"] == {
        "worktree_id": theirs.worktree_id,
        "name": "theirs",
        "project": "proj",
        "branch": "viki/theirs",
        "path": "/work/proj/theirs",
    }
    listed = rig.send("GET", "status").json()["changes"]["pending"]
    assert listed == [
        {
            "change_id": pending["change_id"],
            "kind": "worktree_done",
            "worktree_id": theirs.worktree_id,
            "name": "theirs",
            "expires_in_s": pending["expires_in_s"],
        }
    ]
    applied = rig.decide(pending["change_id"])
    assert applied.status_code == 200
    assert applied.json()["result"] == {
        "worktree_id": theirs.worktree_id,
        "outcome": "removed",
        "reason": "merged",
    }
    assert fake.calls_of("done") == [("done", theirs.worktree_id)]


def test_done_on_a_window_tree_waits_for_apply(tmp_path: Path) -> None:
    window = tree("window", ident(), origin="ui")
    rig, fake, _workspace_id, _work = trusted_rig(tmp_path, Trees([window]))
    assert post(rig, f"worktrees/{window.worktree_id}/done").status_code == 202
    assert fake.calls_of("done") == []
    assert [hold["kind"] for hold in rig.held()] == ["worktree_done"]


def test_a_held_done_the_owner_rejects_never_runs(tmp_path: Path) -> None:
    theirs = tree("theirs", ident(), owner=OTHER)
    rig, fake, _workspace_id, _work = trusted_rig(tmp_path, Trees([theirs]))
    change = post(rig, f"worktrees/{theirs.worktree_id}/done").json()["pending"]["change_id"]
    assert rig.decide(change, "reject").json() == {"state": "rejected"}
    assert fake.calls_of("done") == []


def test_done_by_the_other_chat_is_held_even_for_a_tree_it_could_have_applied_itself(
    tmp_path: Path,
) -> None:
    """Ownership is the grant's session: the same tree is applied for its owner and held for
    anyone else."""
    mine = tree("mine", ident(), owner=SESSION)
    rig, fake, _workspace_id, _work = trusted_rig(tmp_path, Trees([mine]))
    second = other_chat(rig)
    with rig.client:
        response = as_chat(rig, second, f"worktrees/{mine.worktree_id}/done")
    assert response.status_code == 202 and fake.calls_of("done") == []
    assert post(rig, f"worktrees/{mine.worktree_id}/done").status_code == 200


def test_a_held_done_the_service_then_refuses_is_a_409_with_the_cleanup_message(
    tmp_path: Path,
) -> None:
    theirs = tree("theirs", ident(), owner=OTHER)
    fake = Trees([theirs])
    fake.failing["done"] = WorktreeError("pinned")
    rig, _fake, _workspace_id, _work = trusted_rig(tmp_path, fake)
    change = post(rig, f"worktrees/{theirs.worktree_id}/done").json()["pending"]["change_id"]
    refused = rig.decide(change)
    assert code(refused) == (409, "pinned")
    assert refused.json()["error"]["message"] == agent_api._TREE_MESSAGES["pinned"]


def test_done_and_restore_never_name_a_bot_copy(tmp_path: Path) -> None:
    bot = tree("bot-copy", ident(), origin="bot", owner=OTHER)
    rig, fake, _workspace_id, _work = trusted_rig(tmp_path, Trees([bot]))
    for operation in ("done", "restore"):
        response = post(rig, f"worktrees/{bot.worktree_id}/{operation}")
        assert code(response) == (409, "bot_copy_root"), operation
    assert fake.calls == [] and rig.held() == [] and rig.journal() == []


def test_done_on_an_unknown_tree_is_a_404_and_holds_nothing(tmp_path: Path) -> None:
    rig, fake, _workspace_id, _work = trusted_rig(tmp_path)
    assert code(post(rig, f"worktrees/{ident()}/done")) == (404, "unknown_worktree")
    assert fake.calls == [] and rig.held() == []


@pytest.mark.parametrize("state", ["removed", "creating", "removing", "kept"])
def test_done_on_a_tree_that_is_not_ready_is_refused_not_held(tmp_path: Path, state: str) -> None:
    mine = tree("mine", ident(), owner=SESSION, state=state)
    theirs = tree("theirs", ident(), owner=OTHER, state=state)
    rig, fake, _workspace_id, _work = trusted_rig(tmp_path, Trees([mine, theirs]))
    for found in (mine, theirs):
        response = post(rig, f"worktrees/{found.worktree_id}/done")
        assert code(response) == (409, "worktree_not_ready")
    assert fake.calls == [] and rig.held() == [] and rig.journal() == []


def test_done_on_an_adopted_tree_is_refused_not_held(tmp_path: Path) -> None:
    theirs = tree("theirs", ident(), origin="adopted")
    rig, fake, _workspace_id, _work = trusted_rig(tmp_path, Trees([theirs]))
    assert code(post(rig, f"worktrees/{theirs.worktree_id}/done")) == (409, "adopted")
    assert fake.calls == [] and rig.held() == [] and rig.journal() == []


def test_a_second_done_of_a_finished_tree_is_refused(tmp_path: Path) -> None:
    mine = tree("mine", ident(), owner=SESSION)
    rig, fake, _workspace_id, _work = trusted_rig(tmp_path, Trees([mine]))
    assert post(rig, f"worktrees/{mine.worktree_id}/done").status_code == 200
    assert code(post(rig, f"worktrees/{mine.worktree_id}/done")) == (409, "worktree_not_ready")
    assert len(fake.calls_of("done")) == 1


@pytest.mark.parametrize("keep", KEEP_CODES)
def test_every_keep_reason_of_done_is_a_409_with_a_plain_message_never_a_503(
    tmp_path: Path, keep: str
) -> None:
    mine = tree("mine", ident(), owner=SESSION)
    fake = Trees([mine])
    fake.failing["done"] = WorktreeError(keep)
    rig, _fake, _workspace_id, _work = trusted_rig(tmp_path, fake)
    response = post(rig, f"worktrees/{mine.worktree_id}/done")
    assert code(response) == (409, keep)
    message = response.json()["error"]["message"]
    assert message == agent_api._TREE_MESSAGES[keep] and message and "C:" not in message
    # The tree, its row and the journal are as they were.
    assert fake.rows == [mine] and rig.journal() == [] and rig.held() == []


def test_done_of_a_tree_whose_pull_request_is_open_is_told_it_waits_for_the_merge(
    tmp_path: Path,
) -> None:
    mine = tree("mine", ident(), owner=SESSION)
    fake = Trees([mine])
    fake.failing["done"] = WorktreeError("pr_open")
    rig, _fake, _workspace_id, _work = trusted_rig(tmp_path, fake)
    error = post(rig, f"worktrees/{mine.worktree_id}/done").json()["error"]
    assert error == {
        "code": "pr_open",
        "message": "Its pull request is still open. VIKI Agent removes it after the PR merges.",
    }


def test_the_tables_hold_every_cleanup_reason_as_a_409_with_a_message() -> None:
    """A reason `done` never raises (it acts on `merged`, `missing`, `dirty` and `unpushed`) is
    still a plain 409 here, so a reason added to `REASONS` is never a 503."""
    assert [r for r in REASONS if agent_api._TREE_STATUS.get(r) != 409] == []
    assert all(agent_api._TREE_MESSAGES[reason] for reason in REASONS)
    assert {"pr_open", "not_merged"} <= set(REASONS)


@pytest.mark.parametrize(("raised", "status"), [("unavailable", 503), ("git_failed", 503)])
def test_done_failures_that_are_not_a_keep_stay_server_errors(
    tmp_path: Path, raised: str, status: int
) -> None:
    mine = tree("mine", ident(), owner=SESSION)
    fake = Trees([mine])
    fake.failing["done"] = WorktreeError(raised)
    rig, _fake, _workspace_id, _work = trusted_rig(tmp_path, fake)
    assert code(post(rig, f"worktrees/{mine.worktree_id}/done")) == (status, raised)
    assert rig.journal() == []


def test_restore_brings_a_removed_tree_back_for_any_non_bot_origin(tmp_path: Path) -> None:
    rig, fake, workspace_id, _work = trusted_rig(tmp_path)
    workspace = rig.workspaces.get(workspace_id, kind="code")
    gone = tree("gone", workspace_id, owner=OTHER, state="removed")
    window = tree("window", workspace_id, origin="ui", state="removed")
    fake.rows = [gone, window]
    for found in (gone, window):
        response = post(rig, f"worktrees/{found.worktree_id}/restore")
        assert response.status_code == 200
        shown = response.json()["worktree"]
        assert (shown["worktree_id"], shown["state"], shown["mine"]) == (
            found.worktree_id,
            "ready",
            False,
        )
        assert "owner_session" not in response.text
    assert fake.calls_of("restore") == [
        ("restore", found.worktree_id, workspace.policy_revision, workspace.root.physical_id)
        for found in (gone, window)
    ]
    assert [entry["operation"] for entry in rig.journal()] == ["worktrees.restore"] * 2


def test_restore_of_an_adopted_tree_is_held_for_apply_as_an_adopt(tmp_path: Path) -> None:
    rig, fake, workspace_id, _work = trusted_rig(tmp_path)
    workspace = rig.workspaces.get(workspace_id, kind="code")
    gone = tree("gone", workspace_id, origin="adopted", state="removed")
    fake.rows = [gone]
    response = post(rig, f"worktrees/{gone.worktree_id}/restore")
    assert response.status_code == 202
    change_id = response.json()["pending"]["change_id"]
    assert fake.calls == []  # nothing restored yet, nothing journalled as done
    [hold] = rig.held()
    assert (hold["change_id"], hold["kind"], hold["session_id"]) == (
        change_id,
        "worktree_change",
        SESSION,
    )
    assert hold["summary"] == {
        "action": "adopt",
        "name": "gone",
        "project": "proj",
        "branch": "viki/gone",
        "path": "/work/proj/gone",
        "ignored": "",
    }
    assert rig.journal()[0]["state"] == "pending"
    applied = rig.decide(change_id)
    assert applied.status_code == 200
    assert fake.calls_of("restore") == [
        ("restore", gone.worktree_id, workspace.policy_revision, workspace.root.physical_id)
    ]
    assert fake.rows[0].state == "ready"


def test_a_held_restore_of_an_adopted_tree_that_changed_before_apply_is_not_restored(
    tmp_path: Path,
) -> None:
    rig, fake, workspace_id, _work = trusted_rig(tmp_path)
    gone = tree("gone", workspace_id, origin="adopted", state="removed")
    fake.rows = [gone]
    change_id = post(rig, f"worktrees/{gone.worktree_id}/restore").json()["pending"]["change_id"]
    fake._swap(gone, state="ready")
    assert code(rig.decide(change_id)) == (409, "worktree_not_ready")
    assert fake.calls_of("restore") == []


def test_restore_of_an_adopted_tree_that_is_not_removed_is_refused_not_held(
    tmp_path: Path,
) -> None:
    rig, fake, workspace_id, _work = trusted_rig(tmp_path)
    live = tree("live", workspace_id, origin="adopted", state="ready")
    fake.rows = [live]
    assert code(post(rig, f"worktrees/{live.worktree_id}/restore")) == (409, "worktree_not_ready")
    assert fake.calls == [] and rig.held() == [] and rig.journal() == []


def test_restore_of_a_bot_copy_is_refused_before_any_hold(tmp_path: Path) -> None:
    rig, fake, workspace_id, _work = trusted_rig(tmp_path)
    bot = tree("bot-copy", workspace_id, origin="bot", state="removed")
    fake.rows = [bot]
    assert code(post(rig, f"worktrees/{bot.worktree_id}/restore")) == (409, "bot_copy_root")
    assert fake.calls == [] and rig.held() == [] and rig.journal() == []


def test_restore_of_a_tree_whose_folder_is_not_a_registration_is_a_404(tmp_path: Path) -> None:
    lost = tree("lost", ident(), state="removed")
    rig, fake, _workspace_id, _work = trusted_rig(tmp_path, Trees([lost]))
    assert code(post(rig, f"worktrees/{lost.worktree_id}/restore")) == (404, "unknown_workspace")
    assert fake.calls == [] and rig.journal() == []


def test_restore_of_an_unknown_tree_is_a_404(tmp_path: Path) -> None:
    rig, fake, _workspace_id, _work = trusted_rig(tmp_path)
    assert code(post(rig, f"worktrees/{ident()}/restore")) == (404, "unknown_worktree")
    assert fake.calls == []


@pytest.mark.parametrize(
    ("raised", "status"),
    [
        ("no_archive", 409),
        ("home_changed", 409),
        ("branch_moved", 409),
        ("branch_in_use", 409),
        ("worktree_limit", 409),
        ("worktree_busy", 409),
        ("worktree_not_ready", 409),
        ("trust_required", 409),
        ("unavailable", 503),
    ],
)
def test_restore_keeps_each_service_refusal_its_status_and_fixed_message(
    tmp_path: Path, raised: str, status: int
) -> None:
    rig, fake, workspace_id, _work = trusted_rig(tmp_path)
    gone = tree("gone", workspace_id, owner=SESSION, state="removed")
    fake.rows = [gone]
    fake.failing["restore"] = WorktreeError(raised)
    response = post(rig, f"worktrees/{gone.worktree_id}/restore")
    assert code(response) == (status, raised)
    assert response.json()["error"]["message"] == agent_api._TREE_MESSAGES[raised]
    assert rig.journal() == []


def test_a_restore_names_the_branch_in_its_way(tmp_path: Path) -> None:
    rig, fake, workspace_id, _work = trusted_rig(tmp_path)
    gone = tree("gone", workspace_id, owner=SESSION, state="removed")
    fake.rows = [gone]
    fake.failing["restore"] = WorktreeError("branch_exists")
    response = post(rig, f"worktrees/{gone.worktree_id}/restore")
    assert code(response) == (409, "branch_exists")
    assert "Rename or delete that branch" in response.json()["error"]["message"]


def test_a_kept_tree_with_a_vault_inside_says_to_move_it_out() -> None:
    assert "Move that folder out" in agent_api._TREE_MESSAGES["protected_inside"]


def test_each_change_is_a_post_of_its_own_shape_only(tmp_path: Path) -> None:
    mine = tree("mine", ident(), owner=SESSION)
    rig, fake, _workspace_id, _work = trusted_rig(tmp_path, Trees([mine]))
    with rig.client:
        for method, operation in (
            ("GET", f"worktrees/{mine.worktree_id}/done"),
            ("PATCH", f"worktrees/{mine.worktree_id}/set"),
            ("POST", f"worktrees/{mine.worktree_id}/remove"),
            ("POST", f"worktrees/{mine.worktree_id}/set/extra"),
            ("POST", f"worktrees/{mine.worktree_id}"),
            ("PATCH", "worktrees"),
        ):
            assert code(rig.send(method, operation)) == (404, "not_found"), (method, operation)
        query = rig.client.post(
            rig.path(f"worktrees/{mine.worktree_id}/done") + "?x=1", headers=rig.key()
        )
        assert code(query) == (400, "invalid_input")
    assert fake.calls == []
