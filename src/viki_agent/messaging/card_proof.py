"""Capture a check while the card is still fenced. Persist codes and identifiers only."""

from __future__ import annotations

import logging
import sqlite3
from collections.abc import Callable
from typing import Any

from viki_agent.automation.card_body import (
    check_context,
    evidence_complete,
    newest_handoff,
    parse_card_body,
    project_tags,
    proof_key,
    proof_reasons,
)
from viki_agent.automation.kanban import card_key, names_project
from viki_agent.automation.routines import parse_stamp
from viki_agent.messaging.bot_team import SEATS
from viki_agent.messaging.card_runs import (
    AUTHOR_SQL,
    BASE_UNPROVEN,
    LATEST_WORK_SQL,
    PROOF_WORK_SQL,
)
from viki_agent.storage import SessionStore
from viki_agent.vaults.vault import VaultService

log = logging.getLogger(__name__)

# The check stays live throughout the file and git reads. No store write lock is held
# while waiting on the filesystem, a new SQLite connection or a child process.
_CHECK = (
    "SELECT r.*, EXISTS(SELECT 1 FROM session_profile_bindings s "
    "JOIN session_bot_memory m ON m.session_id=s.session_id "
    "JOIN bots b ON b.bot_id=m.bot_id AND b.profile_id=s.profile_id "
    "WHERE s.session_id=r.session_id AND m.bot_id=r.bot_id AND b.workspace_id=r.workspace_id "
    "AND s.workspace_id=r.workspace_id AND s.runtime='claude') AS own_session, "
    "(SELECT l.worktree_id FROM worktree_cards l JOIN bot_code_copies c "
    "ON c.worktree_id=l.worktree_id WHERE l.vault_id=r.workspace_id "
    "AND l.card_key=r.card_key AND c.state='bound') AS bound_copy, "
    "(SELECT slug FROM projects WHERE workspace_id=r.landing_project) AS check_slug "
    "FROM card_runs r WHERE r.run_id=? AND r.kind='check' AND r.state='live'"
)


def inspect_check(
    store: SessionStore,
    reader: VaultService,
    check_head: Callable[[str, str], str | None] | None,
    run_id: str,
    successful_tool: bool,
) -> tuple[str, ...]:
    """Read only the session's own claimed card. Empty reasons mean PROVEN."""
    try:
        with store._connection() as db:
            db.row_factory = sqlite3.Row
            row = db.execute(_CHECK, (run_id,)).fetchone()
        if row is None or not row["own_session"] or not successful_tool:
            return ("other",)
        vault_id, ref = row["workspace_id"], row["ref"]
        note, modified = reader.read_stamped(vault_id, ref)
        if modified < parse_stamp(row["started_at"]).timestamp():
            return ("other",)
        if not row["proof_key"]:
            return ("no_predicate",)
        if proof_key(note.source) != row["proof_key"]:
            return ("predicate_changed",)
        display = note.display_metadata
        if display is None or display.frontmatter_state != "ready":
            return ("other",)
        projects = tuple(tag for tag in display.tags or () if names_project(tag))
        if (projects or row["bound_copy"] or row["check_worktree_id"] or row["head_oid"]) and (
            not row["check_slug"]
            or projects != ("project/" + row["check_slug"],)
            or not row["bound_copy"]
            or row["bound_copy"] != row["check_worktree_id"]
            or not row["head_oid"]
            or not row["base_oid"]
            or check_head is None
            or check_head(vault_id, ref) != row["head_oid"]
        ):
            return ("head_changed",)
        facts = parse_card_body(note.source)
        reasons = proof_reasons(note.source, facts.total or 0)
        completed = reasons == () and not row["bound_copy"]
        if (
            reasons is None
            or facts.verdict != ("NOT PROVEN" if reasons else "PROVEN")
            or display.status != ("done" if completed else "review")
            or not row["check_context"]
            or check_context(note.source, completed=completed) != row["check_context"]
        ):
            return ("other",)
        if not reasons and not evidence_complete(note.source):
            return ("no_evidence",)
        return reasons
    except Exception as error:
        log.warning("Card proof unavailable: %s", type(error).__name__)
        return ("other",)


