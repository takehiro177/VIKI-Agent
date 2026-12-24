"""Where a folder with a known identity is now, asked of the file system (Windows only).

`find_folder` takes the identity `os.stat` recorded (the volume's device number and the folder's
file id) and answers without listing any folder: `found` with the folder's path now, `gone`
when no file on that volume has the id, or `unknown` when the file system cannot be asked: the
drive letter names another volume or none, the file system keeps no file ids (only NTFS and
ReFS are asked), or a call failed. macOS and Linux have no such call, so off Windows the answer
is always `unknown`.

It opens the volume's root folder and the folder by its id, with no access right beyond
reading their names and no privilege, and closes both on every path. A found path is checked
against the identity before it is returned: it is never taken on trust.
"""

from __future__ import annotations

import ctypes
import ntpath
import os
import sys
from typing import Literal, NamedTuple


class Found(NamedTuple):
    answer: Literal["found", "gone", "unknown"]
    path: str | None = None  # a drive-letter path, only with `found`


UNKNOWN = Found("unknown")
GONE = Found("gone")
LOOKUP_FILESYSTEMS = frozenset({"NTFS", "REFS"})
# The answers of `OpenFileById` that mean no file on the volume has the id: ERROR_FILE_NOT_FOUND
# and ERROR_INVALID_PARAMETER (NTFS's answer for an id whose record was freed or reused).
_GONE_ERRORS = frozenset({2, 87})
_MAX_PATH_CHARS = 32_768

if sys.platform == "win32":
    from ctypes import wintypes

    class _FileIdDescriptor(ctypes.Structure):
        # FILE_ID_DESCRIPTOR: the union holds a 64-bit id (FileIdType) or a 128-bit one
        # (ExtendedFileIdType, which ReFS uses).
        _fields_ = (
            ("dwSize", wintypes.DWORD),
            ("Type", ctypes.c_int),
            ("Id", ctypes.c_ubyte * 16),
        )

    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    _CreateFileW = _kernel32.CreateFileW
    _CreateFileW.restype = wintypes.HANDLE
    _CreateFileW.argtypes = (
        wintypes.LPCWSTR,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.LPVOID,
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.HANDLE,
    )
    _OpenFileById = _kernel32.OpenFileById
    _OpenFileById.restype = wintypes.HANDLE
    _OpenFileById.argtypes = (
        wintypes.HANDLE,
        ctypes.POINTER(_FileIdDescriptor),
        wintypes.DWORD,
        wintypes.DWORD,
        wintypes.LPVOID,
        wintypes.DWORD,
    )
    _GetFinalPathNameByHandleW = _kernel32.GetFinalPathNameByHandleW
    _GetFinalPathNameByHandleW.restype = wintypes.DWORD
    _GetFinalPathNameByHandleW.argtypes = (
        wintypes.HANDLE,
        wintypes.LPWSTR,
        wintypes.DWORD,
        wintypes.DWORD,
    )
    _GetVolumeInformationW = _kernel32.GetVolumeInformationW
    _GetVolumeInformationW.restype = wintypes.BOOL
    _GetVolumeInformationW.argtypes = (
        wintypes.LPCWSTR,
        wintypes.LPWSTR,
        wintypes.DWORD,
        wintypes.LPDWORD,
        wintypes.LPDWORD,
        wintypes.LPDWORD,
        wintypes.LPWSTR,
        wintypes.DWORD,
    )
    _CloseHandle = _kernel32.CloseHandle
    _CloseHandle.restype = wintypes.BOOL
    _CloseHandle.argtypes = (wintypes.HANDLE,)
    _INVALID_HANDLE = wintypes.HANDLE(-1).value
    _SHARE_ALL = 0x7  # read, write and delete: the lookup never holds a folder against others
    _OPEN_EXISTING = 3
    _BACKUP_SEMANTICS = 0x02000000  # needed to open a folder; grants nothing without a privilege

    def _filesystem(drive_root: str) -> str:
        """The file system's name for `drive_root` ("NTFS", "ReFS", "FAT32"), or ""."""
        name = ctypes.create_unicode_buffer(64)
        if not _GetVolumeInformationW(drive_root, None, 0, None, None, None, name, len(name)):
            return ""
        return name.value

    def _final_path_by_id(drive_root: str, file_id: int) -> Found:
        """Open the file with `file_id` on the volume of `drive_root` and read its path: the
        raw answer, which `find_folder` checks. Both handles are closed on every path."""
        volume = _CreateFileW(
            drive_root, 0, _SHARE_ALL, None, _OPEN_EXISTING, _BACKUP_SEMANTICS, None
        )
        if volume in (None, _INVALID_HANDLE):
            return UNKNOWN
        try:
            descriptor = _FileIdDescriptor()
            descriptor.dwSize = ctypes.sizeof(_FileIdDescriptor)
            wide = file_id >= 1 << 64
            descriptor.Type = 2 if wide else 0
            raw = file_id.to_bytes(16 if wide else 8, "little")
            ctypes.memmove(descriptor.Id, raw, len(raw))
            handle = _OpenFileById(
                volume, ctypes.byref(descriptor), 0, _SHARE_ALL, None, _BACKUP_SEMANTICS
            )
            if handle in (None, _INVALID_HANDLE):
                return GONE if ctypes.get_last_error() in _GONE_ERRORS else UNKNOWN
            try:
                buffer = ctypes.create_unicode_buffer(_MAX_PATH_CHARS)
                length = _GetFinalPathNameByHandleW(handle, buffer, len(buffer), 0)
                if not 0 < length < len(buffer):
                    return UNKNOWN
                return Found("found", buffer.value)
            finally:
                _CloseHandle(handle)
        finally:
            _CloseHandle(volume)


def find_folder(drive_root: str, device: int, file_id: int) -> Found:
    """Where the folder `os.stat` once identified as `device:file_id` is now, on the volume at
    `drive_root` ("C:\\"). Never searches; at most two handles, each closed before it returns."""
    if sys.platform != "win32" or not 0 < file_id < 1 << 128:
        return UNKNOWN
    try:
        if os.stat(drive_root).st_dev != device:
            return UNKNOWN  # the letter names another volume now: never ask that one
    except OSError, ValueError:
        return UNKNOWN
    if _filesystem(drive_root).upper() not in LOOKUP_FILESYSTEMS:
        return UNKNOWN
    try:
        raw = _final_path_by_id(drive_root, file_id)
    except OSError, ctypes.ArgumentError:
        return UNKNOWN
    if raw.answer != "found" or raw.path is None:
        return raw
    path = raw.path.removeprefix("\\\\?\\")
    drive = ntpath.splitdrive(path)[0]
    if len(drive) != 2 or drive[1] != ":" or path.startswith("UNC\\"):
        return UNKNOWN  # a volume with no drive letter, or anything not a local drive path
    try:
        info = os.stat(path)
    except OSError, ValueError:
        return UNKNOWN
    if (info.st_dev, info.st_ino) != (device, file_id):
        return UNKNOWN
    return Found("found", path)
