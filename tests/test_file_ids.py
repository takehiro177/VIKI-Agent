"""The file id lookup: where a folder with a known identity is now, asked of the file system.

Every folder is synthetic, in `tmp_path`. The native calls run for real; a test that needs a
failure wraps or replaces one call and records every handle opened and closed.
"""

from __future__ import annotations

import ctypes
import os
import shutil
import sys
from pathlib import Path
from typing import Any

import pytest

from viki_agent import file_ids

windows_only = pytest.mark.skipif(sys.platform != "win32", reason="Windows file ids")


def _identity(path: Path) -> tuple[str, int, int]:
    info = os.stat(path)
    return path.drive + "\\", info.st_dev, info.st_ino


class _Handles:
    """Records every handle the lookup opens and closes, around the real calls."""

    def __init__(self, monkeypatch: pytest.MonkeyPatch) -> None:
        self.opened: list[int] = []
        self.closed: list[int] = []
        for name in ("_CreateFileW", "_OpenFileById"):
            monkeypatch.setattr(file_ids, name, self._opening(getattr(file_ids, name)))
        assert sys.platform == "win32"
        real_close = file_ids._CloseHandle

        def closing(handle: int) -> Any:
            self.closed.append(handle)
            return real_close(handle)

        monkeypatch.setattr(file_ids, "_CloseHandle", closing)

    def _opening(self, real: Any) -> Any:
        def opening(*args: Any) -> Any:
            assert sys.platform == "win32"
            handle = real(*args)
            if handle not in (None, file_ids._INVALID_HANDLE):
                self.opened.append(handle)
            return handle

        return opening

    def all_closed(self) -> bool:
        return sorted(self.opened) == sorted(self.closed)


@windows_only
def test_a_folder_moved_three_levels_down_is_found_where_it_is_now(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    folder = tmp_path / "Private"
    folder.mkdir()
    drive, device, index = _identity(folder)
    dest = tmp_path / "Everything" / "a" / "b" / "Private"
    dest.parent.mkdir(parents=True)
    folder.rename(dest)
    handles = _Handles(monkeypatch)
    found = file_ids.find_folder(drive, device, index)
    assert found.answer == "found"
    assert found.path is not None and os.path.normcase(found.path) == os.path.normcase(str(dest))
    assert len(handles.opened) == 2 and handles.all_closed()


@windows_only
def test_a_deleted_folder_is_gone_from_its_volume(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    folder = tmp_path / "Private"
    folder.mkdir()
    (folder / "note.md").write_text("x", encoding="utf-8")
    drive, device, index = _identity(folder)
    shutil.rmtree(folder)
    handles = _Handles(monkeypatch)
    assert file_ids.find_folder(drive, device, index) == file_ids.GONE
    assert len(handles.opened) == 1 and handles.all_closed()


@windows_only
def test_a_drive_letter_that_names_another_volume_is_never_asked(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    drive, device, index = _identity(tmp_path)
    handles = _Handles(monkeypatch)
    assert file_ids.find_folder(drive, device + 1, index) == file_ids.UNKNOWN
    elsewhere = "Q:\\" if drive.upper() != "Q:\\" else "R:\\"  # absent, or another volume
    assert file_ids.find_folder(elsewhere, device, index) == file_ids.UNKNOWN
    assert handles.opened == []


@windows_only
def test_a_file_system_without_file_ids_is_never_asked(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    drive, device, index = _identity(tmp_path)
    monkeypatch.setattr(file_ids, "_filesystem", lambda root: "FAT32")
    handles = _Handles(monkeypatch)
    assert file_ids.find_folder(drive, device, index) == file_ids.UNKNOWN
    assert handles.opened == []


@windows_only
@pytest.mark.parametrize(("error", "expected"), [(87, "gone"), (2, "gone"), (5, "unknown")])
def test_only_a_missing_id_counts_as_gone(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, error: int, expected: str
) -> None:
    drive, device, index = _identity(tmp_path)

    def refused(*args: Any) -> Any:
        assert sys.platform == "win32"
        ctypes.set_last_error(error)
        return file_ids._INVALID_HANDLE

    monkeypatch.setattr(file_ids, "_OpenFileById", refused)
    handles = _Handles(monkeypatch)
    assert file_ids.find_folder(drive, device, index).answer == expected
    assert len(handles.opened) == 1 and handles.all_closed()


@windows_only
@pytest.mark.parametrize("answer", ["fails", "raises", "other_folder", "no_drive_letter"])
def test_every_handle_is_closed_and_an_answer_is_never_followed_blindly(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, answer: str
) -> None:
    folder = tmp_path / "Private"
    folder.mkdir()
    other = tmp_path / "Other"
    other.mkdir()
    drive, device, index = _identity(folder)
    texts = {
        "other_folder": "\\\\?\\" + str(other),
        "no_drive_letter": "\\\\?\\Volume{00000000-0000-0000-0000-000000000000}\\Private",
    }

    def final_path(handle: Any, buffer: Any, size: int, flags: int) -> int:
        if answer == "fails":
            return 0
        if answer == "raises":
            raise RuntimeError("native failure")
        buffer.value = texts[answer]
        return len(texts[answer])

    monkeypatch.setattr(file_ids, "_GetFinalPathNameByHandleW", final_path)
    handles = _Handles(monkeypatch)
    if answer == "raises":
        with pytest.raises(RuntimeError):
            file_ids.find_folder(drive, device, index)
    else:
        assert file_ids.find_folder(drive, device, index) == file_ids.UNKNOWN
    assert len(handles.opened) == 2 and handles.all_closed()


@windows_only
def test_an_identity_out_of_range_is_never_asked(monkeypatch: pytest.MonkeyPatch) -> None:
    def never(*args: Any) -> Any:
        raise AssertionError("asked")

    monkeypatch.setattr(file_ids, "_final_path_by_id", never)
    for index in (0, -1, 1 << 128):
        assert file_ids.find_folder("C:\\", 1, index) == file_ids.UNKNOWN


@pytest.mark.skipif(sys.platform == "win32", reason="the answer off Windows")
def test_off_windows_the_file_system_is_never_asked(tmp_path: Path) -> None:
    info = os.stat(tmp_path)
    assert file_ids.find_folder("/", info.st_dev, info.st_ino) == file_ids.UNKNOWN
