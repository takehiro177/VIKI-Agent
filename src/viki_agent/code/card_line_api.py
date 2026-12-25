"""The window's Kanban card writes, window token only: the owner's click, or the window's
automatic start: `POST /api/v2/kanban/{vault_id}/start` (`CardLine.start`, 201),
`.../publish` (`CardPublish.publish`, 201) and `.../release` (`CardLine.release`, 200). Start's
body takes an optional `auto`, exactly `true` when sent (else `invalid_body`): sent only for the
window's automatic start, which `CardLine.start(auto=True)` admits by its own rules, and an
optional `start_key` (a string; the service refuses any but a 64-digit lowercase hex key sent with
`auto` whose derived session id is the body's `session_id`): a hand-off's keyed start. A third
optional key, `retry`, is exactly `true` when sent (else `invalid_body`): the window's automatic
retry of a stopped card, whose `start_key` is the retry key (`CardLine.start(retry=True)` refuses
a retry sent without `auto` and a key, `retry_early`, `retry_used` and `owner_stopped` (the
card's last run ended after a turn its owner stopped) among its refusals).
A wake after an answer takes `wake: true` instead of `auto`. A wake cannot grant approval.
The old Publish body still parses `auto`, which the server refuses when it manages landing.
POST .../let-it-land releases one displayed hold for the exact run and commit. The route
does not trigger a push or merge. The server rechecks all pins on its next pass.

The dry run, `POST .../check` (200), takes `{"cards": [{"ref", "bot_id", "auto"}]}`, 1 to
`MAX_CHECK_CARDS` cards with exactly those keys (`auto` a boolean) and an optional `start_key` (a
string, as Start's), and answers `{"codes": [...]}`
in the cards' order: per card `CardLine.check`'s refusal code, or null when Start would claim (a
code with no status here reads `unavailable`). It writes nothing. The give-back, `POST .../unclaim`
(200), takes `{"ref", "session_id"}` and answers `{"unclaimed": bool}` (`CardLine.unclaim`).
The delivery of a troubled card to the Ops Bot, `POST .../ops` (201, on the limiter Start shares),
takes `{"ref", "bot_id", "session_id", "ops_key"}`, each a string, and answers `{"run_id"}`
(`CardLine.hand_to_ops`, which refuses a session id other than the Ops key's, and adds `ops_busy`,
`ops_capped`, `ops_given` and `owner_stopped` to the refusals).

These are owner gates (`OWNER_GATES`): they answer only the window's own token and a request
from a listed Origin, no `viki-agent` operation reaches them, and the coverage ratchet leaves
them out by name. Each takes one exact JSON body (a missing or extra key is `invalid_body`), a
canonical vault id and no query. Each service call runs in a shielded task of its own, at most
`MAX_CARD_LINE_REQUESTS` at a time (the dry run and the give-back each on a limiter of their
own, `MAX_CHECK_REQUESTS` and `MAX_UNCLAIM_REQUESTS`),
in the worker set shutdown waits for: a client that leaves does not cut a Start between its claim
and its copy, or a Publish between its push and its draft.
Every answer carries `Cache-Control: no-store`, and a refusal holds a fixed message, never a
path, a ref, a branch, a title, a URL, a token or `gh`'s output; a code with no status here, or
any other exception, answers `unavailable`.
"""

from __future__ import annotations

import asyncio
import logging
from collections.abc import Callable, Coroutine
from typing import Any

import anyio
from starlette.requests import Request
from starlette.responses import Response
from starlette.routing import Route

from viki_agent.api_json import json_response
from viki_agent.code import bot_code, pr_actions_api, roots_api
from viki_agent.code.card_landing import OWNER_RELEASES
from viki_agent.code.card_line import MSG_CARD_CLEANING, MSG_CARD_WORKTREE_STUCK, CardLine
from viki_agent.code.card_publish import CardPublish
from viki_agent.code.code_api import _canonical
from viki_agent.code.code_files import CodeError
from viki_agent.code.roots_api import _body
from viki_agent.code.worktrees import WorktreeError
from viki_agent.storage import StateError

