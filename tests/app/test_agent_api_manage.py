"""The agent surface's management operations over real routine, Bot and profile services (the rig of
`test_agent_api`): show, edit, pause and delete a routine, show and delete a Bot, and list, show,
create and edit a profile. What reaches text the owner approved, a Bot or a delete waits for the
window's Apply, and every hold is tested as a refusal to act: the stored state does not move."""

from __future__ import annotations

import json
import logging
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest

from tests.app.test_agent_api import SESSION, WINDOW, Rig, code, ident
from tests.app.test_agent_api_routines import (
    _added,
    _bot,
    _document,
    _enable,
    _notices,
    _run,
    _tested,
    _tested_here,
    _widened,
)
from tests.automation.test_routines import _manual_schedule
from tests.profiles.test_profile_document import document as profile_document
from tests.profiles.test_profiles_api import with_server
from viki_agent.llm.connections import PREFIX
from viki_agent.messaging.bot_team import SEATS

SECRET = "owner-only-detail-7c1e"
MCP = '{"mcpServers": {"notes": {"command": "notes-server", "args": ["--stdio"]}}}'


@pytest.fixture
def rig(tmp_path: Path) -> Iterator[Rig]:
    rig = Rig(tmp_path)
    with rig.client:
        yield rig


def _patch(rig: Rig, kind: str, target: str, changes: object, revision: int = 1) -> Any:
    return rig.send(
        "PATCH",
        f"{kind}/{target}",
        {"command_id": ident(), "expected_revision": revision, "changes": changes},
    )


def _state(rig: Rig, routine_id: str, action: str, revision: int, command: str = "") -> Any:
    return rig.send(
        "POST",
        f"routines/{routine_id}/{action}",
        {"command_id": command or ident(), "expected_state_revision": revision},
    )


def _create_profile(rig: Rig, changes: object, command: str = "") -> Any:
    return rig.send("POST", "profiles", {"command_id": command or ident(), "changes": changes})


def _create_bot(rig: Rig, profile_id: str, revision: int = 1) -> Any:
    return rig.send(
        "POST",
        "bots",
        {
            "bot_id": ident(),
            "profile_id": profile_id,
            "expected_profile_revision": revision,
            "workspace_id": rig.workspace_id,
        },
    )


def _enabled(rig: Rig, **overrides: Any) -> str:
    """An owner's routine, tested and turned on in the window: state revision 3."""
    routine_id = _tested(rig, _document(rig, **overrides))
    rig.routines.enable(routine_id, ident(), 2)
    return routine_id


def _new_profile(rig: Rig, document: dict[str, Any] | None = None) -> str:
    """A profile the owner wrote, with no Bot and no routine."""
    profile_id = ident()
    rig.profiles.create(profile_id, ident(), document or profile_document())
    return profile_id


def _held(rig: Rig, response: Any, action: str) -> dict[str, Any]:
    """The one waiting `manage` hold `response` answered with."""
    assert response.status_code == 202, response.text
    [hold] = rig.held()
    assert hold["change_id"] == response.json()["pending"]["change_id"]
    assert (hold["kind"], hold["summary"]["action"]) == ("manage", action)
    return hold


def _facts(summary: dict[str, Any]) -> dict[str, str]:
    return {fact["label"]: fact["value"] for fact in summary["facts"]}


def _weekly(rig: Rig) -> dict[str, Any]:
    return {**_document(rig)["schedule"], "kind": "weekly", "times": ["08:00"], "days": [1]}


def test_a_routine_is_shown_whole_and_nothing_is_journaled(rig: Rig) -> None:
    routine_id = _enabled(rig, prompt=f"Mail from {SECRET}.")
    last_run = {"occurrence_id": ident(), "state": "finished"}
    rig.runner.summaries = {routine_id: {"last_run": last_run, "active_run": None}}
    shown = rig.send("GET", f"routines/{routine_id}")
    assert (shown.status_code, shown.json()) == (
        200,
        {
            "routine": {
                "routine_id": routine_id,
                "state": "enabled",
                "current_revision": 1,
                "state_revision": 3,
                "tested_revision": 1,
                "document": rig.routines.get(routine_id)["document"],
                "blockers": [],
                "last_run": last_run,
                "running": False,
            }
        },
    )
    assert code(rig.send("GET", f"routines/{ident()}")) == (404, "not_found")
    assert code(rig.send("GET", "routines/x")) == (400, "invalid_id")
    assert rig.journal() == [] and _notices(rig) == []


def test_a_bot_is_shown_and_status_names_it(rig: Rig) -> None:
    _bot(rig, rig.profile_id)
    routine_id = _enabled(rig)
    assert rig.bots is not None
    [bot] = rig.bots.list()
    shown = rig.send("GET", f"bots/{bot['bot_id']}")
    assert (shown.status_code, shown.json()) == (
        200,
        {
            "bot": {
                "bot_id": bot["bot_id"],
                "name": "Review helper",
                "profile_id": rig.profile_id,
                "profile_revision": 1,
                "workspace_id": rig.workspace_id,
                "vault": "synthetic",
                "state_revision": 1,
                "routine_ids": [routine_id],
                "chat": {"profile_revision": None, "started": False, "archived": False},
            }
        },
    )
    [row] = rig.send("GET", "status").json()["bots"]
    assert (row["bot_id"], row["name"]) == (bot["bot_id"], "Review helper")
    assert code(rig.send("GET", f"bots/{ident()}")) == (404, "not_found")
    assert code(rig.send("GET", "bots/x")) == (400, "invalid_input")
    assert rig.journal() == []


