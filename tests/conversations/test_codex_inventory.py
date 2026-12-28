"""Synthetic Codex inventories before and during a thread, with no live provider."""

from __future__ import annotations

import asyncio
from pathlib import Path
from unittest.mock import AsyncMock, Mock, call

import pytest

from tests.conversations.test_codex_sessions import NATIVE_ID, _client, _mutate, _open
from tests.profiles.test_profile_launch_api import AUTH, HANG_GUARD_S, WRITE, Rig, authed, ident
from tests.test_codex_driver import _call, _hello, _notify, _reply, _setup, _spawn, _start_result
from viki_agent.conversations import codex
from viki_agent.conversations.drafts import draft_scope
from viki_agent.conversations.inventory_api import sanitize
from viki_agent.drivers.base import StartError
from viki_agent.drivers.codex import chats
from viki_agent.drivers.codex.driver import CodexDriver
from viki_agent.drivers.codex.inventory import read_inventory
from viki_agent.drivers.codex.transport import CodexRPC, CodexRPCError


@pytest.mark.parametrize("folder", ["project", "other"])
async def test_preview_skills_only_queries_the_selected_folder_without_a_thread(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, folder: str
) -> None:
    cwd = tmp_path / "project"
    cwd.mkdir()
    (tmp_path / "other").mkdir()
    group = {
        "cwd": str(tmp_path / folder),
        "skills": [
            {"name": "hidden", "enabled": False},
            {"name": "daily", "enabled": True, "scope": "repo", "path": "private"},
        ],
        "errors": [{"message": "private"}],
    }
    monkeypatch.setattr(codex, "find_cli", lambda: tmp_path / "codex.exe")
    spawner = _spawn(
        monkeypatch,
        [*_hello(tmp_path), _call(2, "skills/list"), _reply(2, {"data": [group]})],
        tmp_path,
    )
    result = await codex.CodexConversations(tmp_path / "data").preview_skills(cwd)
    (child,) = spawner.children
    assert child.released
    calls = child.process.replayer.seen
    assert [frame["method"] for frame in calls] == ["initialize", "initialized", "skills/list"]
    assert calls[-1]["params"] == {"cwds": [str(cwd)], "forceReload": True}
    if folder == "other":
        assert result is None
    else:
        assert result == {
            "skills": ["daily"],
            "skill_details": {
                "rows": [{"name": "daily", "description": None, "scope": "repo"}],
                "partial": True,
            },
        }


@pytest.mark.parametrize("failure", ["timeout", "refused", "cancelled"])
async def test_preview_skills_closes_the_reader_on_failure(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, failure: str
) -> None:
    async def pending() -> None:
        await asyncio.Event().wait()

    rpc = Mock(spec=CodexRPC)
    monkeypatch.setattr(codex, "find_cli", lambda: tmp_path / "codex.exe")
    monkeypatch.setattr(codex, "CodexRPC", Mock(return_value=rpc))
    if failure == "timeout":
        monkeypatch.setattr(codex, "_LIST_DEADLINE_S", 0)
        rpc.open.side_effect = pending
    elif failure == "refused":
        rpc.call.side_effect = CodexRPCError("refused")
    else:
        rpc.call.side_effect = asyncio.CancelledError()
    service = codex.CodexConversations(tmp_path)
    async with asyncio.timeout(HANG_GUARD_S):
        if failure == "cancelled":
            with pytest.raises(asyncio.CancelledError):
                await service.preview_skills(tmp_path)
        else:
            assert await service.preview_skills(tmp_path) is None
    rpc.open.assert_awaited_once()
    assert rpc.call.await_count == (0 if failure == "timeout" else 1)
    rpc.close.assert_awaited_once()


def test_skill_metadata_is_scoped_to_admitted_names_and_filtered() -> None:
    given = {
        "skills": ["daily"],
        "skill_details": {
            "rows": [
                {"name": "hidden", "description": "other", "scope": "repo"},
                {"name": "daily", "description": "a" * 257, "scope": "private folder"},
                {"name": "daily", "description": "duplicate", "scope": "user"},
            ],
            "partial": False,
        },
    }
    assert sanitize(given)["skill_details"] == {
        "rows": [{"name": "daily", "description": None, "scope": None}],
        "partial": True,
    }


