"""Durable Bot links, owned schedules and metadata-only receipts in synthetic app state."""

from __future__ import annotations

import hashlib
import json
import re
import sqlite3
import uuid
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, cast

import pytest
from claude_agent_sdk import HookContext, HookInput
from starlette.applications import Starlette
from starlette.testclient import TestClient

from tests.app.test_settings import _service as _settings
from tests.automation.test_routines import _document_raw
from tests.persistence.test_storage import _workspace
from tests.persistence.test_storage_bot_code import _insert
from tests.profiles.test_profile_document import document
from viki_agent.app.settings import MAX_AGENT_BOTS, McpOff, SettingsConflict, bot_agents
from viki_agent.automation.card_body import handoff_key_text, proof_key
from viki_agent.automation.card_dispatch import Card, choose, digest
from viki_agent.automation.kanban import card_key
from viki_agent.automation.routines import MAX_ROUTINES, RoutineService, parse_stamp, stamp
from viki_agent.automation.tasks import Attempt, TaskStore
from viki_agent.code import card_landing
from viki_agent.code.card_line import CardLine, keyed_session
from viki_agent.code.code_files import CodeError
from viki_agent.drivers import roster
from viki_agent.drivers.codex.record import CODEX
from viki_agent.messaging import bots, bots_api, card_claims, card_runs
from viki_agent.messaging.bot_episodes import Episode, EpisodeStore
from viki_agent.messaging.bot_fence import MSG_TAINTED
from viki_agent.messaging.bot_learning import BotLearning
from viki_agent.messaging.bot_threads import BotThreadService
from viki_agent.messaging.card_run_watch import CardRunWatch
from viki_agent.profiles.service import ProfileService
from viki_agent.state import AppState, Prefs
from viki_agent.storage import StateError
from viki_agent.vaults.vault import VaultService
from viki_agent.workspaces import WorkspaceService, root_key

_NOW = datetime(2026, 10, 14, tzinfo=UTC)
_STAMP = stamp(_NOW)


def _id() -> str:
    return str(uuid.uuid4())


@pytest.fixture
def service(tmp_path: Path) -> bots.BotService:
    store = AppState(tmp_path / "data" / "state.json", Prefs()).store
    profiles = ProfileService(store)
    workspaces = WorkspaceService(
        store,
        env={},
        data_dir=tmp_path / "data",
        home=tmp_path / "home",
        install_dir=tmp_path / "install",
        git_available=lambda: False,
        hide_previews=lambda: False,
    )
    routines = RoutineService(store, profiles, None, workspaces, now=lambda: _NOW)
    return bots.BotService(store, profiles, routines, workspaces, now=lambda: _NOW)


def _profile(service: bots.BotService, name: str = "Review helper") -> str:
    profile_id = _id()
    value = document()
    value["identity"]["name"] = name
    service.profiles.create(profile_id, _id(), value)
    return profile_id


def _vault(service: bots.BotService, *, active: bool = False, kind: str = "vault") -> str:
    workspace_id = _id()
    root = service.store.path.parent.parent / workspace_id
    root.mkdir()
    info = root.stat()
    row = _workspace(
        workspace_id,
        canonical_key=root_key(root.resolve()),
        display_root=str(root),
        physical_id=f"{info.st_dev}:{info.st_ino}",
        bootstrap="complete",
        active=int(active),
        kind=kind,
    )
    service.store.update_workspace(workspace_id, lambda _current, _rows: row)
    return workspace_id


def _bot(service: bots.BotService, **overrides: Any) -> dict[str, Any]:
    values = {
        "bot_id": _id(),
        "profile_id": overrides.get("profile_id") or _profile(service),
        "expected_profile_revision": 1,
        "workspace_id": overrides.get("workspace_id") or _vault(service),
        **overrides,
    }
    return service.create(**values)[0]


def _routine(service: bots.BotService, bot: dict[str, Any], *, enabled: bool = True) -> str:
    row, _created = service.routines.create(
        _id(),
        _document_raw(profile_id=bot["profile_id"], workspace_id=bot["workspace_id"]),
    )
    if enabled:
        with service.store._connection(write=True) as connection:
            connection.execute(
                "UPDATE routines SET state='enabled',state_revision=2,tested_revision=1,"
                "enabled_since=? WHERE routine_id=?",
                (_STAMP, row["routine_id"]),
            )
    return row["routine_id"]


def _attempt(service: bots.BotService, routine_id: str, *, done: bool = True) -> Attempt:
    tasks = TaskStore(service.store, "a" * 64, _id())
    with service.store._connection(write=True) as connection:
        attempt = tasks.insert_claim(
            connection,
            routine_id=routine_id,
            kind="manual",
            revision=1,
            now=_STAMP,
            trigger_id=_id(),
            request_hash="a" * 64,
        )
    if done:
        assert tasks.finish(attempt.attempt_id, "succeeded", "", _STAMP)
    return attempt


def _receipt(
    service: bots.BotService, attempt: Attempt, bot: dict[str, Any], **changes: Any
) -> bool:
    values = {
        "attention": "notify",
        "reason": "runs_to_review",
        "state": "sending",
        "delivery_reason": "none",
        **changes,
    }
    return service.record_delivery(attempt.attempt_id, bot["bot_id"], **values)


def _bind_chat(service: bots.BotService, bot: dict[str, Any]) -> None:
    values = {
        "session_id": bot["chat_session_id"],
        "command_id": bot["chat_session_id"],
        "request_hash": "a" * 64,
        "profile_id": bot["profile_id"],
        "profile_revision": 1,
        "workspace_id": bot["workspace_id"],
        "workspace_revision": 1,
        "policy": "ordinary",
        "policy_revision": 1,
        "settings_revision": 0,
        "runtime": "claude",
        "capability_key": "b" * 64,
        "launch_spec_hash": "c" * 64,
        "native_started": 1,
        "created_at": _STAMP,
    }
    with service.store._connection(write=True) as connection:
        connection.execute(
            "INSERT INTO sessions VALUES (?,'plan','high',NULL,'profile')",
            (bot["chat_session_id"],),
        )
        connection.execute(
            f"INSERT INTO session_profile_bindings ({','.join(values)}) "
            f"VALUES ({','.join('?' * len(values))})",
            tuple(values.values()),
        )


def _owned_chat(service: bots.BotService, bot: dict[str, Any], *, memory: bool = True) -> str:
    """A task thread of `bot`: a bound chat, with its Bot-memory owner row when `memory`."""
    session_id = _id()
    _bind_chat(service, {**bot, "chat_session_id": session_id})
    if memory:
        with service.store._connection(write=True) as connection:
            connection.execute(
                "INSERT INTO session_bot_memory VALUES (?,?)", (session_id, bot["bot_id"])
            )
    return session_id


def _group_member(service: bots.BotService, bot: dict[str, Any], session_id: str) -> str:
    """Retain `session_id` as a source of a stored Bot thread in the Bot's vault: the thread."""
    thread_id = _id()
    with service.store._connection(write=True) as connection:
        connection.execute(
            "INSERT INTO bot_threads VALUES (?,?,?,?,?,?,?,?)",
            (thread_id, bot["workspace_id"], 1, b"x", 1, "a" * 64, _STAMP, _STAMP),
        )
        connection.execute("INSERT INTO bot_thread_sessions VALUES (?,?)", (thread_id, session_id))
    return thread_id


_CARD_RUN_KEYS = {"ref", "kind", "review_key", "fixes", "state", "started_at", "ended_at"}
_CARD_RUN_OPTIONAL_KEYS = {"session_id", "starts", "stopped"}
_REVIEW_KEY = re.compile(r"[0-9a-f]{64}")


def _stamped(value: object) -> bool:
    try:
        parse_stamp(value)
    except ValueError:
        return False
    return True


def _is_uuid(value: object) -> bool:
    try:
        return isinstance(value, str) and str(uuid.UUID(value)) == value
    except ValueError:
        return False


def client_accepts(runs: object) -> bool:
    """An older window's rules for a Bot row's `card_runs` (botsApi.ts `cardRuns`, which now takes
    any number): at most 16 entries of exactly these keys (plus an optional `session_id`, a uuid
    when present, and an
    optional `starts`, an integer 0-256, and an optional `stopped`, only `True` and only on an
    ended run), a
    `kanban/` ref of at most 200 code points, a known kind, a review key of 64 lowercase hex for
    a check or fix and null otherwise, `fixes` an integer 0-2, a stamped start, and `ended_at`
    null exactly while live."""

    def accepted(run: object) -> bool:
        if not isinstance(run, dict) or not _CARD_RUN_KEYS <= set(run) <= (
            _CARD_RUN_KEYS | _CARD_RUN_OPTIONAL_KEYS
        ):
            return False
        ref, kind, key, fixes = run["ref"], run["kind"], run["review_key"], run["fixes"]
        return (
            ("session_id" not in run or _is_uuid(run["session_id"]))
            and ("starts" not in run or (type(run["starts"]) is int and 0 <= run["starts"] <= 256))
            and ("stopped" not in run or (run["stopped"] is True and run["state"] == "ended"))
            and isinstance(ref, str)
            and ref.startswith("kanban/")
            and len(ref) <= 200
            and kind in {"thread", "task", "routine", "check", "fix"}
            and (
                isinstance(key, str) and _REVIEW_KEY.fullmatch(key) is not None
                if kind in {"check", "fix"}
                else key is None
            )
            and type(fixes) is int
            and 0 <= fixes <= 2
            and _stamped(run["started_at"])
            and (
                run["ended_at"] is None
                if run["state"] == "live"
                else run["state"] == "ended" and _stamped(run["ended_at"])
            )
        )

    return isinstance(runs, list) and len(runs) <= 16 and all(accepted(run) for run in runs)


