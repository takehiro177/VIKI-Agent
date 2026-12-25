"""A Bot's task, check and fix sessions on a card worked in its vault (no `worktree_cards` link, no
copy) are prepared in auto mode while the vault lets its Bots work on their own
(on unless it is in `bots.manual_vaults`), and every later start rechecks that switch
(`validate_launch`), refusing `auto_off` once it is off unless the default mode is auto itself
(AC-6)."""

from __future__ import annotations

import json
from dataclasses import replace
from typing import Any

import pytest

from tests.profiles.test_bot_code_preview import Bot
from tests.profiles.test_bot_code_preview import granted as granted
from tests.profiles.test_bot_code_preview import rig as rig
from tests.profiles.test_bot_code_preview import setup as setup
from tests.profiles.test_profile_launch import ident
from tests.profiles.test_profile_launch_auto import (
    KINDS,
    REF,
    REVIEW,
    card_copy,
    claim,
    mode,
    other_bot,
    prepare_as,
    refusal,
    settings,
    start,
    switch,
)
from viki_agent.messaging import card_claims, card_runs
from viki_agent.messaging.bot_threads import BotThreadService
from viki_agent.session import now_iso
from viki_agent.storage import StateError


def vault(bot: Bot, on: bool) -> None:
    settings(bot, **{"bots.manual_vaults": json.dumps([] if on else [bot.wid])})


def claim_plain(bot: Bot, kind: str) -> str:
    """As `test_profile_launch_auto.claim`, for a card with no project: no copy, no link."""
    task = ident()
    # Keep the Bot under test in its own seat for the requested run.
    author = other_bot(bot)[0] if kind == "check" else bot.bot_id
    verifier = other_bot(bot)[0] if kind == "fix" else bot.bot_id
    with bot.service.store._connection(write=True) as connection:
        run, _ = card_claims.claim_task(
            connection, bot_id=author, session_id=task, ref=REF, now=now_iso()
        )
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


# --- Prepare ---------------------------------------------------------------------------------


@pytest.mark.parametrize("kind", KINDS)
def test_a_plain_card_session_in_a_switched_on_vault_is_auto(granted: Bot, kind: str) -> None:
    vault(granted, True)
    session_id = granted.prepare(claim_plain(granted, kind))
    assert mode(granted, session_id) == "auto"
    review = granted.review(session_id)
    assert review["launchable"] and review["prefs"]["mode"] == "auto"
    start(granted, session_id)


@pytest.mark.parametrize("kind", KINDS)
def test_a_plain_card_session_in_a_switched_off_vault_keeps_the_default_mode(
    granted: Bot, kind: str
) -> None:
    vault(granted, False)
    session_id = granted.prepare(claim_plain(granted, kind))
    assert mode(granted, session_id) == "default"
    start(granted, session_id)


def test_the_project_switch_does_not_make_a_switched_off_vaults_plain_card_session_auto(
    granted: Bot,
) -> None:
    vault(granted, False)
    switch(granted, True)
    assert mode(granted, granted.prepare(claim_plain(granted, "task"))) == "default"


def test_the_vault_switch_alone_does_not_make_a_code_card_session_auto(granted: Bot) -> None:
    vault(granted, True)
    session_id = ident()
    card_copy(granted, session_id)
    assert mode(granted, granted.prepare(session_id)) == "default"


def test_a_plain_card_session_is_auto_with_no_setting_stored(granted: Bot) -> None:
    session_id = granted.prepare(claim_plain(granted, "task"))
    assert mode(granted, session_id) == "auto"
    start(granted, session_id)


def test_another_vaults_off_switch_does_not_reach_this_card(granted: Bot) -> None:
    settings(granted, **{"bots.manual_vaults": json.dumps([ident()])})
    assert mode(granted, granted.prepare(claim_plain(granted, "task"))) == "auto"


@pytest.mark.parametrize("kind", KINDS)
def test_another_bot_preparing_a_claimed_plain_card_session_is_not_auto(
    granted: Bot, kind: str
) -> None:
    vault(granted, True)
    session_id = prepare_as(granted, claim_plain(granted, kind), other_bot(granted))
    assert mode(granted, session_id) == "default"


def test_a_vault_that_runs_no_card_sessions_is_not_auto(granted: Bot) -> None:
    vault(granted, True)
    session_id = claim_plain(granted, "task")
    granted.sql(
        "UPDATE workspaces SET policy='existing_readonly' WHERE workspace_id=?", granted.wid
    )
    assert mode(granted, granted.prepare(session_id)) == "default"


def test_a_plain_card_run_that_cannot_be_read_at_prepare_is_not_auto(
    granted: Bot, monkeypatch: pytest.MonkeyPatch
) -> None:
    vault(granted, True)
    session_id = claim_plain(granted, "task")

    def unreadable(_session_id: str) -> Any:
        raise StateError("conflict")

    monkeypatch.setattr(granted.service, "_vault_run", unreadable)
    assert mode(granted, granted.prepare(session_id)) == "default"


# --- Recheck ---------------------------------------------------------------------------------


@pytest.mark.parametrize("kind", KINDS)
def test_switching_the_vault_off_refuses_the_next_start_and_the_review_lists_it(
    granted: Bot, kind: str
) -> None:
    vault(granted, True)
    session_id = granted.prepare(claim_plain(granted, kind))
    vault(granted, False)
    assert refusal(granted, session_id) == "auto_off"
    review = granted.review(session_id)
    assert not review["launchable"]
    assert "auto_off" in review["warnings"] and "auto_off" in review["blockers"]
    vault(granted, True)
    start(granted, session_id)


