"""A stopped card's retry (`CardLine.start(retry=True)`, AC-3): a keyed automatic Start under the
retry key, of a card in `todo` or `working`, at least `RETRY_WAIT_S` after its last run ended, once
per key, with the automatic Start's cap, budget, hold and give-back, and a replay of its own live
claim. Plain and code cards both."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest

from tests.profiles.test_bot_memory import rig as rig
from tests.profiles.test_profile_launch import ident
from tests.profiles.test_profile_launch import setup as setup
from tests.workspace_code.test_bot_code_create import Copies
from tests.workspace_code.test_bot_code_create import copies as copies
from tests.workspace_code.test_card_line import REF, Line, cards
from tests.workspace_code.test_card_line import line as line
from tests.workspace_code.test_card_line_keyed import (
    KINDS,
    key_of,
    keyed_refused,
    own,
    ran_before,
    task_rows,
)
from tests.workspace_code.test_card_line_plain import plain, plains
from tests.workspace_code.test_worktrees import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    needs_git,
)
from viki_agent.automation.routines import parse_stamp, stamp
from viki_agent.code.card_line import MAX_AUTO_CARDS, MAX_CARD_STARTS, RETRY_WAIT_S
from viki_agent.code.code_files import CodeError

pytestmark = needs_git

RETRY = "state\nretry"  # the text whose hash is the retry key, as the window hashes it


def ago(seconds: float) -> str:
    return stamp(datetime.now(UTC) - timedelta(seconds=seconds))


def run_ended_at(line: Line, ended: str) -> None:
    """Every ended run of the cards ended at `ended` (a minute after it started)."""
    started = stamp(parse_stamp(ended) - timedelta(seconds=60))
    line.copies.sql(
        "UPDATE card_runs SET started_at=?,ended_at=? WHERE state='ended'", started, ended
    )


def aged(line: Line, seconds: float = RETRY_WAIT_S + 1) -> None:
    """The card's runs ended `seconds` ago: a stopped card's retry may go."""
    run_ended_at(line, ago(seconds))


def stopped(line: Line, kind: str, status: str = "working") -> None:
    """The card as the window finds it stopped: `status`, its runs ended a minute ago."""
    if kind == "plain":
        plain(line, status)
    else:
        line.card(status)
    aged(line)


async def retried(
    line: Line,
    text: str = RETRY,
    *,
    ref: str = REF,
    session_id: str | None = None,
    bot_id: str | None = None,
) -> dict[str, Any]:
    return await line.line.start(
        line.copies.wid,
        ref,
        bot_id or line.copies.bot_id,
        session_id or own(line, text, ref),
        auto=True,
        start_key=key_of(text),
        retry=True,
    )


async def retried_refused(line: Line, text: str = RETRY, **kwargs: Any) -> str:
    with pytest.raises(CodeError) as refusal:
        await retried(line, text, **kwargs)
    return refusal.value.code


def sessions(line: Line) -> list[tuple[str, str, str]]:
    """Every run of the card REF: session, kind, state."""
    return [run[1:] for run in line.runs()]


@pytest.mark.parametrize("kind", KINDS)
async def test_retry_claims_a_stopped_working_card_once_per_key(
    copies: Copies, line: Line, kind: str
) -> None:
    """A `working` card whose run ended is retried under the retry key: the card's copy is reused
    (a plain card has none). The same key is `retry_used` once its run ended, a new key (the card's
    state changed: here a `todo` hand-off) retries again, and the same key without `retry` is no
    start of a `working` card."""
    await ran_before(line, kind)
    stopped(line, kind)
    before = line.state()
    assert await keyed_refused(line, RETRY) == "card_changed"  # a keyed start wants `todo`
    assert line.state() == before
    started = await retried(line)
    assert (own(line, RETRY), "task", "live") in sessions(line)
    assert started["made"] is False
    assert (started["worktree_id"] is None) == (kind == "plain")
    assert len(line.links()) == (0 if kind == "plain" else 1)
    assert line.line.auto_cards() == frozenset({(copies.wid, line.key)})
    assert line.notified[-1] == copies.wid
    line.end_runs()
    aged(line)
    before = line.state()
    assert await retried_refused(line) == "retry_used"
    assert line.state() == before
    stopped(line, kind, "todo")
    await retried(line, "next")
    assert (own(line, "next"), "task", "live") in sessions(line)
    assert len([run for run in line.runs() if run[2] == "task"]) == 3


@pytest.mark.parametrize("kind", KINDS)
async def test_retry_waits_a_minute_after_the_runs_end(
    copies: Copies, line: Line, kind: str
) -> None:
    """A run that ended less than `RETRY_WAIT_S` ago is `retry_early`; at the minute it goes. The
    minute is read from the line's own clock."""
    assert RETRY_WAIT_S == 60
    await ran_before(line, kind)
    stopped(line, kind)
    line.copies.sql("UPDATE card_runs SET ended_at=?", ago(1))
    before = line.state()
    assert await retried_refused(line) == "retry_early"
    assert line.state() == before and line.line.auto_cards() == frozenset()
    ended = ago(300)
    run_ended_at(line, ended)
    base = parse_stamp(ended)
    now = [base + timedelta(seconds=RETRY_WAIT_S - 0.001)]
    line.line = line.wired(now=lambda: stamp(now[0]))
    line.line.bind_hold(line.hold, lambda: line.stops)
    before = line.state()
    assert await retried_refused(line) == "retry_early"
    assert line.state() == before
    now[0] = base + timedelta(seconds=RETRY_WAIT_S)
    await retried(line)