def test_chat_session_ids_include_legacy_tasks_but_not_removed_bots(
    service: bots.BotService,
) -> None:
    # Was `..._include_legacy_tasks_and_removed_bots`: it expected a removed Bot's chat in the
    # set, which hid that chat from the sidebar while no Bot view listed it.
    bot = _bot(service)
    legacy, unrelated = _id(), _id()
    _bind_chat(service, {**bot, "chat_session_id": legacy})
    _bind_chat(service, {**bot, "chat_session_id": unrelated, "workspace_id": _vault(service)})
    removed = _bot(service)
    _bind_chat(service, removed)
    with service.store._connection(write=True) as connection:
        connection.execute(
            "INSERT INTO session_bot_memory VALUES (?,?)",
            (removed["chat_session_id"], removed["bot_id"]),
        )
    service.remove(removed["bot_id"], removed["state_revision"])
    assert service.chat_session_ids() == {bot["chat_session_id"], legacy}
    assert service.store.get(bot["chat_session_id"]) is None


def test_chat_session_ids_leave_a_removed_bots_chats_even_when_the_seat_has_a_new_bot(
    service: bots.BotService,
) -> None:
    removed = _bot(service)
    _bind_chat(service, removed)
    task = _owned_chat(service, removed)
    with service.store._connection(write=True) as connection:
        connection.execute(
            "INSERT INTO session_bot_memory VALUES (?,?)",
            (removed["chat_session_id"], removed["bot_id"]),
        )
    member = _owned_chat(service, removed)
    _group_member(service, removed, member)
    service.remove(removed["bot_id"], removed["state_revision"])
    gone = {removed["chat_session_id"], task, member}
    assert not gone & service.chat_session_ids()
    replacement = _bot(
        service, profile_id=removed["profile_id"], workspace_id=removed["workspace_id"]
    )
    assert service.chat_session_ids() == {replacement["chat_session_id"]}


def test_chat_session_ids_keep_a_live_bots_main_chat_tasks_and_thread_members(
    service: bots.BotService,
) -> None:
    bot = _bot(service)
    _bind_chat(service, bot)
    task = _owned_chat(service, bot)
    member = _owned_chat(service, bot)
    _group_member(service, bot, member)
    other = _bot(service, workspace_id=bot["workspace_id"])
    foreign = _owned_chat(service, other)
    assert service.chat_session_ids() == {
        bot["chat_session_id"],
        task,
        member,
        other["chat_session_id"],
        foreign,
    }


def test_chat_session_ids_leave_a_removed_bots_chat_that_sits_on_a_live_bots_pair(
    service: bots.BotService,
) -> None:
    removed = _bot(service)
    live = _bot(service, profile_id=removed["profile_id"], workspace_id=_vault(service))
    # Bound to the live Bot's profile and vault but owned, by memory, by the removed Bot.
    stray = _owned_chat(service, {**live, "bot_id": removed["bot_id"]})
    service.remove(removed["bot_id"], removed["state_revision"])
    assert service.chat_session_ids() == {live["chat_session_id"]}
    assert stray not in service.chat_session_ids()


def test_chat_session_ids_are_empty_after_reset_bots(service: bots.BotService) -> None:
    first = _bot(service)
    workspace_id = first["workspace_id"]
    second = _bot(service, workspace_id=workspace_id)
    elsewhere = _bot(service)
    chats = [_owned_chat(service, first), _owned_chat(service, second)]
    _group_member(service, first, chats[0])
    assert {first["chat_session_id"], second["chat_session_id"], *chats} <= (
        service.chat_session_ids()
    )
    service.reset(workspace_id)
    assert service.chat_session_ids() == {elsewhere["chat_session_id"]}


def test_create_reserves_chat_and_replays_before_changed_profile_admission(
    service: bots.BotService,
) -> None:
    profile_id, workspace_id, bot_id = _profile(service), _vault(service, active=True), _id()
    first, replayed = service.create(bot_id, profile_id, 1, workspace_id)
    assert not replayed and first["state_revision"] == 1
    assert first["profile"]["identity"]["name"] == "Review helper"
    assert first["workspace"] == {"name": "synthetic", "policy": "ordinary", "active": True}
    assert first["chat"] == {"profile_revision": None, "started": False, "archived": False}
    assert service.store.get(first["chat_session_id"]) is None
    expected_hash = hashlib.sha256(
        json.dumps(
            {
                "bot_id": bot_id,
                "profile_id": profile_id,
                "expected_profile_revision": 1,
                "workspace_id": workspace_id,
            },
            sort_keys=True,
            separators=(",", ":"),
            ensure_ascii=True,
        ).encode("ascii")
    ).hexdigest()
    with service.store._connection() as connection:
        assert connection.execute("SELECT request_hash FROM bots").fetchone() == (expected_hash,)
    service.profiles.revise(profile_id, _id(), 1, document())
    service.profiles.archive(profile_id, _id(), 1, True)
    again, replayed = service.create(bot_id, profile_id, 1, workspace_id)
    assert replayed and again["chat_session_id"] == first["chat_session_id"]
    assert again["profile"]["archived"]
    with pytest.raises(bots.BotError, match="command_conflict"):
        service.create(bot_id, profile_id, 2, workspace_id)


def test_restart_preserves_link_and_projection_omits_private_content(
    service: bots.BotService,
) -> None:
    bot = _bot(service)
    reloaded = bots.BotService(
        service.store,
        service.profiles,
        service.routines,
        service.workspaces,
        now=lambda: _NOW,
    )
    assert reloaded.get(bot["bot_id"]) == bot
    assert reloaded.list() == [bot]
    wire = json.dumps(bot)
    assert "request_hash" not in wire and "instructions" not in wire
    assert "Review the change and cite concrete evidence." not in wire
    assert str(service.store.path.parent.parent) not in wire
    assert "request_hash" not in service.record(bot["bot_id"])
    assert service.find(bot["profile_id"], bot["workspace_id"]) == service.record(bot["bot_id"])
    assert service.find(_id(), bot["workspace_id"]) is None


def test_duplicate_pair_cannot_reserve_another_chat(service: bots.BotService) -> None:
    first = _bot(service)
    with pytest.raises(bots.BotError, match="conflict"):
        service.create(_id(), first["profile_id"], 1, first["workspace_id"])
    assert len(service.list()) == 1


def test_chat_archive_scope_and_pinned_revision_are_separate_from_current_profile(
    service: bots.BotService,
) -> None:
    bot = _bot(service)
    _bind_chat(service, bot)
    workspace = service.store.get_workspace(bot["workspace_id"])
    assert workspace is not None
    scope = hashlib.sha256(workspace["canonical_key"].encode("utf-8")).hexdigest()
    with service.store._connection(write=True) as connection:
        connection.executemany(
            "INSERT INTO session_metadata VALUES (?,?,1,'',0,?,0,NULL)",
            [(scope, bot["chat_session_id"], 1), ("a" * 64, bot["chat_session_id"], 0)],
        )
    service.profiles.revise(bot["profile_id"], _id(), 1, document())
    projected = service.get(bot["bot_id"])
    assert projected["profile"]["revision"] == 2
    assert projected["chat"] == {"profile_revision": 1, "started": True, "archived": True}
    with service.store._connection(write=True) as connection:
        connection.execute("UPDATE session_metadata SET archived=(scope<>?)", (scope,))
    assert not service.get(bot["bot_id"])["chat"]["archived"]


def test_missing_links_project_explicit_nulls_and_corrupt_profile_fails_closed(
    service: bots.BotService,
) -> None:
    bot = _bot(service)
    with service.store._connection(write=True) as connection:
        connection.execute("UPDATE profile_revisions SET body_sha256=?", ("f" * 64,))
    with pytest.raises(bots.BotError, match="corrupt"):
        service.get(bot["bot_id"])
    with service.store._connection(write=True) as connection:
        connection.execute("DELETE FROM profiles")
        connection.execute("DELETE FROM workspaces")
    projected = service.get(bot["bot_id"])
    assert projected["profile"] is None and projected["workspace"] is None


def test_selected_workspace_does_not_claim_the_startup_workspace_changed(
    service: bots.BotService,
) -> None:
    first = _bot(service, workspace_id=_vault(service, active=True))
    second = _bot(service)
    service.store.select_workspace(second["workspace_id"])
    assert service.get(first["bot_id"])["workspace"]["active"]
    assert not service.get(second["bot_id"])["workspace"]["active"]


@pytest.mark.parametrize(
    "failure",
    ["profile_missing", "profile_archived", "profile_changed", "workspace_missing", "code"],
)
def test_creation_admits_current_profile_and_registered_vault_only(
    service: bots.BotService,
    failure: str,
) -> None:
    profile_id, workspace_id, revision = _profile(service), _vault(service), 1
    code = failure
    if failure == "profile_missing":
        profile_id = _id()
    elif failure == "profile_archived":
        service.profiles.archive(profile_id, _id(), 1, True)
    elif failure == "profile_changed":
        revision = 2
    elif failure == "workspace_missing":
        workspace_id = _id()
    else:
        workspace_id, code = _vault(service, kind="code"), "workspace_missing"
    with pytest.raises(bots.BotError, match=code):
        service.create(_id(), profile_id, revision, workspace_id)
    assert service.list() == []


@pytest.mark.parametrize("value", [True, 0, -1, 9007199254740992, 1.5, "1"])
def test_create_revision_is_a_positive_safe_integer(service: bots.BotService, value: Any) -> None:
    with pytest.raises(bots.BotError, match="invalid_input"):
        service.create(_id(), _id(), value, _id())


