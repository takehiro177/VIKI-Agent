"""The agent surface over real settings, routine and Bot services on a synthetic `AppState`, with a
stub task runner and scheduler and a fake dictation setup: its admission, its levels, its
credential filter and its journal. The window's Apply is `AgentChanges.routes` in the same app
behind a stand-in window token; server.py's wiring of both is not exercised here."""

from __future__ import annotations

import asyncio
import json
import logging
import uuid
from collections.abc import Awaitable, Callable, Iterator
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import httpx
import pytest
from starlette.applications import Starlette
from starlette.testclient import TestClient

from tests.app.test_settings import sqlite_connection
from tests.automation.test_routines import _document_raw
from tests.persistence.test_storage import _workspace
from tests.profiles.test_profile_document import document
from tests.profiles.test_profiles_api import with_server
from tests.vaults.test_vault_storage import RESOURCES
from tests.voice.test_dictation_setup_api import FakeSetup
from viki_agent.app import agent_api
from viki_agent.app.agent_api import (
    CHANGE_SETTINGS,
    COVERS,
    OPS,
    REVIEW_CHARS,
    SAFETY_SETTINGS,
    agent_routes,
)
from viki_agent.app.agent_changes import AgentChanges
from viki_agent.app.agent_grants import AgentGrants
from viki_agent.app.diagnostics import is_credential_key
from viki_agent.app.settings import (
    KEYS,
    SETTINGS_VERSION,
    SettingsError,
    SettingsService,
    check_change,
)
from viki_agent.automation.routines import RoutineService
from viki_agent.automation.scheduler import Scheduler
from viki_agent.automation.tasks import Attempt, TaskRunner
from viki_agent.code import issues_api, pulls_api
from viki_agent.code.code_files import CodeError
from viki_agent.code.code_health import CodeHealth
from viki_agent.code.code_update import CodeUpdate
from viki_agent.code.issues import Issue, IssueDetail, IssueReader
from viki_agent.code.projects import ProjectService
from viki_agent.code.pulls import (
    Check,
    Comments,
    LineComment,
    ProjectRow,
    Pull,
    PullReader,
    PullStatus,
)
from viki_agent.code.worktree_ready import WorktreeReady
from viki_agent.code.worktrees import WorktreeService
from viki_agent.domain import SettingsDocument
from viki_agent.messaging.bots import BotError, BotService
from viki_agent.profiles.service import ProfileService
from viki_agent.state import AppState, Prefs
from viki_agent.vault_storage import VaultBootstrap
from viki_agent.vaults import starter
from viki_agent.voice.dictation_setup import DictationSetup
from viki_agent.voice.voice_pack_install import PackRefused
from viki_agent.workspaces import WorkspaceService, root_key

BASE = "http://127.0.0.1:8765"
WINDOW = {"authorization": "Bearer window-token"}
APPLY = {**WINDOW, "origin": BASE}
SESSION = "11111111-1111-4111-8111-111111111111"
VERSION = "9.8.7"
NOW = datetime(2026, 11, 20, tzinfo=UTC)
SENTINEL = "sentinel-sealed-bundle-7f3a9c"
HANG_GUARD_S = 30.0  # a guard on events that fire in milliseconds, not a work budget
CHANGED = "The setting changed since the chat asked; review its current value."


def ident() -> str:
    return str(uuid.uuid4())


