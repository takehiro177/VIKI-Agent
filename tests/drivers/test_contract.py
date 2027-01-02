"""What every chat driver promises, whichever agent it runs (`viki_agent/drivers/base.py`).

Each test runs once per agent in `agents.KINDS`, and `keeps_promises` checks every chat after its
test. One of them is a Codex Bot, whose own checks can stop its turn. What an agent cannot do stands
in its `gaps` with the reason: a test marked `offering` leaves that agent out, and a gap that shows
in the events is asserted, so closing one fails here until its entry goes. No driver can take a turn
back, so nothing here asks for it.
"""

from __future__ import annotations

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import replace
from pathlib import Path
from typing import Any, Literal, get_args, is_protocol

import pytest

from tests.app.test_data_api import make_junction
from tests.drivers.agents import (
    AGENTS,
    CHAT,
    COPY,
    KINDS,
    RESETS_AT,
    STEER,
    Agent,
    Chat,
    CodexAgent,
    CodexBotAgent,
    Gap,
    Run,
    ThreadAgent,
    Tool,
    Turn,
)
from tests.drivers.test_claude_app_tools import CARD, TASK, Tools, ask_first
from viki_agent.decision_loop.chat_watch import _EDITS, _SHELLS
from viki_agent.drivers import base
from viki_agent.drivers.base import (
    AgentDriver,
    ChatProvider,
    PermissionAnswer,
    PermissionDetailsDriver,
    QuestionAnswer,
    SendError,
    StartError,
    SteerDriver,
    SteerRefused,
    TurnInputDriver,
)
from viki_agent.drivers.roster import provider
from viki_agent.events import (
    AgentProvider,
    BackgroundChanged,
    Error,
    PermissionRequested,
    Question,
    QuestionAsked,
    QuestionOption,
    RateLimit,
    RequestAnswered,
    RequestCancelled,
    SteerEnded,
    TextDelta,
    TextDone,
    ToolStarted,
    TurnDone,
    TurnStarted,
)
from viki_agent.messaging.bot_taint import taint_source
from viki_agent.turn_input import Attachment, AttachmentUnavailable, TurnInput

HANG_GUARD_S = 30  # ends a test that hangs; no test waits this long for real work
OPTIONAL = {
    p for p in vars(base).values() if is_protocol(p) and p not in (AgentDriver, ChatProvider)
}