def test_creation_rechecks_profile_revision_before_insert(
    service: bots.BotService,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    profile_id, workspace_id = _profile(service), _vault(service)
    get = service.profiles.get

    def advance(value: str, revision: int | None = None) -> dict[str, Any]:
        row = get(value, revision)
        service.profiles.revise(profile_id, _id(), 1, document())
        return row

    monkeypatch.setattr(service.profiles, "get", advance)
    with pytest.raises(bots.BotError, match="profile_changed"):
        service.create(_id(), profile_id, 1, workspace_id)
    with service.store._connection() as connection:
        assert connection.execute("SELECT count(*) FROM bots").fetchone() == (0,)


def test_chat_replacement_and_delivery_revision_are_compare_and_set(
    service: bots.BotService,
) -> None:
    bot = _bot(service)
    old_chat = bot["chat_session_id"]
    _bind_chat(service, bot)
    bumped = service.bump_revision(bot["bot_id"], 1)
    assert bumped["state_revision"] == 2 and bumped["chat_session_id"] == old_chat
    newer = service.new_chat(bot["bot_id"], 2)
    assert newer["state_revision"] == 3 and newer["chat_session_id"] != old_chat
    assert service.store.get(old_chat) is not None
    assert service.store.get(newer["chat_session_id"]) is None
    for action in (service.bump_revision, service.new_chat, service.remove):
        with pytest.raises(bots.BotError, match="conflict"):
            action(bot["bot_id"], 2)


def test_competing_cas_mutations_admit_one(service: bots.BotService) -> None:
    bot = _bot(service)

    def bump() -> str:
        try:
            service.bump_revision(bot["bot_id"], 1)
            return "ok"
        except (bots.BotError, StateError) as error:
            return error.code

    with ThreadPoolExecutor(max_workers=2) as pool:
        outcomes = list(pool.map(lambda _item: bump(), range(2)))
    assert outcomes.count("ok") == 1
    assert set(outcomes) <= {"ok", "busy", "conflict"}
    assert service.record(bot["bot_id"])["state_revision"] == 2


def test_safe_revision_limit_and_corrupt_stored_stamp_fail_closed(service: bots.BotService) -> None:
    bot = _bot(service)
    with service.store._connection(write=True) as connection:
        connection.execute("UPDATE bots SET state_revision=?", (9007199254740991,))
    with pytest.raises(bots.BotError, match="capacity"):
        service.bump_revision(bot["bot_id"], 9007199254740991)
    with service.store._connection(write=True) as connection:
        connection.execute("UPDATE bots SET updated_at=?", ("x" * 24,))
    with pytest.raises(bots.BotError, match="corrupt"):
        service.get(bot["bot_id"])


def test_registry_cap_and_over_cap_corruption_are_bounded(service: bots.BotService) -> None:
    profile_id, workspace_id = _profile(service), _vault(service)
    with service.store._connection(write=True) as connection:
        for _ in range(bots.MAX_BOTS):
            connection.execute(
                "INSERT INTO bots VALUES (?,?,?,?,?,1,?,?)",
                (_id(), _id(), _id(), _id(), "a" * 64, _STAMP, _STAMP),
            )
    with pytest.raises(bots.BotError, match="capacity"):
        service.create(_id(), profile_id, 1, workspace_id)
    assert len(service.list()) == bots.MAX_BOTS
    with service.store._connection(write=True) as connection:
        connection.execute(
            "INSERT INTO bots VALUES (?,?,?,?,?,1,?,?)",
            (_id(), _id(), _id(), _id(), "a" * 64, _STAMP, _STAMP),
        )
    with pytest.raises(bots.BotError, match="corrupt"):
        service.list()


def test_remove_pauses_current_owner_only_and_preserves_chats_and_runs(
    service: bots.BotService,
) -> None:
    first, second = _bot(service), _bot(service)
    owned, moved, other = (
        _routine(service, first),
        _routine(service, first),
        _routine(service, second),
    )
    service.routines.revise(
        moved,
        _id(),
        1,
        _document_raw(profile_id=second["profile_id"], workspace_id=second["workspace_id"]),
    )
    attempt = _attempt(service, owned)
    running = _attempt(service, owned, done=False)
    assert _receipt(service, attempt, first)
    _bind_chat(service, first)
    result = service.remove(first["bot_id"], 1)
    assert result == {"removed": True, "bot_id": first["bot_id"], "paused_routine_ids": [owned]}
    paused = service.routines.get(owned)
    assert paused["state"] == "paused" and paused["state_revision"] == 3
    assert paused["enabled_since"] is None
    assert service.routines.get(moved)["state"] == service.routines.get(other)["state"] == "enabled"
    assert service.delivery(attempt.attempt_id) is None
    assert service.profiles.get(first["profile_id"])
    assert service.store.get(first["chat_session_id"])
    with service.store._connection() as connection:
        assert connection.execute("SELECT count(*) FROM task_attempts").fetchone() == (2,)
        assert connection.execute(
            "SELECT state FROM task_attempts WHERE attempt_id=?", (running.attempt_id,)
        ).fetchone() == ("claimed",)


def test_removal_forgets_only_the_removed_bot_in_an_old_document(service: bots.BotService) -> None:
    bot = _bot(service)
    other = _bot(service)
    ids = [bot["bot_id"], other["bot_id"]]
    pick = {"model": "example", "effort": "high"}
    raw = json.dumps(
        {
            "bots.codex": json.dumps(ids),
            "bots.codex_models": json.dumps(dict.fromkeys(ids, pick)),
        }
    )
    with service.store._connection(write=True) as db:
        db.execute("INSERT INTO settings VALUES ('app',1,1,?,?)", (raw, _STAMP))
    service.remove(bot["bot_id"], 1)
    row = service.store.get_settings()
    assert row is not None and row["revision"] == 2
    values = json.loads(row["document"])
    assert set(values) == {"bots.agents", "bots.agent_models"}
    assert json.loads(values["bots.agents"]) == {other["bot_id"]: "codex"}
    assert json.loads(values["bots.agent_models"]) == {other["bot_id"]: {"codex": pick}}


def test_remove_frees_a_codex_selection_and_reusing_the_id_does_not_restore_it(
    service: bots.BotService,
) -> None:
    bot = _bot(service)
    sibling = _bot(service, workspace_id=bot["workspace_id"])
    settings = _settings(service.store)
    keep = [sibling["bot_id"], *(_id() for _ in range(MAX_AGENT_BOTS - 2))]
    changes = {
        "bots.agents": json.dumps(
            dict.fromkeys([*keep, bot["bot_id"]], "codex"), separators=(",", ":")
        )
    }
    command = _id()
    settings.patch(command, 0, changes)

    service.remove(bot["bot_id"], 1)
    _bot(service, bot_id=bot["bot_id"], workspace_id=bot["workspace_id"])
    latest, replayed = settings.patch(command, 0, changes)
    assert replayed and latest.document.revision == 2
    assert bot_agents(latest.effective["bots.agents"]) == dict.fromkeys(keep, "codex")
    with pytest.raises(SettingsConflict):
        settings.patch(_id(), 1, changes)
    fresh = _bot(service)
    picks = dict.fromkeys([*keep, fresh["bot_id"]], "codex")
    saved, _ = settings.patch(_id(), 2, {"bots.agents": json.dumps(picks, separators=(",", ":"))})
    assert bot_agents(saved.effective["bots.agents"]) == picks


def test_new_bot_does_not_inherit_a_stale_choice_from_another_window(
    service: bots.BotService,
) -> None:
    bot = _bot(service)
    settings = _settings(service.store)
    revision = settings.read().document.revision
    service.remove(bot["bot_id"], 1)
    # The old window still knows the ID even though the first Bot never started.
    settings.patch(_id(), revision, {"bots.agents": json.dumps({bot["bot_id"]: "codex"})})
    _bot(service, bot_id=bot["bot_id"], workspace_id=bot["workspace_id"])
    assert settings.read().effective["bots.agents"] == "{}"


def test_removing_a_bot_also_forgets_a_model_saved_before_switching_to_claude(
    service: bots.BotService,
) -> None:
    bot = _bot(service)
    settings = _settings(service.store)
    models = {bot["bot_id"]: {"codex": {"model": "gpt-x", "effort": None}}}
    settings.patch(_id(), 0, {"bots.agent_models": json.dumps(models)})
    service.remove(bot["bot_id"], 1)
    assert settings.read().effective["bots.agent_models"] == "{}"


def test_reset_drops_only_its_codex_selections_in_one_settings_revision(
    service: bots.BotService,
) -> None:
    workspace_id = _vault(service)
    first, second = (_bot(service, workspace_id=workspace_id) for _ in range(2))
    other = _bot(service)
    with service.store._connection(write=True) as connection:
        connection.execute(
            "INSERT INTO settings VALUES ('app',1,1,?,?)",
            (json.dumps({"future.key": {"preserve": True}}), _STAMP),
        )
    settings = _settings(service.store)
    ids = [bot["bot_id"] for bot in (first, second, other)]
    pick = {"model": "gpt-x", "effort": "high"}
    settings.patch(
        _id(),
        1,
        {
            "bots.agents": json.dumps(dict.fromkeys(ids, "codex")),
            "bots.agent_models": json.dumps(dict.fromkeys(ids, {"codex": pick})),
        },
    )

    service.reset(workspace_id)
    after = settings.read().document
    assert after.revision == 3
    assert after.values == {
        "bots.agents": json.dumps({other["bot_id"]: "codex"}, separators=(",", ":")),
        "bots.agent_models": json.dumps(
            {other["bot_id"]: {"codex": pick}}, sort_keys=True, separators=(",", ":")
        ),
        "future.key": {"preserve": True},
    }
    unselected = _bot(service, workspace_id=workspace_id)
    service.remove(unselected["bot_id"], 1)
    assert settings.read().document == after


@pytest.mark.parametrize("selected", [False, True])
def test_a_newer_settings_document_blocks_only_removal_that_would_change_it(
    service: bots.BotService, selected: bool
) -> None:
    bot = _bot(service)
    raw = json.dumps({"bots.agents": json.dumps({bot["bot_id"]: "codex"})}) if selected else "{}"
    with service.store._connection(write=True) as connection:
        connection.execute("INSERT INTO settings VALUES ('app',2,1,?,?)", (raw, _STAMP))
    if selected:
        before = service.store.path.read_bytes()
        with pytest.raises(bots.BotError, match="settings_unavailable"):
            service.remove(bot["bot_id"], 1)
        assert service.store.path.read_bytes() == before
    else:
        assert service.remove(bot["bot_id"], 1)["removed"]
        with service.store._connection() as connection:
            assert connection.execute("SELECT * FROM settings").fetchone() == (
                "app",
                2,
                1,
                raw,
                _STAMP,
            )


@pytest.mark.parametrize(
    "raw", ["not json", '{"bots.agents":"broken"}', '{"bots.agent_models":"!"}']
)
def test_unreadable_codex_selection_aborts_deletion(service: bots.BotService, raw: str) -> None:
    bot = _bot(service)
    _routine(service, bot)
    with service.store._connection(write=True) as connection:
        connection.execute("INSERT INTO settings VALUES ('app',1,1,?,?)", (raw, _STAMP))
    before = service.store.path.read_bytes()
    with pytest.raises(bots.BotError, match="settings_unavailable"):
        service.remove(bot["bot_id"], 1)
    assert service.store.path.read_bytes() == before


def test_remove_failure_rolls_back_pauses_and_receipt_delete(
    service: bots.BotService,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    bot = _bot(service)
    routine_id = _routine(service, bot)
    attempt = _attempt(service, routine_id)
    assert _receipt(service, attempt, bot)
    _settings(service.store).patch(_id(), 0, {"bots.agents": json.dumps({bot["bot_id"]: "codex"})})
    before = service.store.path.read_bytes()
    connect = sqlite3.connect

    class Connection(sqlite3.Connection):
        def execute(self, sql: str, parameters: Any = (), /) -> sqlite3.Cursor:
            if sql.startswith("DELETE FROM bots"):
                raise sqlite3.OperationalError("synthetic deletion failure")
            return super().execute(sql, parameters)

    with monkeypatch.context() as patch:
        patch.setattr(
            sqlite3, "connect", lambda *args, **kwargs: connect(*args, factory=Connection, **kwargs)
        )
        with pytest.raises(StateError):
            service.remove(bot["bot_id"], 1)
    assert service.store.path.read_bytes() == before
    assert service.routines.get(routine_id)["state"] == "enabled"
    assert service.delivery(attempt.attempt_id) is not None


def test_unreadable_current_owner_aborts_remove_without_partial_changes(
    service: bots.BotService,
) -> None:
    bot = _bot(service)
    first, broken = _routine(service, bot), _routine(service, bot)
    with service.store._connection(write=True) as connection:
        connection.execute(
            "UPDATE routine_revisions SET body_sha256=? WHERE routine_id=?", ("f" * 64, broken)
        )
    before = service.store.path.read_bytes()
    with pytest.raises(bots.BotError, match="corrupt"):
        service.remove(bot["bot_id"], 1)
    assert service.store.path.read_bytes() == before
    assert service.routines.get(first)["state"] == "enabled"


def test_workspace_reset_pauses_and_forgets_only_selected_bot_links(
    service: bots.BotService,
) -> None:
    workspace_id = _vault(service)
    first = _bot(service, workspace_id=workspace_id)
    second = _bot(service, workspace_id=workspace_id)
    other = _bot(service)
    routines = [_routine(service, first), _routine(service, second)]
    unaffected = _routine(service, other)
    result = service.reset(workspace_id)
    assert result["workspace_id"] == workspace_id
    assert set(result["removed_bot_ids"]) == {first["bot_id"], second["bot_id"]}
    assert set(result["paused_routine_ids"]) == set(routines)
    assert [bot["bot_id"] for bot in service.list()] == [other["bot_id"]]
    assert service.routines.get(unaffected)["state"] == "enabled"
    assert all(service.routines.get(routine_id)["state"] == "paused" for routine_id in routines)
    assert service.reset(workspace_id)["removed_bot_ids"] == []


def test_receipts_require_committed_attempt_and_exact_frozen_owner(
    service: bots.BotService,
) -> None:
    first, second = _bot(service), _bot(service)
    routine_id = _routine(service, first)
    attempt = _attempt(service, routine_id, done=False)
    with pytest.raises(bots.BotError, match="conflict"):
        _receipt(service, attempt, first)
    TaskStore(service.store, "a" * 64, _id()).finish(attempt.attempt_id, "succeeded", "", _STAMP)
    service.routines.revise(
        routine_id,
        _id(),
        1,
        _document_raw(profile_id=second["profile_id"], workspace_id=second["workspace_id"]),
    )
    with pytest.raises(bots.BotError, match="conflict"):
        _receipt(service, attempt, second)
    assert _receipt(service, attempt, first)
    assert not _receipt(service, attempt, first)
    latest = service.get(first["bot_id"])["latest_delivery"]
    assert latest["routine_id"] == routine_id and latest["session_id"] == attempt.session_id
    assert latest["outcome"] == "succeeded" and latest["state"] == "sending"
    assert service.get(first["bot_id"])["routine_ids"] == []
    assert service.get(second["bot_id"])["routine_ids"] == [routine_id]


def test_receipt_state_updates_are_cas_and_restart_marks_unknown(service: bots.BotService) -> None:
    bot = _bot(service)
    attempt = _attempt(service, _routine(service, bot))
    assert _receipt(service, attempt, bot)
    values = {
        "attention": "notify",
        "reason": "runs_to_review",
        "state": "sent",
        "delivery_reason": "none",
    }
    assert not service.update_delivery(attempt.attempt_id, expected_state="off", **values)
    assert service.recover_deliveries() == 1
    receipt = service.delivery(attempt.attempt_id)
    assert receipt is not None
    assert receipt["state"] == "unknown"
    assert receipt["delivery_reason"] == "send_unknown"
    assert service.recover_deliveries() == 0
    assert not service.update_delivery(attempt.attempt_id, expected_state="sending", **values)


@pytest.mark.parametrize("field", ["attention", "reason", "state", "delivery_reason"])
def test_receipt_vocabulary_refuses_unrecognized_values(
    service: bots.BotService, field: str
) -> None:
    bot = _bot(service)
    attempt = _attempt(service, _routine(service, bot))
    with pytest.raises(bots.BotError, match="invalid_input"):
        _receipt(service, attempt, bot, **{field: "unreviewed"})
    assert service.delivery(attempt.attempt_id) is None


def _at(seconds: int) -> str:
    return stamp(_NOW + timedelta(seconds=seconds))


def test_rows_carry_each_bots_newest_card_runs_with_review_key_and_card_fix_count(
    service: bots.BotService,
) -> None:
    bot = _bot(service)
    other = _bot(service, workspace_id=bot["workspace_id"])
    member, task = _owned_chat(service, bot), _owned_chat(service, bot)
    thread_id = _group_member(service, bot, member)
    key = "e" * 64
    check_session = _id()
    with service.store._connection(write=True) as connection:
        card_runs.bind_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=member,
            ref="kanban/a.md",
            kind="thread",
            thread_id=thread_id,
            now=_at(0),
        )
        card_runs.bind_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=task,
            ref="kanban/b.md",
            kind="task",
            thread_id=None,
            now=_at(1),
        )
        check, _ = card_claims.claim_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=check_session,
            ref="kanban/c.md",
            kind="check",
            review_key=key,
            now=_at(2),
        )
        assert card_runs.set_live(connection, check, False, _at(3))
        # Another Bot's send-back on the same card counts in this Bot's row, not its listing.
        card_claims.claim_run(
            connection,
            bot_id=other["bot_id"],
            session_id=_id(),
            ref="kanban/c.md",
            kind="fix",
            review_key=key,
            now=_at(4),
        )
    rows = service.get(bot["bot_id"])["card_runs"]
    assert rows == [
        {
            "ref": "kanban/c.md",
            "kind": "check",
            "review_key": key,
            "fixes": 1,
            "state": "ended",
            "started_at": _at(2),
            "ended_at": _at(3),
            "session_id": check_session,
        },
        {
            "ref": "kanban/b.md",
            "kind": "task",
            "review_key": None,
            "fixes": 0,
            "state": "live",
            "started_at": _at(1),
            "ended_at": None,
            "session_id": task,
            "starts": 1,
        },
        {
            "ref": "kanban/a.md",
            "kind": "thread",
            "review_key": None,
            "fixes": 0,
            "state": "live",
            "started_at": _at(0),
            "ended_at": None,
            "session_id": member,
        },
    ]
    listed = {row["bot_id"]: row["card_runs"] for row in service.list()}
    assert listed[bot["bot_id"]] == rows
    assert [(run["kind"], run["fixes"]) for run in listed[other["bot_id"]]] == [("fix", 1)]
    assert all(client_accepts(runs) for runs in listed.values())
    assert service.get(_bot(service)["bot_id"])["card_runs"] == []


