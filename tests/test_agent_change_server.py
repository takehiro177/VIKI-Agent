"""A chat goes on with the other agent through the whole server, in both directions: the real
store, session manager and drivers over the scripted Claude Code and the scripted Codex app-server
(`test_handovers_server.Stage`). The message is a draft that the window sends."""

from __future__ import annotations

import json
import uuid
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import WebSocketTestSession

from tests.drivers.test_claude_app_tools import BEGIN, END
from tests.profiles.test_profile_launch_api import HANG_GUARD_S, recv
from tests.test_handovers_server import WINDOW, App, Stage, says
from tests.test_server import BEARER, authed
from viki_agent.catalog import project_dir
from viki_agent.conversations.drafts import DraftService

FIRST, SECOND, THIRD = (f"{n}{n}{n}{n}{n}{n}{n}{n}-1111-4111-8111-111111111111" for n in "abc")
QUOTE = "\n\n[VIKI conversation context v2]\n"
CHAT = [(f"Question {n}", f"Answer {n} " + "日本語 " * 300) for n in range(30)]


@pytest.fixture
def stage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Stage:
    return Stage(tmp_path, monkeypatch, "manual")


def store(stage: Stage, session_id: str, *turns: tuple[str, str]) -> None:
    """A Claude Code transcript: the scripted CLI writes none."""
    folder = project_dir(stage.home, stage.vault)
    folder.mkdir(parents=True, exist_ok=True)
    lines, parent = [], None
    for asked, answered in turns:
        for kind, content in (
            ("user", asked),
            ("assistant", [{"type": "text", "text": answered}]),
        ):
            entry = {"type": kind, "uuid": str(uuid.uuid4()), "parentUuid": parent}
            entry |= {"entrypoint": "viki-agent", "isSidechain": False}
            entry |= {"timestamp": f"2026-09-11T00:{len(lines) // 60:02d}:{len(lines) % 60:02d}Z"}
            entry["message"] = {"id": entry["uuid"], "role": kind, "content": content}
            lines.append(json.dumps(entry, ensure_ascii=False))
            parent = entry["uuid"]
    (folder / f"{session_id}.jsonl").write_text("\n".join(lines) + "\n", encoding="utf-8")


def messages(raw: str) -> list[tuple[str, str, str]]:
    """The messages quoted in the text that an agent got."""
    quoted = json.loads(raw.partition(QUOTE)[2].split("\n")[1])["messages"]
    return [(entry["agent"], entry["user"], entry["assistant"]) for entry in quoted]


def answer_to(ws: WebSocketTestSession, kind: str, **fields: Any) -> dict[str, Any]:
    """The answer to one message of the window. Other chats' news can come before it."""
    request = str(uuid.uuid4())
    ws.send_json({"type": kind, "request_id": request, **fields})
    while True:
        frame = recv(ws, HANG_GUARD_S)
        if frame.get("request_id") == request and frame["type"] != "session.snapshot":
            return frame


def opened(ws: WebSocketTestSession, session_id: str, **fields: Any) -> dict[str, Any]:
    frame = answer_to(ws, "session.open", session_id=session_id, **fields)
    assert frame["type"] == "session.synced"
    return frame


def first_message(ws: WebSocketTestSession, session_id: str) -> dict[str, Any]:
    """The first message of a chat's stored history, as the window gets it."""
    chat = opened(ws, session_id, existing_only=True)
    ids = {"session_id": session_id, "generation": chat["generation"]}
    page = answer_to(ws, "history.more", **ids)
    assert page["type"] == "history.page"
    return page["data"]["events"][0]["data"]


def go_on(app: App, source: str, target: str, text: str) -> Any:
    """What the window does when the user picks the other agent and sends."""
    [old, new] = [app.actor(session_id).generation for session_id in (source, target)]
    draft = DraftService(app.state, app.stage.vault).save(target, 0, text)
    body = {
        "command_id": str(uuid.uuid4()),
        "session_id": target,
        "generation": new,
        "draft_revision": draft.revision,
        "continuation": {"session_id": source, "generation": old},
    }
    return app.client.post("/api/v2/commands", headers=WINDOW, json=body)


def until_done(ws: WebSocketTestSession, session_id: str) -> list[dict[str, Any]]:
    """The events of a chat's next turn as the window gets them."""
    frames: list[dict[str, Any]] = []
    while not frames or frames[-1]["type"] != "turn.done":
        frame = recv(ws, HANG_GUARD_S)
        if frame.get("session_id") == session_id:
            frames.append(frame)
    return frames


def codex_got(stage: Stage) -> str:
    lines = (stage.data / "synthetic-turns.jsonl").read_text(encoding="utf-8").splitlines()
    return json.loads(lines[-1])["items"][0]["content"][0]["text"]