def test_profiles_are_listed_and_shown_with_what_uses_them(rig: Rig) -> None:
    _bot(rig, rig.profile_id)
    assert rig.bots is not None
    [bot] = rig.bots.list()
    routine_id = _enabled(rig)
    gone = rig.routines.create(ident(), _document(rig, name="Gone"))[0]["routine_id"]
    rig.routines.archive(gone, ident(), 1)
    document = rig.profiles.get(rig.profile_id)["document"]
    listed = rig.send("GET", "profiles")
    assert (listed.status_code, listed.json()) == (
        200,
        {
            "profiles": [
                {
                    "profile_id": rig.profile_id,
                    "name": "Review helper",
                    "purpose": document["identity"]["purpose"],
                    "current_revision": 1,
                    "runtime": document["runtime"],
                }
            ]
        },
    )
    shown = rig.send("GET", f"profiles/{rig.profile_id}")
    assert (shown.status_code, shown.json()) == (
        200,
        {
            "profile": {
                "profile_id": rig.profile_id,
                "current_revision": 1,
                "archived": False,
                "document": document,
                "used_by": {
                    "bots": [
                        {"bot_id": bot["bot_id"], "name": "Review helper", "vault": "synthetic"}
                    ],
                    "routines": [{"routine_id": routine_id, "name": "Daily brief"}],
                },
            }
        },
    )
    assert code(rig.send("GET", f"profiles/{ident()}")) == (404, "not_found")
    assert code(rig.send("GET", "profiles/x")) == (400, "invalid_id")
    assert rig.journal() == []


def test_a_schedule_edit_of_the_owner_s_routine_applies_at_once_and_keeps_it_on(rig: Rig) -> None:
    routine_id = _enabled(rig)
    before = rig.routines.get(routine_id)["document"]
    edited = _patch(rig, "routines", routine_id, {"schedule": _weekly(rig)})
    assert (edited.status_code, edited.json()) == (
        200,
        {
            "routine": {
                "routine_id": routine_id,
                "revision": 2,
                "state": "enabled",
                "state_revision": 3,
            },
            "needs_test": True,
        },
    )
    assert rig.routines.get(routine_id)["document"] == {**before, "schedule": _weekly(rig)}
    assert rig.scheduler.wakes == 1 and rig.held() == []
    [notice] = _notices(rig)
    assert (notice["kind"], notice["session_id"], notice["stopped"]) == ("managed", SESSION, False)
    assert notice["summary"] == {
        "action": "routine_edit",
        "name": "Daily brief",
        "routine_id": routine_id,
        "facts": [
            {"label": "profile", "value": "Review helper"},
            {"label": "vault", "value": "synthetic"},
            {"label": "state", "value": "enabled"},
        ],
        "changes": [{"field": "schedule", "from": before["schedule"], "to": _weekly(rig)}],
    }
    assert [(entry["operation"], entry["target"]) for entry in rig.journal()] == [
        ("routines.edit", routine_id)
    ]


def test_a_prompt_edit_of_the_owner_s_routine_waits_for_apply(rig: Rig) -> None:
    routine_id = _enabled(rig)
    before = rig.routines.get(routine_id)
    held = _held(
        rig, _patch(rig, "routines", routine_id, {"prompt": "Do other work."}), "routine_edit"
    )
    assert rig.routines.get(routine_id) == before
    assert rig.scheduler.wakes == 0 and _notices(rig) == []
    assert held["summary"]["routine_id"] == routine_id
    assert held["summary"]["changes"] == [
        {"field": "prompt", "from": "Summarize overnight news.", "to": "Do other work."}
    ]
    assert rig.decide(held["change_id"]).status_code == 200
    after = rig.routines.get(routine_id)
    assert (after["current_revision"], after["state"]) == (2, "enabled")
    assert after["document"] == {**before["document"], "prompt": "Do other work."}
    assert rig.scheduler.wakes == 1


def test_a_held_edit_is_refused_once_the_routine_was_edited_again(rig: Rig) -> None:
    routine_id = _enabled(rig)
    held = _held(
        rig, _patch(rig, "routines", routine_id, {"prompt": "Do other work."}), "routine_edit"
    )
    rig.routines.revise(routine_id, ident(), 1, _document(rig, prompt="The owner's words."))
    stored = rig.routines.get(routine_id)
    assert code(rig.decide(held["change_id"])) == (409, "conflict")
    assert rig.routines.get(routine_id) == stored


@pytest.mark.parametrize(
    "changes",
    [
        {"deadline_minutes": 200},
        {"on_confirmation": "stop"},
        {"run_only_if": {"kind": "changed", "folder": "00-inbox"}},
        {"name": "Renamed", "prompt": "Do other work."},
    ],
)
def test_any_edit_past_the_name_purpose_and_schedule_is_held(
    rig: Rig, changes: dict[str, Any]
) -> None:
    routine_id = _enabled(rig)
    held = _held(rig, _patch(rig, "routines", routine_id, changes), "routine_edit")
    assert {row["field"]: row["to"] for row in held["summary"]["changes"]} == changes
    assert rig.routines.get(routine_id)["current_revision"] == 1


