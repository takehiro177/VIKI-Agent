"""Synthetic inventories from an active Codex thread, with no live provider."""

from pathlib import Path
from unittest.mock import AsyncMock, Mock, call

import pytest

from viki_agent.conversations.inventory_api import sanitize
from viki_agent.drivers.codex.inventory import read_inventory
from viki_agent.drivers.codex.transport import CodexRPC, CodexRPCError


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
        call("skills/list", {"cwds": [str(tmp_path)]}),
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
