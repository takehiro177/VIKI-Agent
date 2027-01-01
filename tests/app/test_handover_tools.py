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
from viki_agent.app import handover_words as words
from viki_agent.app.handover_tools import (
    AgentCheck,
    AgentFacts,
    HandoverTools,
    account_facts,
    claude_limit,
    clock_time,
    share,
)
from viki_agent.code.handovers import HandoverRefused, Handovers, HandoverView
from viki_agent.code.worker_chats import Cleared
from viki_agent.conversations.handovers import REVIEW_GUIDANCE, split
from viki_agent.drivers.account import AccountStatus, AccountUsage, AccountWindow
from viki_agent.drivers.app_tools import AppToolCall, AppToolCard
from viki_agent.drivers.codex.account import CodexAccount
from viki_agent.drivers.provider import CHAT_AGENTS, AgentProvider
from viki_agent.drivers.roster import provider
from viki_agent.events import CodexModelOption

CHAT = "00000000-0000-4000-8000-000000000001"
OTHER = "00000000-0000-4000-8000-000000000002"
CHILD = "00000000-0000-4000-8000-000000000002"
TREE = Path("work", "code", "parser")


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
        self.checked: list[str] = []
        self.changed: list[str] | None = []
        self.folders: dict[str, Path | None] = {}  # those the chat may name, as the app finds them

    async def moved(self, caller: str, number: int) -> list[str] | None:
        return self.changed

    async def load(self, caller: str) -> None:
        self.loaded.append(caller)

    def has(self, caller: str) -> bool:
        return self.asked_before and caller in self.loaded

    async def check(
        self, caller: str, *, agent: str, task: str, role: str, folder: str | None
    ) -> Cleared:
        self.checked.append(role)
        if self.refuses:
            raise HandoverRefused(self.refuses)
        return Cleared(self.must_ask, None if folder is None else self._found(folder))

    def _found(self, folder: str) -> Path | None:
        if folder not in self.folders:
            raise HandoverRefused("unknown_folder")
        return self.folders[folder]

    async def works_in(self, caller: str, number: int, folder: str) -> bool:
        return self._found(folder) == TREE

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
    def __init__(self, account_check: AgentCheck | None = None) -> None:
        self.service = Service()
        self.facts = AgentFacts(ready=True, models=("default", "gpt-x"), efforts=("low", "high"))
        self.checks: list[bool] = []
        self.setting = "ask"
        self.cards: list[AppToolCard] = []
        self.says_yes = True

        async def check(_session_id: str, fresh: bool) -> AgentFacts:
            self.checks.append(fresh)
            return self.facts

        self.app = HandoverTools(
            cast(Handovers, self.service), {"codex": account_check or check}, lambda: self.setting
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
    assert asked == {
        "agent": "codex", "model": "gpt-x", "effort": "high", "role": "work", "folder": None,
    }  # fmt: skip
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


async def test_the_card_and_the_start_have_the_folder_as_the_app_found_it(chat: Chat) -> None:
    named = str(TREE / "src")
    chat.service.folders[named] = TREE
    text, ok = await chat.call(folder=named)
    assert ok, text
    assert chat.cards[0].text == f"Docs\nWrite it.\nFolder: {TREE}"
    assert chat.service.did[0][1]["folder"] == str(TREE)
    assert json.loads(text)["folder"] == str(TREE)  # named by a path inside it, for example
    await chat.call(folder=named, role="review")
    assert "reads a copy of that folder" in chat.cards[1].text


async def test_the_vault_named_as_the_folder_is_the_chats_own(chat: Chat) -> None:
    chat.service.folders["vault"] = None
    text, ok = await chat.call(folder="vault")
    assert ok and "folder" not in json.loads(text)
    assert chat.cards[0].text == "Docs\nWrite it."
    assert chat.service.did[0][1]["folder"] is None


@pytest.mark.parametrize("folder", ["elsewhere", 7, ["work"]])
async def test_a_folder_the_chat_cannot_change_is_refused_before_the_card(
    chat: Chat, folder: Any
) -> None:
    text, ok = await chat.call(folder=folder)
    assert not ok and text.startswith("Not started (unknown_folder): folder is not the full path")
    assert "Codex then starts in this chat's own folder" in text
    assert (chat.cards, chat.service.did) == ([], [])


async def test_a_follow_up_stays_in_the_folder_of_its_handover(chat: Chat) -> None:
    chat.service.folders |= {"there": TREE, "vault": None}
    assert (await chat.call(follow_up_to="h1", folder="there"))[1]
    assert len(chat.service.did) == 1
    text, ok = await chat.call(follow_up_to="h1", folder="vault")
    assert not ok and text.startswith("Not sent (wrong_folder): h1 works in another folder")
    text, ok = await chat.call(follow_up_to="h1", folder="elsewhere")
    assert not ok and text.startswith("Not sent (unknown_folder): ")
    assert len(chat.service.did) == 1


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
        (view(2, "failed", reason="Codex is rate limited."), "short"),
        (view(3, "limit", resets_at=int(time.time()) + 200_000), ""),
    ]
    text, ok = await chat.call("handover_result")
    body = json.loads(text)
    assert ok and chat.service.did == [(None,)]
    first, second, third = body["handovers"]
    assert (len(first["result"]), first["more"], first["minutes"]) == (15_995, True, 4)
    assert (second["result"], second["more"]) == ("short", False)
    assert second["reason"] == "Codex is rate limited."
    assert "reason" not in first and "reason" not in third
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
    for agent in CHAT_AGENTS:
        assert (chat.app.for_chat(CHAT, agent) is not None) == provider(agent).app_tools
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

    async def slow(_session_id: str, _fresh: bool) -> AgentFacts:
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


