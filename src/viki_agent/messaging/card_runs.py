"""Card runs: one row per thread, task, routine, check or fix run bound to a Kanban card.

Pure functions over an already-open connection, in `automation.routines`'s style: the caller
owns the transaction (`storage.SessionStore._connection(write=True)`) and commits it; nothing
here calls `commit()`. No prompt or reply text is kept, only identifiers, kinds, review keys,
timestamps, proof hashes, verdicts and reason codes.
`rows_for_bot` also reads `bot_episodes` (`owner_stopped`) to mark a run its owner stopped.
The schema (step 45,
`persistence.bot_schemas.CARD_RUN_SCHEMAS`) carries the hard invariants as two partial unique
indexes: one live run per card, one check and one fix per review key. `bind_run` and
`bind_routine` pre-check both before writing, so neither ever surfaces to a caller as a raw
`sqlite3.IntegrityError`; `messaging.card_claims.claim_run` (check and fix runs) reuses
`CardRunError`, `card_ref` and `prune` from here. Every read or count here names the workspace
(`CARD_RUN_INDEXES`'s three indexes are all workspace- or Bot-scoped), so the Bots list's
per-call cost does not grow with every vault's rows.
"""

from __future__ import annotations

import sqlite3
import uuid
from collections.abc import Mapping
from pathlib import PurePosixPath
from typing import Any

from viki_agent.automation.card_body import proof_key
from viki_agent.automation.kanban import KANBAN_FOLDER, MAX_KANBAN_NOTES, card_key
from viki_agent.automation.routines import RoutineError, card_nameable, frozen_revision
from viki_agent.messaging import bot_episodes
from viki_agent.profiles.service import ProfileError
from viki_agent.profiles.service import _id as profile_id
from viki_agent.vaults.vault import NOTE_SUFFIXES, VaultError, VaultService

# The workspace target excludes no rows from the count. Live runs and the history needed for
# proof, card starts, landing holds and Bot copies may hold it above the target (`prune`).
MAX_CARD_RUNS = 256
MAX_FIXES = 2  # fix runs on one card across every review key
MAX_CARD_STARTS = 8  # task runs one card may have for an automatic keyed start (`auto_budget`)
MAX_BOT_ROWS = 16  # newest cards in one Bot's `rows_for_bot`; a card of its `kanban` is extra
# The project must remain held across restart, history pruning and Bot removal
# until a potentially irreversible merge and its post-merge proof are reconciled.
LANDING_HOLDS_SQL = "('merging','queued','postcheck','trunk_red','reverting')"
# Only an assigned routine or thread can supersede proof after its turn.
# A live run, including a discussion, always has priority until it settles.
PROOF_WORK_SQL = "(r.kind IN ('task','check','fix') OR r.proof_key IS NOT NULL)"
# A task can write its review Handoff immediately before a restart. It still
# owns the work a subsequent Verifier checks. An interrupted fix is retried.
AUTHOR_SQL = """(a.kind='task' OR (a.interrupted IS NULL AND
    (a.kind='fix' OR (a.kind IN ('thread','routine') AND a.proof_key IS NOT NULL))))
    AND coalesce(a.auto_kind,'') NOT IN ('chief','ops')"""
LATEST_WORK_SQL = f"""NOT EXISTS(
    SELECT 1 FROM card_runs n WHERE n.workspace_id=r.workspace_id AND n.card_key=r.card_key
    AND (n.state='live' OR ((n.rowid>r.rowid OR (n.owner_stopped=1 AND n.run_id<>r.run_id))
    AND n.interrupted IS NULL AND {PROOF_WORK_SQL.replace("r.", "n.")})))"""
# A slug can be reused after the project and its checkout are removed.
_REGISTERED_SQL = "EXISTS(SELECT 1 FROM projects p WHERE p.workspace_id=landing_project)"
# The kinds of run the app itself starts on a card; `thread` rows are an owner's own chat.
GUARDED_KINDS = ("task", "check", "fix", "routine")