def test_switching_off_keeps_starting_while_the_default_mode_is_auto(granted: Bot) -> None:
    vault(granted, True)
    session_id = granted.prepare(claim_plain(granted, "task"))
    settings(
        granted, **{"bots.manual_vaults": json.dumps([granted.wid]), "chat.default_mode": "auto"}
    )
    start(granted, session_id)
    settings(granted, **{"chat.default_mode": "default"})
    assert refusal(granted, session_id) == "auto_off"


def test_an_unreadable_stored_list_turns_the_vault_off_unless_the_default_mode_is_auto(
    granted: Bot,
) -> None:
    """A stored `bots.manual_vaults` value the schema refuses reads as every vault off: a new
    session is not auto and an auto one is refused, as for a listed vault."""
    vault(granted, True)
    session_id = granted.prepare(claim_plain(granted, "task"))
    assert mode(granted, session_id) == "auto"

    def plant(**values: object) -> None:
        document = json.dumps({"bots.manual_vaults": "not json", **values})
        granted.sql("UPDATE settings SET document=? WHERE scope='app'", document)

    plant(**{"chat.default_mode": "auto"})
    start(granted, session_id)
    plant()
    assert refusal(granted, session_id) == "auto_off"
    end_run(granted, session_id)
    assert mode(granted, granted.prepare(claim_plain(granted, "task"))) == "default"


def test_read_only_settings_refuse_the_start(granted: Bot, monkeypatch: pytest.MonkeyPatch) -> None:
    vault(granted, True)
    session_id = granted.prepare(claim_plain(granted, "task"))
    real = granted.service.settings.read()
    frozen = replace(real, document=replace(real.document, read_only=True))
    monkeypatch.setattr(granted.service.settings, "read", lambda: frozen)
    assert refusal(granted, session_id) == "auto_off"


def test_a_plain_card_run_read_error_refuses_the_start(
    granted: Bot, monkeypatch: pytest.MonkeyPatch
) -> None:
    vault(granted, True)
    session_id = granted.prepare(claim_plain(granted, "task"))

    def unreadable(_session_id: str) -> Any:
        raise StateError("conflict")

    monkeypatch.setattr(granted.service, "_vault_run", unreadable)
    assert refusal(granted, session_id) == "launch_changed"


def end_run(bot: Bot, session_id: str) -> None:
    bot.sql(
        "UPDATE card_runs SET state='ended',ended_at=? WHERE session_id=?", now_iso(), session_id
    )


def test_a_plain_session_whose_card_later_gets_a_worktree_link_is_still_rechecked(
    granted: Bot,
) -> None:
    """Another session's code Start links the card after this session's run began: the link is
    not one this session reaches, so the vault switch still decides its auto mode."""
    vault(granted, True)
    session_id = granted.prepare(claim_plain(granted, "task"))
    assert mode(granted, session_id) == "auto"
    end_run(granted, session_id)
    later = ident()
    with granted.service.store._connection(write=True) as connection:
        card_claims.claim_task(
            connection, bot_id=granted.bot_id, session_id=later, ref=REF, now=now_iso()
        )
    card_copy(granted, later)
    vault(granted, False)
    assert refusal(granted, session_id) == "auto_off"


def test_a_bot_thread_seat_and_a_non_card_task_chat_prepared_under_default_auto_keep_resuming(
    granted: Bot,
) -> None:
    settings(granted, **{"chat.default_mode": "auto"})
    seat = granted.prepare()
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
                    "session_id": seat,
                    "enabled": True,
                }
            ],
            "messages": [],
        },
    )
    chat = granted.prepare()
    assert mode(granted, seat) == "auto" and mode(granted, chat) == "auto"
    settings(granted, **{"chat.default_mode": "default"})
    start(granted, seat)
    start(granted, chat)


def test_a_bots_main_chat_in_auto_keeps_resuming(granted: Bot) -> None:
    settings(granted, **{"chat.default_mode": "auto"})
    assert mode(granted, granted.prepare(granted.chat)) == "auto"
    settings(granted, **{"chat.default_mode": "default"})
    start(granted, granted.chat)


def test_a_thread_session_with_no_task_run_is_unchanged(granted: Bot) -> None:
    settings(granted, **{"chat.default_mode": "auto"})
    session_id = claim_plain(granted, "task")
    granted.sql(
        "UPDATE card_runs SET kind='thread',thread_id=? WHERE session_id=?", ident(), session_id
    )
    assert mode(granted, granted.prepare(session_id)) == "auto"
    settings(granted, **{"chat.default_mode": "default"})
    start(granted, session_id)


def test_a_session_whose_card_has_a_link_is_not_rechecked_against_the_vault(
    granted: Bot,
) -> None:
    """The copy settled `former`: the card keeps its `worktree_cards` link, so the vault switch
    (off here) does not decide its auto session, which stays the project rule's."""
    switch(granted, True)
    session_id = granted.prepare(claim(granted, "task"))
    assert mode(granted, session_id) == "auto"
    granted.sql("UPDATE bot_code_copies SET state='former' WHERE session_id=?", session_id)
    switch(granted, False)
    start(granted, session_id)
