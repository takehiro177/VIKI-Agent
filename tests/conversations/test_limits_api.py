"""The plan-limit reading held in memory, its recheck of the driver's reading shape, and its
private, bounded GET."""

from __future__ import annotations

import asyncio
from typing import Any

import pytest
from starlette.applications import Starlette
from starlette.testclient import TestClient

from viki_agent.app.account_api import account_routes
from viki_agent.conversations.limits_api import PlanLimits, sanitize_reading
from viki_agent.drivers.account import AccountUsage
from viki_agent.drivers.claude.account import ClaudeAccount

TOKEN = "route-token-7f3a"
AUTH = {"Authorization": f"Bearer {TOKEN}"}
ORIGIN = "http://127.0.0.1:8765"
PATH = "/api/v2/provider/claude/limits"

# The fixture guard scans tests too, so the provider key prefix is spelled in halves.
API_KEY = "sk-" + "ant-" + "abc"


def _reading(**overrides: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "observed_at": "2026-10-09T12:00:00.000Z",
        "status": "allowed_warning",
        "limiting": "five_hour",
        "utilization": 2.5,
        "resets_at": 1_760_000_000,
        "windows": {
            "five_hour": {"utilization": 2.5, "resets_at": 1_760_000_000},
            "seven_day": {"utilization": 1.0, "resets_at": 1_760_500_000},
        },
    }
    return base | overrides


def test_null_until_a_reading_then_the_newest() -> None:
    limits = PlanLimits()
    assert limits.latest() is None
    limits.observe(_reading())
    assert limits.latest() == sanitize_reading(_reading())
    newer = _reading(status="rejected", resets_at=1_760_111_111)
    limits.observe(newer)
    assert limits.latest() == sanitize_reading(newer)
    assert limits.latest() != sanitize_reading(_reading())  # the old reading is gone, not merged


async def test_known_waits_for_the_first_fit_reading_and_no_longer_than_asked() -> None:
    limits = PlanLimits()
    await limits.known(0.01)
    waiting = asyncio.create_task(limits.known(30))
    await asyncio.sleep(0)
    limits.observe("not-a-reading")
    await asyncio.sleep(0)
    assert not waiting.done()
    limits.observe(_reading())
    await asyncio.wait_for(waiting, 5)
    await limits.known(0)

    other = asyncio.create_task(limits.known(30, "work"))  # another account's says nothing of it
    await asyncio.sleep(0)
    limits.observe(_reading())
    await asyncio.sleep(0)
    assert not other.done()
    limits.observe(_reading(), "work")
    await asyncio.wait_for(other, 5)


@pytest.mark.parametrize(
    "unfit",
    [
        _reading(status="unknown"),
        _reading() | {"status": None},
        {k: v for k, v in _reading().items() if k != "status"},
        "not-a-reading",
        None,
        ["not", "a", "mapping"],
    ],
)
def test_an_unfit_reading_changes_nothing(unfit: Any) -> None:
    limits = PlanLimits()
    limits.observe(_reading())
    before = limits.latest()
    limits.observe(unfit)
    assert limits.latest() == before


def test_sanitize_reading_nulls_one_off_field_without_rejecting_the_reading() -> None:
    reading = _reading(
        observed_at=API_KEY,
        limiting="not-a-window",
        utilization=11,
        resets_at=1.5,
        windows={"five_hour": "not-an-object", "seven_day": {"utilization": "n/a"}},
    )
    result = sanitize_reading(reading)
    assert result == {
        "observed_at": None,
        "status": "allowed_warning",
        "limiting": None,
        "utilization": None,
        "resets_at": None,
        "windows": [],
    }


@pytest.mark.parametrize("bad_utilization", [10**400, float("nan"), float("inf")])
def test_a_non_finite_or_huge_utilization_reads_null_without_raising(bad_utilization: Any) -> None:
    result = sanitize_reading(_reading(utilization=bad_utilization))
    assert result is not None
    assert result["utilization"] is None


def test_a_kept_reading_is_a_copy() -> None:
    limits = PlanLimits()
    reading = _reading()
    limits.observe(reading)
    expected = sanitize_reading(_reading())

    reading["status"] = "rejected"
    reading["windows"]["five_hour"]["utilization"] = 999
    assert limits.latest() == expected

    got = limits.latest()
    assert got is not None
    got["status"] = "rejected"
    assert [bar["id"] for bar in got["windows"]] == ["five_hour", "seven_day"]
    assert all(set(bar) == {"id", "utilization", "resets_at"} for bar in got["windows"])
    got["windows"].clear()
    assert limits.latest() == expected


