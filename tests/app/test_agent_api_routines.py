"""The agent surface's routine operations over a real `RoutineService` (the rig of
`test_agent_api`): add, list, test through the stub runner, and enable. A chat adds and tests
routines only for a profile with no MCP servers and no pinned permission mode that skips asking,
or for one whose Bot works in the routine's vault; it tests and enables at once only the routines
its own session added, while any other routine's test or enable waits for the window's Apply.
Each routine a chat adds is a notice in the window's listing, whole prompt included, until the
window dismisses it. A routine whose notice dropped off the list before that waits for Apply."""

from __future__ import annotations

from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any

import pytest

from tests.app.test_agent_api import NOW, SESSION, WINDOW, Rig, code, ident
from tests.automation.test_routines import _document_raw, _manual_schedule
from tests.profiles.test_profile_document import document as profile_document
from tests.profiles.test_profiles_api import with_server
from viki_agent.app.agent_changes import MAX_NOTICES
from viki_agent.app.agent_manage import ASKING_MODES
from viki_agent.automation.routines import RoutineError, record_tested, stamp
from viki_agent.automation.tasks import Attempt
from viki_agent.drivers.claude.control import PERMISSION_MODES

PAUSED = "This routine is paused; it stays off until the owner turns it back on."
NOT_ALLOWED = (
    "A chat can add or test a routine only for a profile with no MCP servers and no permission "
    "mode that skips asking (Accept edits or Auto), or for one whose Bot works in the routine's "
    "vault."
)


@pytest.fixture
def rig(tmp_path: Path) -> Iterator[Rig]:
    rig = Rig(tmp_path)
    with rig.client:
        yield rig


def _document(rig: Rig, **overrides: Any) -> dict[str, Any]:
    return _document_raw(profile_id=rig.profile_id, workspace_id=rig.workspace_id, **overrides)


def _tested(rig: Rig, document: dict[str, Any]) -> str:
    """A routine whose first revision passed its manual run: state `tested`, state revision 2."""
    routine_id = rig.routines.create(ident(), document)[0]["routine_id"]
    with rig.state.store._connection(write=True) as connection:
        record_tested(connection, routine_id, 1, stamp(NOW))
    return routine_id


def _enable(rig: Rig, routine_id: str, state_revision: int = 2) -> Any:
    return rig.send(
        "POST",
        f"routines/{routine_id}/enable",
        {"command_id": ident(), "expected_state_revision": state_revision},
    )


def _add(rig: Rig, document: dict[str, Any]) -> Any:
    return rig.send("POST", "routines", {"command_id": ident(), "document": document})


def _added(rig: Rig, document: dict[str, Any]) -> str:
    """A draft routine this chat (SESSION) added through the agent surface."""
    added = _add(rig, document)
    assert added.status_code == 201
    return added.json()["routine"]["routine_id"]


def _run(rig: Rig, routine_id: str, revision: int = 1) -> Any:
    return rig.send(
        "POST",
        f"routines/{routine_id}/run",
        {"command_id": ident(), "expected_revision": revision},
    )


def _bot(rig: Rig, profile_id: str, revision: int = 1) -> None:
    """The owner binds a Bot to `profile_id` in the rig's vault, from the window."""
    assert rig.bots is not None
    rig.bots.create(ident(), profile_id, revision, rig.workspace_id)


def _notices(rig: Rig) -> list[dict[str, Any]]:
    return rig.client.get("/api/v2/agent-changes", headers=WINDOW).json()["notices"]


def _widened(rig: Rig, kind: str) -> str:
    """A new profile with MCP servers (`mcp`) or pinned to `auto`, which a chat alone may not
    run a routine under."""
    profile_id = ident()
    if kind == "mcp":
        rig.profiles.create(profile_id, ident(), with_server())
    else:
        document = profile_document()
        document["runtime"]["permission_mode"] = "auto"
        rig.profiles.create(profile_id, ident(), document)
    return profile_id


def _tested_here(rig: Rig, document: dict[str, Any]) -> str:
    """A routine this chat added whose first revision passed its manual run (state `tested`)."""
    routine_id = _added(rig, document)
    with rig.state.store._connection(write=True) as connection:
        record_tested(connection, routine_id, 1, stamp(NOW))
    return routine_id


def _refused_with(response: Any, status: int, code_: str, message: str) -> None:
    assert response.status_code == status
    assert response.json() == {"error": {"code": code_, "message": message}}


