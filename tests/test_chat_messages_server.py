"""A chat's agent sends another chat a message through the whole server, after the user's click: the
scripted Claude Code and Codex of `test_handovers_server.py`, on either side."""

from __future__ import annotations

import json
import uuid
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import pytest

from tests.conversations.test_codex_sessions import _history, _mutate, _open
from tests.conversations.test_session import Seen, interrupt_ack, interrupt_in, watch
from tests.drivers.test_claude_app_tools import BEGIN, END
from tests.test_codex_handovers_server import call, codex_chat
from tests.test_handovers_server import (
    ABORTED,
    ASKING,
    HANG_GUARD_S,
    WINDOW,
    App,
    Stage,
    answered,
    hand_over,
    keep_transcript,
    listed,
    says,
    stop_all,
    tool_call,
)
from tests.test_server import authed
from viki_agent.app.message_tools import MessageTools
from viki_agent.conversations.chat_messages import from_chat
from viki_agent.drivers.provider import AgentProvider
from viki_agent.session import SessionManager
from viki_agent.storage import StateError

from replay import Entry, init_frame, out, result_frame, user_in

OTHER = "33333333-3333-4333-8333-333333333333"
THIRD = "44444444-4444-4444-8444-444444444444"
TEXT = "Rebase on main.\nThen run the settings tests."
NEXT = "Its answer stays in that chat. Tell the user it is sent and go on."


def message(number: int = 1, chat: str = "release", text: str = TEXT) -> list[Entry]:
    return [*tool_call(number, "message_chat", {"chat": chat, "message": text}), *answered(number)]


TURN = [*BEGIN, *message(), says("It is sent."), END]


@pytest.fixture
def stage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Stage:
    return Stage(tmp_path, monkeypatch, "manual")


def title(app: App, session_id: str, name: str, revision: int = 0, **more: Any) -> None:
    """The user renames a chat."""
    body = json.dumps({"expected_revision": revision, "patch": {"title": name, **more}})
    path = f"/api/v2/session-metadata/{session_id}"
    done = app.client.patch(path, headers=WINDOW, content=body)
    assert done.status_code == 200, done.text


def turns_kept(stage: Stage) -> list[str]:
    """Every message the scripted Codex got, as it was sent."""
    rows = (stage.data / "synthetic-turns.jsonl").read_text(encoding="utf-8").splitlines()
    return [
        item["content"][0]["text"]
        for row in rows
        for item in json.loads(row)["items"]
        if item["type"] == "userMessage"
    ]


def users_text(stage: Stage, session_id: str) -> list[str]:
    """Every message the Claude Code processes of a chat got."""
    return [
        frame["message"]["content"]
        for sid, child, _, _ in stage.children
        if sid == session_id
        for frame in child.process.replayer.seen
        if frame.get("type") == "user"
    ]


@contextmanager
def codex_beside(app: App, *, text: str | None = "First words") -> Iterator[tuple[Any, Any]]:
    """The other chat, a Codex one that is open in the window and called Release."""
    with authed(app.client) as ws:
        opened = _open(ws, OTHER, provider="codex")
        seen = app.seen[OTHER] = app.on_loop(watch, app.actor(OTHER))
        if text is not None:
            assert _mutate(ws, opened, "turn.send", text=text)[-1]["data"]["status"] == "applied"
        title(app, OTHER, "Release 0.3")
        if text == "First words":
            app.on_loop(lambda: seen.until("turn.done", 1, HANG_GUARD_S))
        yield ws, opened


def event(app: App, session_id: str, kind: str, count: int = 1) -> dict[str, Any]:
    seen: Seen = app.seen[session_id]
    return app.on_loop(lambda: seen.until(kind, count, HANG_GUARD_S))["data"]


def allow(app: App, state: str, agent: str, name: str = "Release 0.3") -> None:
    card = app.event("permission.requested")
    assert card["question"] == f'May I send this to "{name}"?'
    assert (card["tool"], card["summary"]) == (
        "Send a message",
        f"To: {name} ({agent}, {state})\n\n{TEXT}",
    )
    app.answer(ASKING, allow=True)


def shown(data: dict[str, Any]) -> tuple[Any, ...]:
    return data["text"], data["sent_from"]


FROM_CLAUDE = (TEXT, {"agent": "claude", "title": "T3 plan"})


