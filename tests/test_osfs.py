"""File primitives: no-replace rename, directory fsync, final path, filesystem type, private
create. Synthetic scratch files and a synthetic mountinfo text only."""

from __future__ import annotations

import errno
import io
import os
import stat
import sys
import threading
from collections.abc import Callable
from pathlib import Path
from typing import BinaryIO

import pytest

from viki_agent import osfs

posix_only = pytest.mark.skipif(sys.platform == "win32", reason="POSIX primitives only")
macos_only = pytest.mark.skipif(sys.platform != "darwin", reason="macOS primitives only")
windows_only = pytest.mark.skipif(sys.platform != "win32", reason="Windows primitive only")
# Only stops the test if the fix regresses and the open blocks on the FIFO again; a fixed open
# refuses a FIFO record at once, without waiting for a writer.
HANG_GUARD_S = 30


@pytest.mark.parametrize(
    "step",
    [
        os.open,
        os.scandir,
        os.path.islink,
        # Elsewhere the mode of the folder decides, not the entry's.
        pytest.param(os.unlink, marks=posix_only),
    ],
)
def test_a_delete_retries_no_step_that_deletes_nothing(
    tmp_path: Path, step: Callable[..., object]
) -> None:
    """Such a step's own error is the reason a caller sees: a retry of `islink` would answer
    instead of raising, and one of `open` lacks its flags."""
    refused = PermissionError(errno.EACCES, "synthetic")
    with pytest.raises(PermissionError) as caught:
        osfs.writable_again(step, str(tmp_path), refused)
    assert caught.value is refused


def test_remove_tree_deletes_a_folder_with_a_path_past_max_path(tmp_path: Path) -> None:
    folder = tmp_path / "folder"
    deep = folder / ("p" * 120) / ("q" * 120)
    os.makedirs(osfs.long_path(deep))
    Path(osfs.long_path(deep / "deep.txt")).write_text("x", encoding="utf-8")
    assert len(str(deep / "deep.txt")) > 260
    (folder / "beside.txt").write_text("x", encoding="utf-8")
    osfs.remove_tree(folder)
    assert not folder.exists()


def test_rename_no_replace_moves_a_file(tmp_path: Path) -> None:
    src, dst = tmp_path / "stage", tmp_path / "final"
    src.write_bytes(b"synthetic stage")
    osfs.rename_no_replace(src, dst)
    assert not src.exists()
    assert dst.read_bytes() == b"synthetic stage"


def test_rename_no_replace_refuses_an_existing_destination(tmp_path: Path) -> None:
    src, dst = tmp_path / "stage", tmp_path / "final"
    src.write_bytes(b"synthetic stage")
    dst.write_bytes(b"synthetic final")
    with pytest.raises(FileExistsError):
        osfs.rename_no_replace(src, dst)
    assert src.read_bytes() == b"synthetic stage"
    assert dst.read_bytes() == b"synthetic final"


def test_rename_no_replace_reports_a_missing_source(tmp_path: Path) -> None:
    with pytest.raises(FileNotFoundError):
        osfs.rename_no_replace(tmp_path / "absent", tmp_path / "final")
    assert not (tmp_path / "final").exists()


def test_open_new_private_refuses_an_existing_path(tmp_path: Path) -> None:
    path = tmp_path / "blob"
    with osfs.open_new_private(path) as handle:
        handle.write(b"synthetic blob")
    with pytest.raises(FileExistsError):
        osfs.open_new_private(path)
    assert path.read_bytes() == b"synthetic blob"


_MOUNTINFO = "\n".join(
    [
        "22 1 8:1 / / rw,relatime shared:1 - ext4 /dev/sda1 rw",
        "30 22 8:2 / /home rw,relatime shared:2 - xfs /dev/sda2 rw",
        "31 30 0:40 / /home/user/My\\040Share rw,relatime shared:3 - cifs //server/share rw",
        "32 30 0:41 / /home/user/remote rw,nosuid master:4 shared:5 - fuse.sshfs host:/ rw",
        "33 22 0:42 / /homework rw - tmpfs tmpfs rw",
        "",
    ]
)