def test_add_makes_a_draft_and_a_journal_entry(rig: Rig) -> None:
    body = {"command_id": ident(), "document": _document(rig)}
    created = rig.send("POST", "routines", body)
    assert created.status_code == 201
    routine = created.json()["routine"]
    assert routine == {
        "routine_id": routine["routine_id"],
        "revision": 1,
        "state": "draft",
        "state_revision": 1,
    }
    assert rig.routines.get(routine["routine_id"])["state"] == "draft"
    replay = rig.send("POST", "routines", body)
    assert (replay.status_code, replay.json()) == (200, created.json())
    assert rig.scheduler.wakes == 1
    [entry] = rig.journal()
    assert (entry["session_id"], entry["operation"], entry["target"], entry["state"]) == (
        SESSION,
        "routines.add",
        routine["routine_id"],
        "applied",
    )
    invalid = rig.send("POST", "routines", {"command_id": ident(), "document": {"name": "x"}})
    assert invalid.status_code == 400
    assert len(rig.routines.list()) == 1


def test_routines_lists_each_with_its_schedule_last_run_and_running(rig: Rig) -> None:
    daily = rig.routines.create(ident(), _document(rig))[0]["routine_id"]
    manual = rig.routines.create(
        ident(), _document(rig, name="On demand", schedule=_manual_schedule())
    )[0]["routine_id"]
    last_run = {"occurrence_id": ident(), "state": "finished"}
    rig.runner.summaries = {
        daily: {"last_run": last_run, "last_attempt": None, "active_run": {"attempt_id": ident()}}
    }
    listed = rig.send("GET", "routines")
    assert listed.status_code == 200
    assert {item["routine_id"]: item for item in listed.json()["routines"]} == {
        daily: {
            "routine_id": daily,
            "name": "Daily brief",
            "state": "draft",
            "current_revision": 1,
            "state_revision": 1,
            "schedule": {"kind": "daily", "timezone": "Asia/Tokyo"},
            "last_run": last_run,
            "running": True,
        },
        manual: {
            "routine_id": manual,
            "name": "On demand",
            "state": "draft",
            "current_revision": 1,
            "state_revision": 1,
            "schedule": {"kind": "manual", "timezone": None},
            "last_run": None,
            "running": False,
        },
    }
    assert rig.journal() == []


def test_a_test_runs_the_current_revision_through_the_runner(rig: Rig) -> None:
    routine_id = _added(rig, _document(rig))
    rig.routines.revise(routine_id, ident(), 1, _document(rig, prompt="Second revision."))
    [listed] = rig.send("GET", "routines").json()["routines"]
    command_id = ident()
    response = rig.send(
        "POST",
        f"routines/{routine_id}/run",
        {"command_id": command_id, "expected_revision": listed["current_revision"]},
    )
    assert response.status_code == 202
    assert set(response.json()["run"]) == {"occurrence_id", "attempt_id", "session_id"}
    assert rig.runner.calls == [(routine_id, command_id, 2, True)]
    rig.scheduler.state = "stopped"
    rig.send("POST", f"routines/{routine_id}/run", {"command_id": ident(), "expected_revision": 2})
    assert rig.runner.calls[-1][3] is False
    assert [(entry["operation"], entry["target"]) for entry in rig.journal()] == [
        ("routines.test", routine_id),
        ("routines.test", routine_id),
        ("routines.add", routine_id),
    ]


def test_a_chat_tests_at_once_only_a_routine_its_own_session_added(rig: Rig) -> None:
    owner_s = rig.routines.create(ident(), _document(rig))[0]["routine_id"]
    assert _run(rig, owner_s).status_code == 202
    other = rig.grants.issue(ident())
    assert other is not None
    another_chat_s = rig.client.post(
        f"/api/agent/{other.id}/routines",
        headers={"authorization": f"Bearer {other.token}"},
        json={"command_id": ident(), "document": _document(rig, name="Theirs")},
    ).json()["routine"]["routine_id"]
    assert _run(rig, another_chat_s).status_code == 202
    assert rig.runner.calls == []
    assert [hold["summary"]["routine_id"] for hold in rig.held()] == [owner_s, another_chat_s]
    assert [entry["state"] for entry in rig.journal()] == ["pending", "pending"]
    # This chat's own, from a resumed chat: a new key for the same session.
    mine = _added(rig, _document(rig, name="Mine"))
    rig.grant.revoke()
    resumed = rig.grants.issue(SESSION)
    assert resumed is not None
    rig.grant = resumed
    assert set(_run(rig, mine).json()) == {"run"}
    assert [call[0] for call in rig.runner.calls] == [mine]


def test_a_test_is_refused_once_the_routine_s_profile_gets_mcp_servers_without_a_bot(
    rig: Rig,
) -> None:
    routine_id = _added(rig, _document(rig))
    rig.profiles.revise(rig.profile_id, ident(), 1, with_server())
    _refused_with(_run(rig, routine_id), 403, "profile_not_allowed", NOT_ALLOWED)
    # Its Bot in the routine's vault lets the chat test it again.
    _bot(rig, rig.profile_id, 2)
    assert _run(rig, routine_id).status_code == 202
    assert [call[0] for call in rig.runner.calls] == [routine_id]


