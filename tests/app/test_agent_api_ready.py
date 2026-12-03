"""The agent surface's setup of a worktree a chat makes or restores: the include copy, then the
folder's setup check always held for the window's Apply (`worktree_change`, action `setup`,
reason `chat_made` for a new tree, `restored` for a restored one), never started by the chat's
own request; and the `setup` each `worktree list` row shows.

The project service is real; the worktree service is the recording stand-in of the worktree
tests, and `WorktreeReady` a stand-in that records each call and answers what a test sets, so the
surface's own order, holds and replies are what is under test (the real module has its own tests,
and the server wiring its real-repository test)."""

from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from tests.app.test_agent_api import SESSION, Rig, code, ident
from tests.app.test_agent_api_projects import (
    OID,
    OTHER,
    _Lazy,  # pyright: ignore[reportPrivateUsage]
    tree,
)
from tests.app.test_agent_api_worktrees import Trees, new_body, post
from viki_agent.app.agent_changes import MAX_PENDING_PER_CHAT
from viki_agent.code.projects import ProjectService
from viki_agent.code.worktree_ready import Included
from viki_agent.code.worktrees import WorktreeError
from viki_agent.storage import WorkspaceRow
from viki_agent.workspaces import _with_policy  # pyright: ignore[reportPrivateUsage]

CHECK_ID = "c0ffee00-0000-4000-8000-000000000001"
CHECK_NAME = "Install"
NO_SETUP = {"state": "none", "check": None, "reason": None, "pending": None}
INCLUDED = {"copied": 0, "skipped": 1, "refused": None}


class FakeReady:
    """`WorktreeReady`'s surface: `check` is the folder's setup check (None for none), `starts` the
    codes `start` answers in turn (then `running`), `states` each tree's stored run outcome.
    `failing` maps a method name to the exception it raises."""

    def __init__(self) -> None:
        self.check: tuple[str, str] | None = (CHECK_ID, CHECK_NAME)
        self.included = Included(0, 1, None)
        self.starts: list[str] = []
        self.states: dict[str, str] = {}
        self.failing: dict[str, Exception] = {}
        self.calls: list[tuple[Any, ...]] = []

    def _enter(self, method: str, *args: Any) -> None:
        self.calls.append((method, *args))
        if method in self.failing:
            raise self.failing[method]

    def setup_check(self, workspace_id: str) -> tuple[str, str] | None:
        self._enter("setup_check", workspace_id)
        return self.check

    async def include(self, workspace_id: str, worktree_id: str) -> Included:
        self._enter("include", workspace_id, worktree_id)
        return self.included

    async def start(self, workspace_id: str, worktree_id: str, check_id: str) -> str:
        self._enter("start", workspace_id, worktree_id, check_id)
        return self.starts.pop(0) if self.starts else "running"

    def state(self, workspace_id: str, worktree_id: str) -> str:
        self._enter("state", workspace_id, worktree_id)
        return self.states.get(worktree_id, "none")

    def methods(self) -> list[str]:
        return [call[0] for call in self.calls]

    def calls_of(self, method: str) -> list[tuple[Any, ...]]:
        return [call for call in self.calls if call[0] == method]


def ready_rig(
    tmp_path: Path, fake: Trees | None = None, *, wired: bool = True
) -> tuple[Rig, Trees, FakeReady, str]:
    """A rig with a trusted code folder (`Demo App`, project `demo-app`), `fake` for its
    worktrees and a `FakeReady` for their setup, which the surface finds only when `wired`;
    with the folder's id."""
    fake = fake or Trees()
    ready = FakeReady()
    work = tmp_path / "work"
    holder: dict[str, ProjectService] = {}
    rig = Rig(tmp_path, projects=_Lazy(holder), worktrees=fake, ready=ready if wired else None)
    root = tmp_path / "Demo App"
    root.mkdir()
    workspace, _ = rig.workspaces.register_existing(ident(), str(root), kind="code")
    holder["service"] = ProjectService(
        rig.state.store, rig.workspaces, configured=lambda: str(work)
    )

    def trust(current: WorkspaceRow | None, _rows: list[WorkspaceRow]) -> WorkspaceRow:
        assert current is not None
        return _with_policy(current, "ordinary", ident())

    rig.state.store.update_workspace(workspace.workspace_id, trust)
    return rig, fake, ready, workspace.workspace_id