START = "/api/v2/kanban/{vault_id}/start"
PUBLISH = "/api/v2/kanban/{vault_id}/publish"
LET_IT_LAND = "/api/v2/kanban/{vault_id}/let-it-land"
RELEASE = "/api/v2/kanban/{vault_id}/release"
CHECK = "/api/v2/kanban/{vault_id}/check"
UNCLAIM = "/api/v2/kanban/{vault_id}/unclaim"
OPS = "/api/v2/kanban/{vault_id}/ops"
# The routes only the window's own token opens, never a chat's `viki-agent` grant
# (`tests/test_agent_cli_coverage.py` subtracts exactly these, beside the other owner gates).
OWNER_GATES: frozenset[tuple[str, str]] = frozenset(
    {
        ("POST", "/api/v2/kanban/{vault_id}/start"),
        ("POST", "/api/v2/kanban/{vault_id}/publish"),
        ("POST", "/api/v2/kanban/{vault_id}/let-it-land"),
        ("POST", "/api/v2/kanban/{vault_id}/release"),
        ("POST", "/api/v2/kanban/{vault_id}/check"),
        ("POST", "/api/v2/kanban/{vault_id}/unclaim"),
        ("POST", "/api/v2/kanban/{vault_id}/ops"),
    }
)
MAX_CARD_LINE_REQUESTS = 2
MAX_CHECK_REQUESTS = 1  # the window's one dry run per Kanban read
# A give-back must not be refused while Start, Publish or Release fill the shared limiter.
MAX_UNCLAIM_REQUESTS = 2
MAX_CHECK_CARDS = 16
MAX_BODY_BYTES = 16_384
_LOGGER = logging.getLogger(__name__)

