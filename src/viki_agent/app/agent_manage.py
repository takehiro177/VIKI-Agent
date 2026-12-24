"""What a chat may change on a routine or a profile, and the card the owner reads. Pure functions.

A chat sends `changes`, named fields from a closed set, and the server merges them into the stored
document, so a field that is not listed here (denied tools, allowed workspaces, memory, limits,
provenance) cannot be reached from a chat. `agent_api` decides from `light_edit` and `plain` what
acts at once and what waits for the window's Apply.
"""

from __future__ import annotations

import copy
import json
from collections.abc import Iterable
from typing import Any

from viki_agent.llm.connections import PREFIX
from viki_agent.profiles.mcp_config import McpConfigError, parse_source
from viki_agent.profiles.profile_document import ProfileDocumentError

# The pinned permission modes a chat may use alone: each asks before every tool (`default` and
# `manual`, the CLI 2.1.259 name for it) or plans without acting (`plan`). Any other pin, today
# `acceptEdits` and `auto` of `control.PERMISSION_MODES`, skips asking.
ASKING_MODES = frozenset({"default", "manual", "plan"})
# The largest summary a card or notice carries, as the window receives it. A longer one is refused.
MAX_SUMMARY = 384 << 10

# A routine edit's fields, in the order a card shows them, and those that leave alone what the
# owner approved it to do. Its profile and vault are not editable: a card would show them by name.
ROUTINE_FIELDS = (
    "name",
    "purpose",
    "prompt",
    "schedule",
    "deadline_minutes",
    "run_only_if",
    "on_confirmation",
)
_LIGHT_FIELDS = frozenset({"name", "purpose", "schedule"})

# A profile edit's fields -> where each lives in the document, in the order a card shows them.
PROFILE_FIELDS = {
    "name": ("identity", "name"),
    "purpose": ("identity", "purpose"),
    "accent": ("identity", "accent"),
    "shape": ("identity", "shape"),
    "instructions": ("instructions",),
    "model": ("runtime", "model"),
    "effort": ("runtime", "effort"),
    "permission_mode": ("runtime", "permission_mode"),
    "mcp": ("tools", "mcp_configuration"),
}
# `provenance.kind` of a profile a chat made, or changed at once, and of a duplicate of one.
CHAT = "chat"


def routine_rows(before: dict[str, Any], after: dict[str, Any]) -> list[dict[str, Any]]:
    """The fields that differ between two parsed routine documents, with both values whole."""

    def value(document: dict[str, Any], field: str) -> Any:
        # The stored document leaves both optional fields out at their defaults.
        return document.get(field, "wait" if field == "on_confirmation" else None)

    return [
        {"field": field, "from": value(before, field), "to": value(after, field)}
        for field in ROUTINE_FIELDS
        if value(before, field) != value(after, field)
    ]


def light_edit(before: dict[str, Any], rows: list[dict[str, Any]]) -> bool:
    """Whether `rows` leave the approved work alone: only its name, purpose or schedule, with no
    manual routine starting to run by itself and neither date moved, since that can start an
    expired routine again."""

    def light_schedule(to: dict[str, Any]) -> bool:
        stored = before["schedule"]
        return (stored["kind"] != "manual" or to["kind"] == "manual") and all(
            stored[date] == to[date] for date in ("start_date", "end_date")
        )

    return all(
        row["field"] in _LIGHT_FIELDS and (row["field"] != "schedule" or light_schedule(row["to"]))
        for row in rows
    )


