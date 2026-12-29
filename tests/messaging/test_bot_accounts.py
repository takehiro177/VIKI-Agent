"""A Bot's Claude account pick: a Bot-bound run starts with that account's `CLAUDE_CONFIG_DIR`,
ahead of its folder's pick, and a pick naming an account that is gone starts nothing."""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from typing import Any

import pytest

from tests.messaging.test_bot_integration import Integration, ident
from tests.messaging.test_mattermost_bot import take
from tests.profiles.test_profile_launch_api import AUTH, HANG_GUARD_S, WRITE
from viki_agent import server
from viki_agent.accounts import ClaudeAccounts
from viki_agent.automation.routines import stamp
from viki_agent.conversations.drafts import draft_scope
from viki_agent.conversations.limits_api import PlanLimits
from viki_agent.drivers.codex import chats

WORK = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
SIDE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
GONE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"


class Accounts:
    """The app's accounts, two besides the default, the picks a test sets, and the plan readings
    the app keeps."""

    def __init__(self, root: Path) -> None:
        self.picks: dict[str, str] = {}
        self.limits = PlanLimits()
        self.work, self.side = root / "claude-work", root / "claude-side"
        self.accounts = ClaudeAccounts(
            root / "default-home",
            [
                {"id": WORK, "label": "Work", "folder": str(self.work)},
                {"id": SIDE, "label": "Side", "folder": str(self.side)},
            ],
            picks=lambda: self.picks,
        )


async def no_root(_session_id: str) -> None:
    return None


@pytest.fixture
async def stack(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[tuple[Integration, Accounts]]:
    accounts = Accounts(tmp_path)
    real: Callable[..., Any] = server.create_app
    monkeypatch.setattr(
        server,
        "create_app",
        lambda **kwargs: real(**kwargs, accounts=accounts.accounts, denied_roots=list),
    )
    monkeypatch.setattr(server, "PlanLimits", lambda: accounts.limits)
    integration = Integration(tmp_path, monkeypatch)
    async with integration.app.router.lifespan_context(integration.app), integration.client:
        await integration.connect()
        assert "ready" in (await take(integration.http.sent))[0].lower()
        yield integration, accounts


async def test_a_bot_run_starts_on_the_bots_account_before_its_folders(
    stack: tuple[Integration, Accounts],
) -> None:
    integration, accounts = stack
    bot = await integration.enable(await integration.create())
    accounts.picks[f"workspace:{integration.rig.workspace_id}"] = SIDE
    accounts.picks[f"bot:{bot['bot_id']}"] = WORK
    run = await integration.run(integration.routine())
    assert run["outcome"] == "succeeded"
    [launch] = [item for item in integration.launches if item.session_id == run["session_id"]]
    assert launch.bot_memory_settings is not None  # a Bot-bound run
    assert launch.claude_config_dir == str(accounts.work)


async def test_a_run_without_a_bot_takes_its_folders_pick(
    stack: tuple[Integration, Accounts],
) -> None:
    integration, accounts = stack
    accounts.picks[f"workspace:{integration.rig.workspace_id}"] = SIDE
    run = await integration.run(integration.routine())
    assert run["outcome"] == "succeeded"
    assert [launch.claude_config_dir for launch in integration.launches] == [str(accounts.side)]


async def test_a_bot_pick_naming_a_removed_account_starts_nothing(
    stack: tuple[Integration, Accounts],
) -> None:
    integration, accounts = stack
    bot = await integration.enable(await integration.create())
    accounts.picks[f"bot:{bot['bot_id']}"] = GONE
    run = await integration.run(integration.routine())
    assert run["outcome"] != "succeeded"
    assert integration.launches == []


async def test_a_bots_learning_run_starts_on_the_bots_account(
    stack: tuple[Integration, Accounts],
) -> None:
    integration, accounts = stack
    bot = await integration.enable(await integration.create())
    run = await integration.run(integration.routine())
    # The fake agent's transcript has fixed times; a learning run reads only the run's own.
    [transcript] = integration.rig.home.rglob(f"{run['session_id']}.jsonl")
    rows = [json.loads(line) for line in transcript.read_text(encoding="utf-8").splitlines()]
    now = stamp(integration.clock.wall())
    transcript.write_text(
        "".join(json.dumps({**row, "timestamp": now}) + "\n" for row in rows), encoding="utf-8"
    )
    accounts.picks[f"workspace:{integration.rig.workspace_id}"] = SIDE
    accounts.picks[f"bot:{bot['bot_id']}"] = WORK
    integration.sent.clear()
    started = await integration.client.post(
        f"/api/v2/bot-learning/{bot['bot_id']}/runs", headers=WRITE, json={"mode": "reflect"}
    )
    assert started.status_code == 202, started.text
    await asyncio.wait_for(integration.sent.wait(), HANG_GUARD_S)
    [launch] = [
        item
        for item in integration.launches
        if item.session_id == started.json()["run"]["session_id"]
    ]
    assert launch.claude_config_dir == str(accounts.work)


async def test_the_plan_reading_is_of_the_account_the_chat_or_bot_runs_on(
    stack: tuple[Integration, Accounts],
) -> None:
    integration, accounts = stack

    async def utilization(query: str = "") -> object:
        response = await integration.client.get(
            f"/api/v2/provider/claude/limits{query}", headers=AUTH
        )
        assert response.status_code == 200, response.text
        reading = response.json()["observation"]
        return None if reading is None else reading["utilization"]

    bot = await integration.create()
    folder = f"workspace:{integration.rig.workspace_id}"
    accounts.picks[f"bot:{bot['bot_id']}"] = WORK
    accounts.picks[folder] = SIDE
    claude, codex = ident(), ident()
    integration.manager.create(claude)
    row = integration.rig.state.store.create_provider_session(
        "codex",
        codex,
        draft_scope(integration.rig.vault),
        None,
        stamp(integration.clock.wall()),
        mode="full_access",
    )
    chats.open_codex(integration.manager, row, root=no_root, home=integration.rig.data / "codex")
    for used, home in ((0.1, None), (0.2, str(accounts.side)), (0.3, str(accounts.work))):
        accounts.limits.observe({"status": "allowed", "utilization": used}, home)

    assert await utilization(f"?bot_id={bot['bot_id']}") == 0.3
    assert await utilization(f"?session_id={claude}") == 0.2
    # A Codex chat has no Claude account: a Claude chat in its folder would run on this one.
    assert await utilization(f"?session_id={codex}") == 0.2
    assert await utilization() == 0.2
    accounts.picks[folder] = GONE
    assert await utilization(f"?session_id={claude}") is None
