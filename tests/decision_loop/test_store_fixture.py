"""Each Decision test gets a private, empty copy of the store."""

from __future__ import annotations

from datetime import UTC, datetime
from pathlib import Path

import pytest

from viki_agent import protection
from viki_agent.decision_loop.store import DecisionLoopStore
from viki_agent.storage import SessionStore


@pytest.mark.parametrize("amount", [1, 2])
def test_each_case_starts_empty(
    tmp_path: Path, store: SessionStore, empty_store_bytes: bytes, amount: int
) -> None:
    assert store.path == tmp_path / "app.sqlite3"
    protection.require_private_file(store.path)
    assert store.path.read_bytes() == empty_store_bytes

    episodes = DecisionLoopStore(store)
    scope = "00000000-0000-4000-8000-0000000000a1"
    now = datetime(2026, 10, 9, tzinfo=UTC)
    day = now.date().isoformat()
    assert episodes.spent_on(day) == 0
    episodes.add_spend(scope, day, amount, now)
    assert episodes.spent_on(day) == amount
    assert store.path.read_bytes() != empty_store_bytes


def test_store_refuses_an_existing_file(tmp_path: Path, request: pytest.FixtureRequest) -> None:
    path = tmp_path / "app.sqlite3"
    path.write_bytes(b"existing")
    with pytest.raises(FileExistsError):
        request.getfixturevalue("store")
    assert path.read_bytes() == b"existing"