def test_claude_code_sends_an_idle_codex_chat_a_message_that_starts_it(stage: Stage) -> None:
    keep_transcript(stage, ASKING, "T3 plan")
    with stage.launch() as app, codex_beside(app) as (ws, opened):
        app.ask(TURN)
        allow(app, "idle", "Codex")
        assert json.loads(app.tool_answer(1)) == {
            "sent_to": "Release 0.3",
            "chat": OTHER,
            "state": "started",
            "next": NEXT,
        }
        assert app.event("tool.started")["message"] == {"chat": "release"}
        assert app.event("tool.done")["message"] == {
            "title": "Release 0.3",
            "chat": OTHER,
            "joined": False,
            "refused": "",
        }
        assert app.event("turn.done")["status"] == "success"

        assert shown(event(app, OTHER, "user.message", 2)) == FROM_CLAUDE
        assert event(app, OTHER, "turn.done", 2)["status"] == "success"
        # Exactly what the card showed, and the app's tail.
        assert turns_kept(stage)[1:] == [from_chat(TEXT, "claude", "T3 plan")]
        # A reload, from what the app holds and from Codex's own history.
        snapshot = app.on_loop(app.actor(OTHER).recovery, None, 0)
        assert "VIKI message from" not in json.dumps([snapshot, list(app.seen[OTHER])], default=str)
        assert TEXT.splitlines()[0] not in app.stored_text()

    with stage.launch() as app, authed(app.client) as ws:
        page = _history(ws, _open(ws, OTHER, existing_only=True))
        sent = [e["data"] for e in page["events"] if e["type"] == "user.message"]
        assert shown(sent[-1]) == FROM_CLAUDE


def test_a_first_message_from_another_chat_names_the_chat_by_its_text(stage: Stage) -> None:
    keep_transcript(stage, OTHER, from_chat(TEXT, "codex", "T3 plan"))
    with stage.launch() as app:
        assert listed(app)[OTHER]["title"] == "Rebase on main. Then run the settings tests."


def test_codex_sends_a_closed_claude_code_chat_a_message_that_opens_it(stage: Stage) -> None:
    keep_transcript(stage, OTHER, "Release 0.3")
    with stage.launch() as app, codex_chat(app) as chat:
        title(app, ASKING, "T3 plan")
        chat.write(call("message_chat", chat="the RELEASE", message=TEXT))
        assert chat.reply().startswith("Not sent (no_such_chat): ")
        assert '- "Release 0.3" (Claude Code, closed), last used ' in chat.reply()
        assert chat.reply().endswith(", id 33333333")
        assert "permission.requested" not in app.seen[ASKING].types
        chat.write(call("message_chat", chat="33333333", message=TEXT))
        assert app.manager.get(OTHER) is None  # nothing opens before the click
        allow(app, "closed", "Claude Code")
        assert json.loads(chat.reply(2))["state"] == "started"
        assert app.actor(OTHER).live
        assert users_text(stage, OTHER) == [from_chat(TEXT, "codex", "T3 plan")]
        [(_, process, _, _)] = stage.children
        assert f"--resume={OTHER}" in process.argv
        assert TEXT.splitlines()[0] not in app.stored_text()


def test_a_codex_chat_at_work_takes_it_into_its_reply(stage: Stage) -> None:
    keep_transcript(stage, ASKING, "T3 plan")
    waits = call("message_chat", chat=ASKING, message="Hello")  # it waits for the user's answer
    with stage.launch() as app, codex_beside(app, text=waits):
        event(app, OTHER, "permission.requested")
        app.ask(TURN)
        allow(app, "at work", "Codex")
        assert json.loads(app.tool_answer(1))["state"] == "joined the running reply"
        assert event(app, OTHER, "steer.pending")["text"] == TEXT
        assert event(app, OTHER, "steer.pending")["sent_from"] == FROM_CLAUDE[1]
        assert shown(event(app, OTHER, "user.message", 2)) == FROM_CLAUDE
        app.answer(OTHER, allow=False)
        event(app, OTHER, "turn.done")
        assert app.seen[OTHER].types.count("turn.started") == 1
        assert turns_kept(stage) == [waits, from_chat(TEXT, "claude", "T3 plan")]


