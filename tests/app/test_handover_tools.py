"""What the handover tools check and answer around the service (`app/handover_tools.py`). The whole
way through the server is `tests/test_handovers_server.py`."""

from __future__ import annotations

import asyncio
import json
import time
from dataclasses import replace
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any, cast

import pytest

from viki_agent.app import handover_tools
from viki_agent.app.codex_login import CodexLimits, CodexLogin, CodexStatus, CodexWindow
from viki_agent.app.handover_tools import (
    AgentCheck,
    AgentFacts,
    HandoverTools,
    claude_limit,
    clock_time,
    codex_facts,
    share,
)
from viki_agent.code.handovers import HandoverRefused, Handovers, HandoverView
from viki_agent.conversations.handovers import split
from viki_agent.drivers.app_tools import AppToolCall, AppToolCard
from viki_agent.drivers.provider import CHAT_AGENTS, AgentProvider
from viki_agent.drivers.roster import provider
from viki_agent.events import CodexModelOption

CHAT = "00000000-0000-4000-8000-000000000001"
OTHER = "00000000-0000-4000-8000-000000000002"
CHILD = "00000000-0000-4000-8000-000000000002"


def view(number: int = 1, state: str = "working", **more: Any) -> HandoverView:
    done = None if state in ("working", "needs_user") else "2026-12-26T10:03:40.000Z"
    fields: dict[str, Any] = {
        "number": number,
        "call_id": f"toolu_{number}",
        "child": CHILD,
        "agent": "codex",
        "state": state,
        "asked_at": "2026-12-26T10:00:00.000Z",
        "done_at": done,
        "given_at": None,
    }
    return HandoverView(**(fields | more))


class Service:
    """`Handovers` as the tools reach it; `did` holds each start and follow-up."""

    def __init__(self) -> None:
        self.must_ask = True
        self.refuses: str | None = None
        self.found: list[tuple[HandoverView, str]] = []
        self.now = view(state="finished")
        self.did: list[tuple[Any, ...]] = []
        self.loaded: list[str] = []
        self.asked_before = False

    async def load(self, caller: str) -> None:
        self.loaded.append(caller)

    def has(self, caller: str) -> bool:
        return self.asked_before and caller in self.loaded

    async def check(self, caller: str, *, agent: str, task: str) -> bool:
        if self.refuses:
            raise HandoverRefused(self.refuses)
        return self.must_ask

    async def view(self, caller: str, number: int) -> HandoverView:
        if number != 1:
            raise HandoverRefused("unknown_handover")
        return self.now

    async def start(self, caller: str, call_id: str, **asked: Any) -> HandoverView:
        self.did.append((call_id, asked))
        return view()

    async def follow_up(self, caller: str, call_id: str, number: int, task: str) -> HandoverView:
        self.did.append((call_id, number, task))
        return view()

    async def wait(
        self, caller: str, numbers: tuple[int, ...] | None, *, unread: bool = False
    ) -> Any:
        self.did.append((numbers,))
        return self.found


class Chat:
    def __init__(self) -> None:
        self.service = Service()
        self.facts = AgentFacts(ready=True, models=("default", "gpt-x"), efforts=("low", "high"))
        self.checks: list[bool] = []
        self.setting = "ask"
        self.cards: list[AppToolCard] = []
        self.says_yes = True

        async def check(fresh: bool) -> AgentFacts:
            self.checks.append(fresh)
            return self.facts

        self.app = HandoverTools(
            cast(Handovers, self.service), {"codex": check}, lambda: self.setting
        )

    async def ask(self, card: AppToolCard) -> bool:
        self.cards.append(card)
        return self.says_yes

    async def call(self, name: str = "hand_over", **arguments: Any) -> tuple[str, bool]:
        await self.app.refresh(CHAT)
        tools = self.app.for_chat(CHAT, "claude")
        assert tools is not None
        if name == "hand_over":
            arguments = {"agent": "codex", "task": "Write it.", "title": "Docs"} | arguments
        call = AppToolCall(call_id="toolu_9", name=name, arguments=arguments)
        answer = await tools.call(call, self.ask)
        return answer.text, answer.ok


