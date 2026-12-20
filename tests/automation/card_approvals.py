"""Seed explicit first Starts for tests of subsequent automatic card claims."""

from collections.abc import Iterable

from viki_agent.automation.kanban import card_key
from viki_agent.storage import SessionStore


def approve_cards(store: SessionStore, workspace_id: str, refs: Iterable[str]) -> None:
    with store._connection(write=True) as connection:
        connection.executemany(
            "INSERT INTO card_approvals VALUES (?,?,?)",
            [
                (workspace_id, card_key(workspace_id, ref), "2026-01-01T00:00:00.000Z")
                for ref in refs
            ],
        )
