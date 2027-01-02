"""Codex's row in the provider table."""

from __future__ import annotations

from viki_agent.drivers.provider import BotLaunch, ChatDefaults, Cli, ImageLimits, Provider

CODEX = Provider(
    id="codex",
    name="Codex",
    home=".codex",
    project_paths={".agents": "folder"},
    instructions={"AGENTS.md": "base", "AGENTS.override.md": "omit"},
    shell_skills=True,
    # Base64 takes 13 1/3 MiB for 10 MiB of images. Leave room for text in the 16 MiB frame.
    image_limits=ImageLimits(max_file_bytes=5 << 20, max_turn_bytes=10 << 20, max_dimension=8000),
    cli=Cli(
        program="codex",
        npm="@openai/codex",
        winget="OpenAI.Codex",
        installers=(
            "irm https://chatgpt.com/codex/install.ps1 | iex",
            "curl -fsSL https://chatgpt.com/codex/install.sh | sh",
        ),
    ),
    defaults=ChatDefaults(
        mode="chat.codex_mode",
        model="chat.codex_model",
        effort="chat.codex_effort",
        mode_unset="full_access",
        mode_unread="ask",
        unchecked=None,
    ),
    worker_modes={"ask": "ask", "auto": "auto_review"},
    reader_mode="ask",
    modes={"ask": "ask", "auto_review": "auto", "full_access": "full"},
    app_tools=True,
    plan_pause=False,
    watches_bot_chats=False,
    pins_folders=True,
    steers_by_turn=True,
    forks=False,
    own_account=True,
    profiles=False,
    app_record=False,
    bots=BotLaunch(
        mode="full_access",
        checked=frozenset({"ask", "full_access"}),
        rules="AGENTS.md and AGENTS.override.md",
    ),
    mode_restarts=True,
)