@pytest.mark.parametrize(
    ("path", "kind"),
    [
        ("/", "ext4"),
        ("/etc/hosts", "ext4"),
        ("/home", "xfs"),
        ("/home/user/notes", "xfs"),
        ("/home/user/My Share", "cifs"),
        ("/home/user/My Share/vault", "cifs"),
        ("/home/user/My Shared", "xfs"),
        ("/home/user/remote/vault", "fuse.sshfs"),
        ("/homework/vault", "tmpfs"),
    ],
)
def test_mount_type_picks_the_longest_containing_mount(path: str, kind: str) -> None:
    assert osfs._mount_type(_MOUNTINFO, path) == kind


def test_mount_type_is_empty_when_no_mount_contains_the_path() -> None:
    assert osfs._mount_type(_MOUNTINFO.replace(" / / ", " / /sys "), "/home2/vault") == ""
    assert osfs._mount_type("", "/home/vault") == ""


def test_mount_type_takes_the_later_of_two_mounts_on_one_point() -> None:
    stacked = _MOUNTINFO + "40 30 0:50 / /home rw - nfs4 server:/home rw\n"
    assert osfs._mount_type(stacked, "/home/user/notes") == "nfs4"


@posix_only
def test_open_new_private_creates_mode_0600_under_umask_022(tmp_path: Path) -> None:
    assert sys.platform != "win32"
    previous = os.umask(0o022)
    try:
        with osfs.open_new_private(tmp_path / "blob") as handle:
            handle.write(b"synthetic blob")
    finally:
        os.umask(previous)
    assert stat.S_IMODE(os.lstat(tmp_path / "blob").st_mode) == 0o600


@posix_only
def test_open_new_private_refuses_a_symlink(tmp_path: Path) -> None:
    assert sys.platform != "win32"
    target = tmp_path / "target"
    (tmp_path / "link").symlink_to(target)
    with pytest.raises(FileExistsError):
        osfs.open_new_private(tmp_path / "link")
    assert not target.exists()


@posix_only
def test_rename_no_replace_refuses_an_existing_empty_directory(tmp_path: Path) -> None:
    assert sys.platform != "win32"
    src, dst = tmp_path / "stage", tmp_path / "final"
    src.mkdir()
    (src / "source").write_bytes(b"synthetic avatar")
    dst.mkdir()
    with pytest.raises(FileExistsError):
        osfs.rename_no_replace(src, dst)
    assert (src / "source").read_bytes() == b"synthetic avatar"
    assert list(dst.iterdir()) == []


