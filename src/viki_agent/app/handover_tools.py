"""The tools a chat's agent hands work over with: what each call checks and answers.

`HandoverTools` serves every chat. Before a chat's process starts it learns which agents are ready
(`refresh`), since the tools' text names them, and gives that process its `ChatTools` (`for_chat`).
A call looks again: a sign-in, a usage limit or the setting can change while the process runs.

Every refusal that needs no owner comes before the start card, so `declined` always means that the
owner said no. The words are `handover_words`'; the work itself is `code/handovers.py`'s.
"""

from __future__ import annotations

import asyncio
import json
import logging
import time
from collections.abc import Awaitable, Callable, Mapping, Sequence
from contextvars import ContextVar
from dataclasses import dataclass
from datetime import datetime
from typing import Any, cast

from viki_agent.app import handover_words as words
from viki_agent.code.handovers import MAX_MOVED, HandoverRefused, Handovers, HandoverView
from viki_agent.code.worker_chats import Role
from viki_agent.conversations.handovers import handed_over, parse_number
from viki_agent.drivers.account import AskedAccount
from viki_agent.drivers.app_tools import AppTool, AppToolAnswer, AppToolCall, Ask
from viki_agent.drivers.provider import AgentProvider
from viki_agent.drivers.roster import provider
from viki_agent.events import CodexModelOption

log = logging.getLogger(__name__)

MAX_RESULT_CHARS = 16_000  # over all results of one answer
# A start card shows the whole call or none: this keeps under the driver's CARD_TEXT_LIMIT.
MAX_CARD_CHARS = 15_000
MAX_LISTED = 8  # models named for one agent
REFRESH_S = 5.0  # what the first chat of a launch may wait to learn who is ready
USUAL = "default"  # the catalogs' name for what an agent uses when nothing is chosen
_OPEN = ("working", "needs_user")


@dataclass(frozen=True, kw_only=True)
class AgentFacts:
    ready: bool = False
    models: Sequence[str] = ()  # none: not known
    efforts: Sequence[str] = ()
    limited: bool = False
    resets_at: int | None = None  # epoch seconds, when the limit's end is known


# What the app knows of one agent for the chat of that id, which may give its account: at once, or
# after a fresh check when asked for one.
AgentCheck = Callable[[str, bool], Awaitable[AgentFacts]]


def claude_limit(reading: Mapping[str, object] | None) -> int | None:
    """When the plan's own limit ends, from the newest reading; None without one that holds."""
    if (
        reading is None
        or reading["status"] != "rejected"
        or reading["limiting"] not in (None, "five_hour", "seven_day")
    ):
        return None
    until = cast(int | None, reading["resets_at"])
    return until if until is not None and until > time.time() else None


async def account_facts(account: AskedAccount, session_id: str, fresh: bool) -> AgentFacts:
    if fresh:
        status, limits = await asyncio.gather(account.status(), account.limits(session_id))
    else:
        status, limits = account.known or await account.status(), None
    windows = limits["windows"] if isinstance(limits, dict) else ()
    ends = [
        window["resets_at"]
        for window in windows
        if window["utilization"] is not None
        and window["utilization"] >= 1
        and (window["resets_at"] is None or window["resets_at"] > time.time())
    ]
    known = [end for end in ends if end is not None]
    efforts = [
        effort
        for model in status.models
        if isinstance(model, CodexModelOption)
        for effort in model.reasoning_efforts
    ]
    return AgentFacts(
        ready=status.state == "ready",
        models=[model.value for model in status.models],
        efforts=list(dict.fromkeys(efforts)),
        limited=bool(ends),
        resets_at=max(known) if len(known) == len(ends) and known else None,
    )


def clock_time(resets_at: int | None) -> str:
    """The reset on this computer's clock, with the day when it is not today; "" if unknown."""
    if resets_at is None:
        return ""
    try:
        moment = datetime.fromtimestamp(resets_at)
    except ValueError, OSError, OverflowError:
        return ""
    clock = f"{moment:%H:%M}"
    if moment.date() == datetime.now().date():
        return clock
    return f"{moment:%b} {moment.day}, {clock}"