def test_a_run_its_owner_stopped_reaches_the_row_as_true_the_client_takes(
    service: bots.BotService,
) -> None:
    bot = _bot(service)
    task = _owned_chat(service, bot)
    with service.store._connection(write=True) as connection:
        run, _ = card_runs.bind_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=task,
            ref="kanban/a.md",
            kind="task",
            thread_id=None,
            now=_at(0),
        )
        assert card_runs.set_live(connection, run, False, _at(1))
    finished = stamp(_NOW)
    EpisodeStore(service.store).record(
        Episode(
            _id(),
            bot["workspace_id"],
            bot["bot_id"],
            task,
            "task",
            finished,
            finished,
            "cancelled",
            False,
            0,
            (),
            False,
        )
    )
    rows = service.get(bot["bot_id"])["card_runs"]
    assert [row.get("stopped") for row in rows] == [True]
    assert client_accepts(rows)
    assert not client_accepts([{**rows[0], "stopped": False}])
    assert not client_accepts([{**rows[0], "stopped": "true"}])
    assert not client_accepts([{**rows[0], "state": "live", "ended_at": None}])


def test_bind_auto_cards_marks_remembered_runs_and_failures_read_empty(
    service: bots.BotService,
) -> None:
    bot = _bot(service)
    session_id = _owned_chat(service, bot)
    ref = "kanban/a.md"
    with service.store._connection(write=True) as connection:
        card_runs.bind_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session_id,
            ref=ref,
            kind="task",
            thread_id=None,
            now=_STAMP,
        )
    key = card_key(bot["workspace_id"], ref)

    def runs() -> list[dict[str, Any]]:
        return service.get(bot["bot_id"])["card_runs"]

    assert "auto" not in runs()[0]
    service.bind_auto_cards(lambda: frozenset({(bot["workspace_id"], key)}))
    assert runs()[0]["auto"] is True
    service.bind_auto_cards(lambda: frozenset())
    assert "auto" not in runs()[0]

    def failing() -> frozenset[tuple[str, str]]:
        raise RuntimeError("boom")

    service.bind_auto_cards(failing)
    assert "auto" not in runs()[0]
    assert len(service.list()) == 1


