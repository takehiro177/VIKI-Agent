"""A troubled card's delivery to the Ops Bot (`CardLine.hand_to_ops`, AC-4): a keyed task run
claimed under the Ops key's session with no copy made, of a card in any status. Scope by the card's
kind, one write for the caps (`ops_given`, `ops_busy`, `ops_capped`, `auto_full`), no
`MAX_CARD_STARTS` budget, a replay of its own live claim, and a give-back when Stop all lands after
the claim. Plain and code cards both. The give-back (`unclaim`) deletes only a live claim."""

from __future__ import annotations

from datetime import timedelta
from pathlib import Path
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
from tests.workspace_code.test_card_line_plain import approve, plain, plains, vault
from tests.workspace_code.test_worktrees import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    needs_git,
)
from viki_agent.automation.routines import parse_stamp, stamp
from viki_agent.code.bot_code import MSG_UNAVAILABLE
from viki_agent.code.card_line import (
    MAX_AUTO_CARDS,
    MAX_CARD_STARTS,
    MAX_OPS_RUNS_DAY,
    OPS_DAY_S,
)
from viki_agent.code.code_files import CodeError
from viki_agent.session import now_iso

pytestmark = needs_git

OPS = "state\nops"  # the text whose hash is the Ops key, as the window hashes it


async def handed(
    line: Line,
    text: str = OPS,
    *,
    ref: str = REF,
    session_id: str | None = None,
    bot_id: str | None = None,
) -> dict[str, str]:
    return await line.line.hand_to_ops(
        line.copies.wid,
        ref,
        bot_id or line.copies.bot_id,
        session_id or own(line, text, ref),
        key_of(text),
    )


async def handed_refused(line: Line, text: str = OPS, **kwargs: Any) -> str:
    with pytest.raises(CodeError) as refusal:
        await handed(line, text, **kwargs)
    return refusal.value.code


def ready(line: Line, kind: str) -> None:
    """An approved card with its automatic switch on and no remaining runs."""
    approve(line)
    if kind == "plain":
        plain(line)
        vault(line)
    else:
        line.switch()


def review(line: Line, kind: str) -> None:
    """The card in review, a status no Start takes: Ops takes it all the same."""
    if kind == "plain":
        plain(line, "review")
    else:
        line.card("review")


def sessions(line: Line) -> list[tuple[str, str, str]]:
    """Every run of the cards: session, kind, state."""
    return [run[1:] for run in line.runs()]


@pytest.mark.parametrize("kind", KINDS)
async def test_ops_claims_a_keyed_task_run_and_makes_no_copy(
    copies: Copies, line: Line, kind: str
) -> None:
    """A card in review whose run ended goes to Ops: a task run under the key's session, remembered
    as started by itself and tracked as claimed. Its copy, its binding and its link stay as they
    were (a code card's copy stays with the Bot whose it is), and a plain card still has none."""
    await ran_before(line, kind)
    review(line, kind)
    kept = (copies.rows(), copies.bindings(), line.links())
    done = await handed(line)
    assert done == {"run_id": done["run_id"]}
    assert (done["run_id"], own(line, OPS), "task", "live") in line.runs()
    assert (copies.rows(), copies.bindings(), line.links()) == kept
    assert line.line.auto_cards() == frozenset({(copies.wid, line.key)})
    assert line.notified[-1] == copies.wid  # the watch took the claimed run


async def test_ops_needs_approval_for_a_new_vault_card(line: Line) -> None:
    plain(line, "review")
    assert await handed_refused(line) == "auto_unapproved"
    assert line.approvals() == line.runs() == []
    assert not line.line.auto_cards()


async def test_ops_claims_an_unreadable_card_under_the_vault_switch(
    copies: Copies, line: Line
) -> None:
    """A card that cannot be read (its note is gone, or its front matter is not) is no code card
    to scope by its project: the vault's switch decides, as for a plain card."""
    (copies.tmp_path / "vault" / REF).unlink()
    vault(line, on=False)
    before = line.state()
    assert await handed_refused(line) == "auto_vault_off"
    assert line.state() == before and line.line.auto_cards() == frozenset()
    vault(line)
    assert await handed_refused(line) == "auto_unapproved"
    approve(line)
    done = await handed(line)
    assert (done["run_id"], own(line, OPS), "task", "live") in line.runs()