def share(texts: Sequence[str], limit: int = MAX_RESULT_CHARS) -> list[str]:
    """Each text, cut only when all together pass `limit`; a short one leaves its rest to others."""
    cut = list(texts)
    left = limit
    for place, index in enumerate(sorted(range(len(texts)), key=lambda i: len(texts[i]))):
        cut[index] = texts[index][: left // (len(texts) - place)]
        left -= len(cut[index])
    return cut


class _Refused(Exception):
    def __init__(self, code: words.RefusalCode, *, until: str = "") -> None:
        super().__init__(code)
        self.code: words.RefusalCode = code
        self.until = until


class HandoverTools:
    """`setting` reads **Hand work to other agents** (it may block); `agents` holds a check for
    each agent this launch can run."""

    def __init__(
        self,
        handovers: Handovers,
        agents: Mapping[AgentProvider, AgentCheck],
        setting: Callable[[], str],
    ) -> None:
        self.handovers = handovers
        self.agents = agents
        self._setting = setting
        # The driver factory runs in the task that refreshed, after other launch checks await.
        self._tools: ContextVar[tuple[str, tuple[AppTool, ...]]] = ContextVar(
            "handover_tools", default=("", ())
        )

    async def refresh(self, session_id: str) -> None:
        tools: tuple[AppTool, ...] = ()
        try:
            if await asyncio.to_thread(self._setting) != "off":
                offers = await asyncio.gather(
                    *(self._offer(session_id, agent) for agent in self.agents)
                )
                ready = [offer for offer in offers if offer is not None]
                tools = words.tools(ready) if ready else ()
            if not tools:
                await self.handovers.load(session_id)
        except Exception as exc:
            log.warning("handover tools not read: %s", type(exc).__name__)
        self._tools.set((session_id, tools))

    def for_chat(self, session_id: str, agent: AgentProvider) -> ChatTools | None:
        """With nothing to hand work to, a chat still reads and stops what it handed over."""
        refreshed, tools = self._tools.get()
        if refreshed != session_id:
            tools = ()
        if not tools and self.handovers.has(session_id):
            tools = words.FOR_EARLIER_WORK
        if not tools or not provider(agent).app_tools:
            return None
        return ChatTools(self, session_id, agent, tools)

    async def _offer(self, session_id: str, agent: AgentProvider) -> words.AgentOffer | None:
        record = provider(agent)
        roles = []
        if record.worker_modes is not None:
            roles.append("work")
        if record.reader_mode is not None:
            roles.append("review")
        if not roles:
            return None
        try:
            async with asyncio.timeout(REFRESH_S):
                facts = await self.agents[agent](session_id, False)
        except Exception as exc:
            log.warning("handover check failed for %s: %s", agent, type(exc).__name__)
            return None
        if not facts.ready:
            return None
        return words.AgentOffer(
            id=agent,
            name=record.name,
            roles=roles,
            models=[model for model in facts.models if model != USUAL][:MAX_LISTED],
            efforts=facts.efforts,
        )


class ChatTools:
    """The tools of one chat process (`AppTools`)."""

    def __init__(
        self, app: HandoverTools, session_id: str, agent: AgentProvider, tools: tuple[AppTool, ...]
    ) -> None:
        self._app = app
        self._session_id = session_id
        self._agent: AgentProvider = agent
        self.tools = tools

    async def call(self, call: AppToolCall, ask: Ask) -> AppToolAnswer:
        match call.name:
            case "hand_over":
                follow = call.arguments.get("follow_up_to")
                if follow is None or follow == "":
                    return await self._start(call, ask)
                return await self._follow_up(call, follow)
            case "handover_result":
                return await self._result(call.arguments.get("handovers"), call.unread())
            case "stop_handover":
                return await self._stop(call.arguments.get("handover"))
            case _:
                raise ValueError("unknown tool")

    async def _start(self, call: AppToolCall, ask: Ask) -> AppToolAnswer:
        named = call.arguments.get("agent")
        agents: dict[str, AgentProvider] = {known: known for known in self._app.agents}
        agent = agents.get(named) if isinstance(named, str) else None
        name = provider(agent).name if agent is not None else _short(named)
        try:
            if agent is None:
                raise _Refused("agent_not_ready")
            named_role = call.arguments.get("role")
            role: Role = "review" if named_role == "review" else _role(named_role, "work")
            title = call.arguments.get("title")
            title = title if isinstance(title, str) else ""
            task = self._task(call, role, title)
            facts = await self._ready(agent)
            must_ask, named = await self._app.handovers.check(
                self._session_id,
                agent=agent,
                task=task,
                role=role,
                folder=_folder(call.arguments.get("folder")),
            )
            folder = "" if named is None else str(named)
            if must_ask and len(call.arguments["task"]) + len(title + folder) > MAX_CARD_CHARS:
                raise _Refused("too_long")
            model = _choice(call.arguments.get("model"), facts.models)
            effort = _choice(call.arguments.get("effort"), facts.efforts)
            if must_ask:
                card = words.start_card(
                    name,
                    title,
                    call.arguments["task"],
                    model or "",
                    effort or "",
                    review=role == "review",
                    folder=folder,
                )
                if not await ask(card):
                    raise _Refused("declined")
            view = await self._app.handovers.start(
                self._session_id,
                call.call_id,
                agent=agent,
                task=task,
                model=model,
                effort=effort,
                role=role,
                folder=folder or None,
            )
        except (HandoverRefused, _Refused) as exc:
            return _refusal(exc, "start", agent=name)
        return self._started(view, folder)

    async def _follow_up(self, call: AppToolCall, follow: object) -> AppToolAnswer:
        name = ""
        try:
            number = _known(follow)
            before = await self._app.handovers.view(self._session_id, number)
            name = provider(before.agent).name
            if before.state in _OPEN:
                raise _Refused("busy")
            _role(call.arguments.get("role"), before.role)
            folder = _folder(call.arguments.get("folder"))
            if folder is not None and not await self._app.handovers.works_in(
                self._session_id, number, folder
            ):
                raise _Refused("wrong_folder")
            task = self._task(call, before.role)
            await self._ready(before.agent)
            view = await self._app.handovers.follow_up(self._session_id, call.call_id, number, task)
        except (HandoverRefused, _Refused) as exc:
            return _refusal(exc, "follow_up", agent=name, handover=_short(follow))
        return self._started(view)

    async def _result(self, named: object, unread: bool) -> AppToolAnswer:
        numbers: list[int] = []
        wrong = ""
        try:
            for item in named if isinstance(named, list) else [] if named is None else [named]:
                wrong = _short(item)
                numbers.append(_known(item))
                await self._app.handovers.view(self._session_id, numbers[-1])
            found = await self._app.handovers.wait(
                self._session_id, tuple(numbers) or None, unread=unread
            )
        except (HandoverRefused, _Refused) as exc:
            return _refusal(exc, "result", handover=wrong)
        shown = share([text for _view, text in found])
        entries = [
            _entry(view, cut, more=len(cut) < len(text))
            for (view, text), cut in zip(found, shown, strict=True)
        ]
        for (view, _text), entry in zip(found, entries, strict=True):
            if view.role == "review" and view.copied_at and view.state not in _OPEN:
                entry["copy"] = await self._copy(view)
        body: dict[str, Any] = {"handovers": entries}
        if any(view.state in _OPEN for view, _text in found):
            body["why"] = words.WHY_USER_WROTE
        if any(shown):
            body["note"] = words.NOTE
        return _json(body)

    async def _copy(self, view: HandoverView) -> dict[str, Any]:
        """What the copy a review read holds against the folder now. When that can't be told,
        the count taken when the review ended stands in; with neither, nothing is claimed."""
        copy: dict[str, Any] = {"made_at": view.copied_at}
        names = await self._app.handovers.moved(self._session_id, view.number)
        if names is None and view.moved is None:
            return copy
        ended = view.moved or 0
        count = ended if names is None else len(names)
        if count == MAX_MOVED:  # there may be more than are named
            count = max(count, ended)
        copy |= {"changed_since": names or [], "changed_count": count}
        if count:
            copy["note"] = words.OLDER_STATE
        return copy

    async def _stop(self, named: object) -> AppToolAnswer:
        try:
            view = await self._app.handovers.stop(self._session_id, _known(named))
        except (HandoverRefused, _Refused) as exc:
            return _refusal(exc, "stop", handover=_short(named))
        return _json({"handover": f"h{view.number}", "agent": view.agent, "state": view.state})

    def _task(self, call: AppToolCall, role: Role, title: str = "") -> str:
        task = call.arguments.get("task")
        if not isinstance(task, str) or not task.strip():
            raise _Refused("too_long")
        return handed_over(task, self._agent, title, review=role == "review")

    async def _ready(self, agent: AgentProvider) -> AgentFacts:
        check = self._app.agents.get(agent)
        facts = AgentFacts() if check is None else await check(self._session_id, True)
        if not facts.ready:
            raise _Refused("agent_not_ready")
        if facts.limited:
            raise _Refused("agent_limit", until=clock_time(facts.resets_at))
        return facts

    def _started(self, view: HandoverView, folder: str = "") -> AppToolAnswer:
        """`folder` is the one this work alone is for, as the app found it."""
        return _json(
            {
                "handover": f"h{view.number}",
                "agent": view.agent,
                "chat": view.child,
                "state": view.state,
                **({"folder": folder} if folder else {}),
                "next": words.next_step(provider(view.agent).name),
            }
        )


def _role(value: object, usual: Role) -> Role:
    """`usual` when the call names none. Any other word is refused: read as "work" it would let the
    other agent change what the asking agent wanted only checked."""
    if value is None or value == "" or value == usual:
        return usual
    raise _Refused("wrong_role")


def _folder(value: object) -> str | None:
    """The folder a call names, None for the asking chat's own. What is no path is refused later,
    as a folder that chat can't change."""
    if value is None or value == "":
        return None
    return value if isinstance(value, str) else str(value)


def _known(value: object) -> int:
    number = parse_number(value)
    if number is None:
        raise _Refused("unknown_handover")
    return number


def _choice(value: object, known: Sequence[str]) -> str | None:
    """The model or effort the agent chose; one this other agent does not have is refused, never
    replaced by another."""
    if value is None or value in ("", USUAL):
        return None
    if not isinstance(value, str) or len(value) > 100 or (known and value not in known):
        raise _Refused("no_such_model")
    return value


def _short(value: object) -> str:
    return value[:32] if isinstance(value, str) else ""


def _minutes(view: HandoverView) -> int | None:
    if view.done_at is None:
        return None
    try:
        took = datetime.fromisoformat(view.done_at) - datetime.fromisoformat(view.asked_at)
    except ValueError:
        return None
    return max(1, round(took.total_seconds() / 60))


def _entry(view: HandoverView, text: str, *, more: bool) -> dict[str, Any]:
    entry: dict[str, Any] = {
        "handover": f"h{view.number}",
        "agent": view.agent,
        "state": view.state,
    }
    if (minutes := _minutes(view)) is not None:
        entry["minutes"] = minutes
    if until := clock_time(view.resets_at):
        entry["resets_at"] = until
    if view.reason:
        entry["reason"] = view.reason
    return {**entry, "result": text, "more": more}


def _json(body: Mapping[str, Any]) -> AppToolAnswer:
    return AppToolAnswer(json.dumps(body, ensure_ascii=False, separators=(",", ":")))


def _refusal(
    exc: HandoverRefused | _Refused, asked: words.Asked, *, agent: str = "", handover: str = ""
) -> AppToolAnswer:
    code = cast(words.RefusalCode, exc.code if exc.code in words.REFUSALS else "not_sent")
    until = exc.until if isinstance(exc, _Refused) else ""
    text = words.refusal(code, asked, agent=agent, handover=handover, until=until)
    return AppToolAnswer(text, ok=False)