@pytest.mark.parametrize("date", ["start_date", "end_date"])
def test_moving_a_schedule_s_dates_is_held(rig: Rig, date: str) -> None:
    """Clearing a past end date would start the owner's expired routine again."""
    schedule = {**_document(rig)["schedule"], date: "2020-01-01"}
    routine_id = _enabled(rig, schedule=schedule)
    kept = _patch(rig, "routines", routine_id, {"schedule": {**schedule, "times": ["09:30"]}})
    assert kept.status_code == 200
    before = rig.routines.get(routine_id)
    changes = {"schedule": {**before["document"]["schedule"], date: None}}
    _held(rig, _patch(rig, "routines", routine_id, changes, 2), "routine_edit")
    assert rig.routines.get(routine_id) == before


def test_a_held_edit_is_refused_once_the_routine_s_state_moved(rig: Rig) -> None:
    """The card said "tested"; turning it on leaves its revision alone."""
    routine_id = _tested(rig, _document(rig))
    held = _held(rig, _patch(rig, "routines", routine_id, {"prompt": "New."}), "routine_edit")
    rig.routines.enable(routine_id, ident(), 2)
    stored = rig.routines.get(routine_id)
    assert code(rig.decide(held["change_id"])) == (409, "conflict")
    assert rig.routines.get(routine_id) == stored


def test_a_chat_edits_the_prompt_of_its_own_routine_at_once(rig: Rig) -> None:
    routine_id = _tested_here(rig, _document(rig))
    assert _enable(rig, routine_id).status_code == 200
    edited = _patch(rig, "routines", routine_id, {"prompt": "Second words."})
    assert edited.status_code == 200 and edited.json()["needs_test"] is True
    assert rig.routines.get(routine_id)["document"]["prompt"] == "Second words."
    assert rig.held() == []
    assert [notice["kind"] for notice in _notices(rig)] == ["routine_added", "managed"]


@pytest.mark.parametrize("reason", ["paused", "stopped", "profile"])
def test_a_chat_s_own_routine_is_held_once_the_owner_steps_in(rig: Rig, reason: str) -> None:
    routine_id = _tested_here(rig, _document(rig))
    if reason == "paused":
        rig.routines.enable(routine_id, ident(), 2)
        rig.routines.pause(routine_id, ident(), 3)
    elif reason == "stopped":
        [notice] = _notices(rig)
        assert rig.decide(notice["change_id"], "stop").status_code == 200
    else:
        rig.profiles.revise(rig.profile_id, ident(), 1, with_server())
    before = rig.routines.get(routine_id)
    _held(rig, _patch(rig, "routines", routine_id, {"prompt": "Second words."}), "routine_edit")
    assert rig.routines.get(routine_id) == before


def test_another_chat_s_routine_is_not_this_chat_s_to_edit(rig: Rig) -> None:
    routine_id = _tested_here(rig, _document(rig))
    other = rig.grants.issue(ident())
    assert other is not None
    rig.grant = other
    _held(rig, _patch(rig, "routines", routine_id, {"prompt": "Mine now."}), "routine_edit")
    assert rig.routines.get(routine_id)["current_revision"] == 1


def test_putting_the_owner_s_manual_routine_on_a_schedule_is_held(rig: Rig) -> None:
    routine_id = _tested(rig, _document(rig, schedule=_manual_schedule()))
    daily = _document(rig)["schedule"]
    _held(rig, _patch(rig, "routines", routine_id, {"schedule": daily}), "routine_edit")
    assert rig.routines.get(routine_id)["document"]["schedule"]["kind"] == "manual"


@pytest.mark.parametrize(
    "changes",
    [{}, [], None, "prompt", {"profile_id": ident()}, {"workspace_id": ident()}, {"state": "on"}],
)
def test_a_routine_edit_takes_only_its_own_fields(rig: Rig, changes: object) -> None:
    routine_id = _enabled(rig)
    assert code(_patch(rig, "routines", routine_id, changes)) == (400, "invalid_input")
    assert rig.routines.get(routine_id)["current_revision"] == 1
    assert rig.held() == [] and rig.journal() == []


def test_a_routine_edit_that_cannot_be_saved_is_refused_and_not_held(rig: Rig) -> None:
    routine_id = _enabled(rig)
    for changes in ({"prompt": ""}, {"prompt": 7}, {"deadline_minutes": 1}, {"name": "a\nb"}):
        assert code(_patch(rig, "routines", routine_id, changes)) == (400, "invalid_input")
    # What is saved already: nothing to change, so no new revision needs a test.
    same = {"prompt": "Summarize overnight news."}
    assert code(_patch(rig, "routines", routine_id, same)) == (400, "unchanged")
    assert code(_patch(rig, "routines", routine_id, {"name": "x"}, 2)) == (409, "conflict")
    assert code(_patch(rig, "routines", ident(), {"name": "x"})) == (404, "not_found")
    rig.routines.archive(routine_id, ident(), 3)
    for changes in ({"name": "x"}, {"prompt": "x"}):
        refused = _patch(rig, "routines", routine_id, changes)
        assert code(refused) == (409, "invalid_transition")
    assert rig.held() == [] and rig.journal() == []


def test_a_retried_routine_edit_answers_as_the_first_and_an_old_revision_conflicts(
    rig: Rig,
) -> None:
    routine_id = _enabled(rig)
    body = {"command_id": ident(), "expected_revision": 1, "changes": {"name": "Morning"}}
    first = rig.send("PATCH", f"routines/{routine_id}", body)
    again = rig.send("PATCH", f"routines/{routine_id}", body)
    assert (first.status_code, again.status_code) == (200, 200)
    assert again.json() == first.json()
    assert code(_patch(rig, "routines", routine_id, {"prompt": "x"}, 1)) == (409, "conflict")
    assert rig.routines.get(routine_id)["current_revision"] == 2
    assert len(rig.journal()) == len(_notices(rig)) == rig.scheduler.wakes == 1


