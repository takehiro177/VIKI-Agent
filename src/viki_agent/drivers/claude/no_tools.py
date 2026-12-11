"""The one hook of a `Launch.no_tools` spawn (Decision's idea run): deny every tool call.

The SDK names it in initialize and calls it over the control channel (hard rule 5); it adds no
argv element. It answers only `permissionDecision: "deny"`, whatever the call carries.
"""

from __future__ import annotations

from claude_agent_sdk import HookContext, HookInput, HookJSONOutput, HookMatcher
from claude_agent_sdk.types import HookEvent

MATCHER = ".*"  # every tool name, MCP tools included
MSG_NO_TOOLS = "This run has no tools. Reply with text only."


async def deny(
    input_data: HookInput, tool_use_id: str | None, context: HookContext
) -> HookJSONOutput:
    return {
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "deny",
            "permissionDecisionReason": MSG_NO_TOOLS,
        }
    }


def hooks() -> dict[HookEvent, list[HookMatcher]]:
    """The `hooks` value of a no-tools launch: exactly one `PreToolUse` matcher and callback."""
    return {"PreToolUse": [HookMatcher(matcher=MATCHER, hooks=[deny])]}
