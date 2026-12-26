"""The app's own tools in a Codex chat: which calls reach the app, what Codex reads back, and when
they end.

The frames stand in the order the real Codex CLI sends them (0.177.4, measured with a stand-in
model). It never takes a waiting request back: a Stop, a dropped call or the turn's end only ends
the tool's item. A subagent that has the chat's history calls the tools too, under its own thread,
and a script that a finished turn left behind calls under that turn.
"""

from __future__ import annotations

import asyncio
import json
import logging
import shutil
import sys
import uuid
from collections.abc import Awaitable, Callable
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from tests.drivers.test_claude_app_tools import CARD, TASK, Tools, ask_first, forever
from tests.test_codex_driver import (
    HANG_GUARD_S,
    THREAD,
    TURN,
    WORKSPACE,
    _call,
    _reply,
    _setup,
    _spawn,
    _start_result,
)
from viki_agent import protection
from viki_agent.conversations.codex import CodexConversations
from viki_agent.drivers.app_tools import AppToolAnswer, AppToolCall, Ask
from viki_agent.drivers.base import PermissionAnswer, StartError, SteerRefused
from viki_agent.drivers.codex.driver import CodexDriver, history_events
from viki_agent.events import (
    Error,
    Event,
    HandoverDone,
    HandoverStart,
    PermissionRequested,
    RequestAnswered,
    RequestCancelled,
    SteerEnded,
    TextDone,
    ToolDone,
    ToolStarted,
    TurnDone,
)
from viki_agent.turn_input import TurnInput

from replay import Entry, Frame, expect, out

NEXT_TURN = "018d1234-7777-7999-8aaa-123456789014"
SUBAGENT = "018d1234-7777-7999-8aaa-123456789015"
STARTED = json.dumps({"handover": "h1", "agent": "codex", "chat": "c-1", "state": "working"})
OFFERED = [
    {
        "type": "function",
        "name": "hand_over",
        "description": "Hand over",
        "inputSchema": {"type": "object"},
    }
]


def told(text: str, ok: bool = True) -> Frame:
    return {"contentItems": [{"type": "inputText", "text": text}], "success": ok}


def item(call_id: str, answer: Frame | None = None, *, ended: bool = False) -> Frame:
    """A `hand_over` as Codex shows it: at work, answered, or ended with no answer."""
    status = "completed" if answer and answer["success"] else "failed"
    return {
        "type": "dynamicToolCall",
        "id": call_id,
        "namespace": None,
        "tool": "hand_over",
        "arguments": TASK,
        "status": status if answer or ended else "inProgress",
        "contentItems": answer["contentItems"] if answer else [] if ended else None,
        "success": answer["success"] if answer else False if ended else None,
    }


