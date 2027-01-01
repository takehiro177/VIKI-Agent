"""The account contract over each agent's scripted process."""

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from pathlib import Path

import pytest

from tests.drivers.agents import AGENTS, Account, AccountScript, Agent
from viki_agent.drivers.roster import provider
from viki_agent.events import CodexModelOption

HANG_GUARD_S = 30
OWN = [kind for kind in AGENTS if provider(kind.name).own_account]


@asynccontextmanager
async def checking(account: Account) -> AsyncIterator[None]:
    try:
        async with asyncio.timeout(HANG_GUARD_S):
            yield
    finally:
        async with asyncio.timeout(HANG_GUARD_S):
            await account.service.close()
    assert account.closed()


@pytest.fixture
def agent(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> Agent:
    return request.param(monkeypatch, tmp_path)


@pytest.mark.parametrize("agent", AGENTS, indirect=True)
@pytest.mark.parametrize(
    ("says", "state"), [("no CLI", "missing"), ("signed out", "signed_out"), ("ready", "ready")]
)
async def test_an_account_says_whether_it_can_run(
    agent: Agent, says: AccountScript, state: str
) -> None:
    account = agent.account(says)
    if not provider(agent.name).own_account:
        assert account is None
        return
    assert account is not None
    async with checking(account):
        status = await account.service.status()
        assert status.state == state
        assert not status.login_pending and not account.login_started() and not account.opened
        assert status.version == (None if says == "no CLI" else account.version)
        if says == "ready":
            assert status.models and all(isinstance(m, CodexModelOption) for m in status.models)
            assert status.models == account.models
        else:
            assert not status.models
        assert account.closed()


@pytest.mark.parametrize("agent", OWN, indirect=True)
@pytest.mark.parametrize("cancel", [False, True], ids=["complete", "cancel"])
async def test_a_sign_in_starts_on_a_click_and_can_be_left(agent: Agent, cancel: bool) -> None:
    account = agent.account("signs in")
    assert account is not None
    service = account.service
    async with checking(account):
        assert (await service.status()).state == "signed_out"
        assert not account.login_started() and not account.opened
        assert await service.begin() is None
        assert account.login_started() and len(account.opened) == 1
        assert (await service.status()).login_pending
        assert not account.closed()
        if cancel:
            await service.cancel()
        else:
            account.complete()
        await account.wait_closed()
        assert account.closed()
        status = await service.status()
        assert not status.login_pending and not status.login_failed
        assert status.state == ("signed_out" if cancel else "ready")
        assert len(account.opened) == 1


@pytest.mark.parametrize("agent", OWN, indirect=True)
async def test_usage_windows_are_read_or_none(agent: Agent) -> None:
    account = agent.account("ready")
    assert account is not None
    async with checking(account):
        usage = await account.service.limits()
        if account.windows is None:
            assert usage is None
        else:
            assert isinstance(usage, dict)
            assert usage["windows"] == account.windows
        assert not account.login_started() and not account.opened
        assert account.closed()
