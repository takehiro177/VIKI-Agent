"""A handed card's keyed automatic Start (`CardLine.start(start_key=...)`, AC-6): the key derives
the session id (`keyed_session`), each key starts the card once, a card that ran before may start
again under a new key, a lost answer replays, a give-back frees the key, at most `MAX_CARD_STARTS`
task runs per card (`auto_budget`, the owner's Start has none), and an automatic Start of a code
card whose copy belongs to another Bot is `card_seat`. Plain and code cards both."""

from __future__ import annotations

import asyncio
import hashlib
import threading
from typing import Any

import pytest

from tests.profiles.test_bot_memory import rig as rig
from tests.profiles.test_profile_launch import ident
from tests.profiles.test_profile_launch import setup as setup
from tests.workspace_code.test_bot_code_create import Copies
from tests.workspace_code.test_bot_code_create import copies as copies
from tests.workspace_code.test_card_line import HANG_S, REF, Line, gated
from tests.workspace_code.test_card_line import line as line
from tests.workspace_code.test_card_line_plain import plain, vault
from tests.workspace_code.test_worktrees import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    needs_git,
)
from viki_agent.code.card_line import MAX_CARD_STARTS, keyed_session
from viki_agent.code.code_files import CodeError
from viki_agent.messaging import card_claims
from viki_agent.session import now_iso

pytestmark = needs_git

VAULT = "11111111-1111-4111-8111-111111111111"
KINDS = ["plain", "code"]


def key_of(text: str = "state") -> str:
    return hashlib.sha256(text.encode()).hexdigest()


def own(line: Line, text: str = "state", ref: str = REF) -> str:
    return keyed_session(line.copies.wid, ref, key_of(text))


async def keyed(
    line: Line,
    text: str = "state",
    *,
    bot_id: str | None = None,
    session_id: str | None = None,
    auto: bool = True,
    start_key: str | None = None,
    retry: bool = False,
) -> dict[str, Any]:
    return await line.line.start(
        line.copies.wid,
        REF,
        bot_id or line.copies.bot_id,
        session_id or own(line, text),
        auto=auto,
        start_key=key_of(text) if start_key is None else start_key,
        retry=retry,
    )


async def keyed_refused(line: Line, text: str = "state", **kwargs: Any) -> str:
    with pytest.raises(CodeError) as refusal:
        await keyed(line, text, **kwargs)
    return refusal.value.code


async def keyed_checked(
    line: Line, text: str = "state", *, bot_id: str | None = None, auto: bool = True
) -> str | None:
    """The dry run's first refusal for a keyed Start, None when it would claim; it wrote
    nothing."""
    before = (line.state(), line.line.auto_cards())
    try:
        await line.line.check(
            line.copies.wid, REF, bot_id or line.copies.bot_id, auto=auto, start_key=key_of(text)
        )
    except CodeError as refusal:
        code: str | None = refusal.code
    else:
        code = None
    assert (line.state(), line.line.auto_cards()) == before
    return code


async def ran_before(line: Line, kind: str) -> str:
    """A card an owner's Start ran, its run ended, with the automatic switch on: the state a
    Bot hands a card on from. Its session."""
    if kind == "plain":
        plain(line)
        vault(line)
    else:
        line.switch()
    session_id = ident()
    await line.start(session_id)
    line.end_runs()
    return session_id


def task_rows(line: Line, count: int) -> None:
    """`count` more ended task runs of the card, of sessions that never opened a chat."""
    for _ in range(count):
        stamp = now_iso()
        line.copies.sql(
            "INSERT INTO card_runs(run_id,workspace_id,bot_id,session_id,thread_id,"
            "card_key,ref,kind,review_key,state,started_at,ended_at) VALUES "
            "(?,?,?,?,NULL,?,?,'task',NULL,'ended',?,?)",
            ident(), line.copies.wid, line.copies.bot_id, ident(), line.key, REF, stamp, stamp,
        )  # fmt: skip


