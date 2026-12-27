"""`server.create_app`'s Kanban code-card wiring (AC-9): Start, Publish, Release, the dry run
(check), the give-back (unclaim) and the delivery to Ops (ops) answer only the window's own token
from a listed Origin, take
exactly their bodies and no query, map the services' refusals, run in the worker set shutdown waits
for, and the card-run watch closes a card session's process (`manager.close`) before its run's end
is written."""

from __future__ import annotations

import asyncio
import json
import threading
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any, cast

import pytest
from starlette.testclient import TestClient

from tests.profiles.test_profile_document import document
from tests.test_server import BASE, ORIGIN
from tests.vaults.test_kanban_watch import put
from tests.workspace_code.test_roots_server import _folders
from tests.workspace_code.test_storage_server import (
    HANG_GUARD_S,
    WINDOW,
    Built,
    _build,
    _grant_headers,
    running,
)
from viki_agent import server
from viki_agent.automation.kanban import KANBAN_FOLDER
from viki_agent.code import card_line_api
from viki_agent.code.card_landing import OWNER_RELEASES
from viki_agent.code.card_line import CardLine
from viki_agent.code.card_publish import Published
from viki_agent.code.code_files import CodeError
from viki_agent.decision_loop.engine import DecisionLoopEngine
from viki_agent.messaging.card_run_watch import CardRunWatch
from viki_agent.messaging.card_runs import LANDING_STATES
from viki_agent.profiles.profile_launch import ProfileLaunchService
from viki_agent.profiles.service import ProfileService
from viki_agent.session import SessionManager
from viki_agent.state import AppState, Prefs
from viki_agent.vaults.vault import VaultService

REF = "kanban/Fix login.md"
OID = "a" * 40
BRANCH = "viki/bot-20261205-a1b2c3"
STAMP = "2026-12-05T00:00:00.000Z"


def _vault_id(built: Built) -> str:
    with built.manager.app_state.store._connection() as connection:
        row = connection.execute(
            "SELECT workspace_id FROM workspaces WHERE kind='vault'"
        ).fetchone()
    assert row is not None
    return row[0]


def _bodies() -> dict[str, dict[str, Any]]:
    """One well-formed body per route."""
    return {
        "start": {"ref": REF, "bot_id": str(uuid.uuid4()), "session_id": str(uuid.uuid4())},
        "publish": {
            "ref": REF,
            "worktree_id": str(uuid.uuid4()),
            "policy_revision": 1,
            "root_physical_id": "1:2",
            "branch": BRANCH,
            "base": "main",
            "head_oid": OID,
            "title": "Fix login",
        },
        "let-it-land": {"run_id": str(uuid.uuid4()), "head_oid": OID, "reason": "github"},
        "release": {"ref": REF},
        "check": {"cards": [{"ref": REF, "bot_id": str(uuid.uuid4()), "auto": False}]},
        "unclaim": {"ref": REF, "session_id": str(uuid.uuid4())},
        "ops": {
            "ref": REF,
            "bot_id": str(uuid.uuid4()),
            "session_id": str(uuid.uuid4()),
            "ops_key": "d" * 64,
        },
    }


def _url(vault_id: str, route: str) -> str:
    return f"/api/v2/kanban/{vault_id}/{route}"


def _refused(response: Any, status: int, code: str) -> None:
    assert response.status_code == status, response.text
    assert response.json()["error"]["code"] == code
    assert response.headers["cache-control"] == "no-store"


def test_a_chats_grant_is_refused_on_every_route(tmp_path: Path) -> None:
    built = _build(_folders(tmp_path))
    with running(built) as client:
        vault_id = _vault_id(built)
        _grant_id, grant = _grant_headers(built)
        headers = {**grant, "origin": ORIGIN, "content-type": "application/json"}
        replies = {
            route: client.post(_url(vault_id, route), headers=headers, json=body)
            for route, body in _bodies().items()
        }
    for reply in replies.values():
        _refused(reply, 401, "unauthorized")


def test_a_missing_or_unlisted_origin_and_a_query_are_refused(tmp_path: Path) -> None:
    built = _build(_folders(tmp_path))
    no_origin = {key: value for key, value in WINDOW.items() if key != "origin"}
    foreign = {**WINDOW, "origin": "http://example.invalid"}
    with running(built) as client:
        vault_id = _vault_id(built)
        replies = [
            (
                client.post(_url(vault_id, route), headers=no_origin, json=body),
                client.post(_url(vault_id, route), headers=foreign, json=body),
                client.post(_url(vault_id, route) + "?x=1", headers=WINDOW, json=body),
            )
            for route, body in _bodies().items()
        ]
    for missing, unlisted, query in replies:
        _refused(missing, 403, "forbidden_origin")
        _refused(unlisted, 403, "forbidden_origin")
        _refused(query, 400, "invalid_query")


