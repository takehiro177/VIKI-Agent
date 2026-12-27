"""Episode excerpts: the words of a Bot's finished turns, read from Claude Code's transcripts only
while a learning run builds its prompt, and kept nowhere.

An excerpt holds, in order, the owner's messages (`Owner:`), those sent into a running turn
included, the Bot's text (`Bot:`) and the names
of the tools it started (`Tools:`), from the transcript entries stamped within the episode's
start and end, give or take WINDOW_S. Tool results, thinking, attachments and user text the
owner did not type (compaction summaries, notices, commands and Kanban prompts) are left out.
A transcript is read through the catalog's bounded reader (`catalog._read_entries`): one whole file
up to its size limit, else its newest window, open-read-close. `owner_text` is the owner's own
words in a main chat or an owner-started task thread, the only place a profile fact may quote.
Bot threads, routines and app-started card runs supply no owner evidence.
"""

from __future__ import annotations

import json
import logging
import re
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import datetime, timedelta
from pathlib import Path
from typing import Any

from viki_agent.automation.routines import parse_stamp
from viki_agent.catalog import _read_entries
from viki_agent.drivers.claude.mapper import injected_user_text, steered_entry
from viki_agent.messaging.bot_episodes import Episode

log = logging.getLogger(__name__)

WINDOW_S = 5
MAX_LINE_CHARS = 1500
_LESSON = re.compile(r"\s*(?:\*\*)?Lesson:(?:\*\*)?\s+\S.*")
MAX_EXCERPT_CHARS = 6000
# These entries can appear in chat history. Learning also excludes the window's
# Kanban prompts (kanban.wake.*), including those sent to an existing main chat.
_NON_OWNER_PREFIXES = (
    "<bash-input>",
    "<bash-stdout>",
    "<bash-stderr>",
    "Kanban: I answered one of your cards.",
    "Kanban: I approved one of your cards.",
    "Kanban: your earlier run stopped before it finished a card.",
    "Kanban: you start a card.",
    "Kanban: another seat handed you a card.",
    "Kanban: the cards your card waited for are ready.",
    "A Kanban card is ready for review.",
    "Kanban: Checker failed a card you set to review.",
    "Kanban: a card is stuck, and VIKI Agent gives it to you as Ops.",
)
# What the app adds after the owner's words in the same message: quoted vault passages
# (`turn_parts.render_excerpt_block`), hands-free's request for a spoken answer
# (`voice/spokenAnswer.ts`), the earlier messages a change of agent quotes, and a chat's extra
# folders (`SessionRoots.context`).
_APPENDED = re.compile(
    r"^(?:\[vault excerpt\] .+, lines \d+-\d+, sha256 [0-9a-f]{12}$"
    r"|\[voice\] Start your final reply with a spoken answer "
    r"|\[VIKI conversation context v1\]$"
    r"|Selected projects for this conversation:$)",
    re.MULTILINE,
)


_THREAD_PROMPT = "Shared Bot thread "
_THREAD_CONTEXT = "\nVIKI_THREAD_CONTEXT "


@dataclass(frozen=True)
class Excerpt:
    label: str  # E1, E2, ... in the order the prompt lists them
    episode: Episode
    text: str
    owner_text: str


def _when(value: object) -> datetime | None:
    if not isinstance(value, str):
        return None
    try:
        moment = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return moment if moment.tzinfo is not None else None


def _clip(text: str) -> str:
    flat = " ".join(text.split())
    return flat if len(flat) <= MAX_LINE_CHARS else flat[: MAX_LINE_CHARS - 1] + "…"


def _texts(content: object) -> list[str]:
    if isinstance(content, str):
        return [content]
    if not isinstance(content, list):
        return []
    return [
        block["text"]
        for block in content
        if isinstance(block, dict)
        and block.get("type") == "text"
        and isinstance(block.get("text"), str)
    ]


def _tools(content: object) -> list[str]:
    if not isinstance(content, list):
        return []
    return [
        block["name"]
        for block in content
        if isinstance(block, dict)
        and block.get("type") == "tool_use"
        and isinstance(block.get("name"), str)
    ]


