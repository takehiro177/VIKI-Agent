"""Shared intake limits for native cards."""

import json
import math
from typing import Any

MAX_PENDING_CARDS = 32
MAX_PERMISSION_BYTES = 8 << 10
# A question is posted as readable text, not as this JSON: one Japanese character is six bytes here
# and three there.
MAX_QUESTION_BYTES = 6 * MAX_PERMISSION_BYTES
MAX_PERMISSION_DEPTH = 16
MAX_PERMISSION_NODES = 2048


def card_json(tool: str, tool_input: dict[str, Any], *, limit: int) -> str | None:
    """Preflight raw JSON without copying or encoding unbounded strings/containers."""
    size = nodes = 0

    def inspect(value: Any, depth: int) -> bool:
        nonlocal size, nodes
        nodes += 1
        if depth > MAX_PERMISSION_DEPTH or nodes > MAX_PERMISSION_NODES:
            return False
        kind = type(value)
        if kind is str:
            if len(value) > limit:
                return False
            size += 2
            for char in value:
                code = ord(char)
                size += (
                    2
                    if char in '\\"\b\f\n\r\t'
                    else 6
                    if code < 32 or 127 <= code <= 0xFFFF
                    else 12
                    if code > 0xFFFF
                    else 1
                )
                if size > limit:
                    return False
        elif kind is dict or kind is list:
            if len(value) > MAX_PERMISSION_NODES:
                return False
            size += 2 + max(0, len(value) - 1) + (len(value) if kind is dict else 0)
            if size > limit:
                return False
            if kind is dict:
                for key, item in value.items():
                    if type(key) is not str or not inspect(key, depth + 1):
                        return False
                    if not inspect(item, depth + 1):
                        return False
            elif not all(inspect(item, depth + 1) for item in value):
                return False
        elif value is None:
            size += 4
        elif kind is bool:
            size += 4 if value else 5
        elif kind is int:
            if value.bit_length() > limit * 3:
                return False
            size += len(str(value))
        elif kind is float and math.isfinite(value):
            size += len(repr(value))
        else:
            return False
        return size <= limit

    value = {"tool": tool, "input": tool_input}
    try:
        if type(tool) is not str or type(tool_input) is not dict or not inspect(value, 0):
            return None
        encoded = json.dumps(value, ensure_ascii=True, allow_nan=False, separators=(",", ":"))
        return encoded if len(encoded) <= limit else None
    except ValueError, TypeError, RecursionError:
        return None
