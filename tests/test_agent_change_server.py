"""A chat goes on with the other agent through the whole server, in both directions: the real
store, session manager and drivers over the scripted Claude Code and the scripted Codex app-server
(`test_handovers_server.Stage`). The message is a draft that the window sends."""

from __future__ import annotations

import asyncio
import json
import sqlite3
import threading
import time
import uuid
from collections.abc import Iterable
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import WebSocketTestSession

from tests.conversations.test_codex_sessions import _mutate
from tests.conversations.test_session import Seen, watch
from tests.drivers.test_claude_app_tools import BEGIN, END
from tests.profiles.test_profile_launch_api import HANG_GUARD_S, recv
from tests.test_codex_handovers_server import DONE, RECORDED, WAITS, call
from tests.test_handovers_server import (
    ASKING,
    WINDOW,
    App,
    Stage,
    hand_over,
    read_result,
    says,
)
from tests.test_server import BEARER, authed
from viki_agent.catalog import project_dir
from viki_agent.code import handover_returns
from viki_agent.conversations.commands import CommandRecord, CommandService
from viki_agent.conversations.drafts import DraftService
from viki_agent.drivers.base import SendError
from viki_agent.drivers.codex.driver import CodexDriver

FIRST, SECOND, THIRD = (f"{n}{n}{n}{n}{n}{n}{n}{n}-1111-4111-8111-111111111111" for n in "abc")
QUOTE = "\n\n[VIKI conversation context v2]\n"
CHAT = [(f"Question {n}", f"Answer {n} " + "日本語 " * 300) for n in range(30)]
PLAN = ("Plan the release", "Three steps.")
HANDS_OVER = [*BEGIN, *hand_over(agent="claude"), says("Claude Code is on it."), END]
READ = call("handover_result", handovers=["h1"])


