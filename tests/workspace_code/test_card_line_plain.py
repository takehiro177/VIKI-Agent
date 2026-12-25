"""A plain card's Start (`CardLine`): a card with a status and no `project/` tag is worked in the
vault, so the owner's Start and the window's automatic Start claim its task run and make no copy
or link. The automatic one needs approval, a vault outside `bots.manual_vaults`, holds,
the first-start rule and the cap of 2 shared with code cards; a card with any `worktree_cards`
link is `card_changed` (AC-3, AC-4)."""

from __future__ import annotations

import asyncio
import dataclasses
import json
import uuid
from typing import Any

import pytest

from tests.profiles.test_bot_memory import rig as rig
from tests.profiles.test_profile_launch import ident
from tests.profiles.test_profile_launch import setup as setup
from tests.workspace_code.test_bot_code_create import Copies
from tests.workspace_code.test_bot_code_create import copies as copies
from tests.workspace_code.test_card_line import REF, Line, cards, gated, outcome
from tests.workspace_code.test_card_line import line as line
from tests.workspace_code.test_worktrees import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    needs_git,
)
from viki_agent.app.settings import SettingsError
from viki_agent.automation.kanban import card_key
from viki_agent.code.card_line import MAX_AUTO_CARDS
from viki_agent.messaging import card_runs
from viki_agent.session import now_iso

pytestmark = needs_git

PLAIN = "owner/research"
NEWER = "2099-01-01T00:00:00.000Z"  # later than any run the test starts itself


def vault(line: Line, on: bool = True) -> None:
    """The vault lets its Bots work on their own, or is in `bots.manual_vaults` and does not."""
    settings = line.copies.launch.settings
    revision = settings.read().document.revision
    value = json.dumps([] if on else [line.copies.wid])
    settings.patch(ident(), revision, {"bots.manual_vaults": value})


def unreadable_list(line: Line) -> None:
    """A stored `bots.manual_vaults` value the schema refuses (a hand edit, or a newer build's
    list after a rollback), planted past `patch`'s own check."""
    vault(line)
    settings = line.copies.launch.settings
    with settings._store._connection(write=True) as connection:
        connection.execute(
            "UPDATE settings SET document=? WHERE scope='app'",
            (json.dumps({"bots.manual_vaults": "not json"}),),
        )


def plain(line: Line, status: str = "todo", ref: str = REF) -> None:
    line.card(status, PLAIN, ref)


def approve(line: Line, ref: str = REF) -> None:
    """A card approved at upgrade whose earlier run is no longer present."""
    wid = line.copies.wid
    line.copies.sql("INSERT INTO card_approvals VALUES (?,?,?)", wid, card_key(wid, ref), now_iso())


def plains(line: Line, count: int) -> list[str]:
    """`count` more approved todo plain cards, beside `REF`."""
    refs = [f"kanban/Plain {n}.md" for n in range(count)]
    for ref in refs:
        plain(line, ref=ref)
        approve(line, ref)
    return refs


def nothing_made(line: Line) -> bool:
    copies = line.copies
    return line.links() == [] and copies.rows() == [] and copies.bindings() == []


@pytest.mark.parametrize("status", ["todo", "working"])
async def test_the_owners_start_of_a_plain_card_claims_a_run_and_makes_no_copy(
    copies: Copies, line: Line, status: str
) -> None:
    plain(line, status)
    assert await line.checked() is None  # the dry run reads it ready too
    session_id = ident()
    started = await line.start(session_id)
    assert started == {
        "run_id": started["run_id"],
        "worktree_id": None,
        "branch": None,
        "made": False,
    }
    assert line.runs() == [(started["run_id"], session_id, "task", "live")]
    assert nothing_made(line)
    assert copies.store.bot_code_baseline(copies.folder) is None
    assert line.notified == [copies.wid]  # the watch took the claimed run
    assert line.line.auto_cards() == frozenset()


async def test_a_plain_card_in_review_is_card_changed_for_start_and_the_dry_run(
    line: Line,
) -> None:
    plain(line, "review")
    assert await line.checked() == "card_changed"
    before = line.state()
    assert await line.refused() == "card_changed"
    assert line.state() == before
    assert line.notified == []


async def test_an_owners_plain_start_is_given_back_by_unclaim(line: Line) -> None:
    plain(line)
    session_id = ident()
    await line.start(session_id)
    assert await line.unclaim(session_id) is True
    assert line.runs() == [] and nothing_made(line)
    assert (await line.start())["worktree_id"] is None  # the card is free again


