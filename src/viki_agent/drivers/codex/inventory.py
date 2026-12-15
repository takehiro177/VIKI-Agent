"""Read-only inventory of one active Codex thread. Never forward endpoints or schemas."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from pathlib import Path

from viki_agent.drivers.codex.transport import CodexRPC, CodexRPCError, matches_folder

_STATUS = {
    "connected": "connected",
    "authenticationRequired": "needs-auth",
    "starting": "pending",
    "notStarted": "pending",
    "disabled": "disabled",
    "failed": "failed",
    "cancelled": "failed",
}


async def _servers(rpc: CodexRPC, thread: str) -> list[dict[str, object]]:
    rows: list[dict[str, object]] = []
    seen: set[str] = set()
    params = {"threadId": thread, "detail": "toolsAndAuthOnly", "limit": 64}
    for _ in range(4):
        page = await rpc.call("mcpServerStatus/list", params)
        items = page.get("data")
        if not isinstance(items, list):
            raise ValueError
        for server in items:
            if not isinstance(server, dict):
                raise ValueError
            name = server.get("name")
            state = server.get("runtimeStatus")
            tools = server.get("tools")
            if not isinstance(name, str) or not name or name in seen or not isinstance(tools, dict):
                raise ValueError
            seen.add(name)
            if len(seen) > 64:
                raise ValueError
            if state is None and server.get("authStatus") == "notLoggedIn":
                state = "authenticationRequired"
            if not isinstance(state, str) or state not in _STATUS:
                # An auth status without a runtime result does not prove a connection.
                raise ValueError
            rows.append({"name": name, "status": _STATUS[state], "tools": sorted(tools)[:256]})
        cursor = page.get("nextCursor")
        if cursor is None:
            return rows
        if not isinstance(cursor, str) or not cursor or cursor == params.get("cursor"):
            raise ValueError
        params = {**params, "cursor": cursor}
    raise ValueError


async def _skills(rpc: CodexRPC, cwd: Path) -> tuple[list[str], dict[str, object]]:
    result = await rpc.call("skills/list", {"cwds": [str(cwd)]})
    groups = result.get("data")
    if not isinstance(groups, list) or len(groups) != 1:
        raise ValueError
    group = groups[0]
    if (
        not isinstance(group, dict)
        or not matches_folder(cwd, group.get("cwd"))
        or not isinstance(group.get("errors", []), list)
    ):
        raise ValueError
    skills = group.get("skills")
    if not isinstance(skills, list):
        raise ValueError
    rows: dict[str, dict[str, object]] = {}
    enabled_count = 0
    for skill in skills:
        if not isinstance(skill, dict) or not isinstance(skill.get("enabled"), bool):
            raise ValueError
        name = skill.get("name")
        if not isinstance(name, str) or not name:
            raise ValueError
        if skill["enabled"]:
            enabled_count += 1
            # Keep the first enabled result for each name. Paths and instructions
            # stay inside Codex. The inventory API filters all display text.
            rows.setdefault(
                name,
                {
                    "name": name,
                    "description": skill.get("shortDescription") or skill.get("description"),
                    "scope": skill.get("scope"),
                },
            )
    names = sorted(rows)[:256]
    return names, {
        "rows": [rows[name] for name in names],
        "partial": bool(group.get("errors")) or enabled_count > len(names),
    }


async def read_inventory(rpc: CodexRPC, thread: str, cwd: Path) -> dict[str, object]:
    """A partial response must not replace an unknown count with a reported zero."""
    reasons: dict[str, str] = {}
    result: dict[str, object] = {"reasons": reasons}
    for part in ("mcp_servers", "skills"):
        try:
            async with asyncio.timeout(4):
                if part == "mcp_servers":
                    result[part] = await _servers(rpc, thread)
                else:
                    result[part], result["skill_details"] = await _skills(rpc, cwd)
        except (CodexRPCError, TimeoutError) as exc:
            reasons[part] = (
                "timeout"
                if isinstance(exc, TimeoutError) or exc.reason == "timeout"
                else "unavailable"
            )
        except TypeError, ValueError:
            reasons[part] = "unrecognized"
    result["observed_at"] = datetime.now(UTC).isoformat()
    return result
