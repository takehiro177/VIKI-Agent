"""Codex's row in the provider table."""

from __future__ import annotations

from viki_agent.drivers.provider import Provider

CODEX = Provider(
    id="codex",
    name="Codex",
    home=".codex",
    worker_modes={"ask": "ask", "auto": "auto_review"},
    reader_mode="ask",
    modes={"ask": "ask", "auto_review": "auto", "full_access": "full"},
    app_tools=True,
    plan_pause=False,
    watches_bot_chats=False,
    pins_folders=True,
    steers_by_turn=True,
    forks=False,
)