def test_a_chat_tests_its_own_bot_routine_but_not_another_s(rig: Rig) -> None:
    profile_id = _widened(rig, "mcp")
    _bot(rig, profile_id)
    mine = _added(rig, _document_raw(profile_id=profile_id, workspace_id=rig.workspace_id))
    assert _run(rig, mine).status_code == 202
    owner_s = rig.routines.create(
        ident(), _document_raw(profile_id=profile_id, workspace_id=rig.workspace_id)
    )[0]["routine_id"]
    assert set(_run(rig, owner_s).json()) == {"pending"}
    assert [call[0] for call in rig.runner.calls] == [mine]


@pytest.mark.parametrize("kind", ["mcp", "auto"])
def test_a_routine_for_a_bot_s_profile_is_added_in_its_vault_alone(rig: Rig, kind: str) -> None:
    profile_id = _widened(rig, kind)
    _bot(rig, profile_id)
    added = _add(rig, _document_raw(profile_id=profile_id, workspace_id=rig.workspace_id))
    assert added.status_code == 201
    routine_id = added.json()["routine"]["routine_id"]
    assert rig.changes.made(SESSION, "routines.add", routine_id)
    assert [(entry["operation"], entry["target"]) for entry in rig.journal()] == [
        ("routines.add", routine_id)
    ]
    [notice] = _notices(rig)
    assert notice["kind"] == "routine_added" and notice["session_id"] == SESSION
    assert notice["summary"]["runs_as_bot"] is True
    assert notice["summary"]["prompt"] == "Summarize overnight news."
    # The same profile with the routine in another vault runs without its Bot: refused.
    _refused_with(
        _add(rig, _document_raw(profile_id=profile_id, workspace_id=ident())),
        403,
        "profile_not_allowed",
        NOT_ALLOWED,
    )
    assert [row["routine_id"] for row in rig.routines.list()] == [routine_id]
    assert rig.scheduler.wakes == 1


def test_adding_a_routine_for_a_profile_with_mcp_servers_and_no_bot_is_refused(rig: Rig) -> None:
    with_mcp = _widened(rig, "mcp")
    _refused_with(
        _add(rig, _document_raw(profile_id=with_mcp, workspace_id=rig.workspace_id)),
        403,
        "profile_not_allowed",
        NOT_ALLOWED,
    )
    assert rig.routines.list() == []
    assert rig.journal() == []
    assert rig.scheduler.wakes == 0
    assert _notices(rig) == []
    # A plain profile, or one that is not there, names and pins nothing; a plain profile's
    # Bot elsewhere does not matter.
    _bot(rig, rig.profile_id)
    plain = ident()
    rig.profiles.create(plain, ident(), profile_document())
    for profile_id in (plain, ident(), rig.profile_id):
        _added(rig, _document_raw(profile_id=profile_id, workspace_id=ident()))
    assert len(rig.routines.list()) == 3


def test_each_added_routine_is_a_notice_with_its_whole_card(rig: Rig) -> None:
    secret = "owner-only-detail-7c1e"
    body = {"command_id": ident(), "document": _document(rig, prompt=f"Mail from {secret}.")}
    added = rig.send("POST", "routines", body)
    routine_id = added.json()["routine"]["routine_id"]
    missing = _added(
        rig,
        _document_raw(
            profile_id=ident(), workspace_id=ident(), name="On demand", schedule=_manual_schedule()
        ),
    )
    [notice, second] = _notices(rig)
    assert notice == {
        "change_id": notice["change_id"],
        "session_id": SESSION,
        "kind": "routine_added",
        "summary": {
            "routine_id": routine_id,
            "name": "Daily brief",
            "schedule": {
                "kind": "daily",
                "times": ["09:00"],
                "days": [],
                "timezone": "Asia/Tokyo",
                "start_date": None,
                "end_date": None,
            },
            "profile": {"profile_id": rig.profile_id, "name": "Review helper"},
            "workspace": {"workspace_id": rig.workspace_id, "name": "synthetic"},
            "runs_as_bot": False,
            "cards_seat": None,
            "prompt": f"Mail from {secret}.",
        },
        "stopped": False,
    }
    # A profile or vault that is not there has no name.
    assert second["summary"]["routine_id"] == missing
    assert second["summary"]["schedule"] == {
        "kind": "manual",
        "times": [],
        "days": [],
        "timezone": None,
        "start_date": None,
        "end_date": None,
    }
    assert second["summary"]["profile"]["name"] == ""
    assert second["summary"]["workspace"]["name"] == ""
    # The chat never sees a notice or the prompt.
    replies = (added, rig.send("GET", "status"), rig.send("GET", "routines"))
    assert not [reply for reply in replies if secret in reply.text or "notice" in reply.text]
    assert rig.send("POST", "routines", body).status_code == 200
    assert len(_notices(rig)) == 2
    dismissed = rig.decide(notice["change_id"], "dismiss")
    assert (dismissed.status_code, dismissed.json()) == (200, {"state": "dismissed"})
    assert [item["change_id"] for item in _notices(rig)] == [second["change_id"]]
    assert code(rig.decide(second["change_id"])) == (409, "not_pending")
    assert code(rig.decide(second["change_id"], "reject")) == (409, "not_pending")
    assert rig.routines.get(routine_id)["state"] == "draft"