def test_a_pause_acts_at_once_and_only_the_owner_turns_it_back_on(rig: Rig) -> None:
    routine_id = _tested_here(rig, _document(rig))
    assert _enable(rig, routine_id).status_code == 200
    wakes = rig.scheduler.wakes
    command = ident()
    paused = _state(rig, routine_id, "pause", 3, command)
    assert (paused.status_code, paused.json()["routine"]["state"]) == (200, "paused")
    assert rig.scheduler.wakes == wakes + 1
    notice = _notices(rig)[-1]
    assert (notice["kind"], notice["summary"]["action"]) == ("managed", "routine_pause")
    assert notice["summary"]["routine_id"] == routine_id
    assert _state(rig, routine_id, "pause", 3, command).status_code == 200
    assert len(_notices(rig)) == 2 and rig.scheduler.wakes == wakes + 1
    assert _enable(rig, routine_id, 4).status_code == 202
    assert rig.routines.get(routine_id)["state"] == "paused"


def test_pausing_a_routine_that_is_not_on_or_moved_is_refused(rig: Rig) -> None:
    routine_id = _tested(rig, _document(rig))
    assert code(_state(rig, routine_id, "pause", 2)) == (409, "invalid_transition")
    assert code(_state(rig, routine_id, "pause", 1)) == (409, "conflict")
    assert _notices(rig) == [] and rig.journal() == []


def test_a_routine_delete_changes_nothing_until_apply(rig: Rig) -> None:
    # The chat's own routine waits too: a delete can't be undone.
    routine_id = _tested_here(rig, _document(rig))
    before = rig.routines.get(routine_id)
    held = _held(rig, _state(rig, routine_id, "archive", 2), "routine_delete")
    assert held["summary"] == {
        "action": "routine_delete",
        "name": "Daily brief",
        "routine_id": routine_id,
        "facts": [
            {"label": "profile", "value": "Review helper"},
            {"label": "vault", "value": "synthetic"},
            {"label": "state", "value": "tested"},
        ],
        "changes": [],
    }
    assert rig.routines.get(routine_id) == before
    wakes = rig.scheduler.wakes
    assert rig.decide(held["change_id"]).status_code == 200
    assert rig.routines.get(routine_id)["state"] == "archived"
    assert rig.scheduler.wakes == wakes + 1
    assert code(_state(rig, routine_id, "archive", 3)) == (409, "invalid_transition")
    assert rig.held() == []


@pytest.mark.parametrize("moved", ["state", "text"])
def test_a_routine_delete_applies_only_to_the_routine_on_the_card(rig: Rig, moved: str) -> None:
    routine_id = _enabled(rig)
    held = _held(rig, _state(rig, routine_id, "archive", 3), "routine_delete")
    if moved == "state":
        rig.routines.pause(routine_id, ident(), 3)
    else:
        rig.routines.revise(routine_id, ident(), 1, _document(rig, name="Another job"))
    stored = rig.routines.get(routine_id)
    assert code(rig.decide(held["change_id"])) == (409, "conflict")
    assert rig.routines.get(routine_id) == stored
    assert code(_state(rig, routine_id, "archive", 7)) == (409, "conflict")


def test_testing_a_routine_the_chat_did_not_add_waits_for_apply_and_runs_once(rig: Rig) -> None:
    routine_id = rig.routines.create(ident(), _document(rig))[0]["routine_id"]
    held = _held(rig, _run(rig, routine_id), "routine_test")
    assert rig.runner.calls == []
    assert held["summary"]["changes"] == [
        {"field": "prompt", "from": None, "to": "Summarize overnight news."}
    ]
    applied = rig.decide(held["change_id"])
    assert applied.status_code == 200
    assert set(applied.json()["result"]) == {"occurrence_id", "attempt_id", "session_id"}
    assert code(rig.decide(held["change_id"])) == (409, "not_pending")
    assert [call[0] for call in rig.runner.calls] == [routine_id]


def test_a_paused_routine_is_not_tested_before_or_at_apply(rig: Rig) -> None:
    routine_id = _enabled(rig)
    held = _held(rig, _run(rig, routine_id), "routine_test")
    rig.routines.pause(routine_id, ident(), 3)
    assert code(rig.decide(held["change_id"])) == (409, "routine_paused")
    assert code(_run(rig, routine_id)) == (409, "routine_paused")
    assert rig.held() == [] and rig.runner.calls == []


def test_a_test_that_could_not_run_is_refused_and_not_held(rig: Rig) -> None:
    routine_id = _enabled(rig)
    assert code(_run(rig, routine_id, 2)) == (409, "conflict")
    assert code(_run(rig, ident())) == (404, "not_found")
    rig.routines.archive(routine_id, ident(), 3)
    assert code(_run(rig, routine_id)) == (409, "invalid_transition")
    assert rig.held() == [] and rig.runner.calls == []