def _window(percent: int, reset: int | None) -> AccountWindow:
    return {"id": "monthly", "utilization": percent / 100, "resets_at": reset}


def _usage(*windows: AccountWindow) -> AccountUsage:
    return {
        "observed_at": None,
        "status": None,
        "limiting": None,
        "utilization": None,
        "resets_at": None,
        "windows": list(windows),
    }


class Login(CodexAccount):
    def __init__(self, tmp_path: Path, limits: AccountUsage | None) -> None:
        super().__init__(tmp_path)
        self.checks = 0
        self._found = limits

    async def _check(self) -> AccountStatus:
        self.checks += 1
        model = CodexModelOption(value="gpt-x", label="X", reasoning_efforts=("low", "high"))
        return AccountStatus("ready", [model, model])

    async def _check_limits(self) -> AccountUsage | None:
        return self._found


async def test_offers_reuse_status_and_only_a_call_reads_limits(tmp_path: Path) -> None:
    soon, later = int(time.time()) + 60, int(time.time()) + 6000
    login = Login(
        tmp_path,
        _usage(_window(100, later), {**_window(100, soon), "id": "daily"}),
    )
    first = await account_facts(login, CHAT, False)
    assert (first.ready, first.models, first.efforts) == (True, ["gpt-x"] * 2, ["low", "high"])
    assert not first.limited
    await account_facts(login, CHAT, False)
    assert login.checks == 1
    fresh = await account_facts(login, CHAT, True)
    assert (login.checks, fresh.limited, fresh.resets_at) == (2, True, later)
    assert not (await account_facts(login, CHAT, False)).limited


@pytest.mark.parametrize(
    ("window", "limited"),
    [(_window(99, None), False), (_window(100, 1), False), (_window(100, None), True)],
)
async def test_a_codex_window_that_is_spent_and_not_reset_is_a_limit(
    tmp_path: Path, window: AccountWindow, limited: bool
) -> None:
    facts = await account_facts(Login(tmp_path, _usage(window)), CHAT, True)
    assert (facts.limited, facts.resets_at) == (limited, None)


async def test_a_review_is_asked_for_as_one(chat: Chat) -> None:
    text, ok = await chat.call(role="review", task="Check parser.py.")
    assert ok, text
    assert chat.service.checked == ["review"]
    [(_, asked)] = chat.service.did
    assert asked["role"] == "review"
    assert split(asked["task"]) == ("Check parser.py.", "claude", "Docs")
    assert REVIEW_GUIDANCE in asked["task"]
    [card] = chat.cards
    assert (card.question, card.label) == ("May I ask Codex to check this?", "Ask for a check")
    assert "Check parser.py." in card.text and "reads a copy" in card.text


@pytest.mark.parametrize("role", [None, "", "work"])
async def test_ordinary_work_has_the_words_and_the_card_of_work(chat: Chat, role: Any) -> None:
    _, ok = await chat.call(role=role)
    [(_, asked)] = chat.service.did
    assert ok and asked["role"] == "work" and REVIEW_GUIDANCE not in asked["task"]
    assert chat.cards[0].label == "Hand over"


@pytest.mark.parametrize("role", ["reviewer", "Review", 1])
async def test_an_unknown_role_is_refused_and_never_read_as_work(chat: Chat, role: Any) -> None:
    text, ok = await chat.call(role=role)
    assert not ok and text.startswith("Not started (wrong_role): ")
    assert (chat.cards, chat.service.did) == ([], [])


async def test_a_follow_up_keeps_the_role_of_its_handover(chat: Chat) -> None:
    chat.service.now = view(state="finished", role="review")
    _, ok = await chat.call(follow_up_to="h1", task="Look again.")
    [(_, _, task)] = chat.service.did
    assert ok and REVIEW_GUIDANCE in task
    chat.service.now = view(state="finished")
    text, ok = await chat.call(follow_up_to="h1", role="review")
    assert not ok and text.startswith("Not sent (wrong_role): ")
    assert len(chat.service.did) == 1