def _ledger(db: sqlite3.Connection, run_id: str, reasons: tuple[str, ...], now: str) -> None:
    if not reasons:
        return
    row = db.execute(
        "SELECT r.workspace_id,p.slug, (SELECT b.profile_id FROM card_runs a "
        "LEFT JOIN bots b ON b.bot_id=a.bot_id AND b.workspace_id=a.workspace_id "
        "WHERE a.workspace_id=r.workspace_id AND a.card_key=r.card_key "
        f"AND {AUTHOR_SQL} "
        "AND a.rowid<r.rowid ORDER BY a.rowid DESC LIMIT 1) "
        "FROM card_runs r LEFT JOIN worktrees t ON t.worktree_id=r.check_worktree_id "
        "LEFT JOIN projects p ON p.workspace_id=t.workspace_id WHERE r.run_id=?",
        (run_id,),
    ).fetchone()
    if row is None:
        return
    workspace_id, project, profile_id = row
    seat = next((seat for seat, _, profile in SEATS if profile == profile_id), "other")
    db.executemany(
        "INSERT INTO card_send_backs VALUES (?,?,?,?,?,?) "
        "ON CONFLICT(workspace_id,run_id,reason) DO NOTHING",
        [(workspace_id, run_id, project or "", seat, reason, now) for reason in reasons],
    )


def record(connection: sqlite3.Connection, run_id: str, reasons: tuple[str, ...], now: str) -> None:
    """Commit together with the end of the run. A reopened session cannot replace its verdict."""
    if connection.execute(
        "UPDATE card_runs SET verdict=?,reasons=? "
        "WHERE run_id=? AND kind='check' AND state='ended' AND verdict IS NULL",
        ("NOT PROVEN" if reasons else "PROVEN", ",".join(reasons) or None, run_id),
    ).rowcount:
        _ledger(connection, run_id, reasons, now)


def send_back(connection: sqlite3.Connection, run_id: str, reason: str, now: str) -> bool:
    """A failed landing sends only the newest, still proven check back, once."""
    updated = connection.execute(
        "UPDATE card_runs AS r SET verdict='NOT PROVEN',reasons=? "
        "WHERE run_id=? AND kind='check' AND state='ended' AND verdict='PROVEN' "
        f"AND {LATEST_WORK_SQL}",
        (reason, run_id),
    ).rowcount
    if updated:
        _ledger(connection, run_id, (reason,), now)
    return bool(updated)


def reason_counts(
    connection: sqlite3.Connection, workspace_id: str, since: str
) -> list[dict[str, Any]]:
    """Weekly Ops input, counting each reason at most once per check."""
    rows = connection.execute(
        "SELECT project,seat,reason,count(*) FROM card_send_backs "
        "WHERE workspace_id=? AND recorded_at>=? GROUP BY project,seat,reason "
        "ORDER BY count(*) DESC,project,seat,reason",
        (workspace_id, since),
    )
    return [
        {"project": project, "seat": seat, "reason": reason, "count": count}
        for project, seat, reason, count in rows
    ]


def verdict_for(
    connection: sqlite3.Connection,
    workspace_id: str,
    ref: str,
    source: str,
    *,
    require_merge: bool = False,
) -> str | None:
    """Share one proof read between Decisions and waits. Never infer a verdict from the note."""
    row = connection.execute(
        "SELECT r.verdict,r.proof_key,r.head_oid,r.landing,r.state,"
        "EXISTS(SELECT 1 FROM bots b WHERE b.bot_id=r.bot_id AND b.workspace_id=r.workspace_id),"
        "r.check_context,r.landing_pr,r.landing_detail,"
        "(SELECT slug FROM projects WHERE workspace_id=r.landing_project) "
        "FROM card_runs r WHERE workspace_id=? AND card_key=? "
        f"AND r.interrupted IS NULL AND {PROOF_WORK_SQL} AND {LATEST_WORK_SQL} LIMIT 1",
        (workspace_id, card_key(workspace_id, ref)),
    ).fetchone()
    if not row:
        return None
    verdict, key, head, landing, state, exists, context, number, detail, slug = row
    if not exists or state != "ended" or not key or key != proof_key(source):
        return None
    if verdict != "PROVEN":
        return verdict
    if landing == "merged_other":
        return None  # the base holds a commit nobody proved
    if not context:
        return None
    if head:
        if not slug or project_tags(source) != ("project/" + slug,):
            return None
        if require_merge and (landing != "merged" or detail == BASE_UNPROVEN):
            return None
        if check_context(source) != context and not (
            landing == "merged" and number and check_context(source, merged=number) == context
        ):
            return None
    elif (
        newest_handoff(source) != ("verifier", "done")
        or check_context(source, completed=True) != context
    ):
        return None
    return verdict


def proven(connection: sqlite3.Connection, workspace_id: str, ref: str, source: str) -> bool:
    """Code waits for a confirmed merge. Plain work keeps its exact completion line."""
    return verdict_for(connection, workspace_id, ref, source, require_merge=True) == "PROVEN"