async def test_retry_does_not_wait_for_an_end_stamped_before_the_clock_was_set_back(
    copies: Copies, line: Line
) -> None:
    await ran_before(line, "code")
    stopped(line, "code")
    run_ended_at(line, ago(-9 * 3600))
    await retried(line)
    assert (own(line, RETRY), "task", "live") in sessions(line)


@pytest.mark.parametrize("kind", KINDS)
async def test_retry_of_a_card_with_a_live_run_is_card_held(
    copies: Copies, line: Line, kind: str
) -> None:
    """The card's newest run live: `card_held`, whatever kind of run it is; a card with no run of
    its own to retry is `card_changed`; a live Bot-thread run is no newest run but still holds the
    card at the claim."""
    await ran_before(line, kind)
    stopped(line, kind)
    await line.start()  # the owner's Resume: a live task run
    before = line.state()
    assert await retried_refused(line) == "card_held"
    assert line.state() == before and line.line.auto_cards() == frozenset()
    line.end_runs()
    aged(line)
    other, stamp_now = copies.other_bot(copies.folder)[0], ago(0)
    copies.sql(
        "INSERT INTO card_runs(run_id,workspace_id,bot_id,session_id,thread_id,"
        "card_key,ref,kind,review_key,state,started_at,ended_at) VALUES "
        "(?,?,?,?,?,?,?,'thread',NULL,'live',?,NULL)",
        ident(), copies.wid, other, ident(), ident(), line.key, REF, stamp_now,
    )  # fmt: skip
    before = line.state()
    assert await retried_refused(line) == "card_held"
    assert line.state() == before and line.line.auto_cards() == frozenset()
    copies.sql("DELETE FROM card_runs")
    assert await retried_refused(line) == "card_changed"