@pytest.mark.parametrize(
    "case",
    [
        "off",
        "project_switch_only",
        "list_unreadable",
        "read_only",
        "settings_unreadable",
        "settings_unwired",
    ],
)
async def test_an_automatic_plain_start_needs_the_vault_switch(
    copies: Copies, line: Line, monkeypatch: pytest.MonkeyPatch, case: str
) -> None:
    plain(line)
    if case == "off":
        vault(line, False)
    elif case == "project_switch_only":
        vault(line, False)
        line.switch()  # the card's project switch does not count for a plain card
    elif case == "list_unreadable":
        unreadable_list(line)
    elif case == "read_only":
        vault(line)
        real = copies.launch.settings.read

        def read_only() -> Any:
            found = real()
            document = dataclasses.replace(found.document, read_only=True)
            return dataclasses.replace(found, document=document)

        monkeypatch.setattr(copies.launch.settings, "read", read_only)
    elif case == "settings_unreadable":
        vault(line)

        def unreadable() -> Any:
            raise SettingsError("storage_unavailable")

        monkeypatch.setattr(copies.launch.settings, "read", unreadable)
    else:
        line.line = line.wired(settings=None)
        line.line.bind_hold(lambda: False, lambda: 0)
    assert await line.checked(auto=True) == "auto_vault_off"
    before = line.state()
    assert await line.refused(auto=True) == "auto_vault_off"
    assert line.state() == before
    assert line.line.auto_cards() == frozenset()
    assert line.notified == []
    assert await line.checked() is None  # the owner's Start is not behind the switch


async def test_an_automatic_plain_start_needs_no_setting_by_default(
    copies: Copies, line: Line
) -> None:
    plain(line)  # no `bots.manual_vaults` stored: the vault's Bots work on their own
    approve(line)
    assert await line.checked(auto=True) is None
    session_id = ident()
    started = await line.start(session_id, auto=True)
    assert line.runs() == [(started["run_id"], session_id, "task", "live")]
    assert line.line.auto_cards() == frozenset({(copies.wid, line.key)})


async def test_an_automatic_plain_start_with_the_vault_on_starts_and_is_remembered(
    copies: Copies, line: Line
) -> None:
    plain(line)
    approve(line)
    vault(line)
    assert await line.checked(auto=True) is None
    session_id = ident()
    started = await line.start(session_id, auto=True)
    assert (started["worktree_id"], started["branch"], started["made"]) == (None, None, False)
    assert line.runs() == [(started["run_id"], session_id, "task", "live")]
    assert nothing_made(line)
    assert line.line.auto_cards() == frozenset({(copies.wid, line.key)})
    assert line.notified == [copies.wid]
    # A lost answer: the same session replays its own claim.
    assert await line.start(session_id, auto=True) == started
    assert len(line.runs()) == 1


async def test_an_automatic_plain_start_needs_a_todo_card(line: Line) -> None:
    plain(line, "working")
    vault(line)
    assert await line.checked(auto=True) == "card_changed"
    assert await line.refused(auto=True) == "card_changed"
    assert line.runs() == []


async def test_an_automatic_plain_start_is_held_while_the_owners_start_works(line: Line) -> None:
    plain(line)
    vault(line)
    line.held = True
    assert await line.checked(auto=True) == "auto_held"
    assert await line.checked() is None
    before = line.state()
    assert await line.refused(auto=True) == "auto_held"
    assert line.state() == before
    assert (await line.start())["worktree_id"] is None


async def test_a_plain_card_that_started_before_is_card_started(line: Line) -> None:
    plain(line)
    approve(line)
    vault(line)
    await line.start(auto=True)
    line.end_runs()
    assert await line.checked(auto=True) == "card_started"
    before = line.state()
    assert await line.refused(auto=True) == "card_started"
    assert line.state() == before
    assert (await line.start())["worktree_id"] is None  # the owner's Resume is not behind it


async def test_a_stopped_plain_card_stays_started_after_its_runs_are_pruned(
    copies: Copies, line: Line
) -> None:
    """A vault card has no link, so its newest task run is its only record that it started: prune
    past the cap keeps it, and after a restart the card still waits for the owner's Start."""
    plain(line)
    approve(line)
    vault(line)
    await line.start(auto=True)
    line.end_runs()
    with copies.store._connection(write=True) as connection:
        (bot_id,) = connection.execute("SELECT bot_id FROM card_runs").fetchone()
        for n in range(card_runs.MAX_CARD_RUNS):
            ref = f"kanban/Other {n}.md"
            connection.execute(
                "INSERT INTO card_runs(run_id,workspace_id,bot_id,session_id,thread_id,"
                "card_key,ref,kind,review_key,state,started_at,ended_at) VALUES "
                "(?,?,?,?,?,?,?,?,?,?,?,?)",
                (
                    str(uuid.uuid4()), copies.wid, bot_id, str(uuid.uuid4()), str(uuid.uuid4()),
                    card_key(copies.wid, ref), ref, "thread", None, "ended", NEWER, NEWER,
                ),
            )  # fmt: skip
        card_runs.prune(connection, copies.wid)
    assert [run[2:] for run in line.runs() if run[2] == "task"] == [("task", "ended")]
    line.line._auto.clear()  # an app restart: the server's memory of its automatic starts is gone
    assert await line.checked(auto=True) == "card_started"
    before = line.state()
    assert await line.refused(auto=True) == "card_started"
    assert line.state() == before
    assert (await line.start())["worktree_id"] is None  # the owner's Start is not behind it