MAX_CLOSINGS = 2  # messages that ask a merged card's author to close it, at most
# `landing_detail` of a merged check the server will not close any more: the owner does.
CLOSING_ENDED = "closing_ended"
# `landing_detail` of a merged check whose base nobody proved after the merge: automatic work was
# turned off, or the proof command removed, before the result was known. The owner closes it.
BASE_UNPROVEN = "base_unproven"
# `landing_detail` of a `reverted` check whose change other work replaced on the base. Nothing was
# rolled back, but the card is not credited with a base that no longer holds its change.
REPLACED = "replaced"
# The same for a check whose branch's pull request merged without its commit. That branch can open
# no other, so the work moves to a new copy.
BRANCH_MERGED = "branch_merged"
# `landing_detail` of a proven check whose pull request merged, in a clone too shallow to say
# whether that merge has its commit. The owner completes the clone (`git fetch --unshallow`).
SHALLOW_CLONE = "shallow_clone"
# Every `landing` a run can show. The window has a text for each. Any other code a landing ends with
# is stored as `failed`.
LANDING_STATES = (
    # The server moves these on.
    "checking",
    "creating",
    "waiting",
    "merging",
    "queued",
    "postcheck",
    "reverting",
    "sent_back",
    "reverted",
    # The author or the owner closes the card.
    "merged",
    "published",
    # Its pull request merged at a commit the app did not prove. The owner closes the card.
    "merged_other",
    # Held, and tried again on every pass. Most need the owner first.
    "trunk_red",
    "merge_refused",
    "no_checks",
    "forge",
    "github",
    "dependency",
    "private_text",
    "workflows",
    "nothing_to_publish",
    "remote_changed",
    "no_base",
    "no_proof_command",
    "auto_off",
    "auto_held",
    "unguarded",
    "project_held",
    "card_busy",
    "card_changed",
    "failed",
)
# Every `landing_reason`: how a finished landing ended, then why one that holds its project waits.
LANDING_REASONS = (
    BASE_UNPROVEN,
    REPLACED,
    BRANCH_MERGED,
    SHALLOW_CLONE,
    "remote_changed",
    "no_base",
    "base_moved",
    "pr_changed",
    "gh_missing",
    "gh_signed_out",
    "gh_failed",
    "git_failed",
    "auto_held",
    "auto_off",
    "no_proof_command",
    "unguarded",
    "project_held",
    "unknown_workspace",
    "failed",
)
# `reasons` of a removed Bot's check that was PROVEN. It proves nothing now, but a card it closed
# stays closed (`card_dispatch.choose`).
REMOVED_PROOF = "removed_bot"


def completion_id(run_id: str, attempt: int = 1) -> str:
    """The command of one attempt to close this merge, the same after a restart."""
    name = "card-merged" if attempt == 1 else f"card-merged-{attempt}"
    return str(uuid.uuid5(uuid.UUID(run_id), name))


class CardRunError(Exception):
    """`code`: invalid_input | not_found | main_chat | card_line | card_held | checked | capped |
    ungranted | auto_held | auto_unapproved | owner_stopped | self_check | no_predicate |
    predicate_changed | vault_unavailable.
    `card_line` is raised only by `bind_run`; checked, capped and ungranted
    only by `messaging.card_claims.claim_run`, which reuses this class; `auto_held` only by the
    server's `card_run` for a check or fix claim while Decision holds automatic starts."""

    def __init__(self, code: str) -> None:
        self.code = code
        super().__init__(code)


def _id(value: object) -> str:
    """A 36-character canonical uuid, or `CardRunError("invalid_input")`."""
    try:
        return profile_id(value)
    except ProfileError:
        raise CardRunError("invalid_input") from None


def card_ref(ref: object) -> str:
    """`ref` as a Kanban card path: a Markdown note one level under `kanban/`, nameable in a
    run's first message (`card_nameable`: at most 200 code points, no invisible character)."""
    if (
        not isinstance(ref, str)
        or not card_nameable(ref)
        or ref.count("/") != 1
        or ref.split("/")[0] != KANBAN_FOLDER
        or PurePosixPath(ref).suffix.casefold() not in NOTE_SUFFIXES
    ):
        raise CardRunError("invalid_input")
    return ref


def _live_holder(connection: sqlite3.Connection, workspace_id: str, key: str) -> sqlite3.Row | None:
    return connection.execute(
        "SELECT run_id,kind,thread_id FROM card_runs "
        "WHERE workspace_id=? AND card_key=? AND state='live'",
        (workspace_id, key),
    ).fetchone()


def claim_predicate(
    connection: sqlite3.Connection,
    workspace_id: str,
    ref: str,
    key: str,
    reader: VaultService | None,
    *,
    task: bool,
    require: bool = False,
) -> str | None:
    """Only work may freeze a predicate. A retry or fix cannot rewrite the first
    worker's key. A missing key on an old card never counts as a proven claim."""
    row = connection.execute(
        "SELECT proof_key FROM card_runs WHERE workspace_id=? AND card_key=? "
        "AND kind IN ('task','routine','thread') AND proof_key IS NOT NULL ORDER BY rowid LIMIT 1",
        (workspace_id, key),
    ).fetchone()
    if not task or (row and not require):
        return row[0] if row else None
    current = None
    if reader is not None:
        try:
            current = proof_key(reader.read(workspace_id, ref).source)
        except VaultError:
            if require:
                raise CardRunError("vault_unavailable") from None
    if require and current is None:
        raise CardRunError("no_predicate")
    if row and current != row[0]:
        raise CardRunError("predicate_changed")
    return current


