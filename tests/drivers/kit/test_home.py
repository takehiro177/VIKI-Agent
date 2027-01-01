"""An agent's private folder: this app's settings in it, and nobody else's."""

from __future__ import annotations

import sys
from pathlib import Path

import pytest

from viki_agent import protection
from viki_agent.drivers.kit.home import PrivateHome, StrangerError, brought, write

HOOK = "hooks/app.json"
FILES = {HOOK: '{"ask": true}\n', "settings.json": "{}\n"}


@pytest.fixture
def home(tmp_path: Path) -> PrivateHome:
    data = tmp_path / "data"
    protection.create_private_directory(data)
    return PrivateHome(data, "agent", ("hooks/*.json",))


def _read(home: PrivateHome) -> dict[str, str]:
    return {name: (home.path / name).read_text(encoding="utf-8") for name in FILES}


def test_a_start_writes_the_apps_settings_and_keeps_the_agents_files(home: PrivateHome) -> None:
    home.prepare(FILES)
    (home.path / "sessions").mkdir()
    (home.path / "sessions" / "one").write_text("kept", encoding="utf-8")
    home.prepare(FILES)
    assert _read(home) == FILES
    assert (home.path / "sessions" / "one").read_text(encoding="utf-8") == "kept"
    assert {path.name for path in home.path.iterdir()} == {"hooks", "sessions", "settings.json"}


@pytest.mark.parametrize("change", ["other text", "longer", "gone", "gone with its folder"])
def test_a_changed_setting_is_put_right_and_told(home: PrivateHome, change: str) -> None:
    home.prepare(FILES)
    hook = home.path / HOOK
    if change.startswith("gone"):
        hook.unlink()
        if change != "gone":
            hook.parent.rmdir()
    else:
        hook.write_text("{}" if change == "other text" else FILES[HOOK] + "x", encoding="utf-8")
    assert home.restore(FILES) is True
    assert _read(home) == FILES
    assert home.restore(FILES) is False


def test_another_hook_in_the_folder_stops_the_start(home: PrivateHome) -> None:
    home.prepare(FILES)
    other = home.path / "hooks" / "other.json"
    other.write_text("{}", encoding="utf-8")
    with pytest.raises(StrangerError) as found:
        home.prepare(FILES)
    assert found.value.path == other


def test_a_link_in_the_folder_is_never_written_through(home: PrivateHome, tmp_path: Path) -> None:
    home.prepare({})
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    if sys.platform == "win32":
        import _winapi

        _winapi.CreateJunction(str(elsewhere), str(home.path / "hooks"))
    else:
        (home.path / "hooks").symlink_to(elsewhere, target_is_directory=True)
    with pytest.raises(OSError, match="a link"):
        write(home.path, FILES)
    assert list(elsewhere.iterdir()) == []


def test_a_data_folder_that_is_not_private_gets_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    def refuse(path: Path) -> None:
        raise protection.ProtectionError

    monkeypatch.setattr(protection, "require_private_directory", refuse)
    with pytest.raises(OSError):
        PrivateHome(tmp_path, "agent").prepare(FILES)
    assert list(tmp_path.iterdir()) == []


def test_what_a_project_would_run_by_itself_is_found_above_it_too(tmp_path: Path) -> None:
    project, patterns = tmp_path / "repo" / "part", (".github/hooks/*.json",)
    project.mkdir(parents=True)
    assert brought((project,), patterns) is None
    found = tmp_path / "repo" / ".github" / "hooks" / "x.json"
    found.parent.mkdir(parents=True)
    (found.parent / "readme.md").write_text("", encoding="utf-8")
    assert brought((project,), patterns) is None
    found.write_text("{}", encoding="utf-8")
    assert brought((project,), patterns) == found
    assert brought((tmp_path, project), patterns) == found
    assert brought((tmp_path,), patterns) is None
