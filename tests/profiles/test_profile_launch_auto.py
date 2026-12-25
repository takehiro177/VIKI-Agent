"""A Bot's Kanban card task, check and fix sessions are prepared in auto mode while their card's
project lets its Bots work on their own (`bots.auto_projects`), and every later start rechecks
that switch (`validate_launch`), refusing `auto_off` once it is off unless the default mode is
auto itself (AC-3, AC-4)."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from tests.profiles.test_bot_code_preview import Bot
from tests.profiles.test_bot_code_preview import granted as granted
from tests.profiles.test_bot_code_preview import rig as rig
from tests.profiles.test_bot_code_preview import setup as setup
from tests.profiles.test_bot_code_provenance import main_bot
from tests.profiles.test_profile_document import document
from tests.profiles.test_profile_launch import ident
from tests.workspace_code.test_bot_code_card import Card
from tests.workspace_code.test_bot_code_card import card as card
from tests.workspace_code.test_bot_code_create import Copies
from tests.workspace_code.test_bot_code_create import copies as copies
from tests.workspace_code.test_worktrees import (
    _empty_git_environment,  # noqa: F401 (autouse: no developer Git config)
    needs_git,
)
from viki_agent.app.settings import SettingsError
from viki_agent.automation.kanban import card_key
from viki_agent.code.bot_code import MSG_UNAVAILABLE
from viki_agent.messaging import card_claims, card_runs
from viki_agent.messaging.bot_threads import BotThreadService
from viki_agent.profiles.service import ProfileError
from viki_agent.session import now_iso
from viki_agent.storage import StateError

REF = "kanban/Fix login.md"
REVIEW = "b" * 64
KINDS = ("task", "check", "fix")


def settings(bot: Bot, **changes: object) -> None:
    current = bot.service.settings.read().document.revision
    bot.service.settings.patch(ident(), current, changes)


def switch(bot: Bot, on: bool) -> None:
    settings(bot, **{"bots.auto_projects": json.dumps([bot.folder] if on else [])})


def card_copy(bot: Bot, session_id: str, *, author: str | None = None) -> None:
    """The card `REF`'s copy in the Bot's granted folder, bound to its task session."""
    worktree_id, stamp = ident(), now_iso()
    bot.service.store.insert_bot_copy(
        {
            "worktree_id": worktree_id,
            "workspace_id": bot.folder,
            "path": str(bot.tmp_path / "worktrees" / worktree_id),
            "branch": "viki/bot-20261206-abcdef",
            "base_oid": "a" * 40,
            "state": "creating",
            "created_at": stamp,
            "updated_at": stamp,
        },
        {
            "worktree_id": worktree_id,
            "workspace_id": bot.folder,
            "bot_id": author or bot.bot_id,
            "session_id": session_id,
            "thread_id": None,
            "state": "bound",
            "created_at": stamp,
        },
        limit=32,
        card={"vault_id": bot.wid, "card_ref": REF, "card_key": card_key(bot.wid, REF)},
    )
    bot.service.store.update_worktree_state(worktree_id, "creating", "ready", stamp)


def claim(bot: Bot, kind: str) -> str:
    """A fresh session the window claimed for the card's `kind` run, as Start (task) and the
    card's check and fix buttons do before they prepare it: the task's copy made first, and each
    earlier run ended."""
    task = ident()
    # Keep the Bot under test in its own seat for the requested run.
    author = other_bot(bot)[0] if kind == "check" else bot.bot_id
    verifier = other_bot(bot)[0] if kind == "fix" else bot.bot_id
    with bot.service.store._connection(write=True) as connection:
        run, _ = card_claims.claim_task(
            connection, bot_id=author, session_id=task, ref=REF, now=now_iso()
        )
    card_copy(bot, task, author=author)
    if kind == "task":
        return task
    session_id = task
    for step in ("check", "fix")[: KINDS.index(kind)]:
        session_id = ident()
        with bot.service.store._connection(write=True) as connection:
            assert card_runs.set_live(connection, run, False, now_iso())
            run, _ = card_claims.claim_run(
                connection,
                bot_id=verifier if step == "check" else author,
                session_id=session_id,
                ref=REF,
                kind=step,  # type: ignore[arg-type]
                review_key=REVIEW,
                now=now_iso(),
            )
    return session_id


def mode(bot: Bot, session_id: str) -> str:
    return bot.state.prefs(session_id).mode


def start(bot: Bot, session_id: str) -> None:
    bot.service.validate_launch(session_id, bot.state.prefs(session_id))


def refusal(bot: Bot, session_id: str) -> str:
    with pytest.raises(ProfileError) as caught:
        start(bot, session_id)
    return caught.value.code


# --- Prepare (AC-3) ------------------------------------------------------------------------------


@pytest.mark.parametrize("kind", KINDS)
def test_a_card_session_of_an_unpinned_bot_in_a_switched_on_project_is_auto(
    granted: Bot, kind: str
) -> None:
    switch(granted, True)
    session_id = granted.prepare(claim(granted, kind))
    assert mode(granted, session_id) == "auto"
    review = granted.review(session_id)
    assert review["launchable"] and review["prefs"]["mode"] == "auto"
    start(granted, session_id)


@pytest.mark.parametrize("kind", KINDS)
def test_a_card_session_in_a_switched_off_project_keeps_the_default_mode(
    granted: Bot, kind: str
) -> None:
    switch(granted, False)
    session_id = granted.prepare(claim(granted, kind))
    assert mode(granted, session_id) == "default"
    start(granted, session_id)


def test_another_projects_switch_does_not_reach_this_card(granted: Bot) -> None:
    settings(granted, **{"bots.auto_projects": json.dumps([ident()])})
    assert mode(granted, granted.prepare(claim(granted, "task"))) == "default"


def test_a_pinned_mode_wins_over_the_switch(granted: Bot) -> None:
    pinned = document()
    pinned["runtime"]["permission_mode"] = "plan"
    granted.service.profiles.revise(granted.pid, ident(), 1, pinned)
    switch(granted, True)
    session_id = claim(granted, "task")
    granted.service.prepare(
        granted.pid, ident(), session_id, 2, granted.wid, granted.bot_id,
        launch_origin="interactive",
    )  # fmt: skip
    assert mode(granted, session_id) == "plan"


@pytest.mark.parametrize("origin", ["unknown", "routine"])
def test_a_session_not_prepared_interactively_is_not_auto(granted: Bot, origin: str) -> None:
    switch(granted, True)
    assert mode(granted, granted.prepare(claim(granted, "task"), origin=origin)) == "default"


def test_the_main_chat_and_its_own_copy_are_not_auto(granted: Bot) -> None:
    switch(granted, True)
    claim(granted, "task")
    granted.copy(granted.chat)  # the Bot's own chat copy, linked to no card
    assert mode(granted, granted.prepare(granted.chat)) == "default"


def test_a_task_thread_with_its_own_copy_is_not_auto(granted: Bot) -> None:
    switch(granted, True)
    claim(granted, "task")
    session_id = ident()
    granted.copy(session_id)
    assert mode(granted, granted.prepare(session_id)) == "default"


def test_a_bot_thread_seat_is_not_auto(granted: Bot) -> None:
    switch(granted, True)
    claim(granted, "task")
    session_id = granted.prepare()
    BotThreadService(granted.service.store, granted.service.workspaces).save(
        granted.wid,
        ident(),
        0,
        {
            "title": "Review",
            "phase": "idle",
            "members": [
                {
                    "key": "chief",
                    "bot_id": granted.bot_id,
                    "profile_id": granted.pid,
                    "session_id": session_id,
                    "enabled": True,
                }
            ],
            "messages": [],
        },
    )
    assert mode(granted, session_id) == "default"
    start(granted, session_id)


def test_a_plain_profile_chat_on_a_card_session_is_not_auto(granted: Bot) -> None:
    switch(granted, True)
    session_id = claim(granted, "task")
    granted.service.prepare(
        granted.pid, ident(), session_id, 1, granted.wid, launch_origin="interactive"
    )
    assert mode(granted, session_id) == "default"


def other_bot(bot: Bot) -> tuple[str, str]:
    """Another Bot of the same vault, granted no code folder: (bot id, profile id)."""
    profile_id = ident()
    bot.service.profiles.create(profile_id, ident(), document())
    bot_id, _chat = main_bot(bot.service, profile_id, bot.wid)
    return bot_id, profile_id


def prepare_as(bot: Bot, session_id: str, other: tuple[str, str]) -> str:
    bot_id, profile_id = other
    bot.service.prepare(
        profile_id, ident(), session_id, 1, bot.wid, bot_id, launch_origin="interactive"
    )
    return session_id


@pytest.mark.parametrize("kind", KINDS)
def test_another_bot_preparing_a_claimed_card_session_is_not_auto(granted: Bot, kind: str) -> None:
    switch(granted, True)
    session_id = prepare_as(granted, claim(granted, kind), other_bot(granted))
    assert mode(granted, session_id) == "default"


def test_another_bot_preparing_a_copys_bound_session_is_not_auto(granted: Bot) -> None:
    """A copy bound to a session with no card run: only the copy's Bot gets auto."""
    switch(granted, True)
    session_id = ident()
    card_copy(granted, session_id)
    assert mode(granted, prepare_as(granted, session_id, other_bot(granted))) == "default"
    mine = ident()
    granted.sql("UPDATE bot_code_copies SET session_id=? WHERE session_id=?", mine, session_id)
    assert mode(granted, granted.prepare(mine)) == "auto"


