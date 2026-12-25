"""Claim task, check and send-back (fix) runs: the window's claim of a fresh session before it
starts a Kanban card's task thread (`claim_task`, the card's Start) or a check or fix task thread
(`claim_run`, the Verifier launcher).

`claim_run` is `card_runs.bind_run`'s sibling for the two kinds `bind_run` refuses: a window
claims a brand-new session id for the Verifier Bot (a check) or the review seat's Bot (a fix)
*before* that session's task thread exists, so the card's row is live the instant the launch is
decided and a second launcher, window or reload sees it at once (`card_runs_live`). `MAX_FIXES`
caps the number of send-backs one card ever gets, across every review key: the window client
also refuses a Bot row whose `fixes` already reads at the cap, but that read can be stale, so the
cap is enforced here too. `claim_run` runs inside the caller's `store._connection(write=True)`
(storage.py: a fresh connection with `BEGIN IMMEDIATE`, committed on exit), which serializes the
fix-row count and the insert against every other write on the store, so two claims racing each
other cannot both beat the cap. The schema's two partial unique indexes
(`persistence.bot_schemas.CARD_RUN_INDEXES`) are the backstop for a race this function's own
pre-checks cannot see (a second process writing between this transaction's reads and its insert):
a `sqlite3.IntegrityError` either index raises is mapped to the same `CardRunError` code the
matching pre-check would have raised, never left to escape as a raw exception.
"""

from __future__ import annotations

import hashlib
import re
import sqlite3
import uuid
from typing import Literal

from viki_agent.automation.card_body import check_context, parse_card_body, review_handoff_key
from viki_agent.automation.kanban import card_key
from viki_agent.messaging import bot_episodes, bot_team
from viki_agent.messaging.bot_taint import join_sources
from viki_agent.messaging.card_runs import (
    _INSERT,
    AUTHOR_SQL,
    LATEST_WORK_SQL,
    MAX_FIXES,
    CardRunError,
    card_ref,
    claim_predicate,
    latest_stopped,
    prune,
    resume_card,
    routine_holds,
)
from viki_agent.profiles.service import ProfileError, _decode
from viki_agent.profiles.service import _id as profile_id
from viki_agent.storage import SessionStore
from viki_agent.vaults.vault import VaultError, VaultService

_REVIEW_KEY = re.compile(r"[0-9a-f]{64}")

# The exact `sqlite3.IntegrityError` text SQLite raises for each partial unique index on
# `card_runs` (`persistence.bot_schemas.CARD_RUN_INDEXES`): the message names the index's columns,
# never the index itself, so it is matched verbatim rather than parsed. Verified against the real
# schema (step 45) rather than assumed.
_LIVE_CONFLICT = "UNIQUE constraint failed: card_runs.workspace_id, card_runs.card_key"
_REVIEW_CONFLICT = (
    "UNIQUE constraint failed: card_runs.workspace_id, card_runs.card_key, "
    "card_runs.kind, card_runs.review_key"
)


def _id(value: object) -> str:
    """A 36-character canonical uuid, or `CardRunError("invalid_input")`."""
    try:
        return profile_id(value)
    except ProfileError:
        raise CardRunError("invalid_input") from None


def _review_key(value: object) -> str:
    """64 lowercase hex characters, or `CardRunError("invalid_input")`."""
    if not isinstance(value, str) or _REVIEW_KEY.fullmatch(value) is None:
        raise CardRunError("invalid_input")
    return value


def _live_holder(connection: sqlite3.Connection, workspace_id: str, key: str) -> sqlite3.Row | None:
    return connection.execute(
        "SELECT run_id FROM card_runs WHERE workspace_id=? AND card_key=? AND state='live'",
        (workspace_id, key),
    ).fetchone()


def _review_row(
    connection: sqlite3.Connection, workspace_id: str, key: str, kind: str, review_key: str | None
) -> sqlite3.Row | None:
    return connection.execute(
        "SELECT run_id,state,bot_id,session_id,started_at,proof_key,verdict,"
        "NOT EXISTS(SELECT 1 FROM bots WHERE bot_id=card_runs.bot_id) AS removed FROM card_runs "
        "WHERE workspace_id=? AND card_key=? AND kind=? AND review_key=? AND interrupted IS NULL",
        (workspace_id, key, kind, review_key),
    ).fetchone()