def test_an_extra_body_key_is_invalid_body(tmp_path: Path) -> None:
    built = _build(_folders(tmp_path))
    with running(built) as client:
        vault_id = _vault_id(built)
        replies = [
            client.post(_url(vault_id, route), headers=WINDOW, json={**body, "extra": 1})
            for route, body in _bodies().items()
        ]
    for reply in replies:
        _refused(reply, 400, "invalid_body")


def test_a_missing_key_a_bad_card_or_a_card_count_out_of_bounds_is_invalid_body(
    tmp_path: Path,
) -> None:
    card = {"ref": REF, "bot_id": str(uuid.uuid4()), "auto": False}
    bad = {
        "check": [
            {},
            {"cards": []},
            {"cards": [card] * (card_line_api.MAX_CHECK_CARDS + 1)},
            {"cards": card},
            {"cards": [{**card, "extra": 1}]},
            {"cards": [{"ref": REF, "bot_id": card["bot_id"]}]},
            {"cards": [{**card, "auto": 1}]},
            {"cards": [{**card, "auto": None}]},
            {"cards": [{**card, "ref": None}]},
            {"cards": [{**card, "bot_id": 7}]},
            {"cards": [[REF, card["bot_id"], False]]},
        ],
        "unclaim": [{"ref": REF}, {"session_id": str(uuid.uuid4())}, {"ref": REF, "session_id": 1}],
        "ops": [
            {key: value for key, value in _bodies()["ops"].items() if key != missing}
            for missing in ("ref", "bot_id", "session_id", "ops_key")
        ]
        + [{**_bodies()["ops"], "ops_key": value} for value in (7, None, ["a"])]
        + [{**_bodies()["ops"], "retry": True}],
    }
    built = _build(_folders(tmp_path))
    with running(built) as client:
        vault_id = _vault_id(built)
        replies = [
            client.post(_url(vault_id, route), headers=WINDOW, json=body)
            for route, bodies in bad.items()
            for body in bodies
        ]
        full = client.post(
            _url(vault_id, "check"),
            headers=WINDOW,
            json={"cards": [card] * card_line_api.MAX_CHECK_CARDS},
        )
    for reply in replies:
        _refused(reply, 400, "invalid_body")
    assert full.status_code == 200, full.text  # 16 cards is the limit, not past it