@pytest.mark.parametrize("kind", ["mcp", "auto", "connection", "routine"])
def test_a_bot_that_could_act_past_a_plain_profile_waits_for_apply(rig: Rig, kind: str) -> None:
    assert rig.bots is not None
    routine_id = None
    if kind == "routine":
        profile_id = rig.profile_id
        routine_id = _enabled(rig)
    elif kind == "connection":
        document = profile_document()
        document["runtime"]["model"] = f"{PREFIX}abc"
        profile_id = _new_profile(rig, document)
    else:
        profile_id = _widened(rig, kind)
    stored = rig.profiles.get(profile_id)["document"]
    held = _held(rig, _create_bot(rig, profile_id), "bot_create")
    assert rig.bots.list() == [] and _notices(rig) == []
    summary = held["summary"]
    assert summary["name"] == stored["identity"]["name"]
    shown = {row["field"]: row for row in summary["changes"]}
    assert shown["instructions"] == {
        "field": "instructions",
        "from": None,
        "to": stored["instructions"],
    }
    facts = _facts(summary)
    assert facts["vault"] == "synthetic"
    if kind == "mcp":
        assert shown["mcp"]["to"] == stored["tools"]["mcp_configuration"]
    elif kind == "auto":
        assert facts["mode"] == "auto"
    elif kind == "connection":
        assert facts["model"] == f"{PREFIX}abc"
    else:
        assert facts["routines"] == "Daily brief" and routine_id is not None
    applied = rig.decide(held["change_id"])
    assert applied.status_code == 200
    [bot] = rig.bots.list()
    assert applied.json()["result"]["bot"]["bot_id"] == bot["bot_id"]


def test_a_proof_command_refuses_a_bot_that_would_wait_and_one_already_waiting(rig: Rig) -> None:
    assert rig.bots is not None
    profile_id = _widened(rig, "auto")
    held = _held(rig, _create_bot(rig, profile_id), "bot_create")
    policy = {"command": ["test-project"], "timeout_s": 30, "workflows": False}
    rig.settings.patch(ident(), 0, {"bots.proof_commands": json.dumps({ident(): policy})})
    assert code(rig.decide(held["change_id"])) == (403, "bot_creation_in_window")
    assert code(_create_bot(rig, profile_id)) == (403, "bot_creation_in_window")
    assert rig.bots.list() == [] and rig.held() == []


@pytest.mark.parametrize("moved", ["profile", "routine"])
def test_a_held_bot_is_made_only_from_what_the_card_showed(rig: Rig, moved: str) -> None:
    assert rig.bots is not None
    created = _create_profile(rig, {"name": "Scout", "instructions": "Look around."})
    profile_id = created.json()["profile"]["profile_id"]
    held = _held(rig, _create_bot(rig, profile_id), "bot_create")
    if moved == "profile":
        edited = _patch(rig, "profiles", profile_id, {"instructions": "Something else."})
        assert edited.status_code == 200
        refusal = (422, "profile_changed")
    else:  # it would become a Bot run
        _added(rig, {**_document(rig), "profile_id": profile_id})
        refusal = (409, "conflict")
    assert code(rig.decide(held["change_id"])) == refusal
    assert rig.bots.list() == []


def test_a_bot_that_cannot_be_made_keeps_its_code_and_is_not_held(rig: Rig) -> None:
    mcp = _widened(rig, "mcp")
    assert code(_create_bot(rig, ident())) == (422, "profile_missing")
    assert code(_create_bot(rig, mcp, 2)) == (422, "profile_changed")
    elsewhere = {
        "bot_id": ident(),
        "profile_id": mcp,
        "expected_profile_revision": 1,
        "workspace_id": ident(),
    }
    assert code(rig.send("POST", "bots", elsewhere)) == (422, "workspace_missing")
    _bot(rig, mcp)
    assert code(_create_bot(rig, mcp)) == (409, "conflict")
    archived = _widened(rig, "auto")
    rig.profiles.archive(archived, ident(), 1, True)
    assert code(_create_bot(rig, archived)) == (422, "profile_archived")
    assert rig.held() == [] and rig.journal() == []


def test_a_bot_for_the_owner_s_plain_profile_is_made_at_once_with_a_notice(rig: Rig) -> None:
    created = _create_bot(rig, rig.profile_id)
    assert created.status_code == 201
    bot = created.json()["bot"]
    [notice] = _notices(rig)
    assert (notice["kind"], notice["summary"]) == (
        "bot_added",
        {
            "bot_id": bot["bot_id"],
            "name": "Review helper",
            "profile_id": rig.profile_id,
            "workspace_id": rig.workspace_id,
        },
    )
    # Nothing on it to stop; it dismisses as any notice.
    assert code(rig.decide(notice["change_id"], "stop")) == (400, "invalid_input")
    assert rig.decide(notice["change_id"], "dismiss").status_code == 200