def test_bind_published_cards_marks_runs_and_failures_read_empty(
    service: bots.BotService,
) -> None:
    bot = _bot(service)
    session_id = _owned_chat(service, bot)
    ref = "kanban/a.md"
    with service.store._connection(write=True) as connection:
        card_runs.bind_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session_id,
            ref=ref,
            kind="task",
            thread_id=None,
            now=_STAMP,
        )
    key = card_key(bot["workspace_id"], ref)

    def runs() -> list[dict[str, Any]]:
        return service.get(bot["bot_id"])["card_runs"]

    assert "auto_published" not in runs()[0]
    service.bind_published_cards(lambda: frozenset({(bot["workspace_id"], key)}))
    assert runs()[0]["auto_published"] is True
    assert service.list()[0]["card_runs"][0]["auto_published"] is True
    service.bind_published_cards(lambda: frozenset())
    assert "auto_published" not in runs()[0]

    def failing() -> frozenset[tuple[str, str]]:
        raise RuntimeError("boom")

    service.bind_published_cards(failing)
    assert "auto_published" not in runs()[0]
    assert len(service.list()) == 1


def test_remove_and_reset_end_only_the_removed_bots_live_card_runs(
    service: bots.BotService,
) -> None:
    workspace_id = _vault(service)
    first = _bot(service, workspace_id=workspace_id)
    second = _bot(service, workspace_id=workspace_id)
    elsewhere = _bot(service)
    bound = [(bot, _owned_chat(service, bot)) for bot in (first, second, elsewhere)]
    with service.store._connection(write=True) as connection:
        for index, (bot, session_id) in enumerate(bound):
            card_runs.bind_run(
                connection,
                bot_id=bot["bot_id"],
                session_id=session_id,
                ref=f"kanban/{index}.md",
                kind="task",
                thread_id=None,
                now=_STAMP,
            )

    def runs() -> dict[str, tuple[str, str | None]]:
        with service.store._connection() as connection:
            return {
                bot_id: (state, ended)
                for bot_id, state, ended in connection.execute(
                    "SELECT bot_id,state,ended_at FROM card_runs"
                )
            }

    expected: dict[str, tuple[str, str | None]] = {
        bot["bot_id"]: ("live", None) for bot, _ in bound
    }
    service.remove(first["bot_id"], 1)
    expected[first["bot_id"]] = ("ended", _STAMP)
    assert runs() == expected
    service.reset(workspace_id)
    expected[second["bot_id"]] = ("ended", _STAMP)
    assert runs() == expected
    assert service.get(elsewhere["bot_id"])["card_runs"][0]["ref"] == "kanban/2.md"


async def test_a_card_stays_started_after_removing_its_verifier(service: bots.BotService) -> None:
    bot = _bot(service)
    workspace = bot["workspace_id"]
    verifier = _bot(service, workspace_id=workspace)
    ref = "kanban/review.md"
    path = Path(service.workspaces.get(workspace).root.display) / ref
    path.parent.mkdir()
    path.write_text(
        "---\nstatus: todo\ntags: [owner/research]\n---\n"
        "## Request\nA brief\n\n## Done when\n- [ ] A brief\n",
        encoding="utf-8",
    )
    with service.store._connection(write=True) as connection:
        connection.execute(
            "INSERT INTO card_approvals VALUES (?,?,?)",
            (workspace, card_key(workspace, ref), _STAMP),
        )
        run, _ = card_claims.claim_run(
            connection,
            bot_id=verifier["bot_id"],
            session_id=_id(),
            ref=ref,
            kind="check",
            review_key="c" * 64,
            now=_at(-2),
        )
        assert card_runs.set_live(connection, run, False, _at(-1))
    line = CardLine(
        service.store,
        service.workspaces,
        VaultService(service.workspaces),
        cast(Any, None),
        cast(Any, None),
        live=lambda _: False,
        copies_released=lambda: None,
        now=lambda: _STAMP,
        settings=_settings(service.store),
    )
    line.bind_hold(lambda *_: False, lambda: 0)
    with pytest.raises(CodeError, match="card_started"):
        await line.check(workspace, ref, bot["bot_id"], auto=True)
    service.remove(verifier["bot_id"], verifier["state_revision"])
    with pytest.raises(CodeError, match="card_started"):
        await line.check(workspace, ref, bot["bot_id"], auto=True)
    with service.store._connection() as connection:
        assert connection.execute("SELECT ended_at FROM card_runs").fetchone() == (_at(-1),)


@pytest.mark.parametrize("reset", [False, True])
async def test_owner_stop_survives_worker_removal_and_reset(
    service: bots.BotService, reset: bool
) -> None:
    bot = _bot(service)
    workspace = bot["workspace_id"]
    ref = "kanban/working.md"
    path = Path(service.workspaces.get(workspace).root.display) / ref
    path.parent.mkdir()
    path.write_text("---\nstatus: working\ntags: [owner/research]\n---\n", encoding="utf-8")
    session = _owned_chat(service, bot)
    with service.store._connection(write=True) as connection:
        connection.execute(
            "INSERT INTO card_approvals VALUES (?,?,?)",
            (workspace, card_key(workspace, ref), _at(-130)),
        )
        run, _ = card_runs.bind_run(
            connection,
            bot_id=bot["bot_id"],
            session_id=session,
            ref=ref,
            kind="task",
            thread_id=None,
            now=_at(-122),
        )
        assert card_runs.set_live(connection, run, False, _at(-61))
    EpisodeStore(service.store).record(
        Episode(
            _id(),
            workspace,
            bot["bot_id"],
            session,
            "task",
            _at(-122),
            _at(-61),
            "cancelled",
            False,
            0,
            (),
            False,
        )
    )
    if reset:
        service.reset(workspace)
    else:
        service.remove(bot["bot_id"], bot["state_revision"])
    other = _bot(service, workspace_id=workspace)
    watch = CardRunWatch(service.store, notify=lambda _: None, now=lambda: _STAMP)
    line = CardLine(
        service.store,
        service.workspaces,
        VaultService(service.workspaces),
        cast(Any, None),
        watch,
        live=lambda _: False,
        copies_released=lambda: None,
        now=lambda: _STAMP,
        settings=_settings(service.store),
    )
    line.bind_hold(lambda *_: False, lambda: 0)
    try:
        retry = keyed_session(workspace, ref, "d" * 64)
        ops = keyed_session(workspace, ref, "e" * 64)
        with pytest.raises(CodeError, match="owner_stopped"):
            await line.start(
                workspace, ref, other["bot_id"], retry, auto=True, start_key="d" * 64, retry=True
            )
        with pytest.raises(CodeError, match="owner_stopped"):
            await line.hand_to_ops(workspace, ref, other["bot_id"], ops, "e" * 64)
        with service.store._connection() as connection:
            assert connection.execute("SELECT run_id,ended_at FROM card_runs").fetchall() == [
                (run, _at(-61))
            ]
    finally:
        await watch.close()


def _grant(service: bots.BotService, bot_id: str, workspace_id: str) -> None:
    """A `bot_code_folders` row an older app wrote: nothing reads it, deletion still cleans it."""
    with service.store._connection(write=True) as connection:
        connection.execute(
            "INSERT INTO bot_code_folders VALUES (?,?,?)", (bot_id, workspace_id, _STAMP)
        )


def _grants(service: bots.BotService) -> list[tuple[str, str]]:
    with service.store._connection() as connection:
        return connection.execute(
            "SELECT bot_id,workspace_id FROM bot_code_folders ORDER BY bot_id"
        ).fetchall()


