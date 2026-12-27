"""Strict JSON objects and ASCII-safe private API responses."""

from __future__ import annotations

import json
from typing import Any

import anyio
from starlette.requests import Request
from starlette.responses import Response

INTAKE_S = 5.0


class BadRepresentation(Exception):
    """The body is not JSON the route accepts, or a GET carries one: answered 415."""


def json_response(body: object, status: int = 200) -> Response:
    return Response(
        json.dumps(body, ensure_ascii=True, separators=(",", ":")),
        status_code=status,
        media_type="application/json",
    )


def failure(code: str, message: str, status: int) -> Response:
    return json_response({"error": {"code": code, "message": message}}, status)


def unique_object(pairs: list[tuple[str, Any]]) -> dict[str, Any]:
    result: dict[str, Any] = {}
    for key, value in pairs:
        if key in result:
            raise ValueError("duplicate key")
        result[key] = value
    return result


def bodiless(request: Request) -> bool:
    headers = request.headers
    return "transfer-encoding" not in headers and headers.get("content-length", "0") == "0"


async def json_object(
    request: Request, limit: int, *, too_large: Exception, invalid: Exception
) -> dict[str, Any]:
    """The body as one strict JSON object, read within `INTAKE_S`. The route's own two refusals
    are raised for a body past `limit` bytes and for one that is no such object."""
    headers = request.headers
    if (
        headers.get("content-encoding", "identity").strip().lower() != "identity"
        or headers.get("content-type", "").split(";")[0].strip().lower() != "application/json"
    ):
        raise BadRepresentation
    encoded = bytearray()
    with anyio.fail_after(INTAKE_S):
        async for chunk in request.stream():
            if len(chunk) > limit - len(encoded):
                raise too_large
            encoded.extend(chunk)
    try:
        value = json.loads(encoded.decode("utf-8"), object_pairs_hook=unique_object)
    except ValueError, RecursionError:
        raise invalid from None
    if not isinstance(value, dict):
        raise invalid
    return value