def test_a_claude_code_chat_at_work_takes_it_into_its_reply(stage: Stage) -> None:
    keep_transcript(stage, OTHER, "Release 0.3")
    busy = [user_in(), out(init_frame()), says("On it.", "one"), user_in(), out(result_frame())]
    stage.scripts[OTHER] = [busy]
    with stage.launch() as app, codex_chat(app) as chat:

        async def begin() -> None:
            actor = app.manager.open(OTHER, profile=False, agent_cli=True)
            app.seen[OTHER] = watch(actor)
            assert await actor.send("hello")
            await app.seen[OTHER].until("text.done", 1, HANG_GUARD_S)

        app.on_loop(begin)
        title(app, ASKING, "T3 plan")
        chat.write(call("message_chat", chat="release", message=TEXT))
        allow(app, "at work", "Claude Code")
        assert json.loads(chat.reply())["state"] == "joined the running reply"
        pending = event(app, OTHER, "steer.pending")
        assert shown(pending) == (TEXT, {"agent": "codex", "title": "T3 plan"})
        event(app, OTHER, "turn.done")
        assert users_text(stage, OTHER) == ["hello", from_chat(TEXT, "codex", "T3 plan")]


@pytest.mark.parametrize("asking", ["claude", "codex"])
def test_the_record_of_the_click_names_the_chat_and_holds_no_text(
    stage: Stage, asking: AgentProvider
) -> None:
    """The window's own way to answer a card, which records each answer."""
    keep_transcript(stage, OTHER, "Release 0.3")

    def click(app: App) -> dict[str, Any]:
        app.event("permission.requested")
        [card] = app.on_loop(app.actor(ASKING).pending_cards)
        body = {
            "choice_id": str(uuid.uuid4()),
            "session_id": ASKING,
            "generation": app.actor(ASKING).generation,
            "tool_use_id": card["data"]["tool_use_id"],
            "native_request": card["native_request"],
            "choice": {"kind": "permission", "allow": True},
        }
        assert TEXT in card["data"]["summary"]
        done = app.client.post("/api/v2/approvals", headers=WINDOW, json=body)
        assert done.status_code == 202, done.text
        path = f"/api/v2/approvals/{body['choice_id']}/choice"
        return app.client.get(path, headers=WINDOW).json()["request"]["data"]

    with stage.launch() as app:
        if asking == "claude":
            app.ask(TURN)
            kept = click(app)
            sent = app.tool_answer(1)
        else:
            with codex_chat(app) as chat:
                chat.write(call("message_chat", chat="release", message=TEXT))
                kept = click(app)
                sent = chat.reply()
        assert json.loads(sent)["state"] == "started"
        assert kept["question"] == 'May I send this to "Release 0.3"?'
        assert "Rebase on main" not in json.dumps(kept)


@pytest.mark.parametrize("asking", ["claude", "codex"])
def test_deny_sends_nothing_and_opens_nothing(stage: Stage, asking: AgentProvider) -> None:
    keep_transcript(stage, OTHER, "Release 0.3")
    with stage.launch() as app:
        if asking == "claude":
            app.ask(TURN)
            app.event("permission.requested")
            app.answer(ASKING, allow=False)
            text = app.tool_answer(1)
        else:
            with codex_chat(app) as chat:
                chat.write(call("message_chat", chat="release", message=TEXT))
                app.event("permission.requested")
                app.answer(ASKING, allow=False)
                text = chat.reply()
        assert text.startswith("Not sent (declined): the user said no to this message.")
        assert app.event("tool.done")["message"]["refused"] == "declined"
        assert app.manager.get(OTHER) is None
        assert OTHER not in [sid for sid, _, _, _ in stage.children]


def test_a_stop_while_the_card_is_open_sends_nothing(stage: Stage) -> None:
    keep_transcript(stage, OTHER, "Release 0.3")
    waits = tool_call(1, "message_chat", {"chat": "release", "message": TEXT})
    with stage.launch() as app:
        app.ask([*BEGIN, *waits, interrupt_in(), interrupt_ack(), out(ABORTED)])
        app.event("permission.requested")
        app.on_loop(app.actor(ASKING).interrupt)
        app.event("request.cancelled")
        app.event("turn.done")
        assert app.manager.get(OTHER) is None and len(stage.children) == 1


def test_a_stop_in_codex_while_the_card_is_open_sends_nothing(stage: Stage) -> None:
    keep_transcript(stage, OTHER, "Release 0.3")
    with stage.launch() as app, codex_chat(app) as chat:
        chat.write(call("message_chat", chat="release", message=TEXT))
        app.event("permission.requested")
        app.on_loop(app.actor(ASKING).interrupt)
        app.event("turn.done")
        assert app.manager.get(OTHER) is None and stage.children == []