def claude_got(stage: Stage, session_id: str) -> list[str]:
    """Every message written to a chat's Claude Code."""
    return [
        frame["message"]["content"]
        for sid, child, _, _ in stage.children
        if sid == session_id
        for frame in child.process.replayer.seen
        if frame.get("type") == "user"
    ]


def row(app: App, session_id: str) -> dict[str, Any]:
    rows = app.client.get("/api/sessions", headers=BEARER).json()["sessions"]
    return next(row for row in rows if row["session_id"] == session_id)


def assert_only_the_message(shown: dict[str, Any], text: str, agent: str, left_out: int) -> None:
    """The window gets the message, and of the quote a short view for its fallback."""
    assert shown["text"] == text and QUOTE.strip() not in json.dumps(shown)
    earlier = shown["earlier"]
    assert (len(earlier["messages"]), earlier["left_out"]) == (6, left_out)
    assert earlier["messages"][-1]["agent"] == agent
    assert all(len(entry["assistant"]) <= 1600 for entry in earlier["messages"])


def test_a_chat_goes_to_codex_and_on_to_claude_code_whole(stage: Stage) -> None:
    store(stage, FIRST, *CHAT)
    whole = [("claude", asked, answered) for asked, answered in CHAT]
    with stage.launch() as app, authed(app.client) as ws:
        opened(ws, FIRST)
        opened(ws, SECOND, provider="codex")
        assert go_on(app, FIRST, SECOND, "Continue the work").status_code == 202
        events = until_done(ws, SECOND)

        # Codex got every earlier exchange, and the window none of that text.
        raw = codex_got(stage)
        assert raw.startswith("Continue the work" + QUOTE)
        assert messages(raw) == whole
        [shown] = [frame["data"] for frame in events if frame["type"] == "user.message"]
        assert_only_the_message(shown, "Continue the work", "claude", 24)
        [answer] = [frame["data"]["text"] for frame in events if frame["type"] == "text.done"]
        assert row(app, SECOND)["first_prompt"] == "Continue the work"

        # And on to a new Claude Code chat: Codex's own words follow what it was told.
        stage.scripts[THIRD] = [[*BEGIN, says("I know it all."), END]]
        opened(ws, THIRD)
        assert go_on(app, SECOND, THIRD, "Finish the work").status_code == 202
        until_done(ws, THIRD)
        [raw] = claude_got(stage, THIRD)
        assert raw.startswith("Finish the work" + QUOTE)
        assert messages(raw) == [*whole, ("codex", "Continue the work", answer)]
    store(stage, THIRD, (raw, "I know it all."))

    # After a restart: the stored histories, the list and the search.
    with stage.launch() as app, authed(app.client) as ws:
        assert_only_the_message(first_message(ws, SECOND), "Continue the work", "claude", 24)
        assert_only_the_message(first_message(ws, THIRD), "Finish the work", "codex", 25)
        listed = row(app, THIRD)
        assert (listed["title"], listed["first_prompt"]) == ("Finish the work",) * 2
        found = app.client.get("/api/search", params={"q": "Question 7"}, headers=BEARER).json()
        assert {hit["session_id"] for hit in found["hits"]} == {FIRST}


def test_codex_history_that_cannot_be_read_falls_back_and_then_refuses(stage: Stage) -> None:
    store(stage, FIRST, ("First question", "First answer"))
    stage.scripts[THIRD] = [[*BEGIN, says("Thanks."), END]]
    with stage.launch() as app, authed(app.client) as ws:
        opened(ws, FIRST)
        opened(ws, SECOND, provider="codex")
        assert go_on(app, FIRST, SECOND, "Continue the review").status_code == 202
        until_done(ws, SECOND)
        (stage.data / "synthetic-turns.jsonl").unlink()
        opened(ws, THIRD)
        assert go_on(app, SECOND, THIRD, "Finish it").status_code == 202
        until_done(ws, THIRD)
        [raw] = claude_got(stage, THIRD)
        assert messages(raw) == [
            ("claude", "First question", "First answer"),
            ("codex", "Continue the review", "I have the earlier exchange."),
        ]

    # After a restart nobody holds the chat any more.
    other = "dddddddd-1111-4111-8111-111111111111"
    with stage.launch() as app, authed(app.client) as ws:
        opened(ws, SECOND, existing_only=True)
        opened(ws, other)
        refused = go_on(app, SECOND, other, "Finish it")
        assert (refused.status_code, refused.json()["error"]["code"]) == (
            409,
            "context_unavailable",
        )
        assert DraftService(app.state, stage.vault).get(other).text == "Finish it"
        assert claude_got(stage, other) == []
