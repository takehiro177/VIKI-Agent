"""The newest plan-limit reading, held in memory, and its private, bounded GET.

`sanitize_reading` rechecks the plan reading's shape (`viki_agent.drivers.claude.plan_limits`)
exactly: a reading is kept at all only when its `status` is one of the three known
values; every other field is individually validated or turned null, never rejecting the reading
as a whole. `PlanLimits` keeps in memory only the newest fit reading of each Claude account and the
newest of all; an unfit `observe` call changes nothing.

`limits_routes` serves one `GET /api/v2/limits` behind the Bearer token and the Origin check, as
`inventory_api.inventory_routes` does. `session_id` and `bot_id` name the chat or Bot whose
account's reading is wanted; with neither, the account a new chat runs on. It logs nothing.
"""

from __future__ import annotations

import asyncio
import contextlib
import copy
import re
from collections.abc import Awaitable, Callable, Mapping
from typing import get_args

from claude_agent_sdk import RateLimitStatus, RateLimitType
from starlette.requests import Request
from starlette.responses import Response
from starlette.routing import Route

from viki_agent.api_json import failure, json_response
from viki_agent.conversations.inventory_api import _text
from viki_agent.drivers.account import AccountUsage, AccountWindow

_STATUSES = frozenset(get_args(RateLimitStatus))
_TYPES = frozenset(get_args(RateLimitType))
_ID = re.compile(r"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")
_MAX_SAFE_INTEGER = 2**53 - 1  # unix seconds; matches Number.MAX_SAFE_INTEGER on the wire


def _enum(value: object, allowed: frozenset[str]) -> str | None:
    """`value` when it is one of `allowed`, else None (a non-`str` never matches)."""
    return value if isinstance(value, str) and value in allowed else None


def _utilization(value: object) -> int | float | None:
    """A non-bool number in 0..10, else None. The range check alone refuses NaN and both
    infinities (every comparison against NaN is False; infinity fails `<= 10`), and never
    converts to float, so a huge int cannot overflow it the way `math.isfinite` would."""
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    return value if 0 <= value <= 10 else None


def _resets_at(value: object) -> int | None:
    """A non-bool int in 1..2^53-1 (unix seconds), else None — a float is rejected even when
    whole-valued."""
    if isinstance(value, bool) or not isinstance(value, int):
        return None
    return value if 1 <= value <= _MAX_SAFE_INTEGER else None


def _window(value: object) -> AccountWindow | None:
    """One `windows` entry re-read as `{utilization, resets_at}`; None when `value` is not an
    object or both fields are off-shape."""
    if not isinstance(value, Mapping):
        return None
    utilization = _utilization(value.get("utilization"))
    resets_at = _resets_at(value.get("resets_at"))
    if utilization is None and resets_at is None:
        return None
    return {"utilization": utilization, "resets_at": resets_at}


def sanitize_reading(reading: object) -> AccountUsage | None:
    """A new plan reading re-validated field by field, or None when `reading` is not an object or
    its `status` is off the three known values — the one check that rejects the reading whole."""
    if not isinstance(reading, Mapping):
        return None
    status = _enum(reading.get("status"), _STATUSES)
    if status is None:
        return None
    windows = reading.get("windows")
    windows = windows if isinstance(windows, Mapping) else {}
    return {
        "observed_at": _text(reading.get("observed_at")),
        "status": status,
        "limiting": _enum(reading.get("limiting"), _TYPES),
        "utilization": _utilization(reading.get("utilization")),
        "resets_at": _resets_at(reading.get("resets_at")),
        "windows": {
            "five_hour": _window(windows.get("five_hour")),
            "seven_day": _window(windows.get("seven_day")),
        },
    }


class PlanLimits:
    """The newest fit plan-limit reading, of all accounts and of each one, kept in memory until the
    next fit one replaces it. An account is named by its Claude home as `Launch.claude_config_dir`
    names it: None for the default home."""

    def __init__(self) -> None:
        self._reading: AccountUsage | None = None
        self._by_home: dict[str | None, AccountUsage] = {}
        self._first: dict[str | None, asyncio.Event] = {}

    def observe(self, reading: object, home: str | None = None) -> None:
        """Keep a sanitized copy of `reading`, reported by a chat on `home`, when
        `sanitize_reading` finds it fit; the newest fit call wins. An unfit reading changes
        nothing."""
        sanitized = sanitize_reading(reading)
        if sanitized is not None:
            self._reading = self._by_home[home] = sanitized
            if (first := self._first.pop(home, None)) is not None:
                first.set()

    def latest(self) -> AccountUsage | None:
        """A copy of the newest fit reading of any account, or None before any was observed."""
        return copy.deepcopy(self._reading)

    def latest_of(self, home: str | None) -> AccountUsage | None:
        """A copy of the newest fit reading of the account on `home`, or None before its first:
        another account's plan says nothing about this one's."""
        return copy.deepcopy(self._by_home.get(home))

    async def known(self, timeout_s: float, home: str | None = None) -> None:
        """Wait for the first fit reading of the account on `home`, at most `timeout_s`."""
        if home in self._by_home:
            return
        first = self._first.setdefault(home, asyncio.Event())
        with contextlib.suppress(TimeoutError):
            async with asyncio.timeout(timeout_s):
                await first.wait()


def limits_routes(
    limits: PlanLimits,
    *,
    authorized: Callable[[Request], bool],
    origins: frozenset[str],
    reading: Callable[[str | None, str | None], Awaitable[Mapping[str, object] | None]]
    | None = None,
) -> list[Route]:
    """`reading(session_id, bot_id)` answers the reading of that chat's or Bot's account; without
    it every account is read as one."""

    async def endpoint(request: Request) -> Response:
        query = request.query_params
        named = dict(query)
        if not authorized(request):
            response = failure("unauthorized", "Authentication is required.", 401)
        elif request.headers.get("origin") not in {None, *origins}:
            response = failure("forbidden_origin", "This origin is not allowed.", 403)
        elif (
            len(query.multi_items()) != len(named)
            or not named.keys() <= {"session_id", "bot_id"}
            or not all(_ID.fullmatch(value) for value in named.values())
        ):
            response = failure("invalid_input", "The limits request is invalid.", 400)
        else:
            observation = (
                limits.latest()
                if reading is None
                else await reading(named.get("session_id"), named.get("bot_id"))
            )
            response = json_response({"observation": observation})
        response.headers["Cache-Control"] = "no-store"
        return response

    return [Route("/api/v2/limits", endpoint, methods=["GET"])]