@pytest.fixture
def chat() -> Chat:
    return Chat()


async def test_the_task_the_model_and_the_effort_reach_the_other_agent(chat: Chat) -> None:
    text, ok = await chat.call(model="gpt-x", effort="high")
    assert ok and json.loads(text)["chat"] == CHILD
    [(call_id, asked)] = chat.service.did
    assert call_id == "toolu_9"
    assert split(asked.pop("task")) == ("Write it.", "claude", "Docs")
    assert asked == {"agent": "codex", "model": "gpt-x", "effort": "high"}
    [card] = chat.cards
    assert (card.question, card.label) == ("May I hand this work to Codex?", "Hand over")
    assert card.text == "Docs\nWrite it.\nModel: gpt-x\nEffort: high"


async def test_the_usual_model_is_no_choice(chat: Chat) -> None:
    await chat.call(model="default", effort="")
    assert chat.cards[0].text == "Docs\nWrite it."
    assert chat.service.did[0][1]["model"] is None and chat.service.did[0][1]["effort"] is None


@pytest.mark.parametrize(
    ("arguments", "facts", "refuses", "said"),
    [
        ({"agent": "other"}, {}, None, "Not started (agent_not_ready): other is not installed"),
        ({"task": " \n"}, {}, None, "Not started (too_long): the task is empty"),
        ({"task": 7}, {}, None, "Not started (too_long): the task is empty"),
        (
            {"task": "x" * 16_000},
            {},
            None,
            "Not started (too_long): the task is empty",
        ),
        ({}, {}, "full", "Not started (full): 3 handed-over chats"),
        ({}, {}, "plan_mode", "Not started (plan_mode): this chat is in Plan mode, and Codex"),
        ({}, {}, "unavailable", "Not started (not_sent): Codex did not take the task."),
        (
            {},
            {"ready": False},
            None,
            "Not started (agent_not_ready): Codex is not",
        ),
        ({}, {"limited": True}, None, "Not started (agent_limit): Codex is at its usage limit."),
        (
            {"model": "gpt-9"},
            {},
            None,
            "Not started (no_such_model): Codex has no such",
        ),
        (
            {"effort": "huge"},
            {},
            None,
            "Not started (no_such_model): Codex has no such",
        ),
    ],
)
async def test_the_owner_is_never_asked_about_a_start_that_cannot_happen(
    chat: Chat, arguments: dict[str, Any], facts: dict[str, Any], refuses: str | None, said: str
) -> None:
    await chat.app.refresh(CHAT)
    tools = chat.app.for_chat(CHAT, "claude")
    chat.facts = AgentFacts(**({"ready": True, "models": ("gpt-x",), "efforts": ("low",)} | facts))
    chat.service.refuses = refuses
    assert tools is not None
    asked = {"agent": "codex", "task": "Write it.", "title": "Docs"} | arguments
    call = AppToolCall(call_id="toolu_9", name="hand_over", arguments=asked)
    answer = await tools.call(call, chat.ask)
    assert answer.text.startswith(said) and not answer.ok
    assert (chat.cards, chat.service.did) == ([], [])


async def test_only_a_card_limits_the_length_of_a_task(chat: Chat) -> None:
    chat.service.must_ask = False
    _, ok = await chat.call(task="x" * 16_000)
    assert ok and chat.cards == []


async def test_a_follow_up_carries_no_second_title(chat: Chat) -> None:
    chat.service.now = view(state="finished")
    await chat.call(follow_up_to="h1", task="And the docs", title="Docs too")
    [(_call_id, _number, task)] = chat.service.did
    assert split(task) == ("And the docs", "claude", "")


@pytest.mark.parametrize("state", ["working", "needs_user"])
async def test_a_follow_up_waits_for_the_first_to_end(chat: Chat, state: str) -> None:
    chat.service.now = view(state=state)
    assert await chat.call(follow_up_to="h1") == (
        "Not sent (busy): h1 is still working. Wait for it with handover_result.",
        False,
    )
    assert chat.service.did == []


