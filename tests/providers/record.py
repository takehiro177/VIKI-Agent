"""Records loaded before the modules that read the provider table."""

from typing import cast

from viki_agent.drivers.provider import (
    AgentProvider,
    BotLaunch,
    ChatDefaults,
    Cli,
    ImageLimits,
    Provider,
)


def _record(agent: str, name: str, home: str, *, plain: bool) -> Provider:
    return Provider(
        id=cast(AgentProvider, agent),
        name=name,
        home=home,
        project_paths={".github/hooks": "folder"},
        instructions={"SAMPLE.md": "base", "SAMPLE.local.md": "omit"},
        shell_skills=False,
        image_limits=ImageLimits(
            max_file_bytes=5 << 20, max_turn_bytes=20 << 20, max_dimension=8000
        ),
        cli=Cli(
            program=agent,
            npm=None,
            winget=None,
            installers=(f"install {agent}", f"install {agent}"),
        ),
        defaults=ChatDefaults(
            mode=f"chat.{agent}_mode",
            model=f"chat.{agent}_model",
            effort=f"chat.{agent}_effort",
            mode_unset="ask",
            mode_unread="ask",
            unchecked=None,
        ),
        modes={"ask": "ask", "careful": "auto", "free": "full"},
        worker_modes=None if plain else {"ask": "ask", "auto": "careful"},
        reader_mode=None if plain else "ask",
        app_tools=not plain,
        bots=None
        if plain
        else BotLaunch(mode="ask", checked=frozenset({"ask"}), rules="AGENTS.md"),
        own_account=True,
        mode_restarts=True,
        pins_folders=True,
        steers_by_turn=True,
        plan_pause=False,
        watches_bot_chats=False,
        forks=False,
        profiles=False,
        app_record=plain,
    )


SAMPLE = _record("sample", "Sample", ".sample-agent", plain=False)
PLAIN = _record("sample_plain", "Sample Plain", ".sample-plain", plain=True)
