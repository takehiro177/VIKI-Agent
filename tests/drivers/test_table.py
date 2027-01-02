"""The two provider tables claim only what some code does.

`row_faults` holds a row of the window's table to its agent's driver, `record_faults` a record to
itself. Each returns the answers that are wrong. The last two tests change one answer at a time and
expect exactly that one back.
"""

from __future__ import annotations

import json
import re
from dataclasses import replace
from pathlib import Path
from typing import Any, get_args

import pytest

from tests.drivers.agents import AGENTS, Agent
from viki_agent.drivers.base import (
    ContextDriver,
    McpControlDriver,
    ModeDriver,
    SkillsDriver,
    TurnInputDriver,
)
from viki_agent.drivers.claude.record import CLAUDE
from viki_agent.drivers.codex.record import CODEX
from viki_agent.drivers.provider import BotLaunch, ModeReach, Provider
from viki_agent.drivers.roster import PROVIDERS, provider

WINDOW = Path(__file__).resolve().parents[2] / "frontend/src/state/chatAgents.ts"
REACHES = get_args(ModeReach)  # lowest first
CLAIMS = (
    "images",
    "detailedContext",
    "mcp",
    "skills",
    "modeRestarts",
    "fork",
    "appTools",
    "worker",
    "reader",
    "transcriptSearch",
    "connectedModels",
)


def window_row(agent: type[Agent]) -> dict[str, Any]:
    source = WINDOW.read_text(encoding="utf-8")
    table = source.split("export const CHAT_CAPABILITIES = {", 1)[1].split("} as const", 1)[0]
    row = re.search(rf"^  {agent.name}: \{{(.*?)^  \}},", table, re.M | re.S)
    assert row
    fields = dict(re.findall(r"^    (\w+): (.+),$", row[1], re.M))
    return {key: json.loads(fields[key]) for key in CLAIMS}


def row_faults(agent: type[Agent], row: dict[str, Any]) -> set[str]:
    own = provider(agent.name).own_account
    holds = {
        "transcriptSearch": row["transcriptSearch"] is (not own),
        "connectedModels": row["connectedModels"] is (not own),
        "images": row["images"] is (TurnInputDriver in agent.offers),
        "detailedContext": row["detailedContext"] is (ContextDriver in agent.offers),
        "mcp": (row["mcp"] == "folder") is (McpControlDriver in agent.offers),
        "skills": (row["skills"] == "text") is (SkillsDriver in agent.offers),
        "modeRestarts": row["modeRestarts"] is (ModeDriver not in agent.offers),
        "fork": row["fork"] is ("copy" not in agent.gaps),
        "appTools": row["appTools"] is ("app tools" not in agent.gaps),
        "worker": row["worker"] is ("work" not in agent.gaps),
        "reader": row["reader"] is ("work" not in agent.gaps),
    }
    return {key for key, true in holds.items() if not true}


def record_faults(record: Provider) -> set[str]:
    modes, workers, bots = record.modes, record.worker_modes, record.bots

    def within(mode: str | None, limit: ModeReach) -> bool:
        reach = modes.get(mode) if mode else None
        return reach is not None and REACHES.index(reach) <= REACHES.index(limit)

    holds = {
        "own_account": record.own_account is (record.id != "claude"),
        "worker_modes": workers is None
        or (within(workers.get("ask"), "ask") and within(workers.get("auto"), "auto")),
        "reader_mode": record.reader_mode is None or within(record.reader_mode, "ask"),
        "bots": bots is None or (record.own_account and {bots.mode, *bots.checked} <= modes.keys()),
    }
    if record.own_account:  # the shared chat code has one way for each of these
        holds |= {
            "pins_folders": record.pins_folders,
            "mode_restarts": record.mode_restarts,
            "forks": not record.forks,
            "profiles": not record.profiles,
            "plan_pause": not record.plan_pause,
            "watches_bot_chats": not record.watches_bot_chats,
            "mode_unset": record.defaults.mode_unset in modes,
            "mode_unread": within(record.defaults.mode_unread, "ask"),
        }
    return {key for key, true in holds.items() if not true}


@pytest.mark.parametrize("agent", AGENTS, ids=lambda agent: agent.name)
def test_the_window_claims_what_the_driver_offers(agent: type[Agent]) -> None:
    assert not row_faults(agent, window_row(agent))


@pytest.mark.parametrize("record", PROVIDERS, ids=lambda record: record.id)
def test_the_answers_fit_together(record: Provider) -> None:
    assert not record_faults(record)


@pytest.mark.parametrize("claim", CLAIMS)
@pytest.mark.parametrize("agent", AGENTS, ids=lambda agent: agent.name)
def test_a_claim_the_driver_does_not_keep_is_named(agent: type[Agent], claim: str) -> None:
    other = {"folder": "profile", "profile": "folder", "text": "commands", "commands": "text"}
    row = window_row(agent)
    row[claim] = other[row[claim]] if isinstance(row[claim], str) else not row[claim]
    assert row_faults(agent, row) == {claim}


def with_defaults(**modes: str | None) -> Provider:
    return replace(CODEX, defaults=replace(CODEX.defaults, **modes))


def with_bot(mode: str, checked: str) -> Provider:
    return replace(CODEX, bots=BotLaunch(mode=mode, checked=frozenset({checked}), rules="none"))


@pytest.mark.parametrize(
    ("fault", "record"),
    [
        ("own_account", replace(CLAUDE, id="codex")),
        ("worker_modes", replace(CODEX, worker_modes={"ask": "gone", "auto": "auto_review"})),
        ("worker_modes", replace(CODEX, worker_modes={"ask": "auto_review", "auto": "ask"})),
        ("worker_modes", replace(CODEX, worker_modes={"ask": "ask"})),
        ("worker_modes", replace(CODEX, worker_modes={"ask": "ask", "auto": "full_access"})),
        ("reader_mode", replace(CODEX, reader_mode="gone")),
        ("reader_mode", replace(CODEX, reader_mode="auto_review")),
        ("bots", replace(CLAUDE, bots=BotLaunch(mode="plan", checked=frozenset(), rules="none"))),
        ("bots", with_bot("gone", "ask")),
        ("bots", with_bot("ask", "gone")),
        ("pins_folders", replace(CODEX, pins_folders=False)),
        ("mode_restarts", replace(CODEX, mode_restarts=False)),
        ("forks", replace(CODEX, forks=True)),
        ("profiles", replace(CODEX, profiles=True)),
        ("plan_pause", replace(CODEX, plan_pause=True)),
        ("watches_bot_chats", replace(CODEX, watches_bot_chats=True)),
        ("mode_unset", with_defaults(mode_unset=None)),
        ("mode_unset", with_defaults(mode_unset="gone")),
        ("mode_unread", with_defaults(mode_unread=None)),
        ("mode_unread", with_defaults(mode_unread="gone")),
        ("mode_unread", with_defaults(mode_unread="auto_review")),
    ],
)
def test_an_answer_no_code_supports_is_named(fault: str, record: Provider) -> None:
    assert record_faults(record) == {fault}
