"""File primitives several modules need: a rename that never replaces its destination, a
directory-fd-relative twin of it, a directory fsync, the final path of an open descriptor, the
filesystem type of a path, a type-checked bounded read, the create-exclusive private file, the
delete of a folder that holds read-only entries or long paths, and the Windows path-length rules
(the extended-length form, and whether a plain-path reader can open a path). It starts no
process."""

from __future__ import annotations

import ctypes
import errno
import functools
import os
import re
import shutil
import stat
import sys
from collections.abc import Callable
from pathlib import Path
from typing import BinaryIO

# The native no-replace rename reports these when the kernel or the filesystem lacks the flag.
_UNSUPPORTED = frozenset({errno.EINVAL, errno.ENOSYS, errno.ENOTSUP, errno.EOPNOTSUPP})
_ESCAPE = re.compile(r"\\([0-7]{3})")

# The longest absolute path, in UTF-16 units, that a plain Win32 path opens while long paths are
# off (MAX_PATH less its terminating null), and the longest folder Windows creates by a plain
# path (MAX_PATH less 12, room for an 8.3 name, less the null).
MAX_READABLE_FILE = 259
MAX_READABLE_FOLDER = 247


def long_path(path: str | os.PathLike[str]) -> str:
    """`path` as an OS call takes it past MAX_PATH: on Windows its absolute `\\\\?\\` form
    (`\\\\?\\UNC\\` for a UNC path; a `\\\\.\\` device path, or one already in the extended
    form, as it is), so a long path lists and stats with long paths off; elsewhere the path as
    it is."""
    raw = os.fspath(path)
    if sys.platform != "win32" or raw.startswith("\\\\?\\"):
        return raw
    full = os.path.abspath(raw)
    if full.startswith("\\\\.\\"):
        return full
    if full.startswith("\\\\"):
        return "\\\\?\\UNC\\" + full[2:]
    return "\\\\?\\" + full


@functools.cache
def max_path_applies() -> bool:
    """Whether plain Win32 paths in this process stop at MAX_PATH: always False off Windows; on
    Windows True unless both the system setting and this process's manifest enable long paths,
    which `RtlAreLongPathsEnabled` reports together. A failed query counts as True. Read once per
    process: the answer cannot change while the process runs."""
    if sys.platform != "win32":
        return False
    try:
        return not ctypes.WinDLL("ntdll").RtlAreLongPathsEnabled()
    except OSError, AttributeError:
        return True


def path_units(path: str | os.PathLike[str]) -> int:
    """The length of `path`'s absolute spelling in UTF-16 code units, the unit MAX_PATH counts
    (a character outside the Basic Multilingual Plane counts 2)."""
    spelled = str(Path(path).absolute())
    return len(spelled.encode("utf-16-le", "surrogatepass")) // 2


def readable_path(path: str | os.PathLike[str], *, folder: bool = False) -> bool:
    """Whether a plain-path reader (the app's own readers, Explorer, most Windows programs) can
    open `path` here, or, with `folder`, create it as a folder. Always True when long paths are
    on, or off Windows."""
    if not max_path_applies():
        return True
    return path_units(path) <= (MAX_READABLE_FOLDER if folder else MAX_READABLE_FILE)