@pytest.mark.parametrize(
    ("found", "code"),
    [
        ("vault_unavailable", "vault_unavailable"),
        ("several_projects", "auto_off"),
        ("unknown_project", "auto_off"),
        ("not_code_card", "auto_off"),
    ],
)
async def test_ops_refuses_the_cards_other_read_codes(
    line: Line, monkeypatch: pytest.MonkeyPatch, found: str, code: str
) -> None:
    """A vault that cannot be read is refused as such; any other read code is `auto_off`."""
    plain(line)
    vault(line)
    monkeypatch.setattr("viki_agent.code.card_line.work_card", lambda *_args: found)
    before = line.state()
    assert await handed_refused(line) == code
    assert line.state() == before and line.line.auto_cards() == frozenset()


async def test_ops_of_a_code_card_needs_its_project_switch(copies: Copies, line: Line) -> None:
    """A code card is scoped by its project (`bots.auto_projects`), not by its vault's switch; a
    plain card by its vault's. The hold (Stop all, the plan pause) refuses either."""
    before = line.state()
    assert await handed_refused(line) == "auto_off"  # the project is not switched on
    assert line.state() == before
    vault(line, on=False)  # a code card ignores the vault's switch
    line.switch()
    line.held = True
    assert await handed_refused(line) == "auto_held"
    line.held = False
    assert await handed_refused(line) == "auto_unapproved"  # no copy, so Ops would run in the vault
    await line.start()
    line.end_runs()
    done = await handed(line)
    assert (done["run_id"], own(line, OPS), "task", "live") in line.runs()
    line.end_runs()
    plain(line)  # the same card now plain: the vault's switch is off
    assert await handed_refused(line, "next") == "auto_vault_off"


@pytest.mark.parametrize("kind", KINDS)
async def test_ops_one_live_delivery_per_bot(copies: Copies, line: Line, kind: str) -> None:
    """A Bot with a live task run is `ops_busy` for another card; another Bot is not, and once the
    run ends the Bot takes the next one."""
    ready(line, kind)
    [other_ref] = plains(line, 1) if kind == "plain" else cards(line, 1)
    if kind == "code":
        approve(line, other_ref)  # Ops has no project copy for this card
    await handed(line, "a")
    before = line.state()
    assert await handed_refused(line, "b", ref=other_ref) == "ops_busy"
    assert line.state() == before
    other = copies.other_bot(None)[0]
    await handed(line, "b", ref=other_ref, bot_id=other)
    line.end_runs()
    await handed(line, "c", ref=other_ref)


@pytest.mark.parametrize("kind", KINDS)
async def test_ops_six_deliveries_a_rolling_day(copies: Copies, line: Line, kind: str) -> None:
    """A Bot with `MAX_OPS_RUNS_DAY` task runs started within `OPS_DAY_S` is `ops_capped`, from the
    line's own clock; the run that started a day ago is no longer counted; another Bot's runs are
    not."""
    assert (MAX_OPS_RUNS_DAY, OPS_DAY_S) == (6, 86_400)
    await ran_before(line, kind)
    task_rows(line, MAX_OPS_RUNS_DAY - 1)  # with the owner's Start, 6 task runs
    base = parse_stamp(now_iso())
    copies.sql("UPDATE card_runs SET started_at=?,ended_at=?", stamp(base), stamp(base))
    now = [base + timedelta(seconds=OPS_DAY_S - 0.001)]
    line.line = line.wired(now=lambda: stamp(now[0]))
    line.line.bind_hold(lambda: line.held, lambda: line.stops)
    review(line, kind)
    before = line.state()
    assert await handed_refused(line) == "ops_capped"
    assert line.state() == before and line.line.auto_cards() == frozenset()
    other = copies.other_bot(None)[0]
    await handed(line, "other", bot_id=other)  # counted per Bot
    line.end_runs()
    now[0] = base + timedelta(seconds=OPS_DAY_S)
    await handed(line)
    assert (own(line, OPS), "task", "live") in sessions(line)