def _pinned(rig: Rig, mode: str | None) -> str:
    """A new profile whose `runtime.permission_mode` pins `mode` (None: inherits)."""
    profile_id, document = ident(), profile_document()
    document["runtime"]["permission_mode"] = mode
    rig.profiles.create(profile_id, ident(), document)
    return profile_id


def test_the_modes_that_skip_asking_are_accept_edits_and_auto() -> None:
    """What the refusal and the docs name: every pinnable mode outside `ASKING_MODES`."""
    assert {"acceptEdits", "auto"} == PERMISSION_MODES - ASKING_MODES


@pytest.mark.parametrize("mode", sorted(PERMISSION_MODES - ASKING_MODES))
def test_adding_a_routine_for_a_profile_pinned_to_a_mode_that_skips_asking_is_refused(
    rig: Rig, mode: str
) -> None:
    """A test is a manual run, which runs in the profile's pinned mode, whatever the chat's."""
    profile_id = _pinned(rig, mode)
    _refused_with(
        _add(rig, _document_raw(profile_id=profile_id, workspace_id=rig.workspace_id)),
        403,
        "profile_not_allowed",
        NOT_ALLOWED,
    )
    assert rig.routines.list() == []
    assert rig.journal() == []


@pytest.mark.parametrize("mode", ["default", "manual", "plan", None])
def test_a_profile_that_asks_or_plans_is_added_and_tested_until_its_pin_skips_asking(
    rig: Rig, mode: str | None
) -> None:
    """`default` and `manual` ask before every tool, `plan` acts on nothing, and no pin follows
    the app's default chat mode, as a new chat does."""
    profile_id = _pinned(rig, mode)
    routine_id = _added(rig, _document_raw(profile_id=profile_id, workspace_id=rig.workspace_id))
    assert _run(rig, routine_id).status_code == 202
    widened = profile_document()
    widened["runtime"]["permission_mode"] = "acceptEdits"
    rig.profiles.revise(profile_id, ident(), 1, widened)
    _refused_with(_run(rig, routine_id), 403, "profile_not_allowed", NOT_ALLOWED)
    assert [call[0] for call in rig.runner.calls] == [routine_id]


def test_enabling_a_draft_gets_409_and_holds_nothing(rig: Rig) -> None:
    routine_id = rig.routines.create(ident(), _document(rig))[0]["routine_id"]
    assert code(_enable(rig, routine_id, 1)) == (409, "invalid_transition")
    assert rig.routines.get(routine_id)["state"] == "draft"
    assert rig.held() == []
    assert rig.journal() == []


def test_enabling_a_tested_routine_waits_for_apply_then_wakes_the_scheduler(rig: Rig) -> None:
    routine_id = _tested(rig, _document(rig))
    held = _enable(rig, routine_id)
    assert held.status_code == 202
    pending = held.json()["pending"]
    assert pending == {"change_id": pending["change_id"], "expires_in_s": 600}
    assert rig.routines.get(routine_id)["state"] == "tested"
    assert rig.scheduler.wakes == 0
    [listed] = rig.held()
    assert (listed["session_id"], listed["kind"], listed["summary"]) == (
        SESSION,
        "routine_enable",
        {
            "routine_id": routine_id,
            "name": "Daily brief",
            "revision": 1,
            "schedule": {
                "kind": "daily",
                "times": ["09:00"],
                "days": [],
                "timezone": "Asia/Tokyo",
                "start_date": None,
                "end_date": None,
            },
            "profile": {"profile_id": rig.profile_id, "name": "Review helper"},
            "workspace": {"workspace_id": rig.workspace_id, "name": "synthetic"},
            "cards_seat": None,
            "prompt": "Summarize overnight news.",
        },
    )
    applied = rig.decide(pending["change_id"])
    assert (applied.status_code, applied.json()) == (
        200,
        {
            "state": "applied",
            "result": {
                "routine_id": routine_id,
                "revision": 1,
                "state": "enabled",
                "state_revision": 3,
            },
        },
    )
    assert rig.routines.get(routine_id)["state"] == "enabled"
    assert rig.scheduler.wakes == 1
    [entry] = rig.journal()
    assert (entry["operation"], entry["target"], entry["state"]) == (
        "routines.enable",
        routine_id,
        "applied",
    )