if sys.platform != "win32":
    import fcntl

    _libc = ctypes.CDLL(None, use_errno=True)

    if sys.platform == "darwin":
        _RENAME_EXCL = 0x4
        _renamex_np = getattr(_libc, "renamex_np", None)
        if _renamex_np is not None:
            _renamex_np.argtypes = (ctypes.c_char_p, ctypes.c_char_p, ctypes.c_uint)
            _renamex_np.restype = ctypes.c_int

        _renameatx_np = getattr(_libc, "renameatx_np", None)
        if _renameatx_np is not None:
            _renameatx_np.argtypes = (
                ctypes.c_int,
                ctypes.c_char_p,
                ctypes.c_int,
                ctypes.c_char_p,
                ctypes.c_uint,
            )
            _renameatx_np.restype = ctypes.c_int

        class _Statfs(ctypes.Structure):
            # The arm64 `struct statfs` (64-bit inodes), the only macOS layout supported.
            _fields_ = [
                ("f_bsize", ctypes.c_uint32),
                ("f_iosize", ctypes.c_int32),
                ("f_blocks", ctypes.c_uint64),
                ("f_bfree", ctypes.c_uint64),
                ("f_bavail", ctypes.c_uint64),
                ("f_files", ctypes.c_uint64),
                ("f_ffree", ctypes.c_uint64),
                ("f_fsid", ctypes.c_int32 * 2),
                ("f_owner", ctypes.c_uint32),
                ("f_type", ctypes.c_uint32),
                ("f_flags", ctypes.c_uint32),
                ("f_fssubtype", ctypes.c_uint32),
                ("f_fstypename", ctypes.c_char * 16),
                ("f_mntonname", ctypes.c_char * 1024),
                ("f_mntfromname", ctypes.c_char * 1024),
                ("f_flags_ext", ctypes.c_uint32),
                ("f_reserved", ctypes.c_uint32 * 7),
            ]

        _statfs = _libc.statfs
        _statfs.argtypes = (ctypes.c_char_p, ctypes.POINTER(_Statfs))
        _statfs.restype = ctypes.c_int

        def _rename_exclusive(src: bytes, dst: bytes) -> int:
            """Return 0 once `src` is renamed to an absent `dst`, else the errno."""
            if _renamex_np is None:
                return errno.ENOSYS
            return 0 if _renamex_np(src, dst, _RENAME_EXCL) == 0 else ctypes.get_errno()

        def _rename_exclusive_at(src_dir_fd: int, src: bytes, dst_dir_fd: int, dst: bytes) -> int:
            """Return 0 once `src` under `src_dir_fd` is renamed to an absent `dst` under
            `dst_dir_fd`, else the errno."""
            if _renameatx_np is None:
                return errno.ENOSYS
            result = _renameatx_np(src_dir_fd, src, dst_dir_fd, dst, _RENAME_EXCL)
            return 0 if result == 0 else ctypes.get_errno()

    else:
        _AT_FDCWD = -100
        _RENAME_NOREPLACE = 1
        _renameat2 = getattr(_libc, "renameat2", None)  # glibc 2.28 and later
        if _renameat2 is not None:
            _renameat2.argtypes = (
                ctypes.c_int,
                ctypes.c_char_p,
                ctypes.c_int,
                ctypes.c_char_p,
                ctypes.c_uint,
            )
            _renameat2.restype = ctypes.c_int

        def _rename_exclusive(src: bytes, dst: bytes) -> int:
            """Return 0 once `src` is renamed to an absent `dst`, else the errno."""
            if _renameat2 is None:
                return errno.ENOSYS
            result = _renameat2(_AT_FDCWD, src, _AT_FDCWD, dst, _RENAME_NOREPLACE)
            return 0 if result == 0 else ctypes.get_errno()

        def _rename_exclusive_at(src_dir_fd: int, src: bytes, dst_dir_fd: int, dst: bytes) -> int:
            """Return 0 once `src` under `src_dir_fd` is renamed to an absent `dst` under
            `dst_dir_fd`, else the errno."""
            if _renameat2 is None:
                return errno.ENOSYS
            result = _renameat2(src_dir_fd, src, dst_dir_fd, dst, _RENAME_NOREPLACE)
            return 0 if result == 0 else ctypes.get_errno()

    def final_path(fd: int) -> str:
        """The path the kernel holds for an open descriptor: on macOS, the spelling on disk."""
        if sys.platform == "darwin":
            name = fcntl.fcntl(fd, fcntl.F_GETPATH, bytes(1024))
            return os.fsdecode(name.split(b"\0", 1)[0])
        return os.readlink(f"/proc/self/fd/{fd}")

    def filesystem_type(path: str) -> str:
        """The type name of the filesystem that holds `path`, such as `apfs` or `nfs4`."""
        if sys.platform == "darwin":
            info = _Statfs()
            if _statfs(os.fsencode(path), ctypes.byref(info)) != 0:
                code = ctypes.get_errno()
                raise OSError(code, os.strerror(code))
            return os.fsdecode(info.f_fstypename)
        # surrogateescape keeps a non-UTF-8 mount point comparable with os.fsdecode paths.
        mountinfo = Path("/proc/self/mountinfo").read_text(
            encoding="utf-8", errors="surrogateescape"
        )
        return _mount_type(mountinfo, os.path.realpath(path))

    def rename_at_no_replace(src_dir_fd: int, src: str, dst_dir_fd: int, dst: str) -> None:
        """Rename leaf `src` under `src_dir_fd` to leaf `dst` under `dst_dir_fd`, raising
        FileExistsError rather than replacing an existing `dst`.

        Raises `OSError(ENOTSUP)` when the kernel, libc or filesystem lacks the no-replace
        rename flag, or the native symbol is missing. Unlike `rename_no_replace`, this never
        falls back to a link-and-unlink: a directory-relative hard link has no portable ctypes
        binding, and the caller (a directory-fd-relative publication step) needs a plain refusal
        it can map to `unsupported_filesystem`, not a silent degrade.
        """
        source, target = os.fsencode(src), os.fsencode(dst)
        code = _rename_exclusive_at(src_dir_fd, source, dst_dir_fd, target)
        if code == 0:
            return
        if code in _UNSUPPORTED:
            raise OSError(errno.ENOTSUP, os.strerror(errno.ENOTSUP))
        raise OSError(code, os.strerror(code))  # EEXIST constructs FileExistsError.


def rename_no_replace(src: str | os.PathLike[str], dst: str | os.PathLike[str]) -> None:
    """Rename `src` to `dst`, raising FileExistsError rather than replacing an existing `dst`."""
    if sys.platform == "win32":
        os.rename(src, dst)  # Windows rename never replaces an existing destination.
        return
    source, target = os.fsencode(src), os.fsencode(dst)
    code = _rename_exclusive(source, target)
    if code == 0:
        return
    if code not in _UNSUPPORTED:
        raise OSError(code, os.strerror(code))  # EEXIST constructs FileExistsError.
    # A hard link is create-exclusive too. It cannot move a directory, so that is refused.
    if stat.S_ISDIR(os.lstat(source).st_mode):
        raise OSError(errno.ENOTSUP, "no-replace directory rename is not supported here")
    os.link(source, target)
    os.unlink(source)