@pytest.mark.parametrize("kind", KINDS)
async def test_ops_same_key_is_ops_given(copies: Copies, line: Line, kind: str) -> None:
    """A key hands a card to Ops once: its session held by a run or by a binding is `ops_given`
    whatever the run's state; a new key (the card's state changed) goes."""
    await ran_before(line, kind)
    review(line, kind)
    await handed(line)
    line.end_runs()
    before = line.state()
    assert await handed_refused(line) == "ops_given"
    assert line.state() == before
    copies.prepare(own(line, "bound"))  # a session of that key that has a binding and no run
    assert await handed_refused(line, "bound") == "ops_given"
    assert line.state() == before
    await handed(line, "next")
    assert (own(line, "next"), "task", "live") in sessions(line)


@pytest.mark.parametrize("kind", KINDS)
async def test_ops_replays_its_own_live_claim(copies: Copies, line: Line, kind: str) -> None:
    """A lost answer: the same session hands the card again and gets its claim, past the caps
    (its own live run makes the Bot busy). Only while the card is remembered as started by itself
    by that session and it was never prepared."""
    await ran_before(line, kind)
    review(line, kind)
    done = await handed(line)
    runs = line.runs()
    assert await handed(line) == done
    assert line.runs() == runs and len(line.line.auto_cards()) == 1
    line.line._forget((copies.wid, line.key))  # not remembered: no replay
    before = line.state()
    assert await handed_refused(line) == "ops_given"
    assert line.state() == before
    line.line._remember((copies.wid, line.key), own(line, OPS))
    copies.prepare(own(line, OPS))  # its chat opened: no replay, and the claim is still live
    assert await handed_refused(line) == "card_busy"
    line.end_runs()
    assert await handed_refused(line) == "ops_given"


@pytest.mark.parametrize("kind", KINDS)
async def test_ops_counts_against_the_cap_and_a_live_run_holds_the_card(
    copies: Copies, line: Line, kind: str
) -> None:
    """Cards started by themselves with a live run, `MAX_AUTO_CARDS` of them, leave Ops no place
    (`auto_full`); a card with a live run of another session is `card_held`."""
    assert MAX_AUTO_CARDS == 2
    ready(line, kind)
    refs = plains(line, MAX_AUTO_CARDS) if kind == "plain" else cards(line, MAX_AUTO_CARDS)
    for ref in refs:
        await line.start(ref=ref, auto=True)
    before = line.state()
    assert await handed_refused(line, bot_id=copies.other_bot(None)[0]) == "auto_full"
    assert line.state() == before
    line.end_runs()
    await line.start()  # the owner's Start: a live run holds the card
    before = line.state()
    assert await handed_refused(line, bot_id=copies.other_bot(None)[0]) == "card_held"
    assert line.state() == before


@pytest.mark.parametrize("kind", KINDS)
async def test_ops_skips_the_card_start_budget(copies: Copies, line: Line, kind: str) -> None:
    """A card with `MAX_CARD_STARTS` task runs (older than a day, so the day's cap is not what
    counts) is `auto_budget` for a start, and still goes to Ops, whose run is its ninth."""
    assert MAX_CARD_STARTS == 8
    await ran_before(line, kind)
    task_rows(line, MAX_CARD_STARTS - 1)  # the owner's Start and these are 8 task runs
    old = stamp(parse_stamp(now_iso()) - timedelta(seconds=2 * OPS_DAY_S))
    copies.sql("UPDATE card_runs SET started_at=?,ended_at=?", old, old)
    assert await keyed_refused(line, "start") == "auto_budget"
    done = await handed(line)
    assert (done["run_id"], own(line, OPS), "task", "live") in line.runs()
    assert len([run for run in line.runs() if run[2] == "task"]) == MAX_CARD_STARTS + 1


@pytest.mark.parametrize("kind", KINDS)
async def test_ops_gives_back_when_stop_all_lands_after_the_claim(
    copies: Copies, line: Line, kind: str
) -> None:
    """Stop all that lands once the claim holds: `auto_held`, and the never-prepared run is
    deleted whatever the card (a code card's link does not keep it, as it keeps a start's), the
    card forgotten, so the key is free again."""
    await ran_before(line, kind)
    review(line, kind)
    real = line.line._claim

    def claim_then_stop_all(*args: Any, **kwargs: Any) -> Any:
        claimed = real(*args, **kwargs)
        line.stops += 1  # Stop all lands once the claim holds
        return claimed

    line.line._claim = claim_then_stop_all  # type: ignore[method-assign]
    assert await handed_refused(line) == "auto_held"
    line.line._claim = real  # type: ignore[method-assign]
    assert line.line.auto_cards() == frozenset()
    assert [run for run in sessions(line) if run[0] == own(line, OPS)] == []
    assert not [run for run in line.runs() if run[3] == "live"]
    await handed(line)  # the key is free


