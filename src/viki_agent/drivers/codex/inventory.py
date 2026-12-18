"""Read-only Codex skills by folder and MCP servers by active thread."""

from __future__ import annotations

import asyncio
from datetime import UTC, datetime
from pathlib import Path

from viki_agent.drivers.base import MAX_INVENTORY_ENTRIES, MAX_INVENTORY_SERVERS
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


def _server(name: str, state: str, server: dict[str, object]) -> dict[str, object]:
    """Keep tool names and public identity only. Discovery failures have no catalog."""
    row: dict[str, object] = {"name": name, "status": _STATUS[state], "tools": None}
    info = server.get("serverInfo")
    if isinstance(info, dict):
        for key in ("name", "version"):
            value = info.get(key)
            if isinstance(value, str):
                row[f"server_{key}"] = value
    if server.get("toolsError") is not None:
        return row
    tools = server.get("tools")
    if not isinstance(tools, dict):
        raise ValueError
    names: set[str] = set()
    for key, tool in tools.items():
        # The map can use qualified keys. The Tool's own name matches a tool call.
        label = tool.get("name", key) if isinstance(tool, dict) else None
        if isinstance(label, str) and label:
            names.add(label)
    listed = sorted(names)[:MAX_INVENTORY_ENTRIES]
    row["tools"] = listed
    if len(tools) > len(listed):
        row["tools_omitted"] = True
    return row


async def _servers(rpc: CodexRPC, thread: str) -> list[dict[str, object]]:
    rows: list[dict[str, object]] = []
    seen: set[str] = set()
    params = {"threadId": thread, "detail": "toolsAndAuthOnly", "limit": MAX_INVENTORY_SERVERS}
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
            if not isinstance(name, str) or not name or name in seen:
                raise ValueError
            seen.add(name)
            if len(seen) > MAX_INVENTORY_SERVERS:
                raise ValueError
            if state is None and server.get("authStatus") == "notLoggedIn":
                state = "authenticationRequired"
            if not isinstance(state, str) or state not in _STATUS:
                # An auth status without a runtime result does not prove a connection.
                raise ValueError
            rows.append(_server(name, state, server))
        cursor = page.get("nextCursor")
        if cursor is None:
            return rows
        if not isinstance(cursor, str) or not cursor or cursor == params.get("cursor"):
            raise ValueError
        params = {**params, "cursor": cursor}
    raise ValueError


def skill_list_params(cwd: Path) -> dict[str, object]:
    return {"cwds": [str(cwd)], "forceReload": True}


def skill_inventory(result: dict[str, object], cwd: Path) -> dict[str, object]:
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
            interface = skill.get("interface")
            short = interface.get("shortDescription") if isinstance(interface, dict) else None
            description = short or skill.get("shortDescription") or skill.get("description")
            # Keep the first enabled result for each name. Paths and instructions
            # stay inside Codex. The inventory API filters all display text.
            rows.setdefault(
                name,
                {
                    "name": name,
                    "description": description if isinstance(description, str) else None,
                    "scope": skill.get("scope"),
                },
            )
    names = sorted(rows)[:MAX_INVENTORY_ENTRIES]
    return {
        "skills": names,
        "skill_details": {
            "rows": [rows[name] for name in names],
            "partial": bool(group.get("errors")) or enabled_count > len(names),
        },
    }


async def read_inventory(
    rpc: CodexRPC, thread: str, cwd: Path, *, skills_only: bool = False
) -> dict[str, object]:
    """A partial response must not replace an unknown count with a reported zero."""
    reasons: dict[str, str] = {}
    result: dict[str, object] = {"reasons": reasons}

    async def read(part: str) -> None:
        try:
            async with asyncio.timeout(4):
                if part == "mcp_servers":
                    result[part] = await _servers(rpc, thread)
                else:
                    reply = await rpc.call("skills/list", skill_list_params(cwd))
                    result.update(skill_inventory(reply, cwd))
        except (CodexRPCError, TimeoutError) as exc:
            reasons[part] = (
                "timeout"
                if isinstance(exc, TimeoutError) or exc.reason == "timeout"
                else "unavailable"
            )
        except TypeError, ValueError:
            reasons[part] = "unrecognized"

    # The RPC matches replies by ID. A slow server must not delay starting the
    # independent skills scan or consume a second timeout window.
    if skills_only:
        await read("skills")
    else:
        await asyncio.gather(read("mcp_servers"), read("skills"))
    result["observed_at"] = datetime.now(UTC).isoformat()
    return result
