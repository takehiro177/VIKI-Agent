"""The team block every Bot session's system prompt carries."""

from __future__ import annotations

import contextlib
import logging
import re
import sqlite3
from pathlib import Path
from typing import Any

from viki_agent.messaging import bot_team
from viki_agent.messaging.bot_team import (
    MAX_TEAM_CHARS,
    SEATS,
    TEAM_HEADER,
    append_team,
    block,
    roster,
    team_text,
)
from viki_agent.profiles.service import ProfileError
from viki_agent.protection import ProtectionError

TEAM_TS = Path(__file__).parents[2] / "frontend/src/components/Bots/team.ts"
IDS = {seat: profile_id for seat, _name, profile_id in SEATS}


def test_the_seat_table_matches_team_ts() -> None:
    found = re.findall(
        r'seat\(\s*"(\w+)",\s*"([^"]+)",\s*"[^"]*",\s*"([0-9a-f-]{36})"',
        TEAM_TS.read_text(encoding="utf-8"),
    )
    assert len(found) == 7
    assert tuple(found) == SEATS


def test_legacy_verifier_claim_does_not_duplicate_the_seat() -> None:
    legacy = ("old", "other", " Checker ")
    current = ("current", IDS["verifier"], "Custom name")
    assert roster([legacy]) == {"verifier": legacy}
    assert roster([legacy, current]) == {"verifier": current}


def test_an_id_claim_beats_a_name_claim() -> None:
    bots = [("b1", "other-profile", "Writer"), ("b2", IDS["writer"], "Scribe")]
    seats = roster(bots)
    assert seats["writer"] == ("b2", IDS["writer"], "Scribe")
    assert [bot for bot in seats.values() if bot[0] == "b1"] == []
    # A Bot claims one seat only: the id claim of "ops" leaves the name claim of "chief" alone.
    both = roster([("b3", IDS["ops"], "Chief"), ("b4", "x", " CHIEF ")])
    assert both["ops"][0] == "b3"
    assert both["chief"][0] == "b4"


def test_lines_follow_seat_order_and_mark_you() -> None:
    bots = [
        ("b-writer", IDS["writer"], "Writer", "Drafts text."),
        ("b-chief", IDS["chief"], "Chief", "Front door."),
        ("b-extra", "x", "Someone else", "Not a seat."),
    ]
    assert block(bots, "b-writer").split("\n") == [
        TEAM_HEADER,
        "<team>",
        "- owner/chief: Chief. Front door.",
        "- owner/writer: Writer (you). Drafts text.",
        "</team>",
    ]


def test_name_and_purpose_are_one_line_without_angle_brackets_and_cut() -> None:
    long_name = "N" * 80
    text = block(
        [
            ("a", IDS["chief"], "  Chief\n of <b>  ", "line one\n\tline <two>  "),
            ("b", IDS["ops"], "Ops", "P" * 250),
            ("c", IDS["research"], "Research", ""),
        ],
        "none",
    )
    lines = text.split("\n")
    assert lines[2] == "- owner/chief: Chief of ‹b›. line one line ‹two›"
    assert lines[3] == "- owner/ops: Ops. " + "P" * 199 + "…"
    assert lines[4] == "- owner/research: Research. "
    assert block([("d", IDS["desk"], "Desk", "x")], "d").count("(you)") == 1
    # name limit 60: 59 characters and the cut mark; an empty name falls back to the seat's name
    cut = block([("e", IDS["engineer"], long_name, "x")], "none").split("\n")[2]
    assert cut == "- owner/engineer: " + "N" * 59 + "…. x"
    assert block([("f", IDS["verifier"], "", "x")], "none").split("\n")[2] == (
        "- owner/verifier: Verifier. x"
    )


def test_no_seat_bot_gives_no_block() -> None:
    assert block([("b", "p", "Review helper", "Reviews.")], "b") == ""
    assert block([], "b") == ""


class Store:
    def __init__(self, rows: list[tuple[str, str, str, str]]) -> None:
        self.connection = sqlite3.connect(":memory:")
        self.connection.execute(
            "CREATE TABLE bots(bot_id TEXT, profile_id TEXT, workspace_id TEXT, created_at TEXT)"
        )
        self.connection.executemany("INSERT INTO bots VALUES (?,?,?,?)", rows)

    @contextlib.contextmanager
    def _connection(self) -> Any:
        yield self.connection


class Profiles:
    def __init__(self, names: dict[str, tuple[str, str]], broken: bool = False) -> None:
        self.names = names
        self.broken = broken

    def get(self, profile_id: str) -> dict[str, Any]:
        if self.broken:
            raise ProfileError("not_found")
        name, purpose = self.names[profile_id]
        return {"document": {"identity": {"name": name, "purpose": purpose}}}


def test_team_text_reads_the_workspace_bots_in_creation_order() -> None:
    store = Store(
        [
            ("b2", IDS["ops"], "w", "2"),
            ("b1", IDS["chief"], "w", "1"),
            ("b3", IDS["desk"], "other", "0"),
        ]
    )
    profiles = Profiles({IDS["ops"]: ("Ops", "Runs."), IDS["chief"]: ("Chief", "Leads.")})
    text = team_text(store, profiles, "w", "b2")  # type: ignore[arg-type]
    assert text.split("\n")[2:-1] == [
        "- owner/chief: Chief. Leads.",
        "- owner/ops: Ops (you). Runs.",
    ]


def test_the_first_created_bot_claims_a_seat_by_name() -> None:
    store = Store(
        [
            ("b2", "p2", "w", "1"),
            ("b3", "p3", "w", "2"),
            ("b1", "p1", "w", "3"),
        ]
    )
    profiles = Profiles(
        {"p2": ("Research", "Finds."), "p3": ("research", "Second."), "p1": ("RESEARCH", "Third.")}
    )
    text = team_text(store, profiles, "w", "none")  # type: ignore[arg-type]
    assert text.split("\n")[2:-1] == ["- owner/research: Research. Finds."]


def test_an_unreadable_profile_leaves_the_block_out(caplog: Any) -> None:
    store = Store([("b1", IDS["chief"], "w", "1")])
    with caplog.at_level(logging.WARNING, logger=bot_team.__name__):
        assert team_text(store, Profiles({}, broken=True), "w", "b1") == ""  # type: ignore[arg-type]
    assert "Bot team block skipped: ProfileError" in caplog.text


class GuardedProfiles:
    def get(self, profile_id: str) -> dict[str, Any]:
        raise ProtectionError()


def test_a_protection_error_leaves_the_block_out(caplog: Any) -> None:
    store = Store([("b1", IDS["chief"], "w", "1")])
    with caplog.at_level(logging.WARNING, logger=bot_team.__name__):
        assert team_text(store, GuardedProfiles(), "w", "b1") == ""  # type: ignore[arg-type]
    assert "Bot team block skipped: ProtectionError" in caplog.text


def test_a_full_team_stays_under_max_team_chars() -> None:
    bots = [(f"b{i}", pid, "N" * 60, "p" * 300) for i, (_s, _n, pid) in enumerate(SEATS)]
    text = block(bots, "b0")
    assert text.count("- owner/") == 7
    assert len(text) <= MAX_TEAM_CHARS


def test_append_team() -> None:
    assert append_team("rules", "") == "rules"
    assert append_team("rules", "<team>\n</team>") == "rules\n\n<team>\n</team>"