def test_a_verifier_on_the_engineers_copy_is_auto_by_its_own_run(granted: Bot) -> None:
    """The check run is the Verifier's own, though the copy is the Engineer's."""
    switch(granted, True)
    claim(granted, "task")
    verifier = other_bot(granted)
    granted.sql(
        "INSERT INTO bot_code_folders VALUES (?,?,?)", verifier[0], granted.folder, now_iso()
    )
    session_id = ident()
    with granted.service.store._connection(write=True) as connection:
        run = connection.execute("SELECT run_id FROM card_runs WHERE kind='task'").fetchone()[0]
        assert card_runs.set_live(connection, run, False, now_iso())
        card_claims.claim_run(
            connection, bot_id=verifier[0], session_id=session_id, ref=REF, kind="check",
            review_key=REVIEW, now=now_iso(),
        )  # fmt: skip
    assert mode(granted, prepare_as(granted, session_id, verifier)) == "auto"


def untrust(bot: Bot) -> None:
    """The card's project stops being trusted outside Project settings: its id stays switched on."""
    bot.sql("UPDATE workspaces SET policy='protected' WHERE workspace_id=?", bot.folder)


def test_a_card_session_in_an_untrusted_project_is_not_auto(granted: Bot) -> None:
    switch(granted, True)
    session_id = claim(granted, "task")
    untrust(granted)
    assert mode(granted, granted.prepare(session_id)) == "default"


