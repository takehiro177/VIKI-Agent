"""Authenticated, window-only routes for a chat provider's account."""

from collections.abc import Awaitable, Callable
from dataclasses import asdict

from starlette.requests import Request
from starlette.responses import Response
from starlette.routing import Route

from viki_agent.api_json import failure, json_response
from viki_agent.conversations.limits_api import _ID
from viki_agent.drivers.account import AskedAccount, ProviderAccount

_REFUSALS = {
    "unauthorized": (401, "Can't authenticate. Open VIKI Agent again."),
    "forbidden_origin": (403, "This window can't do that."),
    "invalid_query": (400, "Check what was sent."),
}


def _checked(
    account: ProviderAccount,
    authorized: Callable[[Request], bool],
    origins: frozenset[str],
    dispatch: Callable[[Request], Awaitable[Response | str]],
    *fields: str,
    limits: bool = False,
) -> Callable[[Request], Awaitable[Response]]:
    # Claude Code's usage checks have their own messages for the same refusal codes.
    refusals = {**_REFUSALS, **account.refusals} if limits else {**account.refusals, **_REFUSALS}

    async def handler(request: Request) -> Response:
        result: Response | str
        if not authorized(request):
            result = "unauthorized"
        elif request.headers.get("origin") not in origins and (
            request.method != "GET" or "origin" in request.headers
        ):
            result = "forbidden_origin"
        else:
            query = request.query_params
            if (
                len(query.multi_items()) != len(query)
                or set(query).difference(fields)
                or any(not _ID.fullmatch(value) for key, value in query.items() if key != "account")
            ):
                result = "invalid_query"
            else:
                result = await dispatch(request)
        if isinstance(result, str):
            status, message = refusals[result]
            response = failure(result, message, status)
        else:
            response = result
        response.headers["Cache-Control"] = "no-store"
        return response

    return handler


def account_routes(
    agent: str,
    account: ProviderAccount,
    *,
    authorized: Callable[[Request], bool],
    origins: frozenset[str],
) -> list[Route]:
    path = f"/api/v2/provider/{agent}"

    async def limits(request: Request) -> Response | str:
        query = request.query_params
        reading = await account.limits(query.get("session_id"), query.get("bot_id"))
        if reading == "unread":
            return "limits_unread"
        return json_response({"observation": reading})

    async def login(request: Request) -> Response | str:
        code = await account.begin(request.query_params.get("account"))
        return code if code is not None else json_response({"opened": True})

    return [
        Route(
            f"{path}/limits",
            _checked(account, authorized, origins, limits, "session_id", "bot_id", limits=True),
            methods=["GET"],
        ),
        Route(
            f"{path}/login",
            _checked(account, authorized, origins, login, "account"),
            methods=["POST"],
        ),
    ]


def asked_account_routes(
    agent: str,
    account: AskedAccount,
    *,
    authorized: Callable[[Request], bool],
    origins: frozenset[str],
) -> list[Route]:
    path = f"/api/v2/provider/{agent}"

    async def state(request: Request) -> Response:
        return json_response(asdict(await account.status()))

    async def cancel(request: Request) -> Response:
        await account.cancel()
        return json_response({"cancelled": True})

    return [
        *account_routes(agent, account, authorized=authorized, origins=origins),
        Route(path, _checked(account, authorized, origins, state), methods=["GET"]),
        Route(f"{path}/login", _checked(account, authorized, origins, cancel), methods=["DELETE"]),
    ]