@pytest.fixture
def stage(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Stage:
    return Stage(tmp_path, monkeypatch, "manual")


@pytest.fixture
def late(monkeypatch: pytest.MonkeyPatch) -> None:
    """Claude Code asks the owner before it ends the work it was handed; the result then comes
    back without a pause."""
    monkeypatch.setattr("tests.test_handovers_server.CHILD_TURN", WAITS)
    monkeypatch.setattr(handover_returns, "JOIN_S", 0.05)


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
    drafts = DraftService(app.state, app.stage.vault)
    draft = drafts.save(target, drafts.get(target).revision, text)
    body = {
        "command_id": str(uuid.uuid4()),
        "session_id": target,
        "generation": new,
        "draft_revision": draft.revision,
        "continuation": {"session_id": source, "generation": old},
    }
    return app.client.post("/api/v2/commands", headers=WINDOW, json=body)


def until_state(app: App, command_id: str, state: str) -> None:
    deadline = time.monotonic() + HANG_GUARD_S
    while True:
        path = f"/api/v2/commands/{command_id}"
        now = app.client.get(path, headers=BEARER).json()["state"]
        if now == state:
            return
        assert now in ("accepted", "dispatching") and time.monotonic() < deadline, now
        time.sleep(0.02)


def until_done(
    ws: WebSocketTestSession, session_id: str, told: Iterable[dict[str, Any]] = ()
) -> list[dict[str, Any]]:
    """The events of a chat's next turn as the window gets them. `told`: what came up to the
    answer to its send, by which a quick turn can have ended."""
    frames = [frame for frame in told if frame.get("session_id") == session_id]
    while all(frame["type"] != "turn.done" for frame in frames):
        frame = recv(ws, HANG_GUARD_S)
        if frame.get("session_id") == session_id:
            frames.append(frame)
    return frames


def left(ws: WebSocketTestSession, app: App, session_id: str) -> None:
    """The window closes the session that the chat has left."""
    synced = {"session_id": session_id, "generation": app.actor(session_id).generation}
    assert _mutate(ws, synced, "session.close")[-1]["data"]["status"] == "applied"


def codex_frames(stage: Stage) -> list[dict[str, Any]]:
    """What the app wrote to its Codex processes (`record_codex`)."""
    logs = stage.data.glob("recorded-*.jsonl")
    return [json.loads(line) for log in logs for line in log.read_text("utf-8").splitlines()[1:]]


def record_codex(stage: Stage) -> None:
    (stage.data / "app-server").rename(stage.data / "fake")
    (stage.data / "app-server").write_text(f"WORDS = ()\n{RECORDED}", encoding="utf-8")


def listed(app: App) -> list[dict[str, Any]]:
    return app.client.get("/api/sessions", headers=BEARER).json()["sessions"]


def parts_of(app: App, session_id: str) -> list[str]:
    answer = app.client.get(f"/api/v2/sessions/{session_id}/parts", headers=BEARER)
    return [part["session_id"] for part in answer.json()["parts"]]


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
        [chat] = listed(app)
        assert (chat["title"], chat["first_prompt"]) == ("Question 0", "Finish the work")
        # Found once, in the chat's first part and not in what was quoted of it, and shown as the
        # chat is now.
        found = app.client.get("/api/search", params={"q": "Question 7"}, headers=BEARER).json()
        [hit] = found["hits"]
        assert (hit["session_id"], hit["title"], hit["role"]) == (THIRD, "Question 0", "user")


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


def test_a_chat_that_goes_there_and_back_stays_one_chat(stage: Stage) -> None:
    """Claude Code, Codex, Claude Code and Codex again: each goes on in its own session."""
    record_codex(stage)
    store(stage, FIRST, ("Plan the release", "Three steps."))
    stage.scripts[FIRST] = [[*BEGIN, says("Step two is done."), END]]
    with stage.launch() as app, authed(app.client) as ws:
        opened(ws, FIRST)
        opened(ws, SECOND, provider="codex")
        there = go_on(app, FIRST, SECOND, "Do step one").json()
        assert [part["session_id"] for part in there["parts"]] == [FIRST, SECOND]
        [answer] = [f["data"]["text"] for f in until_done(ws, SECOND) if f["type"] == "text.done"]
        left(ws, app, FIRST)
        [chat] = listed(app)
        assert (chat["session_id"], chat["provider"]) == (SECOND, "codex")
        assert (chat["title"], chat["first_prompt"]) == ("Plan the release", "Do step one")
        assert chat["parts"] == [
            {"session_id": FIRST, "provider": "claude", "model": None},
            {"session_id": SECOND, "provider": "codex", "model": "gpt-x"},
        ]

        opened(ws, FIRST, existing_only=True)
        assert go_on(app, SECOND, FIRST, "Do step two").status_code == 202
        until_done(ws, FIRST)
        left(ws, app, SECOND)
        [raw] = claude_got(stage, FIRST)
        assert raw.startswith("Do step two" + QUOTE)
        assert messages(raw) == [("codex", "Do step one", answer)]
        assert parts_of(app, FIRST) == parts_of(app, SECOND) == [FIRST, SECOND, FIRST]
        [chat] = listed(app)
        assert (chat["session_id"], chat["provider"]) == (FIRST, "claude")

        opened(ws, SECOND, existing_only=True)
        assert go_on(app, FIRST, SECOND, "Do step three").status_code == 202
        until_done(ws, SECOND)
        raw = codex_got(stage)
        assert raw.startswith("Do step three" + QUOTE)
        assert messages(raw) == [("claude", "Do step two", "Step two is done.")]

        # Each agent has one session, taken up again: no new transcript and no new thread.
        with app.state.store._connection() as connection:
            stored = connection.execute(
                "SELECT chat_id,position,session_id,provider FROM chat_parts ORDER BY position"
            ).fetchall()
        assert stored == [
            (FIRST, 1, FIRST, "claude"),
            (FIRST, 2, SECOND, "codex"),
            (FIRST, 3, FIRST, "claude"),
            (FIRST, 4, SECOND, "codex"),
        ]
        [(_, child, _, _)] = stage.children
        assert [arg for arg in child.argv if arg.endswith(FIRST)] == [f"--resume={FIRST}"]
        sent = [frame.get("method") for frame in codex_frames(stage)]
        assert (sent.count("thread/start"), sent.count("thread/resume")) == (1, 1)
        assert sent.count("turn/start") == 2
        for text in ("Do step", "Three steps", "Plan the release"):
            assert text not in app.stored_text()

    # After a restart the list says the same.
    with stage.launch() as app:
        [chat] = listed(app)
        assert (chat["session_id"], chat["title"]) == (SECOND, "Plan the release")
        assert [part["session_id"] for part in chat["parts"]] == [FIRST, SECOND, FIRST, SECOND]
        assert parts_of(app, FIRST) == [FIRST, SECOND, FIRST, SECOND]


# ---- the work a chat handed over ----------------------------------------------------------------


def event(app: App, seen: Seen, kind: str, count: int = 1) -> dict[str, Any]:
    return app.on_loop(lambda: seen.until(kind, count, HANG_GUARD_S))["data"]


def watched(app: App, session_id: str) -> Seen:
    app.seen[session_id] = seen = app.on_loop(watch, app.actor(session_id))
    return seen


def give(app: App, session_id: str) -> int:
    path = f"/api/v2/handovers/{session_id}/give"
    return app.client.post(path, headers=WINDOW, content="{}").status_code


def codex_asks(app: App) -> None:
    """New Codex chats ask before they act: under full access no result comes back by itself."""
    revision = app.settings.read().document.revision
    app.settings.patch(str(uuid.uuid4()), revision, {"chat.codex_mode": "ask"})


def handed_over(app: App, ws: WebSocketTestSession, *then: Any) -> str:
    """`ASKING` hands work to another Claude Code, which waits for the owner; that chat."""
    app.stage.scripts[ASKING] = [[*HANDS_OVER, *then]]
    chat = opened(ws, ASKING)
    watched(app, ASKING)
    _mutate(ws, chat, "turn.send", text="Do step one")
    app.allow_start()
    app.event("turn.done")
    return app.until("needs_user")["session_id"]


@pytest.mark.usefixtures("late")
def test_work_that_ends_after_the_change_comes_to_the_next_agent(stage: Stage) -> None:
    store(stage, ASKING, PLAN)
    with stage.launch() as app, authed(app.client) as ws:
        codex_asks(app)
        child = handed_over(app, ws)
        codex = opened(ws, SECOND, provider="codex")
        seen = watched(app, SECOND)
        assert go_on(app, ASKING, SECOND, "Do step two").status_code == 202
        event(app, seen, "turn.done")
        left(ws, app, ASKING)
        [entry] = app.read(SECOND)["handovers"]
        assert (entry["session_id"], entry["state"]) == (child, "needs_user")
        assert app.read(child)["asked_by"] == SECOND and app.handovers() == []

        app.answer(child, allow=True)
        assert event(app, seen, "handover.returned")["ended"] == (("h1", "finished"),)
        event(app, seen, "turn.done", 2)
        _mutate(ws, codex, "turn.send", text=READ)
        [result] = json.loads(event(app, seen, "text.done", 3)["text"])["handovers"]
        assert (result["handover"], result["state"], result["result"]) == ("h1", "finished", DONE)
        event(app, seen, "turn.done", 3)
        assert seen.types.count("handover.returned") == 1
        assert app.read(SECOND)["handovers"][0]["given_at"] is not None


@pytest.mark.usefixtures("late")
def test_after_a_restart_the_button_brings_it_to_the_next_agent(stage: Stage) -> None:
    store(stage, ASKING, PLAN)
    with stage.launch() as app, authed(app.client) as ws:
        child = handed_over(app, ws)
        opened(ws, SECOND, provider="codex")
        assert go_on(app, ASKING, SECOND, "Do step two").status_code == 202
        until_done(ws, SECOND)
    with stage.launch() as app, authed(app.client) as ws:
        [entry] = app.read(SECOND)["handovers"]
        assert (entry["session_id"], entry["state"], entry["held"]) == (child, "interrupted", True)
        opened(ws, SECOND, existing_only=True)
        seen = watched(app, SECOND)
        assert give(app, SECOND) == 200
        assert event(app, seen, "handover.returned")["ended"] == (("h1", "interrupted"),)
        event(app, seen, "turn.done")


@pytest.mark.usefixtures("late")
def test_with_handing_over_turned_off_the_next_agent_still_reads_the_work(stage: Stage) -> None:
    """First a new Codex thread, then a Claude Code that already runs since its chat was opened."""
    store(stage, ASKING, PLAN)
    with stage.launch() as app, authed(app.client) as ws:
        child = handed_over(app, ws)
        app.set_worker_mode("off")
        app.answer(child, allow=True)
        app.until("finished")
        opened(ws, SECOND, provider="codex")
        seen = watched(app, SECOND)
        assert go_on(app, ASKING, SECOND, READ).status_code == 202
        [entry] = json.loads(event(app, seen, "text.done")["text"])["handovers"]
        assert (entry["handover"], entry["result"]) == ("h1", DONE)
        event(app, seen, "turn.done")
        tools = json.loads((stage.data / "synthetic-tools.json").read_text(encoding="utf-8"))
        assert [tool["name"] for tool in tools] == ["handover_result", "stop_handover"]

        stage.scripts[THIRD] = [[], [*BEGIN, *read_result(1), says("I have it."), END]]
        opened(ws, THIRD)
        seen = watched(app, THIRD)
        assert go_on(app, SECOND, THIRD, "Do step three").status_code == 202
        assert event(app, seen, "tool.done")["handover"]["states"] == (("h1", "finished"),)
        event(app, seen, "turn.done")
        assert [sid for sid, _, _, _ in stage.children].count(THIRD) == 2


@pytest.mark.usefixtures("late")
def test_a_codex_thread_without_the_tools_leaves_the_result_to_the_next_agent(
    stage: Stage,
) -> None:
    """Codex takes tools only when a thread starts."""
    with stage.launch("off") as app, authed(app.client) as ws:
        codex_asks(app)
        codex = opened(ws, SECOND, provider="codex")
        until_done(ws, SECOND, _mutate(ws, codex, "turn.send", text="Plan the release"))

    with stage.launch("ask") as app, authed(app.client) as ws:
        opened(ws, SECOND, existing_only=True)
        stage.scripts[ASKING] = [HANDS_OVER]
        opened(ws, ASKING)
        watched(app, ASKING)
        assert go_on(app, SECOND, ASKING, "Do step one").status_code == 202
        app.allow_start()
        app.event("turn.done")
        child = app.until("needs_user")["session_id"]
        codex = watched(app, SECOND)
        assert go_on(app, ASKING, SECOND, "Do step two").status_code == 202
        event(app, codex, "turn.done")
        app.answer(child, allow=True)
        deadline = time.monotonic() + HANG_GUARD_S
        while (entry := app.read(SECOND)["handovers"][0])["state"] != "finished":
            assert time.monotonic() < deadline, entry
            time.sleep(0.02)
        assert entry["held"] is False
        assert give(app, SECOND) == 404  # nothing that this Codex could read

        stage.scripts[THIRD] = [[*BEGIN, says("Step three."), END, *HANDS_OVER[:1], END]]
        opened(ws, THIRD)
        claude = watched(app, THIRD)
        assert go_on(app, SECOND, THIRD, "Do step three").status_code == 202
        assert event(app, claude, "handover.returned")["ended"] == (("h1", "finished"),)
        event(app, claude, "turn.done", 2)
        assert "handover.returned" not in codex.types


# ---- the message that changes the agent does not go through --------------------------------------


@pytest.mark.usefixtures("late")
def test_a_refused_first_message_leaves_two_chats_and_the_work_where_it_was(
    stage: Stage, monkeypatch: pytest.MonkeyPatch
) -> None:
    mark = CommandService.mark_dispatching

    def stopped(service: CommandService, *args: Any) -> CommandRecord:
        """The user presses Stop just after the change was written."""
        record = mark(service, *args)
        app.actor(SECOND)._interrupt_revision += 1  # pyright: ignore[reportPrivateUsage]
        return record

    store(stage, ASKING, PLAN)
    with stage.launch() as app, authed(app.client) as ws:
        child = handed_over(app, ws, HANDS_OVER[0], says("I have it.", "back"), END)
        codex = opened(ws, SECOND, provider="codex")
        with monkeypatch.context() as patched:
            patched.setattr(CommandService, "mark_dispatching", stopped)
            answer = go_on(app, ASKING, SECOND, "Do step two")
        assert answer.status_code == 202
        until_state(app, answer.json()["command_id"], "not_dispatched")
        assert parts_of(app, ASKING) == [ASKING] and parts_of(app, SECOND) == [SECOND]
        read = app.read(SECOND)
        assert (read["handovers"], read["asked_by"]) == ([], None)
        [entry] = app.handovers()
        assert (entry["session_id"], entry["state"]) == (child, "needs_user")

        app.answer(child, allow=True)
        assert app.event("handover.returned")["ended"] == (("h1", "finished"),)
        app.event("turn.done", 2)
        until_done(ws, SECOND, _mutate(ws, codex, "turn.send", text="Another matter"))
        assert {row["session_id"]: row["parts"] for row in listed(app)} == {ASKING: [], SECOND: []}


@pytest.mark.parametrize("sent", [False, True], ids=["before the send", "after the send"])
def test_an_app_that_dies_on_the_way_leaves_one_chat_and_sends_nothing_twice(
    stage: Stage, monkeypatch: pytest.MonkeyPatch, sent: bool
) -> None:
    """The store as it is at that moment is what the next launch finds."""
    send, there, go = CodexDriver.send, threading.Event(), threading.Event()

    async def held(driver: CodexDriver, text: str, /, **options: Any) -> None:
        if sent:
            await send(driver, text, **options)
        there.set()
        await asyncio.to_thread(go.wait, HANG_GUARD_S)
        if not sent:
            raise SendError("internal", "Gone.")

    record_codex(stage)
    store(stage, FIRST, PLAN)
    path, copy = stage.data / "app.sqlite3", stage.root / "copy.sqlite3"
    with stage.launch() as app, authed(app.client) as ws:
        opened(ws, FIRST)
        opened(ws, SECOND, provider="codex")
        with monkeypatch.context() as patched:
            patched.setattr(CodexDriver, "send", held)
            command = go_on(app, FIRST, SECOND, "Do step one").json()
            assert there.wait(HANG_GUARD_S)
            if sent:
                until_done(ws, SECOND)
            with sqlite3.connect(path) as live, sqlite3.connect(copy) as kept:
                live.backup(kept)
            live.close()
            kept.close()
            go.set()
    for name in ("-wal", "-shm"):
        path.with_name(path.name + name).unlink(missing_ok=True)
    path.write_bytes(copy.read_bytes())

    def turns() -> int:
        return sum(frame.get("method") == "turn/start" for frame in codex_frames(stage))

    with stage.launch() as app, authed(app.client) as ws:
        until_state(app, command["command_id"], "unknown")
        assert DraftService(app.state, stage.vault).get(SECOND).text == "Do step one"
        parts = [FIRST, SECOND] if sent else [FIRST]
        assert parts_of(app, FIRST) == parts
        [chat] = listed(app)
        assert (chat["session_id"], chat["title"]) == (parts[-1], "Plan the release")
        assert turns() == int(sent)
        if not sent:  # the user writes it again
            opened(ws, FIRST, existing_only=True)
            opened(ws, SECOND, existing_only=True)
            assert go_on(app, FIRST, SECOND, "Do step one now").status_code == 202
            until_done(ws, SECOND)
            [chat] = listed(app)
            assert [part["session_id"] for part in chat["parts"]] == [FIRST, SECOND]
            assert turns() == 1