@pytest.mark.asyncio
async def test_skill_errors_keep_valid_rows_without_exposing_details(tmp_path: Path) -> None:
    rpc = Mock(spec=CodexRPC)
    group = {
        "cwd": str(tmp_path),
        "skills": [{"name": "organize", "enabled": True}],
        "errors": [{"path": "private file", "message": "private details"}],
    }
    rpc.call = AsyncMock(side_effect=[{"data": []}, {"data": [group]}])
    raw = await read_inventory(rpc, "active", tmp_path)
    assert "private" not in repr(raw)
    safe = sanitize(raw)
    assert safe["skills"] == ["organize"]
    assert safe["skill_details"] == {
        "rows": [{"name": "organize", "description": None, "scope": None}],
        "partial": True,
    }


@pytest.mark.asyncio
async def test_only_safe_skill_details_and_runtime_state_reach_the_chat(tmp_path: Path) -> None:
    rpc = Mock(spec=CodexRPC)
    rpc.call = AsyncMock(
        side_effect=[
            {
                "data": [
                    {
                        "name": "notes",
                        "runtimeStatus": "connected",
                        "tools": {"read": {"description": "private details"}, "list": {}},
                        "url": "private endpoint",
                    }
                ],
                "nextCursor": "second",
            },
            {"data": [{"name": "tasks", "authStatus": "notLoggedIn", "tools": {}}]},
            {
                "data": [
                    {
                        "cwd": str(tmp_path),
                        "skills": [
                            {
                                "name": "organize",
                                "enabled": True,
                                "path": "private file",
                                "description": "Sort notes",
                                "scope": "repo",
                            },
                            {"name": "hidden", "enabled": False},
                            {"name": "organize", "enabled": True},
                        ],
                    }
                ]
            },
        ]
    )
    raw = await read_inventory(rpc, "active", tmp_path)
    assert "private" not in repr(raw)
    assert raw["mcp_servers"] == [
        {"name": "notes", "status": "connected", "tools": ["list", "read"]},
        {"name": "tasks", "status": "needs-auth", "tools": []},
    ]
    assert sanitize(raw)["skills"] == ["organize"]
    assert sanitize(raw)["skill_details"] == {
        "rows": [{"name": "organize", "description": "Sort notes", "scope": "repo"}],
        "partial": True,
    }
    params = {"threadId": "active", "detail": "toolsAndAuthOnly", "limit": 64}
    assert rpc.call.await_args_list == [
        call("mcpServerStatus/list", params),
        call("mcpServerStatus/list", {**params, "cursor": "second"}),
        call("skills/list", {"cwds": [str(tmp_path)], "forceReload": True}),
    ]


@pytest.mark.asyncio
@pytest.mark.parametrize(
    ("reply", "reason"),
    [
        (CodexRPCError("timeout"), "timeout"),
        ({"data": [{"name": "notes", "authStatus": "oAuth", "tools": {}}]}, "unrecognized"),
        ({"data": [], "nextCursor": ""}, "unrecognized"),
    ],
)
async def test_unknown_mcp_preserves_reported_empty_skills(tmp_path: Path, reply, reason) -> None:
    rpc = Mock(spec=CodexRPC)
    rpc.call = AsyncMock(side_effect=[reply, {"data": [{"cwd": str(tmp_path), "skills": []}]}])
    raw = await read_inventory(rpc, "active", tmp_path)
    assert raw["reasons"] == {"mcp_servers": reason}
    assert sanitize(raw)["mcp_servers"] is None
    assert sanitize(raw)["skills"] == []


@pytest.mark.asyncio
async def test_wrong_skill_root_preserves_reported_empty_servers(tmp_path: Path) -> None:
    rpc = Mock(spec=CodexRPC)
    rpc.call = AsyncMock(
        side_effect=[{"data": []}, {"data": [{"cwd": str(tmp_path.parent), "skills": []}]}]
    )
    raw = await read_inventory(rpc, "active", tmp_path)
    assert raw["reasons"] == {"skills": "unrecognized"}
    assert sanitize(raw)["skills"] is None
    assert sanitize(raw)["mcp_servers"] == []


@pytest.mark.asyncio
async def test_a_slow_server_does_not_delay_starting_the_skills_scan(tmp_path: Path) -> None:
    rpc = Mock(spec=CodexRPC)
    scanning = asyncio.Event()

    async def reply(method: str, params: dict) -> dict:
        if method == "skills/list":
            scanning.set()
            return {"data": [{"cwd": str(tmp_path), "skills": []}]}
        await scanning.wait()
        return {"data": []}

    rpc.call = AsyncMock(side_effect=reply)
    report = await read_inventory(rpc, "active", tmp_path)
    assert report["mcp_servers"] == report["skills"] == []