def _work_key(
    connection: sqlite3.Connection,
    reader: VaultService | None,
    workspace_id: str,
    ref: str,
    key: str,
    seat: str | None = None,
) -> str | None:
    """Only an existing open assignment can enroll a routine or shared-thread worker.
    A later discussion, relay review or historical PASS cannot create a proof record."""
    if reader is None:
        return None
    try:
        note = reader.read(workspace_id, ref)
    except VaultError:
        return None
    display = note.display_metadata
    if not display or display.status not in ("todo", "working"):
        return None
    if seat is not None and (seat == "verifier" or f"owner/{seat}" not in (display.tags or ())):
        return None
    if connection.execute(
        "SELECT 1 FROM card_runs WHERE workspace_id=? AND card_key=? AND kind='task' LIMIT 1",
        (workspace_id, key),
    ).fetchone():
        return None
    return proof_key(note.source)


_INSERT = (
    "INSERT INTO card_runs(run_id,workspace_id,bot_id,session_id,thread_id,card_key,ref,kind,"
    "review_key,state,started_at,ended_at,proof_key) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)"
)


def routine_holds(
    connection: sqlite3.Connection, workspace_id: str, key: str, *, own_session: str | None = None
) -> bool:
    """A card-bound routine holds its card from claim, before its first turn binds a live row.
    Only the routine itself can bind or reopen against its own reservation."""
    rows = connection.execute(
        "SELECT o.routine_id,o.revision,a.session_id FROM task_attempts a "
        "JOIN routine_occurrences o ON o.occurrence_id=a.origin_id "
        "WHERE a.state<>'done' AND o.kind<>'manual' AND o.request_hash=?",
        (key,),
    )
    for routine_id, revision, session_id in rows:
        if session_id == own_session:
            continue
        try:
            if frozen_revision(connection, routine_id, revision)["workspace_id"] == workspace_id:
                return True
        except RoutineError:
            return True  # the key matches and we cannot rule out this workspace
    return False