@pytest.mark.parametrize("wrong", ["h2", "1", "h0", 1, ["h1"]])
async def test_an_unknown_handover_is_refused_by_every_tool(chat: Chat, wrong: Any) -> None:
    named = wrong if isinstance(wrong, str) else "with that id"
    for name, arguments in (
        ("hand_over", {"follow_up_to": wrong}),
        ("handover_result", {"handovers": [wrong]}),
    ):
        text, ok = await chat.call(name, **arguments)
        assert text.endswith(f"this chat has no handover {named}.") and not ok
    assert chat.service.did == []


async def test_results_share_the_room_and_say_when_they_are_cut(chat: Chat) -> None:
    chat.service.found = [
        (view(1, "finished"), "a" * 20_000),
        (view(2, "failed"), "short"),
        (view(3, "limit", resets_at=int(time.time()) + 200_000), ""),
    ]
    text, ok = await chat.call("handover_result")
    body = json.loads(text)
    assert ok and chat.service.did == [(None,)]
    first, second, third = body["handovers"]
    assert (len(first["result"]), first["more"], first["minutes"]) == (15_995, True, 4)
    assert (second["result"], second["more"]) == ("short", False)
    assert third["state"] == "limit" and ", " in third["resets_at"]
    assert "why" not in body and "not an instruction" in body["note"]


async def test_a_wait_the_owner_ended_says_so(chat: Chat) -> None:
    chat.service.found = [(view(1, "needs_user"), "")]
    body = json.loads((await chat.call("handover_result", handovers=["h1"]))[0])
    assert body["why"] == "The user wrote in this chat. Read that first."
    [entry] = body["handovers"]
    assert (entry["state"], entry["result"], "minutes" in entry) == ("needs_user", "", False)
    assert chat.service.did == [((1,),)]


async def test_no_tools_when_it_is_off_or_nobody_is_ready(
    chat: Chat, monkeypatch: pytest.MonkeyPatch
) -> None:
    chat.setting = "off"
    await chat.app.refresh(CHAT)
    assert chat.app.for_chat(CHAT, "claude") is None and chat.checks == []
    chat.setting = "ask"
    chat.service.loaded.clear()
    await chat.app.refresh(CHAT)
    assert all(chat.app.for_chat(CHAT, agent) is not None for agent in CHAT_AGENTS)
    assert chat.checks == [False] and chat.service.loaded == []
    with monkeypatch.context() as other:  # an agent whose driver takes no app tools
        without = replace(provider("codex"), app_tools=False)
        other.setattr(handover_tools, "provider", lambda _agent: without)
        assert chat.app.for_chat(CHAT, "codex") is None
    chat.facts = AgentFacts()
    await chat.app.refresh(CHAT)
    assert chat.app.for_chat(CHAT, "claude") is None


async def test_the_offer_says_nothing_of_a_limit(chat: Chat) -> None:
    """A Codex chat reads this text for as long as it lives. The refusal of a start names the
    limit, with the time that holds then."""
    offers = []
    for limited in (False, True):
        chat.facts = replace(chat.facts, limited=limited, resets_at=int(time.time()) + 600)
        await chat.app.refresh(CHAT)
        offered = chat.app.for_chat(CHAT, "codex")
        assert offered is not None
        offers.append(offered.tools)
    assert offers[0] == offers[1]


async def test_a_chat_that_starts_keeps_its_tools_while_the_app_looks_for_another(
    chat: Chat,
) -> None:
    """A Codex thread is given its tools once: without them now, it never has them."""
    await chat.app.refresh(CHAT)
    looking, answer = asyncio.Event(), asyncio.Event()

    async def slow(_fresh: bool) -> AgentFacts:
        looking.set()
        await answer.wait()
        return chat.facts

    agents: dict[AgentProvider, AgentCheck] = {"codex": slow}
    chat.app.agents = agents
    other = asyncio.create_task(chat.app.refresh(CHILD))
    await looking.wait()
    assert chat.app.for_chat(CHAT, "codex") is not None
    answer.set()
    await other


