"""A chat goes on with the other agent and back, over the routes: who is let in, what the message
that makes the change records, and what one that never went out takes back. The drivers are doubles;
`tests/test_agent_change_server.py` runs the real ones."""

from __future__ import annotations

import asyncio
import uuid
from typing import Any

import httpx
import pytest

from tests.conversations.test_chat_parts import NOW
from tests.conversations.test_command_api import (
    ASSET,
    AUTH,
    BASE,
    PATH,
    SID,
    WRITE,
    add_turn,
    assemble,
    quoted,
    settle,
)
from tests.persistence.test_storage_schema50 import _every_row
from viki_agent.conversations.continuation import Entry, Exchange
from viki_agent.events import TextDone, TurnDone, Usage

CLAUDE, CODEX = SID, ASSET
THIRD, FOURTH, UNKNOWN = (f"{n * 8}-1111-4111-8111-111111111111" for n in "456")


class Chats:
    """Open and idle sessions of one folder: Claude Code's, and some that say they are Codex's."""

    def __init__(self, client: httpx.AsyncClient, rig: Any) -> None:
        self.client = client
        self.app, self.state, self.manager, self.drivers, self.drafts = rig

    def open(self, session_id: str, *, codex: bool = False, fresh: bool = False) -> Any:
        actor = self.manager.create(session_id) if fresh else self.manager.open(session_id)
        if codex:
            actor.provider = "codex"
        return actor

    async def go_on(self, source: str, target: str, text: str = "Go on") -> httpx.Response:
        """What the window does when the user picks the other agent and sends."""
        response = await self.post(source, target, text)
        await settle(self.app.state.commands)
        return response

    async def post(self, source: str, target: str, text: str = "Go on") -> httpx.Response:
        draft = self.drafts.save(target, self.drafts.get(target).revision, text)
        body = {
            "command_id": str(uuid.uuid4()),
            "session_id": target,
            "generation": self.manager.get(target).generation,
            "draft_revision": draft.revision,
            "continuation": {
                "session_id": source,
                "generation": self.manager.get(source).generation,
            },
        }
        return await self.client.post(PATH, headers=WRITE, json=body)

    async def say(self, session_id: str, text: str) -> httpx.Response:
        """An ordinary message."""
        draft = self.drafts.save(session_id, self.drafts.get(session_id).revision, text)
        body = {
            "command_id": str(uuid.uuid4()),
            "session_id": session_id,
            "generation": self.manager.get(session_id).generation,
            "draft_revision": draft.revision,
        }
        response = await self.client.post(PATH, headers=WRITE, json=body)
        await settle(self.app.state.commands)
        return response

    async def parts(self, session_id: str) -> list[dict[str, Any]]:
        answer = await self.client.get(f"/api/v2/sessions/{session_id}/parts", headers=AUTH)
        assert answer.status_code == 200, answer.text
        return answer.json()["parts"]

    def recorded(self) -> list[tuple[int, str]]:
        with self.state.store._connection() as connection:
            return connection.execute(
                "SELECT position,session_id FROM chat_parts ORDER BY chat_id,position"
            ).fetchall()

    def everything(self) -> dict[str, Any]:
        """The store but for the send itself."""
        with self.state.store._connection() as connection:
            rows = _every_row(connection)
        return {name: found for name, found in rows.items() if name not in ("commands", "drafts")}

    def messages_sent(self) -> int:
        return sum(call.startswith("send ") for driver in self.drivers for call in driver.calls)


def part(session_id: str, provider: str) -> dict[str, Any]:
    return {"session_id": session_id, "provider": provider, "model": None}


@pytest.fixture
async def chats(tmp_path):
    app, *rest = assemble(tmp_path)
    async with (
        app.router.lifespan_context(app),
        httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url=BASE) as client,
    ):
        yield Chats(client, (app, *rest))


async def there(chats: Chats) -> None:
    """Codex began the chat and Claude Code has it now, one answer each."""
    add_turn(chats.open(CODEX, codex=True), "First question", "First answer")
    chats.open(CLAUDE, fresh=True)
    assert (await chats.go_on(CODEX, CLAUDE, "Second question")).status_code == 202
    claude = chats.manager.get(CLAUDE)
    claude._emit(TextDone(block_id="a", text="Second answer"))
    claude._emit(TurnDone(status="success", usage=Usage()))


# ---- the way there and back ----------------------------------------------------------------------


async def test_the_message_that_changes_the_agent_makes_one_chat(chats: Chats) -> None:
    add_turn(chats.open(CODEX, codex=True), "First question", "First answer")
    chats.open(CLAUDE, fresh=True)
    assert await chats.parts(CODEX) == [part(CODEX, "claude")]  # no Codex chat of this store
    assert await chats.parts(UNKNOWN) == [part(UNKNOWN, "claude")]
    receipt = await chats.go_on(CODEX, CLAUDE)
    both = [part(CODEX, "codex"), part(CLAUDE, "claude")]
    assert (receipt.status_code, receipt.json()["parts"]) == (202, both)
    assert await chats.parts(CODEX) == await chats.parts(CLAUDE) == both
    assert chats.recorded() == [(1, CODEX), (2, CLAUDE)]