def reviewed(**more: Any) -> HandoverView:
    fields = {"role": "review", "copied_at": "2026-12-26T10:00:05.000Z", "moved": 0}
    return view(state="finished", **(fields | more))


async def copy_of(chat: Chat, found: HandoverView) -> Any:
    chat.service.found = [(found, "No fault.")]
    text, _ = await chat.call("handover_result")
    return json.loads(text)["handovers"][0].get("copy")


async def test_a_review_result_says_what_it_is_about(chat: Chat) -> None:
    made = "2026-12-26T10:00:05.000Z"
    same = await copy_of(chat, reviewed())
    assert same == {"made_at": made, "changed_since": [], "changed_count": 0}
    chat.service.changed = ["parser.py", "notes.md"]
    older = await copy_of(chat, reviewed())
    assert older == {
        "made_at": made,
        "changed_since": ["parser.py", "notes.md"],
        "changed_count": 2,
        "note": words.OLDER_STATE,
    }
    assert "follow_up_to" in older["note"]


async def test_more_changed_files_than_are_named_are_all_counted(chat: Chat) -> None:
    chat.service.changed = [f"f{number}.py" for number in range(20)]
    copy = await copy_of(chat, reviewed(moved=31))
    assert (len(copy["changed_since"]), copy["changed_count"]) == (20, 31)


async def test_a_review_that_cannot_tell_what_changed_claims_nothing(chat: Chat) -> None:
    chat.service.changed = None
    copy = await copy_of(chat, reviewed(moved=None))
    assert copy == {"made_at": "2026-12-26T10:00:05.000Z"}
    copy = await copy_of(chat, reviewed(moved=3))  # told when it ended, not now
    assert (copy["changed_since"], copy["changed_count"]) == ([], 3)
    assert copy["note"] == words.OLDER_STATE
    chat.service.changed = []
    copy = await copy_of(chat, reviewed(moved=3))  # changed, and changed back
    assert copy["changed_count"] == 0 and "note" not in copy


@pytest.mark.parametrize(
    "found", [view(state="finished"), view(state="working", role="review", copied_at="x")]
)
async def test_no_copy_for_work_or_a_review_still_at_it(chat: Chat, found: HandoverView) -> None:
    assert await copy_of(chat, found) is None


@pytest.mark.parametrize("code", ["no_history", "submodule", "too_large", "git_failed"])
async def test_a_copy_that_cannot_be_made_is_said_in_words(chat: Chat, code: str) -> None:
    chat.service.refuses = code
    text, ok = await chat.call(role="review")
    assert not ok and text.startswith(f"Not started ({code}): ")
    assert "yourself" in text and chat.cards == []


async def test_one_failed_check_leaves_the_other_agent(chat: Chat) -> None:
    async def broken(_session_id: str, _fresh: bool) -> AgentFacts:
        raise RuntimeError

    agents: dict[AgentProvider, AgentCheck] = {**chat.app.agents, "claude": broken}
    chat.app.agents = agents
    await chat.app.refresh(CHAT)
    tools = chat.app.for_chat(CHAT, "claude")
    assert tools is not None
    assert tools.tools[0].schema["properties"]["agent"]["enum"] == ["codex"]


async def test_a_concurrent_start_cannot_replace_an_offer(chat: Chat) -> None:
    await chat.app.refresh(CHAT)
    chat.facts = AgentFacts()
    await asyncio.create_task(chat.app.refresh(OTHER))
    assert chat.app.for_chat(CHAT, "claude") is not None


async def test_an_offer_belongs_to_the_chat_that_was_refreshed(chat: Chat) -> None:
    await chat.app.refresh(CHAT)
    assert chat.app.for_chat(OTHER, "claude") is None
    assert chat.app.for_chat(CHAT, "claude") is not None


@pytest.mark.parametrize("roles", [[], ["work"], ["review"]])
async def test_only_supported_roles_are_offered(
    chat: Chat, monkeypatch: pytest.MonkeyPatch, roles: list[str]
) -> None:
    record = provider("codex")
    partial = replace(
        record,
        worker_modes=record.worker_modes if "work" in roles else None,
        reader_mode=record.reader_mode if "review" in roles else None,
    )
    monkeypatch.setattr(handover_tools, "provider", lambda _agent: partial)
    await chat.app.refresh(CHAT)
    tools = chat.app.for_chat(CHAT, "claude")
    if not roles:
        assert tools is None
    else:
        assert tools is not None
        assert tools.tools[0].schema["properties"]["role"]["enum"] == roles
        assert f'role "{roles[0]}" only' in tools.tools[0].description