@pytest.mark.parametrize("kind", KINDS)
async def test_stop_all_interrupts_an_ops_run(copies: Copies, line: Line, kind: str) -> None:
    """An Ops run is a card started by itself: Stop all interrupts the session that holds it."""
    await ran_before(line, kind)
    review(line, kind)
    await handed(line)
    assert await line.line.stop_auto() == 1
    assert line.interrupted == [own(line, OPS)]


@pytest.mark.parametrize("kind", KINDS)
async def test_ops_needs_its_keys_session_a_bot_of_the_vault_and_a_ready_profile(
    copies: Copies, line: Line, kind: str
) -> None:
    """Another session than the key's, or a key of another shape, is `invalid_body`; a Bot that is
    no Bot of the vault is `invalid_input`; the Bot's launch check refuses with its code. None of
    them writes."""
    await ran_before(line, kind)
    review(line, kind)
    before = line.state()
    wid, bot = copies.wid, copies.bot_id
    for call in (
        line.line.hand_to_ops(wid, REF, bot, ident(), key_of(OPS)),
        line.line.hand_to_ops(wid, REF, bot, own(line, OPS), "not-a-key"),
        line.line.hand_to_ops(wid, REF, bot, own(line, OPS), key_of(OPS).upper()),
        line.line.hand_to_ops(wid, "notes/Fix login.md", bot, own(line, OPS), key_of(OPS)),
        line.line.hand_to_ops(wid, REF, "not-an-id", own(line, OPS), key_of(OPS)),
    ):
        with pytest.raises(CodeError) as refusal:
            await call
        assert refusal.value.code == "invalid_body"
    assert await handed_refused(line, bot_id=ident()) == "invalid_input"
    line.launch = "model_unlisted"
    assert await handed_refused(line) == "model_unlisted"
    assert line.state() == before and line.line.auto_cards() == frozenset()


async def test_ops_of_a_code_card_runs_in_its_worktree_and_a_released_copy_is_refused_at_spawn(
    copies: Copies, line: Line
) -> None:
    """Ops makes no copy, but its task run reaches the card's worktree like any run of the card
    started after the copy's link: the spawn of its session resolves that copy, though it belongs
    to another Bot. Once the copy is released and settled, the spawn is refused `unavailable`
    and nothing is made in its place."""
    await ran_before(line, "code")
    review(line, "code")
    other, profile = copies.other_bot(None)
    await handed(line, bot_id=other)
    session_id = own(line, OPS)
    copies.prepare(session_id, bot=(other, profile))
    [row] = copies.rows()
    copy = await copies.resolve(session_id)
    assert copy is not None and Path(copy.path).name == row["worktree_id"]
    copies.sql(
        "UPDATE bot_code_copies SET state='released' WHERE worktree_id=?", row["worktree_id"]
    )
    assert copies.store.finish_release(row["worktree_id"])
    rows, bindings = copies.rows(), copies.bindings()
    await copies.refused(session_id, MSG_UNAVAILABLE)
    assert copies.rows() == rows and copies.bindings() == bindings


@pytest.mark.parametrize("kind", KINDS)
async def test_unclaim_keeps_an_ended_claim_as_the_cards_start_record(
    copies: Copies, line: Line, kind: str
) -> None:
    """A claim the card-run watch already ended (its chat never turned) stays a start: a late
    give-back deletes nothing, so a card whose older run was pruned meanwhile cannot start by
    itself again. A live, never-prepared claim is still given back."""
    ready(line, kind)
    session_id = ident()
    await line.start(session_id)
    line.end_runs()
    before = line.state()
    assert await line.unclaim(session_id) is False
    assert line.state() == before
    assert await line.checked(auto=True) == "card_started"
    if kind == "plain":
        plain(line, "working")
    else:
        line.card("working")
    live = ident()
    await line.start(live)
    assert await line.unclaim(live) is True
    assert [run for run in sessions(line) if run[0] == live] == []
