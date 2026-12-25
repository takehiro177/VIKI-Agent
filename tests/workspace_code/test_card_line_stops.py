"""A run its owner stopped is final (`CardLine` retry and Ops, AC-19): the card's newest non-thread
run ended after a turn the owner cut (its session's newest `bot_episodes` row reads `cancelled`,
`bot_episodes.owner_stopped`), so a retry and a delivery to Ops are `owner_stopped`, before
`retry_early` and `retry_used`, also from a fresh line after a restart. A run that ended in a crash
(`error`), by the Bot itself (`success`) or with no episode keeps its one retry. Plain and code
cards both."""

from __future__ import annotations

from datetime import timedelta
from typing import Literal

import pytest

from tests.profiles.test_bot_memory import rig as rig
from tests.profiles.test_profile_launch import ident
from tests.profiles.test_profile_launch import setup as setup
from tests.workspace_code.test_bot_code_create import Copies
from tests.workspace_code.test_bot_code_create import copies as copies
from tests.workspace_code.test_card_line import REF, Line
from tests.workspace_code.test_card_line import line as line
from tests.workspace_code.test_card_line_keyed import KINDS, own, ran_before
from tests.workspace_code.test_card_line_ops import OPS, handed, handed_refused, review
from tests.workspace_code.test_card_line_plain import plain, vault
from tests.workspace_code.test_card_line_retry import (
    RETRY,
    aged,
    ago,
    retried,
    retried_refused,
    run_ended_at,
    sessions,
    stopped,
)
from tests.workspace_code.test_worktrees import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    needs_git,
)
from viki_agent.automation.routines import parse_stamp, stamp
from viki_agent.code.card_line import RETRY_WAIT_S
from viki_agent.messaging import card_claims
from viki_agent.messaging.bot_episodes import Episode, EpisodeStore
from viki_agent.session import now_iso

pytestmark = needs_git


@pytest.mark.parametrize("kind", ["check", "fix"])
async def test_unclaim_frees_only_an_unprepared_live_review_claim(
    copies: Copies, line: Line, kind: Literal["check", "fix"]
) -> None:
    def claim(session_id: str, run_kind: Literal["check", "fix"]) -> str:
        with copies.store._connection(write=True) as connection:
            run_id, replay = card_claims.claim_run(
                connection,
                bot_id=copies.bot_id,
                session_id=session_id,
                ref=REF,
                kind=run_kind,
                review_key="a" * 64,
                now=now_iso(),
            )
        assert not replay
        return run_id

    if kind == "fix":
        check = ident()
        claim(check, "check")
        line.end_runs()
        assert not await line.unclaim(check)
    before = line.runs()
    session_id = ident()
    run_id = claim(session_id, kind)
    assert (run_id, session_id, kind, "live") in line.runs()
    assert await line.refused() == "card_held"
    assert not await line.unclaim(ident())
    assert await line.unclaim(session_id)
    assert line.runs() == before
    assert await line.checked() is None

    # The same review key is available for the next attempt. A prepared run stays claimed.
    started = ident()
    new_run = claim(started, kind)
    copies.prepare(started)
    assert not await line.unclaim(started)
    assert (new_run, started, kind, "live") in line.runs()


def turn_ended(line: Line, status: Literal["success", "cancelled", "error"]) -> None:
    """The card's newest run of its Bot: that session's last turn ended `status`, as the
    recorder writes it (a Stop `cancelled`, a crash `error`, the Bot itself `success`)."""
    with line.copies.store._connection() as connection:
        session_id, bot_id, started_at, ended_at = connection.execute(
            "SELECT session_id,bot_id,started_at,ended_at FROM card_runs WHERE bot_id=? "
            "ORDER BY started_at DESC,run_id DESC LIMIT 1",
            (line.copies.bot_id,),
        ).fetchone()
    EpisodeStore(line.copies.store).record(
        Episode(
            ident(),
            line.copies.wid,
            bot_id,
            session_id,
            "task",
            started_at,
            ended_at or now_iso(),
            status,
            False,
            0,
            (),
            False,
        )
    )