_CARD_BUSY = "A Bot is working on this card now. Try again once it stops."
# The pull request map (its push, Git, checkout and `gh` codes), then the card's own codes.
STATUS = {
    **pr_actions_api.STATUS,
    "invalid_input": 400,
    "card_not_found": 404,
    **dict.fromkeys(
        (
            "vault_not_ordinary",
            "not_code_card",
            "several_projects",
            "unknown_project",
            "card_changed",
            "no_predicate",
            "predicate_changed",
            "card_cleaning",
            "card_worktree_stuck",
            "card_held",
            "main_chat",
            "untrusted",
            "not_repository",
            "missing",
            "folder_busy",
            "limit",
            "card_busy",
            "not_card_worktree",
            "branch_not_ours",
            "nothing_to_publish",
            "baseline_changed",
            "auto_off",
            "auto_vault_off",
            "auto_held",
            "auto_full",
            "card_started",
            "card_seat",
            "auto_budget",
            "auto_unapproved",
            "retry_early",
            "retry_used",
            "ops_busy",
            "ops_capped",
            "ops_given",
            "owner_stopped",
            "not_proven",
            "proof_moved",
            "card_landing",
            "auto_unchecked",
            "auto_moved",
            "auto_done",
            "auto_ci",
            "auto_foreign",
            "models_unread",
            "model_unlisted",
            "launch_blocked",
        ),
        409,
    ),
    "failed": 500,
    **dict.fromkeys(
        (
            "vault_unavailable",
            "push_unknown",
            "git_settings_unavailable",
            "provider_unavailable",
            "unavailable",
        ),
        503,
    ),
}
MESSAGES = {
    **pr_actions_api.MESSAGES,
    "invalid_input": "Check what you sent.",
    "card_not_found": "Can't find this card. Refresh Kanban.",
    "vault_not_ordinary": "Cards start only in an ordinary or protected vault.",
    "not_code_card": "This card names no project, so it has no code to work on.",
    "several_projects": "This card names more than one project. Keep one project tag.",
    "unknown_project": "This card's project isn't one of your projects.",
    "no_predicate": "Add a Request and a Done when item before this card can start by itself.",
    "predicate_changed": "The Request or Done when items changed. Refresh Kanban.",
    "card_changed": "This card changed. Refresh Kanban and try again.",
    "card_cleaning": MSG_CARD_CLEANING,
    "card_worktree_stuck": MSG_CARD_WORKTREE_STUCK,
    "card_held": "Another Bot is working on this card now.",
    "main_chat": "A Bot's main chat can't work on a card. Start it from the card instead.",
    "not_repository": bot_code.MSG_NOT_REPOSITORY,
    "untrusted": bot_code.MSG_UNTRUSTED,
    "missing": bot_code.MSG_MISSING,
    "folder_busy": bot_code.MSG_FOLDER_BUSY,
    "limit": bot_code.MSG_LIMIT,
    "failed": bot_code.MSG_FAILED,
    "card_busy": _CARD_BUSY,
    "not_card_worktree": "This isn't the card's worktree any more. Refresh Kanban.",
    "branch_not_ours": "This branch isn't the card's own branch, so it can't be published.",
    "nothing_to_publish": "This commit is already in the base branch: nothing to publish.",
    "baseline_changed": roots_api._MESSAGES["baseline_changed"],
    "git_settings_unavailable": roots_api._MESSAGES["git_settings_unavailable"],
    "vault_unavailable": "Can't read the vault right now. Try again in a moment.",
    "push_unknown": "The push didn't finish in time. Refresh to see whether it went through.",
    "auto_off": "This project doesn't let its Bots work on their own.",
    "auto_vault_off": "This vault doesn't let its Bots work on their own.",
    "auto_held": "Cards don't start by themselves right now. Try again later.",
    "auto_full": "Enough cards started by themselves are running. This one waits.",
    "card_started": "This card has started before, so it waits for your Start.",
    "card_seat": (
        "This card's code stays with the Bot whose worktree it uses, so it waits for your Start."
    ),
    "auto_budget": "This card has started 8 times, so it waits for your Start.",
    "auto_unapproved": (
        "This card needs your first Start before a Bot can work on it automatically."
    ),
    "retry_early": "This card's run ended less than a minute ago.",
    "retry_used": "This card was already tried again once.",
    "ops_busy": "Ops is already working on a card.",
    "ops_capped": "Ops has had 6 cards in the last day.",
    "ops_given": "Ops already had this card in this state.",
    "owner_stopped": "You stopped this card's run, so it waits for you.",
    "not_proven": "This card's newest check doesn't prove this work. Check it again, then publish.",
    "proof_moved": "The branch moved after its check. Check the card again, then publish.",
    "card_landing": "The app is already landing this card. Refresh Kanban to see where it is.",
    "auto_unchecked": "This card waits for your Publish.",
    "auto_moved": "The card's branch moved after its check. It waits for your Publish.",
    "auto_done": "This check's work was published before.",
    "auto_ci": (
        "This change could start your repository's GitHub Actions, or it touches GitHub "
        "settings or a private file, so it waits for your Publish."
    ),
    "auto_foreign": (
        "This branch carries commits from another branch, so it waits for your Publish."
    ),
    # A Bot's profile that can't start a chat (`ProfileLaunchService.launch_check`'s codes).
    "provider_unavailable": (
        "Claude Code isn't ready to start chats. Check it in Settings › Providers."
    ),
    "models_unread": (
        "VIKI Agent hasn't read Claude Code's model list since it changed. Start any chat once, "
        "then try again."
    ),
    "model_unlisted": (
        "This Bot's profile pins a model Claude Code doesn't list now. Switch it in "
        "Settings › Bots."
    ),
    "launch_blocked": "This Bot's profile can't start a chat now. Settings › Bots says why.",
}


def refusal(code: str) -> Response:
    if code not in STATUS:
        code = "unavailable"
    return json_response({"error": {"code": code, "message": MESSAGES[code]}}, STATUS[code])


def _text(value: object) -> bool:
    """A string; the service checks its shape (a card ref, a canonical id)."""
    return isinstance(value, str)