def test_keyed_session_vector() -> None:
    """The window derives the same id (`kanbanLine`/`cardStarts` pin the same vector)."""
    assert (
        keyed_session(VAULT, "kanban/Write the brief.md", key_of("state"))
        == "b6cc85f9-dcc4-4280-987d-ce76843dde06"
    )
    assert key_of("state") == "4ba69735ca53765ed6a709edb56c6ea236b7193a3b29a6b390c346f0f4340e4e"
    for one, other in (
        (("a", "b", "c"), ("a", "b", "d")),
        (("a", "b", "c"), ("a", "bc", "")),
        (("a", "b", "c"), ("x", "b", "c")),
    ):
        assert keyed_session(*one) != keyed_session(*other)


async def test_a_keyed_start_and_retry_need_the_owners_first_start(line: Line) -> None:
    plain(line)
    assert await keyed_checked(line) == "auto_unapproved"
    assert await keyed_refused(line) == "auto_unapproved"
    assert await keyed_refused(line, retry=True) == "auto_unapproved"
    assert line.approvals() == line.runs() == []


async def test_an_automatic_start_cannot_overtake_an_owners_claim(
    line: Line, monkeypatch: pytest.MonkeyPatch
) -> None:
    plain(line)
    claimed = threading.Event()
    finish = threading.Event()
    claim = card_claims.claim_task

    def pause_owner(*args: Any, **kwargs: Any) -> tuple[str, bool]:
        result = claim(*args, **kwargs)
        claimed.set()
        assert finish.wait(HANG_S)
        return result

    monkeypatch.setattr(card_claims, "claim_task", pause_owner)
    owner = asyncio.create_task(line.start())
    try:
        assert await asyncio.to_thread(claimed.wait, HANG_S)
        assert await keyed_checked(line) == "auto_unapproved"
    finally:
        finish.set()
        await owner
    assert await keyed_refused(line) == "card_held"
    assert len(line.approvals()) == len(line.runs()) == 1


async def test_the_claim_rechecks_approval_after_admission(
    line: Line, monkeypatch: pytest.MonkeyPatch
) -> None:
    await ran_before(line, "plain")
    assert await keyed_checked(line) is None
    claim = line.line._claim

    def after_removal(*args: Any, **kwargs: Any) -> Any:
        line.copies.sql("DELETE FROM card_approvals")
        return claim(*args, **kwargs)

    monkeypatch.setattr(line.line, "_claim", after_removal)
    before = line.runs()
    assert await keyed_refused(line) == "auto_unapproved"
    assert line.runs() == before
    assert not line.line.auto_cards()


@pytest.mark.parametrize("kind", KINDS)
async def test_keyed_start_claims_under_its_derived_session(
    copies: Copies, line: Line, kind: str
) -> None:
    """A card that ran before starts again under a key: the first-start rule does not apply to a
    key, while a start with no key is still `card_started`."""
    await ran_before(line, kind)
    before = line.state()
    assert await line.refused(auto=True) == "card_started"
    assert line.state() == before
    assert await keyed_checked(line) is None
    started = await keyed(line)
    assert (own(line), "task", "live") in [run[1:] for run in line.runs()]
    assert line.line.auto_cards() == frozenset({(copies.wid, line.key)})
    assert started["made"] is False
    assert (started["worktree_id"] is None) == (kind == "plain")
    assert len(line.links()) == (0 if kind == "plain" else 1)
    assert line.notified[-1] == copies.wid  # the watch took the claimed run


@pytest.mark.parametrize("kind", KINDS)
async def test_keyed_start_with_another_session_is_invalid_body(
    copies: Copies, line: Line, kind: str
) -> None:
    await ran_before(line, kind)
    before = line.state()
    assert await keyed_refused(line, session_id=ident()) == "invalid_body"
    assert await keyed_refused(line, session_id=own(line, "other")) == "invalid_body"
    for bad in ("", "A" * 64, "a" * 63, "a" * 65, "g" * 64, key_of().upper()):
        assert await keyed_refused(line, session_id=own(line), start_key=bad) == "invalid_body"
    assert line.state() == before and line.line.auto_cards() == frozenset()
    with pytest.raises(CodeError) as refusal:  # the dry run shapes the key the same way
        await line.line.check(copies.wid, REF, copies.bot_id, auto=True, start_key="x" * 64)
    assert refusal.value.code == "invalid_body"


