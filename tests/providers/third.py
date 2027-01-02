"""Loaded only by the child pytest, before conftest imports the app."""

from collections.abc import Callable
from pathlib import Path

from tests.providers.record import PLAIN, SAMPLE
from viki_agent.drivers import provider, roster
from viki_agent.drivers.provider import AgentProvider, Provider

_extra = {record.id: record for record in (SAMPLE, PLAIN)}
_original = roster.provider


def _provider(agent: AgentProvider) -> Provider:
    return _extra.get(agent) or _original(agent)


def _install() -> None:
    provider.CHAT_AGENTS = roster.CHAT_AGENTS = (*provider.CHAT_AGENTS, *_extra)
    roster.provider = _provider
    roster.PROVIDERS = (*roster.PROVIDERS, *_extra.values())
    roster.PROVIDER_HOMES = frozenset(record.home for record in roster.PROVIDERS)
    roster.INSTRUCTIONS |= {
        path.casefold() for record in _extra.values() for path in record.instructions
    }

    # Importing setup any earlier would freeze the old lists in settings and storage.
    from tests.providers.sample import SampleAccount, SampleChats, SampleCli, SampleHistory
    from viki_agent.drivers import setup
    from viki_agent.drivers.account import AskedAccount
    from viki_agent.drivers.base import ChatProvider
    from viki_agent.drivers.own_chats import OwnServices

    cli, account, chats = setup.provider_cli, setup.provider_account, setup.provider_chats

    def provider_cli(
        agent: AgentProvider,
        *,
        may_spawn: Callable[[], bool],
        observe_version: Callable[[str], None],
        chat_cli: Path | None,
    ) -> setup.ProviderCli:
        if agent in _extra:
            return SampleCli()
        return cli(agent, may_spawn=may_spawn, observe_version=observe_version, chat_cli=chat_cli)

    def provider_account(agent: AgentProvider, data_dir: Path) -> AskedAccount | None:
        if agent in _extra:
            return SampleAccount()
        return account(agent, data_dir)

    def provider_chats(agent: AgentProvider, services: OwnServices) -> ChatProvider | None:
        if agent in _extra:
            return SampleChats(_extra[agent], SampleHistory(), services)
        return chats(agent, services)

    setup.provider_cli = provider_cli
    setup.provider_account = provider_account
    setup.provider_chats = provider_chats


_install()