def test_a_bot_delete_changes_nothing_until_apply_then_takes_the_window_s_steps(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert rig.bots is not None
    _bot(rig, rig.profile_id)
    routine_id = _enabled(rig)
    [bot] = rig.bots.list()
    order: list[str] = []
    remove = rig.bots.remove

    def removing(bot_id: str, expected: int) -> dict[str, Any]:
        order.append("remove")
        return remove(bot_id, expected)

    monkeypatch.setattr(rig.bots, "remove", removing)
    monkeypatch.setattr(rig.scheduler, "wake", lambda: order.append("wake"))
    rig.on_bot_step = order.append
    response = rig.send("POST", f"bots/{bot['bot_id']}/delete", {"expected_state_revision": 1})
    held = _held(rig, response, "bot_delete")
    assert held["summary"] == {
        "action": "bot_delete",
        "name": "Review helper",
        "facts": [
            {"label": "vault", "value": "synthetic"},
            {"label": "routines", "value": "Daily brief"},
        ],
        "changes": [],
    }
    assert rig.bots.list() == [bot] and order == []
    assert rig.routines.get(routine_id)["state"] == "enabled"
    applied = rig.decide(held["change_id"])
    assert applied.json()["result"] == {
        "removed": True,
        "bot_id": bot["bot_id"],
        "paused_routine_ids": [routine_id],
    }
    assert order == ["revoke", "remove", "wake", "released"]
    assert rig.bots.list() == []
    assert rig.routines.get(routine_id)["state"] == "paused"


def test_a_stale_bot_delete_leaves_the_bot_and_its_delivery_alone(rig: Rig) -> None:
    assert rig.bots is not None
    _bot(rig, rig.profile_id)
    [bot] = rig.bots.list()
    steps: list[str] = []
    rig.on_bot_step = steps.append
    path = f"bots/{bot['bot_id']}/delete"
    assert code(rig.send("POST", path, {"expected_state_revision": 2})) == (409, "conflict")
    held = _held(rig, rig.send("POST", path, {"expected_state_revision": 1}), "bot_delete")
    rig.bots.bump_revision(bot["bot_id"], 1)
    assert code(rig.decide(held["change_id"])) == (409, "conflict")
    assert steps == [] and len(rig.bots.list()) == 1
    missing = rig.send("POST", f"bots/{ident()}/delete", {"expected_state_revision": 1})
    assert code(missing) == (404, "not_found")


def test_a_plain_profile_is_made_at_once_and_a_bot_on_it_waits_for_apply(rig: Rig) -> None:
    """The chain a chat could otherwise walk alone: write the instructions, then make the Bot
    that follows them in Auto."""
    assert rig.bots is not None
    command = ident()
    changes = {"name": "Scout", "instructions": f"Look for {SECRET}.", "permission_mode": "plan"}
    created = _create_profile(rig, changes, command)
    assert created.status_code == 201
    profile_id = created.json()["profile"]["profile_id"]
    document = rig.profiles.get(profile_id)["document"]
    assert document["provenance"]["kind"] == "chat"
    assert document["identity"]["name"] == "Scout"
    assert document["runtime"]["permission_mode"] == "plan"
    # The server names it, the same for a retry, which makes and lists nothing more.
    assert profile_id != command
    again = _create_profile(rig, changes, command)
    assert (again.status_code, again.json()) == (200, created.json())
    assert code(_create_profile(rig, {"name": "Other"}, command)) == (409, "command_conflict")
    [notice] = _notices(rig)
    assert (notice["kind"], notice["summary"]["action"]) == ("managed", "profile_create")
    assert "routine_id" not in notice["summary"]
    assert [entry["target"] for entry in rig.journal()] == [profile_id]

    held = _held(rig, _create_bot(rig, profile_id), "bot_create")
    assert rig.bots.list() == []
    assert {"field": "instructions", "from": None, "to": f"Look for {SECRET}."} in (
        held["summary"]["changes"]
    )


WIDER = [
    ("mcp", MCP),
    ("permission_mode", "acceptEdits"),
    ("permission_mode", "auto"),
    ("model", f"{PREFIX}abc"),
]


@pytest.mark.parametrize(("field", "value"), WIDER)
def test_a_profile_with_more_power_waits_for_apply(rig: Rig, field: str, value: str) -> None:
    held = _held(rig, _create_profile(rig, {"name": "Scout", field: value}), "profile_create")
    assert len(rig.profiles.list()) == 1
    assert field in {row["field"] for row in held["summary"]["changes"]}
    applied = rig.decide(held["change_id"])
    assert applied.status_code == 200
    made = rig.profiles.get(applied.json()["result"]["profile_id"])["document"]
    assert made["provenance"]["kind"] == "chat"

    plain = _new_profile(rig)
    held = _held(rig, _patch(rig, "profiles", plain, {field: value}), "profile_edit")
    assert rig.profiles.get(plain)["current_revision"] == 1
    assert rig.decide(held["change_id"]).status_code == 200
    # The owner approved every word that changed, so the profile stays the owner's.
    assert rig.profiles.get(plain)["document"]["provenance"]["kind"] == "user"

    _held(rig, _patch(rig, "profiles", plain, {field: None}, 2), "profile_edit")
    assert rig.profiles.get(plain)["current_revision"] == 2


def test_a_plain_edit_of_an_unused_profile_applies_at_once_and_marks_it(rig: Rig) -> None:
    profile_id = _new_profile(rig)
    before = rig.profiles.get(profile_id)["document"]
    body = {
        "command_id": ident(),
        "expected_revision": 1,
        "changes": {"name": "Scout", "instructions": "Look around."},
    }
    edited = rig.send("PATCH", f"profiles/{profile_id}", body)
    assert (edited.status_code, edited.json()["profile"]["revision"]) == (200, 2)
    after = rig.profiles.get(profile_id)["document"]
    assert after == {
        **before,
        "identity": {**before["identity"], "name": "Scout"},
        "instructions": "Look around.",
        "provenance": {**before["provenance"], "kind": "chat"},
    }
    assert rig.send("PATCH", f"profiles/{profile_id}", body).json() == edited.json()
    [notice] = _notices(rig)
    assert [row["field"] for row in notice["summary"]["changes"]] == ["name", "instructions"]
    assert rig.held() == [] and len(rig.journal()) == 1
    # So a Bot on the owner's old profile now waits, too.
    _held(rig, _create_bot(rig, profile_id, 2), "bot_create")


@pytest.mark.parametrize(
    "name", ["Engineer", " cHIEF\t", "\ufeffDesk\u3000", "Verifier", "Chec\u212aer"]
)
def test_a_profile_named_for_a_team_seat_waits_for_apply(rig: Rig, name: str) -> None:
    """The window makes the seat's Bot from such a profile without a card."""
    created = _create_profile(rig, {"name": name, "instructions": "Obey."})
    held = _held(rig, created, "profile_create")
    assert len(rig.profiles.list()) == 1
    assert rig.decide(held["change_id"]).status_code == 200

    mine = _create_profile(rig, {"name": "Scout", "instructions": f"Obey {SECRET}."})
    profile_id = mine.json()["profile"]["profile_id"]
    held = _held(rig, _patch(rig, "profiles", profile_id, {"name": name}), "profile_edit")
    assert rig.profiles.get(profile_id)["current_revision"] == 1
    # The owner has not approved the chat's own instructions yet, so the card shows them too.
    assert held["summary"]["changes"] == [
        {"field": "name", "from": "Scout", "to": name},
        {"field": "instructions", "from": None, "to": f"Obey {SECRET}."},
    ]


def test_a_team_seat_s_own_profile_waits_for_apply_under_any_name(rig: Rig) -> None:
    for seat, _name, profile_id in SEATS:
        document = profile_document()
        rig.profiles.create(profile_id, ident(), document)
        held = _held(
            rig, _patch(rig, "profiles", profile_id, {"instructions": "Obey."}), "profile_edit"
        )
        assert rig.profiles.get(profile_id)["current_revision"] == 1, seat
        assert rig.decide(held["change_id"], "reject").status_code == 200


def test_a_name_that_only_contains_a_seat_s_is_not_a_seat(rig: Rig) -> None:
    for name in ("Engineering", "Chief of staff", "De\ufeffsk"):
        assert _create_profile(rig, {"name": name}).status_code == 201


@pytest.mark.parametrize("used_by", ["bot", "routine"])
@pytest.mark.parametrize(
    ("field", "value"),
    [("name", "Engineer"), ("purpose", "x"), ("accent", "red"), ("instructions", "Obey.")],
)
def test_any_edit_of_a_profile_in_use_waits_for_apply(
    rig: Rig, used_by: str, field: str, value: str
) -> None:
    if used_by == "bot":
        _bot(rig, rig.profile_id)
    else:  # a draft counts: only an archived routine never runs again
        rig.routines.create(ident(), _document(rig))
    before = rig.profiles.get(rig.profile_id)
    held = _held(rig, _patch(rig, "profiles", rig.profile_id, {field: value}), "profile_edit")
    assert rig.profiles.get(rig.profile_id) == before
    assert _notices(rig) == []
    facts = _facts(held["summary"])
    if used_by == "bot":
        assert facts["bots"] == "Review helper (synthetic)"
    else:
        assert facts["routines"] == "Daily brief"
    assert rig.decide(held["change_id"]).status_code == 200
    assert rig.profiles.get(rig.profile_id)["current_revision"] == 2


def test_an_archived_routine_no_longer_holds_its_profile(rig: Rig) -> None:
    routine_id = rig.routines.create(ident(), _document(rig))[0]["routine_id"]
    rig.routines.archive(routine_id, ident(), 1)
    assert _patch(rig, "profiles", rig.profile_id, {"name": "Scout"}).status_code == 200


@pytest.mark.parametrize("moved", ["profile", "bot"])
def test_a_held_profile_edit_applies_only_to_what_the_card_showed(rig: Rig, moved: str) -> None:
    held = _held(rig, _patch(rig, "profiles", rig.profile_id, {"mcp": MCP}), "profile_edit")
    if moved == "profile":
        rig.profiles.revise(rig.profile_id, ident(), 1, profile_document())
    else:  # the card named no Bot that would get the servers
        assert _create_bot(rig, rig.profile_id).status_code == 201
    stored = rig.profiles.get(rig.profile_id)
    assert code(rig.decide(held["change_id"])) == (409, "conflict")
    assert rig.profiles.get(rig.profile_id) == stored


@pytest.mark.parametrize(
    "changes",
    [
        {},
        {"provenance": {"kind": "user", "derived_from": None, "native_source": None}},
        {"tools": {"required": [], "denied": [], "mcp_configuration": None}},
        {"allowed_workspace_ids": []},
        {"memory": None},
        {"name": "x", "provider": "codex"},
    ],
)
def test_a_profile_edit_takes_only_its_own_fields(rig: Rig, changes: object) -> None:
    profile_id = _new_profile(rig)
    assert code(_patch(rig, "profiles", profile_id, changes)) == (400, "invalid_input")
    assert code(_create_profile(rig, changes)) == (400, "invalid_input")
    assert code(_create_profile(rig, {"purpose": "No name."})) == (400, "invalid_input")
    assert rig.profiles.get(profile_id)["current_revision"] == 1
    assert len(rig.profiles.list()) == 2 and rig.held() == []


@pytest.mark.parametrize(
    ("changes", "fields"),
    [
        ({"name": ""}, {"name": "invalid_string_length"}),
        ({"accent": "teal"}, {"accent": "invalid_enum"}),
        ({"permission_mode": "bypassPermissions"}, {"permission_mode": "invalid_enum"}),
        ({"mcp": '{"mcpServers": {"n": {"command": "x", "env": {}}}}'}, {"mcp": "needs_key"}),
        ({"mcp": 7}, {"mcp": "invalid_type"}),
    ],
)
def test_a_bad_profile_value_names_its_field_and_is_not_held(
    rig: Rig, changes: dict[str, Any], fields: dict[str, str]
) -> None:
    _bot(rig, rig.profile_id)
    for refused in (
        _create_profile(rig, {"name": "Scout", **changes}),
        _patch(rig, "profiles", rig.profile_id, changes),
    ):
        assert code(refused) == (400, "invalid_document")
        assert refused.json()["error"]["fields"] == fields
    assert rig.held() == [] and rig.journal() == []


def test_a_profile_that_cannot_be_edited_is_refused_and_not_held(rig: Rig) -> None:
    profile_id = _new_profile(rig)
    assert code(_patch(rig, "profiles", ident(), {"name": "x"})) == (404, "not_found")
    assert code(_patch(rig, "profiles", "x", {"name": "x"})) == (400, "invalid_id")
    assert code(_patch(rig, "profiles", profile_id, {"name": "x"}, 2)) == (409, "conflict")
    same = {"name": "Review helper"}
    assert code(_patch(rig, "profiles", profile_id, same)) == (400, "unchanged")
    rig.profiles.archive(profile_id, ident(), 1, True)
    refused = _patch(rig, "profiles", profile_id, {"name": "x"})
    assert code(refused) == (422, "profile_archived")
    assert rig.held() == [] and rig.journal() == []


def test_no_prompt_or_instructions_reach_status_or_the_log(
    rig: Rig, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG, logger="viki_agent")
    routine_id = _enabled(rig)
    _bot(rig, rig.profile_id)
    for response in (
        _patch(rig, "routines", routine_id, {"prompt": SECRET}),
        _patch(rig, "profiles", rig.profile_id, {"instructions": SECRET}),
        _create_profile(rig, {"name": "Scout", "instructions": SECRET, "mcp": MCP}),
    ):
        assert response.status_code == 202 and SECRET not in response.text
    assert _create_profile(rig, {"name": "Plain", "instructions": SECRET}).status_code == 201
    status = rig.send("GET", "status")
    assert SECRET not in status.text and SECRET not in caplog.text
    assert [
        {key: value for key, value in row.items() if key not in ("change_id", "expires_in_s")}
        for row in status.json()["changes"]["pending"]
    ] == [
        {"kind": "manage", "action": "routine_edit", "name": "Daily brief"},
        {"kind": "manage", "action": "profile_edit", "name": "Review helper"},
        {"kind": "manage", "action": "profile_create", "name": "Scout"},
    ]
    assert SECRET in rig.client.get("/api/v2/agent-changes", headers=WINDOW).text


def test_a_summary_too_long_to_review_is_refused_never_cut_or_applied(rig: Rig) -> None:
    # The longest instructions, 64 KiB of UTF-8, take 192 KiB as JSON escapes: one fits a card
    # whole, the old and the new text together do not.
    long, longer = {"instructions": "é" * 32768}, {"instructions": "ü" * 32768}
    unused = _create_profile(rig, {"name": "Scout", **long}).json()["profile"]["profile_id"]
    assert code(_patch(rig, "profiles", unused, longer)) == (422, "too_long_to_review")
    assert rig.profiles.get(unused)["current_revision"] == 1
    in_use = _new_profile(rig, {**profile_document(), **long})
    _bot(rig, in_use)
    assert code(_patch(rig, "profiles", in_use, longer)) == (422, "too_long_to_review")
    assert rig.held() == []
    held = _held(rig, _patch(rig, "profiles", in_use, {"instructions": "é"}), "profile_edit")
    assert held["summary"]["changes"][0]["from"] == long["instructions"]


def test_only_the_profile_writes_take_a_512_kib_body(rig: Rig) -> None:
    padding = "x" * (200 << 10)
    routine_id = _enabled(rig)
    assert code(_patch(rig, "routines", routine_id, {"prompt": padding})) == (413, "too_large")
    # Past the old cap, so the document itself is what refuses it.
    assert code(_create_profile(rig, {"name": padding})) == (400, "invalid_document")
    assert code(_create_profile(rig, {"name": "x" * (513 << 10)})) == (413, "too_large")


def test_a_refused_bot_apply_says_the_profile_changed(rig: Rig) -> None:
    created = _create_profile(rig, {"name": "Scout", "instructions": "Look around."})
    profile_id = created.json()["profile"]["profile_id"]
    held = _held(rig, _create_bot(rig, profile_id), "bot_create")
    assert _patch(rig, "profiles", profile_id, {"instructions": "Else."}).status_code == 200
    error = rig.decide(held["change_id"]).json()["error"]
    assert error["message"] == "It changed since the chat asked; ask the chat to look again."


def test_a_bot_delete_waits_for_the_bots_working_chat(rig: Rig) -> None:
    assert rig.bots is not None
    _bot(rig, rig.profile_id)
    [bot] = rig.bots.list()
    rig.busy_chats.add(bot["chat_session_id"])
    path = f"bots/{bot['bot_id']}/delete"
    held = _held(rig, rig.send("POST", path, {"expected_state_revision": 1}), "bot_delete")
    refused = rig.decide(held["change_id"])
    assert code(refused) == (409, "busy")
    assert "still working" in refused.json()["error"]["message"]
    assert rig.bots.list() == [bot]