def bind_run(
    connection: sqlite3.Connection,
    *,
    bot_id: str,
    session_id: str,
    ref: object,
    kind: str,
    thread_id: str | None,
    now: str,
    reader: VaultService | None = None,
    seat: str | None = None,
) -> tuple[str, bool]:
    """Bind `session_id` (a relay member or a Kanban task thread) to the card at `ref`: the run
    id and whether this call replayed an already-bound session. `kind` is `"thread"` or `"task"`
    only. Raises `CardRunError`: `invalid_input` (bad shape, a bad `ref`, a session not of the
    Bot's own profile and vault, or, for a thread, a `(thread_id, session_id)` pair
    `bot_thread_sessions` does not hold), `not_found` (no such Bot or session), `main_chat` (the
    Bot's own always-open chat never binds), `card_line` (a `task` bind of a card that has a
    Bot copy not yet `former`: its task run comes only from Start's claim), `card_held`
    (another live run already holds the card, or this session already named a different one).
    A thread whose own earlier session
    still holds the card live takes over: that older run ends, this one begins."""
    connection.row_factory = sqlite3.Row
    if kind not in ("thread", "task"):
        raise CardRunError("invalid_input")
    bot_id = _id(bot_id)
    session_id = _id(session_id)
    if kind == "thread":
        thread_id = _id(thread_id)
    elif thread_id is not None:
        raise CardRunError("invalid_input")
    ref = card_ref(ref)

    bot = connection.execute(
        "SELECT profile_id,workspace_id,chat_session_id FROM bots WHERE bot_id=?", (bot_id,)
    ).fetchone()
    if bot is None:
        raise CardRunError("not_found")
    if session_id == bot["chat_session_id"]:
        raise CardRunError("main_chat")

    binding = connection.execute(
        "SELECT profile_id,workspace_id FROM session_profile_bindings WHERE session_id=?",
        (session_id,),
    ).fetchone()
    if binding is None:
        raise CardRunError("not_found")
    if binding["profile_id"] != bot["profile_id"] or binding["workspace_id"] != bot["workspace_id"]:
        raise CardRunError("invalid_input")

    if (
        kind == "thread"
        and not connection.execute(
            "SELECT 1 FROM bot_thread_sessions WHERE thread_id=? AND session_id=?",
            (thread_id, session_id),
        ).fetchone()
    ):
        raise CardRunError("invalid_input")

    workspace_id = bot["workspace_id"]
    key = card_key(workspace_id, ref)

    # A code card's task run comes only from Start's claim (`card_claims.claim_task`), before its
    # session starts: a task thread bound later already ran its first turn in a copy of its own.
    if (
        kind == "task"
        and connection.execute(
            "SELECT 1 FROM worktree_cards l JOIN bot_code_copies c ON c.worktree_id=l.worktree_id "
            "WHERE l.vault_id=? AND l.card_key=? AND c.state<>'former' LIMIT 1",
            (workspace_id, key),
        ).fetchone()
    ):
        raise CardRunError("card_line")

    existing = connection.execute(
        "SELECT run_id,card_key,kind,thread_id FROM card_runs WHERE session_id=?", (session_id,)
    ).fetchone()
    if existing is not None:
        if (
            existing["card_key"] == key
            and existing["kind"] == kind
            and existing["thread_id"] == thread_id
        ):
            return existing["run_id"], True
        raise CardRunError("card_held")

    if routine_holds(connection, workspace_id, key):
        raise CardRunError("card_held")
    live = _live_holder(connection, workspace_id, key)
    if live is not None:
        if kind == "thread" and live["kind"] == "thread" and live["thread_id"] == thread_id:
            connection.execute(
                "UPDATE card_runs SET state='ended',ended_at=? WHERE run_id=?",
                (now, live["run_id"]),
            )
        else:
            raise CardRunError("card_held")

    run_id = str(uuid.uuid4())
    connection.execute(
        _INSERT,
        (
            run_id,
            workspace_id,
            bot_id,
            session_id,
            thread_id,
            key,
            ref,
            kind,
            None,
            "live",
            now,
            None,
            claim_predicate(connection, workspace_id, ref, key, reader, task=True)
            if kind == "task"
            else _work_key(connection, reader, workspace_id, ref, key, seat)
            if seat
            else None,
        ),
    )
    if kind == "task":
        resume_card(connection, workspace_id, key)
    prune(connection, workspace_id)
    return run_id, False


def resume_card(connection: sqlite3.Connection, workspace_id: str, key: str) -> None:
    """An explicit fresh assignment releases the card hold. Its episode history remains."""
    connection.execute(
        "UPDATE card_runs SET owner_stopped=NULL WHERE workspace_id=? AND card_key=? "
        "AND owner_stopped=1",
        (workspace_id, key),
    )


def end_removed_bot(connection: sqlite3.Connection, bot_id: str, now: str) -> None:
    """End the Bot's live cards. Forget its episodes except a card's final owner Stop."""
    connection.execute(
        "UPDATE card_runs SET state='ended',ended_at=? WHERE bot_id=? AND state='live'",
        (now, bot_id),
    )
    # Rank before filtering so an old Stop cannot outlive a later successful turn.
    connection.execute(
        "WITH turns AS (SELECT e.episode_id,e.status,row_number() OVER ("
        "PARTITION BY e.session_id ORDER BY e.finished_at DESC,e.episode_id DESC) AS recency "
        "FROM bot_episodes e JOIN card_runs r ON r.session_id=e.session_id "
        "WHERE e.bot_id=?1 AND r.bot_id=?1 AND r.kind<>'thread') "
        "DELETE FROM bot_episodes WHERE bot_id=?1 AND episode_id NOT IN ("
        "SELECT episode_id FROM turns WHERE recency=1 AND status='cancelled')",
        (bot_id,),
    )