def setup_summary(found: Any, reason: str, *, project: str = "proj") -> dict[str, str]:
    return {
        "action": "setup",
        "name": found.name,
        "project": project,
        "branch": found.branch,
        "path": found.path,
        "ignored": "",
        "check": CHECK_NAME,
        "start": OID,
        "reason": reason,
    }


# --- worktree new ---------------------------------------------------------------------------------


def test_new_holds_the_setup_as_chat_made_and_apply_starts_it(tmp_path: Path) -> None:
    rig, fake, ready, workspace_id = ready_rig(tmp_path)
    response = post(rig, "worktrees", new_body())
    assert response.status_code == 201  # the tree is made; only its setup waits
    [made] = fake.rows
    body = response.json()
    assert body["worktree"]["worktree_id"] == made.worktree_id
    assert body["included"] == INCLUDED
    setup = body["setup"]
    assert (setup["state"], setup["check"], setup["reason"]) == ("held", CHECK_NAME, "chat_made")
    assert set(setup["pending"]) == {"change_id", "expires_in_s"}
    # The copy, then the check's name; the request starts nothing.
    assert ready.calls == [
        ("include", workspace_id, made.worktree_id),
        ("setup_check", workspace_id),
    ]
    [hold] = rig.held()
    assert (hold["change_id"], hold["kind"], hold["session_id"]) == (
        setup["pending"]["change_id"],
        "worktree_change",
        SESSION,
    )
    assert hold["summary"] == setup_summary(made, "chat_made")
    # The chat's own status names the hold without its values.
    [mine] = rig.send("GET", "status").json()["changes"]["pending"]
    assert set(mine) == {"change_id", "kind", "action", "name", "expires_in_s"}
    assert (mine["kind"], mine["action"], mine["name"]) == ("worktree_change", "setup", made.name)
    applied = rig.decide(setup["pending"]["change_id"])
    assert applied.status_code == 200
    assert applied.json() == {
        "state": "applied",
        "result": {"worktree_id": made.worktree_id, "setup": "running"},
    }
    assert ready.calls_of("start") == [("start", workspace_id, made.worktree_id, CHECK_ID)]
    assert [(entry["operation"], entry["target"], entry["state"]) for entry in rig.journal()] == [
        ("worktrees.setup", made.worktree_id, "applied"),
        ("worktrees.new", made.worktree_id, "applied"),
    ]


def test_new_with_copied_files_still_holds_the_setup_as_chat_made(tmp_path: Path) -> None:
    rig, fake, ready, _workspace_id = ready_rig(tmp_path)
    ready.included = Included(1, 0, None)
    response = post(rig, "worktrees", new_body())
    assert response.status_code == 201
    [made] = fake.rows
    assert response.json()["included"] == {"copied": 1, "skipped": 0, "refused": None}
    setup = response.json()["setup"]
    assert (setup["state"], setup["check"], setup["reason"]) == ("held", CHECK_NAME, "chat_made")
    assert ready.methods() == ["include", "setup_check"]
    [hold] = rig.held()
    assert hold["summary"] == setup_summary(made, "chat_made")


def test_new_without_a_setup_check_copies_and_starts_nothing(tmp_path: Path) -> None:
    rig, _fake, ready, _workspace_id = ready_rig(tmp_path)
    ready.check = None
    response = post(rig, "worktrees", new_body())
    assert response.status_code == 201
    assert response.json()["included"] == INCLUDED
    assert response.json()["setup"] == NO_SETUP
    assert ready.methods() == ["include", "setup_check"]
    assert rig.held() == []


def test_a_refused_copy_is_said_and_the_setup_is_still_held(tmp_path: Path) -> None:
    rig, _fake, ready, _workspace_id = ready_rig(tmp_path)
    ready.included = Included(0, 0, "too_large")
    response = post(rig, "worktrees", new_body())
    assert response.status_code == 201
    assert response.json()["included"] == {"copied": 0, "skipped": 0, "refused": "too_large"}
    assert response.json()["setup"]["state"] == "held"
    assert ready.calls_of("start") == []