class Chat:
    """The real driver over a Codex whose side the test plays, frame by frame."""

    def __init__(
        self,
        root: Path,
        monkeypatch: pytest.MonkeyPatch,
        tools: Tools | None,
        *,
        mode: str = "ask",
        saved: bool = False,
        refusals: tuple[int, ...] = (),
    ) -> None:
        full = mode == "full_access"
        report = {
            **_start_result(root, None if full else WORKSPACE),
            "approvalPolicy": "never" if full else "on-request",
            "approvalsReviewer": "auto_review" if mode == "auto_review" else "user",
        }
        script: list[Entry] = _setup(root)
        number = 4
        if saved:
            thread = {"id": THREAD, "cwd": str(root)}
            script += [_call(4, "thread/read"), _reply(4, {"thread": thread})]
            number = 5
        for code in refusals:
            refusal = {"id": number, "error": {"code": code, "message": "synthetic"}}
            script += [_call(number, "thread/start"), out(refusal)]
            number += 1
        script += [_call(number, "thread/resume" if saved else "thread/start")]
        script += [_reply(number, report), *[expect({})] * 20]
        self._spawner = _spawn(monkeypatch, script, root)
        self.events: list[Event] = []
        self.driver = CodexDriver(
            root / "codex.exe",
            root,
            home=root / "data" / "codex",
            model=None,
            thread_id=THREAD if saved else None,
            save_thread=lambda _id: None,
            emit=self.events.append,
            mode=mode,
            app_tools=tools,
        )

    async def __aenter__(self) -> Chat:
        await self.driver.open()
        return self

    async def __aexit__(self, *_exc: object) -> None:
        await self.driver.close()

    @property
    def heard(self) -> list[Frame]:
        return self._spawner.children[0].process.replayer.seen

    def says(self, frame: Frame) -> None:
        self._spawner.children[0].process.stdout.feed_data(json.dumps(frame).encode() + b"\n")

    def exits(self) -> None:
        self._spawner.children[0].process.exit(3)

    def tells(self, method: str, **params: object) -> None:
        self.says({"method": method, "params": {"threadId": THREAD, "turnId": TURN, **params}})

    def calls(self, number: int = 1, **asked: object) -> None:
        """The agent's call `call-<number>`, up to the moment Codex waits for the answer."""
        call_id = f"call-{number}"
        self.tells("item/started", item=item(call_id))
        params = {
            "supportedResultFormat": "structuredContent",
            "threadId": THREAD,
            "turnId": TURN,
            "callId": call_id,
            "namespace": None,
            "tool": "hand_over",
            "arguments": TASK,
            **asked,
        }
        self.says({"id": f"ask-{number}", "method": "item/tool/call", "params": params})

    def reads(self, text: str) -> None:
        """The agent is given a message that joined its turn."""
        content = [{"type": "text", "text": text, "text_elements": []}]
        self.tells("item/started", item={"type": "userMessage", "id": "m-2", "content": content})

    async def steers(self, text: str, *, read_first: bool = False, refused: bool = False) -> None:
        """The user writes into the turn; Codex accepts it, or not."""
        steering = asyncio.create_task(self.driver.steer(TurnInput(text), "steer"))
        await self.until(lambda: self.heard[-1].get("method") == "turn/steer")
        if read_first:
            self.reads(text)
        refusal = {"error": {"code": -32600, "message": "synthetic"}}
        self.says(
            {"id": self.heard[-1]["id"], **(refusal if refused else {"result": {"turnId": TURN}})}
        )
        await steering

    def ends(self, status: str = "completed", turn: str = TURN) -> None:
        self.tells("turn/completed", turn={"id": turn, "status": status, "items": []})

    async def until(self, done: Callable[[], object]) -> None:
        async with asyncio.timeout(HANG_GUARD_S):
            while not done():
                await asyncio.sleep(0)

    async def begins(self, turn: str = TURN) -> None:
        before = len(self.heard)
        sending = asyncio.create_task(self.driver.send("hello"))
        await self.until(lambda: len(self.heard) > before)
        self.tells("turn/started", turn={"id": turn})
        self.says({"id": self.heard[-1]["id"], "result": {"turn": {"id": turn}}})
        await sending

    async def presses_stop(self) -> Callable[[], Awaitable[None]]:
        """Stop is out; the returned call lets Codex confirm it."""
        stopping = asyncio.create_task(self.driver.interrupt())
        await self.until(lambda: self.heard[-1].get("method") == "turn/interrupt")
        interrupt = self.heard[-1]["id"]

        async def confirm() -> None:
            self.says({"id": interrupt, "result": {}})
            self.ends("interrupted")
            await stopping

        return confirm

    def reply(self, number: int = 1) -> Frame | None:
        """What Codex got for a call, or None when nothing was written."""
        found = [frame for frame in self.heard if frame.get("id") == f"ask-{number}"]
        return found[0]["result"] if found else None

    async def answer(self, number: int = 1) -> Frame:
        await self.until(lambda: self.reply(number) is not None)
        return self.reply(number) or {}

    async def event[E: Event](self, kind: type[E]) -> E:
        await self.until(lambda: self.of(kind))
        return self.of(kind)[0]

    def of[E: Event](self, kind: type[E]) -> list[E]:
        return [event for event in self.events if isinstance(event, kind)]