def prune(connection: sqlite3.Connection, workspace_id: str) -> None:
    """Trim the workspace toward `MAX_CARD_RUNS`, oldest ended rows first, checks and fixes
    last. Keep live rows and all task, check and fix rows for a Bot copy not yet `former`.
    For a card with no `worktree_cards` link, keep the newest `MAX_CARD_STARTS` ended tasks
    and `MAX_FIXES` ended fixes, plus the newest ended routine and check."""
    connection.row_factory = sqlite3.Row
    (count,) = connection.execute(
        "SELECT count(*) FROM card_runs WHERE workspace_id=?", (workspace_id,)
    ).fetchone()
    excess = count - MAX_CARD_RUNS
    if excess <= 0:
        return
    # A card's task, check and fix rows say which sessions reach its Bot copy and which earlier
    # sessions its spawn refuses (`BotCode.card_of`): deleting one would launch such a session
    # outside the card's tree, its transcript naming that tree. They are kept while the card has
    # a copy not yet `former`. For a vault card, `CardLine._require_start` counts tasks and
    # `_require_first_start` counts any non-thread run. Rank ended rows only because a newer
    # live claim can still be given back by `unclaim`, and rank interrupted rows apart because
    # they do not count against the fix cap. Proof-bound tasks and fixes prevent self-checks
    # and cap resets. Keep the newest recorded check for waits, any red trunk hold, and every
    # automatic run and completion on the latest run date for the daily budget.
    doomed = connection.execute(
        "WITH ended AS (SELECT *,rowid AS place,row_number() OVER ("
        "PARTITION BY card_key,kind,interrupted ORDER BY started_at DESC,run_id DESC) "
        "AS recency FROM card_runs WHERE workspace_id=? AND state='ended') "
        "SELECT r.run_id,r.bot_id,r.session_id FROM ended r "
        f"WHERE coalesce(r.landing,'') NOT IN {LANDING_HOLDS_SQL} "
        f"AND (r.owner_stopped IS NULL OR NOT {PROOF_WORK_SQL}) "
        "AND ((r.auto_kind IS NULL AND r.completion_at IS NULL) OR "
        "max(r.started_at,coalesce(r.completion_at,'')) < "
        "(SELECT substr(max(max(started_at,coalesce(completion_at,''))),1,10) "
        "FROM card_runs WHERE workspace_id=?)) "
        "AND NOT (r.proof_key IS NOT NULL AND (r.kind='fix' OR "
        "(r.kind='task' AND NOT EXISTS (SELECT 1 FROM card_runs n "
        "WHERE n.workspace_id=r.workspace_id AND n.card_key=r.card_key AND n.kind='task' "
        "AND n.state='ended' AND n.rowid>r.place AND n.proof_key IS NOT NULL "
        f"LIMIT 1 OFFSET {MAX_CARD_STARTS - 1})) OR NOT EXISTS ("
        "SELECT 1 FROM card_runs n WHERE n.workspace_id=r.workspace_id "
        "AND n.card_key=r.card_key AND n.kind=r.kind AND n.rowid>r.place "
        "AND n.state='ended' AND (r.kind='check' OR n.bot_id=r.bot_id)))) "
        "AND NOT (r.kind IN ('task','check','fix') AND r.card_key IN (SELECT l.card_key "
        "FROM worktree_cards l JOIN bot_code_copies c ON c.worktree_id=l.worktree_id "
        "WHERE l.vault_id=? AND c.state<>'former')) "
        "AND (r.kind='thread' OR r.recency > CASE r.kind "
        "WHEN 'task' THEN ? WHEN 'fix' THEN ? ELSE 1 END "
        "OR r.card_key IN (SELECT card_key FROM worktree_cards WHERE vault_id=?)) "
        "ORDER BY r.kind IN ('check','fix'),r.ended_at,r.run_id LIMIT ?",
        (
            workspace_id,
            workspace_id,
            workspace_id,
            MAX_CARD_STARTS,
            MAX_FIXES,
            workspace_id,
            excess,
        ),
    ).fetchall()
    # A removed Bot's Stop belongs to the retained run. Active Bots keep their learning history.
    connection.executemany(
        "DELETE FROM bot_episodes WHERE bot_id=?1 AND session_id=?2 "
        "AND NOT EXISTS (SELECT 1 FROM bots WHERE bot_id=?1)",
        [(row["bot_id"], row["session_id"]) for row in doomed],
    )
    connection.executemany(
        "DELETE FROM card_runs WHERE run_id=?", [(row["run_id"],) for row in doomed]
    )