def test_a_card_copy_that_cannot_be_read_at_prepare_is_not_auto(
    granted: Bot, monkeypatch: pytest.MonkeyPatch
) -> None:
    switch(granted, True)
    session_id = claim(granted, "task")

    def unreadable(_session_id: str) -> Any:
        raise StateError("conflict")

    monkeypatch.setattr(granted.service.store, "card_copy_for_session", unreadable)
    assert mode(granted, granted.prepare(session_id)) == "default"


# --- Recheck (AC-4) ------------------------------------------------------------------------------


@pytest.mark.parametrize("kind", KINDS)
def test_switching_off_refuses_the_next_start_and_the_review_lists_it(
    granted: Bot, kind: str
) -> None:
    switch(granted, True)
    session_id = granted.prepare(claim(granted, kind))
    switch(granted, False)
    assert refusal(granted, session_id) == "auto_off"
    review = granted.review(session_id)
    assert not review["launchable"]
    assert "auto_off" in review["warnings"] and "auto_off" in review["blockers"]
    switch(granted, True)
    start(granted, session_id)


def test_a_started_session_is_refused_on_resume_too(granted: Bot) -> None:
    switch(granted, True)
    session_id = granted.prepare(claim(granted, "task"))
    granted.sql(
        "UPDATE session_profile_bindings SET native_started=1 WHERE session_id=?", session_id
    )
    switch(granted, False)
    assert refusal(granted, session_id) == "auto_off"


