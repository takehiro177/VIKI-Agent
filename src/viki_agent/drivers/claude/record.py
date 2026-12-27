"""Claude Code's row in the provider table."""

from __future__ import annotations

from viki_agent.drivers.provider import Provider

CLAUDE = Provider(
    id="claude",
    name="Claude Code",
    home=".claude",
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
)