@pytest.mark.parametrize("kind", KINDS)
async def test_start_key_without_auto_is_invalid_body(
    copies: Copies, line: Line, kind: str
) -> None:
    await ran_before(line, kind)
    before = line.state()
    assert await keyed_refused(line, auto=False) == "invalid_body"
    with pytest.raises(CodeError) as refusal:
        await line.line.check(copies.wid, REF, copies.bot_id, start_key=key_of())
    assert refusal.value.code == "invalid_body"
    with pytest.raises(CodeError) as refusal:
        await line.line.check(copies.wid, REF, copies.bot_id, auto=True, start_key="short")
    assert refusal.value.code == "invalid_body"
    assert line.state() == before and line.line.auto_cards() == frozenset()


@pytest.mark.parametrize("kind", KINDS)
async def test_the_same_key_starts_once(copies: Copies, line: Line, kind: str) -> None:
    """Once a run holds the key's session and it is no longer the live claim of that session, the
    key is `card_started`, for Start and for the dry run; a new key starts the card again."""
    await ran_before(line, kind)
    await keyed(line)
    line.end_runs()
    before = line.state()
    assert await keyed_checked(line) == "card_started"
    assert await keyed_refused(line) == "card_started"
    assert line.state() == before
    assert await keyed_checked(line, "next") is None
    await keyed(line, "next")
    assert (own(line, "next"), "task", "live") in [run[1:] for run in line.runs()]
    assert len([run for run in line.runs() if run[2] == "task"]) == 3


@pytest.mark.parametrize("kind", KINDS)
async def test_a_live_key_of_another_card_is_card_started(
    copies: Copies, line: Line, kind: str
) -> None:
    """A derived id another card's run holds is no replay for this card."""
    await ran_before(line, kind)
    stamp = now_iso()
    copies.sql(
        "INSERT INTO card_runs(run_id,workspace_id,bot_id,session_id,thread_id,"
        "card_key,ref,kind,review_key,state,started_at,ended_at) VALUES "
        "(?,?,?,?,NULL,?,?,'task',NULL,'live',?,NULL)",
        ident(), copies.wid, copies.bot_id, own(line), "d" * 64, "kanban/Other.md", stamp,
    )  # fmt: skip
    line.line._remember((copies.wid, line.key), own(line))  # all but the card holds
    assert await keyed_checked(line) == "card_started"
    assert await keyed_refused(line) == "card_started"


@pytest.mark.parametrize("kind", KINDS)
@pytest.mark.parametrize("pruned", [False, True])
async def test_a_bound_derived_session_is_card_started_after_prune(
    copies: Copies, line: Line, kind: str, pruned: bool
) -> None:
    """The key's session opened a chat (a `session_profile_bindings` row), so it is a start even
    when its run row was pruned, and a replay of it is refused (a live run included)."""
    await ran_before(line, kind)
    await keyed(line)
    copies.prepare(own(line))
    if pruned:
        copies.sql("DELETE FROM card_runs WHERE session_id=?", own(line))
    before = line.state()
    assert await keyed_checked(line) == "card_started"
    if not pruned:  # a live claim's failed replay answers card_busy, as the first start's does
        assert await keyed_refused(line) == "card_busy"
        with pytest.raises(CodeError) as refusal:  # the claim's own write: a prepared replay
            await asyncio.to_thread(
                line.line._claim,
                copies.bot_id,
                own(line),
                REF,
                (copies.wid, line.key, None),
                project_start=kind == "code",
                auto=True,
                start_key=key_of(),
            )
        assert refusal.value.code == "card_started"
        line.end_runs()
        before = line.state()
    assert await keyed_refused(line) == "card_started"
    assert line.state() == before