_START_BODY: dict[str, Callable[[Any], bool]] = {
    "ref": _text,
    "bot_id": _text,
    "session_id": _text,
    "auto": lambda value: value is True,
    "start_key": _text,
    "retry": lambda value: value is True,
    "wake": lambda value: value is True,
}
_START_OPTIONAL = frozenset({"auto", "start_key", "retry", "wake"})
_PUBLISH_BODY: dict[str, Callable[[Any], bool]] = {
    "ref": _text,
    "worktree_id": _text,
    "policy_revision": roots_api._revision,
    "root_physical_id": roots_api._physical_id,
    "branch": pr_actions_api._base,
    "base": pr_actions_api._base,
    "head_oid": pr_actions_api._oid,
    "title": pr_actions_api._title,
    "auto": lambda value: value is True,
}
_PUBLISH_OPTIONAL = frozenset({"auto"})
_LAND_BODY: dict[str, Callable[[Any], bool]] = {
    "run_id": roots_api._uuid,
    "head_oid": pr_actions_api._oid,
    "reason": lambda value: value in OWNER_RELEASES,
}
_RELEASE_BODY: dict[str, Callable[[Any], bool]] = {"ref": _text}
_CARD_KEYS = frozenset({"ref", "bot_id", "auto"})


def _cards(value: object) -> bool:
    """1 to `MAX_CHECK_CARDS` cards, each exactly `{ref, bot_id, auto}` or `{ref, bot_id, auto,
    start_key}`, `auto` a boolean and `start_key` a string."""
    return (
        isinstance(value, list)
        and 1 <= len(value) <= MAX_CHECK_CARDS
        and all(
            isinstance(card, dict)
            and card.keys() - {"start_key"} == _CARD_KEYS
            and _text(card["ref"])
            and _text(card["bot_id"])
            and isinstance(card["auto"], bool)
            and _text(card.get("start_key", ""))
            for card in value
        )
    )


_CHECK_BODY: dict[str, Callable[[Any], bool]] = {"cards": _cards}
_UNCLAIM_BODY: dict[str, Callable[[Any], bool]] = {"ref": _text, "session_id": _text}
_OPS_BODY: dict[str, Callable[[Any], bool]] = {
    "ref": _text,
    "bot_id": _text,
    "session_id": _text,
    "ops_key": _text,
}


