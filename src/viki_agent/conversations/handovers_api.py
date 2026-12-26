"""The work a chat handed to other agents, for the window's cards.

`GET /api/v2/handovers/{session_id}` answers the chat's asks, one entry a call with the newest last,
and `asked_by`: the chat that handed this one its work, or null, with `role`: what it was asked to
do then, `work` or `review`, or null. A review's entry says when the copy it read was made
(`copiedAt`) and how many files of the folder had changed when it ended (`moved`). `POST
/api/v2/handovers/{session_id}/{handover}/stop` with `{}` is the owner's Stop on a card and answers
that handover's entry. `POST /api/v2/handovers/{session_id}/give` with `{}` is the owner's Give to
this chat: it sends the chat its results that wait (`held`) and answers `{"given": true}`. All sit
behind the Bearer token and the Origin check, a POST naming its Origin. Answers hold ids, times,
counts and codes; nothing is logged.

They are owner gates (`OWNER_GATES`): they answer only the window's own token, and no
`viki-agent` command reaches them. An agent has tools of its own (`app/handover_tools.py`).
"""

from __future__ import annotations

import asyncio
from collections.abc import Awaitable, Callable, Coroutine
from typing import Any

from starlette.requests import ClientDisconnect, Request
from starlette.responses import Response
from starlette.routing import Route

from viki_agent.api_json import failure, json_response
from viki_agent.code.handovers import HandoverRefused, Handovers, HandoverView
from viki_agent.code.worker_chats import Role, worker_row
from viki_agent.conversations.handovers import parse_number
from viki_agent.conversations.inventory_api import _canonical_uuid
from viki_agent.storage import SessionStore, StateError

_LIST = "/api/v2/handovers/{session_id}"
_STOP = "/api/v2/handovers/{session_id}/{handover}/stop"
_GIVE = "/api/v2/handovers/{session_id}/give"
OWNER_GATES: frozenset[tuple[str, str]] = frozenset(
    {("GET", _LIST), ("POST", _STOP), ("POST", _GIVE)}
)
INVALID = "The handover request is invalid."
UNAVAILABLE = "The handovers of this chat can't be read right now."
MAX_BODY = 64
BODY_TIMEOUT_S = 5.0


def _entry(view: HandoverView) -> dict[str, Any]:
    return {
        "handover": f"h{view.number}",
        "call_id": view.call_id,
        "session_id": view.child,
        "agent": view.agent,
        "state": view.state,
        "asked_at": view.asked_at,
        "done_at": view.done_at,
        "given_at": view.given_at,
        "resets_at": view.resets_at,
        "held": view.held,
        "role": view.role,
        "copiedAt": view.copied_at,
        "moved": view.moved,
    }


async def _empty_object(request: Request) -> bool:
    kind = request.headers.get("content-type", "").split(";", 1)[0].strip().lower()
    if kind != "application/json":
        return False
    body = bytearray()
    try:
        async with asyncio.timeout(BODY_TIMEOUT_S):
            async for chunk in request.stream():
                if len(body) + len(chunk) > MAX_BODY:
                    return False
                body.extend(chunk)
    except TimeoutError, ClientDisconnect:
        return False
    return b"".join(bytes(body).split()) == b"{}"


def handover_routes(
    handovers: Handovers,
    store: SessionStore,
    *,
    authorized: Callable[[Request], bool],
    origins: frozenset[str],
    workers: set[asyncio.Task[Any]],
) -> list[Route]:
    def asked_by(session_id: str) -> tuple[str | None, Role | None]:
        row = worker_row(store, session_id)
        if row is None or row.worktree_id is not None:
            return None, None
        return row.parent_session, row.role

    def refused(request: Request) -> Response | None:
        origin = request.headers.get("origin")
        if not authorized(request):
            return failure("unauthorized", "Authentication is required.", 401)
        if origin not in origins and (request.method == "POST" or origin is not None):
            return failure("forbidden_origin", "This origin is not allowed.", 403)
        if request.scope.get("query_string") or not _canonical_uuid(
            request.path_params["session_id"]
        ):
            return failure("invalid_input", INVALID, 400)
        return None

    async def answer(request: Request) -> Response:
        session_id = request.path_params["session_id"]
        try:
            views = await asyncio.to_thread(handovers.views, session_id)
            asking, role = await asyncio.to_thread(asked_by, session_id)
        except StateError:
            return failure("unavailable", UNAVAILABLE, 503)
        entries = [_entry(view) for view in views]
        return json_response({"handovers": entries, "asked_by": asking, "role": role})

    async def finish[T](work: Coroutine[Any, Any, T]) -> T:
        """A window that goes away does not take its click back."""
        task = asyncio.create_task(work)
        workers.add(task)
        task.add_done_callback(workers.discard)
        return await asyncio.shield(task)

    async def give(request: Request) -> Response:
        if not await _empty_object(request):
            return failure("invalid_input", INVALID, 400)
        try:
            await finish(handovers.give(request.path_params["session_id"]))
        except HandoverRefused as exc:
            if exc.code == "nothing_held":
                return failure("not_found", "No result waits for this chat.", 404)
            if exc.code == "busy":
                return failure("busy", "This chat is working. Try again when it is done.", 409)
            return failure("unavailable", "The result couldn't be given. Try again.", 503)
        return json_response({"given": True})

    async def stop(request: Request) -> Response:
        number = parse_number(request.path_params["handover"])
        if number is None or not await _empty_object(request):
            return failure("invalid_input", INVALID, 400)
        try:
            stopped = await finish(handovers.stop(request.path_params["session_id"], number))
            return json_response(_entry(stopped))
        except HandoverRefused as exc:
            if exc.code == "unknown_handover":
                return failure("not_found", "This chat has no such handover.", 404)
            return failure("unavailable", "This work couldn't be stopped. Try again.", 503)

    def guarded(
        handle: Callable[[Request], Awaitable[Response]],
    ) -> Callable[[Request], Awaitable[Response]]:
        async def endpoint(request: Request) -> Response:
            response = refused(request) or await handle(request)
            response.headers["Cache-Control"] = "no-store"
            return response

        return endpoint

    return [
        Route(_LIST, guarded(answer), methods=["GET"]),
        Route(_STOP, guarded(stop), methods=["POST"]),
        Route(_GIVE, guarded(give), methods=["POST"]),
    ]