def bind_routine(
    connection: sqlite3.Connection,
    *,
    session_id: str,
    workspace_id: str,
    profile_id: str,
    ref: object,
    now: str,
    reader: VaultService | None = None,
) -> str | None:
    """Bind a routine's session to the card at `ref`, for whichever Bot holds `profile_id` in
    `workspace_id`: the run id, or None when no Bot does (an unbound, untracked run). Raises
    `CardRunError("card_held")` when another live run already holds the card, or this session
    already named a different one (a routine session never replays onto a different card)."""
    connection.row_factory = sqlite3.Row
    session_id = _id(session_id)
    workspace_id = _id(workspace_id)
    profile_id = _id(profile_id)
    ref = card_ref(ref)

    bot = connection.execute(
        "SELECT bot_id FROM bots WHERE profile_id=? AND workspace_id=?", (profile_id, workspace_id)
    ).fetchone()
    if bot is None:
        return None

    key = card_key(workspace_id, ref)
    existing = connection.execute(
        "SELECT run_id,card_key FROM card_runs WHERE session_id=?", (session_id,)
    ).fetchone()
    if existing is not None:
        if existing["card_key"] == key:
            return existing["run_id"]
        raise CardRunError("card_held")

    if _live_holder(connection, workspace_id, key) is not None or routine_holds(
        connection, workspace_id, key, own_session=session_id
    ):
        raise CardRunError("card_held")

    run_id = str(uuid.uuid4())
    connection.execute(
        _INSERT,
        (
            run_id,
            workspace_id,
            bot["bot_id"],
            session_id,
            None,
            key,
            ref,
            "routine",
            None,
            "live",
            now,
            None,
            _work_key(connection, reader, workspace_id, ref, key),
        ),
    )
    prune(connection, workspace_id)
    return run_id


def app_card_run(connection: sqlite3.Connection, session_id: str) -> bool:
    """Whether `session_id` has a card run of a `GUARDED_KINDS` kind, live or ended. A read only:
    the write fence asks it at every write, so a run bound after its first turn counts from then
    on."""
    marks = ",".join("?" * len(GUARDED_KINDS))
    return (
        connection.execute(
            f"SELECT 1 FROM card_runs WHERE session_id=? AND kind IN ({marks}) LIMIT 1",
            (session_id, *GUARDED_KINDS),
        ).fetchone()
        is not None
    )


def set_live(connection: sqlite3.Connection, run_id: str, live: bool, now: str) -> bool:
    """Toggle one run's `state`; True when applied. Ending an already-ended run, or reopening an
    already-live one, is a no-op success. Reopening is refused (False) while another live run
    holds the same card or after recording a check. A completed check stays
    immutable when the owner continues its chat."""
    connection.row_factory = sqlite3.Row
    row = connection.execute(
        "SELECT workspace_id,card_key,state,kind,session_id,verdict FROM card_runs "
        "WHERE run_id=? AND interrupted IS NULL",
        (run_id,),
    ).fetchone()
    if row is None:
        return False
    if not live:
        if row["state"] == "ended":
            return True
        return (
            connection.execute(
                "UPDATE card_runs SET state='ended',ended_at=? WHERE run_id=? AND state='live'",
                (now, run_id),
            ).rowcount
            == 1
        )
    if row["state"] == "live":
        return True
    if (
        row["verdict"] is not None
        or _live_holder(connection, row["workspace_id"], row["card_key"]) is not None
        or routine_holds(
            connection,
            row["workspace_id"],
            row["card_key"],
            own_session=row["session_id"] if row["kind"] == "routine" else None,
        )
    ):
        return False
    return (
        connection.execute(
            "UPDATE card_runs SET state='live',ended_at=NULL,owner_stopped=NULL "
            "WHERE run_id=? AND state='ended'",
            (run_id,),
        ).rowcount
        == 1
    )


def end_live(connection: sqlite3.Connection, now: str) -> list[str]:
    """End every live run (app start: no session is still running); the distinct workspace ids
    that held one, so the caller can tell each one's Kanban to re-read."""
    connection.row_factory = sqlite3.Row
    workspace_ids = [
        row["workspace_id"]
        for row in connection.execute(
            "SELECT DISTINCT workspace_id FROM card_runs WHERE state='live' ORDER BY workspace_id"
        ).fetchall()
    ]
    if workspace_ids:
        connection.execute(
            "UPDATE card_runs SET state='ended',ended_at=? WHERE state='live'", (now,)
        )
    return workspace_ids


