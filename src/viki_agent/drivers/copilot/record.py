"""GitHub Copilot's row in the provider table."""

from __future__ import annotations

from viki_agent.drivers.provider import ChatDefaults, Cli, ImageLimits, Provider

COPILOT = Provider(
    id="copilot",
    name="GitHub Copilot",
    home=".copilot",
    project_paths={
        ".github/agents": "folder",
        ".github/copilot": "folder",
        ".github/extensions": "folder",
        ".github/hooks": "folder",
        ".github/skills": "folder",
        ".github/lsp.json": "file",
        ".github/mcp.json": "file",
        ".mcp.json": "file",
    },
    instructions={"AGENTS.md": "base", ".github/copilot-instructions.md": "base"},
    shell_skills=False,
    # A turn's images and its text go out as one frame, which `kit/rpc.py` bounds.
    image_limits=ImageLimits(max_file_bytes=5 << 20, max_turn_bytes=10 << 20, max_dimension=8000),
    cli=Cli(
        program="copilot",
        npm="@github/copilot",
        winget="GitHub.Copilot",
        installers=(
            "winget install GitHub.Copilot",
            "curl -fsSL https://gh.io/copilot-install | bash",
        ),
    ),
    defaults=ChatDefaults(
        mode="chat.copilot_mode",
        model="chat.copilot_model",
        effort="chat.copilot_effort",
        mode_unset="ask",
        mode_unread="ask",
        unchecked="chat.copilot_unchecked",
    ),
    worker_modes=None,
    reader_mode=None,
    modes={"ask": "ask", "accept_edits": "edits", "auto": "auto", "full_access": "full"},
    app_tools=False,
    plan_pause=False,
    watches_bot_chats=False,
    pins_folders=True,
    steers_by_turn=True,
    forks=False,
    own_account=True,
    profiles=False,
    app_record=True,
    bots=None,
    mode_restarts=True,
)
