"""Real, isolated stores for Decision tests that start with an empty database."""

from __future__ import annotations

from pathlib import Path

import pytest

from viki_agent import osfs
from viki_agent.state import AppState, Prefs
from viki_agent.storage import SessionStore


@pytest.fixture(scope="session")
def empty_store_bytes(tmp_path_factory: pytest.TempPathFactory) -> bytes:
    # AppState closes its creation and validation connections before returning.
    root = tmp_path_factory.mktemp("decision-store")
    return AppState(root / "state.json", Prefs()).database_path.read_bytes()


@pytest.fixture
def store(tmp_path: Path, empty_store_bytes: bytes) -> SessionStore:
    with osfs.open_new_private(tmp_path / "app.sqlite3") as target:
        target.write(empty_store_bytes)
    return AppState(tmp_path / "state.json", Prefs()).store