class StubRunner:
    """Record runs with what `scheduler_ready` answered, and stops by attempt id.
    A run waits for `gate` when one is set."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, str, int, bool]] = []
        self.stopped: list[str] = []
        self.summaries: dict[str, dict[str, Any]] = {}
        self.store = SimpleNamespace(summaries=lambda: self.summaries)
        self.gate: asyncio.Event | None = None

    def request_stop(self, attempt_ids: list[str]) -> int:
        self.stopped.extend(attempt_ids)
        return len(attempt_ids)

    async def run_now(
        self,
        routine_id: str,
        command_id: str,
        expected_revision: int,
        *,
        scheduler_ready: Callable[[], bool],
        start_allowed: asyncio.Future[bool] | None = None,
    ) -> tuple[Attempt, bool]:
        self.calls.append((routine_id, command_id, expected_revision, scheduler_ready()))
        if self.gate is not None:
            await self.gate.wait()
        attempt = Attempt(
            attempt_id=ident(),
            occurrence_id=ident(),
            routine_id=routine_id,
            revision=expected_revision,
            kind="manual",
            session_id=ident(),
        )
        return attempt, True


class StubScheduler:
    def __init__(self) -> None:
        self.state = "running"
        self.wakes = 0

    def wake(self) -> None:
        self.wakes += 1


class Rig:
    """Real services on one synthetic store with an active ordinary vault, one profile and one
    live grant for SESSION; `bots=False` stands for an app without Bots, `bootstrap=False` for
    one wired to no `VaultBootstrap` (so `status` never looks up a vault's starter state), and
    `dictation=False` for one wired to no `DictationSetup`. `issues` is the issue reader the
    surface finds when an operation runs, None for an app with no code folders, and `pulls` the
    pull request reader the same way. `on_bot_step` is told of a Bot deletion's `revoke` and
    `released`."""

    def __init__(
        self,
        tmp_path: Path,
        *,
        bots: bool = True,
        bootstrap: bool = True,
        dictation: bool = True,
        issues: object | None = None,
        pulls: object | None = None,
        projects: object | None = None,
        worktrees: object | None = None,
        ready: object | None = None,
        bot_files: object | None = None,
        code_health: object | None = None,
        code_update: object | None = None,
        storage: object | None = None,
    ) -> None:
        self.state = AppState(tmp_path / "data" / "state.json", Prefs())
        store = self.state.store
        self.settings = SettingsService(
            store, provider_defaults=Prefs, on_chat_defaults=self.state.set_defaults
        )
        self.workspaces = WorkspaceService(
            store,
            env={},
            data_dir=tmp_path / "data",
            home=tmp_path / "home",
            install_dir=tmp_path / "install",
            git_available=lambda: False,
            hide_previews=lambda: False,
        )
        self.bootstrap = (
            VaultBootstrap(self.workspaces, resources=RESOURCES, home=tmp_path / "home")
            if bootstrap
            else None
        )
        root = tmp_path / "vault"
        root.mkdir()
        info = root.stat()
        self.workspace_id = ident()
        row = _workspace(
            self.workspace_id,
            canonical_key=root_key(root.resolve()),
            display_root=str(root),
            physical_id=f"{info.st_dev}:{info.st_ino}",
            bootstrap="complete",
            active=1,
        )
        store.update_workspace(self.workspace_id, lambda _current, _rows: row)
        self.profiles = ProfileService(store)
        self.profile_id = ident()
        self.profiles.create(self.profile_id, ident(), document())
        self.routines = RoutineService(
            store, self.profiles, self.settings, self.workspaces, now=lambda: NOW
        )
        self.bots = (
            BotService(store, self.profiles, self.routines, self.workspaces, now=lambda: NOW)
            if bots
            else None
        )
        self.runner = StubRunner()
        self.scheduler = StubScheduler()
        self.dictation = FakeSetup() if dictation else None
        self.grants = AgentGrants(tmp_path / "viki-agent")
        self.changes = AgentChanges(self.grants.live)
        self.on_bot_step: Callable[[str], None] = lambda _step: None
        self.busy_chats: set[str] = set()
        grant = self.grants.issue(SESSION)
        assert grant is not None
        self.grant = grant
        routes = agent_routes(
            self.grants,
            self.changes,
            settings=self.settings,
            routines=self.routines,
            runner=cast(TaskRunner, self.runner),
            scheduler=cast(Scheduler, self.scheduler),
            bots=self.bots,
            profiles=self.profiles,
            workspaces=self.workspaces,
            admission_lock=asyncio.Lock(),
            app_version=VERSION,
            workers=set(),
            bootstrap=self.bootstrap,
            dictation=cast(DictationSetup, self.dictation) if self.dictation is not None else None,
            issues=lambda: cast(IssueReader | None, issues),
            pulls=lambda: cast(PullReader | None, pulls),
            projects=lambda: cast(ProjectService | None, projects),
            worktrees=lambda: cast(WorktreeService | None, worktrees),
            ready=lambda: cast(WorktreeReady | None, ready),
            bot_files=cast(Callable[[str, Callable[[], bool]], dict[str, Any]] | None, bot_files),
            code_health=lambda: cast(CodeHealth | None, code_health),
            code_update=lambda: cast(CodeUpdate | None, code_update),
            storage=cast(Callable[[], Awaitable[dict[str, Any]]] | None, storage),
            chat_busy=lambda session_id: session_id in self.busy_chats,
            revoke_bot=lambda _bot_id: self.on_bot_step("revoke"),
            copies_released=lambda: self.on_bot_step("released"),
        )
        routes += self.changes.routes(
            authorized=lambda request: (
                request.headers.get("authorization") == WINDOW["authorization"]
            ),
            origins=frozenset({BASE}),
            workers=set(),
        )
        self.app = Starlette(routes=routes)
        self.client = TestClient(self.app, base_url=BASE)

    def path(self, operation: str) -> str:
        return f"/api/agent/{self.grant.id}/{operation}"

    def key(self) -> dict[str, str]:
        return {"authorization": f"Bearer {self.grant.token}"}

    def send(self, method: str, operation: str, body: dict[str, Any] | None = None) -> Any:
        return self.client.request(method, self.path(operation), headers=self.key(), json=body)

    def decide(self, change_id: str, decision: str = "apply") -> Any:
        return self.client.post(
            f"/api/v2/agent-changes/{change_id}", headers=APPLY, json={"decision": decision}
        )

    def held(self) -> list[dict[str, Any]]:
        """The changes that still wait for a decision; one that failed is listed with a `state`."""
        listed = self.client.get("/api/v2/agent-changes", headers=WINDOW).json()["changes"]
        return [change for change in listed if "state" not in change]

    def journal(self) -> list[dict[str, Any]]:
        return self.changes.for_session(SESSION)["recent"]


@pytest.fixture
def rig(tmp_path: Path) -> Iterator[Rig]:
    rig = Rig(tmp_path)
    with rig.client:
        yield rig


def code(response: Any) -> tuple[int, str]:
    """The status and refusal code. `Any`: Starlette's TestClient answers with httpx2's Response,
    httpx.AsyncClient with httpx's."""
    return response.status_code, response.json()["error"]["code"]


def setting(key: str, value: object, revision: int = 0) -> dict[str, Any]:
    return {"command_id": ident(), "expected_revision": revision, "key": key, "value": value}


def workspace_entry(response: Any, workspace_id: str) -> dict[str, Any]:
    """`status`'s one `workspaces` row for `workspace_id`."""
    [entry] = [row for row in response.json()["workspaces"] if row["workspace_id"] == workspace_id]
    return entry


def test_ops_and_their_levels_are_the_pinned_table() -> None:
    assert OPS == {
        ("GET", "status"): "read",
        ("GET", "settings"): "read",
        ("PATCH", "settings"): "change",
        ("GET", "routines"): "read",
        ("POST", "routines"): "change",
        ("GET", "routines/{id}"): "read",
        # An edit past the name, purpose and schedule of a routine the chat did not add waits.
        ("PATCH", "routines/{id}"): "change",
        ("POST", "routines/{id}/run"): "change",
        ("POST", "routines/{id}/enable"): "change",
        ("POST", "routines/{id}/pause"): "change",
        # A delete can't be undone: every one waits for Apply.
        ("POST", "routines/{id}/archive"): "safety",
        ("POST", "bots"): "change",
        ("GET", "bots/{id}"): "read",
        ("POST", "bots/{id}/delete"): "safety",
        ("GET", "profiles"): "read",
        ("POST", "profiles"): "change",
        ("GET", "profiles/{id}"): "read",
        # An edit of a profile a Bot or a routine uses waits, a rename included.
        ("PATCH", "profiles/{id}"): "change",
        ("GET", "usage/{days}"): "read",
        ("GET", "usage/sessions/{id}"): "read",
        ("GET", "bots/{id}/files"): "read",
        ("GET", "dictation"): "read",
        ("POST", "dictation/install"): "change",
        ("POST", "dictation/cancel"): "change",
        ("GET", "issues/{workspace_id}"): "read",
        ("GET", "issues/{workspace_id}/{number}"): "read",
        ("GET", "pull/{workspace_id}"): "read",
        ("GET", "pull/{workspace_id}/comments"): "read",
        ("GET", "projects"): "read",
        ("GET", "projects/{project}"): "read",
        ("GET", "projects/{project}/outside"): "read",
        ("GET", "worktrees"): "read",
        ("POST", "worktrees"): "change",
        ("POST", "worktrees/{id}/set"): "change",
        ("POST", "worktrees/{id}/done"): "change",
        ("POST", "worktrees/{id}/restore"): "change",
        # Git health reads; a fetch writes only the base's remote-tracking copy; an update or an
        # abort acts at once on the chat's own `cli` tree and waits for Apply on any other.
        ("GET", "projects/{project}/health"): "read",
        ("GET", "projects/{project}/pulls"): "read",
        ("GET", "worktrees/{id}/health"): "read",
        ("POST", "projects/{project}/fetch"): "change",
        ("POST", "worktrees/{id}/update"): "change",
        ("POST", "worktrees/{id}/abort"): "change",
        # The work home's disk use: a read.
        ("GET", "storage"): "read",
        # Adopt, move and remove all wait for the window's Apply: a chat never touches a tree
        # the app did not make by itself.
        ("POST", "worktrees/adopt"): "safety",
        ("POST", "worktrees/{id}/move"): "safety",
        ("POST", "worktrees/outside-remove"): "safety",
        # Worker chats in worktrees the chat made: a change, because the worker's permission mode
        # comes from the owner's Worker chats setting (off by default), never from the chat.
        ("POST", "chats"): "change",
        ("GET", "chats"): "read",
        ("GET", "chats/{id}"): "read",
        ("POST", "chats/{id}/send"): "change",
        ("POST", "chats/{id}/stop"): "change",
    }
    assert set(COVERS) == set(OPS)
    # The window has no route for a purpose or a pin, nor for starting, reading or messaging a
    # worker chat; every other change names the route it does (a worker's Stop is Decision's).
    assert [key for key, pairs in COVERS.items() if not pairs] == [
        ("POST", "worktrees/{id}/set"),
        ("POST", "chats"),
        ("GET", "chats"),
        ("GET", "chats/{id}"),
        ("POST", "chats/{id}/send"),
    ]
    # The Apply card's list, D-1's additions, then every other `decision.*` key.
    assert {
        "chat.default_mode",
        "chat.codex_mode",
        "decision.enabled",
        "decision.grant.run",
        "decision.limit.chats",
        "decision.team.handoffs",
        "decision.plan_brake",
        "chat.default_model",
        "chat.other_sign_in",
        "chat.workspace_ids",
        "routines.paused",
        "decision.send_level",
        "decision.never_send",
        "decision.watch.inbox",
        "decision.daily_cap_usd",
    } <= SAFETY_SETTINGS
    assert {key for key in KEYS if key.startswith("decision.")} <= SAFETY_SETTINGS
    # The change level, pinned: every other key waits for Apply until it is listed here.
    assert {
        "appearance.theme",
        "appearance.density",
        "accessibility.font_scale",
        "accessibility.reduce_motion",
        "layout.left_rail_width",
        "layout.right_rail_width",
        "layout.launcher",
        "layout.launcher_panel",
        "workbench.code_font_size",
        "workbench.line_wrap",
        "bots.hues",
        "bots.icons",
        "voice.read_aloud_rate",
        "voice.read_aloud_voices",
    } == CHANGE_SETTINGS


def test_every_key_is_exactly_one_of_credential_change_or_safety() -> None:
    for key in KEYS:
        levels = [is_credential_key(key), key in CHANGE_SETTINGS, key in SAFETY_SETTINGS]
        assert levels.count(True) == 1, key
    assert set(KEYS) >= CHANGE_SETTINGS | SAFETY_SETTINGS


def test_a_missing_wrong_window_revoked_or_unknown_key_gets_one_identical_401(rig: Rig) -> None:
    revoked = rig.grants.issue(SESSION)
    assert revoked is not None
    revoked.revoke()
    live = ("authorization", f"Bearer {rig.grant.token}")
    attempts: list[tuple[str, list[tuple[str, str]]]] = [
        (rig.grant.id, []),
        (rig.grant.id, [("authorization", "Bearer wrong")]),
        (rig.grant.id, [("authorization", WINDOW["authorization"])]),
        (revoked.id, [("authorization", f"Bearer {revoked.token}")]),
        (ident(), [live]),
        (rig.grant.id, [live, live]),
        (rig.grant.id, [("authorization", rig.grant.token)]),
    ]
    answers = set()
    for grant_id, headers in attempts:
        response = rig.client.patch(
            f"/api/agent/{grant_id}/settings",
            headers=headers,
            json=setting("appearance.theme", "dark"),
        )
        assert code(response) == (401, "unauthorized")
        assert response.headers["cache-control"] == "no-store"
        answers.add(response.content)
    assert len(answers) == 1
    assert rig.settings.read().document.revision == 0
    assert rig.journal() == []


def test_any_origin_gets_403_and_changes_nothing(rig: Rig) -> None:
    for origin in (BASE, "https://example.com", "null"):
        headers = {**rig.key(), "origin": origin}
        assert code(rig.client.get(rig.path("status"), headers=headers)) == (
            403,
            "forbidden_origin",
        )
        refused = rig.client.patch(
            rig.path("settings"), headers=headers, json=setting("appearance.theme", "dark")
        )
        assert code(refused) == (403, "forbidden_origin")
    assert rig.settings.read().document.revision == 0


def test_a_query_an_unknown_operation_or_a_malformed_body_is_refused(rig: Rig) -> None:
    status = rig.client.get(rig.path("status") + "?detail=1", headers=rig.key())
    assert code(status) == (400, "invalid_input")
    for method, operation in (
        ("GET", "nope"),
        ("POST", "status"),
        ("PATCH", "routines"),
        ("GET", f"routines/{ident()}/run"),
        ("POST", f"routines/{ident()}/revise"),
        ("POST", "routines/run"),
    ):
        response = rig.client.request(method, rig.path(operation), headers=rig.key())
        assert code(response) == (404, "not_found")
    good = setting("appearance.theme", "dark")
    for content in (
        json.dumps({**good, "extra": 1}),
        json.dumps({key: good[key] for key in ("command_id", "expected_revision", "key")}),
        "not json",
        "[]",
        '{"key":"a","key":"b","command_id":"c","expected_revision":0,"value":1}',
    ):
        response = rig.client.patch(rig.path("settings"), headers=rig.key(), content=content)
        assert code(response) == (400, "invalid_input")
    huge = json.dumps({**good, "value": "x" * (128 << 10)})
    assert code(rig.client.patch(rig.path("settings"), headers=rig.key(), content=huge)) == (
        413,
        "too_large",
    )
    assert rig.settings.read().document.revision == 0


def test_status_and_settings_leave_out_the_sealed_connections(rig: Rig) -> None:
    rig.settings.patch(ident(), 0, {"chat.llm_connections": SENTINEL, "appearance.theme": "dark"})
    settings, status = rig.send("GET", "settings"), rig.send("GET", "status")
    for response in (settings, status):
        assert response.status_code == 200
        assert SENTINEL not in response.text
        assert "chat.llm_connections" not in response.text
    view = settings.json()
    assert view["values"] == {"appearance.theme": "dark"}
    assert view["effective"]["appearance.theme"] == "dark"
    assert set(view["keys"]) == set(KEYS) - {"chat.llm_connections"}
    assert set(view["effective"]) == set(view["keys"]) - {"decision.never_send"}
    assert view["revision"] == status.json()["settings_revision"] == 1


def test_chat_settings_and_status_show_never_send_counts_only(rig: Rig) -> None:
    entries = ["clients/acme-merger/", "private-archive/", "#pending-contract", "#both/"]
    stored = json.dumps(entries, separators=(",", ":"))
    rig.settings.patch(ident(), 0, {"decision.never_send": stored})
    for operation in ("settings", "status"):
        response = rig.send("GET", operation)
        assert response.status_code == 200
        assert all(entry not in response.text for entry in entries)
        assert response.json()["never_send"] == {"folders": 3, "tags": 2}
    assert rig.settings.read().effective["decision.never_send"] == stored


def test_an_unreadable_never_send_list_has_unknown_counts(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig.settings.patch(ident(), 0, {"appearance.theme": "dark"})
    row = rig.state.store.get_settings()
    assert row is not None
    row["document"] = json.dumps({"decision.never_send": "private-archive/"})
    monkeypatch.setattr(rig.state.store, "get_settings", lambda: row)
    for operation in ("settings", "status"):
        response = rig.send("GET", operation)
        assert response.status_code == 200 and "private-archive" not in response.text
        assert response.json()["never_send"] is None


def test_a_never_send_list_with_an_old_tag_stays_out_of_every_chat_answer(rig: Rig) -> None:
    """The window shows the saved entries of a list it can no longer use; a chat sees that the
    counts are unknown, and no entry, in an answer or a refusal."""
    entries = ["#work.team", "#1984", "clients/acme-merger/"]
    with sqlite_connection(rig.state.store) as connection:
        connection.execute(
            "INSERT INTO settings (scope,version,revision,document,updated_at) VALUES "
            "('app',?,1,?,'2026-01-01T00:00:00.000Z')",
            (SETTINGS_VERSION, json.dumps({"decision.never_send": json.dumps(entries)})),
        )
        connection.commit()
    stale = rig.send("PATCH", "settings", setting("appearance.theme", "dark", 0))
    refused = rig.send("PATCH", "settings", setting("decision.never_send", '["#1984"]', 1))
    held = rig.send("PATCH", "settings", setting("decision.never_send", "[]", 1))
    shown = [rig.send("GET", operation) for operation in ("settings", "status")]
    assert [answer.status_code for answer in (stale, refused, held, *shown)] == [
        409,
        400,
        202,
        200,
        200,
    ]
    for answer in (stale, refused, held, *shown):
        assert all(entry not in answer.text for entry in entries)
    for answer in shown:
        assert answer.json()["never_send"] is None


def test_a_credential_key_gets_403_and_stores_nothing(rig: Rig) -> None:
    for key in ("chat.llm_connections", "chat.api_key", "decision.token"):
        response = rig.send("PATCH", "settings", setting(key, SENTINEL))
        assert code(response) == (403, "secret_key")
    effective = rig.settings.read()
    assert (effective.document.revision, effective.document.values) == (0, {})
    assert rig.held() == []
    assert rig.journal() == []


def test_check_change_names_the_code_a_patch_refuses_with(rig: Rig) -> None:
    assert check_change("appearance.theme", "dark") is None
    assert check_change("appearance.theme", None) is None
    assert check_change("appearance.theme", 1) == "invalid_type"
    assert check_change("no.such_key", True) == "unknown_key"
    with pytest.raises(SettingsError) as refused:
        rig.settings.patch(ident(), 0, {"appearance.theme": "neon"})
    assert refused.value.fields == {"appearance.theme": check_change("appearance.theme", "neon")}
    for key, value, field in (
        ("appearance.theme", "neon", "not_allowed"),
        ("chat.default_mode", "bypassPermissions", "not_allowed"),
        ("no.such_key", True, "unknown_key"),
    ):
        response = rig.send("PATCH", "settings", setting(key, value))
        assert response.status_code == 400
        assert response.json()["error"] == {
            "code": "invalid_settings",
            "message": "Check the highlighted settings.",
            "fields": {key: field},
        }
    assert rig.settings.read().document.revision == 0
    assert rig.held() == []


def test_a_change_key_applies_at_once_and_journals_the_chat(rig: Rig) -> None:
    body = setting("appearance.theme", "dark")
    first = rig.send("PATCH", "settings", body)
    assert (first.status_code, first.json()) == (200, {"applied": True, "revision": 1})
    assert rig.settings.read().effective["appearance.theme"] == "dark"
    replay = rig.send("PATCH", "settings", body)
    assert (replay.status_code, replay.json()) == (200, {"applied": True, "revision": 1})
    [entry] = rig.send("GET", "status").json()["changes"]["recent"]
    assert entry == {
        "change_id": entry["change_id"],
        "session_id": SESSION,
        "operation": "settings.set",
        "target": "appearance.theme",
        "state": "applied",
    }
    assert rig.changes.seq == 1
    stale = rig.send("PATCH", "settings", setting("appearance.theme", "light"))
    assert code(stale) == (409, "stale_revision")
    assert rig.held() == []


def test_a_safety_key_waits_for_the_window_s_apply(rig: Rig) -> None:
    held = rig.send("PATCH", "settings", setting("chat.default_mode", "plan"))
    assert held.status_code == 202
    pending = held.json()["pending"]
    assert pending == {"change_id": pending["change_id"], "expires_in_s": 600}
    assert rig.settings.read().effective["chat.default_mode"] == "default"
    assert rig.settings.read().document.revision == 0
    [listed] = rig.held()
    assert listed == {
        "change_id": pending["change_id"],
        "session_id": SESSION,
        "kind": "setting",
        "summary": {"key": "chat.default_mode", "from": "default", "to": "plan", "reset": False},
        "expires_in_s": 600,
    }
    # The chat sees its hold by key only; the values are for the window's Apply card.
    assert rig.send("GET", "status").json()["changes"]["pending"] == [
        {
            "change_id": pending["change_id"],
            "kind": "setting",
            "key": "chat.default_mode",
            "expires_in_s": 600,
        }
    ]
    applied = rig.decide(pending["change_id"])
    assert (applied.status_code, applied.json()) == (
        200,
        {"state": "applied", "result": {"revision": 1}},
    )
    assert rig.settings.read().effective["chat.default_mode"] == "plan"
    assert rig.state.defaults.mode == "plan"
    assert [(entry["target"], entry["state"]) for entry in rig.journal()] == [
        ("chat.default_mode", "applied")
    ]
    assert rig.decide(pending["change_id"]).status_code == 409

    reset = rig.send("PATCH", "settings", setting("chat.default_mode", None, 1)).json()["pending"]
    [listed] = rig.held()
    assert listed["summary"] == {
        "key": "chat.default_mode",
        "from": "plan",
        "to": None,
        "reset": True,
    }
    assert rig.decide(reset["change_id"], "reject").json() == {"state": "rejected"}
    assert rig.settings.read().effective["chat.default_mode"] == "plan"


def test_an_identity_name_waits_for_apply(rig: Rig) -> None:
    held = rig.send("PATCH", "settings", setting("identity.display_name", "Taro"))
    assert held.status_code == 202
    assert rig.settings.read().document.revision == 0
    [listed] = rig.held()
    assert listed["summary"] == {
        "key": "identity.display_name",
        "from": "",
        "to": "Taro",
        "reset": False,
    }
    assert rig.decide(held.json()["pending"]["change_id"]).status_code == 200
    assert rig.settings.read().effective["identity.display_name"] == "Taro"


def test_a_held_setting_survives_unrelated_writes_but_not_a_change_to_its_own_key(
    rig: Rig,
) -> None:
    pending = rig.send("PATCH", "settings", setting("routines.paused", True)).json()["pending"]
    # Before Apply: the chat's own next change, then the window's pane layout save.
    assert rig.send("PATCH", "settings", setting("appearance.theme", "dark")).status_code == 200
    rig.settings.patch(ident(), 1, {"layout.panes": '{"v":1}'})
    applied = rig.decide(pending["change_id"])
    assert (applied.status_code, applied.json()) == (
        200,
        {"state": "applied", "result": {"revision": 3}},
    )
    assert rig.settings.read().effective["routines.paused"] is True
    held = rig.send("PATCH", "settings", setting("chat.default_mode", "plan", 3))
    rig.settings.patch(ident(), 3, {"chat.default_mode": "acceptEdits"})
    refused = rig.decide(held.json()["pending"]["change_id"])
    assert refused.status_code == 409
    assert refused.json()["error"] == {"code": "stale_revision", "message": CHANGED}
    assert rig.settings.read().effective["chat.default_mode"] == "acceptEdits"
    malformed = setting("routines.paused", True)
    for field, value in (("command_id", "not-a-uuid"), ("expected_revision", "1")):
        response = rig.send("PATCH", "settings", {**malformed, field: value})
        assert response.json()["error"]["fields"] == {field: "invalid_type"}
    assert rig.held() == []


def test_a_held_value_the_store_refuses_says_why(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    held = rig.send("PATCH", "settings", setting("decision.enabled", True)).json()["pending"]

    def refused(*_args: object) -> object:
        raise SettingsError("invalid_settings", fields={"decision.enabled": "account_folder_taken"})

    monkeypatch.setattr(rig.settings, "patch", refused)
    error = rig.decide(held["change_id"]).json()["error"]
    assert error["message"].startswith("This folder belongs to the default account")


def test_two_settings_held_at_one_revision_both_apply(rig: Rig) -> None:
    first = rig.send("PATCH", "settings", setting("decision.enabled", True)).json()["pending"]
    second = rig.send("PATCH", "settings", setting("decision.grant.check", "allowed")).json()
    assert rig.decide(first["change_id"]).json() == {"state": "applied", "result": {"revision": 1}}
    assert rig.decide(second["pending"]["change_id"]).json() == {
        "state": "applied",
        "result": {"revision": 2},
    }
    effective = rig.settings.read().effective
    assert (effective["decision.enabled"], effective["decision.grant.check"]) == (True, "allowed")
    assert [(entry["target"], entry["state"]) for entry in rig.journal()] == [
        ("decision.grant.check", "applied"),
        ("decision.enabled", "applied"),
    ]


def test_a_held_setting_s_card_carries_both_values_whole(rig: Rig) -> None:
    # The longest value a held key takes, changed at both ends: a window around the first
    # difference would hide the second.
    longest = KEYS["layout.panes"].max_len
    assert longest is not None
    stored = "a" * longest
    sent = "b" + "a" * (longest - 2) + "b"
    rig.settings.patch(ident(), 0, {"layout.panes": stored})
    held = rig.send("PATCH", "settings", setting("layout.panes", sent, 1))
    assert held.status_code == 202
    [listed] = rig.held()
    assert listed["summary"] == {"key": "layout.panes", "from": stored, "to": sent, "reset": False}
    assert rig.decide(held.json()["pending"]["change_id"]).status_code == 200
    assert rig.settings.read().effective["layout.panes"] == sent


def test_a_reset_s_card_carries_the_whole_value_it_discards(rig: Rig) -> None:
    folders = [f"private/client-{n:03d}-{'x' * 100}/" for n in range(32)]
    stored = json.dumps(folders, separators=(",", ":"))  # as the store keeps it
    rig.settings.patch(ident(), 0, {"decision.never_send": stored})
    assert len(stored) > 2000  # past where the card used to cut it
    held = rig.send("PATCH", "settings", setting("decision.never_send", None, 1))
    assert held.status_code == 202
    [listed] = rig.held()
    assert listed["summary"] == {
        "key": "decision.never_send",
        "from": stored,
        "to": None,
        "reset": True,
    }


def test_no_key_a_hold_can_name_outgrows_the_card() -> None:
    """`REVIEW_CHARS` refuses rather than cuts; today no held key's value can reach it."""
    for key in SAFETY_SETTINGS:
        assert (KEYS[key].max_len or 0) <= REVIEW_CHARS, key


def test_a_value_past_the_review_limit_is_refused_and_not_held(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(agent_api, "REVIEW_CHARS", 10)
    refused = rig.send("PATCH", "settings", setting("identity.display_name", "x" * 11))
    assert code(refused) == (422, "too_long_to_review")
    assert rig.held() == []
    shown = rig.send("PATCH", "settings", setting("identity.display_name", "x" * 10))
    assert shown.status_code == 202
    rig.decide(shown.json()["pending"]["change_id"], "reject")
    rig.settings.patch(ident(), 0, {"identity.display_name": "y" * 11})
    # The current value counts too: a reset would discard what the card could not show.
    for value in (None, "z"):
        refused = rig.send("PATCH", "settings", setting("identity.display_name", value, 1))
        assert code(refused) == (422, "too_long_to_review")
    assert rig.held() == []
    assert rig.settings.read().effective["identity.display_name"] == "y" * 11


def test_a_never_send_list_s_card_carries_both_lists_whole_as_stored(rig: Rig) -> None:
    # 32 never-send folders; the proposal keeps the first 20, swaps the last 12, and is
    # re-spaced: `to` is the list as the store will keep it.
    kept = [f"private/client-{n:03d}-{'x' * 100}/" for n in range(32)]
    swapped = [f"archive/old-{n:03d}-{'y' * 100}/" for n in range(12)]
    stored = json.dumps(kept, separators=(",", ":"))
    proposed = json.dumps(kept[:20] + swapped, separators=(",", ":"))
    rig.settings.patch(ident(), 0, {"decision.never_send": stored})
    held = rig.send(
        "PATCH", "settings", setting("decision.never_send", json.dumps(kept[:20] + swapped), 1)
    )
    [listed] = rig.held()
    assert listed["summary"] == {
        "key": "decision.never_send",
        "from": stored,
        "to": proposed,
        "reset": False,
    }
    assert rig.decide(held.json()["pending"]["change_id"]).status_code == 200
    assert rig.settings.read().effective["decision.never_send"] == proposed


def test_apply_retries_once_when_a_write_lands_between_its_read_and_its_patch(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    snapshot = rig.settings.import_snapshot
    races: list[dict[str, object]] = []  # each read lets the next of these land right after it

    def racing_snapshot() -> SettingsDocument:
        document = snapshot()
        if races:
            rig.settings.patch(ident(), document.revision, races.pop(0))
        return document

    monkeypatch.setattr(rig.settings, "import_snapshot", racing_snapshot)
    races.append({"layout.panes": "1"})
    pending = rig.send("PATCH", "settings", setting("routines.paused", True)).json()["pending"]
    applied = rig.decide(pending["change_id"])
    assert (applied.status_code, applied.json()) == (
        200,
        {"state": "applied", "result": {"revision": 2}},
    )
    races.extend([{"layout.panes": "2"}, {"layout.panes": "3"}])
    pending = rig.send("PATCH", "settings", setting("chat.default_mode", "plan")).json()["pending"]
    assert code(rig.decide(pending["change_id"])) == (409, "stale_revision")
    races.append({"chat.default_mode": "acceptEdits"})
    pending = rig.send("PATCH", "settings", setting("chat.default_mode", "plan")).json()["pending"]
    refused = rig.decide(pending["change_id"])
    assert refused.json()["error"] == {"code": "stale_revision", "message": CHANGED}
    assert races == []
    assert rig.settings.read().effective["chat.default_mode"] == "acceptEdits"


def test_status_names_the_chat_and_what_its_commands_can_target(rig: Rig) -> None:
    routine_id = rig.routines.create(
        ident(), _document_raw(profile_id=rig.profile_id, workspace_id=rig.workspace_id)
    )[0]["routine_id"]
    response = rig.send("GET", "status")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    assert response.json() == {
        "chat": {"session_id": SESSION},
        "app": {"version": VERSION, "starter_version": starter.STARTER_VERSION},
        "code_work": (
            "Code changes go in a worktree: with the viki-agent command, whose path is in "
            "VIKI_AGENT_CLI, run worktree new --project <project> --name <name>, then work in "
            "the folder it prints. project list names the projects."
        ),
        "settings_revision": 0,
        "never_send": {"folders": 0, "tags": 0},
        "workspaces": [
            {
                "workspace_id": rig.workspace_id,
                "name": "synthetic",
                "policy": "ordinary",
                "active": True,
                "starter": None,
            }
        ],
        "profiles": [
            {"profile_id": rig.profile_id, "name": "Review helper", "current_revision": 1}
        ],
        "routines": [
            {
                "routine_id": routine_id,
                "name": "Daily brief",
                "state": "draft",
                "current_revision": 1,
                "state_revision": 1,
                "running": False,
            }
        ],
        "bots": [],
        "changes": {"pending": [], "recent": []},
    }


def test_a_bot_is_created_and_journaled(rig: Rig) -> None:
    body = {
        "bot_id": ident(),
        "profile_id": rig.profile_id,
        "expected_profile_revision": 1,
        "workspace_id": rig.workspace_id,
    }
    view = {key: body[key] for key in ("bot_id", "profile_id", "workspace_id")}
    created = rig.send("POST", "bots", body)
    assert (created.status_code, created.json()) == (201, {"bot": view})
    replay = rig.send("POST", "bots", body)
    assert (replay.status_code, replay.json()) == (200, {"bot": view})
    assert rig.send("GET", "status").json()["bots"] == [{**view, "name": "Review helper"}]
    assert [(entry["operation"], entry["target"]) for entry in rig.journal()] == [
        ("bots.create", body["bot_id"])
    ]
    assert code(rig.send("POST", "bots", {**body, "bot_id": ident()})) == (409, "conflict")
    [notice] = rig.client.get("/api/v2/agent-changes", headers=WINDOW).json()["notices"]
    assert notice["kind"] == "bot_added" and notice["session_id"] == SESSION
    assert notice["summary"] == {**view, "name": "Review helper"}


def test_saved_proof_command_keeps_new_bots_in_the_window(rig: Rig) -> None:
    assert rig.bots is not None
    folder_id, bot_id = ident(), ident()
    policy = {"command": ["test-project"], "timeout_s": 30, "workflows": False}
    rig.settings.patch(ident(), 0, {"bots.proof_commands": json.dumps({folder_id: policy})})
    body = {
        "bot_id": bot_id,
        "profile_id": rig.profile_id,
        "expected_profile_revision": 1,
        "workspace_id": rig.workspace_id,
    }
    refused = rig.send("POST", "bots", body)
    assert code(refused) == (403, "bot_creation_in_window")
    assert "proof command" in refused.json()["error"]["message"]
    assert folder_id not in refused.text
    assert rig.bots.list() == []
    assert rig.journal() == []
    # The owner can still use New Bot. Replaying the exact pair adds nothing.
    bot, replayed = rig.bots.create(bot_id, rig.profile_id, 1, rig.workspace_id)
    assert not replayed and bot["bot_id"] == bot_id
    assert rig.send("POST", "bots", body).status_code == 200
    assert rig.journal() == []


@pytest.mark.parametrize(("version", "document"), [(2, "{}"), (1, "not json")])
def test_read_only_settings_need_recovery_before_creating_a_bot(
    rig: Rig, version: int, document: str
) -> None:
    assert rig.bots is not None
    with rig.state.store._connection(write=True) as db:
        db.execute(
            "INSERT INTO settings (scope,version,revision,document,updated_at) "
            "VALUES ('app',?,?,?,?)",
            (version, 1, document, "2026-01-01T00:00:00.000Z"),
        )
    bot_id = ident()
    refused = rig.send(
        "POST",
        "bots",
        {
            "bot_id": bot_id,
            "profile_id": rig.profile_id,
            "expected_profile_revision": 1,
            "workspace_id": rig.workspace_id,
        },
    )
    assert code(refused) == (403, "bot_creation_in_window")
    assert "recovery instructions in Settings first" in refused.json()["error"]["message"]
    assert rig.bots.list() == []
    if version == 1:
        with pytest.raises(BotError) as failed:
            rig.bots.create(bot_id, rig.profile_id, 1, rig.workspace_id)
        assert failed.value.code == "settings_unavailable"
    else:  # the window's own creation changes nothing in a newer version's settings
        rig.bots.create(bot_id, rig.profile_id, 1, rig.workspace_id)
    assert rig.journal() == []


def test_a_bot_for_a_profile_that_runs_routines_waits_and_nothing_is_made(rig: Rig) -> None:
    """A Bot would turn the profile's routines, the owner's enabled ones too, into Bot runs. A
    routine in another workspace counts: the check is the profile's, not the pair's."""
    assert rig.bots is not None
    [routine, _created] = rig.routines.create(
        ident(), _document_raw(profile_id=rig.profile_id, workspace_id=ident())
    )
    body = {
        "bot_id": ident(),
        "profile_id": rig.profile_id,
        "expected_profile_revision": 1,
        "workspace_id": rig.workspace_id,
    }
    assert rig.send("POST", "bots", body).status_code == 202
    assert rig.bots.list() == []
    [hold] = rig.held()
    assert (hold["kind"], hold["summary"]["action"]) == ("manage", "bot_create")
    # An archived routine no longer runs, so it no longer counts.
    rig.routines.archive(routine["routine_id"], ident(), routine["state_revision"])
    assert rig.send("POST", "bots", body).status_code == 201


def test_a_bot_for_a_profile_with_mcp_servers_waits_and_nothing_is_made(rig: Rig) -> None:
    assert rig.bots is not None
    with_mcp = ident()
    rig.profiles.create(with_mcp, ident(), with_server())
    body = {
        "bot_id": ident(),
        "profile_id": with_mcp,
        "expected_profile_revision": 1,
        "workspace_id": rig.workspace_id,
    }
    assert rig.send("POST", "bots", body).status_code == 202
    assert rig.bots.list() == []
    assert [entry["state"] for entry in rig.journal()] == ["pending"]


def test_a_bot_for_a_profile_pinned_to_a_mode_that_skips_asking_waits(rig: Rig) -> None:
    """`acceptEdits` and `auto` skip asking, so a Bot on either is the owner's to approve."""
    assert rig.bots is not None
    pinned = ident()
    widened = document()
    widened["runtime"]["permission_mode"] = "auto"
    rig.profiles.create(pinned, ident(), widened)
    body = {
        "bot_id": ident(),
        "profile_id": pinned,
        "expected_profile_revision": 1,
        "workspace_id": rig.workspace_id,
    }
    assert rig.send("POST", "bots", body).status_code == 202
    assert rig.bots.list() == []
    assert [entry["state"] for entry in rig.journal()] == ["pending"]


@pytest.mark.parametrize("profile_id", ["x", 7, None, "z" * 36])
def test_a_bot_for_a_malformed_profile_id_stays_invalid_input(rig: Rig, profile_id: object) -> None:
    """Refused before anything is held, as `bots.create` refuses it."""
    assert rig.bots is not None
    body = {
        "bot_id": ident(),
        "profile_id": profile_id,
        "expected_profile_revision": 1,
        "workspace_id": rig.workspace_id,
    }
    assert code(rig.send("POST", "bots", body)) == (400, "invalid_input")
    assert rig.bots.list() == []
    assert rig.journal() == []


def test_without_bots_creating_one_gets_503(tmp_path: Path) -> None:
    rig = Rig(tmp_path, bots=False)
    body = {
        "bot_id": ident(),
        "profile_id": rig.profile_id,
        "expected_profile_revision": 1,
        "workspace_id": rig.workspace_id,
    }
    with rig.client:
        assert code(rig.send("POST", "bots", body)) == (503, "unavailable")
        assert rig.send("GET", "status").json()["bots"] == []
    assert rig.journal() == []


class StubBotFiles:
    """`bot_files` as the app wires it: the Bot id and a `cancelled` that stays false for an
    agent read (no client to leave)."""

    def __init__(self) -> None:
        self.calls: list[tuple[str, bool]] = []
        self.error: Exception | None = None

    def __call__(self, bot_id: str, cancelled: Callable[[], bool]) -> dict[str, Any]:
        self.calls.append((bot_id, cancelled()))
        if self.error is not None:
            raise self.error
        return {
            "bot_id": bot_id,
            "files": [],
            "state": "ready",
            "reason": "",
            "scanned": 0,
            "total": 1,
        }


def test_a_bot_s_written_files_are_read_and_nothing_is_journaled(tmp_path: Path) -> None:
    stub = StubBotFiles()
    rig = Rig(tmp_path, bot_files=stub)
    bot_id = ident()
    with rig.client:
        response = rig.send("GET", f"bots/{bot_id}/files")
        assert response.status_code == 200
        assert response.json() == {
            "bot_id": bot_id,
            "files": [],
            "state": "ready",
            "reason": "",
            "scanned": 0,
            "total": 1,
        }
        assert response.headers["cache-control"] == "no-store"
    assert stub.calls == [(bot_id, False)]
    assert rig.held() == [] and rig.journal() == []


@pytest.mark.parametrize(
    "target", ["not-a-uuid", "A" * 8 + "-" + "1" * 4 + "-4111-8111-" + "1" * 12]
)
def test_a_bot_files_read_takes_only_a_canonical_id(tmp_path: Path, target: str) -> None:
    stub = StubBotFiles()
    rig = Rig(tmp_path, bot_files=stub)
    with rig.client:
        assert code(rig.send("GET", f"bots/{target}/files")) == (400, "invalid_input")
    assert stub.calls == []


@pytest.mark.parametrize(
    ("raised", "status"), [("not_found", 404), ("workspace_restart_required", 409)]
)
def test_a_bot_files_refusal_keeps_the_window_route_s_code(
    tmp_path: Path, raised: str, status: int
) -> None:
    stub = StubBotFiles()
    stub.error = BotError(raised)
    rig = Rig(tmp_path, bot_files=stub)
    with rig.client:
        assert code(rig.send("GET", f"bots/{ident()}/files")) == (status, raised)


def test_without_bot_files_the_operation_gets_503(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    with rig.client:
        assert code(rig.send("GET", f"bots/{ident()}/files")) == (503, "unavailable")
        assert code(rig.send("POST", f"bots/{ident()}/files", {})) == (404, "not_found")


def test_dictation_reads_the_in_app_install_and_changes_nothing(rig: Rig) -> None:
    assert rig.dictation is not None
    response = rig.send("GET", "dictation")
    assert (response.status_code, response.json()) == (200, {"setup": rig.dictation.status_view})
    assert response.headers["cache-control"] == "no-store"
    assert (rig.dictation.installed, rig.dictation.cancelled) == ([], 0)
    assert rig.journal() == []


def test_a_dictation_install_takes_only_an_in_app_model_id(rig: Rig) -> None:
    """`large-v3-turbo-q5_0` is a real catalog model (`voice_models.MODELS`) the app does not
    install; a value that is not a string never reaches the setup either."""
    assert rig.dictation is not None
    for body in (
        {"model": "large-v3-turbo-q5_0"},
        {"model": "SMALL-Q8_0"},
        {"model": ""},
        {"model": 1},
        {"model": None},
        {"model": ["small-q8_0"]},
        {"model": "small-q8_0", "extra": 1},
        {},
    ):
        assert code(rig.send("POST", "dictation/install", body)) == (400, "invalid_input"), body
    assert rig.dictation.installed == []
    assert rig.journal() == []


def test_a_dictation_install_while_one_runs_gets_409_and_journals_nothing(rig: Rig) -> None:
    assert rig.dictation is not None
    rig.dictation.refusal = PackRefused("dictation_busy")
    refused = rig.send("POST", "dictation/install", {"model": "small-q8_0"})
    assert code(refused) == (409, "dictation_busy")
    assert refused.json()["error"]["message"] == (
        "Dictation files are being installed. Check `viki-agent dictation status --json` and try "
        "again when it finishes."
    )
    assert rig.journal() == []


def test_a_dictation_install_and_cancel_apply_at_once_and_are_journaled(rig: Rig) -> None:
    assert rig.dictation is not None
    view = {"setup": rig.dictation.status_view}
    installed = rig.send("POST", "dictation/install", {"model": "large-v3-turbo-q8_0"})
    assert (installed.status_code, installed.json()) == (200, view)
    assert rig.dictation.installed == ["large-v3-turbo-q8_0"]
    assert [(entry["operation"], entry["target"], entry["state"]) for entry in rig.journal()] == [
        ("dictation.install", "large-v3-turbo-q8_0", "applied")
    ]
    cancelled = rig.send("POST", "dictation/cancel")
    assert (cancelled.status_code, cancelled.json()) == (200, view)
    assert rig.dictation.cancelled == 1
    assert [(entry["operation"], entry["target"]) for entry in rig.journal()] == [
        ("dictation.cancel", ""),
        ("dictation.install", "large-v3-turbo-q8_0"),
    ]
    assert rig.held() == []


def test_without_dictation_setup_every_dictation_operation_gets_503(tmp_path: Path) -> None:
    rig = Rig(tmp_path, dictation=False)
    with rig.client:
        for method, operation, body in (
            ("GET", "dictation", None),
            ("POST", "dictation/install", {"model": "small-q8_0"}),
            ("POST", "dictation/cancel", None),
        ):
            response = rig.send(method, operation, body)
            assert code(response) == (503, "unavailable")
            assert response.json()["error"]["message"] == "Dictation setup isn't available."
    assert rig.journal() == []


STORAGE_REPLY: dict[str, Any] = {
    "measured_at": None,
    "measuring": True,
    "work_home": {
        "bytes": None,
        "complete": False,
        "free_bytes": 1000,
        "floor_bytes": 500,
        "budget_bytes": None,
        "over_budget": False,
    },
    "session_temp": {"bytes": None, "folders": 0},
    "worktrees": [],
}


def test_storage_reads_the_reply_the_app_gives_and_changes_nothing(tmp_path: Path) -> None:
    calls: list[str] = []

    async def reply() -> dict[str, Any]:
        calls.append("read")
        return STORAGE_REPLY

    rig = Rig(tmp_path, storage=reply)
    with rig.client:
        response = rig.send("GET", "storage")
        assert (response.status_code, response.json()) == (200, STORAGE_REPLY)
        assert code(rig.send("POST", "storage")) == (404, "not_found")
    assert calls == ["read"]
    assert rig.journal() == [] and rig.held() == []


def test_without_a_storage_reader_the_operation_gets_503(rig: Rig) -> None:
    response = rig.send("GET", "storage")
    assert code(response) == (503, "unavailable")
    assert response.json()["error"]["message"] == "Storage isn't available."


def test_a_restore_below_the_floor_is_507_before_any_restore(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from tests.app.test_agent_api_projects import tree
    from tests.app.test_agent_api_worktrees import post, trusted_rig
    from viki_agent.code.projects import ProjectError, ProjectService

    asked: list[Path] = []

    def short(_service: ProjectService, path: Path) -> None:
        asked.append(path)
        raise ProjectError("low_disk")

    monkeypatch.setattr(ProjectService, "require_space", short)
    rig, fake, workspace_id, _work = trusted_rig(tmp_path)
    plain = tree("plain", workspace_id, owner=SESSION, state="removed")
    adopted = tree("adopted", workspace_id, origin="adopted", state="removed")
    fake.rows = [plain, adopted]
    for found in (plain, adopted):
        response = post(rig, f"worktrees/{found.worktree_id}/restore")
        assert code(response) == (507, "low_disk")
        assert response.json()["error"]["message"] == agent_api._TREE_MESSAGES["low_disk"]
    assert asked == [Path(plain.path), Path(adopted.path)]
    assert fake.calls_of("restore") == [] and rig.held() == [] and rig.journal() == []


def test_an_adopted_restore_held_then_applied_below_the_floor_is_refused_not_restored(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from tests.app.test_agent_api_projects import tree
    from tests.app.test_agent_api_worktrees import post, trusted_rig
    from viki_agent.code.projects import ProjectError, ProjectService

    rig, fake, workspace_id, _work = trusted_rig(tmp_path)
    adopted = tree("adopted", workspace_id, origin="adopted", state="removed")
    fake.rows = [adopted]
    change_id = post(rig, f"worktrees/{adopted.worktree_id}/restore").json()["pending"]["change_id"]

    def short(_service: ProjectService, _path: Path) -> None:
        raise ProjectError("low_disk")

    monkeypatch.setattr(ProjectService, "require_space", short)
    assert code(rig.decide(change_id)) == (507, "low_disk")
    assert fake.calls_of("restore") == []


ISSUE = Issue(
    7, "Crash", ("bug",), "octocat", "2026-11-20T10:00:00Z", "https://github.com/o/r/issues/7"
)


class FakeIssues:
    """Stands in for `IssueReader`: records each call and answers one issue, or raises."""

    def __init__(self, raises: Exception | None = None) -> None:
        self.calls: list[tuple[Any, ...]] = []
        self.raises = raises

    def open_issues(self, workspace_id: str, worktree_id: str | None) -> tuple[Issue, ...]:
        self.calls.append(("list", workspace_id, worktree_id))
        if self.raises is not None:
            raise self.raises
        return (ISSUE,)

    def issue(self, workspace_id: str, worktree_id: str | None, number: int) -> IssueDetail:
        self.calls.append(("view", workspace_id, worktree_id, number))
        if self.raises is not None:
            raise self.raises
        fields = {key: getattr(ISSUE, key) for key in ISSUE.__dataclass_fields__}
        return IssueDetail(
            **{**fields, "number": number}, state="OPEN", body="b", body_truncated=False
        )


def test_issue_operations_read_the_folder_s_issues_and_change_nothing(tmp_path: Path) -> None:
    fake = FakeIssues()
    rig = Rig(tmp_path, issues=fake)
    folder = ident()
    with rig.client:
        listed = rig.send("GET", f"issues/{folder}")
        viewed = rig.send("GET", f"issues/{folder}/7")
    issue = {
        "number": 7,
        "title": "Crash",
        "labels": ["bug"],
        "author": "octocat",
        "updated_at": "2026-11-20T10:00:00Z",
        "url": "https://github.com/o/r/issues/7",
    }
    assert (listed.status_code, listed.json()) == (200, {"issues": [issue]})
    assert (viewed.status_code, viewed.json()) == (
        200,
        {"issue": {**issue, "state": "OPEN", "body": "b", "body_truncated": False}},
    )
    assert listed.headers["cache-control"] == "no-store"
    # The folder itself, never a worktree, and no search.
    assert fake.calls == [("list", folder, None), ("view", folder, None, 7)]
    assert rig.journal() == [] and rig.held() == []


def test_an_issue_operation_takes_only_a_canonical_id_and_a_plain_number(tmp_path: Path) -> None:
    fake = FakeIssues()
    rig = Rig(tmp_path, issues=fake)
    folder = ident()
    with rig.client:
        for operation in (
            "issues/not-an-id",
            f"issues/{folder.upper()}",
            f"issues/{folder}/0",
            f"issues/{folder}/-1",
            f"issues/{folder}/07x",
            f"issues/{folder}/2147483648",
            f"issues/{folder}/99999999999",
            f"issues/{folder}/%C2%B2",
            f"issues/{folder}/%D9%A3",
            f"issues/{folder}/007",
            f"issues/{folder}/",
        ):
            assert code(rig.send("GET", operation)) == (400, "invalid_input"), operation
        assert code(rig.send("GET", "issues")) == (404, "not_found")
        assert code(rig.send("GET", f"issues/{folder}/7/comments")) == (404, "not_found")
        assert code(rig.send("POST", f"issues/{folder}")) == (404, "not_found")
        query = rig.client.get(rig.path(f"issues/{folder}") + "?q=x", headers=rig.key())
        assert code(query) == (400, "invalid_input")
    assert fake.calls == []


@pytest.mark.parametrize(
    ("raised", "status"),
    [
        ("gh_missing", 409),
        ("gh_signed_out", 409),
        ("not_github", 409),
        ("trust_required", 409),
        ("unknown_workspace", 404),
        ("overloaded", 429),
        ("gh_failed", 503),
        ("gh_timeout", 503),
        ("gh_invalid_output", 503),
    ],
)
def test_an_issue_refusal_keeps_the_window_route_s_code_and_message(
    tmp_path: Path, raised: str, status: int
) -> None:
    rig = Rig(tmp_path, issues=FakeIssues(CodeError(raised)))
    with rig.client:
        response = rig.send("GET", f"issues/{ident()}/3")
    assert code(response) == (status, raised)
    assert response.json()["error"]["message"] == issues_api.MESSAGES[raised]


def test_without_code_folders_an_issue_operation_gets_503(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    with rig.client:
        response = rig.send("GET", f"issues/{ident()}")
    assert code(response) == (503, "unavailable")
    assert response.json()["error"]["message"] == "Projects aren't available."


PULL = Pull(
    7,
    "Fix",
    "https://github.com/o/r/pull/7",
    "OPEN",
    False,
    None,
    "main",
    "b" * 40,
    "2026-11-20T10:00:00Z",
    (Check("build", "check_run", "COMPLETED", "FAILURE", None),),
    "MERGEABLE",
    "CLEAN",
    "main",
)


class FakePulls:
    """Stands in for `PullReader`: records each call and answers one pull request, or raises."""

    def __init__(self, raises: Exception | None = None) -> None:
        self.calls: list[tuple[Any, ...]] = []
        self.raises = raises

    def pull(self, workspace_id: str, worktree_id: str | None, *, comments: bool) -> PullStatus:
        self.calls.append((workspace_id, worktree_id, comments))
        if self.raises is not None:
            raise self.raises
        line = LineComment("a.py", 3, "reviewer", "Rename.", None, PULL.url + "#discussion_r1")
        read = Comments((), (), (line,), cut=True) if comments else None
        return PullStatus(PULL, (9,), True, read)


def test_pull_operations_read_the_folder_s_pull_request_and_change_nothing(
    tmp_path: Path,
) -> None:
    fake = FakePulls()
    rig = Rig(tmp_path, pulls=fake)
    folder = ident()
    with rig.client:
        status = rig.send("GET", f"pull/{folder}")
        talked = rig.send("GET", f"pull/{folder}/comments")
    pull = {
        "number": 7,
        "title": "Fix",
        "url": "https://github.com/o/r/pull/7",
        "state": "OPEN",
        "is_draft": False,
        "review_decision": None,
        "head_ref_name": "main",
        "head_ref_oid": "b" * 40,
        "updated_at": "2026-11-20T10:00:00Z",
        "checks": [
            {
                "name": "build",
                "kind": "check_run",
                "status": "COMPLETED",
                "conclusion": "FAILURE",
                "link": None,
            }
        ],
        "mergeable": "MERGEABLE",
        "merge_state": "CLEAN",
        "base_ref_name": "main",
    }
    assert (status.status_code, status.json()) == (
        200,
        {"pull": pull, "others": [9], "head_matches": True},
    )
    assert (talked.status_code, talked.json()) == (
        200,
        {
            "pull": pull,
            "others": [9],
            "head_matches": True,
            "reviews": [],
            "comments": [],
            "line_comments": [
                {
                    "path": "a.py",
                    "line": 3,
                    "author": "reviewer",
                    "body": "Rename.",
                    "created_at": None,
                    "url": "https://github.com/o/r/pull/7#discussion_r1",
                }
            ],
            "cut": True,
        },
    )
    assert status.headers["cache-control"] == "no-store"
    # The folder itself, never a worktree.
    assert fake.calls == [(folder, None, False), (folder, None, True)]
    assert rig.journal() == [] and rig.held() == []


def test_a_pull_operation_takes_only_a_canonical_id(tmp_path: Path) -> None:
    fake = FakePulls()
    rig = Rig(tmp_path, pulls=fake)
    folder = ident()
    with rig.client:
        for operation in ("pull/not-an-id", f"pull/{folder.upper()}", "pull/"):
            assert code(rig.send("GET", operation)) == (400, "invalid_input"), operation
        assert code(rig.send("GET", "pull")) == (404, "not_found")
        assert code(rig.send("GET", f"pull/{folder}/reviews")) == (404, "not_found")
        assert code(rig.send("GET", f"pull/{folder}/comments/1")) == (404, "not_found")
        assert code(rig.send("POST", f"pull/{folder}")) == (404, "not_found")
        query = rig.client.get(rig.path(f"pull/{folder}") + "?comments=1", headers=rig.key())
        assert code(query) == (400, "invalid_input")
    assert fake.calls == []


@pytest.mark.parametrize(
    ("raised", "status"),
    [
        ("gh_missing", 409),
        ("gh_signed_out", 409),
        ("not_github", 409),
        ("trust_required", 409),
        ("unknown_workspace", 404),
        ("overloaded", 429),
        ("gh_failed", 503),
        ("gh_timeout", 503),
        ("gh_invalid_output", 503),
    ],
)
def test_a_pull_refusal_keeps_the_window_route_s_code_and_message(
    tmp_path: Path, raised: str, status: int
) -> None:
    rig = Rig(tmp_path, pulls=FakePulls(CodeError(raised)))
    with rig.client:
        response = rig.send("GET", f"pull/{ident()}/comments")
    assert code(response) == (status, raised)
    assert response.json()["error"]["message"] == pulls_api.MESSAGES[raised]


def test_without_code_folders_a_pull_operation_gets_503(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    with rig.client:
        response = rig.send("GET", f"pull/{ident()}")
    assert code(response) == (503, "unavailable")
    assert response.json()["error"]["message"] == "Projects aren't available."


def test_no_log_record_holds_the_key(tmp_path: Path, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    rig = Rig(tmp_path, bots=False)
    token = rig.grant.token
    with rig.client:
        rig.send("GET", "status")
        rig.send("GET", "settings")
        rig.send("PATCH", "settings", setting("appearance.theme", "dark"))
        rig.send("PATCH", "settings", setting("decision.enabled", True, 1))
        rig.send("PATCH", "settings", setting("chat.llm_connections", token))
        bot = {
            "bot_id": ident(),
            "profile_id": rig.profile_id,
            "expected_profile_revision": 1,
            "workspace_id": rig.workspace_id,
        }
        rig.send("POST", "bots", bot)
        rig.client.get(rig.path("status"), headers={"authorization": f"Bearer {token}x"})
    assert "agent operation refused: unavailable" in caplog.text
    assert token not in caplog.text
    assert all(token not in repr(record.args) for record in caplog.records)


async def test_a_fifth_operation_in_flight_gets_429(tmp_path: Path) -> None:
    rig = Rig(tmp_path)
    gate = rig.runner.gate = asyncio.Event()
    transport = httpx.ASGITransport(app=rig.app)
    async with httpx.AsyncClient(transport=transport, base_url=BASE) as client:
        document = _document_raw(profile_id=rig.profile_id, workspace_id=rig.workspace_id)
        added = await client.post(
            rig.path("routines"),
            headers=rig.key(),
            json={"command_id": ident(), "document": document},
        )
        routine_id = added.json()["routine"]["routine_id"]

        async def run() -> httpx.Response:
            body = {"command_id": ident(), "expected_revision": 1}
            return await client.post(
                rig.path(f"routines/{routine_id}/run"), headers=rig.key(), json=body
            )

        running = [asyncio.create_task(run()) for _ in range(4)]
        async with asyncio.timeout(HANG_GUARD_S):
            while len(rig.runner.calls) < 4:
                await asyncio.sleep(0)
        assert code(await client.get(rig.path("status"), headers=rig.key())) == (
            429,
            "overloaded",
        )
        gate.set()
        assert [response.status_code for response in await asyncio.gather(*running)] == [202] * 4
        assert (await client.get(rig.path("status"), headers=rig.key())).status_code == 200


def test_status_shows_a_fresh_starter_vault_as_current(rig: Rig) -> None:
    assert rig.bootstrap is not None
    workspace, _created, _files = rig.bootstrap.create(
        ident(), "Starter Vault", None, None, "en", True, template="viki"
    )
    response = rig.send("GET", "status")
    assert response.json()["app"]["starter_version"] == starter.STARTER_VERSION
    entry = workspace_entry(response, workspace.workspace_id)
    assert entry["starter"] == {
        "state": "current",
        "from_version": starter.STARTER_VERSION,
        "to_version": starter.STARTER_VERSION,
        "notify": False,
        "counts": {},
    }


@pytest.mark.parametrize("manifest", [None, "{invalid"])
def test_status_reports_the_app_starter_without_a_valid_manifest(
    rig: Rig, tmp_path: Path, manifest: str | None
) -> None:
    if manifest is not None:
        path = tmp_path / "vault" / ".viki" / "vault.json"
        path.parent.mkdir()
        path.write_text(manifest, encoding="utf-8")
    response = rig.send("GET", "status")
    assert response.json()["app"]["starter_version"] == starter.STARTER_VERSION
    assert workspace_entry(response, rig.workspace_id)["starter"] is None


def test_status_without_a_bootstrap_shows_only_the_app_starter(tmp_path: Path) -> None:
    rig = Rig(tmp_path, bootstrap=False)
    with rig.client:
        assert rig.bootstrap is None
        response = rig.send("GET", "status")
        assert response.json()["app"]["starter_version"] == starter.STARTER_VERSION
        assert workspace_entry(response, rig.workspace_id)["starter"] is None


def test_a_starter_plan_s_files_diffs_text_and_proposal_never_reach_status(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert rig.bootstrap is not None
    fake_plan = {
        "state": "available",
        "from_version": 1,
        "to_version": starter.STARTER_VERSION,
        "notify": True,
        "items": [
            {"path": "AGENTS.md", "action": "merge", "diff": SENTINEL, "text": None},
            {"path": "Welcome.md", "action": "manual", "diff": None, "text": SENTINEL},
            {"path": "_templates/area.md", "action": "add", "diff": None, "text": SENTINEL},
        ],
        "agents": {"proposal": SENTINEL, "sha256": "f" * 64},
    }
    monkeypatch.setattr(rig.bootstrap, "starter_plan", lambda _workspace_id: fake_plan)
    response = rig.send("GET", "status")
    assert response.status_code == 200
    assert SENTINEL not in response.text
    for key in ('"items"', '"diff"', '"text"', '"agents"'):
        assert key not in response.text
    assert workspace_entry(response, rig.workspace_id)["starter"] == {
        "state": "available",
        "from_version": 1,
        "to_version": starter.STARTER_VERSION,
        "notify": True,
        "counts": {"add": 1, "manual": 1, "merge": 1},
    }


def test_a_starter_plan_that_raises_oserror_gives_none_and_status_still_answers(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert rig.bootstrap is not None

    def boom(_workspace_id: str) -> dict[str, object]:
        raise OSError()

    monkeypatch.setattr(rig.bootstrap, "starter_plan", boom)
    response = rig.send("GET", "status")
    assert response.status_code == 200
    assert workspace_entry(response, rig.workspace_id)["starter"] is None


class FakeProjectPulls:
    """Stands in for `PullReader.project`: records each call and answers fixed rows, or raises."""

    def __init__(self, rows: tuple[ProjectRow, ...] = (), raises: Exception | None = None) -> None:
        self.rows = rows
        self.raises = raises
        self.calls: list[str] = []

    def project(self, workspace_id: str) -> tuple[ProjectRow, ...]:
        self.calls.append(workspace_id)
        if self.raises is not None:
            raise self.raises
        return self.rows


def project_pulls_rig(tmp_path: Path, reader: object | None) -> tuple[Rig, str, Any]:
    """A rig with one real project (`Demo App`, slug `demo-app`), a stand-in worktree service and
    `reader` as the pull request reader; the project's id and the worktree service come with it."""
    from tests.app.test_agent_api_projects import FakeWorktrees, _Lazy

    trees = FakeWorktrees()
    holder: dict[str, ProjectService] = {}
    rig = Rig(tmp_path, projects=_Lazy(holder), worktrees=trees, pulls=reader)
    root = tmp_path / "Demo App"
    root.mkdir()
    workspace, _ = rig.workspaces.register_existing(ident(), str(root), kind="code")
    holder["service"] = ProjectService(
        rig.state.store, rig.workspaces, configured=lambda: str(tmp_path / "work")
    )
    return rig, workspace.workspace_id, trees


def test_project_pulls_reads_every_row_but_a_bot_copy_and_changes_nothing(tmp_path: Path) -> None:
    from tests.app.test_agent_api_projects import OTHER, tree

    mine, bot = ident(), ident()
    rows = (
        ProjectRow(mine, PullStatus(PULL, (), True, None), None),
        ProjectRow(bot, PullStatus(None, (), False, None), None),
        ProjectRow("c" * 8, None, "not_listed"),
    )
    reader = FakeProjectPulls(rows)
    rig, workspace_id, trees = project_pulls_rig(tmp_path, reader)
    views = [tree("mine", workspace_id), tree("bot-copy", workspace_id, origin="bot", owner=OTHER)]
    views[0] = replace(views[0], worktree_id=mine)
    views[1] = replace(views[1], worktree_id=bot)
    trees.rows = views
    with rig.client:
        response = rig.send("GET", "projects/demo-app/pulls")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
    body = response.json()
    assert body["workspace_id"] == workspace_id
    # The window's own shape, minus a Bot's copy's row; a row that is not a listed worktree's
    # stays out as well.
    shaped = {"worktree_id": mine, **pulls_api.answer(PullStatus(PULL, (), True, None))}
    assert body["worktrees"] == [json.loads(json.dumps(shaped))]
    assert body["worktrees"][0]["pull"]["merge_state"] == "CLEAN"
    assert reader.calls == [workspace_id]
    assert rig.journal() == [] and rig.held() == []


def test_project_pulls_of_an_unknown_project_asks_no_reader(tmp_path: Path) -> None:
    reader = FakeProjectPulls()
    rig, _workspace_id, _trees = project_pulls_rig(tmp_path, reader)
    with rig.client:
        assert code(rig.send("GET", "projects/nope/pulls")) == (404, "unknown_workspace")
        assert code(rig.send("POST", "projects/demo-app/pulls")) == (404, "not_found")
    assert reader.calls == []


@pytest.mark.parametrize(
    ("raised", "status"),
    [("gh_missing", 409), ("gh_signed_out", 409), ("overloaded", 429), ("gh_failed", 503)],
)
def test_a_project_pulls_refusal_keeps_the_window_route_s_code_and_message(
    tmp_path: Path, raised: str, status: int
) -> None:
    rig, _workspace_id, _trees = project_pulls_rig(
        tmp_path, FakeProjectPulls(raises=CodeError(raised))
    )
    with rig.client:
        response = rig.send("GET", "projects/demo-app/pulls")
    assert code(response) == (status, raised)
    assert response.json()["error"]["message"] == pulls_api.MESSAGES[raised]


def test_without_code_folders_project_pulls_gets_503(tmp_path: Path) -> None:
    rig, _workspace_id, _trees = project_pulls_rig(tmp_path, None)
    with rig.client:
        response = rig.send("GET", "projects/demo-app/pulls")
    assert code(response) == (503, "unavailable")
    assert response.json()["error"]["message"] == "Projects aren't available."