@pytest.mark.asyncio
async def test_tool_caps_and_discovery_failures_are_distinct_from_empty(tmp_path: Path) -> None:
    rpc = Mock(spec=CodexRPC)
    rpc.call = AsyncMock(
        side_effect=[
            {
                "data": [
                    {
                        "name": "large",
                        "runtimeStatus": "connected",
                        "tools": {str(i): {"name": f"tool_{i}"} for i in range(257)},
                    },
                    {
                        "name": "discovering",
                        "runtimeStatus": "starting",
                        "tools": {},
                        "toolsError": "private details",
                    },
                    {"name": "empty", "runtimeStatus": "disabled", "tools": {}},
                ]
            },
            {"data": [{"cwd": str(tmp_path), "skills": []}]},
        ]
    )
    report = await read_inventory(rpc, "active", tmp_path)
    assert "private" not in repr(report)
    rows = sanitize(report)["mcp_servers"]
    assert isinstance(rows, list)
    large, discovering, empty = rows
    assert len(large["tools"]) == 256 and large["tools_omitted"] is True
    assert discovering["status"] == "pending" and discovering["tools"] is None
    assert empty["status"] == "disabled" and empty["tools"] == []


@pytest.mark.asyncio
async def test_inventory_waits_for_resume_and_rechecks_access_before_scanning(
    tmp_path: Path,
) -> None:
    async def removed() -> tuple[Path, ...]:
        raise StartError("bad_request", "Private folder no longer available.")

    driver = CodexDriver(
        tmp_path / "codex.exe",
        tmp_path,
        home=tmp_path / "profile",
        model=None,
        thread_id=NATIVE_ID,
        save_thread=lambda _: None,
        emit=lambda _: None,
        check_roots=removed,
    )
    driver._rpc = rpc = Mock(spec=CodexRPC, active=True)
    assert await driver.inventory() == {
        "reasons": {"mcp_servers": "not_observed", "skills": "not_observed"}
    }
    driver._started = True
    assert await driver.inventory() == {
        "reasons": {"mcp_servers": "unavailable", "skills": "unavailable"}
    }
    rpc.call.assert_not_called()

    # Access can also change while the menu waits for skills/list.
    driver._check_roots = AsyncMock(side_effect=[(), StartError("bad_request", "Removed")])
    rpc.call.return_value = {
        "data": [{"cwd": str(tmp_path), "skills": [{"name": "stale", "enabled": True}]}]
    }
    assert "skills" not in await driver.inventory(skills_only=True)
    rpc.call.assert_awaited_once_with("skills/list", {"cwds": [str(tmp_path)], "forceReload": True})


