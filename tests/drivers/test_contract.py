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
    Turn,
)
from viki_agent.drivers import base
from viki_agent.drivers.base import (
    AgentDriver,
    PermissionAnswer,
    SendError,
    StartError,
    SteerDriver,
    SteerRefused,
)
from viki_agent.events import (
    AgentProvider,
    Error,
    PermissionRequested,
    RateLimit,
    RequestAnswered,
    RequestCancelled,
    SteerEnded,
    TextDelta,
    TextDone,
    TurnDone,
    TurnStarted,
)
from viki_agent.turn_input import TurnInput

HANG_GUARD_S = 30  # ends a test that hangs; no test waits this long for real work
OPTIONAL = {p for p in vars(base).values() if is_protocol(p) and p is not AgentDriver}


@pytest.fixture(params=KINDS, ids=lambda agent: agent.__name__)
def agent(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Agent:
    return request.param(monkeypatch, tmp_path)


def offering(what: Gap) -> pytest.MarkDecorator:
    able = [agent for agent in KINDS if what not in agent.gaps]
    return pytest.mark.parametrize("agent", able, ids=lambda agent: agent.__name__, indirect=True)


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
    # One end per turn, and no start: the app has already shown the turn it asked for.
    assert len(run.of(TurnDone)) <= run.sent and not run.of(TurnStarted)
    # No request waits for an answer once its turn has ended or its chat has closed.
    assert not run.overdue and not run.driver.pending()
    # A failed turn is followed by its reason, and only a failed turn or a forced stop is. The one
    # exception: a turn a Bot's checks stop gives its reason first, then ends as cancelled.
    ends: list[tuple[str, list[str]]] = []
    checked: list[str] = []
    for event in run.events:
        if isinstance(event, TurnDone):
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


@pytest.mark.parametrize("start", ["new", "saved"])
async def test_a_chat_says_what_it_is_and_what_it_can_do(agent: Agent, start: str) -> None:
    async with chatting(agent, Turn(), start=start) as run:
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


async def test_a_prompt_gets_one_reply_and_one_end(agent: Agent) -> None:
    async with chatting(agent, Turn(says="The note is filed.")) as run:
        await run.send("File the note")
        assert (await run.until(TurnDone)).status == "success"
        assert run.heard("prompt") == ["File the note"]
        (streamed,), (reply,) = run.of(TextDelta), run.of(TextDone)
        assert streamed == TextDelta(block_id=reply.block_id, text="The note is filed.")
        assert reply.text == "The note is filed."
        assert not run.driver.busy


@offering("record")
async def test_nothing_is_sent_when_the_chats_record_cannot_be_written(agent: Agent) -> None:
    assert isinstance(agent, CodexAgent)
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
                await asyncio.sleep(0)  # the prompt is out and the agent has not picked it up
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
        assert not run.of(TurnDone) and not run.of(Error)  # the app closed it: nothing went wrong
        told = list(run.events)
    assert run.events == told  # the second close, by `chatting`, changes nothing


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
    assert end.status == "error" and (limit.status, limit.resets_at) == ("rejected", RESETS_AT)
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
        try:
            await run.driver.steer(TurnInput("Check the dates too"), STEER)
        except SteerRefused:
            assert steer == "refuses"
            ended = []  # the caller knows already, so no event follows
        assert (await run.until(TurnDone)).status == "success"
        assert run.of(SteerEnded) == ended and isinstance(run.events[-1], TurnDone)
        assert run.heard("prompt") == ["Review the plan", "Check the dates too"]


@offering("copy")
async def test_a_copy_of_a_chat_is_a_chat_of_its_own(agent: Agent) -> None:
    async with chatting(agent, Turn(), start="copy") as run:
        assert run.begun.resumed
        await run.send("Go on")
        await run.until(TurnDone)
        assert (agent.chat_id(run), agent.copied_from(run)) == (COPY, CHAT)