def test_a_project_no_longer_trusted_refuses_the_next_start(granted: Bot) -> None:
    switch(granted, True)
    session_id = granted.prepare(claim(granted, "task"))
    untrust(granted)
    assert refusal(granted, session_id) == "auto_off"
    granted.sql("UPDATE workspaces SET policy='ordinary' WHERE workspace_id=?", granted.folder)
    start(granted, session_id)


def test_switching_off_keeps_starting_while_the_default_mode_is_auto(granted: Bot) -> None:
    switch(granted, True)
    session_id = granted.prepare(claim(granted, "task"))
    settings(granted, **{"bots.auto_projects": "[]", "chat.default_mode": "auto"})
    start(granted, session_id)
    settings(granted, **{"chat.default_mode": "default"})
    assert refusal(granted, session_id) == "auto_off"


def test_a_card_session_auto_by_default_mode_needs_it_or_the_switch_later(granted: Bot) -> None:
    settings(granted, **{"chat.default_mode": "auto"})
    session_id = granted.prepare(claim(granted, "task"))
    assert mode(granted, session_id) == "auto"
    start(granted, session_id)
    settings(granted, **{"chat.default_mode": "default"})
    assert refusal(granted, session_id) == "auto_off"
    switch(granted, True)
    start(granted, session_id)


def test_an_auto_session_without_a_card_is_not_rechecked(granted: Bot) -> None:
    settings(granted, **{"chat.default_mode": "auto"})
    session_id = granted.prepare(granted.chat)
    settings(granted, **{"chat.default_mode": "default"})
    start(granted, session_id)  # unchanged: the binding keeps its mode


def test_a_card_copy_read_error_refuses_the_start(
    granted: Bot, monkeypatch: pytest.MonkeyPatch
) -> None:
    switch(granted, True)
    session_id = granted.prepare(claim(granted, "task"))

    def unreadable(_session_id: str) -> Any:
        raise StateError("conflict")

    monkeypatch.setattr(granted.service.store, "card_copy_for_session", unreadable)
    assert refusal(granted, session_id) == "launch_changed"


@needs_git
async def test_an_auto_session_whose_copy_settled_former_is_refused_by_bot_code(
    rig: Any, copies: Copies, card: Card
) -> None:
    """`validate_launch` no longer sees a project once the card's copy is `former`, so it lets
    the auto session through with the switch off; the spawn's copy resolve (real BotCode) then
    refuses it `unavailable` before any process starts. The pair holds the line together."""
    state = rig[1]
    _start, copy = await card.start()
    revision = copies.launch.settings.read().document.revision
    copies.launch.settings.patch(
        ident(), revision, {"bots.auto_projects": json.dumps([copies.folder])}
    )
    check = card.run("check", card.verifier)
    assert state.prefs(check).mode == "auto"
    worktree_id = Path(copy.path).name
    copies.sql("UPDATE bot_code_copies SET state='released' WHERE worktree_id=?", worktree_id)
    assert copies.store.finish_release(worktree_id)
    revision = copies.launch.settings.read().document.revision
    copies.launch.settings.patch(ident(), revision, {"bots.auto_projects": "[]"})
    copies.launch.validate_launch(check, state.prefs(check))  # no card project any more
    rows, bindings = copies.rows(), copies.bindings()
    await copies.refused(check, MSG_UNAVAILABLE)
    assert copies.rows() == rows and copies.bindings() == bindings  # nothing made in its place


def test_a_settings_read_error_refuses_the_start(
    granted: Bot, monkeypatch: pytest.MonkeyPatch
) -> None:
    switch(granted, True)
    session_id = granted.prepare(claim(granted, "task"))

    def unreadable() -> Any:
        raise SettingsError("storage_unavailable")

    monkeypatch.setattr(granted.service.settings, "read", unreadable)
    assert refusal(granted, session_id) == "auto_off"
