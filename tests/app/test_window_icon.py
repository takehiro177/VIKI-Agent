"""Window icons can become available after a failed load."""

from __future__ import annotations

import shutil
import sys
from pathlib import Path

import pytest

from viki_agent.app import window_icon


def test_icon_load_retries_until_success_then_reuses_the_handle(tmp_path: Path) -> None:
    if sys.platform != "win32":
        pytest.skip("Windows icons only")
    icon = tmp_path / "app.ico"
    assert window_icon._load(icon, 32) == 0
    source = Path(__file__).resolve().parents[2] / "docs" / "assets" / "brand-icon.ico"
    shutil.copyfile(source, icon)
    assert window_icon._load(icon, 48) != 0
    handle = window_icon._load(icon, 32)
    assert handle != 0
    assert window_icon._load(icon, 32) == handle