def test_the_enable_summary_carries_the_whole_prompt(rig: Rig) -> None:
    # The longest prompt a routine takes (32,768 UTF-8 bytes), its end unlike its start.
    longest = "é" * 16381 + "‮end"
    assert len(longest.encode("utf-8")) == 32768
    routine_id = _tested(rig, _document(rig, prompt=longest))
    assert _enable(rig, routine_id).status_code == 202
    [listed] = rig.held()
    assert listed["summary"]["prompt"] == longest
    assert "prompt_truncated" not in listed["summary"]


def test_a_chat_never_reads_a_routine_s_prompt_through_its_hold(rig: Rig) -> None:
    secret = "owner-only-detail-7c1e"
    routine_id = _tested(rig, _document(rig, prompt=f"Summarize mail from {secret}."))
    listed, held, status, settings = (
        rig.send("GET", "routines"),
        _enable(rig, routine_id),
        rig.send("GET", "status"),
        rig.send("GET", "settings"),
    )
    assert held.status_code == 202
    assert not [reply for reply in (listed, held, status, settings) if secret in reply.text]
    assert status.json()["changes"]["pending"] == [
        {
            "change_id": held.json()["pending"]["change_id"],
            "kind": "routine_enable",
            "routine_id": routine_id,
            "name": "Daily brief",
            "expires_in_s": 600,
        }
    ]
    [card] = rig.held()  # the window's Apply card still shows it
    assert secret in card["summary"]["prompt"]


def test_enabling_a_routine_that_is_not_ready_gets_422_with_its_blockers(rig: Rig) -> None:
    routine_id = _tested(rig, _document_raw(profile_id=ident(), workspace_id=ident()))
    refused = _enable(rig, routine_id)
    assert code(refused) == (422, "not_ready")
    assert refused.json()["error"]["blockers"] == ["profile_missing", "workspace_missing"]
    assert rig.routines.get(routine_id)["state"] == "tested"
    assert rig.held() == []


def test_a_routine_changed_before_apply_refuses_the_apply(rig: Rig) -> None:
    routine_id = _tested(rig, _document(rig))
    pending = _enable(rig, routine_id).json()["pending"]
    rig.routines.revise(routine_id, ident(), 1, _document(rig, prompt="Changed."))
    refused = rig.decide(pending["change_id"])
    assert code(refused) == (409, "conflict")
    assert rig.routines.get(routine_id)["state"] == "draft"
    assert rig.scheduler.wakes == 0


def test_a_paused_routine_edited_after_its_card_is_not_turned_on(rig: Rig) -> None:
    """An edit of a paused routine leaves its state revision alone, so the hold must check the
    revision whose prompt the card showed."""
    routine_id = _tested(rig, _document(rig))
    rig.routines.enable(routine_id, ident(), 2)
    rig.routines.pause(routine_id, ident(), 3)
    pending = _enable(rig, routine_id, 4).json()["pending"]
    rig.routines.revise(routine_id, ident(), 1, _document(rig, prompt="Never shown."))
    assert rig.routines.get(routine_id)["state_revision"] == 4
    assert code(rig.decide(pending["change_id"])) == (409, "conflict")
    assert rig.routines.get(routine_id)["state"] == "paused"
    assert rig.scheduler.wakes == 0


def test_an_unknown_routine_gets_404_and_a_malformed_id_400(rig: Rig) -> None:
    assert code(_enable(rig, ident())) == (404, "not_found")
    assert code(_enable(rig, "not-a-routine-id")) == (400, "invalid_id")
    malformed = rig.send(
        "POST",
        f"routines/{_tested(rig, _document(rig))}/enable",
        {"command_id": ident(), "expected_state_revision": "2"},
    )
    assert code(malformed) == (400, "invalid_revision")
    run = {"command_id": ident(), "expected_revision": 1}
    assert code(rig.send("POST", "routines/not-a-routine-id/run", run)) == (400, "invalid_id")
    assert rig.runner.calls == []
    assert rig.held() == []


def test_a_chat_enables_its_own_tested_routine_at_once(rig: Rig) -> None:
    routine_id = _tested_here(rig, _document(rig))
    wakes = rig.scheduler.wakes
    enabled = _enable(rig, routine_id)
    assert (enabled.status_code, enabled.json()) == (
        200,
        {
            "routine": {
                "routine_id": routine_id,
                "revision": 1,
                "state": "enabled",
                "state_revision": 3,
            }
        },
    )
    assert rig.routines.get(routine_id)["state"] == "enabled"
    assert rig.scheduler.wakes == wakes + 1
    assert rig.held() == []
    assert [(entry["operation"], entry["target"]) for entry in rig.journal()][:1] == [
        ("routines.enable", routine_id)
    ]