def fsync_dir(path: str | os.PathLike[str]) -> None:
    """Flush a rename or create in the directory to the drive. macOS drive caches also need
    F_FULLFSYNC, which neither this nor SQLite's default uses."""
    if sys.platform == "win32":
        return  # A directory cannot be opened for this on Windows.
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY | os.O_CLOEXEC)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def _read_up_to(read: Callable[[int], bytes | None], amount: int) -> bytes:
    """`amount` bytes, or fewer only at the end of the file. One system read may return less than
    it was asked for, as a Windows drive under WSL does after 64 KiB."""
    data = bytearray()
    while len(data) < amount and (chunk := read(amount - len(data))):
        data += chunk
    return bytes(data)


def read_regular(
    path: str | os.PathLike[str],
    limit: int,
    *,
    follow_symlinks: bool = True,
    pre_read: Callable[[int], None] | None = None,
    offset: int | None = None,
) -> bytes:
    """Read at most `limit` bytes of a regular file, optionally starting at a byte offset.

    Refuses (OSError) a FIFO, a device or a directory, and a symlink when `follow_symlinks` is
    False, instead of blocking on or following one: a plain open can stall forever on a FIFO or
    a link to a terminal, and would otherwise follow a link past a caller's own check. A missing
    or permission-denied path raises as `open` already would. Windows does a plain read:
    the non-blocking, type-checked open is a POSIX mechanism. The descriptor's own fstat bounds
    the request to the remaining bytes plus one. `pre_read` may validate that descriptor before
    any seek or read. A refusal closes it just as a read failure does.
    """
    if sys.platform == "win32":
        # An explicit window (including an offset of zero) must not read ahead.
        with open(path, "rb", buffering=-1 if offset is None else 0) as source:
            size = os.fstat(source.fileno()).st_size
            if pre_read is not None:
                pre_read(source.fileno())
            if offset:
                source.seek(offset)
                size = max(0, size - offset)
            return _read_up_to(source.read, min(limit, size + 1))
    # O_NOCTTY: a link to a terminal must not become this process's controlling terminal just
    # because it was opened; the plain open this replaces had the same exposure.
    flags = os.O_RDONLY | os.O_NONBLOCK | os.O_CLOEXEC | os.O_NOCTTY
    if not follow_symlinks:
        flags |= os.O_NOFOLLOW
    fd = os.open(path, flags)
    try:
        info = os.fstat(fd)
        if not stat.S_ISREG(info.st_mode):
            raise OSError(errno.EINVAL, "refusing a non-regular file", os.fsdecode(path))
        if pre_read is not None:
            pre_read(fd)
        size = info.st_size
        if offset:
            os.lseek(fd, offset, os.SEEK_SET)
            size = max(0, size - offset)
        return _read_up_to(lambda amount: os.read(fd, amount), min(limit, size + 1))
    finally:
        os.close(fd)


def open_new_private(path: str | os.PathLike[str]) -> BinaryIO:
    """Create `path` for writing, refusing an existing path; mode 0600 on POSIX."""
    if sys.platform == "win32":
        return open(path, "xb")
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW | os.O_CLOEXEC
    return os.fdopen(os.open(path, flags, 0o600), "wb")


def writable_again(function: Callable[..., object], path: str, exc: BaseException) -> None:
    """`shutil.rmtree`'s `onexc`: Windows refuses to delete a read-only entry, so there make it
    writable, without following a link, and retry that step once; a second failure propagates.
    Elsewhere, and for a step that deletes nothing (a folder that cannot be read, a link at the
    top), raise the step's own `exc`."""
    if sys.platform != "win32" or function not in (os.unlink, os.rmdir):
        raise exc
    os.chmod(path, stat.S_IMODE(os.lstat(path).st_mode) | stat.S_IWRITE, follow_symlinks=False)
    function(path)


def remove_tree(path: str | os.PathLike[str]) -> None:
    """Delete a folder with its contents, read-only entries (`writable_again`) and, with long
    paths off, those past MAX_PATH too: by a plain path `rmtree` misses such an entry and then
    stops at its folder. A link inside goes as a link. The first entry that cannot go stops it."""
    shutil.rmtree(long_path(path), onexc=writable_again)


def _mount_type(mountinfo: str, path: str) -> str:
    """The filesystem type of the mount in a /proc/self/mountinfo text that holds `path`."""
    found, longest = "", -1
    for line in mountinfo.splitlines():
        fields = line.split(" ")
        if "-" not in fields[6:]:
            continue
        separator = fields.index("-", 6)
        if separator + 1 >= len(fields):
            continue
        mount_point = _ESCAPE.sub(lambda match: chr(int(match[1], 8)), fields[4])
        inside = path == mount_point or path.startswith(mount_point.rstrip("/") + "/")
        # A later line on the same mount point is mounted over the earlier one, so it wins.
        if inside and len(mount_point) >= longest:
            found, longest = fields[separator + 1], len(mount_point)
    return found