def card_line_routes(
    line: CardLine,
    publisher: CardPublish,
    *,
    authorized: Callable[[Request], bool],
    origins: frozenset[str],
    workers: set[asyncio.Task[Any]],
    changed: Callable[[str], None] = lambda _vault: None,
) -> list[Route]:
    capacity = anyio.CapacityLimiter(MAX_CARD_LINE_REQUESTS)

    async def start(request: Request, vault_id: str) -> Response:
        body = await _body(request, _START_BODY, limit=MAX_BODY_BYTES, optional=_START_OPTIONAL)
        # A retry reaches the service as sent: it refuses one without `auto` and a key.
        extra: dict[str, Any] = {"retry": True} if "retry" in body else {}
        if "wake" in body:
            extra["wake"] = True
        if "start_key" in body:  # a hand-off's keyed start: the service refuses it without auto
            started = await line.start(
                vault_id, body["ref"], body["bot_id"], body["session_id"],
                auto="auto" in body, start_key=body["start_key"], **extra,
            )  # fmt: skip
        elif "auto" in body:  # the window's automatic start
            started = await line.start(
                vault_id, body["ref"], body["bot_id"], body["session_id"], auto=True, **extra
            )
        else:
            started = await line.start(
                vault_id, body["ref"], body["bot_id"], body["session_id"], **extra
            )
        return json_response(started, 201)

    async def publish(request: Request, vault_id: str) -> Response:
        body = await _body(request, _PUBLISH_BODY, limit=MAX_BODY_BYTES, optional=_PUBLISH_OPTIONAL)
        values = (
            vault_id,
            body["ref"],
            body["worktree_id"],
            body["policy_revision"],
            body["root_physical_id"],
            body["branch"],
            body["base"],
            body["head_oid"],
            body["title"],
        )
        if "auto" in body:  # the window's automatic publish after a passed check
            published = await publisher.publish(*values, auto=True)
        else:
            published = await publisher.publish(*values)
        return json_response(published.as_json(), 201)

    async def let_it_land(request: Request, vault_id: str) -> Response:
        body = await _body(request, _LAND_BODY, limit=MAX_BODY_BYTES)
        await asyncio.to_thread(
            publisher.release_hold, vault_id, body["run_id"], body["head_oid"], body["reason"]
        )
        changed(vault_id)
        return json_response({"released": True})

    async def release(request: Request, vault_id: str) -> Response:
        body = await _body(request, _RELEASE_BODY, limit=MAX_BODY_BYTES)
        return json_response(await line.release(vault_id, body["ref"]))

    async def check(request: Request, vault_id: str) -> Response:
        body = await _body(request, _CHECK_BODY, limit=MAX_BODY_BYTES)
        codes: list[str | None] = []
        for card in body["cards"]:
            extra = {"start_key": card["start_key"]} if "start_key" in card else {}
            try:
                await line.check(vault_id, card["ref"], card["bot_id"], auto=card["auto"], **extra)
            except CodeError as error:
                codes.append(error.code if error.code in STATUS else "unavailable")
            else:
                codes.append(None)
        return json_response({"codes": codes})

    async def unclaim(request: Request, vault_id: str) -> Response:
        body = await _body(request, _UNCLAIM_BODY, limit=MAX_BODY_BYTES)
        return json_response(
            {"unclaimed": await line.unclaim(vault_id, body["ref"], body["session_id"])}
        )

    async def ops(request: Request, vault_id: str) -> Response:
        body = await _body(request, _OPS_BODY, limit=MAX_BODY_BYTES)
        delivered = await line.hand_to_ops(
            vault_id, body["ref"], body["bot_id"], body["session_id"], body["ops_key"]
        )
        return json_response(delivered, 201)

    def endpoint(
        perform: Callable[[Request, str], Coroutine[Any, Any, Response]],
        capacity: anyio.CapacityLimiter = capacity,
    ) -> Callable[[Request], Coroutine[Any, Any, Response]]:
        async def admitted(request: Request) -> Response:
            if request.headers.get("origin") not in origins:
                return refusal("forbidden_origin")
            vault_id = request.path_params["vault_id"]
            if not _canonical(vault_id):
                return refusal("unknown_workspace")
            if request.scope.get("query_string"):
                return refusal("invalid_query")
            permit = object()
            try:
                capacity.acquire_on_behalf_of_nowait(permit)
            except anyio.WouldBlock:
                return refusal("overloaded")
            # A task of its own, shielded: a client that leaves does not cut a Start between its
            # claim and its copy, or a Publish between its push and its draft.
            worker = asyncio.create_task(perform(request, vault_id))
            workers.add(worker)

            def done(task: asyncio.Task[Response]) -> None:
                workers.discard(task)
                capacity.release_on_behalf_of(permit)
                if not task.cancelled():
                    task.exception()

            worker.add_done_callback(done)
            try:
                return await asyncio.shield(worker)
            except (CodeError, WorktreeError) as error:
                if error.code not in STATUS:
                    _LOGGER.warning("kanban card route refused (%s)", type(error).__name__)
                return refusal(error.code)
            except StateError:
                return refusal("unavailable")
            except Exception as error:
                _LOGGER.warning("kanban card route failed (%s)", type(error).__name__)
                return refusal("unavailable")

        async def handler(request: Request) -> Response:
            response = await admitted(request) if authorized(request) else refusal("unauthorized")
            response.headers["Cache-Control"] = "no-store"
            return response

        return handler

    return [
        Route(START, endpoint(start), methods=["POST"]),
        Route(PUBLISH, endpoint(publish), methods=["POST"]),
        Route(LET_IT_LAND, endpoint(let_it_land), methods=["POST"]),
        Route(RELEASE, endpoint(release), methods=["POST"]),
        Route(CHECK, endpoint(check, anyio.CapacityLimiter(MAX_CHECK_REQUESTS)), methods=["POST"]),
        Route(
            UNCLAIM,
            endpoint(unclaim, anyio.CapacityLimiter(MAX_UNCLAIM_REQUESTS)),
            methods=["POST"],
        ),
        Route(OPS, endpoint(ops), methods=["POST"]),
    ]