def test_a_routine_whose_notice_fell_off_the_list_waits_for_apply(rig: Rig) -> None:
    first = _added(rig, _document(rig, name="First"))
    for n in range(MAX_NOTICES):
        _added(rig, _document(rig, name=f"Other {n}"))
    assert first not in [notice["summary"]["routine_id"] for notice in _notices(rig)]
    assert _run(rig, first).status_code == 202
    with rig.state.store._connection(write=True) as connection:
        record_tested(connection, first, 1, stamp(NOW))
    enabled = _enable(rig, first)
    assert enabled.status_code == 202
    assert rig.routines.get(first)["state"] == "tested"
    [hold] = rig.held()
    assert hold["kind"] == "routine_enable"
    assert hold["change_id"] == enabled.json()["pending"]["change_id"]
    assert rig.decide(hold["change_id"]).status_code == 200
    assert rig.routines.get(first)["state"] == "enabled"


def test_new_words_for_a_routine_whose_notice_fell_off_the_list_wait_for_apply(rig: Rig) -> None:
    first = _added(rig, _document(rig, name="First"))

    def reword(prompt: str) -> int:
        body = {
            "command_id": ident(),
            "expected_revision": rig.routines.get(first)["current_revision"],
            "changes": {"prompt": prompt},
        }
        return rig.send("PATCH", f"routines/{first}", body).status_code

    assert reword("Listed words") == 200
    for n in range(MAX_NOTICES):
        _added(rig, _document(rig, name=f"Other {n}"))
    assert reword("Unseen words") == 202
    assert rig.routines.get(first)["document"]["prompt"] == "Listed words"


def test_a_routine_that_takes_waiting_cards_needs_apply_to_turn_on_and_to_change(rig: Rig) -> None:
    """Its run counts as a card's first Start, so a chat can't turn one on by itself."""
    cards = {"kind": "card", "seat": "research"}
    routine_id = _tested_here(rig, _document(rig, run_only_if=cards))
    assert _enable(rig, routine_id).status_code == 202
    assert rig.routines.get(routine_id)["state"] == "tested"
    [hold] = rig.held()
    # What the owner approves names the seat, on the card and on the notice of the new routine.
    assert hold["summary"]["cards_seat"] == "research"
    assert _notices(rig)[0]["summary"]["cards_seat"] == "research"
    assert rig.decide(hold["change_id"]).status_code == 200
    assert rig.routines.get(routine_id)["state"] == "enabled"

    def edit(target: str, changes: dict[str, Any]) -> int:
        body = {
            "command_id": ident(),
            "expected_revision": rig.routines.get(target)["current_revision"],
            "changes": changes,
        }
        return rig.send("PATCH", f"routines/{target}", body).status_code

    assert edit(routine_id, {"prompt": "Other words"}) == 202
    plain = _tested_here(rig, _document(rig, name="Plain"))
    assert _enable(rig, plain).status_code == 200
    assert edit(plain, {"run_only_if": cards}) == 202
    # Both edits' cards name the seat too: approving them grants the same first Starts.
    for hold in rig.held():
        facts = {fact["label"]: fact["value"] for fact in hold["summary"]["facts"]}
        assert facts["cards"] == "research"
    assert len(rig.held()) == 2


def test_dismissing_a_routine_notice_still_lets_the_chat_test_and_enable_it(rig: Rig) -> None:
    routine_id = _added(rig, _document(rig))
    [notice] = _notices(rig)
    assert rig.decide(notice["change_id"], "dismiss").status_code == 200
    assert _run(rig, routine_id).status_code == 202
    with rig.state.store._connection(write=True) as connection:
        record_tested(connection, routine_id, 1, stamp(NOW))
    assert _enable(rig, routine_id).status_code == 200
    assert rig.routines.get(routine_id)["state"] == "enabled"
    assert rig.held() == []


def test_a_chat_enables_its_own_bot_routine_at_once(rig: Rig) -> None:
    profile_id = _widened(rig, "mcp")
    _bot(rig, profile_id)
    routine_id = _tested_here(
        rig, _document_raw(profile_id=profile_id, workspace_id=rig.workspace_id)
    )
    assert _enable(rig, routine_id).status_code == 200
    assert rig.routines.get(routine_id)["state"] == "enabled"
    assert rig.held() == []