def unanswered_check(
    store: SessionStore, reader: VaultService, bot_id: str, ref: object, review_key: object
) -> str | None:
    """Read the card outside the write transaction, only for a removed Verifier's run.

    Return its id so a concurrent replacement cannot be replaced in turn.
    """
    ref, review = card_ref(ref), _review_key(review_key)
    with store._connection() as connection:
        connection.row_factory = sqlite3.Row
        bot = connection.execute(
            "SELECT workspace_id FROM bots WHERE bot_id=?", (bot_id,)
        ).fetchone()
        if bot is None:
            return None
        workspace = bot["workspace_id"]
        old = _review_row(connection, workspace, card_key(workspace, ref), "check", review)
        if old is None or old["state"] != "ended" or not old["removed"]:
            return None
    try:
        note = reader.read(workspace, ref)
    except VaultError:
        return None
    if (
        note.display_metadata is None
        or note.display_metadata.status != "review"
        or review_handoff_key(note.source) != review
        or parse_card_body(note.source).verdict is not None
    ):
        return None
    return old["run_id"]


def _verifier(connection: sqlite3.Connection, workspace_id: str) -> str | None:
    """The same seat as the window, over the roster at claim time."""
    rows = connection.execute(
        "SELECT b.bot_id,r.* FROM bots b JOIN profiles p ON p.profile_id=b.profile_id "
        "JOIN profile_revisions r ON r.profile_id=p.profile_id AND r.revision=p.current_revision "
        "WHERE b.workspace_id=? ORDER BY b.created_at,b.bot_id",
        (workspace_id,),
    )
    team = bot_team.roster(
        [(row["bot_id"], row["profile_id"], _decode(dict(row))["identity"]["name"]) for row in rows]
    )
    return team["verifier"][0] if "verifier" in team else None


def _inherit_taint(
    connection: sqlite3.Connection, workspace_id: str, bot_id: str, session_id: str, now: str
) -> None:
    """Join the freshly claimed `session_id` into vault `workspace_id`'s own taint: read every
    `bot_session_taint` row of that vault and return with no write when there are none. Otherwise
    insert a fresh row for `session_id` holding every source found, or merge those sources into
    `session_id`'s own existing row (a replay, claimed again after the vault's taint grew since
    the first claim). The inherited mark guards writes even if the run stays eligible for
    learning (`bot_episodes`). A failure must abort the whole claim to avoid saving a card run
    whose session this call could not taint."""
    rows = connection.execute(
        "SELECT sources FROM bot_session_taint WHERE workspace_id=?", (workspace_id,)
    ).fetchall()
    if not rows:
        return
    parts = {part for (sources,) in rows for part in sources.split(",")}
    existing = connection.execute(
        "SELECT sources FROM bot_session_taint WHERE session_id=?", (session_id,)
    ).fetchone()
    if existing is None:
        connection.execute(
            "INSERT INTO bot_session_taint VALUES (?,?,?,?,?,1)",
            (session_id, workspace_id, bot_id, join_sources(parts), now),
        )
    else:
        # A replay adds sources but can never erase a direct web or MCP read.
        merged = join_sources({*str(existing[0]).split(","), *parts})
        connection.execute(
            "UPDATE bot_session_taint SET sources=? WHERE session_id=?",
            (merged, session_id),
        )


def _ungranted(connection: sqlite3.Connection, workspace_id: str, key: str) -> bool:
    """Whether the card has a Bot copy (`worktree_cards`, bound or released; a settled `former`
    one is history) whose folder is not a registered `code` workspace with policy `ordinary`
    (removed or made untrusted since): its spawn would refuse, so the claim refuses first."""
    return (
        connection.execute(
            "SELECT 1 FROM worktree_cards l JOIN bot_code_copies c ON c.worktree_id=l.worktree_id "
            "WHERE l.vault_id=? AND l.card_key=? AND c.state<>'former' "
            "AND NOT EXISTS (SELECT 1 FROM workspaces w WHERE w.workspace_id=c.workspace_id "
            "AND w.kind='code' AND w.policy='ordinary')",
            (workspace_id, key),
        ).fetchone()
        is not None
    )


def claim_task(
    connection: sqlite3.Connection,
    *,
    bot_id: str,
    session_id: str,
    ref: object,
    now: str,
    reader: VaultService | None = None,
    automatic: bool = False,
    require_predicate: bool = False,
) -> tuple[str, bool]:
    """Claim a fresh session for the task run of the card at `ref`, before that session's task
    thread starts (a code card's Start): the run id, and whether this call replayed an
    already-claimed session. The rules, refusals, taint and prune are `claim_run`'s, without a
    review key, the fix cap or the folder check (Start checks the card's project first)."""
    return _claim(
        connection,
        bot_id=bot_id,
        session_id=session_id,
        ref=ref,
        kind="task",
        review_key=None,
        now=now,
        reader=reader,
        automatic=automatic,
        require_predicate=require_predicate,
    )