def blank_profile() -> dict[str, Any]:
    """The window's blank profile (`blankProfileDocument` in `profileApi.ts`), marked as a
    chat's."""
    return {
        "format_version": 1,
        "identity": {
            "name": "New profile",
            "purpose": "",
            "avatar_asset_id": None,
            "accent": "blue",
            "shape": "rounded",
        },
        "runtime": {"provider": "claude", "model": None, "effort": "high", "permission_mode": None},
        "instructions": "",
        "workspace": {"allowed_workspace_ids": []},
        "context": {"items": []},
        "native_assets": [],
        "tools": {"required": [], "denied": [], "mcp_configuration": None},
        "memory": {"mode": "provider_inherited", "sources": []},
        "limits": {
            "timeout_seconds": None,
            "max_root_tasks": None,
            "token_budget": None,
            "currency_budget": None,
        },
        "provenance": {"kind": CHAT, "derived_from": None, "native_source": None},
    }


def profile_value(document: dict[str, Any], field: str) -> Any:
    value: Any = document
    for key in PROFILE_FIELDS[field]:
        value = value[key]
    return value


def edit_profile(document: dict[str, Any], edits: dict[str, Any]) -> dict[str, Any]:
    """`document` with `edits` (keys of `PROFILE_FIELDS`) in place, not yet validated but for
    `mcp`, whose text becomes the whole server list; None clears it."""
    merged = copy.deepcopy(document)
    for field, value in edits.items():
        if field == "mcp" and value is not None:
            try:
                value = parse_source(value, [], None)
            except McpConfigError as error:
                raise ProfileDocumentError(error.code, error.field) from None
        *parents, last = PROFILE_FIELDS[field]
        holder = merged
        for key in parents:
            holder = holder[key]
        holder[last] = value
    return merged


def written_by_chat(document: dict[str, Any]) -> dict[str, Any]:
    """`document` marked as a chat's, so a Bot on it waits for Apply after a restart too."""
    return {**document, "provenance": {**document["provenance"], "kind": CHAT}}


def profile_rows(before: dict[str, Any], after: dict[str, Any]) -> list[dict[str, Any]]:
    """The fields that differ between two profile documents, with both values whole."""
    return [
        {"field": field, "from": profile_value(before, field), "to": profile_value(after, field)}
        for field in PROFILE_FIELDS
        if profile_value(before, field) != profile_value(after, field)
    ]


def new_rows(document: dict[str, Any], fields: Iterable[str]) -> list[dict[str, Any]]:
    """`fields` of a profile the owner has not approved yet, as values with nothing before."""
    return [
        {"field": field, "from": None, "to": profile_value(document, field)}
        for field in PROFILE_FIELDS
        if field in fields
    ]


def asks(document: dict[str, Any]) -> bool:
    """Whether the profile names no MCP servers and pins no mode that skips asking. An unpinned
    one runs in the app's default chat mode, as a new chat does."""
    mode = document["runtime"]["permission_mode"]
    return document["tools"]["mcp_configuration"] is None and (mode is None or mode in ASKING_MODES)


def plain(document: dict[str, Any]) -> bool:
    """`asks`, and it sends no conversation to a model connection's endpoint."""
    model = document["runtime"]["model"]
    return asks(document) and not (isinstance(model, str) and model.startswith(PREFIX))


def field_name(path: str) -> str:
    """The `changes` key a profile document's field path stands for; any other path as it is."""
    for field, keys in PROFILE_FIELDS.items():
        dotted = ".".join(keys)
        if path == dotted or path.startswith((f"{dotted}.", f"{dotted}[")):
            return field + path[len(dotted) :]
    return path


def summary(
    action: str,
    name: str,
    facts: Iterable[tuple[str, str]],
    changes: list[dict[str, Any]],
    routine_id: str | None = None,
) -> dict[str, Any]:
    """What a `manage` card or a `managed` notice shows; a fact with nothing to say is left out."""
    return {
        "action": action,
        "name": name,
        **({} if routine_id is None else {"routine_id": routine_id}),
        "facts": [{"label": label, "value": value} for label, value in facts if value],
        "changes": changes,
    }


def reviewable(shown: dict[str, Any]) -> bool:
    """Whether `shown` fits a card whole, measured as `json_response` sends it."""
    return len(json.dumps(shown, ensure_ascii=True, separators=(",", ":"))) <= MAX_SUMMARY