async def test_an_ordinary_message_has_no_parts_and_records_none(chats: Chats) -> None:
    chats.open(CLAUDE)
    answer = await chats.say(CLAUDE, "Hello")
    assert answer.status_code == 202 and "parts" not in answer.json()
    assert chats.recorded() == []


async def test_the_way_back_quotes_only_what_that_agent_missed(chats: Chats) -> None:
    await there(chats)
    receipt = await chats.go_on(CLAUDE, CODEX, "Third question")
    assert receipt.status_code == 202
    assert [entry["session_id"] for entry in receipt.json()["parts"]] == [CODEX, CLAUDE, CODEX]
    message, missed = quoted(chats.drivers[-1])
    assert message == "Third question"
    assert missed == [
        {"agent": "claude", "user": "Second question", "assistant": "Second answer"},
    ]
    assert chats.recorded() == [(1, CODEX), (2, CLAUDE), (3, CODEX)]


async def test_an_agent_that_missed_nothing_gets_an_empty_quote(
    chats: Chats, monkeypatch: Any
) -> None:
    """The quote marks where the part begins, so it is always there."""
    await there(chats)

    async def messages(_source: Any, _seconds: float) -> list[Entry]:
        return [Exchange("codex", "First question", "First answer")]

    monkeypatch.setattr(chats.app.state.commands._chats, "messages", messages)
    assert (await chats.go_on(CLAUDE, CODEX, "Again")).status_code == 202
    assert quoted(chats.drivers[-1]) == ("Again", [])


async def test_a_new_session_of_an_agent_that_had_a_part_gets_the_whole_chat(chats: Chats) -> None:
    """The window starts one when the agent's own session cannot be opened again."""
    await there(chats)
    chats.open(THIRD, codex=True, fresh=True)
    receipt = await chats.go_on(CLAUDE, THIRD, "Third question")
    assert receipt.status_code == 202
    _, told = quoted(chats.drivers[-1])
    # The first part is older than this launch and has no file here: a gap stands for the rest.
    assert [entry.get("user") for entry in told] == [None, "First question", "Second question"]
    assert chats.recorded() == [(1, CODEX), (2, CLAUDE), (3, THIRD)]


# ---- who is not let in ---------------------------------------------------------------------------


async def test_a_message_into_a_part_the_chat_has_left_is_refused(chats: Chats) -> None:
    """Another window can still show that part. Its draft stays."""
    await there(chats)
    sent = chats.messages_sent()
    refused = await chats.say(CODEX, "Are you there?")
    assert (refused.status_code, refused.json()["error"]["code"]) == (409, "stale_generation")
    assert chats.drafts.get(CODEX).text == "Are you there?"
    assert chats.messages_sent() == sent
    assert (await chats.say(CLAUDE, "And you?")).status_code == 202
    assert chats.messages_sent() == sent + 1


def hand_over(chats: Chats, child: str) -> None:
    with chats.state.store._connection(write=True) as connection:
        connection.execute(
            "INSERT INTO worker_chats (session_id,parent_session,vault_id,created_at) "
            "VALUES (?,?,?,?)",
            (child, FOURTH, SID, NOW),
        )


CASES = [
    "used outside the chat",
    "in another chat",
    "source is not the newest part",
    "source was handed its work",
    "target was handed its work",
    "source is a profile chat",
    "target is a profile chat",
    "source is read-only",
    "target is read-only",
    "source has no tools",
    "target has no tools",
    "another folder",
    "source is busy",
    "target is busy",
    "source waits for an answer",
    "target waits for an answer",
    "the same agent",
    "source is closed",
]


@pytest.mark.parametrize("case", CASES)
async def test_who_may_not_go_back(chats: Chats, monkeypatch: Any, case: str) -> None:
    await there(chats)
    source, target = chats.manager.get(CLAUDE), chats.manager.get(CODEX)
    side = source if case.startswith("source") else target
    if case == "used outside the chat":
        target = chats.open(THIRD, codex=True)
    elif case == "in another chat":
        add_turn(chats.open(THIRD), "Other", "Chat")
        target = chats.open(FOURTH, codex=True, fresh=True)
        await chats.go_on(THIRD, FOURTH)
    elif case == "source is not the newest part":
        chats.open(THIRD, codex=True, fresh=True)
        await chats.go_on(CLAUDE, THIRD)
    elif case.endswith("handed its work"):
        hand_over(chats, side.session_id)
    elif case.endswith("profile chat"):
        side._profile = True
    elif case.endswith("read-only"):
        side._launch = type(side._launch)(side.session_id, resume=True, read_only_tools=True)
    elif case.endswith("no tools"):
        side._launch = type(side._launch)(
            side.session_id, resume=True, read_only_tools=True, no_tools=True
        )
    elif case == "another folder":

        async def folder(session_id: str) -> str | None:
            return "another folder" if session_id == CODEX else None

        monkeypatch.setattr(chats.manager, "_root_context", folder)
    elif case.endswith("busy"):
        assert await side.start()
        side._driver.busy = True
    elif case.endswith("waits for an answer"):
        assert await side.start()
        monkeypatch.setattr(side._driver, "pending", lambda: ["toolu_1"])
    elif case == "the same agent":
        target.provider = "claude"
    else:
        source._closed = True
    recorded, sent = chats.recorded(), chats.messages_sent()
    refused = await chats.go_on(CLAUDE, target.session_id, "Third question")
    assert refused.status_code in (404, 409), refused.text
    assert (chats.recorded(), chats.messages_sent()) == (recorded, sent)
    assert chats.drafts.get(target.session_id).text == "Third question"