def _states(service: bots.BotService) -> dict[str, str]:
    with service.store._connection() as connection:
        return dict(connection.execute("SELECT worktree_id,state FROM bot_code_copies"))


def _copy(
    service: bots.BotService,
    bot_id: str,
    workspace_id: str,
    *,
    session_id: str | None = None,
    thread_id: str | None = None,
) -> str:
    worktree_id = _id()
    with service.store._connection(write=True) as connection:
        _insert(
            connection,
            "worktrees",
            {
                "worktree_id": worktree_id,
                "workspace_id": workspace_id,
                "path": f"synthetic-worktrees/{worktree_id}",
                "branch": f"viki/bot/{worktree_id[:8]}",
                "base_oid": "a" * 40,
                "state": "ready",
                "created_at": _STAMP,
                "updated_at": _STAMP,
                "name": worktree_id,
                "origin": "bot",
                "owner_session": None,
                "purpose": "",
                "pinned": 0,
            },
        )
        _insert(
            connection,
            "bot_code_copies",
            {
                "worktree_id": worktree_id,
                "workspace_id": workspace_id,
                "bot_id": bot_id,
                "session_id": session_id,
                "thread_id": thread_id,
                "state": "bound",
                "created_at": _STAMP,
            },
        )
    return worktree_id


def _group(service: bots.BotService, workspace_id: str, members: list[str]) -> str:
    thread_id = _id()
    with service.store._connection(write=True) as connection:
        connection.execute(
            "INSERT INTO bot_threads VALUES (?,?,1,?,1,?,?,?)",
            (thread_id, workspace_id, b"sealed", "a" * 64, _STAMP, _STAMP),
        )
        connection.executemany(
            "INSERT INTO bot_thread_sessions VALUES (?,?)",
            [(thread_id, session_id) for session_id in members],
        )
    return thread_id


def test_rows_carry_no_code_folder_even_beside_an_older_grant_row(
    service: bots.BotService,
) -> None:
    bot, folder = _bot(service), _vault(service, kind="code")
    service.store.ensure_project(folder, ["synthetic"], _STAMP)
    _grant(service, bot["bot_id"], folder)
    (listed,) = service.list()
    assert "code_folder" not in listed and "code_folder" not in service.get(bot["bot_id"])
    assert not hasattr(service, "set_code_folder") and not hasattr(service, "bind_code_git")


def test_projects_name_every_registered_project_by_slug(service: bots.BotService) -> None:
    assert service.projects() == []
    later, earlier = _vault(service, kind="code"), _vault(service, kind="code")
    _vault(service, kind="code")  # a code folder with no project row is not listed
    service.store.ensure_project(later, ["zeta"], _STAMP)
    service.store.ensure_project(earlier, ["alpha"], _STAMP)
    assert service.projects() == [
        {"workspace_id": earlier, "slug": "alpha"},
        {"workspace_id": later, "slug": "zeta"},
    ]


def test_projects_stop_at_256_rows_the_first_by_slug(service: bots.BotService) -> None:
    """The window refuses a Bots list with more than 256 projects, which breaks every read."""
    rows = [(_id(), f"p{index:03d}") for index in range(257)]
    with service.store._connection(write=True) as connection:
        for workspace_id, slug in reversed(rows):
            _insert(connection, "workspaces", _workspace(workspace_id, kind="code"))
            _insert(
                connection,
                "projects",
                {"workspace_id": workspace_id, "slug": slug, "created_at": _STAMP},
            )
    assert bots.MAX_LISTED_PROJECTS == 256
    assert service.projects() == [
        {"workspace_id": workspace_id, "slug": slug} for workspace_id, slug in rows[:256]
    ]


def test_remove_releases_every_chat_copy_of_the_bot_but_not_group_or_other_copies(
    service: bots.BotService,
) -> None:
    bot, other = _bot(service), _bot(service)
    folder = _vault(service, kind="code")
    _grant(service, bot["bot_id"], folder)
    _grant(service, other["bot_id"], folder)
    main = _copy(service, bot["bot_id"], folder, session_id=bot["chat_session_id"])
    task = _copy(service, bot["bot_id"], folder, session_id=_id())
    group = _copy(service, bot["bot_id"], folder, thread_id=_id())
    foreign = _copy(service, other["bot_id"], folder, session_id=other["chat_session_id"])
    before = service.store.path.read_bytes()
    with pytest.raises(bots.BotError, match="conflict"):
        service.remove(bot["bot_id"], 2)
    assert service.store.path.read_bytes() == before
    service.remove(bot["bot_id"], 1)
    assert _states(service) == {
        main: "released",
        task: "released",
        group: "bound",
        foreign: "bound",
    }
    assert _grants(service) == [(other["bot_id"], folder)]


def test_workspace_reset_releases_and_drops_old_grant_rows_of_only_its_bots(
    service: bots.BotService,
) -> None:
    bot, other = _bot(service), _bot(service)
    folder = _vault(service, kind="code")
    _grant(service, bot["bot_id"], folder)
    _grant(service, other["bot_id"], folder)
    mine = _copy(service, bot["bot_id"], folder, session_id=_id())
    theirs = _copy(service, other["bot_id"], folder, session_id=_id())
    service.reset(bot["workspace_id"])
    assert _states(service) == {mine: "released", theirs: "bound"}
    assert _grants(service) == [(other["bot_id"], folder)]


def test_group_removal_releases_its_copies_before_membership_and_only_after_cas(
    service: bots.BotService,
) -> None:
    bot = _bot(service)
    folder = _vault(service, kind="code")
    member = _id()
    thread = _group(service, bot["workspace_id"], [member])
    kept = _group(service, bot["workspace_id"], [member])
    copy = _copy(service, bot["bot_id"], folder, thread_id=thread)
    other = _copy(service, bot["bot_id"], folder, thread_id=kept)
    threads = BotThreadService(service.store, service.workspaces)
    with pytest.raises(bots.BotError, match="conflict"):
        threads.remove(bot["workspace_id"], thread, 2)
    assert _states(service) == {copy: "bound", other: "bound"}
    assert service.store.sessions_using_worktree(copy) == [member]
    assert threads.remove(bot["workspace_id"], thread, 1) == {"removed": True}
    assert _states(service) == {copy: "released", other: "bound"}
    assert service.store.sessions_using_worktree(copy) == []


def test_threads_exclude_known_routine_origin_after_prune_and_keep_unknown_history(
    service: bots.BotService,
) -> None:
    bot = _bot(service)
    routine, unknown, interactive = _id(), _id(), _id()
    for session_id in (routine, unknown, interactive):
        _bind_chat(service, {**bot, "chat_session_id": session_id})
    attempt = _attempt(service, _routine(service, bot))
    _bind_chat(service, {**bot, "chat_session_id": attempt.session_id})
    with service.store._connection(write=True) as connection:
        connection.executemany(
            "UPDATE session_profile_bindings SET launch_origin=? WHERE session_id=?",
            [
                ("routine", routine),
                ("routine", attempt.session_id),
                ("interactive", interactive),
            ],
        )
    listed = {row["session_id"] for row in service.threads(bot["bot_id"])["threads"]}
    assert listed == {unknown, interactive}
    with service.store._connection(write=True) as connection:  # attempt retention pruned
        connection.execute("DELETE FROM task_attempts")
    assert service.store.profile_launch_origin(attempt.session_id) == "routine"
    listed = {row["session_id"] for row in service.threads(bot["bot_id"])["threads"]}
    assert listed == {unknown, interactive}
    assert service.store.profile_launch_origin(unknown) == "unknown"


def _api() -> Any:
    """`tests.messaging.test_bots_api`, which imports this module, so it is imported late."""
    from tests.messaging import test_bots_api

    return test_bots_api


def _app(rig: Any, copies_released: Callable[[], None] | None = None) -> Starlette:
    """The rig's Bot routes, with the post-commit release callback when one is given."""
    api = _api()
    return Starlette(
        routes=bots_api.bot_routes(
            rig.service,
            authorized=lambda request: (
                request.headers.get("authorization") == api.BEARER["Authorization"]
            ),
            origins=frozenset({api.ORIGIN}),
            workers=rig.workers,
            admission_lock=rig.lock,
            prepare_chat=rig.prepare_chat,
            chat_status=rig.chat_status,
            busy=lambda session_id: session_id in rig.busy_chats,
            scheduler_status=lambda: {"state": "running", "attended": True, "paused": False},
            delivery_status=rig.delivery_status,
            set_delivery=rig.set_delivery,
            revoke=rig.revoke,
            wake=rig.wake,
            copies_released=copies_released,
        )
    )


@pytest.fixture
def rig(service: bots.BotService) -> Any:
    return _api().Rig(service)