def rows_for_bot(
    connection: sqlite3.Connection,
    bot_id: str,
    *,
    auto: frozenset[tuple[str, str]] = frozenset(),
    published: frozenset[tuple[str, str]] = frozenset(),
    kanban: frozenset[str] = frozenset(),
) -> list[dict[str, Any]]:
    """This Bot's run per card, the live one or else the newest (an older chat can pick its run up
    again), ordered by each card's newest run: its `MAX_BOT_ROWS` newest cards, and every
    card whose ref is in `kanban` (the cards Kanban shows) however old its run is: `ref`, `kind`,
    `review_key`, `fixes` (the card's own fix-row count, any Bot), `state`, `started_at`,
    `ended_at`, `session_id` (the run's own chat, never the Bot's main chat, so the window can
    open it), `starts` (this Bot's task rows of the card, at most `MAX_CARD_RUNS`, only when
    above 0), `stopped: True` only on an ended entry that is not a Bot-thread run and whose
    session's newest turn the owner cut (`bot_episodes.owner_stopped`, one call; a pruned Bot
    history reads as stopped), `auto: True` only when the row's `(workspace_id, card_key)` is in
    `auto`, and `auto_published: True` only when it is in `published`."""
    connection.row_factory = sqlite3.Row
    newest: dict[str, sqlite3.Row] = {}
    order: list[str] = []
    starts: dict[str, int] = {}
    for row in connection.execute(
        "SELECT ref,workspace_id,card_key,kind,review_key,state,started_at,ended_at,session_id,"
        "run_id,verdict,proof_key,check_context,head_oid,base_oid,reasons,"
        f"landing,auto_kind,landing_pr,owner_stopped,{_REGISTERED_SQL} AS registered "
        "FROM card_runs "
        "WHERE bot_id=? AND interrupted IS NULL ORDER BY started_at DESC,run_id DESC",
        (bot_id,),
    ):
        key = row["card_key"]
        if row["kind"] == "task":
            starts[key] = starts.get(key, 0) + 1
        if key not in newest:
            newest[key] = row
            order.append(key)
        elif row["state"] == "live":  # at most one per card
            newest[key] = row

    result: list[dict[str, Any]] = []
    for index, key in enumerate(order):
        row = newest[key]
        if index >= MAX_BOT_ROWS and row["ref"] not in kanban:
            continue
        # Name the workspace and the partial index's own condition, so this searches
        # the covering index `card_runs_review` instead of scanning the whole table.
        (fixes,) = connection.execute(
            "SELECT count(*) FROM card_runs WHERE workspace_id=? AND card_key=? AND kind='fix' "
            "AND review_key IS NOT NULL AND interrupted IS NULL",
            (row["workspace_id"], key),
        ).fetchone()
        entry = _entry(row, fixes)
        if starts.get(key):
            entry["starts"] = min(starts[key], MAX_CARD_RUNS)
        if row["auto_kind"] or (row["workspace_id"], key) in auto:
            entry["auto"] = True
        if (row["workspace_id"], key) in published:
            entry["auto_published"] = True
        result.append(entry)
    _stopped(connection, bot_id, result)
    return result


def _entry(row: sqlite3.Row, fixes: int) -> dict[str, Any]:
    entry: dict[str, Any] = {
        "ref": row["ref"],
        "kind": row["kind"],
        "review_key": row["review_key"],
        "fixes": fixes,
        "state": row["state"],
        "started_at": row["started_at"],
        "ended_at": row["ended_at"],
        "session_id": row["session_id"],
    }
    for field in ("proof_key", "head_oid", "base_oid", "landing"):
        if row[field] is not None:
            entry[field] = row[field]
    if row["owner_stopped"] and (row["kind"] != "thread" or row["proof_key"]):
        entry["stopped"] = True
    if row["state"] == "ended" and row["verdict"] is not None:
        entry["run_id"] = row["run_id"]
        entry["verdict"] = row["verdict"]
        # Keep the historical verdict and predicate for owner controls, but never
        # present it as current proof after its original project was removed.
        if row["check_context"] and (not row["head_oid"] or row["registered"]):
            entry["check_context"] = row["check_context"]
        if row["landing_pr"] is not None:
            entry["landing_pr"] = row["landing_pr"]
        entry["reasons"] = row["reasons"].split(",") if row["reasons"] else []
    return entry


def owner_stopped(
    connection: sqlite3.Connection, bot_id: str, runs: Mapping[str, str]
) -> frozenset[str]:
    """Include stops committed with a run and earlier sessions covered by learning history."""
    if not runs:
        return frozenset()
    marks = ",".join("?" * len(runs))
    marked = connection.execute(
        f"SELECT session_id FROM card_runs WHERE bot_id=? AND session_id IN ({marks}) "
        "AND owner_stopped=1",
        (bot_id, *runs),
    )
    return bot_episodes.owner_stopped(connection, bot_id, runs).union(row[0] for row in marked)


def latest_stopped(connection: sqlite3.Connection, workspace_id: str, key: str) -> bool:
    """The owner can reopen and stop an older assignment after another Bot's turn.
    An explicit stop outranks insertion order until the owner resumes the card."""
    last = connection.execute(
        "SELECT session_id,bot_id,started_at FROM card_runs r WHERE workspace_id=? AND card_key=? "
        f"AND {PROOF_WORK_SQL} ORDER BY owner_stopped DESC, rowid DESC LIMIT 1",
        (workspace_id, key),
    ).fetchone()
    return last is not None and last[0] in owner_stopped(connection, last[1], {last[0]: last[2]})