async def test_an_earlier_part_is_refused_a_fresh_agent_too(chats: Chats) -> None:
    await there(chats)
    chats.open(THIRD, fresh=True)
    refused = await chats.go_on(CODEX, THIRD)
    assert (refused.status_code, refused.json()["error"]["code"]) == (409, "stale_generation")


async def test_two_windows_that_change_one_chat_make_one_change(chats: Chats) -> None:
    add_turn(chats.open(CODEX, codex=True), "First question", "First answer")
    targets = [THIRD, FOURTH]
    for session_id in targets:
        chats.open(session_id, fresh=True)
    answers = await asyncio.gather(*(chats.post(CODEX, target) for target in targets))
    await settle(chats.app.state.commands)
    commands = chats.app.state.commands.service.list().commands
    states = {command.session_id: command.state for command in commands}
    [won] = [session_id for session_id, state in states.items() if state == "unknown"]
    assert chats.recorded() == [(1, CODEX), (2, won)]
    assert chats.messages_sent() == 1
    lost = answers[targets.index(next(target for target in targets if target != won))]
    if lost.status_code == 202:
        assert (lost.json()["state"], lost.json()["reason"]) == (
            "not_dispatched",
            "runtime_changed",
        )
        assert "parts" not in lost.json()
    else:
        assert lost.json()["error"]["code"] == "stale_generation"


# ---- a message that never went out ---------------------------------------------------------------


@pytest.mark.parametrize("back", [False, True], ids=["first change", "way back"])
async def test_a_message_refused_after_the_record_takes_it_back(
    chats: Chats, monkeypatch: Any, back: bool
) -> None:
    if back:
        await there(chats)
        source, target = CLAUDE, CODEX
    else:
        add_turn(chats.open(CODEX, codex=True), "First question", "First answer")
        chats.open(CLAUDE, fresh=True)
        source, target = CODEX, CLAUDE
    label = {"title": "Release", "pinned": True, "color": "red"}
    patch = {"expected_revision": 0, "patch": label}
    path = f"/api/v2/session-metadata/{source}"
    assert (await chats.client.patch(path, headers=WRITE, json=patch)).status_code == 200
    service = chats.app.state.commands.service
    was, mark, recorded = chats.everything(), service.mark_dispatching, []

    def then_busy(*args: Any) -> Any:
        record = mark(*args)
        recorded.append(chats.recorded())
        assert chats.everything()["session_metadata"] != was["session_metadata"]
        chats.manager.get(source)._closed = True
        return record

    monkeypatch.setattr(service, "mark_dispatching", then_busy)
    sent = chats.messages_sent()
    receipt = await chats.go_on(source, target)
    assert receipt.status_code == 202 and "parts" not in receipt.json()
    assert (receipt.json()["state"], receipt.json()["reason"]) == (
        "not_dispatched",
        "runtime_changed",
    )
    assert len(recorded[0]) == (3 if back else 2)  # it was there, and is gone again
    assert chats.everything() == was and chats.messages_sent() == sent


async def test_a_send_that_may_have_gone_keeps_the_record(chats: Chats, monkeypatch: Any) -> None:
    add_turn(chats.open(CODEX, codex=True), "First question", "First answer")
    claude = chats.open(CLAUDE, fresh=True)

    async def lost(_text: str) -> None:
        raise ConnectionError("synthetic")

    assert await claude.start()
    monkeypatch.setattr(claude._driver, "send", lost)
    receipt = await chats.go_on(CODEX, CLAUDE)
    assert (receipt.json()["state"], len(receipt.json()["parts"])) == ("unknown", 2)
    assert chats.recorded() == [(1, CODEX), (2, CLAUDE)]


# ---- the route -----------------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("path", "headers", "status"),
    [
        (f"/api/v2/sessions/{SID}/parts", {}, 401),
        (f"/api/v2/sessions/{SID}/parts", {**AUTH, "origin": "http://other.test"}, 403),
        (f"/api/v2/sessions/{SID}/parts?x=1", AUTH, 400),
        ("/api/v2/sessions/not-an-id/parts", AUTH, 400),
    ],
)
async def test_the_parts_route_is_guarded_like_its_neighbours(
    chats: Chats, path: str, headers: dict[str, str], status: int
) -> None:
    assert (await chats.client.get(path, headers=headers)).status_code == status
