"""A Bot's Claude account pick: a Bot-bound run starts with that account's `CLAUDE_CONFIG_DIR`,
ahead of its folder's pick, and a pick naming an account that is gone starts nothing."""

from __future__ import annotations

from collections.abc import AsyncIterator, Callable
from pathlib import Path
from typing import Any

import pytest

from tests.messaging.test_bot_integration import Integration
from tests.messaging.test_mattermost_bot import take
from viki_agent import server
from viki_agent.accounts import ClaudeAccounts

WORK = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"
SIDE = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb"
GONE = "cccccccc-cccc-4ccc-8ccc-cccccccccccc"


class Accounts:
    """The app's accounts, two besides the default, and the picks a test sets."""

    def __init__(self, root: Path) -> None:
        self.picks: dict[str, str] = {}
        self.work, self.side = root / "claude-work", root / "claude-side"
        self.accounts = ClaudeAccounts(
            root / "default-home",
            [
                {"id": WORK, "label": "Work", "folder": str(self.work)},
                {"id": SIDE, "label": "Side", "folder": str(self.side)},
            ],
            picks=lambda: self.picks,
        )


@pytest.fixture
async def stack(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> AsyncIterator[tuple[Integration, Accounts]]:
    accounts = Accounts(tmp_path)
    real: Callable[..., Any] = server.create_app
    monkeypatch.setattr(
        server, "create_app", lambda **kwargs: real(**kwargs, accounts=accounts.accounts)
    )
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