def test_a_chat_cannot_run_or_turn_back_on_a_routine_the_owner_paused(rig: Rig) -> None:
    """Pause on the window's notice is how the owner stops a routine a chat added: the chat
    can't test it, and its enable waits for Apply instead of undoing the Pause."""
    routine_id = _tested_here(rig, _document(rig))
    assert _enable(rig, routine_id).status_code == 200
    rig.routines.pause(routine_id, ident(), 3)
    calls = list(rig.runner.calls)
    _refused_with(_run(rig, routine_id), 409, "routine_paused", PAUSED)
    assert rig.runner.calls == calls
    resumed = _enable(rig, routine_id, 4)
    assert resumed.status_code == 202
    assert "pending" in resumed.json()
    assert rig.routines.get(routine_id)["state"] == "paused"
    assert [hold["kind"] for hold in rig.held()] == ["routine_enable"]


def test_a_chat_s_own_routine_that_cannot_be_enabled_is_refused_and_not_held(rig: Rig) -> None:
    draft = _added(rig, _document(rig))
    assert code(_enable(rig, draft, 1)) == (409, "invalid_transition")
    unready = _tested_here(rig, _document_raw(profile_id=ident(), workspace_id=ident()))
    refused = _enable(rig, unready)
    assert code(refused) == (422, "not_ready")
    assert refused.json()["error"]["blockers"] == ["profile_missing", "workspace_missing"]
    assert rig.routines.get(unready)["state"] == "tested"
    assert rig.held() == []
    assert "routines.enable" not in [entry["operation"] for entry in rig.journal()]


def test_a_chat_s_own_routine_whose_profile_no_longer_passes_is_held(rig: Rig) -> None:
    routine_id = _tested_here(rig, _document(rig))
    rig.profiles.revise(rig.profile_id, ident(), 1, with_server())
    held = _enable(rig, routine_id)
    assert held.status_code == 202
    [listed] = rig.held()
    assert listed["change_id"] == held.json()["pending"]["change_id"]
    assert rig.routines.get(routine_id)["state"] == "tested"


def test_stop_on_the_notice_holds_a_routine_the_chat_has_not_turned_on(rig: Rig) -> None:
    """Pause only leaves `enabled`, so the window's Stop on the notice is what keeps a draft or
    tested routine from being tested or turned on by the chat alone."""
    routine_id = _tested_here(rig, _document(rig))
    [notice] = _notices(rig)
    assert notice["stopped"] is False
    for _ in range(2):
        stopped = rig.decide(notice["change_id"], "stop")
        assert (stopped.status_code, stopped.json()) == (200, {"state": "stopped"})
    [notice] = _notices(rig)
    assert notice["stopped"] is True
    assert rig.changes.stopped(routine_id)
    calls = list(rig.runner.calls)
    _refused_with(_run(rig, routine_id), 409, "routine_paused", PAUSED)
    held = _enable(rig, routine_id)
    assert held.status_code == 202 and "pending" in held.json()
    assert rig.routines.get(routine_id)["state"] == "tested"
    assert rig.decide(notice["change_id"], "dismiss").status_code == 200
    assert _notices(rig) == []
    _refused_with(_run(rig, routine_id), 409, "routine_paused", PAUSED)
    assert rig.runner.calls == calls
    # A hold is never stopped; an unknown id is unknown.
    [hold] = rig.held()
    assert code(rig.decide(hold["change_id"], "stop")) == (400, "invalid_input")
    assert code(rig.decide(ident(), "stop")) == (404, "not_found")
    # The owner's own Apply still turns it on, and ends the stop.
    assert rig.decide(hold["change_id"]).status_code == 200
    assert rig.routines.get(routine_id)["state"] == "enabled"
    assert not rig.changes.stopped(routine_id)
    assert _run(rig, routine_id).status_code == 202


