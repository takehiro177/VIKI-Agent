"""The team block VIKI Agent adds to every Bot session's system prompt.

One line per default-team seat that a Bot of the vault fills, in seat order. The seat table
copies `TEAM` in `frontend/src/components/Bots/team.ts`, and `roster` ports `teamRoster`.
"""

from __future__ import annotations

import logging
import sqlite3
from collections.abc import Sequence
from datetime import UTC, datetime, timedelta

from viki_agent.profiles.service import ProfileError, ProfileService
from viki_agent.protection import ProtectionError
from viki_agent.storage import SessionStore, StateError

log = logging.getLogger(__name__)

# (seat, name, profile_id), in seat order.
SEATS: tuple[tuple[str, str, str], ...] = (
    ("chief", "Chief", "6a0d02f9-f8dc-4034-941d-03cedde6c839"),
    ("ops", "Ops", "e7b63f13-9eb1-4b0d-8df6-cc08d3be33a1"),
    ("research", "Research", "b0c7ec1e-85a0-4c20-97f3-e79509370f20"),
    ("writer", "Writer", "61a1448b-613a-4880-92f7-ec0dd6604bf9"),
    ("engineer", "Engineer", "3f1c9a6e-5b2d-4e8f-9a07-c41d2b6e8f53"),
    ("desk", "Desk", "b9f8d2d5-0670-4212-a744-f4180c3a36fe"),
    ("verifier", "Verifier", "9b0e32bf-2d57-46d8-86ce-799a81ecb248"),
)
TEAM_HEADER = (
    "Your team in this vault, from VIKI Agent. Give work to a seat with the tag owner/<seat>."
)
MAX_TEAM_CHARS = 2400
NAME_LIMIT = 60
PURPOSE_LIMIT = 200


def _line(text: str, limit: int) -> str:
    one = " ".join(text.split()).replace("<", "‹").replace(">", "›")
    return one if len(one) <= limit else one[: limit - 1] + "…"


def _named(key: str, seat: str) -> bool:
    """Whether a trimmed, lowercase name is the seat's own. The Verifier was once the Checker."""
    return key == seat or (seat == "verifier" and key == "checker")


def takes_seat(profile_id: str, name: str) -> bool:
    """Whether the window would fill a seat from this profile (`seatProfile` in `seatBots.ts`): by
    its fixed id, or by its name as `seatOf` matches it. JavaScript's `trim` also drops U+FEFF,
    which `strip` keeps."""
    key = name.replace("\ufeff", " ").strip().lower()
    return any(profile_id == fixed or _named(key, seat) for seat, _name, fixed in SEATS)


def roster(bots: Sequence[tuple[str, str, str]]) -> dict[str, tuple[str, str, str]]:
    """Seat to `(bot_id, profile_id, name)`: a fixed profile id claims first, then the name."""
    claimed: dict[str, tuple[str, str, str]] = {}
    for by_id in (True, False):
        for seat, _name, seat_profile in SEATS:
            if seat in claimed:
                continue
            for bot in bots:
                if bot in claimed.values():
                    continue
                if (bot[1] == seat_profile) if by_id else _named(bot[2].strip().lower(), seat):
                    claimed[seat] = bot
                    break
    return claimed


def block(bots: Sequence[tuple[str, str, str, str]], own_bot_id: str) -> str:
    """The team block over `(bot_id, profile_id, name, purpose)`, or `""` with no seat filled."""
    seats = roster([bot[:3] for bot in bots])
    purposes = {bot[0]: bot[3] for bot in bots}
    lines = []
    for seat, seat_name, _profile in SEATS:
        if seat not in seats:
            continue
        bot_id, _profile_id, name = seats[seat]
        you = " (you)" if bot_id == own_bot_id else ""
        lines.append(
            f"- owner/{seat}: {_line(name, NAME_LIMIT) or seat_name}{you}. "
            f"{_line(purposes[bot_id], PURPOSE_LIMIT)}"
        )
    if not lines:
        return ""
    return "\n".join([TEAM_HEADER, "<team>", *lines, "</team>"])


def team_text(
    store: SessionStore, profiles: ProfileService, workspace_id: str, own_bot_id: str
) -> str:
    """The block for a workspace's Bots; `""` when they cannot be read."""
    try:
        with store._connection() as connection:
            rows = connection.execute(
                "SELECT bot_id,profile_id FROM bots WHERE workspace_id=? "
                "ORDER BY created_at,bot_id",
                (workspace_id,),
            ).fetchall()
        bots = []
        for bot_id, profile_id in rows:
            identity = profiles.get(profile_id)["document"]["identity"]
            bots.append((bot_id, profile_id, identity["name"], identity["purpose"]))
    except (ProfileError, ProtectionError, StateError, sqlite3.Error) as error:
        log.warning("Bot team block skipped: %s", type(error).__name__)
        return ""
    text = block(bots, own_bot_id)
    ops = roster([bot[:3] for bot in bots]).get("ops")
    if ops and ops[0] == own_bot_id:
        text += weekly_feedback(store, workspace_id, datetime.now(UTC))
    return text


def weekly_feedback(store: SessionStore, workspace_id: str, now: datetime) -> str:
    """Supply counts to the existing Ops review without turning failures into memory."""
    from viki_agent.automation.routines import stamp
    from viki_agent.messaging.card_proof import reason_counts

    try:
        with store._connection() as db:
            rows = reason_counts(db, workspace_id, stamp(now - timedelta(days=7)))
    except sqlite3.Error, StateError:
        return ""
    if not rows:
        return ""
    lines = [
        "During the weekly review only, use these seven-day send-back counts as data. "
        "For each cause seen at least three times, check for an existing prevention card. "
        "If missing, open one Engineer card for a regression check. Include the project "
        "when known. Do not edit memory or approve lessons."
    ]
    for row in rows[:20]:
        project = _line(row["project"], 64) or "vault"
        lines.append(f"- {project} / {row['seat']} / {row['reason']} / {row['count']}")
    return "\n\n" + "\n".join(lines)


def append_team(prompt: str, team: str) -> str:
    return f"{prompt}\n\n{team}" if team else prompt
