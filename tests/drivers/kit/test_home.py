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


@pytest.mark.parametrize("name", ["other.json", "APP.json"])
def test_another_hook_in_the_folder_stops_a_start_and_a_message(
    home: PrivateHome, name: str
) -> None:
    home.prepare(FILES)
    other = home.path / "hooks" / name
    if other.exists():
        pytest.skip("This disk knows no difference between these names.")
    other.write_text("{}", encoding="utf-8")
    for check in (home.prepare, home.restore):
        with pytest.raises(StrangerError) as found:
            check(FILES)
        assert found.value.path == other


def lead(link: Path, target: Path) -> None:
    if sys.platform == "win32":
        import _winapi

        _winapi.CreateJunction(str(target), str(link))
    else:
        link.symlink_to(target, target_is_directory=True)


def test_a_link_in_the_folder_is_never_written_through(home: PrivateHome, tmp_path: Path) -> None:
    home.prepare({})
    elsewhere = tmp_path / "elsewhere"
    elsewhere.mkdir()
    lead(home.path / "hooks", elsewhere)
    with pytest.raises(OSError, match="a link"):
        write(home.path, FILES)
    assert list(elsewhere.iterdir()) == []


def test_a_link_in_place_of_the_folder_gets_nothing_and_loses_nothing(
    home: PrivateHome, tmp_path: Path
) -> None:
    elsewhere = tmp_path / "elsewhere"
    (elsewhere / "chats" / "one").mkdir(parents=True)
    home.prepare(FILES)
    home.path.rename(tmp_path / "before")
    lead(home.path, elsewhere)
    for act in (
        lambda: home.prepare(FILES),
        lambda: home.restore(FILES),
        lambda: home.remove(home.path / "chats" / "one"),
    ):
        with pytest.raises(OSError, match="not private"):
            act()
    assert [path.name for path in elsewhere.iterdir()] == ["chats"]
    assert (elsewhere / "chats" / "one").is_dir()


def test_only_a_folder_of_its_own_is_removed(home: PrivateHome, tmp_path: Path) -> None:
    home.prepare(FILES)
    one, elsewhere = home.path / "chats" / "one", tmp_path / "elsewhere"
    (one / "notes").mkdir(parents=True)
    (elsewhere / "two").mkdir(parents=True)
    lead(home.path / "linked", elsewhere)
    for folder in (one, home.path / "linked" / "two", home.path / "linked", home.path / "gone"):
        home.remove(folder)
    for folder in (home.path, home.data, elsewhere):
        with pytest.raises(ValueError):
            home.remove(folder)
    assert not one.exists() and (elsewhere / "two").is_dir() and _read(home) == FILES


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