def test_check_answers_each_cards_first_refusal_in_order(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """None for a card Start would claim, else its code; a code with no status answers
    `unavailable`. Each card reaches the service with its own `auto`."""
    calls: list[tuple[str, str, str, bool]] = []
    codes = {"a.md": None, "b.md": "model_unlisted", "c.md": "not_a_status", "d.md": "auto_full"}

    class Recorded(CardLine):
        async def check(
            self,
            vault_id: str,
            ref: str,
            bot_id: str,
            *,
            auto: bool = False,
            start_key: str | None = None,
        ) -> None:
            calls.append((vault_id, ref, bot_id, auto))
            if (code := codes[ref]) is not None:
                raise CodeError(code)

    monkeypatch.setattr(server, "CardLine", Recorded)
    built = _build(_folders(tmp_path))
    bot_id = str(uuid.uuid4())
    cards = [{"ref": ref, "bot_id": bot_id, "auto": ref == "d.md"} for ref in codes]
    with running(built) as client:
        vault_id = _vault_id(built)
        reply = client.post(_url(vault_id, "check"), headers=WINDOW, json={"cards": cards})
    assert reply.status_code == 200, reply.text
    assert reply.json() == {"codes": [None, "model_unlisted", "unavailable", "auto_full"]}
    assert reply.headers["cache-control"] == "no-store"
    assert calls == [(vault_id, card["ref"], bot_id, card["auto"]) for card in cards]


def test_unclaim_answers_whether_the_service_gave_the_claim_back(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[tuple[str, str, str]] = []
    given = str(uuid.uuid4())

    class Recorded(CardLine):
        async def unclaim(self, vault_id: str, ref: str, session_id: str) -> bool:
            calls.append((vault_id, ref, session_id))
            return session_id == given

    monkeypatch.setattr(server, "CardLine", Recorded)
    built = _build(_folders(tmp_path))
    kept = str(uuid.uuid4())
    with running(built) as client:
        vault_id = _vault_id(built)
        replies = [
            client.post(
                _url(vault_id, "unclaim"), headers=WINDOW, json={"ref": REF, "session_id": session}
            )
            for session in (given, kept)
        ]
    assert [(reply.status_code, reply.json()) for reply in replies] == [
        (200, {"unclaimed": True}),
        (200, {"unclaimed": False}),
    ]
    assert calls == [(vault_id, REF, given), (vault_id, REF, kept)]


def test_check_has_a_limiter_of_its_own_with_room_for_one(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """While one dry run is in, a second is `overloaded` and a give-back still answers."""
    entered = threading.Event()
    release = threading.Event()

    class Blocking(CardLine):
        async def check(
            self,
            vault_id: str,
            ref: str,
            bot_id: str,
            *,
            auto: bool = False,
            start_key: str | None = None,
        ) -> None:
            entered.set()
            await asyncio.to_thread(release.wait, HANG_GUARD_S)

        async def unclaim(self, vault_id: str, ref: str, session_id: str) -> bool:
            return True

    monkeypatch.setattr(server, "CardLine", Blocking)
    built = _build(_folders(tmp_path))
    bodies = _bodies()
    replies: list[Any] = []
    with running(built) as client:
        vault_id = _vault_id(built)
        first = threading.Thread(
            target=lambda: replies.append(
                client.post(_url(vault_id, "check"), headers=WINDOW, json=bodies["check"])
            )
        )
        first.start()
        try:
            assert entered.wait(HANG_GUARD_S), "the first check never started"
            second = client.post(_url(vault_id, "check"), headers=WINDOW, json=bodies["check"])
            unclaimed = client.post(
                _url(vault_id, "unclaim"), headers=WINDOW, json=bodies["unclaim"]
            )
        finally:
            release.set()
            first.join(HANG_GUARD_S)
    _refused(second, card_line_api.STATUS["overloaded"], "overloaded")
    assert (unclaimed.status_code, unclaimed.json()) == (200, {"unclaimed": True})
    [done] = replies
    assert (done.status_code, done.json()) == (200, {"codes": [None]})


def test_unclaim_has_a_limiter_of_its_own_with_the_shared_one_full(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """While two Starts fill the shared limiter, a give-back still answers."""
    entered = threading.Semaphore(0)
    release = threading.Event()

    class Blocking(CardLine):
        async def start(self, *args: Any, **kwargs: Any) -> Any:
            entered.release()
            await asyncio.to_thread(release.wait, HANG_GUARD_S)

        async def unclaim(self, vault_id: str, ref: str, session_id: str) -> bool:
            return True

    monkeypatch.setattr(server, "CardLine", Blocking)
    built = _build(_folders(tmp_path))
    bodies = _bodies()
    with running(built) as client:
        vault_id = _vault_id(built)
        starts = [
            threading.Thread(
                target=lambda: client.post(
                    _url(vault_id, "start"), headers=WINDOW, json=bodies["start"]
                )
            )
            for _ in range(card_line_api.MAX_CARD_LINE_REQUESTS)
        ]
        for thread in starts:
            thread.start()
        try:
            for _ in starts:
                assert entered.acquire(timeout=HANG_GUARD_S), "a start never began"
            unclaimed = client.post(
                _url(vault_id, "unclaim"), headers=WINDOW, json=bodies["unclaim"]
            )
        finally:
            release.set()
            for thread in starts:
                thread.join(HANG_GUARD_S)
    assert (unclaimed.status_code, unclaimed.json()) == (200, {"unclaimed": True})


def test_the_ops_route_claims_with_201_and_refuses_with_fixed_words(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A delivery to Ops answers 201 with the service's `{run_id}`, the body's five values in the
    service's order; the service's refusals answer 409 with their fixed words; the route is an
    owner gate."""
    calls: list[tuple[str, ...]] = []
    refusals = {"a": "ops_busy", "b": "ops_capped", "c": "ops_given", "e": "owner_stopped"}

    class Recorded(CardLine):
        async def hand_to_ops(
            self,
            vault_id: str,
            ref: str,
            bot_id: str,
            session_id: str,
            ops_key: str,
            *,
            chief: bool = False,
        ) -> dict[str, str]:
            assert not chief
            calls.append((vault_id, ref, bot_id, session_id, ops_key))
            if (code := refusals.get(ops_key[0])) is not None:
                raise CodeError(code)
            return {"run_id": "r"}

    monkeypatch.setattr(server, "CardLine", Recorded)
    built = _build(_folders(tmp_path))
    body = _bodies()["ops"]
    with running(built) as client:
        vault_id = _vault_id(built)
        url = _url(vault_id, "ops")
        done = client.post(url, headers=WINDOW, json=body)
        refused = [
            client.post(url, headers=WINDOW, json={**body, "ops_key": letter * 64})
            for letter in refusals
        ]
    assert (done.status_code, done.json()) == (201, {"run_id": "r"})
    assert done.headers["cache-control"] == "no-store"
    assert calls[0] == (vault_id, *body.values())
    for reply, (code, message) in zip(
        refused,
        [
            ("ops_busy", "Ops is already working on a card."),
            ("ops_capped", "Ops has had 6 cards in the last day."),
            ("ops_given", "Ops already had this card in this state."),
            ("owner_stopped", "You stopped this card's run, so it waits for you."),
        ],
        strict=True,
    ):
        _refused(reply, 409, code)
        assert reply.json()["error"]["message"] == message
    assert ("POST", "/api/v2/kanban/{vault_id}/ops") in card_line_api.OWNER_GATES


def test_ops_shares_the_limiter_of_start(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """While two Starts fill the shared limiter, a delivery to Ops is `overloaded`."""
    entered = threading.Semaphore(0)
    release = threading.Event()

    class Blocking(CardLine):
        async def start(self, *args: Any, **kwargs: Any) -> Any:
            entered.release()
            await asyncio.to_thread(release.wait, HANG_GUARD_S)

    monkeypatch.setattr(server, "CardLine", Blocking)
    built = _build(_folders(tmp_path))
    bodies = _bodies()
    with running(built) as client:
        vault_id = _vault_id(built)
        starts = [
            threading.Thread(
                target=lambda: client.post(
                    _url(vault_id, "start"), headers=WINDOW, json=bodies["start"]
                )
            )
            for _ in range(card_line_api.MAX_CARD_LINE_REQUESTS)
        ]
        for thread in starts:
            thread.start()
        try:
            for _ in starts:
                assert entered.acquire(timeout=HANG_GUARD_S), "a start never began"
            delivered = client.post(_url(vault_id, "ops"), headers=WINDOW, json=bodies["ops"])
        finally:
            release.set()
            for thread in starts:
                thread.join(HANG_GUARD_S)
    _refused(delivered, card_line_api.STATUS["overloaded"], "overloaded")


@pytest.mark.parametrize(
    ("code", "status", "message"),
    [
        (
            "provider_unavailable",
            503,
            "Claude Code isn't ready to start chats. Check it in Settings › Providers.",
        ),
        (
            "models_unread",
            409,
            "VIKI Agent hasn't read Claude Code's model list since it changed. Start any chat "
            "once, then try again.",
        ),
        (
            "model_unlisted",
            409,
            "This Bot's profile pins a model Claude Code doesn't list now. Switch it in "
            "Settings › Bots.",
        ),
        (
            "launch_blocked",
            409,
            "This Bot's profile can't start a chat now. Settings › Bots says why.",
        ),
    ],
)
def test_a_bots_launch_refusals_answer_with_fixed_words(
    code: str, status: int, message: str
) -> None:
    reply = card_line_api.refusal(code)
    assert reply.status_code == status
    assert json.loads(bytes(reply.body)) == {"error": {"code": code, "message": message}}


def test_start_takes_auto_only_as_exactly_true(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The window's automatic first start sends `auto: true`; the owner's Start sends no `auto`
    and reaches the service unchanged. Any other `auto` value is `invalid_body`."""
    calls: list[tuple[str, str, str, str, bool, bool]] = []

    class Recorded(CardLine):
        async def start(
            self,
            vault_id: str,
            ref: str,
            bot_id: str,
            session_id: str,
            *,
            auto: bool = False,
            start_key: str | None = None,
            retry: bool = False,
            wake: bool = False,
        ) -> dict[str, Any]:
            calls.append((vault_id, ref, bot_id, session_id, auto, wake))
            return {"run_id": "r", "worktree_id": "w", "branch": BRANCH, "made": True}

    monkeypatch.setattr(server, "CardLine", Recorded)
    built = _build(_folders(tmp_path))
    body = _bodies()["start"]
    with running(built) as client:
        vault_id = _vault_id(built)
        url = _url(vault_id, "start")
        owner = client.post(url, headers=WINDOW, json=body)
        auto = client.post(url, headers=WINDOW, json={**body, "auto": True})
        wake = client.post(url, headers=WINDOW, json={**body, "wake": True})
        bad = [
            client.post(url, headers=WINDOW, json={**body, "auto": value})
            for value in (False, 1, "true", None)
        ]
    assert (owner.status_code, auto.status_code, wake.status_code) == (201, 201, 201)
    assert calls == [
        (vault_id, REF, body["bot_id"], body["session_id"], False, False),
        (vault_id, REF, body["bot_id"], body["session_id"], True, False),
        (vault_id, REF, body["bot_id"], body["session_id"], False, True),
    ]
    for reply in bad:
        _refused(reply, 400, "invalid_body")


def test_start_and_check_take_an_optional_start_key(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A `start_key` string reaches the service as sent, with `auto` as sent (the service refuses a
    key without `auto`); a body or card without one reaches it as before; a key that is not a
    string is `invalid_body`, and a check card still needs exactly its keys."""
    starts: list[tuple[bool, str | None]] = []
    checks: list[dict[str, Any]] = []

    class Recorded(CardLine):
        async def start(self, *args: Any, auto: bool = False, **kwargs: Any) -> dict[str, Any]:
            starts.append((auto, kwargs.get("start_key")))
            return {"run_id": "r", "worktree_id": "w", "branch": BRANCH, "made": True}

        async def check(self, vault_id: str, ref: str, bot_id: str, **kwargs: Any) -> None:
            checks.append(kwargs)

    monkeypatch.setattr(server, "CardLine", Recorded)
    built = _build(_folders(tmp_path))
    body = _bodies()["start"]
    key = "a" * 64
    card = {"ref": REF, "bot_id": str(uuid.uuid4()), "auto": True}
    with running(built) as client:
        vault_id = _vault_id(built)
        url = _url(vault_id, "start")
        keyed = client.post(url, headers=WINDOW, json={**body, "auto": True, "start_key": key})
        bare = client.post(url, headers=WINDOW, json={**body, "start_key": key})
        plain = client.post(url, headers=WINDOW, json={**body, "auto": True})
        bad_start = [
            client.post(url, headers=WINDOW, json={**body, "auto": True, "start_key": value})
            for value in (7, None, ["a"])
        ]
        check = _url(vault_id, "check")
        both = client.post(
            check, headers=WINDOW, json={"cards": [{**card, "start_key": key}, card]}
        )
        bad_check = [
            client.post(check, headers=WINDOW, json={"cards": [{**card, "start_key": value}]})
            for value in (7, None)
        ] + [
            client.post(
                check,
                headers=WINDOW,
                json={"cards": [{"ref": REF, "bot_id": card["bot_id"], "start_key": key}]},
            )
        ]
    assert (keyed.status_code, bare.status_code, plain.status_code) == (201, 201, 201)
    assert starts == [(True, key), (False, key), (True, None)]
    assert both.status_code == 200, both.text
    assert checks == [{"auto": True, "start_key": key}, {"auto": True}]
    for reply in [*bad_start, *bad_check]:
        _refused(reply, 400, "invalid_body")


def test_start_takes_an_optional_retry(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """`retry: true` reaches the service as `retry=True`, beside `auto` and `start_key` as sent (the
    service refuses a retry without both); a body without one reaches it with no `retry` at all;
    any other value is `invalid_body`."""
    calls: list[dict[str, Any]] = []

    class Recorded(CardLine):
        async def start(self, *args: Any, **kwargs: Any) -> dict[str, Any]:
            calls.append(kwargs)
            return {"run_id": "r", "worktree_id": "w", "branch": BRANCH, "made": True}

    monkeypatch.setattr(server, "CardLine", Recorded)
    built = _build(_folders(tmp_path))
    body = _bodies()["start"]
    key = "a" * 64
    with running(built) as client:
        vault_id = _vault_id(built)
        url = _url(vault_id, "start")
        retried = client.post(
            url, headers=WINDOW, json={**body, "auto": True, "start_key": key, "retry": True}
        )
        bare = client.post(url, headers=WINDOW, json={**body, "retry": True})
        keyed = client.post(url, headers=WINDOW, json={**body, "auto": True, "start_key": key})
        owner = client.post(url, headers=WINDOW, json=body)
        bad = [
            client.post(
                url, headers=WINDOW, json={**body, "auto": True, "start_key": key, "retry": value}
            )
            for value in (False, 1, "true", None, [True])
        ]
    assert [reply.status_code for reply in (retried, bare, keyed, owner)] == [201] * 4
    assert calls == [
        {"auto": True, "start_key": key, "retry": True},
        {"retry": True},
        {"auto": True, "start_key": key},
        {},
    ]
    for reply in bad:
        _refused(reply, 400, "invalid_body")


@pytest.mark.parametrize(
    ("code", "message"),
    [
        ("auto_off", "This project doesn't let its Bots work on their own."),
        ("auto_vault_off", "This vault doesn't let its Bots work on their own."),
        ("auto_held", "Cards don't start by themselves right now. Try again later."),
        ("auto_full", "Enough cards started by themselves are running. This one waits."),
        ("card_started", "This card has started before, so it waits for your Start."),
        (
            "card_seat",
            "This card's code stays with the Bot whose worktree it uses, so it waits for your "
            "Start.",
        ),
        ("auto_budget", "This card has started 8 times, so it waits for your Start."),
        (
            "auto_unapproved",
            "This card needs your first Start before a Bot can work on it automatically.",
        ),
        ("retry_early", "This card's run ended less than a minute ago."),
        ("retry_used", "This card was already tried again once."),
        ("ops_busy", "Ops is already working on a card."),
        ("ops_capped", "Ops has had 6 cards in the last day."),
        ("ops_given", "Ops already had this card in this state."),
        ("owner_stopped", "You stopped this card's run, so it waits for you."),
    ],
)
def test_an_automatic_starts_refusals_answer_409_with_fixed_words(code: str, message: str) -> None:
    reply = card_line_api.refusal(code)
    assert reply.status_code == 409
    assert json.loads(bytes(reply.body)) == {"error": {"code": code, "message": message}}


def test_let_it_land_takes_every_hold_the_owner_may_release_and_no_other(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    calls: list[tuple[str, ...]] = []

    def release_hold(_self: Any, *args: str) -> None:
        calls.append(args)

    monkeypatch.setattr(server.CardPublish, "release_hold", release_hold)
    built = _build(_folders(tmp_path))
    body = _bodies()["let-it-land"]
    with running(built) as client:
        vault_id = _vault_id(built)

        def post(reason: object) -> Any:
            url = _url(vault_id, "let-it-land")
            return client.post(url, headers=WINDOW, json={**body, "reason": reason})

        released = [post(reason) for reason in OWNER_RELEASES]
        others = [*(set(LANDING_STATES) - set(OWNER_RELEASES)), "", "GitHub", None, ["github"]]
        refused = [post(reason) for reason in others]
    assert {"github", "dependency", "private_text", "merge_refused", "no_checks"} == set(
        OWNER_RELEASES
    )
    for reply in released:
        assert (reply.status_code, reply.json()) == (200, {"released": True})
    for reply in refused:
        _refused(reply, 400, "invalid_body")
    assert calls == [
        (vault_id, body["run_id"], body["head_oid"], reason) for reason in OWNER_RELEASES
    ]


def test_publish_takes_auto_only_as_exactly_true(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The window's automatic publish after a passed check sends `auto: true`; the owner's
    Publish sends no `auto` and reaches the service unchanged. Any other `auto` value, `false`
    included, is `invalid_body` and reaches no service."""
    calls: list[tuple[tuple[Any, ...], bool]] = []

    class Recorded:
        def __init__(self, *_args: Any, **_kwargs: Any) -> None:
            pass

        def stop(self) -> None:
            pass

        def published_cards(self) -> frozenset[tuple[str, str]]:
            return frozenset()

        async def publish(self, *args: Any, auto: bool = False) -> Published:
            calls.append((args, auto))
            return Published(OID, 7, "https://github.com/o/r/pull/7")

    monkeypatch.setattr(server, "CardPublish", Recorded)
    built = _build(_folders(tmp_path))
    body = _bodies()["publish"]
    with running(built) as client:
        vault_id = _vault_id(built)
        url = _url(vault_id, "publish")
        owner = client.post(url, headers=WINDOW, json=body)
        auto = client.post(url, headers=WINDOW, json={**body, "auto": True})
        bad = [
            client.post(url, headers=WINDOW, json={**body, "auto": value})
            for value in (False, 1, "true", None, [True])
        ]
    assert (owner.status_code, auto.status_code) == (201, 201), (owner.text, auto.text)
    values = (vault_id, *body.values())  # the body's keys are in the service's order
    assert calls == [(values, False), (values, True)]
    for reply in bad:
        _refused(reply, 400, "invalid_body")


@pytest.mark.parametrize(
    ("code", "message"),
    [
        ("auto_unchecked", "This card waits for your Publish."),
        ("auto_moved", "The card's branch moved after its check. It waits for your Publish."),
        ("auto_done", "This check's work was published before."),
        (
            "auto_ci",
            "This change could start your repository's GitHub Actions, or it touches GitHub "
            "settings or a private file, so it waits for your Publish.",
        ),
        (
            "auto_foreign",
            "This branch carries commits from another branch, so it waits for your Publish.",
        ),
    ],
)
def test_an_automatic_publishs_refusals_answer_409_with_fixed_words(
    code: str, message: str
) -> None:
    reply = card_line_api.refusal(code)
    assert reply.status_code == 409
    assert json.loads(bytes(reply.body)) == {"error": {"code": code, "message": message}}


def _plain_card_app(tmp_path: Path) -> tuple[Built, str]:
    folders = _folders(tmp_path)
    built = _build(folders)
    vault_id = _vault_id(built)
    with built.manager.app_state.store._connection(write=True) as connection:
        connection.execute(
            "UPDATE workspaces SET policy='ordinary',bootstrap='complete' WHERE workspace_id=?",
            (vault_id,),
        )
    card = folders.vault / REF
    card.parent.mkdir(parents=True)
    card.write_text("---\nstatus: todo\ntags: [owner/engineer]\n---\n\n# Fix login\n", "utf-8")
    return built, vault_id


def test_a_chat_created_bots_first_vault_card_waits_for_the_owners_start(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(DecisionLoopEngine, "starts_held", lambda self, *_, **__: False)
    monkeypatch.setattr(ProfileLaunchService, "launch_check", lambda *args, **kwargs: None)
    built, vault_id = _plain_card_app(tmp_path)
    profile_id = str(uuid.uuid4())
    profile = document()
    assert profile["runtime"]["permission_mode"] is None
    assert profile["tools"]["mcp_configuration"] is None
    profiles = ProfileService(built.manager.app_state.store)
    profiles.create(profile_id, str(uuid.uuid4()), profile)
    body = _bodies()["start"]
    with running(built) as client:
        grant_id, headers = _grant_headers(built)
        created = client.post(
            f"/api/agent/{grant_id}/bots",
            headers=headers,
            json={
                "bot_id": body["bot_id"],
                "profile_id": profile_id,
                "expected_profile_revision": 1,
                "workspace_id": vault_id,
            },
        )
        assert created.status_code == 201, created.text
        url = _url(vault_id, "start")
        reply = client.post(url, headers=WINDOW, json={**body, "auto": True})
        _refused(reply, 409, "auto_unapproved")
        for invalid in ({"wake": False}, {"wake": 1}, {"wake": True, "auto": True}):
            _refused(
                client.post(url, headers=WINDOW, json={**body, **invalid}), 400, "invalid_body"
            )
        wake = {**body, "wake": True}
        _refused(client.post(url, headers=WINDOW, json=wake), 409, "auto_unapproved")
        with built.manager.app_state.store._connection() as connection:
            assert not connection.execute("SELECT 1 FROM card_approvals").fetchall()
            assert not connection.execute("SELECT 1 FROM card_runs").fetchall()
        owner = client.post(url, headers=WINDOW, json=body)
        assert owner.status_code == 201, owner.text


def test_start_on_a_card_naming_no_project_reaches_the_bot_check(tmp_path: Path) -> None:
    built, vault_id = _plain_card_app(tmp_path)
    with running(built) as client:
        reply = client.post(_url(vault_id, "start"), headers=WINDOW, json=_bodies()["start"])
    _refused(reply, 400, "invalid_input")


def test_a_stuck_card_worktree_answers_409_with_words_pointing_to_projects() -> None:
    reply = card_line_api.refusal("card_worktree_stuck")
    assert reply.status_code == 409
    assert json.loads(bytes(reply.body)) == {
        "error": {
            "code": "card_worktree_stuck",
            "message": "This card's worktree couldn't be made. Remove it in Projects, then Start "
            "again.",
        }
    }


def _release_card(tmp_path: Path, status: str) -> Any:
    """Release of the card `REF` of project `demo` (the code folder), reading `status`."""
    folders = _folders(tmp_path)
    built = _build(folders)
    built.manager.app_state.store.ensure_project(folders.code_id, ["demo"], STAMP)
    card = folders.vault / REF
    card.parent.mkdir(parents=True)
    text = f"---\nstatus: {status}\ntags: [owner/engineer, project/demo]\n---\n\n# Fix login\n"
    card.write_text(text, "utf-8")
    with running(built) as client:
        return client.post(_url(_vault_id(built), "release"), headers=WINDOW, json={"ref": REF})


def test_release_of_a_finished_card_with_no_copy_releases_nothing(tmp_path: Path) -> None:
    reply = _release_card(tmp_path, "done")
    assert reply.status_code == 200, reply.text
    assert reply.json() == {"released": []}
    assert reply.headers["cache-control"] == "no-store"


def test_release_of_a_card_that_is_not_done_or_cancelled_is_refused(tmp_path: Path) -> None:
    _refused(_release_card(tmp_path, "working"), 409, "card_changed")


def test_publish_of_a_worktree_that_is_not_the_cards_is_refused(tmp_path: Path) -> None:
    built = _build(_folders(tmp_path))
    with running(built) as client:
        vault_id = _vault_id(built)
        reply = client.post(_url(vault_id, "publish"), headers=WINDOW, json=_bodies()["publish"])
    _refused(reply, 409, "not_card_worktree")


def test_the_card_run_watch_closes_a_card_session_through_the_manager(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    watches: list[CardRunWatch] = []

    class Seen(CardRunWatch):
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            super().__init__(*args, **kwargs)
            watches.append(self)

    closed: list[str] = []
    close = SessionManager.close

    async def recorded(self: SessionManager, session_id: str, **kwargs: Any) -> None:
        closed.append(session_id)
        await close(self, session_id, **kwargs)

    monkeypatch.setattr(server, "CardRunWatch", Seen)
    monkeypatch.setattr(SessionManager, "close", recorded)
    built = _build(_folders(tmp_path))
    session_id = str(uuid.uuid4())
    with running(built) as client:
        [watch] = watches
        hook = watch._before_end
        assert hook is not None
        assert hook == built.manager.close
        client.portal.call(hook, session_id)  # type: ignore[union-attr]
    assert closed[:1] == [session_id]


def test_the_watch_hands_card_run_ends_to_the_card_line_and_launch_releases_finished_cards(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    watches: list[CardRunWatch] = []
    reconciled = threading.Event()

    class Seen(CardRunWatch):
        def __init__(self, *args: Any, **kwargs: Any) -> None:
            super().__init__(*args, **kwargs)
            watches.append(self)

        async def reconcile(self) -> None:
            await super().reconcile()
            reconciled.set()

    ended: list[str] = []
    launched: list[bool] = []
    asked: list[str | None] = []
    released = threading.Event()
    changed = threading.Event()
    baseline = threading.Event()

    class Recorded(CardLine):
        async def run_ended(self, run_id: str) -> None:
            ended.append(run_id)

        async def release_finished(self, vault_id: str | None = None) -> None:
            launched.append(reconciled.is_set())  # after the launch's card runs are ended
            asked.append(vault_id)
            released.set()
            if len(asked) > 1:
                changed.set()

    # The watch polls fast and settles at once; the watched folder's baseline is its first stamp.
    real_create_app = server.create_app
    monkeypatch.setattr(
        server,
        "create_app",
        lambda **kwargs: real_create_app(**kwargs, kanban_poll_s=0.05, kanban_settle_s=0),
    )
    real_stamp = VaultService.folder_stamp

    def observed(self: VaultService, workspace_id: str, name: str) -> Any:
        try:
            return real_stamp(self, workspace_id, name)
        finally:
            baseline.set()

    monkeypatch.setattr(VaultService, "folder_stamp", observed)
    monkeypatch.setattr(server, "CardRunWatch", Seen)
    monkeypatch.setattr(server, "CardLine", Recorded)
    folders = _folders(tmp_path)
    (folders.vault / KANBAN_FOLDER).mkdir()
    spaces = folders.spaces(AppState(tmp_path / "data" / "state.json", Prefs()))
    vault, _ = spaces.register_existing(str(uuid.uuid4()), str(folders.vault))  # the launch's own
    spaces.select(str(uuid.uuid4()), vault.workspace_id)  # the active vault is the one watched
    built = _build(folders)
    run_id = str(uuid.uuid4())
    with running(built) as client:
        assert released.wait(HANG_GUARD_S), "launch never released finished cards"
        [watch] = watches
        hook = watch._after_end
        assert hook is not None
        client.portal.call(hook, run_id)  # type: ignore[union-attr]
        # A card written into the watched vault's kanban/ folder reaches the card line once the
        # folder has settled, for that vault only.
        assert baseline.wait(HANG_GUARD_S)
        put(folders.vault / KANBAN_FOLDER / "a.md", "---\nstatus: done\n---\n")
        assert changed.wait(HANG_GUARD_S), "the watch never reached the card line"
    assert launched == [True, True]
    assert asked == [None, _vault_id(built)]
    assert ended == [run_id]


def test_a_card_sessions_driver_still_closing_counts_as_live_for_spawn_release_and_publish(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    seen: dict[str, dict[str, Any]] = {}

    def spy(name: str, real: Callable[..., Any]) -> Callable[..., Any]:
        def made(*args: Any, **kwargs: Any) -> Any:
            seen[name] = kwargs
            return real(*args, **kwargs)

        return made

    for name in ("BotCode", "CardLine", "CardPublish"):
        monkeypatch.setattr(server, name, spy(name, getattr(server, name)))
    built = _build(_folders(tmp_path))
    session_id = str(uuid.uuid4())
    with running(built):
        probes = [
            seen["BotCode"]["copy_held"],
            seen["CardLine"]["live"],
            seen["CardPublish"]["live"],
        ]
        assert [probe(session_id) for probe in probes] == [False, False, False]
        # A driver this session made for a Bot code copy whose close has not finished.
        built.manager._copy_uses[cast(Any, object())] = (str(uuid.uuid4()), session_id)
        assert [probe(session_id) for probe in probes] == [True, True, True]
        assert [probe(str(uuid.uuid4())) for probe in probes] == [False, False, False]
        built.manager._copy_uses.clear()


def test_shutdown_waits_for_a_publish_that_is_still_running(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    entered = threading.Event()
    release = threading.Event()
    closing = threading.Event()
    shut = threading.Event()
    replied = threading.Event()

    class Blocking:
        def __init__(self, *_args: Any, **_kwargs: Any) -> None:
            pass

        def stop(self) -> None:
            pass

        def published_cards(self) -> frozenset[tuple[str, str]]:
            return frozenset()

        async def publish(self, *_args: Any) -> Published:
            entered.set()
            await asyncio.to_thread(release.wait, HANG_GUARD_S)
            return Published(OID, 41, "https://github.com/o/r/pull/41")

    monkeypatch.setattr(server, "CardPublish", Blocking)
    built = _build(_folders(tmp_path))
    vault_id = _vault_id(built)
    close_all: Callable[[], Any] = built.manager.close_all

    async def closing_all() -> None:
        closing.set()
        await close_all()

    monkeypatch.setattr(built.manager, "close_all", closing_all)

    async def watched(scope: Any, receive: Any, send: Any) -> None:
        async def spy(message: Any) -> None:
            if message["type"] == "lifespan.shutdown.complete":
                shut.set()
                # The test client stops serving once shutdown completes, which would cut off a
                # reply the request thread is still reading: hold the completion until it has it.
                await asyncio.to_thread(replied.wait, HANG_GUARD_S)
            await send(message)

        await built.app(scope, receive, spy if scope["type"] == "lifespan" else send)

    client = TestClient(watched, base_url=BASE)
    client.__enter__()
    replies: list[Any] = []

    def ask() -> None:
        try:
            url = _url(vault_id, "publish")
            replies.append(client.post(url, headers=WINDOW, json=_bodies()["publish"]))
        finally:
            replied.set()

    request = threading.Thread(target=ask)
    closer = threading.Thread(target=lambda: client.__exit__(None, None, None))
    try:
        request.start()
        assert entered.wait(HANG_GUARD_S), "the publish never started"
        closer.start()
        assert closing.wait(HANG_GUARD_S), "shutdown never began"
        # The publish is still blocked, so shutdown must still be waiting for it.
        assert not shut.wait(1.0), "shutdown finished while a publish was still running"
    finally:
        release.set()
        request.join(HANG_GUARD_S)
        closer.join(HANG_GUARD_S)
    assert shut.is_set()
    assert not request.is_alive() and not closer.is_alive()
    [reply] = replies
    assert reply.status_code == 201, reply.text
    assert reply.json() == {
        "outcome": "published",
        "pushed_oid": OID,
        "number": 41,
        "url": "https://github.com/o/r/pull/41",
    }