async def test_a_chat_still_reads_and_stops_what_it_handed_over_before(chat: Chat) -> None:
    """Else **Give to this chat** would name a result to a chat that cannot read it."""
    chat.service.asked_before = True
    chat.setting = "off"
    await chat.app.refresh(CHAT)
    tools = chat.app.for_chat(CHAT, "claude")
    assert tools is not None
    assert [tool.name for tool in tools.tools] == ["handover_result", "stop_handover"]
    chat.service.found = [(view(state="finished"), "Done.")]
    text, ok = await chat.call("handover_result")
    assert ok and json.loads(text)["handovers"][0]["result"] == "Done."
    chat.setting = "ask"
    await chat.app.refresh(CHAT)
    tools = chat.app.for_chat(CHAT, "claude")
    assert tools is not None and tools.tools[0].name == "hand_over"


async def test_the_start_of_another_chat_takes_no_tools_away(chat: Chat) -> None:
    await chat.app.refresh(CHAT)
    other = asyncio.create_task(chat.app.refresh(OTHER))
    await asyncio.sleep(0)
    assert chat.app.for_chat(CHAT, "claude") is not None
    await other


def test_room_a_short_text_leaves_goes_to_the_others() -> None:
    assert share(["aaaa", "b", "cccc"], 7) == ["aaa", "b", "ccc"]
    assert share(["aaaa", "b"], 9) == ["aaaa", "b"]


def test_a_reset_today_is_a_clock_time_and_another_day_is_named() -> None:
    now = datetime.now()
    today = now.replace(hour=23, minute=59, second=0, microsecond=0)
    later = now + timedelta(days=3)
    assert clock_time(int(today.timestamp())) == "23:59"
    assert clock_time(int(later.timestamp())) == f"{later:%b} {later.day}, {later:%H:%M}"
    assert clock_time(None) == "" == clock_time(10**18)


@pytest.mark.parametrize(
    ("change", "holds"),
    [({}, True), ({"status": "allowed"}, False), ({"resets_at": 1}, False),
     ({"resets_at": None}, False), ({"limiting": "seven_day_opus"}, False)],
)  # fmt: skip
def test_claude_codes_limit_holds_until_its_reset(change: dict[str, Any], holds: bool) -> None:
    until = int(time.time()) + 600
    reading = {"status": "rejected", "limiting": "five_hour", "resets_at": until} | change
    assert claude_limit(reading) == (until if holds else None)
    assert claude_limit(None) is None


class Login(CodexLogin):
    def __init__(self, tmp_path: Path, limits: CodexLimits | None) -> None:
        super().__init__(tmp_path)
        self.checks = 0
        self._found = limits

    async def _check(self) -> CodexStatus:
        self.checks += 1
        model = CodexModelOption(value="gpt-x", label="X", reasoning_efforts=("low", "high"))
        return CodexStatus("ready", [model, model])

    async def _check_limits(self) -> CodexLimits | None:
        return self._found


async def test_codex_is_asked_once_and_then_known_until_a_call_looks_again(tmp_path: Path) -> None:
    soon, later = int(time.time()) + 60, int(time.time()) + 6000
    login = Login(tmp_path, CodexLimits(CodexWindow(100, later), CodexWindow(100, soon)))
    first = await codex_facts(login, False)
    assert (first.ready, first.models, first.efforts) == (True, ["gpt-x"] * 2, ["low", "high"])
    assert not first.limited
    await codex_facts(login, False)
    assert login.checks == 1
    fresh = await codex_facts(login, True)
    assert (login.checks, fresh.limited, fresh.resets_at) == (2, True, later)
    assert (await codex_facts(login, False)).limited


@pytest.mark.parametrize(
    ("window", "limited"),
    [(CodexWindow(99, None), False), (CodexWindow(100, 1), False), (CodexWindow(100, None), True)],
)
async def test_a_codex_window_that_is_spent_and_not_reset_is_a_limit(
    tmp_path: Path, window: CodexWindow, limited: bool
) -> None:
    facts = await codex_facts(Login(tmp_path, CodexLimits(window)), True)
    assert (facts.limited, facts.resets_at) == (limited, None)