@pytest.mark.parametrize("kind", KINDS)
async def test_a_lost_keyed_answer_replays(copies: Copies, line: Line, kind: str) -> None:
    await ran_before(line, kind)
    started = await keyed(line)
    runs = line.runs()
    assert await keyed(line) == {**started, "made": False}
    assert line.runs() == runs and len(line.line.auto_cards()) == 1
    # Only the key's own session replays: it must be remembered as started by itself.
    line.line._forget((copies.wid, line.key))
    assert await keyed_refused(line) == "card_started"


@pytest.mark.parametrize("kind", KINDS)
async def test_a_given_back_keyed_claim_frees_its_key(
    copies: Copies, line: Line, kind: str
) -> None:
    await ran_before(line, kind)
    await keyed(line)
    assert await line.unclaim(own(line)) is True
    assert line.line.auto_cards() == frozenset()
    assert await keyed_checked(line) is None
    again = await keyed(line)
    assert (again["run_id"], own(line), "task", "live") in line.runs()


@pytest.mark.parametrize("kind", KINDS)
async def test_the_ninth_task_run_is_auto_budget(copies: Copies, line: Line, kind: str) -> None:
    """The card has 1 task run (the owner's); 6 more make 7 and a key still starts, then it
    waits at 8. The owner's Start is not counted against, nor are other kinds of run, nor the key's
    own session (a replay at the edge)."""
    assert MAX_CARD_STARTS == 8
    await ran_before(line, kind)
    task_rows(line, 6)
    stamp = now_iso()
    copies.sql(  # a routine run is no task run
        "INSERT INTO card_runs(run_id,workspace_id,bot_id,session_id,thread_id,"
        "card_key,ref,kind,review_key,state,started_at,ended_at) VALUES "
        "(?,?,?,?,NULL,?,?,'routine',NULL,'ended',?,?)",
        ident(), copies.wid, copies.bot_id, ident(), line.key, REF, stamp, stamp,
    )  # fmt: skip
    assert await keyed_checked(line) is None
    started = await keyed(line)  # the 8th task run
    assert await keyed(line) == {**started, "made": False}  # its own row is not counted
    line.end_runs()  # 8 task runs now: the owner's, 6 more and the key's
    for text in ("a", "b"):
        before = line.state()
        assert await keyed_checked(line, text) == "auto_budget"
        assert await keyed_refused(line, text) == "auto_budget"
        assert line.state() == before and line.line.auto_cards() == frozenset(
            {(copies.wid, line.key)}
        )
    assert (await line.start())["run_id"]  # the owner's Start has no budget


@pytest.mark.parametrize("kind", KINDS)
async def test_a_code_card_for_another_bot_is_card_seat(
    copies: Copies, line: Line, kind: str
) -> None:
    if kind == "plain":  # a plain card has no copy: any Bot may take it
        await ran_before(line, kind)
        other = copies.other_bot(None)[0]
        assert await keyed_checked(line, bot_id=other) is None
        await keyed(line, bot_id=other)
        return
    await ran_before(line, kind)
    other = copies.other_bot(copies.folder)[0]
    before = line.state()
    assert await keyed_checked(line, bot_id=other) == "card_seat"
    assert await keyed_refused(line, bot_id=other) == "card_seat"
    assert line.state() == before and line.line.auto_cards() == frozenset()
    assert await keyed_checked(line) is None  # the copy's own Bot goes on
    # Not only a keyed start: a first automatic start of a card whose given-back claim left the
    # copy with the first Bot is the first Bot's too.
    await keyed(line)
    assert await line.unclaim(own(line)) is True
    copies.sql("DELETE FROM card_runs")  # the card reads never started again
    assert await line.checked(bot_id=other, auto=True) == "card_seat"
    assert await line.refused(bot_id=other, auto=True) == "card_seat"
    assert await line.checked(auto=True) is None
    # The owner's Start is not the automatic one: any Bot may take the card there.
    assert await line.checked(bot_id=other) is None