@pytest.mark.parametrize("saved", [False, True], ids=["new", "saved"])
async def test_codex_learns_of_the_tools_only_when_the_app_has_them(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, saved: bool
) -> None:
    async with Chat(tmp_path, monkeypatch, None, saved=saved) as chat:
        hello, start = (chat.heard[at]["params"] for at in (0, -1))
    async with Chat(tmp_path, monkeypatch, Tools(), saved=saved) as chat:
        hello_with, start_with = (chat.heard[at]["params"] for at in (0, -1))
    assert "capabilities" not in hello and "dynamicTools" not in start
    assert hello_with == hello | {"capabilities": {"experimentalApi": True}}
    # A thread keeps the tools it started with: `thread/resume` has no field for them.
    assert start_with == start | ({} if saved else {"dynamicTools": OFFERED})


async def test_a_start_refused_for_its_tools_is_tried_once_without_them(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    async with Chat(tmp_path, monkeypatch, Tools(), refusals=(-32600,)) as chat:
        first, second = [f["params"] for f in chat.heard if f.get("method") == "thread/start"]
        assert first == second | {"dynamicTools": OFFERED} and "dynamicTools" not in second
    assert [record.getMessage() for record in caplog.records] == [
        "Codex refused the app's own tools: this chat starts without them"
    ]


@pytest.mark.parametrize(("refusals", "starts"), [((-32600, -32600), 2), ((-32602,), 1)])
async def test_any_other_refused_start_ends_the_chat(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, refusals: tuple[int, ...], starts: int
) -> None:
    chat = Chat(tmp_path, monkeypatch, Tools(), refusals=refusals)
    with pytest.raises(StartError):
        await chat.driver.open()
    assert len([f for f in chat.heard if f.get("method") == "thread/start"]) == starts


@pytest.mark.parametrize("ok", [True, False])
async def test_the_agents_call_reaches_the_app_and_the_answer_reaches_codex(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, ok: bool
) -> None:
    async def answer(call: AppToolCall, ask: Ask) -> AppToolAnswer:
        return AppToolAnswer("the app's words", ok=ok)

    tools = Tools(answer)
    async with Chat(tmp_path, monkeypatch, tools) as chat:
        await chat.begins()
        chat.calls()
        assert await chat.answer() == told("the app's words", ok)
        assert tools.calls == [AppToolCall(call_id="call-1", name="hand_over", arguments=TASK)]
        assert not chat.of(PermissionRequested)


async def test_two_calls_at_once_each_get_their_own_answer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    release = {f"call-{number}": asyncio.Event() for number in (1, 2)}

    async def answer(call: AppToolCall, ask: Ask) -> AppToolAnswer:
        await release[call.call_id].wait()
        return AppToolAnswer(call.call_id)

    tools = Tools(answer)
    async with Chat(tmp_path, monkeypatch, tools) as chat:
        await chat.begins()
        chat.calls(1)
        chat.calls(2)
        await chat.until(lambda: len(tools.calls) == 2)
        release["call-2"].set()
        assert await chat.answer(2) == told("call-2")
        assert chat.reply(1) is None
        release["call-1"].set()
        assert await chat.answer(1) == told("call-1")


async def test_a_call_id_already_at_work_is_refused_and_the_first_call_is_answered(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    release = asyncio.Event()

    async def answer(call: AppToolCall, ask: Ask) -> AppToolAnswer:
        await release.wait()
        return AppToolAnswer("done")

    tools = Tools(answer)
    async with Chat(tmp_path, monkeypatch, tools) as chat:
        await chat.begins()
        chat.calls(1)
        await chat.until(tools.started.is_set)
        chat.calls(2, callId="call-1")
        assert (await chat.answer(2))["contentItems"][0]["text"].startswith("Not done:")
        release.set()
        assert await chat.answer(1) == told("done")
        assert len(tools.calls) == 1


@pytest.mark.parametrize(
    "asked",
    [{"threadId": SUBAGENT}, {"turnId": NEXT_TURN}, {"callId": None}, {"callId": "x" * 129}],
    ids=["a subagent's thread", "another turn", "no id", "no usable id"],
)
async def test_a_call_not_known_to_be_the_agents_own_is_refused_in_words(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, asked: Frame
) -> None:
    tools = Tools()
    async with Chat(tmp_path, monkeypatch, tools) as chat:
        await chat.begins()
        chat.calls(1, **asked)
        refused = await chat.answer(1)
        assert refused["success"] is False
        assert refused["contentItems"][0]["text"].startswith("Not done:")
        assert tools.calls == []
        chat.calls(2)  # the process and the turn go on
        assert await chat.answer(2) == told("started")


async def test_no_call_reaches_the_app_while_a_stop_is_out_or_after_the_turn(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    tools = Tools()
    async with Chat(tmp_path, monkeypatch, tools) as chat:
        await chat.begins()
        confirm = await chat.presses_stop()
        chat.calls(1)
        refused = [await chat.answer(1)]
        await confirm()
        chat.calls(2)
        chat.calls(3, turnId=None)
        refused += [await chat.answer(2), await chat.answer(3)]
        await chat.begins(NEXT_TURN)
        chat.calls(4)  # a script of the ended turn goes on during the next one
        refused.append(await chat.answer(4))
        assert [answer["success"] for answer in refused] == [False] * 4
        assert tools.calls == [] and chat.driver.alive


@pytest.mark.parametrize("arguments", [None, [1], "h1", 7])
async def test_arguments_that_are_no_object_reach_the_app_as_none(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, arguments: object
) -> None:
    tools = Tools()
    async with Chat(tmp_path, monkeypatch, tools) as chat:
        await chat.begins()
        chat.calls(arguments=arguments)
        await chat.answer()
        assert [call.arguments for call in tools.calls] == [{}]


async def test_a_thread_keeps_a_tool_the_app_no_longer_has(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The chat was reopened after the user turned handing work over off."""
    async with Chat(tmp_path, monkeypatch, None, saved=True) as chat:
        await chat.begins()
        chat.calls()
        refused = await chat.answer()
        assert refused["success"] is False
        assert refused["contentItems"][0]["text"].startswith("Not done:")
        chat.ends()
        assert (await chat.event(TurnDone)).status == "success"


async def test_a_failing_tool_answers_a_refusal_and_logs_no_content(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    async def fail(call: AppToolCall, ask: Ask) -> AppToolAnswer:
        raise ValueError("private words")

    with caplog.at_level(logging.DEBUG):
        async with Chat(tmp_path, monkeypatch, Tools(fail)) as chat:
            await chat.begins()
            chat.calls()
            refused = await chat.answer()
            assert chat.driver.alive and chat.driver.busy
    text = refused["contentItems"][0]["text"]
    assert refused["success"] is False and text.startswith("Not answered:")
    assert "private words" not in text + caplog.text
    assert "app tool failed: ValueError" in caplog.text


async def test_a_tool_cancelled_from_within_still_gets_an_answer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Else the agent would wait for it until its turn ends."""

    async def give_up(call: AppToolCall, ask: Ask) -> AppToolAnswer:
        raise asyncio.CancelledError

    async with Chat(tmp_path, monkeypatch, Tools(give_up)) as chat:
        await chat.begins()
        chat.calls()
        refused = await chat.answer()
        assert refused["success"] is False
        assert refused["contentItems"][0]["text"].startswith("Not answered:")


@pytest.mark.parametrize("mode", ["ask", "auto_review", "full_access"])
@pytest.mark.parametrize("allow", [True, False])
async def test_ask_shows_the_card_in_every_mode_and_returns_the_owners_answer(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, mode: str, allow: bool
) -> None:
    async with Chat(tmp_path, monkeypatch, Tools(ask_first), mode=mode) as chat:
        await chat.begins()
        chat.calls()
        card = await chat.event(PermissionRequested)
        assert card == PermissionRequested(
            tool_use_id="call-1",  # the tool row's id, where the window looks for the request
            kind="tool",
            tool=CARD.label,
            summary=CARD.text,
            question=CARD.question,
        )
        assert chat.driver.pending() == ["call-1"] and chat.reply() is None
        assert not chat.driver.respond("another card", PermissionAnswer(allow=True))
        assert chat.driver.respond("call-1", PermissionAnswer(allow=allow))
        assert not chat.driver.respond("call-1", PermissionAnswer(allow=not allow))
        assert await chat.answer() == (told("allowed") if allow else told("declined", False))
        assert chat.of(RequestAnswered) == [RequestAnswered(tool_use_id="call-1")]
        assert not chat.of(RequestCancelled) and chat.driver.pending() == []


async def test_a_card_too_long_to_show_whole_is_a_no(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def ask_at_length(call: AppToolCall, ask: Ask) -> AppToolAnswer:
        return AppToolAnswer(str(await ask(replace(CARD, text="x" * 16_001))))

    async with Chat(tmp_path, monkeypatch, Tools(ask_at_length)) as chat:
        await chat.begins()
        chat.calls()
        assert await chat.answer() == told("False")
        assert not chat.of(PermissionRequested)


@pytest.mark.parametrize("by", ["stop", "turn's end", "dropped"])
@pytest.mark.parametrize("answer", [forever, ask_first], ids=["waiting", "asking"])
async def test_a_call_codex_no_longer_waits_for_ends_with_its_card(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, answer: Any, by: str
) -> None:
    tools = Tools(answer)
    cancelled = [RequestCancelled(tool_use_id="call-1")] if answer is ask_first else []
    async with Chat(tmp_path, monkeypatch, tools) as chat:
        await chat.begins()
        chat.calls(1)
        await chat.until(tools.started.is_set)
        if answer is ask_first:
            await chat.event(PermissionRequested)
        if by == "stop":
            confirm = await chat.presses_stop()
            await chat.until(lambda: tools.ended)
            assert chat.of(RequestCancelled) == cancelled and chat.driver.busy
            chat.tells("item/completed", item=item("call-1", ended=True))
            await confirm()
        elif by == "turn's end":
            chat.ends()  # the model went on without the answer
            chat.tells("item/completed", item=item("call-1", ended=True))
        else:
            chat.tells("item/completed", item=item("call-1", ended=True))
        await chat.until(lambda: tools.ended)
        assert tools.ended == ["call-1"]
        assert chat.of(RequestCancelled) == cancelled and chat.driver.pending() == []
        assert not chat.driver.respond("call-1", PermissionAnswer(allow=True))
        (row,) = chat.of(ToolDone)
        assert row.is_error and row.block_id == "call-1"
        if by == "dropped":
            assert chat.driver.busy
        else:
            end = await chat.event(TurnDone)
            # The card is gone before the turn is: what waits for the turn's end finds none open.
            assert all(chat.events.index(card) < chat.events.index(end) for card in cancelled)
            await chat.begins(NEXT_TURN)
        chat.calls(2, turnId=TURN if by == "dropped" else NEXT_TURN)
        await chat.until(lambda: len(tools.calls) == 2)
        assert chat.reply(1) is None  # nobody waits for it: no late answer


async def test_a_call_read_together_with_its_turns_end_never_reaches_the_app(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    tools = Tools()
    async with Chat(tmp_path, monkeypatch, tools) as chat:
        await chat.begins()
        chat.calls()
        chat.ends()
        await chat.event(TurnDone)
        await chat.begins(NEXT_TURN)
        assert tools.calls == [] and chat.reply() is None


async def test_an_allow_that_meets_the_turns_end_starts_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    started: list[str] = []

    async def start(call: AppToolCall, ask: Ask) -> AppToolAnswer:
        if await ask(CARD):
            started.append(call.call_id)
        return AppToolAnswer("started")

    async with Chat(tmp_path, monkeypatch, Tools(start)) as chat:
        await chat.begins()
        chat.calls()
        await chat.event(PermissionRequested)
        assert chat.driver.respond("call-1", PermissionAnswer(allow=True))
        turn = {"id": TURN, "status": "completed"}
        chat.driver._notification("turn/completed", {"threadId": THREAD, "turn": turn})
        await chat.begins(NEXT_TURN)
        assert started == [] and chat.reply() is None
        assert chat.of(RequestCancelled) and not chat.of(RequestAnswered)


@pytest.mark.parametrize("by", ["close", "exit"])
async def test_a_waiting_call_ends_with_the_process(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture, by: str
) -> None:
    tools = Tools(ask_first)
    before = asyncio.all_tasks()
    async with Chat(tmp_path, monkeypatch, tools) as chat:
        await chat.begins()
        chat.calls()
        await chat.event(PermissionRequested)
        if by == "exit":
            chat.exits()
            assert (await chat.event(Error)).code == "crashed"
    await chat.until(lambda: not (asyncio.all_tasks() - before))
    assert tools.ended == ["call-1"] and chat.reply() is None
    assert chat.of(RequestCancelled) == [RequestCancelled(tool_use_id="call-1")]
    assert chat.driver.pending() == [] and not caplog.records


async def test_a_steer_leaves_a_waiting_call_waiting(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    release = asyncio.Event()

    async def answer(call: AppToolCall, ask: Ask) -> AppToolAnswer:
        await release.wait()
        return AppToolAnswer("done")

    tools = Tools(answer)
    async with Chat(tmp_path, monkeypatch, tools) as chat:
        await chat.begins()
        chat.calls()
        await chat.until(tools.started.is_set)
        await chat.steers("Also the docs")
        assert chat.of(SteerEnded) == [SteerEnded(steer_id="steer", outcome="started")]
        assert tools.ended == [] and chat.reply() is None
        release.set()
        assert await chat.answer() == told("done")


@pytest.mark.parametrize("given", ["not yet", "after the answer", "before the answer"])
async def test_the_app_is_told_once_that_the_agent_has_a_message_to_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, given: str
) -> None:
    tools = Tools()
    async with Chat(tmp_path, monkeypatch, tools) as chat:
        await chat.begins()
        await chat.steers("Also the docs", read_first=given == "before the answer")
        if given == "after the answer":
            chat.reads("Also the docs")
        chat.calls(1, threadId=SUBAGENT)  # refused: it tells the app nothing
        for number in (2, 3):
            chat.calls(number)
            await chat.answer(number)
        first, second = tools.calls  # the first one did not ask: the message still waits
        assert (second.unread(), first.unread()) == (given == "not yet", False)


async def test_a_refused_message_leaves_nothing_to_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    tools = Tools()
    async with Chat(tmp_path, monkeypatch, tools) as chat:
        await chat.begins()
        with pytest.raises(SteerRefused):
            await chat.steers("Also the docs", refused=True)
        chat.calls()
        await chat.answer()
        assert not tools.calls[0].unread()


@pytest.mark.parametrize(
    ("answer", "done"),
    [
        (told(STARTED), HandoverDone(handover="h1", chat="c-1")),
        (told("Not started (full): 3 at work.", False), HandoverDone(refused="full")),
        (None, HandoverDone()),
    ],
    ids=["started", "refused", "no answer"],
)
async def test_live_and_history_tell_the_same_about_a_call(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, answer: Frame | None, done: HandoverDone
) -> None:
    last = item("call-1", answer, ended=True)
    async with Chat(tmp_path, monkeypatch, Tools()) as chat:
        await chat.begins()
        chat.calls()
        await chat.answer()
        chat.tells("item/completed", item=last)
        chat.ends()
        await chat.event(TurnDone)
        live = [*chat.of(ToolStarted), *chat.of(ToolDone)]
    _, *saved, _ = history_events([{"id": TURN, "status": "completed", "items": [last]}])
    assert live == saved
    started, ended = live
    assert isinstance(started, ToolStarted) and isinstance(ended, ToolDone)
    assert (started.tool, started.handover) == (
        "mcp__viki__hand_over",
        HandoverStart(tool="hand_over", agent="codex", title="Add parser tests"),
    )
    assert (ended.handover, ended.is_error) == (done, answer is None or not answer["success"])
    assert ended.preview == (answer["contentItems"][0]["text"] if answer else "")


# --- the scripted app-server process, which whole-server and browser tests stand on ---------------


class Scripted:
    """The real driver over `fake_codex.py` in a process of its own."""

    def __init__(self, root: Path, monkeypatch: pytest.MonkeyPatch, tools: Tools | None) -> None:
        self.data = root / "viki-e2e" / "1" / "data"  # the folders the fake expects
        vault = self.data.parent / "workspaces" / "vault"
        vault.mkdir(parents=True)
        protection.create_private_directory(self.data)
        fake = Path(__file__).parents[1] / "fake_codex.py"
        shutil.copyfile(fake, self.data / "app-server")
        monkeypatch.setenv("VIKI_CODEX_CLI", sys.executable)
        self.events: list[Event] = []
        self._changed = asyncio.Event()
        self.driver = CodexDriver(
            Path(sys.executable),
            vault,
            home=self.data / "codex",
            model=None,
            thread_id=None,
            save_thread=lambda _id: None,
            emit=self._emit,
            mode="ask",
            app_tools=tools,
        )

    def _emit(self, event: Event) -> None:
        self.events.append(event)
        self._changed.set()

    async def __aenter__(self) -> Scripted:
        await self.driver.open()
        return self

    async def __aexit__(self, *_exc: object) -> None:
        await self.driver.close()

    async def event[E: Event](self, kind: type[E], count: int = 1) -> E:
        async with asyncio.timeout(HANG_GUARD_S):
            while len(found := [e for e in self.events if isinstance(e, kind)]) < count:
                self._changed.clear()
                await self._changed.wait()
        return found[count - 1]

    async def waits(self, tools: Tools) -> None:
        async with asyncio.timeout(HANG_GUARD_S):
            await tools.started.wait()

    def given(self) -> list[Frame]:
        return json.loads((self.data / "synthetic-tools.json").read_text(encoding="utf-8"))

    async def history(self) -> list[Event]:
        page = await CodexConversations(self.data).page(
            THREAD, str(uuid.uuid4()), before_uuid=None, until=None
        )
        assert page.status == "complete"
        return page.events


def rows(events: list[Event]) -> list[Event]:
    return [event for event in events if isinstance(event, ToolStarted | ToolDone)]


async def test_the_scripted_codex_makes_its_calls_in_order_and_keeps_them(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async def answer(call: AppToolCall, ask: Ask) -> AppToolAnswer:
        if call.name == "hand_over":
            return AppToolAnswer(STARTED)
        return AppToolAnswer("Not read (off): no.", ok=False)

    tools = Tools(answer)
    task = json.dumps(TASK)
    async with Scripted(tmp_path, monkeypatch, tools) as chat:
        assert chat.given() == OFFERED
        await chat.driver.send(f"CALL hand_over {task}\nCALL handover_result {{}}")
        assert (await chat.event(TurnDone)).status == "success"
        assert [(call.name, call.arguments) for call in tools.calls] == [
            ("hand_over", TASK),
            ("handover_result", {}),
        ]
        assert (await chat.event(TextDone)).text == "Not read (off): no."
        live = rows(chat.events)
        assert [event.TYPE for event in live] == ["tool.started", "tool.done"] * 2
        assert rows(await chat.history()) == live


@pytest.mark.parametrize("by", ["stop", "late"])
async def test_the_scripted_codex_ends_a_turn_while_a_call_waits(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, by: str
) -> None:
    tools = Tools(forever)
    async with Scripted(tmp_path, monkeypatch, tools) as chat:
        late = "" if by == "stop" else "\nLATE"
        await chat.driver.send(f"CALL handover_result {{}}{late}")
        if by == "stop":
            await chat.waits(tools)
            await chat.driver.interrupt()
        end = await chat.event(TurnDone)
        assert end.status == ("cancelled" if by == "stop" else "success")
        done = await chat.event(ToolDone)
        assert done.is_error and done.handover in (None, HandoverDone())
        *_, saved = rows(await chat.history())
        assert isinstance(saved, ToolDone) and saved.is_error and saved.handover == HandoverDone()
        await chat.driver.send("hello")  # the chat goes on
        assert (await chat.event(TurnDone, 2)).status == "success"


async def test_the_scripted_codex_takes_a_message_while_a_call_waits(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    release = asyncio.Event()

    async def answer(call: AppToolCall, ask: Ask) -> AppToolAnswer:
        await release.wait()
        return AppToolAnswer("Read that first.")

    tools = Tools(answer)
    async with Scripted(tmp_path, monkeypatch, tools) as chat:
        await chat.driver.send("CALL handover_result {}")
        await chat.waits(tools)
        await chat.driver.steer(TurnInput("Also the docs"), "steer")
        release.set()
        assert (await chat.event(TurnDone)).status == "success"
        assert (await chat.event(TextDone)).text == "Read that first."


async def test_the_scripted_codex_is_given_nothing_without_the_apps_tools(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with Scripted(tmp_path, monkeypatch, None) as chat:
        assert chat.given() == []