@pytest.fixture(params=KINDS, ids=lambda agent: agent.__name__)
def agent(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Agent:
    return request.param(monkeypatch, tmp_path)


def only(agents: list[type[Agent]]) -> pytest.MarkDecorator:
    return pytest.mark.parametrize("agent", agents, ids=lambda agent: agent.__name__, indirect=True)


def offering(what: Gap) -> pytest.MarkDecorator:
    return only([agent for agent in KINDS if what not in agent.gaps])


@asynccontextmanager
async def chatting(agent: Agent, *turns: Turn, **how: Any) -> AsyncIterator[Run]:
    run = agent.start(Chat(turns, **how))
    try:
        async with asyncio.timeout(HANG_GUARD_S):
            await run.open()
            yield run
    finally:
        async with asyncio.timeout(HANG_GUARD_S):
            await run.driver.close()
    keeps_promises(run)


def keeps_promises(run: Run) -> None:
    assert run.child.released and not run.driver.alive
    # The agent heard what it should, about its own chat and its own folder.
    assert not run.agent.misheard(run)
    assert all(chat == run.agent.chat_id(run) for chat in run.heard("chat"))
    home = run.agent.folder.resolve()
    assert all(Path(folder).resolve() == home for folder in run.agent.folders(run))
    # The app shows starts for its own prompts. Only a reply to background work needs one.
    assert len(run.of(TurnDone)) <= run.sent + len(run.of(TurnStarted))
    # No request waits for an answer once its turn has ended or its chat has closed.
    assert not run.overdue and not run.driver.pending()
    # A failed turn is followed by its reason, and only a failed turn or a forced stop is. The one
    # exception: a turn a Bot's checks stop gives its reason first, then ends as cancelled.
    ends: list[tuple[str, list[str]]] = []
    checked: list[str] = []
    working = can_start = False
    for event in run.events:
        if isinstance(event, BackgroundChanged):
            working = event.agents > 0
            if not working:
                can_start = False
        elif isinstance(event, TurnStarted):
            assert run.agent.follows_up and can_start
            can_start = False
        elif isinstance(event, TurnDone):
            can_start = working
            assert not checked or event.status == "cancelled"
            checked.clear()
            ends.append((event.status, []))
        elif isinstance(event, Error):
            assert event.message
            if event.message.startswith("VIKI Agent stopped this turn: "):
                assert isinstance(run.agent, CodexBotAgent) and not checked
                checked.append(event.code)
            else:
                ends[-1][1].append(event.code)
    assert not checked
    for status, reasons in ends:
        if status == "error":
            assert len(reasons) == 1 or (not reasons and "failure reason" in run.agent.gaps)
        else:
            assert not reasons or (status, reasons) == ("cancelled", ["forced_stop"])


def test_every_chat_provider_is_held_to_this() -> None:
    assert [agent.name for agent in AGENTS] == list(get_args(AgentProvider))
    for agent in AGENTS:
        assert agent in KINDS
        record = provider(agent.name)
        assert (record.bots is not None or record.profiles) == ("bots" not in agent.gaps)
        assert (record.worker_modes is not None) == ("work" not in agent.gaps)
        assert (record.reader_mode is not None) == ("work" not in agent.gaps)
        assert record.app_tools == ("app tools" not in agent.gaps)
        assert record.forks == ("copy" not in agent.gaps)
        if record.bots:
            assert any(kind.name == agent.name and kind not in AGENTS for kind in KINDS)
    for kind in KINDS:
        assert all(reason.strip() for reason in kind.gaps.values())


@offering("question")
async def test_a_question_waits_for_one_answer_and_the_agent_hears_it(agent: Agent) -> None:
    question = Question(
        header="Format",
        question="Which format?",
        options=[
            QuestionOption(label="Text", description="Plain text"),
            QuestionOption(label="Markdown", description="With headings"),
        ],
    )
    turn = Turn(question=question)
    async with chatting(agent, turn) as run:
        assert isinstance(run.driver, PermissionDetailsDriver)
        await run.send("Export the note")
        card = await run.until(QuestionAsked)
        assert card.questions == [question]
        key = card.tool_use_id
        assert run.driver.busy and run.driver.pending() == [key]
        details = run.driver.permission_details(key)
        assert details
        (native,) = details["input"]["questions"]
        for field, expected in turn.question_input().items():
            assert native[field] == expected
        answer = QuestionAnswer(answers={question.question: "Markdown"})
        assert not run.driver.respond("another card", answer)
        assert run.driver.permission_details(key) == details
        assert run.driver.respond(key, answer)
        assert not run.driver.respond(key, QuestionAnswer(answers={question.question: "Text"}))
        assert run.driver.permission_details(key) is None
        assert (await run.until(TurnDone)).status == "success"
        assert run.of(QuestionAsked) == [card] and not run.of(PermissionRequested)
        assert run.of(RequestAnswered) == [RequestAnswered(tool_use_id=key)]
        assert not run.of(RequestCancelled)
        assert run.heard("choice") == ["Markdown"]


@only([agent for agent in AGENTS if provider(agent.name).app_tools])  # a Bot gets none
@pytest.mark.parametrize("allow", [True, False])
async def test_an_app_tool_call_reaches_the_app_and_asks_on_a_card(
    agent: Agent, allow: bool
) -> None:
    tools = Tools(ask_first)
    async with chatting(agent, Turn(calls="hand_over"), tools=tools) as run:
        await run.send("Hand over the tests")
        card = await run.until(PermissionRequested)
        (call,) = tools.calls
        assert (call.name, call.arguments) == ("hand_over", TASK)
        assert card.from_app and card.tool_use_id == call.call_id
        assert (card.tool, card.summary, card.question) == (CARD.label, CARD.text, CARD.question)
        assert run.driver.pending() == [call.call_id] and not run.heard("result")
        assert run.driver.respond(call.call_id, PermissionAnswer(allow=allow))
        assert not run.driver.respond(call.call_id, PermissionAnswer(allow=not allow))
        assert (await run.until(TurnDone)).status == "success"
        assert run.of(PermissionRequested) == [card] and tools.calls == [call]
        assert run.of(RequestAnswered) == [RequestAnswered(tool_use_id=call.call_id)]
        assert run.heard("result") == [("allowed" if allow else "declined", allow)]


@only([agent for agent in KINDS if provider(agent.name).pins_folders])
async def test_nothing_is_sent_once_the_folders_have_changed(agent: Agent) -> None:
    changed = False
    checks: list[bool] = []

    async def check_roots() -> tuple[Path, ...]:
        checks.append(changed)
        if changed:
            raise StartError("bad_request", "The folders changed.")
        return ()

    async with chatting(agent, Turn(), check_roots=check_roots) as run:
        assert checks
        before = list(run.received)
        changed = True
        with pytest.raises(SendError) as refused:
            await run.send("File the note")
        assert checks[-1] and refused.value.unsent and not run.driver.busy
        assert run.received == before and not run.heard("prompt")


@pytest.mark.parametrize("tool", get_args(Tool))
async def test_a_tool_has_a_name_the_app_acts_on(agent: Agent, tool: Tool) -> None:
    async with chatting(agent, Turn(uses=tool)) as run:
        await run.send("Check the note")
        assert (await run.until(TurnDone)).status == "success"
        (started,) = run.of(ToolStarted)
        name = started.tool
        match tool:
            case "command":
                assert name in _SHELLS
            case "edit":
                assert name in _EDITS
            case "web":
                assert taint_source(name) == "web"
            case "MCP":
                assert name == "MCP" or taint_source(name) == "mcp"


@pytest.mark.parametrize("start", ["new", "saved"])
async def test_a_chat_says_what_it_is_and_what_it_can_do(agent: Agent, start: str) -> None:
    async with chatting(agent, Turn(), start=start, change_model=True) as run:
        assert run.begun.resumed is (start == "saved")
        assert run.begun.mode == agent.mode and run.begun.cli_version
        models = [option.value for option in run.begun.models]
        assert run.begun.model in models
        assert run.driver.alive and not run.driver.busy and run.driver.pid == run.child.pid
        assert {kind for kind in OPTIONAL if isinstance(run.driver, kind)} == agent.offers
        await run.driver.set_model(models[-1])
        await run.send("Hello")
        await run.until(TurnDone)
        assert run.heard("model") == [models[-1]]


PICTURE = Attachment("00000000-0000-4000-8000-000000000011", "image/png", 4, 1, 1, "dot.png")
SECOND = replace(PICTURE, asset_id="00000000-0000-4000-8000-000000000012")
PICTURE_AGENTS: list[type[Agent]] = [kind for kind in KINDS if TurnInputDriver in kind.offers]


@only(PICTURE_AGENTS)
async def test_a_picture_reaches_the_agent(agent: Agent) -> None:
    async def read(image: Attachment) -> bytes:
        assert image == PICTURE
        return b"\x89PNG"

    async with chatting(agent, Turn(), read_image=read) as run:
        assert isinstance(run.driver, TurnInputDriver)
        await run.driver.send_turn(TurnInput("Look", (PICTURE,)))
        run.sent += 1
        assert (await run.until(TurnDone)).status == "success"
        assert any("iVBORw==" in str(frame) for frame in run.received)
        if isinstance(agent, CodexAgent):
            (frame,) = [f for f in run.received if f.get("method") == "turn/start"]
            assert frame["params"]["input"] == [
                {"type": "text", "text": "Look"},
                {"type": "image", "url": "data:image/png;base64,iVBORw=="},
            ]


@only(PICTURE_AGENTS)
async def test_a_missing_picture_sends_nothing_and_the_chat_goes_on(agent: Agent) -> None:
    seen = []

    async def read(image: Attachment) -> bytes:
        seen.append(image)
        if image == SECOND:
            raise OSError
        return b"\x89PNG"

    async with chatting(agent, Turn(), read_image=read) as run:
        assert isinstance(run.driver, TurnInputDriver)
        before = run.received.copy()
        with pytest.raises(AttachmentUnavailable):
            await run.driver.send_turn(TurnInput("/skill Look", (PICTURE, SECOND)))
        await asyncio.sleep(0)  # the chat hears of it first
        assert seen == [PICTURE, SECOND]
        assert run.received == before and run.driver.alive and not run.driver.busy
        if isinstance(agent, CodexAgent):
            assert not agent.records
        await run.send("Next")
        assert (await run.until(TurnDone)).status == "success"


@only([CodexAgent, CodexBotAgent])
async def test_stop_during_a_picture_read_sends_nothing(agent: CodexAgent) -> None:
    started, release = asyncio.Event(), asyncio.Event()

    async def read(image: Attachment) -> bytes:
        started.set()
        await release.wait()
        return b"\x89PNG"

    async with chatting(agent, Turn(), read_image=read) as run:
        assert isinstance(run.driver, TurnInputDriver)
        before = run.received.copy()
        sending = asyncio.create_task(run.driver.send_turn(TurnInput("/skill Look", (PICTURE,))))
        run.sent += 1
        await started.wait()
        await run.driver.interrupt()
        release.set()
        await sending
        assert run.received == before and not agent.records
        assert (await run.until(TurnDone)).status == "cancelled"
        await run.send("Next")
        assert (await run.until(TurnDone, 2)).status == "success"


@only([CodexAgent])
async def test_pictures_that_would_overflow_the_pipe_are_refused_before_binding(
    agent: CodexAgent,
) -> None:
    async def read(image: Attachment) -> bytes:
        return bytes(image.byte_size)

    async with chatting(agent, read_image=read) as run:
        assert isinstance(run.driver, TurnInputDriver)
        before = run.received.copy()
        huge = replace(PICTURE, byte_size=12 << 20)
        with pytest.raises(SendError, match="too large") as failure:
            await run.driver.send_turn(TurnInput("", (huge,)))
        assert failure.value.unsent and run.received == before and not agent.records
        limits = provider(agent.name).image_limits
        assert limits and limits.max_turn_bytes <= 10 << 20


async def test_a_prompt_gets_one_reply_and_one_end(agent: Agent) -> None:
    async with chatting(agent, Turn(says="The note is filed.")) as run:
        await run.send("File the note")
        assert (await run.until(TurnDone)).status == "success"
        assert run.heard("prompt") == ["File the note"]
        (streamed,), (reply,) = run.of(TextDelta), run.of(TextDone)
        assert streamed == TextDelta(block_id=reply.block_id, text="The note is filed.")
        assert reply.text == "The note is filed."
        assert not run.driver.busy


@only([agent for agent in KINDS if agent.follows_up])
async def test_background_work_can_bring_one_more_reply(agent: Agent) -> None:
    async with chatting(agent, Turn(says="Started.", follow_up="Finished.")) as run:
        await run.send("Check the notes")
        await run.until(TurnDone, 2)
    assert run.heard("prompt") == ["Check the notes"]
    assert [e.text for e in run.of(TextDone)] == ["Started.", "Finished."]
    assert [e.status for e in run.of(TurnDone)] == ["success", "success"]
    assert [e.agents for e in run.of(BackgroundChanged)] == [1, 0]
    assert [type(e) for e in run.events] == [
        TextDelta,
        TextDone,
        BackgroundChanged,
        TurnDone,
        TurnStarted,
        TextDelta,
        TextDone,
        TurnDone,
        BackgroundChanged,
    ]


@offering("record")
async def test_nothing_is_sent_when_the_chats_record_cannot_be_written(agent: Agent) -> None:
    assert isinstance(agent, ThreadAgent)
    async with chatting(agent, Turn()) as run:
        agent.disk_full = True
        with pytest.raises(SendError) as refused:
            await run.send("Hello")
        assert refused.value.unsent and not run.heard("prompt")
        assert not run.driver.busy and not run.events
        agent.disk_full = False
        await run.send("Hello")
        assert (await run.until(TurnDone)).status == "success"
        assert agent.records == [agent.chat_id(run)]


async def test_each_prompt_gets_its_own_reply(agent: Agent) -> None:
    replies = ["One.", "Two.", "Three."]
    async with chatting(agent, *(Turn(says=reply) for reply in replies)) as run:
        for number in range(1, 4):
            await run.send(f"Step {number}")
            await run.until(TurnDone, number)
        assert run.heard("prompt") == ["Step 1", "Step 2", "Step 3"]
        story = [
            event.text if isinstance(event, TextDone) else "end"
            for event in run.events
            if isinstance(event, TextDone | TurnDone)
        ]
        assert story == ["One.", "end", "Two.", "end", "Three.", "end"]
        assert len({event.block_id for event in run.of(TextDone)}) == 3


async def test_a_linked_folder_works_like_the_folder_itself(agent: Agent, tmp_path: Path) -> None:
    make_junction(tmp_path / "link", agent.folder)
    async with chatting(agent, Turn(asks="git status"), folder=tmp_path / "link") as run:
        await run.send("Check the folder")
        card = await run.until(PermissionRequested)
        assert run.driver.respond(card.tool_use_id, PermissionAnswer(allow=True))
        assert (await run.until(TurnDone)).status == "success"
        assert run.heard("answer") == [True] and agent.folders(run)


@pytest.mark.parametrize("early", [False, True])
async def test_stop_ends_the_turn_and_the_chat_goes_on(agent: Agent, early: bool) -> None:
    stopped = Turn(late=early, ends="stopped")
    async with chatting(agent, stopped, stopped, Turn()) as run:
        for number in (1, 2):
            sending = asyncio.create_task(run.send("Rewrite every note"))
            if early:
                await run.paused.wait()
                run.paused.clear()
                assert len(run.heard("prompt")) == number > len(run.of(TextDelta))
            else:
                await run.until(TextDelta, number)
            assert run.driver.busy
            await run.driver.interrupt()
            await sending
            assert (await run.until(TurnDone, number)).status == "cancelled"
            assert run.driver.alive and not run.driver.busy
            await run.driver.interrupt()  # nothing runs: Stop does nothing
        await run.send("Go on")
        assert (await run.until(TurnDone, 3)).status == "success"
        assert len(run.heard("stop")) == 2


async def test_a_stop_the_agent_ignores_ends_its_process(agent: Agent) -> None:
    async with chatting(agent, Turn(ends="ignores stop")) as run:
        await run.send("Rewrite every note")
        await run.until(TextDelta)
        agent.hurry()
        await run.driver.interrupt()
        assert (await run.until(Error)).code == "forced_stop"
        assert run.of(TurnDone)[0].status == "cancelled"
        assert run.child.process.returncode is not None
        assert not run.driver.alive and not run.driver.busy


@pytest.mark.parametrize("stays", [False, True])
async def test_closing_a_busy_chat_ends_its_process(agent: Agent, stays: bool) -> None:
    async with chatting(agent, Turn(asks="git status", ends="never"), stays=stays) as run:
        await run.send("Check the folder")
        await run.until(PermissionRequested)
        agent.hurry()
        await run.driver.close()
        assert run.child.released and run.child.killed is stays
        assert not run.driver.alive and not run.heard("answer")
        assert not run.of(TurnDone) and not run.of(Error)
        told = list(run.events)
    assert run.events == told


@pytest.mark.parametrize("allow", [True, False])
async def test_a_request_waits_for_one_answer_and_the_agent_hears_it(
    agent: Agent, allow: bool
) -> None:
    async with chatting(agent, Turn(asks="git fetch origin")) as run:
        await run.send("Look for changes")
        card = await run.until(PermissionRequested)
        assert "git fetch origin" in f"{card.summary}\n{card.host_command}"
        assert run.driver.busy and run.driver.pending() == [card.tool_use_id]
        answer = PermissionAnswer(allow=allow)
        assert not run.driver.respond("another card", answer)
        assert run.driver.respond(card.tool_use_id, answer)
        assert not run.driver.respond(card.tool_use_id, PermissionAnswer(allow=not allow))
        assert (await run.until(TurnDone)).status == "success"
        assert run.heard("answer") == [allow]
        assert run.of(RequestAnswered) == [RequestAnswered(tool_use_id=card.tool_use_id)]
        assert not run.of(RequestCancelled)


@pytest.mark.parametrize("by", ["stop", "crash"])
async def test_a_request_is_withdrawn_with_its_turn(agent: Agent, by: str) -> None:
    async with chatting(agent, Turn(asks="git status", ends="stopped")) as run:
        await run.send("Check the folder")
        card = await run.until(PermissionRequested)
        if by == "stop":
            await run.driver.interrupt()
        else:
            run.child.process.exit(3)
        await run.until(TurnDone)
        await run.until(RequestCancelled)
        assert run.of(RequestCancelled) == [RequestCancelled(tool_use_id=card.tool_use_id)]
        assert not run.driver.respond(card.tool_use_id, PermissionAnswer(allow=True))
        assert not run.heard("answer") and not run.of(RequestAnswered)


async def test_a_bots_checks_stop_a_turn_and_the_chat_goes_on(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    async with chatting(
        CodexBotAgent(monkeypatch, tmp_path), Turn(ends="unchecked"), Turn()
    ) as run:
        await run.send("Sum it up")
        assert (await run.until(TurnDone)).status == "cancelled"
        (reason,), (end,) = run.of(Error), run.of(TurnDone)
        assert reason.code == "bad_request" and reason.recoverable
        assert run.events.index(reason) < run.events.index(end) and len(run.heard("stop")) == 1
        await run.send("Go on")
        assert (await run.until(TurnDone, 2)).status == "success"


async def test_a_failed_turn_says_why_and_the_chat_goes_on(agent: Agent) -> None:
    turns = Turn(ends="signed out"), Turn(says="It broke.", ends="failed"), Turn()
    async with chatting(agent, *turns) as run:
        for number, status in enumerate(("error", "error", "success"), 1):
            await run.send("Sum it up")
            assert (await run.until(TurnDone, number)).status == status
        signed_out, *others = run.of(Error)
        assert signed_out.code == "not_logged_in"
        if "failure reason" in agent.gaps:
            assert not others and "It broke." in [reply.text for reply in run.of(TextDone)]
        else:
            (failed,) = others
            assert failed.code != "not_logged_in" and "raw provider detail" not in failed.message


async def test_a_usage_limit_is_told_apart_with_its_reset_time(agent: Agent) -> None:
    async with chatting(agent, Turn(ends="limit")) as run:
        await run.send("Sum it up")
        end = await run.until(TurnDone)
    (limit,) = run.of(RateLimit)
    reset = 0 if "reset time" in agent.gaps else RESETS_AT
    assert end.status == "error" and (limit.status, limit.resets_at) == ("rejected", reset)
    # Told before the end: who waits for a turn's end reads the limit then.
    assert run.events.index(limit) < run.events.index(end)
    # An agent that sends an error for the limit names the limit, not a sign-in or a bad request.
    assert all(error.code == "usage_limit" for error in run.of(Error))


async def test_a_crash_ends_the_turn_and_the_chat(agent: Agent) -> None:
    async with chatting(agent, Turn(ends="never")) as run:
        await run.send("Sum it up")
        await run.until(TextDelta)
        run.child.process.exit(3)
        crash = await run.until(Error)
        assert crash.code == "crashed" and crash.recoverable  # the owner may send it again
        assert run.of(TurnDone)[0].status == "error"
        assert not run.driver.alive and not run.driver.busy
        await run.driver.interrupt()
        with pytest.raises(agent.gone):
            await run.send("Still there?")
        assert not run.driver.busy and run.heard("prompt") == ["Sum it up"]


@pytest.mark.parametrize("start", ["silent", "gone"])
async def test_a_chat_that_cannot_start_says_so_and_leaves_no_process(
    agent: Agent, start: Literal["silent", "gone"]
) -> None:
    run = agent.start(Chat(start=start))
    if start == "silent":
        agent.hurry()
    async with asyncio.timeout(HANG_GUARD_S):
        with pytest.raises(StartError) as refused:
            await run.open()
        keeps_promises(run)  # with nobody closing it
        await run.driver.close()
    assert refused.value.message and not run.events
    assert (refused.value.code == "transcript_missing") is (start == "gone")


@pytest.mark.parametrize("steer", ["takes", "refuses"])
async def test_a_message_to_a_working_agent_joins_its_turn_or_is_refused(
    agent: Agent, steer: Literal["takes", "refuses"]
) -> None:
    async with chatting(agent, Turn(steer=steer)) as run:
        assert isinstance(run.driver, SteerDriver)
        await run.send("Review the plan")
        await run.until(TextDelta)
        outcome = "started" if steer == "takes" else "dropped"
        ended = [SteerEnded(steer_id=STEER, outcome=outcome)]
        if isinstance(agent, CodexAgent):
            with pytest.raises(SteerRefused):
                await run.driver.steer(TurnInput("Look", (PICTURE,)), STEER)
        try:
            await run.driver.steer(TurnInput("Check the dates too"), STEER)
        except SteerRefused:
            assert steer == "refuses"
            ended = []  # the caller knows already, so no event follows
        assert (await run.until(TurnDone)).status == "success"
        assert run.of(SteerEnded) == ended and isinstance(run.events[-1], TurnDone)
        assert run.heard("prompt") == ["Review the plan", "Check the dates too"]
        assert run.heard("targets turn") == [provider(agent.name).steers_by_turn]


@offering("copy")
async def test_a_copy_of_a_chat_is_a_chat_of_its_own(agent: Agent) -> None:
    async with chatting(agent, Turn(), start="copy") as run:
        assert run.begun.resumed
        await run.send("Go on")
        await run.until(TurnDone)
        assert (agent.chat_id(run), agent.copied_from(run)) == (COPY, CHAT)