@pytest.mark.parametrize("kind", KINDS)
async def test_retry_counts_against_the_cap_and_card_starts(
    copies: Copies, line: Line, kind: str
) -> None:
    """A retry is an automatic Start: `MAX_AUTO_CARDS` cards started by themselves with a live run
    leave no place (`auto_full`), and a card with `MAX_CARD_STARTS` task runs of other sessions
    waits (`auto_budget`)."""
    assert (MAX_AUTO_CARDS, MAX_CARD_STARTS) == (2, 8)
    await ran_before(line, kind)
    stopped(line, kind)
    refs = plains(line, MAX_AUTO_CARDS) if kind == "plain" else cards(line, MAX_AUTO_CARDS)
    for ref in refs:
        await line.start(ref=ref, auto=True)
    before = line.state()
    assert await retried_refused(line) == "auto_full"
    assert line.state() == before
    line.end_runs()
    task_rows(line, 6)  # the owner's 1 and these 6 are 7 task runs: one more start fits
    aged(line)
    await retried(line)
    line.end_runs()
    aged(line)
    before = line.state()
    assert await retried_refused(line, "next") == "auto_budget"
    assert line.state() == before


@pytest.mark.parametrize("kind", KINDS)
@pytest.mark.parametrize("hold", ["stop_all", "pause"])
async def test_retry_is_held_while_starts_are_held(
    copies: Copies, line: Line, kind: str, hold: str
) -> None:
    """A hold before the retry launches keeps the previous run, copy and retry budget intact."""
    await ran_before(line, kind)
    stopped(line, kind)
    line.held = True
    before = line.state()
    assert await retried_refused(line) == "auto_held"
    assert line.state() == before
    line.held = False
    real = line.line._claim

    def claim_then_hold(*args: Any, **kwargs: Any) -> Any:
        claimed = real(*args, **kwargs)
        if hold == "stop_all":
            line.stops += 1
        else:
            line.held = True
        return claimed

    line.line._claim = claim_then_hold  # type: ignore[method-assign]
    assert await retried_refused(line) == "auto_held"
    line.line._claim = real  # type: ignore[method-assign]
    assert line.line.auto_cards() == frozenset()
    assert line.state() == before
    line.held = False
    started = await retried(line)
    assert not started["made"]
    assert (own(line, RETRY), "task", "live") in sessions(line)


@pytest.mark.parametrize("kind", KINDS)
async def test_retry_replays_its_own_live_claim(copies: Copies, line: Line, kind: str) -> None:
    """A lost answer: the same session retries again and gets its claim. Only while the card is
    remembered as started by itself by that session and it was never prepared; once its run ended
    the key is used."""
    await ran_before(line, kind)
    stopped(line, kind)
    started = await retried(line)
    runs = line.runs()
    assert await retried(line) == {**started, "made": False}
    assert line.runs() == runs and len(line.line.auto_cards()) == 1
    line.line._forget((copies.wid, line.key))  # not remembered: no replay
    before = line.state()
    assert await retried_refused(line) == "card_held"
    assert line.state() == before
    line.line._remember((copies.wid, line.key), own(line, RETRY))
    copies.prepare(own(line, RETRY))  # its chat opened: no replay, and the claim is still live
    assert await retried_refused(line) == "card_busy"
    line.end_runs()
    aged(line)
    assert await retried_refused(line) == "retry_used"


@pytest.mark.parametrize("kind", KINDS)
async def test_retry_needs_auto_and_its_key(copies: Copies, line: Line, kind: str) -> None:
    """`retry` with no `auto`, no key or another session than the key's is `invalid_body`, and
    writes nothing."""
    await ran_before(line, kind)
    stopped(line, kind)
    before = line.state()
    start = line.line.start
    wid, bot = copies.wid, copies.bot_id
    for call in (
        start(wid, REF, bot, ident(), auto=True, retry=True),
        start(wid, REF, bot, ident(), retry=True),
        start(wid, REF, bot, own(line, RETRY), start_key=key_of(RETRY), retry=True),
        start(wid, REF, bot, ident(), auto=True, start_key=key_of(RETRY), retry=True),
    ):
        with pytest.raises(CodeError) as refusal:
            await call
        assert refusal.value.code == "invalid_body"
    assert line.state() == before and line.line.auto_cards() == frozenset()
