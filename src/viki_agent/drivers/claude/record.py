"""Claude Code's row in the provider table."""

from __future__ import annotations

from viki_agent.drivers.provider import ChatDefaults, Cli, Provider

CLAUDE = Provider(
    id="claude",
    name="Claude Code",
    home=".claude",
    cli=Cli(
        program="claude",
        npm="@anthropic-ai/claude-code",
        winget="Anthropic.ClaudeCode",
        installers=(
            "irm https://claude.ai/install.ps1 | iex",
            "curl -fsSL https://claude.ai/install.sh | bash",
        ),
    ),
    defaults=ChatDefaults(
        mode="chat.default_mode",
        model="chat.default_model",
        effort="chat.default_effort",
        mode_unset=None,
        mode_unread=None,
    ),
    worker_modes={"ask": "manual", "auto": "auto"},
    reader_mode="manual",
    modes={
        "plan": "read",
        "default": "ask",
        "manual": "ask",
        "acceptEdits": "edits",
        "auto": "auto",
    },
    app_tools=True,
    plan_pause=True,
    watches_bot_chats=True,
    pins_folders=False,
    steers_by_turn=False,
    forks=True,
    own_account=False,
    profiles=True,
    bots=None,
    mode_restarts=False,
)