def claim_run(
    connection: sqlite3.Connection,
    *,
    bot_id: str,
    session_id: str,
    ref: object,
    kind: Literal["check", "fix"],
    review_key: object,
    now: str,
    reader: VaultService | None = None,
    automatic: bool = False,
    replace_run: str | None = None,
) -> tuple[str, bool]:
    """Claim a fresh session id for a check or a fix run against the card at `ref`, before that
    session's task thread starts: the run id, and whether this call replayed an already-claimed
    session. Raises `CardRunError`: `invalid_input` (bad shape; a bad `ref` or `review_key`; a
    `session_id` that `session_profile_bindings` already binds to a real session; a `card_runs`
    row already holds `session_id` for a different card, kind or review key; for a fix, no
    *ended* check row holds `review_key` yet on this card), `not_found` (no such Bot), `main_chat`
    (`session_id` is some Bot's reserved main-chat id, this claim's Bot or any other's - a main
    chat's id exists in `bots.chat_session_id` from that Bot's creation, before
    `session_profile_bindings` ever gets a row for it, so the fresh-session check alone would miss
    one that has never been prepared), `ungranted` (the card has a bound or released Bot copy whose
    folder is not a registered `code` workspace with policy `ordinary`), `card_held` (another live
    run already holds the card), `checked` (a check or fix already holds this exact review key on
    this card), `capped` (`MAX_FIXES` fix rows already sit on the card). A replay - the same
    Bot, session, card, kind and review key as an existing row - returns that row's id, whatever its
    state; a session is never inserted twice (`card_runs.session_id` is globally unique).

    Only the current Verifier may take over an unanswered check of a removed Bot.
    `replace_run` names the run that `unanswered_check` verified before this transaction.

    There is no separate `workspace_id` parameter: the Bot's own workspace is the card's. Passing
    a Bot of the wrong vault does not cross into another vault's card; it only ever computes a
    `card_key` scoped to its own (wrong) vault, so it either finds nothing there or collides with
    that vault's own unrelated run, never the caller's intended card.

    The claimed session also inherits the vault's own taint (`bot_taint`), committed atomically
    with the claim: the run reads a card any tainted session of the vault may have written, so it
    starts tainted itself from before its task thread can make a single tool call.
    """
    if kind not in ("check", "fix"):
        raise CardRunError("invalid_input")
    return _claim(
        connection,
        bot_id=bot_id,
        session_id=session_id,
        ref=ref,
        kind=kind,
        review_key=_review_key(review_key),
        now=now,
        reader=reader,
        automatic=automatic,
        replace_run=replace_run,
    )