def test_a_hold_over_the_chats_cap_is_not_started_and_the_tree_stands(tmp_path: Path) -> None:
    rig, fake, ready, _workspace_id = ready_rig(tmp_path)
    for number in range(MAX_PENDING_PER_CHAT):
        held = post(rig, "worktrees", new_body(name=f"t{number}"))
        assert held.json()["setup"]["state"] == "held"
    over = post(rig, "worktrees", new_body(name="over"))
    assert over.status_code == 201
    assert over.json()["worktree"]["name"] == "over"
    assert over.json()["setup"] == {
        "state": "not_started",
        "check": CHECK_NAME,
        "reason": "too_many_pending",
        "pending": None,
    }
    assert len(fake.rows) == MAX_PENDING_PER_CHAT + 1
    assert len(rig.held()) == MAX_PENDING_PER_CHAT


def test_a_failure_after_the_tree_is_made_keeps_the_201(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    rig, fake, ready, _workspace_id = ready_rig(tmp_path)
    secret = str(tmp_path / "secret-path")
    ready.failing = {"include": OSError(secret), "setup_check": RuntimeError(secret)}
    response = post(rig, "worktrees", new_body())
    assert response.status_code == 201
    assert [row.name for row in fake.rows] == ["fix-1"]
    assert response.json()["included"] == {"copied": 0, "skipped": 0, "refused": "unavailable"}
    assert response.json()["setup"] == {
        "state": "not_started",
        "check": None,
        "reason": "unavailable",
        "pending": None,
    }
    assert secret not in caplog.text and secret not in response.text


def test_without_the_ready_service_every_reply_is_as_before(tmp_path: Path) -> None:
    rig, fake, ready, workspace_id = ready_rig(tmp_path, wired=False)
    made = post(rig, "worktrees", new_body())
    assert made.status_code == 201
    assert set(made.json()) == {"worktree"}
    gone = tree("gone", workspace_id, owner=OTHER, state="removed")
    fake.rows.append(gone)
    restored = post(rig, f"worktrees/{gone.worktree_id}/restore")
    assert restored.status_code == 200
    assert set(restored.json()) == {"worktree"}
    listed = rig.send("GET", "worktrees").json()["worktrees"]
    assert listed and all("setup" not in row for row in listed)
    assert ready.calls == [] and rig.held() == []


# --- Apply of a held setup ----------------------------------------------------------------------


def test_apply_refuses_a_tree_that_is_no_longer_ready_and_starts_nothing(tmp_path: Path) -> None:
    rig, fake, ready, _workspace_id = ready_rig(tmp_path)
    change_id = post(rig, "worktrees", new_body()).json()["setup"]["pending"]["change_id"]
    [made] = fake.rows
    fake._swap(made, state="removed")  # pyright: ignore[reportPrivateUsage]
    assert code(rig.decide(change_id)) == (409, "worktree_not_ready")
    assert ready.calls_of("start") == []


def test_apply_refuses_a_tree_whose_folder_changed(tmp_path: Path) -> None:
    rig, fake, ready, _workspace_id = ready_rig(tmp_path)
    change_id = post(rig, "worktrees", new_body()).json()["setup"]["pending"]["change_id"]
    [made] = fake.rows
    fake._swap(made, path=made.path + "-moved")  # pyright: ignore[reportPrivateUsage]
    assert code(rig.decide(change_id)) == (409, "worktree_not_ready")
    assert ready.calls_of("start") == []


@pytest.mark.parametrize(
    ("refusal", "status"),
    [("not_flagged", 409), ("check_running", 409), ("unknown_check", 404), ("odd_code", 503)],
    ids=["not-flagged", "running", "unknown", "unmapped"],
)
def test_apply_answers_a_refused_start_with_its_fixed_message(
    tmp_path: Path, refusal: str, status: int
) -> None:
    rig, _fake, ready, _workspace_id = ready_rig(tmp_path)
    change_id = post(rig, "worktrees", new_body()).json()["setup"]["pending"]["change_id"]
    ready.starts = [refusal]
    answer = rig.decide(change_id)
    expected = "unavailable" if refusal == "odd_code" else refusal
    assert code(answer) == (status, expected)
    assert answer.json()["error"]["message"]
    if refusal == "not_flagged":
        assert answer.json()["error"]["message"] == (
            "That check no longer runs in every new worktree. Run it from Checks."
        )


# --- restore --------------------------------------------------------------------------------------


@pytest.mark.parametrize("origin", ["cli", "ui"], ids=["cli", "ui"])
def test_restore_copies_and_always_holds_the_setup(tmp_path: Path, origin: str) -> None:
    rig, fake, ready, workspace_id = ready_rig(tmp_path)
    ready.included = Included(2, 1, None)  # copied files change nothing: a restore is `restored`
    owner = SESSION if origin == "cli" else None
    gone = tree("gone", workspace_id, origin=origin, owner=owner, state="removed")
    fake.rows = [gone]
    response = post(rig, f"worktrees/{gone.worktree_id}/restore")
    assert response.status_code == 200
    body = response.json()
    assert body["worktree"]["state"] == "ready"
    assert body["included"] == {"copied": 2, "skipped": 1, "refused": None}
    setup = body["setup"]
    assert (setup["state"], setup["check"], setup["reason"]) == ("held", CHECK_NAME, "restored")
    # A restored tree carries its uncommitted changes: it is held as `restored`, never started.
    assert ready.methods() == ["include", "setup_check"]
    [hold] = rig.held()
    assert hold["summary"] == setup_summary(gone, "restored")
    assert rig.decide(setup["pending"]["change_id"]).status_code == 200
    assert ready.calls_of("start") == [("start", workspace_id, gone.worktree_id, CHECK_ID)]


def test_restore_without_a_setup_check_copies_only(tmp_path: Path) -> None:
    rig, fake, ready, workspace_id = ready_rig(tmp_path)
    ready.check = None
    gone = tree("gone", workspace_id, owner=OTHER, state="removed")
    fake.rows = [gone]
    response = post(rig, f"worktrees/{gone.worktree_id}/restore")
    assert response.status_code == 200
    assert response.json()["included"] == INCLUDED
    assert response.json()["setup"] == NO_SETUP
    assert rig.held() == []


def test_restore_of_an_adopted_tree_is_unchanged(tmp_path: Path) -> None:
    rig, fake, ready, workspace_id = ready_rig(tmp_path)
    gone = tree("gone", workspace_id, origin="adopted", state="removed")
    fake.rows = [gone]
    response = post(rig, f"worktrees/{gone.worktree_id}/restore")
    assert response.status_code == 202
    assert set(response.json()) == {"pending"}
    [hold] = rig.held()
    assert hold["summary"]["action"] == "adopt"
    assert rig.decide(response.json()["pending"]["change_id"]).status_code == 200
    assert fake.rows[0].state == "ready"
    assert ready.calls == []  # neither copied into nor set up
    assert len(rig.held()) == 0


def test_a_refused_restore_copies_and_holds_nothing(tmp_path: Path) -> None:
    rig, fake, ready, workspace_id = ready_rig(tmp_path)
    gone = tree("gone", workspace_id, owner=OTHER, state="removed")
    fake.rows = [gone]
    fake.failing["restore"] = WorktreeError("worktree_busy")
    assert post(rig, f"worktrees/{gone.worktree_id}/restore").status_code == 409
    assert ready.calls == [] and rig.held() == []


# --- worktree list --------------------------------------------------------------------------------


def test_list_shows_each_trees_setup(tmp_path: Path) -> None:
    rig, fake, ready, workspace_id = ready_rig(tmp_path)
    post(rig, "worktrees", new_body(name="waiting"))
    [waiting] = fake.rows
    passed = tree("passed", workspace_id, owner=OTHER)
    timed = tree("slow", workspace_id, owner=OTHER)
    plain = tree("plain", workspace_id, owner=OTHER)
    fake.rows += [passed, timed, plain]
    ready.states = {
        waiting.worktree_id: "running",  # a hold outranks any run
        passed.worktree_id: "passed",
        timed.worktree_id: "timed_out",
    }
    listed = rig.send("GET", "worktrees").json()["worktrees"]
    assert {row["name"]: row["setup"] for row in listed} == {
        "waiting": "held",
        "passed": "passed",
        "slow": "timed_out",
        "plain": "none",
    }
    # Once the hold is decided the tree shows its run again.
    [hold] = rig.held()
    assert rig.decide(hold["change_id"], "reject").status_code == 200
    listed = rig.send("GET", "worktrees").json()["worktrees"]
    assert {row["name"]: row["setup"] for row in listed}["waiting"] == "running"