def test_stop_before_test_admission_prevents_the_claim(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    routine_id = _added(rig, _document(rig))
    [notice] = _notices(rig)
    run_now = rig.runner.run_now

    async def stop_first(
        *args: Any, scheduler_ready: Callable[[], bool], **kwargs: Any
    ) -> tuple[Attempt, bool]:
        assert rig.changes._on_notice(notice["change_id"], "stop") is None
        if not scheduler_ready():
            raise RoutineError("unavailable")  # TaskRunner's refusal under the admission lock
        return await run_now(*args, scheduler_ready=scheduler_ready, **kwargs)

    monkeypatch.setattr(rig.runner, "run_now", stop_first)
    _refused_with(_run(rig, routine_id), 409, "routine_paused", PAUSED)
    assert rig.runner.calls == []


@pytest.mark.parametrize("action", ["stop", "pause"])
def test_stop_or_pause_during_the_test_claim_stops_the_new_attempt(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, action: str
) -> None:
    routine_id = _tested_here(rig, _document(rig))
    if action == "pause":
        assert _enable(rig, routine_id).status_code == 200
    [notice] = _notices(rig)
    run_now = rig.runner.run_now
    claimed: list[str] = []

    async def during_claim(*args: Any, **kwargs: Any) -> tuple[Attempt, bool]:
        attempt, created = await run_now(*args, **kwargs)
        claimed.append(attempt.attempt_id)
        if action == "pause":
            rig.routines.pause(routine_id, ident(), 3)
        else:
            assert rig.changes._on_notice(notice["change_id"], "stop") is None
        return attempt, created

    monkeypatch.setattr(rig.runner, "run_now", during_claim)
    journal = rig.journal()
    _refused_with(_run(rig, routine_id), 409, "routine_paused", PAUSED)
    assert len(claimed) == 1 and rig.runner.stopped == claimed
    assert rig.journal() == journal


def test_a_window_pause_during_the_chat_s_enable_is_never_undone(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The chat enables only from `tested`, inside the write: a routine the chat read as
    `tested` that the window turns on and pauses before the chat's write stays paused."""
    routine_id = _tested_here(rig, _document(rig))
    readiness = rig.routines.readiness
    paused: list[bool] = []

    def pause_first(document: dict[str, Any], *, scheduled: bool) -> list[str]:
        if not paused:
            paused.append(True)
            rig.routines.enable(routine_id, ident(), 2)  # the window: state revision 3
            rig.routines.pause(routine_id, ident(), 3)  # state revision 4
        return readiness(document, scheduled=scheduled)

    monkeypatch.setattr(rig.routines, "readiness", pause_first)
    refused = _enable(rig, routine_id, 4)
    assert code(refused) == (409, "invalid_transition")
    assert rig.routines.get(routine_id)["state"] == "paused"
    assert rig.held() == []


def test_a_held_retry_of_a_used_turn_on_is_refused_not_shown_applied(rig: Rig) -> None:
    routine_id = _tested_here(rig, _document(rig))
    body = {"command_id": ident(), "expected_state_revision": 2}
    assert rig.send("POST", f"routines/{routine_id}/enable", body).status_code == 200
    rig.routines.pause(routine_id, ident(), 3)
    retry = rig.send("POST", f"routines/{routine_id}/enable", body)
    assert retry.status_code == 202
    refused = rig.decide(retry.json()["pending"]["change_id"])
    assert refused.status_code == 409
    assert refused.json() == {
        "error": {
            "code": "conflict",
            "message": "This turn-on was already used; ask the chat to turn it on again.",
        }
    }
    assert rig.routines.get(routine_id)["state"] == "paused"


def test_a_stop_that_lands_during_the_chat_s_enable_pauses_the_routine(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The window sends Stop before it reads the routine: a Stop landing after the chat's
    pre-check but before its write must still leave the routine off."""
    routine_id = _tested_here(rig, _document(rig))
    [notice] = _notices(rig)
    readiness = rig.routines.readiness
    stopped: list[bool] = []

    def stop_first(document: dict[str, Any], *, scheduled: bool) -> list[str]:
        if not stopped:
            stopped.append(True)
            assert rig.changes._on_notice(notice["change_id"], "stop") is None
        return readiness(document, scheduled=scheduled)

    monkeypatch.setattr(rig.routines, "readiness", stop_first)
    wakes = rig.scheduler.wakes
    _refused_with(_enable(rig, routine_id), 409, "routine_paused", PAUSED)
    assert rig.routines.get(routine_id)["state"] == "paused"
    assert rig.scheduler.wakes == wakes
    assert "routines.enable" not in [entry["operation"] for entry in rig.journal()]
    assert rig.held() == []


def test_turning_on_the_chat_s_own_enabled_routine_again_is_a_no_op(rig: Rig) -> None:
    routine_id = _tested_here(rig, _document(rig))
    assert _enable(rig, routine_id).status_code == 200
    journal, wakes = rig.journal(), rig.scheduler.wakes
    again = _enable(rig, routine_id, 3)
    assert (again.status_code, again.json()) == (
        200,
        {
            "routine": {
                "routine_id": routine_id,
                "revision": 1,
                "state": "enabled",
                "state_revision": 3,
            }
        },
    )
    assert rig.journal() == journal and rig.scheduler.wakes == wakes
    assert rig.held() == []


def test_the_cards_of_a_routine_with_dates_show_them(rig: Rig) -> None:
    document = _document(rig)
    dates = {"start_date": "2027-03-01", "end_date": "2027-03-05"}
    routine_id = _tested(rig, {**document, "schedule": {**document["schedule"], **dates}})
    assert _enable(rig, routine_id).status_code == 202
    cards = [*rig.held(), *_notices(rig)]
    assert cards
    for card in cards:
        assert dates.items() <= card["summary"]["schedule"].items()