def _claim(
    connection: sqlite3.Connection,
    *,
    bot_id: str,
    session_id: str,
    ref: object,
    kind: Literal["task", "check", "fix"],
    review_key: str | None,
    now: str,
    reader: VaultService | None = None,
    automatic: bool = False,
    require_predicate: bool = False,
    replace_run: str | None = None,
) -> tuple[str, bool]:
    connection.row_factory = sqlite3.Row
    ref = card_ref(ref)
    bot_id = _id(bot_id)

    bot = connection.execute("SELECT workspace_id FROM bots WHERE bot_id=?", (bot_id,)).fetchone()
    if bot is None:
        raise CardRunError("not_found")
    workspace_id = bot["workspace_id"]
    key = card_key(workspace_id, ref)

    session_id = _id(session_id)
    if connection.execute("SELECT 1 FROM bots WHERE chat_session_id=?", (session_id,)).fetchone():
        raise CardRunError("main_chat")
    if connection.execute(
        "SELECT 1 FROM session_profile_bindings WHERE session_id=?", (session_id,)
    ).fetchone():
        raise CardRunError("invalid_input")

    existing = connection.execute(
        "SELECT run_id,bot_id,card_key,kind,review_key FROM card_runs WHERE session_id=?",
        (session_id,),
    ).fetchone()
    if existing is not None:
        if (
            existing["bot_id"] == bot_id
            and existing["card_key"] == key
            and existing["kind"] == kind
            and existing["review_key"] == review_key
        ):
            _inherit_taint(connection, workspace_id, bot_id, session_id, now)
            return existing["run_id"], True
        raise CardRunError("invalid_input")

    if kind != "task" and _ungranted(connection, workspace_id, key):
        raise CardRunError("ungranted")
    if _live_holder(connection, workspace_id, key) is not None or routine_holds(
        connection, workspace_id, key
    ):
        raise CardRunError("card_held")

    if automatic and latest_stopped(connection, workspace_id, key):
        raise CardRunError("owner_stopped")

    if kind == "check":
        old = _review_row(connection, workspace_id, key, "check", review_key)
        if old is not None:
            if (
                old["run_id"] != replace_run
                or old["state"] != "ended"
                or old["verdict"] == "PROVEN"
                or not old["removed"]
                or _review_row(connection, workspace_id, key, "fix", review_key) is not None
                or bot_episodes.owner_stopped(
                    connection, old["bot_id"], {old["session_id"]: old["started_at"]}
                )
                or _verifier(connection, workspace_id) != bot_id
            ):
                raise CardRunError("checked")
            # Each check needs its own non-null key. Keep the run, session, Bot and timestamps
            # under a key tied to this attempt, and transfer the handoff key atomically.
            archived = hashlib.sha256(
                f"retired-check\0{review_key}\0{replace_run}".encode()
            ).hexdigest()
            connection.execute(
                "UPDATE card_runs SET review_key=? WHERE run_id=?", (archived, replace_run)
            )
        elif replace_run is not None:
            raise CardRunError("checked")
        if connection.execute(
            "SELECT 1 FROM card_runs WHERE workspace_id=? AND card_key=? AND bot_id=? "
            "AND (kind IN ('task','fix') OR (kind IN ('thread','routine') "
            "AND proof_key IS NOT NULL)) LIMIT 1",
            (workspace_id, key, bot_id),
        ).fetchone():
            raise CardRunError("self_check")
    elif kind == "fix":
        check_row = _review_row(connection, workspace_id, key, "check", review_key)
        if check_row is None or check_row["state"] != "ended":
            raise CardRunError("invalid_input")
        if _review_row(connection, workspace_id, key, "fix", review_key) is not None:
            raise CardRunError("checked")
        if check_row["proof_key"]:
            # A protocol-three repair belongs to the latest author and to the
            # newest failed check. A stale window cannot displace a proven result.
            rejected = connection.execute(
                f"SELECT r.run_id FROM card_runs r WHERE r.run_id=? AND {LATEST_WORK_SQL}",
                (check_row["run_id"],),
            ).fetchone()
            author = connection.execute(
                "SELECT a.bot_id FROM card_runs a WHERE a.workspace_id=? AND a.card_key=? "
                f"AND {AUTHOR_SQL} AND a.rowid < (SELECT rowid FROM card_runs WHERE run_id=?) "
                "ORDER BY a.rowid DESC LIMIT 1",
                (workspace_id, key, check_row["run_id"]),
            ).fetchone()
            if (
                check_row["verdict"] != "NOT PROVEN"
                or not rejected
                or not author
                or author[0] != bot_id
            ):
                raise CardRunError("invalid_input")
        # Name the workspace and the partial index's own condition, so this searches
        # the covering index `card_runs_review` instead of scanning the whole table.
        (fixes,) = connection.execute(
            "SELECT count(*) FROM card_runs WHERE workspace_id=? AND card_key=? AND kind='fix' "
            "AND review_key IS NOT NULL AND interrupted IS NULL",
            (workspace_id, key),
        ).fetchone()
        if fixes >= MAX_FIXES:
            raise CardRunError("capped")

    run_id = str(uuid.uuid4())
    try:
        connection.execute(
            _INSERT,
            (
                run_id,
                workspace_id,
                bot_id,
                session_id,
                None,
                key,
                ref,
                kind,
                review_key,
                "live",
                now,
                None,
                claim_predicate(
                    connection,
                    workspace_id,
                    ref,
                    key,
                    reader,
                    task=kind == "task",
                    require=require_predicate,
                ),
            ),
        )
    except sqlite3.IntegrityError as error:
        message = str(error)
        if message == _REVIEW_CONFLICT:
            raise CardRunError("checked") from None
        if message == _LIVE_CONFLICT:
            raise CardRunError("card_held") from None
        raise
    if kind == "task" and not automatic:
        resume_card(connection, workspace_id, key)
    if kind == "check" and reader is not None:
        try:
            note = reader.read(workspace_id, ref)
        except VaultError:
            pass  # an unavailable card cannot yield a passing verdict
        else:
            if note.display_metadata and note.display_metadata.status == "review":
                connection.execute(
                    "UPDATE card_runs SET check_context=? WHERE run_id=?",
                    (check_context(note.source, claiming=True), run_id),
                )
    prune(connection, workspace_id)
    _inherit_taint(connection, workspace_id, bot_id, session_id, now)
    return run_id, False