@pytest.mark.parametrize("action", ["delete", "reset"])
async def test_removal_keeps_the_mark_shared_by_a_thread(
    rig: Any, service: bots.BotService, action: str
) -> None:
    api = _api()
    bot = rig.bot
    workspace = bot["workspace_id"]
    peer_bot = _bot(service, workspace_id=workspace)
    reader = _owned_chat(service, bot)
    peer = _owned_chat(service, peer_bot)
    thread = _group_member(service, bot, reader)
    with service.store._connection(write=True) as connection:
        connection.execute("INSERT INTO bot_thread_sessions VALUES (?,?)", (thread, peer))
    learning = BotLearning(
        service.store,
        service.workspaces,
        service,
        cast(Any, None),
        VaultService(service.workspaces),
        service.store.path.parent,
        tasks=set(),
    )
    store = learning.episodes
    info = store.session(reader)
    assert info is not None
    store.mark_tainted(reader, info, "web", _STAMP)
    fence = learning.fence(
        peer, mcp_off=lambda _: McpOff(all=False, names=frozenset()), own=lambda _: frozenset()
    )
    assert fence is not None and store.tainted(peer)
    path = Path(service.workspaces.get(workspace).root.display) / "CLAUDE.md"
    call = cast(HookInput, {"tool_name": "Write", "tool_input": {"file_path": str(path)}})
    context = cast(HookContext, {"signal": None})
    before = cast(dict[str, Any], await fence.fence(call, "first", context))
    assert before["hookSpecificOutput"]["permissionDecisionReason"] == MSG_TAINTED
    with TestClient(_app(rig)) as client:
        if action == "delete":
            response = client.request(
                "DELETE",
                f"{api.BASE}/{bot['bot_id']}",
                headers=api.WRITE,
                json={"expected_state_revision": bot["state_revision"]},
            )
        else:
            response = client.post(
                api.BASE + "/reset", headers=api.WRITE, json={"workspace_id": workspace}
            )
    assert response.status_code == 200
    after = cast(dict[str, Any], await fence.fence(call, "second", context))
    assert after["hookSpecificOutput"]["permissionDecisionReason"] == MSG_TAINTED
    assert store.tainted(peer)
    if action == "reset":
        peer_bot = _bot(service, workspace_id=workspace)
    assert store.tainted_sessions(peer_bot["bot_id"]) == [
        {"session_id": reader, "sources": "web", "tainted_at": _STAMP, "removed_bot": True}
    ]
    assert store.tainted_sessions(_bot(service)["bot_id"]) == []
    assert learning.untaint(reader) and not store.tainted(peer)
    assert await fence.fence(call, "third", context) == {}


def test_the_grant_route_answers_as_an_unknown_action_and_writes_nothing(rig: Any) -> None:
    api = _api()
    folder = _vault(rig.service, kind="code")
    body = {"expected_state_revision": 1, "workspace_id": folder}
    path = f"{api.BASE}/{rig.bot['bot_id']}"
    before = rig.service.store.path.read_bytes()
    with TestClient(_app(rig)) as client:
        granted = client.post(f"{path}/code-folder", headers=api.WRITE, json=body)
        unknown = client.post(f"{path}/nonsense", headers=api.WRITE, json=body)
    assert (granted.status_code, granted.content) == (unknown.status_code, unknown.content)
    assert granted.status_code == 404 and granted.json()["error"]["code"] == "not_found"
    assert granted.headers["cache-control"] == "no-store"
    assert rig.service.store.path.read_bytes() == before and _grants(rig.service) == []
    assert rig.service.record(rig.bot["bot_id"])["state_revision"] == 1