@pytest.mark.parametrize("setting", ["ask", "auto", "off"])
def test_every_mode_and_every_setting_still_asks(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, setting: str
) -> None:
    stage = Stage(tmp_path, monkeypatch, "auto")
    keep_transcript(stage, OTHER, "Release 0.3")
    with stage.launch(setting) as app:
        app.ask(TURN)
        allow(app, "closed", "Claude Code")
        assert json.loads(app.tool_answer(1))["chat"] == OTHER
        assert app.actor(ASKING).mode == "auto"


@pytest.mark.parametrize("mode", ["full_access", "auto_review"])
def test_codex_asks_in_full_access_too(stage: Stage, mode: str) -> None:
    keep_transcript(stage, OTHER, "Release 0.3")
    with stage.launch("auto") as app, codex_chat(app, mode) as chat:
        chat.write(call("message_chat", chat="release", message=TEXT))
        allow(app, "closed", "Claude Code")
        assert json.loads(chat.reply())["chat"] == OTHER


def test_stop_all_does_not_hold_it(stage: Stage) -> None:
    keep_transcript(stage, OTHER, "Release 0.3")
    with stage.launch() as app:
        stop_all(app)
        app.ask(TURN)
        allow(app, "closed", "Claude Code")
        assert json.loads(app.tool_answer(1))["state"] == "started"


def test_handed_over_chats_and_archived_ones_are_not_offered(stage: Stage) -> None:
    keep_transcript(stage, OTHER, "Release 0.3")
    keep_transcript(stage, THIRD, "Release notes")
    script = [*BEGIN, *hand_over(agent="claude"), *message(2, "tests"), *message(3), END]
    with stage.launch() as app:
        title(app, OTHER, "", archived=True)
        app.ask(script)
        app.allow_start()
        child = json.loads(app.tool_answer(1))["chat"]
        keep_transcript(stage, child, "Run the settings tests")
        # The handed-over chat has that title, and only the third chat is left of the others.
        refused = app.tool_answer(2)
        assert refused.startswith("Not sent (no_such_chat): ") and child[:8] not in refused
        assert "Release notes" in refused and "Release 0.3" not in refused
        card = app.event("permission.requested", 2)
        assert card["question"] == 'May I send this to "Release notes"?'
        app.answer(ASKING, allow=False)
        app.event("turn.done")


def test_a_list_that_cannot_say_whose_chat_it_is_sends_nothing(
    stage: Stage, monkeypatch: pytest.MonkeyPatch
) -> None:
    keep_transcript(stage, OTHER, "Release 0.3")

    def fails(_store: object) -> dict[str, str]:
        raise StateError("busy")

    monkeypatch.setattr("viki_agent.server.asking_chats", fails)
    with stage.launch() as app:
        app.ask(TURN)
        assert app.tool_answer(1).startswith("Not sent (not_read): ")
        assert "permission.requested" not in app.seen[ASKING].types


def test_a_chat_that_goes_on_with_another_agent_meanwhile_gets_nothing(
    stage: Stage, monkeypatch: pytest.MonkeyPatch
) -> None:
    keep_transcript(stage, OTHER, "Release 0.3")
    with stage.launch() as app:
        app.ask(TURN)
        app.event("permission.requested")
        monkeypatch.setattr(
            "viki_agent.conversations.chat_parts.ChatParts.left", lambda _self, _id: True
        )
        app.answer(ASKING, allow=True)
        assert app.tool_answer(1).startswith("Not sent (not_sent): that chat was stopped, closed")
        assert [session_id for session_id, *_ in stage.children] == [ASKING]


def test_a_message_on_its_way_ends_before_the_chats_close(
    stage: Stage, monkeypatch: pytest.MonkeyPatch
) -> None:
    order: list[str] = []

    def noted(owner: type, name: str) -> None:
        real = getattr(owner, name)

        async def call_it(self: Any) -> None:
            order.append(name)
            await real(self)

        monkeypatch.setattr(owner, name, call_it)

    noted(MessageTools, "close")
    noted(SessionManager, "close_all")
    with stage.launch():
        pass
    assert order == ["close", "close_all"]


def test_a_codex_chat_with_this_tool_alone_cannot_read_results(stage: Stage) -> None:
    """`has_app_tools`, which its thread keeps: work that ends later is not brought back to it."""
    with stage.launch("off") as app:
        with codex_beside(app):
            assert not app.actor(OTHER).has_app_tools
        row = app.state.store.provider_session(OTHER, "codex")
        assert row is not None and not row["app_tools"]
        tools = json.loads((stage.data / "synthetic-tools.json").read_text(encoding="utf-8"))
        assert [tool["name"] for tool in tools] == ["message_chat"]