@pytest.mark.parametrize("kind", KINDS)
async def test_retry_of_a_run_its_owner_stopped_is_refused(
    copies: Copies, line: Line, kind: str
) -> None:
    """The newest run's session ends on a `cancelled` turn: the retry is `owner_stopped` at 30 s
    and at 61 s (not `retry_early`), and writes nothing."""
    await ran_before(line, kind)
    stopped(line, kind)
    turn_ended(line, "cancelled")
    run_ended_at(line, ago(30))
    before = line.state()
    assert await retried_refused(line) == "owner_stopped"
    assert line.state() == before and line.line.auto_cards() == frozenset()
    aged(line)
    assert await retried_refused(line) == "owner_stopped"
    assert line.state() == before and line.line.auto_cards() == frozenset()


@pytest.mark.parametrize("kind", KINDS)
@pytest.mark.parametrize("ending", ["error", "success", None])
async def test_retry_after_a_crash_or_its_bots_own_end_claims_once(
    copies: Copies, line: Line, kind: str, ending: Literal["error", "success"] | None
) -> None:
    """A run that ended in a crash, by the Bot itself or with no episode is no owner's stop: the
    retry claims at 61 s, and a second one of its ended run is `retry_used`."""
    await ran_before(line, kind)
    stopped(line, kind)
    if ending is not None:
        turn_ended(line, ending)
    await retried(line)
    assert (own(line, RETRY), "task", "live") in sessions(line)
    line.end_runs()
    aged(line)
    before = line.state()
    assert await retried_refused(line) == "retry_used"
    assert line.state() == before


@pytest.mark.parametrize("kind", KINDS)
async def test_an_owner_stopped_card_is_not_retried_after_a_restart(
    copies: Copies, line: Line, kind: str
) -> None:
    """The owner's Stop ended the turn of a live run, then the app restarted: the watch's
    `reconcile` ends the row and a fresh line (no memory) still refuses the retry."""
    if kind == "plain":
        plain(line)
        vault(line)
    else:
        line.switch()
    await line.start()  # live
    turn_ended(line, "cancelled")
    await line.watch.reconcile()
    aged(line)
    fresh = line.wired()
    fresh.bind_hold(lambda: line.held, lambda: line.stops)
    line.line = fresh
    before = line.state()
    assert await retried_refused(line) == "owner_stopped"
    assert line.state() == before and fresh.auto_cards() == frozenset()


@pytest.mark.parametrize("kind", KINDS)
async def test_ops_of_a_card_whose_run_its_owner_stopped_is_refused(
    copies: Copies, line: Line, kind: str
) -> None:
    """Ops takes no card whose newest run of another Bot its owner stopped, in whatever status
    the card is; an ended run of Ops itself, newer, does not mask it. Without the stop it goes."""
    await ran_before(line, kind)
    review(line, kind)
    run_ended_at(line, ago(240))
    ops = copies.other_bot(None)[0]
    stamp_now = ago(100)
    copies.sql(
        "INSERT INTO card_runs(run_id,workspace_id,bot_id,session_id,thread_id,"
        "card_key,ref,kind,review_key,state,started_at,ended_at) VALUES "
        "(?,?,?,?,NULL,?,?,'task',NULL,'ended',?,?)",
        ident(), copies.wid, ops, ident(), line.key, REF, stamp_now,
        stamp(parse_stamp(stamp_now) + timedelta(seconds=RETRY_WAIT_S)),
    )  # fmt: skip
    turn_ended(line, "cancelled")
    before = line.state()
    assert await handed_refused(line, bot_id=ops) == "owner_stopped"
    assert line.state() == before and line.line.auto_cards() == frozenset()
    copies.sql("DELETE FROM bot_episodes")
    await handed(line, bot_id=ops)
    assert (own(line, OPS), "task", "live") in sessions(line)