@pytest.mark.parametrize("resume", [False, True], ids=["new", "resumed"])
def test_live_codex_inventory_and_control_routes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, resume: bool
) -> None:
    rig = Rig(tmp_path)
    sid = ident()
    if resume:
        store = rig.state.store
        store.create_provider_session(
            "codex", sid, draft_scope(rig.vault), None, "2000-01-01", mode="full_access"
        )
        store.bind_provider_thread("codex", sid, NATIVE_ID)
    monkeypatch.setattr(chats, "find_codex_cli", lambda: tmp_path / "codex.exe")
    start = 5 if resume else 4
    server = {
        "name": "viki_vault",
        "source": "viki",
        "runtimeStatus": "connected",
        "serverInfo": {"name": "viki_vault", "version": "1.0", "websiteUrl": "private"},
        "httpUrl": "private",
        "tools": {"mcp__viki_vault__edit_note": {"name": "edit_note", "inputSchema": "private"}},
    }
    skill = {
        "name": "organize",
        "enabled": True,
        "scope": "user",
        "interface": {"shortDescription": "Sort notes", "defaultPrompt": "private"},
        "description": "private",
        "path": "private",
    }
    opening = (
        [
            _call(4, "thread/read"),
            _reply(4, {"thread": {"id": NATIVE_ID, "cwd": str(rig.vault)}}),
            _call(5, "thread/resume"),
        ]
        if resume
        else [_call(4, "thread/start")]
    )
    spawner = _spawn(
        monkeypatch,
        [
            *_setup(tmp_path),
            *opening,
            _reply(start, _start_result(rig.vault)),
            _call(start + 1, "turn/start"),
            _reply(start + 1, {"turn": {"id": "active"}}),
            _call(start + 2, "mcpServerStatus/list"),
            _call(start + 3, "skills/list"),
            _reply(start + 3, {"data": [{"cwd": str(rig.vault), "skills": [skill]}]}),
            _reply(start + 2, {"data": [server]}),
            _notify(
                "turn/completed", threadId=NATIVE_ID, turn={"id": "active", "status": "completed"}
            ),
            _call(start + 4, "mcpServerStatus/list"),
            _call(start + 5, "skills/list"),
            _reply(start + 4, {"data": []}),
            _reply(start + 5, {"data": [{"cwd": str(rig.vault), "skills": []}]}),
            _call(start + 6, "skills/list"),
            _reply(start + 6, {"data": [{"cwd": str(rig.vault), "skills": [skill]}]}),
        ],
        tmp_path,
    )
    base = f"/api/v2/sessions/{sid}"
    with _client(rig) as client, authed(client) as ws:
        opened = _open(ws, sid, existing_only=True) if resume else _open(ws, sid, provider="codex")
        idle = client.get(f"{base}/inventory", headers=AUTH)
        assert idle.status_code == 409 and idle.json()["error"]["code"] == "not_running"
        assert not spawner.children
        frames = _mutate(ws, opened, "turn.send", text="Hello")
        assert frames[-1]["data"]["status"] == "applied"
        response = client.get(f"{base}/inventory", headers=AUTH)
        assert response.status_code == 200 and "private" not in response.text
        report = response.json()
        (row,) = report["mcp_servers"]
        assert (row["name"], row["status"], row["tools"]) == (
            "viki_vault",
            "connected",
            ["edit_note"],
        )
        assert (row["server_name"], row["server_version"]) == ("viki_vault", "1.0")
        assert row["source"] is None  # Even a matching name cannot claim a VIKI-managed launch.
        assert report["skills"] == ["organize"]
        assert report["skill_details"]["rows"][0]["description"] == "Sort notes"
        for action, extra in [("toggle", {"enabled": False}), ("reconnect", {})]:
            denied = client.post(
                f"{base}/mcp/{action}", headers=WRITE, json={"name": "viki_vault", **extra}
            )
            assert denied.status_code == 409
        refreshed = client.get(f"{base}/inventory", headers=AUTH).json()
        assert refreshed["mcp_servers"] == refreshed["skills"] == []
        menu = client.get(f"{base}/inventory?skills=codex", headers=AUTH)
        assert menu.json()["skills"] == ["organize"] and "private" not in menu.text
        assert menu.json()["mcp_servers"] is None
    assert len(spawner.children) == 1
    calls = spawner.children[0].process.replayer.seen
    assert [frame["method"] for frame in calls[-5:]] == [
        "mcpServerStatus/list",
        "skills/list",
        "mcpServerStatus/list",
        "skills/list",
        "skills/list",
    ]
    assert calls[-3]["params"]["threadId"] == NATIVE_ID
    assert calls[-2]["params"] == {"cwds": [str(rig.vault)], "forceReload": True}
    assert calls[-1]["params"] == {"cwds": [str(rig.vault)], "forceReload": True}


def test_failed_live_skills_never_start_a_preview(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    rig, sid = Rig(tmp_path), ident()
    monkeypatch.setattr(chats, "find_codex_cli", lambda: tmp_path / "codex.exe")
    _spawn(
        monkeypatch,
        [
            *_setup(tmp_path),
            _call(4, "thread/start"),
            _reply(4, _start_result(rig.vault)),
            _call(5, "turn/start"),
            _reply(5, {"turn": {"id": "active"}}),
            _notify(
                "turn/completed", threadId=NATIVE_ID, turn={"id": "active", "status": "completed"}
            ),
        ],
        tmp_path,
    )
    live = AsyncMock(return_value=None)
    preview = AsyncMock(return_value={"skills": ["other"]})
    monkeypatch.setattr(CodexDriver, "skills", live)
    monkeypatch.setattr(codex.CodexConversations, "preview_skills", preview)
    with _client(rig) as client, authed(client) as ws:
        opened = _open(ws, sid, provider="codex")
        assert _mutate(ws, opened, "turn.send", text="Hello")[-1]["data"]["status"] == "applied"
        response = client.get(f"/api/v2/sessions/{sid}/inventory?skills=codex", headers=AUTH)
        live.assert_awaited_once()
        preview.assert_not_awaited()
        assert response.status_code == 409 and response.json()["error"]["code"] == "unavailable"