@posix_only
def test_unsupported_flag_falls_back_to_link_then_unlink(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert sys.platform != "win32"
    monkeypatch.setattr(osfs, "_rename_exclusive", lambda src, dst: errno.EINVAL)
    src, dst = tmp_path / "stage", tmp_path / "final"
    src.write_bytes(b"synthetic stage")
    osfs.rename_no_replace(src, dst)
    assert not src.exists()
    assert dst.read_bytes() == b"synthetic stage"

    src.write_bytes(b"synthetic second")
    with pytest.raises(FileExistsError):
        osfs.rename_no_replace(src, dst)
    assert src.read_bytes() == b"synthetic second"
    assert dst.read_bytes() == b"synthetic stage"

    directory = tmp_path / "stage-dir"
    directory.mkdir()
    with pytest.raises(OSError) as refused:
        osfs.rename_no_replace(directory, tmp_path / "final-dir")
    assert refused.value.errno == errno.ENOTSUP
    assert directory.is_dir()
    assert not (tmp_path / "final-dir").exists()


@posix_only
def test_other_native_errors_are_raised(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    assert sys.platform != "win32"
    monkeypatch.setattr(osfs, "_rename_exclusive", lambda src, dst: errno.EACCES)
    src = tmp_path / "stage"
    src.write_bytes(b"synthetic stage")
    with pytest.raises(PermissionError):
        osfs.rename_no_replace(src, tmp_path / "final")
    assert src.exists()


@posix_only
def test_rename_at_no_replace_moves_a_file_between_directory_descriptors(tmp_path: Path) -> None:
    assert sys.platform != "win32"
    src_dir, dst_dir = tmp_path / "src", tmp_path / "dst"
    src_dir.mkdir()
    dst_dir.mkdir()
    (src_dir / "note.md").write_bytes(b"synthetic note")
    src_fd = os.open(src_dir, os.O_RDONLY | os.O_DIRECTORY)
    dst_fd = os.open(dst_dir, os.O_RDONLY | os.O_DIRECTORY)
    try:
        osfs.rename_at_no_replace(src_fd, "note.md", dst_fd, "note.md")
    finally:
        os.close(src_fd)
        os.close(dst_fd)
    assert not (src_dir / "note.md").exists()
    assert (dst_dir / "note.md").read_bytes() == b"synthetic note"


@posix_only
def test_rename_at_no_replace_refuses_an_existing_destination(tmp_path: Path) -> None:
    assert sys.platform != "win32"
    src_dir, dst_dir = tmp_path / "src", tmp_path / "dst"
    src_dir.mkdir()
    dst_dir.mkdir()
    (src_dir / "note.md").write_bytes(b"synthetic stage")
    (dst_dir / "note.md").write_bytes(b"synthetic final")
    src_fd = os.open(src_dir, os.O_RDONLY | os.O_DIRECTORY)
    dst_fd = os.open(dst_dir, os.O_RDONLY | os.O_DIRECTORY)
    try:
        with pytest.raises(FileExistsError):
            osfs.rename_at_no_replace(src_fd, "note.md", dst_fd, "note.md")
    finally:
        os.close(src_fd)
        os.close(dst_fd)
    assert (src_dir / "note.md").read_bytes() == b"synthetic stage"
    assert (dst_dir / "note.md").read_bytes() == b"synthetic final"


@posix_only
def test_rename_at_no_replace_reports_an_unsupported_flag_without_fallback(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert sys.platform != "win32"
    src_dir, dst_dir = tmp_path / "src", tmp_path / "dst"
    src_dir.mkdir()
    dst_dir.mkdir()
    source = src_dir / "note.md"
    source.write_bytes(b"synthetic stage")
    src_fd = os.open(src_dir, os.O_RDONLY | os.O_DIRECTORY)
    dst_fd = os.open(dst_dir, os.O_RDONLY | os.O_DIRECTORY)
    try:
        for unsupported in (errno.EINVAL, errno.ENOSYS):
            monkeypatch.setattr(osfs, "_rename_exclusive_at", lambda *a, code=unsupported: code)
            with pytest.raises(OSError) as refused:
                osfs.rename_at_no_replace(src_fd, "note.md", dst_fd, "note.md")
            assert refused.value.errno == errno.ENOTSUP
            assert source.read_bytes() == b"synthetic stage"
            assert not (dst_dir / "note.md").exists()
            assert os.stat(source).st_nlink == 1
    finally:
        os.close(src_fd)
        os.close(dst_fd)


@posix_only
def test_fsync_dir_and_filesystem_type_on_scratch(tmp_path: Path) -> None:
    assert sys.platform != "win32"
    osfs.fsync_dir(tmp_path)
    assert osfs.filesystem_type(str(tmp_path)) != ""


@posix_only
def test_final_path_names_the_open_file(tmp_path: Path) -> None:
    assert sys.platform != "win32"
    path = tmp_path / "note.md"
    path.write_bytes(b"synthetic note")
    fd = os.open(path, os.O_RDONLY)
    try:
        assert osfs.final_path(fd) == os.path.realpath(path)
    finally:
        os.close(fd)


@macos_only
def test_final_path_returns_the_spelling_on_disk(tmp_path: Path) -> None:
    assert sys.platform == "darwin"
    (tmp_path / "Notes").mkdir()
    fd = os.open(tmp_path / "notes", os.O_RDONLY)
    try:
        assert osfs.final_path(fd).endswith("/Notes")
    finally:
        os.close(fd)


@macos_only
def test_filesystem_type_reads_apfs(tmp_path: Path) -> None:
    assert sys.platform == "darwin"
    assert osfs.filesystem_type(str(tmp_path)) == "apfs"


def test_read_regular_reads_at_most_the_bound(tmp_path: Path) -> None:
    path = tmp_path / "note.txt"
    path.write_bytes(b"hello world")
    assert osfs.read_regular(path, 5) == b"hello"
    assert osfs.read_regular(path, 100) == b"hello world"
    assert osfs.read_regular(path, 3, offset=6) == b"wor"
    assert osfs.read_regular(path, 100, offset=11) == b""
    assert osfs.read_regular(path, 100, offset=50) == b""


@pytest.mark.parametrize("offset", [None, 3])
def test_read_regular_goes_on_after_a_short_system_read(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, offset: int | None
) -> None:
    short = 64 * 1024
    data = bytes(range(256)) * 1024  # 256 KiB
    path = tmp_path / "large.md"
    path.write_bytes(data)
    if sys.platform == "win32":

        class ShortFile(io.FileIO):
            def read(self, size: int | None = -1, /) -> bytes | None:
                return super().read(min(short, len(data) if size is None or size < 0 else size))

        monkeypatch.setattr(osfs, "open", lambda *_args, **_kw: ShortFile(path), raising=False)
    else:
        read = os.read
        monkeypatch.setattr(osfs.os, "read", lambda fd, size: read(fd, min(short, size)))
    assert osfs.read_regular(path, len(data) + 1, offset=offset) == data[offset or 0 :]
    assert osfs.read_regular(path, 100_000, offset=offset) == data[offset or 0 :][:100_000]


@pytest.mark.parametrize("refuse", [False, True])
def test_read_regular_validates_before_bytes_and_closes_the_descriptor(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, refuse: bool
) -> None:
    path = tmp_path / "note.txt"
    path.write_bytes(b"synthetic text")
    opened: list[int] = []
    reads: list[int] = []
    if sys.platform == "win32":
        real_open = open

        def spy_open(*args: object, **kwargs: object) -> BinaryIO:
            source = real_open(*args, **kwargs)  # type: ignore[call-overload]
            read = source.read

            def spy_read(size: int = -1) -> bytes:
                reads.append(size)
                return read(size)

            source.read = spy_read  # type: ignore[method-assign]
            return source

        monkeypatch.setattr(osfs, "open", spy_open, raising=False)
    else:
        real_read = os.read

        def spy_os_read(fd: int, size: int) -> bytes:
            reads.append(size)
            return real_read(fd, size)

        monkeypatch.setattr(os, "read", spy_os_read)

    def validate(fd: int) -> None:
        assert reads == []
        assert stat.S_ISREG(os.fstat(fd).st_mode)
        opened.append(fd)
        if refuse:
            raise ValueError("synthetic refusal")

    if refuse:
        with pytest.raises(ValueError, match="synthetic refusal"):
            osfs.read_regular(path, 10, pre_read=validate)
        assert reads == []
    else:
        assert osfs.read_regular(path, 10, pre_read=validate) == b"synthetic "
        assert reads == [10]
    (fd,) = opened
    with pytest.raises(OSError):
        os.fstat(fd)


@windows_only
def test_read_regular_bounds_the_windows_read_to_the_files_size(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert sys.platform == "win32"
    small = tmp_path / "small.txt"
    small.write_bytes(b"hello")
    large = tmp_path / "large.txt"
    large.write_bytes(b"x" * 200)
    requested: list[int] = []
    real_open = open

    def spy_open(*args: object, **kwargs: object) -> BinaryIO:
        source = real_open(*args, **kwargs)  # type: ignore[call-overload]
        real_read = source.read

        def spy_read(size: int = -1) -> bytes:
            requested.append(size)
            return real_read(size)

        source.read = spy_read  # type: ignore[method-assign]
        return source

    monkeypatch.setattr(osfs, "open", spy_open, raising=False)
    assert osfs.read_regular(small, 1024 * 1024) == b"hello"
    assert osfs.read_regular(large, 100) == b"x" * 100
    assert osfs.read_regular(small, 100, offset=3) == b"lo"
    # At most the remaining size + 1 or the caller's limit; the 1s confirm the end of the file.
    assert requested == [6, 1, 100, 3, 1]


@posix_only
def test_read_regular_bounds_the_posix_read_to_the_files_size(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    assert sys.platform != "win32"
    small = tmp_path / "small.txt"
    small.write_bytes(b"hello")
    large = tmp_path / "large.txt"
    large.write_bytes(b"x" * 200)
    requested: list[int] = []
    real_read = os.read

    def spy_read(fd: int, size: int) -> bytes:
        requested.append(size)
        return real_read(fd, size)

    monkeypatch.setattr(os, "read", spy_read)
    assert osfs.read_regular(small, 1024 * 1024) == b"hello"
    assert osfs.read_regular(large, 100) == b"x" * 100
    assert osfs.read_regular(small, 100, offset=3) == b"lo"
    # At most the remaining size + 1 or the caller's limit; the 1s confirm the end of the file.
    assert requested == [6, 1, 100, 3, 1]


@posix_only
def test_read_regular_opens_with_o_noctty(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A mutant that drops O_NOCTTY from the open flags must fail this."""
    assert sys.platform != "win32"
    path = tmp_path / "note.txt"
    path.write_bytes(b"hello")
    seen_flags: list[int] = []
    real_open = os.open

    def spy_open(path_arg: object, flags: int, *args: object) -> int:
        seen_flags.append(flags)
        return real_open(path_arg, flags, *args)  # type: ignore[arg-type]

    monkeypatch.setattr(os, "open", spy_open)
    osfs.read_regular(path, 10)
    assert seen_flags[0] & os.O_NOCTTY != 0


def test_read_regular_reports_a_missing_file(tmp_path: Path) -> None:
    with pytest.raises(FileNotFoundError):
        osfs.read_regular(tmp_path / "does-not-exist", 10)


@posix_only
def test_read_regular_refuses_a_directory(tmp_path: Path) -> None:
    assert sys.platform != "win32"
    # errno.EINVAL, not os.read's own EISDIR: this proves the type check runs, not merely that
    # os.read happens to refuse a directory on its own.
    with pytest.raises(OSError) as refused:
        osfs.read_regular(tmp_path, 10)
    assert refused.value.errno == errno.EINVAL


@posix_only
def test_read_regular_refuses_a_device(tmp_path: Path) -> None:
    """A type check narrowed to `S_ISFIFO` (devices allowed) would read /dev/null's or
    /dev/zero's bytes instead of refusing them; this must fail under that mutant."""
    assert sys.platform != "win32"
    link = tmp_path / "linked-device"
    link.symlink_to("/dev/null")
    with pytest.raises(OSError):
        osfs.read_regular(link, 10)


@posix_only
def test_read_regular_refuses_a_symlink_when_told_not_to_follow(tmp_path: Path) -> None:
    assert sys.platform != "win32"
    target = tmp_path / "target.txt"
    target.write_bytes(b"secret")
    link = tmp_path / "link.txt"
    link.symlink_to(target)
    with pytest.raises(OSError):
        osfs.read_regular(link, 10, follow_symlinks=False)
    assert osfs.read_regular(link, 10) == b"secret"  # following is still the default


@posix_only
def test_read_regular_refuses_a_fifo_without_blocking(tmp_path: Path) -> None:
    assert sys.platform != "win32"
    fifo = tmp_path / "settings.json"
    os.mkfifo(fifo)

    outcome: list[BaseException | None] = []

    def call() -> None:
        try:
            osfs.read_regular(fifo, 4096)
        except BaseException as exc:  # noqa: BLE001 - reported on the main thread below
            outcome.append(exc)
        else:
            outcome.append(None)

    thread = threading.Thread(target=call, daemon=True)
    thread.start()
    thread.join(HANG_GUARD_S)
    if thread.is_alive():
        # Release the blocked reader before failing, so a failing run never leaves a hung thread.
        writer = os.open(fifo, os.O_WRONLY | os.O_NONBLOCK)
        os.close(writer)
        thread.join(HANG_GUARD_S)
        pytest.fail("the open blocked on the FIFO instead of refusing it at once")

    assert isinstance(outcome[0], OSError)


# Long paths: the extended-length form for walks, and the rule the writers keep so that a plain
# path reader (the app's, Explorer's) can always open what was written.


def _padded(base: Path, units: int, *, suffix: str = "") -> Path:
    """A child of `base` whose absolute path is exactly `units` UTF-16 units long."""
    leaf = units - osfs.path_units(base) - 1
    assert leaf > len(suffix), "the scratch folder is too deep for this case"
    return base / ("p" * (leaf - len(suffix)) + suffix)


@windows_only
def test_long_path_lists_and_stats_a_300_character_path(tmp_path: Path) -> None:
    """A path past MAX_PATH lists and stats through `long_path`; with long paths off (the
    Windows default) the plain spelling of the same path does not."""
    folders = [tmp_path]
    while osfs.path_units(folders[-1]) < 280:
        folders.append(folders[-1] / ("d" * 60))
    note = folders[-1] / "note.md"
    assert osfs.path_units(note) >= 300
    for folder in folders[1:]:
        os.mkdir(osfs.long_path(folder))
    try:
        with open(osfs.long_path(note), "wb") as handle:
            handle.write(b"kept")
        assert os.listdir(osfs.long_path(folders[-1])) == ["note.md"]
        assert os.stat(osfs.long_path(note)).st_size == 4
        if osfs.max_path_applies():
            with pytest.raises(OSError):
                os.stat(note)
    finally:
        if os.path.lexists(osfs.long_path(note)):
            os.unlink(osfs.long_path(note))
        for folder in reversed(folders[1:]):
            os.rmdir(osfs.long_path(folder))


@windows_only
def test_long_path_spells_each_windows_form_as_the_walk_needs_it(tmp_path: Path) -> None:
    assert osfs.long_path(tmp_path) == "\\\\?\\" + str(tmp_path)
    assert osfs.long_path(str(tmp_path)) == "\\\\?\\" + str(tmp_path)
    assert osfs.long_path("\\\\server\\share\\note.md") == "\\\\?\\UNC\\server\\share\\note.md"
    assert osfs.long_path("\\\\.\\PIPE\\name") == "\\\\.\\PIPE\\name"
    assert osfs.long_path("\\\\?\\C:\\already") == "\\\\?\\C:\\already"
    assert osfs.long_path("relative") == "\\\\?\\" + os.path.abspath("relative")


@posix_only
def test_long_path_leaves_a_posix_path_as_it_is(tmp_path: Path) -> None:
    assert osfs.long_path(tmp_path) == str(tmp_path)
    assert osfs.long_path("relative/x") == "relative/x"


def test_path_units_counts_utf16_units_of_the_absolute_path(tmp_path: Path) -> None:
    base = osfs.path_units(tmp_path / "a")
    assert base == len(str((tmp_path / "a").absolute()))
    assert osfs.path_units(tmp_path / "\u6df1") == base  # one Japanese character, one unit
    assert osfs.path_units(tmp_path / "\U0001f600") == base + 1  # an emoji is two units
    assert osfs.path_units(str(tmp_path / "a")) == base


def test_readable_path_allows_259_units_and_refuses_260_when_the_limit_applies(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(osfs, "max_path_applies", lambda: True)
    assert (osfs.MAX_READABLE_FILE, osfs.MAX_READABLE_FOLDER) == (259, 247)
    assert osfs.readable_path(_padded(tmp_path, 259, suffix=".md"))
    assert not osfs.readable_path(_padded(tmp_path, 260, suffix=".md"))
    assert osfs.readable_path(_padded(tmp_path, 247), folder=True)
    assert not osfs.readable_path(_padded(tmp_path, 248), folder=True)
    assert osfs.readable_path(_padded(tmp_path, 248))  # the same path as a file is fine


def test_readable_path_never_refuses_when_long_paths_are_on(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(osfs, "max_path_applies", lambda: False)
    assert osfs.readable_path(tmp_path / ("p" * 255) / ("q" * 255))
    assert osfs.readable_path(tmp_path / ("p" * 255) / ("q" * 255), folder=True)


def test_max_path_applies_follows_the_system_and_this_process(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    if sys.platform != "win32":
        assert osfs.max_path_applies() is False
        return
    import ctypes

    enabled = ctypes.WinDLL("ntdll").RtlAreLongPathsEnabled()
    assert osfs.max_path_applies() is (not enabled)

    def broken(*_args: object, **_kwargs: object) -> object:
        raise OSError("no such library")

    osfs.max_path_applies.cache_clear()
    try:
        monkeypatch.setattr(osfs.ctypes, "WinDLL", broken)
        assert osfs.max_path_applies() is True  # a failed query counts as "the limit applies"
    finally:
        monkeypatch.undo()
        osfs.max_path_applies.cache_clear()
    assert osfs.max_path_applies() is (not enabled)