def _bot_lines(text: str) -> list[str]:
    """Clip candidate lessons separately so a long reply cannot hide its closing lines."""
    body: list[str] = []
    lessons: list[str] = []
    for line in text.splitlines():
        if _LESSON.fullmatch(line):
            if len(lessons) < 3:
                lessons.append(line)
        else:
            body.append(line)
    return [f"Bot: {_clip(part)}" for part in ["\n".join(body), *lessons] if part.strip()]


def _owner_words(text: str) -> str:
    if text.lstrip().startswith(_THREAD_PROMPT):
        # Bot threads (`promptFor` in frontend/src/state/botThreads.ts) say the rules first and
        # hold the owner's message on the last line.
        try:
            # A chat's extra folders (`_APPENDED`) can follow the object.
            context, _ = json.JSONDecoder().raw_decode(text.rpartition(_THREAD_CONTEXT)[2])
        except ValueError, RecursionError:
            return ""
        request = context.get("request") if isinstance(context, dict) else None
        return request if isinstance(request, str) else ""
    appended = _APPENDED.search(text)
    return text if appended is None else text[: appended.start()].rstrip()


def lines_for(entries: Sequence[dict[str, Any]], start: datetime, end: datetime) -> list[str]:
    """The excerpt lines of the entries stamped within [start - WINDOW_S, end + WINDOW_S]."""
    low, high = start - timedelta(seconds=WINDOW_S), end + timedelta(seconds=WINDOW_S)
    lines: list[str] = []
    for saved in entries:
        # The isSidechain flag of a steer is on the saved entry, not on the message it stands for.
        if saved.get("isSidechain"):
            continue
        entry = steered_entry(saved) or saved
        moment = _when(entry.get("timestamp"))
        if moment is None or not low <= moment <= high:
            continue
        message = entry.get("message")
        if not isinstance(message, dict):
            continue
        content = message.get("content")
        if entry.get("type") == "user":
            if injected_user_text(entry) or "toolUseResult" in entry:
                continue
            lines.extend(
                f"Owner: {_clip(text)}"
                for text in map(_owner_words, _texts(content))
                if text.strip()
                and not injected_user_text(text)
                and not text.lstrip().startswith(_NON_OWNER_PREFIXES)
            )
        elif entry.get("type") == "assistant":
            for text in _texts(content):
                lines.extend(_bot_lines(text))
            names = _tools(content)
            if names:
                lines.append("Tools: " + ", ".join(names))
    return lines


def _fit(lines: list[str]) -> str:
    """The lines joined, the middle dropped once they pass MAX_EXCERPT_CHARS: the request at the
    start and the result at the end are what a lesson is learned from."""
    text = "\n".join(lines)
    if len(text) <= MAX_EXCERPT_CHARS:
        return text
    head: list[str] = []
    tail: list[str] = []
    size = len("[…]") + 2
    for index in range(len(lines)):
        for side, line in ((head, lines[index]), (tail, lines[-1 - index])):
            if size + len(line) + 1 > MAX_EXCERPT_CHARS:
                return "\n".join([*head, "[…]", *reversed(tail)])
            side.append(line)
            size += len(line) + 1
    return text


def read_excerpts(
    paths_for: Callable[[list[str]], dict[str, Path]],
    episodes: Sequence[Episode],
    *,
    owner_tasks: frozenset[str] = frozenset(),
) -> list[Excerpt]:
    """One excerpt per episode whose transcript reads and holds its turn, labelled in order."""
    paths = paths_for(sorted({episode.session_id for episode in episodes}))
    cache: dict[str, list[dict[str, Any]]] = {}
    excerpts: list[Excerpt] = []
    for episode in episodes:
        path = paths.get(episode.session_id)
        if path is None:
            continue
        if episode.session_id not in cache:
            try:
                cache[episode.session_id] = _read_entries(path)
            except OSError:
                cache[episode.session_id] = []
        try:
            start, end = parse_stamp(episode.started_at), parse_stamp(episode.finished_at)
        except ValueError:
            continue
        lines = lines_for(cache[episode.session_id], start, end)
        if not lines:
            continue
        text = _fit(lines)
        owner = (
            "\n".join(line[len("Owner: ") :] for line in lines if line.startswith("Owner: "))
            if episode.kind == "main"
            or (episode.kind == "task" and episode.session_id in owner_tasks)
            else ""
        )
        excerpts.append(Excerpt(f"E{len(excerpts) + 1}", episode, text, owner))
    return excerpts
