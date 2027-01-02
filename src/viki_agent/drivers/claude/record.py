"""Claude Code's row in the provider table."""

from __future__ import annotations

from viki_agent.drivers.provider import ChatDefaults, Cli, ImageLimits, Provider

CLAUDE = Provider(
    id="claude",
    name="Claude Code",
    home=".claude",
    project_paths={".mcp.json": "file"},
    instructions={"CLAUDE.md": "base", "CLAUDE.local.md": "omit"},
    shell_skills=False,
    image_limits=ImageLimits(max_file_bytes=5 << 20, max_turn_bytes=20 << 20, max_dimension=8000),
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
        unchecked=None,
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
    app_record=False,
    bots=None,
    mode_restarts=False,
)
