"""Codex's row in the provider table."""

from __future__ import annotations

from viki_agent.drivers.provider import Provider

CODEX = Provider(
    id="codex",
    home=".codex",
    worker_modes={"ask": "ask", "auto": "auto_review"},
    watches_bot_chats=False,
)