def _stopped(connection: sqlite3.Connection, bot_id: str, result: list[dict[str, Any]]) -> None:
    stopped = bot_episodes.owner_stopped(
        connection,
        bot_id,
        {
            entry["session_id"]: entry["started_at"]
            for entry in result
            if entry["state"] == "ended" and entry["kind"] != "thread"
        },
    )
    for entry in result:
        if entry["session_id"] in stopped:
            entry["stopped"] = True


def kanban_runs(
    connection: sqlite3.Connection, workspace_id: str, refs: tuple[str, ...]
) -> list[dict[str, Any]]:
    """The actual newest run per visible card, independent of the 16 recent entries per Bot. The
    check of a removed Bot stays while its merge is not settled, and once merged until newer work
    on the card. Its entry has `removed: true` and the `workspace_id` no Bot row can give."""
    keys = {card_key(workspace_id, ref) for ref in refs[:MAX_KANBAN_NOTES]}
    if not keys:
        return []
    connection.row_factory = sqlite3.Row
    grouped: dict[str, list[dict[str, Any]]] = {}
    by_key: dict[str, sqlite3.Row] = {}
    workers: dict[str, sqlite3.Row] = {}
    fixes: dict[str, int] = {}
    starts: dict[tuple[str, str], int] = {}
    for row in connection.execute(
        f"SELECT r.*,{_REGISTERED_SQL} AS registered,b.bot_id IS NULL AS removed "
        "FROM card_runs r LEFT JOIN bots b ON r.bot_id=b.bot_id "
        "AND b.workspace_id=r.workspace_id "
        "WHERE r.workspace_id=? AND r.interrupted IS NULL "
        "AND (b.bot_id IS NOT NULL OR (r.kind='check' AND "
        f"(r.landing IN {LANDING_HOLDS_SQL} OR (r.landing IN ('merged','merged_other') "
        f"AND {LATEST_WORK_SQL})))) "
        f"ORDER BY (r.state='live') DESC, {PROOF_WORK_SQL} DESC, "
        "r.owner_stopped DESC, r.rowid DESC",
        (workspace_id,),
    ):
        key = row["card_key"]
        if key not in keys:
            continue
        by_key.setdefault(key, row)
        if row["kind"] in ("task", "fix") and row["auto_kind"] not in ("ops", "chief"):
            workers.setdefault(key, row)
        if row["kind"] == "fix":
            fixes[key] = fixes.get(key, 0) + 1
        if row["kind"] == "task":
            pair = row["bot_id"], key
            starts[pair] = starts.get(pair, 0) + 1

    def entry(key: str, row: sqlite3.Row) -> dict[str, Any]:
        bot = row["bot_id"]
        view = _entry(row, fixes.get(key, 0))
        if count := starts.get((bot, key)):
            view["starts"] = min(count, MAX_CARD_RUNS)
        if row["auto_kind"]:
            view["auto"] = True
            view["auto_kind"] = row["auto_kind"]
        if row["landing_at"] is not None:
            view["landing_at"] = row["landing_at"]
        if row["landing"] == "merged":
            # False once the server will not close the card, so the owner can.
            view["closing"] = row["verdict"] == "PROVEN" and row["landing_detail"] not in (
                CLOSING_ENDED,
                BASE_UNPROVEN,
            )
        # Why a landing that holds its project cannot go on, or what a finished one left open.
        if row["landing_detail"] and (
            row["landing_detail"] in (BASE_UNPROVEN, SHALLOW_CLONE)
            or row["landing"] == "reverted"
            or f"'{row['landing']}'" in LANDING_HOLDS_SQL
        ):
            view["landing_reason"] = row["landing_detail"]
        if not view.get("verdict"):
            grouped.setdefault(bot, []).append(view)
        gone: dict[str, Any] = {}
        if row["removed"]:
            gone = {"workspace_id": workspace_id, "removed": True}
            if row["landing_pr"] is not None:  # its lost verdict left this out
                view["landing_pr"] = row["landing_pr"]
        return {"bot_id": bot, "run": view, **gone}

    result = []
    for key, row in by_key.items():
        current = entry(key, row)
        # Keep the stranded worker beside an escalation. A completed Ops job
        # cannot erase the worker whose Resume and Cancel actions still apply.
        if row["auto_kind"] in ("ops", "chief") and key in workers:
            current["worker"] = entry(key, workers[key])
        result.append(current)
    for bot, entries in grouped.items():
        _stopped(connection, bot, entries)
    return result