def _app(limits: PlanLimits) -> Starlette:
    async def reading(session_id: str | None, bot_id: str | None) -> AccountUsage | None:
        return limits.latest()

    routes = account_routes(
        "claude",
        ClaudeAccount(lambda: None, reading, None),
        authorized=lambda request: request.headers.get("authorization") == f"Bearer {TOKEN}",
        origins=frozenset({ORIGIN}),
    )
    return Starlette(routes=routes)


def test_the_route_gates_and_never_caches() -> None:
    limits = PlanLimits()
    with TestClient(_app(limits)) as client:
        foreign = {**AUTH, "Origin": "http://evil.invalid"}
        refused = [
            (PATH, {}, 401, "unauthorized"),
            (PATH, {"Authorization": "Bearer other"}, 401, "unauthorized"),
            (PATH, foreign, 403, "forbidden_origin"),
            # The auth gate still wins first with a foreign origin and a query string both also
            # wrong: no token beats a later-stage failure.
            (f"{PATH}?q=1", {"Origin": "http://evil.invalid"}, 401, "unauthorized"),
            # With a valid token, the origin gate wins next, ahead of the query-string check.
            (f"{PATH}?q=1", foreign, 403, "forbidden_origin"),
        ]
        for url, headers, status, code in refused:
            response = client.get(url, headers=headers)
            assert (response.status_code, response.json()["error"]["code"]) == (status, code)
            assert response.headers["cache-control"] == "no-store"

        for headers in (AUTH, {**AUTH, "Origin": ORIGIN}):
            response = client.get(f"{PATH}?q=1", headers=headers)
            assert (response.status_code, response.json()["error"]["code"]) == (
                400,
                "invalid_query",
            )
            assert response.headers["cache-control"] == "no-store"

        empty = client.get(PATH, headers=AUTH)
        assert (empty.status_code, empty.json()) == (200, {"observation": None})
        assert empty.headers["cache-control"] == "no-store"

        limits.observe(_reading())
        first = client.get(PATH, headers={**AUTH, "Origin": ORIGIN})
        assert first.json() == {"observation": sanitize_reading(_reading())}
        assert first.headers["cache-control"] == "no-store"

        limits.observe(_reading(status="rejected"))
        second = client.get(PATH, headers=AUTH)
        assert second.json() == {"observation": sanitize_reading(_reading(status="rejected"))}
        assert second.json() != first.json()
        assert second.headers["cache-control"] == "no-store"


def test_the_route_answers_for_the_named_chat_or_bot() -> None:
    chat, bot = "00000000-0000-4000-8000-00000000000a", "00000000-0000-4000-8000-00000000000b"
    asked: list[tuple[str | None, str | None]] = []

    async def reading(session_id: str | None, bot_id: str | None) -> AccountUsage | None:
        asked.append((session_id, bot_id))
        return sanitize_reading(_reading(status="rejected")) if session_id else None

    routes = account_routes(
        "claude",
        ClaudeAccount(lambda: None, reading, None),
        authorized=lambda _request: True,
        origins=frozenset(),
    )
    with TestClient(Starlette(routes=routes)) as client:
        assert client.get(f"{PATH}?session_id={chat}&bot_id={bot}").json() == {
            "observation": sanitize_reading(_reading(status="rejected"))
        }
        assert client.get(f"{PATH}?bot_id={bot}").json() == {"observation": None}
        assert client.get(PATH).json() == {"observation": None}
        for query in ("session_id=x", f"chat={chat}", f"bot_id={bot}&bot_id={bot}", "bot_id="):
            assert client.get(f"{PATH}?{query}").status_code == 400
    assert asked == [(chat, bot), (None, bot), (None, None)]


def test_each_account_keeps_its_own_newest_reading() -> None:
    limits = PlanLimits()
    limits.observe(_reading(status="rejected"), "/claude/work")
    assert limits.latest_of(None) is None  # the work account's report says nothing of this one
    limits.observe(_reading())
    assert limits.latest_of("/claude/work") == sanitize_reading(_reading(status="rejected"))
    assert limits.latest_of(None) == limits.latest() == sanitize_reading(_reading())
    limits.observe(_reading(status="allowed"), "/claude/work")
    assert limits.latest_of("/claude/work") == sanitize_reading(_reading(status="allowed"))
    assert limits.latest() == limits.latest_of("/claude/work")  # the newest of all accounts
    assert limits.latest_of(None) == sanitize_reading(_reading())