async def test_two_automatic_plain_starts_fill_the_cap(copies: Copies, line: Line) -> None:
    assert MAX_AUTO_CARDS == 2
    vault(line)
    plain(line)
    first, second = plains(line, 2)
    approve(line)
    await line.start(ref=REF, auto=True)
    await line.start(ref=first, auto=True)
    assert await line.checked(ref=second, auto=True) == "auto_full"
    before = line.state()
    assert await line.refused(ref=second, auto=True) == "auto_full"
    assert line.state() == before
    assert await line.checked(ref=second) is None  # the owner's Start has no cap
    assert line.line.auto_cards() == frozenset(
        {(copies.wid, line.key), (copies.wid, card_key(copies.wid, first))}
    )


async def test_code_and_plain_cards_share_the_cap(copies: Copies, line: Line) -> None:
    vault(line)
    line.switch()
    (code,) = cards(line, 1)
    plain_first, plain_second = plains(line, 2)
    await line.start(ref=REF, auto=True)  # a code card
    started = await line.start(ref=plain_first, auto=True)
    assert await line.checked(ref=plain_second, auto=True) == "auto_full"
    assert await line.checked(ref=code, auto=True) == "auto_full"
    copies.sql(
        "UPDATE card_runs SET state='ended',ended_at=? WHERE run_id=?", now_iso(), started["run_id"]
    )
    assert await line.checked(ref=plain_second, auto=True) is None
    assert (await line.start(ref=plain_second, auto=True))["made"] is False


async def test_three_automatic_plain_starts_at_once_start_two(line: Line) -> None:
    vault(line)
    refs = [REF, *plains(line, 2)]
    plain(line)
    approve(line)
    gated(line, 3)
    results = await asyncio.gather(*(outcome(line, ref=ref, auto=True) for ref in refs))
    assert sorted(results) == ["auto_full", "started", "started"]
    assert len([run for run in line.runs() if run[3] == "live"]) == 2


async def test_a_failed_automatic_plain_start_leaves_no_run(
    line: Line, monkeypatch: pytest.MonkeyPatch
) -> None:
    plain(line)
    approve(line)
    vault(line)
    monkeypatch.setattr(line.line, "_still_admitted", lambda admitted: False)
    assert await line.refused(auto=True) == "auto_held"
    assert line.runs() == [] and nothing_made(line)
    assert line.line.auto_cards() == frozenset()
    assert line.notified == []
    monkeypatch.undo()
    session_id = ident()
    started = await line.start(session_id, auto=True)  # the card still reads never started
    assert line.runs() == [(started["run_id"], session_id, "task", "live")]


async def test_a_plain_card_with_a_link_is_card_changed_for_the_owner(
    copies: Copies, line: Line
) -> None:
    """A card that had a Bot worktree and lost its project tag keeps its link, any copy state."""
    await line.start()  # a code Start: a copy and a link
    line.end_runs()
    plain(line, "working")
    assert await line.checked() == "card_changed"
    before = line.state()
    assert await line.refused() == "card_changed"
    assert line.state() == before
    copies.sql("UPDATE bot_code_copies SET state='former'")  # a settled copy still counts
    assert await line.refused() == "card_changed"


async def test_a_plain_card_with_a_given_back_link_is_card_changed_for_an_automatic_start(
    line: Line,
) -> None:
    """A given-back code claim leaves a link that does not count as started (`card_started`), so
    the link itself refuses the plain card."""
    vault(line)
    session_id = ident()
    await line.start(session_id)
    assert await line.unclaim(session_id) is True
    assert len(line.links()) == 1
    plain(line)
    approve(line)
    assert await line.checked(auto=True) == "card_changed"
    before = line.state()
    assert await line.refused(auto=True) == "card_changed"
    assert line.state() == before
    assert line.line.auto_cards() == frozenset()


async def test_a_plain_start_of_an_unknown_bot_is_invalid_input(line: Line) -> None:
    plain(line)
    assert await line.checked(bot_id=ident()) == "invalid_input"
    assert await line.refused(bot_id=ident()) == "invalid_input"