def test_a_list_opens_the_store_once_however_many_bots_it_names(
    service: bots.BotService, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Each open parses the whole schema again, and one Bot takes several reads."""
    opened: list[bool] = []
    original = service.store._open  # noqa: SLF001 - counts real opens

    def counting(*args: Any, **kwargs: Any) -> Any:
        opened.append(kwargs["write"])
        return original(*args, **kwargs)

    created = [_bot(service) for _ in range(3)]
    alone = [service.get(bot["bot_id"]) for bot in created]
    monkeypatch.setattr(service.store, "_open", counting)

    listed = service.list()

    assert sorted(b["bot_id"] for b in listed) == sorted(b["bot_id"] for b in alone)
    assert all(row in listed for row in alone)
    assert opened == [False]


def test_the_list_route_names_the_projects_and_no_code_folder(rig: Any) -> None:
    api = _api()
    folder = _vault(rig.service, kind="code")
    rig.service.store.ensure_project(folder, ["synthetic"], _STAMP)
    _grant(rig.service, rig.bot["bot_id"], folder)
    with TestClient(_app(rig)) as client:
        listed = client.get(api.BASE, headers=api.BEARER)
        detail = client.get(f"{api.BASE}/{rig.bot['bot_id']}", headers=api.BEARER)
    assert listed.status_code == 200 and detail.status_code == 200
    assert set(listed.json()) == {"bots", "scheduler", "projects"}
    assert listed.json()["projects"] == [{"workspace_id": folder, "slug": "synthetic"}]
    assert "code_folder" not in listed.json()["bots"][0]
    assert "code_folder" not in detail.json()["bot"] and "projects" not in detail.json()


def test_release_callback_runs_after_each_committed_deletion_only(rig: Any) -> None:
    api = _api()
    service = rig.service
    released: list[dict[str, str]] = []
    folder = _vault(service, kind="code")
    main = _copy(service, rig.bot["bot_id"], folder, session_id=rig.bot["chat_session_id"])
    thread = _group(service, rig.bot["workspace_id"], [_id()])
    shared = _copy(service, rig.bot["bot_id"], folder, thread_id=thread)
    reset_bot = _bot(service)
    reset_copy = _copy(service, reset_bot["bot_id"], folder, session_id=_id())
    thread_path = f"/api/v2/bot-threads/{rig.bot['workspace_id']}/{thread}"
    with TestClient(_app(rig, lambda: released.append(_states(service)))) as client:
        stale = client.request(
            "DELETE", thread_path, headers=api.WRITE, json={"expected_revision": 2}
        )
        assert stale.status_code == 409 and released == []
        assert client.request(
            "DELETE", thread_path, headers=api.WRITE, json={"expected_revision": 1}
        ).json() == {"removed": True}
        assert released == [{main: "bound", shared: "released", reset_copy: "bound"}]
        bot_path = f"{api.BASE}/{rig.bot['bot_id']}"
        stale = client.request(
            "DELETE", bot_path, headers=api.WRITE, json={"expected_state_revision": 2}
        )
        assert stale.status_code == 409 and len(released) == 1
        assert (
            client.request(
                "DELETE", bot_path, headers=api.WRITE, json={"expected_state_revision": 1}
            ).status_code
            == 200
        )
        assert released[-1] == {main: "released", shared: "released", reset_copy: "bound"}
        reset = client.post(
            api.BASE + "/reset", headers=api.WRITE, json={"workspace_id": reset_bot["workspace_id"]}
        )
    assert reset.status_code == 200 and len(released) == 3
    assert released[-1] == {main: "released", shared: "released", reset_copy: "released"}


def test_removing_a_later_verifier_does_not_restore_a_stale_proof(service: bots.BotService) -> None:
    from tests.messaging.test_card_runs import _seed

    first = _bot(service)
    last = _bot(service, workspace_id=first["workspace_id"])
    with service.store._connection(write=True) as db:
        for bot, verdict, key in [(first, "PROVEN", "a"), (last, "NOT PROVEN", "b")]:
            _seed(
                db,
                workspace_id=bot["workspace_id"],
                bot_id=bot["bot_id"],
                state="ended",
                ended_at=_STAMP,
                kind="check",
                review_key=key * 64,
                proof_key="c" * 64,
                verdict=verdict,
            )
    service.remove(last["bot_id"], 1)
    [row] = service.get(first["bot_id"])["card_runs"]
    assert "verdict" not in row


@pytest.mark.parametrize("status", ["merging", "queued", "postcheck", "trunk_red", "reverting"])
def test_remove_and_prune_preserve_project_hold_without_reusing_verdict(
    service: bots.BotService, monkeypatch: pytest.MonkeyPatch, status: str
) -> None:
    bot = _bot(service)
    session_id = _owned_chat(service, bot)
    with service.store._connection(write=True) as db:
        card_runs.bind_run(
            db,
            bot_id=bot["bot_id"],
            session_id=session_id,
            ref="kanban/fix.md",
            kind="task",
            thread_id=None,
            now=_STAMP,
        )
        db.execute(
            "UPDATE card_runs SET state='ended',ended_at=?,kind='check',review_key=?,"
            "verdict='PROVEN',landing=?,landing_pr=14,landing_project='abc'",
            (_STAMP, "c" * 64, status),
        )
    service.remove(bot["bot_id"], 1)
    monkeypatch.setattr(card_runs, "MAX_CARD_RUNS", 0)
    with service.store._connection(write=True) as db:
        card_runs.prune(db, bot["workspace_id"])
        row = db.execute(
            "SELECT verdict,landing,landing_pr,landing_project FROM card_runs"
        ).fetchone()
        assert tuple(row) == (None, status, 14, "abc")


@pytest.mark.parametrize("stopped", [False, True])
def test_a_new_verifier_can_check_again_after_the_old_one_is_removed(
    service: bots.BotService, stopped: bool
) -> None:
    from tests.messaging.test_card_runs import _seed

    old = _bot(service)
    workspace = old["workspace_id"]
    new = _bot(service, workspace_id=workspace)
    ref = "kanban/review.md"
    review = "c" * 64
    with service.store._connection(write=True) as db:
        _seed(
            db,
            workspace_id=workspace,
            bot_id=old["bot_id"],
            card_key=card_key(workspace, ref),
            ref=ref,
            kind="check",
            state="ended",
            ended_at=_STAMP,
            review_key=review,
            proof_key="a" * 64,
            verdict="PROVEN",
            owner_stopped=1 if stopped else None,
        )
    service.remove(old["bot_id"], 1)

    def claim() -> None:
        with service.store._connection(write=True) as db:
            card_claims.claim_run(
                db,
                bot_id=new["bot_id"],
                session_id=_id(),
                ref=ref,
                kind="check",
                review_key=review,
                now=_STAMP,
            )

    if stopped:
        with pytest.raises(card_runs.CardRunError, match="checked"):
            claim()
    else:
        claim()
    with service.store._connection() as db:
        kept = db.execute("SELECT verdict FROM card_runs WHERE bot_id=?", (old["bot_id"],))
        assert [row[0] for row in kept] == [None]


def test_a_bot_chat_of_an_unknown_agent_holds_back_landing(service: bots.BotService) -> None:
    bot = _bot(service)
    session = _owned_chat(service, bot)
    with service.store._connection(write=True) as db:
        db.execute("UPDATE sessions SET mode='ask' WHERE session_id=?", (session,))
        db.execute(
            "UPDATE session_profile_bindings SET runtime='unknown' WHERE session_id=?", (session,)
        )
        assert bots.unchecked_bots(db, bot["workspace_id"])


def test_landing_uses_the_agents_checked_modes(
    service: bots.BotService, monkeypatch: pytest.MonkeyPatch
) -> None:
    bot = _bot(service)
    session = _owned_chat(service, bot)
    with service.store._connection(write=True) as db:
        db.execute("UPDATE sessions SET mode='ask' WHERE session_id=?", (session,))
        db.execute(
            "UPDATE session_profile_bindings SET runtime='codex' WHERE session_id=?", (session,)
        )
        assert CODEX.bots is not None
        launch = replace(CODEX.bots, checked=frozenset({"full_access"}))
        monkeypatch.setattr(roster, "CODEX", replace(CODEX, bots=launch))
        assert bots.unchecked_bots(db, bot["workspace_id"])
        db.execute("DELETE FROM sessions WHERE session_id=?", (session,))
        assert bots.unchecked_bots(db, bot["workspace_id"])


def test_only_an_unchecked_codex_chat_of_the_vaults_bots_counts(service: bots.BotService) -> None:
    bot = _bot(service)
    workspace = bot["workspace_id"]
    session = _owned_chat(service, bot)

    def unchecked(mode: str, runtime: str = "codex") -> bool:
        with service.store._connection(write=True) as db:
            db.execute("UPDATE sessions SET mode=? WHERE session_id=?", (mode, session))
            db.execute(
                "UPDATE session_profile_bindings SET runtime=? WHERE session_id=?",
                (runtime, session),
            )
        with service.store._connection() as db:
            return bots.unchecked_bots(db, workspace)

    assert not unchecked("auto", "claude")
    assert not unchecked("full_access")
    assert not unchecked("ask")
    assert unchecked("auto_review")
    assert unchecked("something else")
    with service.store._connection() as db:
        assert not bots.unchecked_bots(db, _vault(service))
    service.remove(bot["bot_id"], 1)
    with service.store._connection() as db:
        assert not bots.unchecked_bots(db, workspace)


@pytest.mark.parametrize("landing", [None, "merged"], ids=["plain", "code"])
@pytest.mark.parametrize("removed", ["writer", "verifier", "chatter"])
def test_a_closed_card_stays_closed_whatever_bot_is_removed(
    service: bots.BotService, landing: str | None, removed: str
) -> None:
    from tests.messaging.test_card_runs import _seed

    workspace = None
    made = {}
    for name in ("writer", "verifier", "chatter", "ops", "fresh"):
        made[name] = _bot(service, workspace_id=workspace) if workspace else _bot(service)
        workspace = made[name]["workspace_id"]
    ref = "kanban/release.md"
    project = "project/demo, " if landing else ""
    source = (
        f"---\nstatus: STATUS\ntags: [{project}owner/writer]\n---\n## Request\nA note.\n"
        "## Done when\n- [x] A note\n## Handoff\n- 2026-12-20 \u00b7 writer \u00b7 review\n"
    )
    text = source.replace("STATUS", "review")
    key = digest(handoff_key_text(text) or "")
    same = {
        "workspace_id": workspace,
        "card_key": card_key(workspace, ref),
        "ref": ref,
        "state": "ended",
        "ended_at": _STAMP,
    }
    proof = proof_key(text)
    with service.store._connection(write=True) as db:
        _seed(db, **same, bot_id=made["writer"]["bot_id"], proof_key=proof)
        check = _seed(
            db,
            **same,
            bot_id=made["verifier"]["bot_id"],
            kind="check",
            review_key=key,
            proof_key=proof,
            verdict="PROVEN",
            landing=landing,
        )["run_id"]
        # A later discussion that named the card.
        _seed(db, **same, bot_id=made["chatter"]["bot_id"], kind="thread", thread_id=_id())
    service.remove(made[removed]["bot_id"], 1)
    team = {
        "ops": made["ops"],
        "writer": made["writer"],
        "verifier": made["fresh" if removed == "verifier" else "verifier"],
    }
    if removed == "writer":
        del team["writer"]

    def next_step(status: str) -> str | None:
        tags = ("project/demo",) * bool(landing) + ("owner/writer",)
        with service.store._connection() as db:
            db.row_factory = sqlite3.Row
            history = [
                dict(row) for row in db.execute("SELECT * FROM card_runs ORDER BY rowid DESC")
            ]
        note = source.replace("STATUS", status)
        action = choose(
            workspace, Card(ref, "Release", status, tags, datetime.now(UTC)), note, team, history
        )
        return action.kind if action else None

    assert next_step("done") is None
    # In review, only a lost proof asks for a new check. A merged card has nothing left to prove.
    assert next_step("review") == ("check" if removed == "verifier" and not landing else None)
    with service.store._connection() as db:
        verdict = db.execute("SELECT verdict FROM card_runs WHERE run_id=?", (check,)).fetchone()
        assert tuple(verdict) == (None if removed == "verifier" else "PROVEN",)
        landable = db.execute(
            f"SELECT 1 FROM card_runs r WHERE {card_landing._ELIGIBLE}"
        ).fetchall()
        assert not landable or removed != "verifier"


@pytest.mark.parametrize(
    "landing",
    [
        None,
        "waiting",
        "merging",
        "queued",
        "postcheck",
        "trunk_red",
        "reverting",
        "merged",
        "merged_other",
    ],
)
def test_a_removed_verifiers_landing_stays_listed_until_it_is_settled(
    service: bots.BotService, landing: str | None
) -> None:
    from tests.messaging.test_card_runs import _seed

    writer = _bot(service)
    vault = writer["workspace_id"]
    old, new, ops = (_bot(service, workspace_id=vault) for _ in range(3))
    ref = "kanban/release.md"
    note = (
        "---\nstatus: review\ntags: [project/demo, owner/writer]\n---\n## Request\nA note.\n"
        "## Done when\n- [x] A note\n## Handoff\n- 2026-12-20 \u00b7 writer \u00b7 review\n"
    )
    same = {
        "workspace_id": vault,
        "card_key": card_key(vault, ref),
        "ref": ref,
        "state": "ended",
        "ended_at": _STAMP,
        "proof_key": proof_key(note),
    }
    key = digest(handoff_key_text(note) or "")
    with service.store._connection(write=True) as db:
        _seed(db, **same, bot_id=writer["bot_id"])
        check = {**same, "kind": "check", "review_key": key}
        session = _seed(
            db,
            **check,
            bot_id=old["bot_id"],
            verdict="PROVEN",
            landing=landing,
            landing_pr=41 if landing else None,
        )["session_id"]
    service.remove(old["bot_id"], 1)

    def listed() -> dict[str, Any]:
        with service.store._connection() as db:
            [item] = card_runs.kanban_runs(db, vault, (ref,))
        return item

    def next_step() -> str | None:
        with service.store._connection() as db:
            db.row_factory = sqlite3.Row
            rows = db.execute("SELECT * FROM card_runs ORDER BY rowid DESC").fetchall()
        shown = Card(ref, "Release", "review", ("project/demo", "owner/writer"), datetime.now(UTC))
        team = {"writer": writer, "verifier": new, "ops": ops}
        action = choose(vault, shown, note, team, [dict(row) for row in rows])
        return action.kind if action else None

    if landing in (None, "waiting"):
        # Nothing was submitted, so its landing ended with the proof. The new Verifier checks.
        assert listed()["bot_id"] == writer["bot_id"]
        assert next_step() == "check"
        with service.store._connection(write=True) as db:
            fresh = _seed(db, **check, bot_id=new["bot_id"], verdict="PROVEN")["run_id"]
        item = listed()
        assert (item["bot_id"], item["run"]["run_id"]) == (new["bot_id"], fresh)
        assert "removed" not in item
        return
    item = listed()
    assert {k: v for k, v in item.items() if k != "run"} == {
        "bot_id": old["bot_id"],
        "workspace_id": vault,
        "removed": True,
    }
    shown = item["run"]
    assert (shown["session_id"], shown["landing"], shown["landing_pr"]) == (session, landing, 41)
    assert "verdict" not in shown and "run_id" not in shown  # its proof is gone
    assert shown.get("closing") == (False if landing == "merged" else None)
    assert next_step() is None
    # A later assignment takes over the card, as it does for a seated Bot.
    with service.store._connection(write=True) as db:
        _seed(db, **{**same, "bot_id": writer["bot_id"], "kind": "fix", "review_key": key})
    assert listed()["bot_id"] == writer["bot_id"]
    service.remove(writer["bot_id"], 1)
    with service.store._connection() as db:
        left = card_runs.kanban_runs(db, vault, (ref,))
    # An unsettled merge still shows. A settled one says nothing about the newer work.
    assert [entry["run"]["landing"] for entry in left] == (
        [] if landing in ("merged", "merged_other") else [landing]
    )


def test_removed_routines_past_the_limit_leave_the_bots_page_open(
    service: bots.BotService,
) -> None:
    bot = _bot(service)
    removed = [_routine(service, bot, enabled=False) for _ in range(MAX_ROUTINES)]
    for routine_id in removed:
        service.routines.archive(routine_id, _id(), 1)
    live = _routine(service, bot)

    (row,) = service.list()
    assert len(row["routine_ids"]) == MAX_ROUTINES  # the window takes no more
    assert live in row["routine_ids"]