async def test_card_seat_comes_before_a_released_copy_is_rebound(
    copies: Copies, line: Line
) -> None:
    """A copy kept for its open pull request and released is the Bot's who made it: another
    Bot's automatic start waits for the owner (the claim binds nothing)."""
    await ran_before(line, "code")
    line.card("done")
    released = await line.release()
    assert len(released["released"]) == 1
    line.card("todo")
    other = copies.other_bot(copies.folder)[0]
    before = line.state()
    assert await keyed_checked(line, bot_id=other) == "card_seat"
    assert await keyed_refused(line, bot_id=other) == "card_seat"
    assert line.state() == before
    await keyed(line)  # its own Bot rebinds the kept copy
    found = copies.store.card_copy(copies.wid, line.key)
    assert found is not None and (found["state"], found["session_id"]) == ("bound", own(line))


async def test_a_copy_another_bot_made_after_admission_is_card_seat(
    copies: Copies, line: Line
) -> None:
    """The other Bot's Start made the card's copy and ended its run between this automatic Start's
    admission and its claim: `_copy` refuses it, the claim goes back and the copy stays bound as
    it was."""
    await ran_before(line, "code")
    line.line._admit = lambda *args: (copies.folder, None)  # type: ignore[method-assign]
    other = copies.other_bot(copies.folder)[0]
    copies.sql("UPDATE bot_code_copies SET bot_id=?", other)  # the copy is the other Bot's
    before = (copies.rows(), copies.bindings(), line.links())
    assert [binding["bot_id"] for binding in before[1]] == [other]
    assert await keyed_refused(line) == "card_seat"
    assert not [run for run in line.runs() if run[3] == "live"]
    assert (copies.rows(), copies.bindings(), line.links()) == before
    assert line.line.auto_cards() == frozenset()


@pytest.mark.parametrize("kind", KINDS)
async def test_two_keys_at_once_start_the_card_once(copies: Copies, line: Line, kind: str) -> None:
    """The claim's one write holds the card: two keyed Starts of one card at once, one claims and
    the other finds the card held."""
    await ran_before(line, kind)
    gated(line, 2)

    async def one(text: str) -> tuple[str, str]:
        try:
            await keyed(line, text)
        except CodeError as refusal:
            return text, refusal.code
        return text, "started"

    results = dict(await asyncio.gather(one("a"), one("b")))
    assert sorted(results.values()) == ["card_held", "started"]
    assert len([run for run in line.runs() if run[3] == "live"]) == 1
    # The refused claim leaves the holder remembered as started by itself.
    winner = next(text for text, code in results.items() if code == "started")
    assert line.line._remembered_by((copies.wid, line.key), own(line, winner))


@pytest.mark.parametrize("kind", KINDS)
async def test_the_claims_own_write_checks_the_key_and_the_budget(
    copies: Copies, line: Line, kind: str
) -> None:
    """The claim's write rereads the rule, as a start whose admission ran before another claim
    committed would meet it: a held key is `card_started`, a full card `auto_budget`."""
    await ran_before(line, kind)
    card = (copies.wid, line.key, None)

    async def claim(text: str) -> str:
        with pytest.raises(CodeError) as refusal:
            await asyncio.to_thread(
                line.line._claim,
                copies.bot_id,
                own(line, text),
                REF,
                card,
                project_start=kind == "code",
                auto=True,
                start_key=key_of(text),
            )
        return refusal.value.code

    await keyed(line)
    line.end_runs()
    assert await claim("state") == "card_started"
    task_rows(line, 6)  # 1 owner's + 1 keyed + 6 = 8 task runs
    assert await claim("next") == "auto_budget"
    assert not any(run[1] == own(line, "next") for run in line.runs())
