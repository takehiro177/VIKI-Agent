"""Canonical roots, workspace registrations and policy.

A registration grants nothing. This module decides which directories the app may
ever write: every candidate is canonicalised on the platform's rules (on Windows they refuse
device syntax, folder-mounted volumes and reparse fallbacks; on macOS and Linux, symlinks and
network filesystems), checked against a deny set derived only from the injected environment
and the OS's fixed system locations, and then evaluated against every existing row inside one
writer transaction so the same directory reached by any path is the same registration.

Nothing here writes inside a registered root; `vault_storage.py` owns the one bootstrap
that creates a new empty folder.
"""

from __future__ import annotations

import contextlib
import ctypes
import hashlib
import json
import logging
import ntpath
import os
import re
import stat
import sys
import threading
import time
import unicodedata
import uuid
from collections import deque
from collections.abc import Callable, Collection, Mapping, Sequence
from dataclasses import dataclass, replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal, NamedTuple

from viki_agent import osfs, protection, rails, storage, winproc
from viki_agent.domain import (
    SCRATCH_WORKSPACE_ID,
    ActiveWorkspace,
    Bootstrap,
    CanonicalRoot,
    Layout,
    PolicyKind,
    RootIdentity,
    Workspace,
    WorkspaceKind,
    WorkspaceSource,
)
from viki_agent.drivers.roster import PROVIDER_HOMES, PROVIDERS
from viki_agent.file_ids import find_folder
from viki_agent.storage import SessionStore, StateError, WorkspaceRow

logger = logging.getLogger(__name__)

RowKind = Literal["vault", "code"]

GIT_TIMEOUT_S = 5.0
MAX_INSTRUCTION_BYTES = 1 << 20
HEAD_BYTES = 4096
MAX_IDENTITY_OIDS = 8
ROOT_COMMITS = ("rev-list", "--missing=allow-promisor", "--max-parents=0", "HEAD", "--")
MAX_IDENTITY_BYTES = 4096  # the `identity` column CHECK; never the thing that refuses a root
# The search for a protected vault that no longer resolves (moved or deleted on its drive): it
# lists at most this many folders of the folder being admitted, for at most this long, and runs
# only while such a protected row on the same drive exists.
MAX_PROTECTED_SEARCH_DIRS = 20_000
PROTECTED_SEARCH_S = 2.0
# Where a protected vault that no longer resolves is now, asked of the file system by its file
# id (`file_ids.find_folder`, Windows): one lookup per such row, at most this many per check,
# and none started once this budget has passed. A row not looked up counts as unknown.
MAX_PROTECTED_LOOKUPS = 16
PROTECTED_LOOKUP_S = 0.5
_clock = time.monotonic
# `.claude/hooks/` in the inspection digest: each entry's name and size, and the sha256 of the
# first `MAX_HOOK_FILES_READ` files of at most `MAX_HOOK_BYTES` each; past a cap, the entry says
# which one and adds the modification time. More than `MAX_HOOK_NAMES` entries: those listed,
# then the full count and one value over the rest (names, sizes, times).
MAX_HOOK_NAMES = 4096
MAX_HOOK_FILES_READ = 64
MAX_HOOK_BYTES = 256 * 1024
TRUST_SETTINGS = ("settings.json", "settings.local.json")  # under `.claude/`
INSTRUCTION_FILES = tuple(
    dict.fromkeys(
        path for record in PROVIDERS for path, how in record.instructions.items() if how == "base"
    )
)
_CLAUDE_MD, _AGENTS_MD = "CLAUDE.md", "AGENTS.md"
_CLAUDE_LOCAL, _MCP_JSON = "CLAUDE.local.md", ".mcp.json"
_CLAUDE_DIR, _VIKI_DIR = ".claude", ".viki"
INSPECTION_DIRS = (_CLAUDE_DIR, _VIKI_DIR)
# Every checkout entry read by inspection and identity probing before Trust, and every provider's
# instruction files. Clone checks these names before publication, including both directory trees.
INSPECTION_PATHS = tuple(
    dict.fromkeys(
        (
            *(name for record in PROVIDERS for name in record.instructions),
            *(_CLAUDE_MD, _AGENTS_MD, _CLAUDE_LOCAL, _MCP_JSON),
            *INSPECTION_DIRS,
        )
    )
)
EXCLUDED_FROM_WRITES = ("CLAUDE.md", ".claude/", ".git/")
CODE_EDITOR_REFUSES = (
    *(f"{name}/" for name in sorted({*PROVIDER_HOMES, ".git", ".viki"})),
    ".credentials.json",
    ".env",
    ".env.local",
    "credentials",
    "credentials.json",
    "secrets.json",
    ".env.*",
    ".aws",
    ".git-credentials",
    ".gnupg",
    ".netrc",
    ".npmrc",
    ".pypirc",
    ".ssh",
    "_netrc",
    "id_dsa",
    "id_ecdsa",
    "id_ed25519",
    "id_rsa",
    "*.pem",
    "*.key",
    "*.p12",
    "*.pfx",
    "*.ppk",
    "*.kdbx",
    ".viki-stage-*",
    ".viki-backup-*",
)
SCRATCH_NAME = "Chat only"
# The scratch root is app-owned and app-created, so it carries the same policy as a vault the
# app created. Nothing here writes a note into it; the CLI owns everything under it.
SCRATCH_POLICY: PolicyKind = "ordinary"
SCRATCH_CHAT = ("scratch", "chat")  # <data_dir>/scratch/chat; the one shared chat cwd
SCRATCH_SENTINEL = ".viki-scratch"  # never created; names the chain `check_file` walks

_DRIVE_LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZ"
_DRIVE_FIXED = 3
_DRIVE_REMOVABLE = 2
_DRIVE_SYNTAX = re.compile(r"^[A-Za-z]:\\")
RESERVED_NAMES = frozenset(
    {"CON", "PRN", "AUX", "NUL"}
    | {f"COM{n}" for n in range(1, 10)}
    | {f"LPT{n}" for n in range(1, 10)}
)
# Filesystem types a POSIX root may not live on: a share can change under the app from another
# machine, so these are refused the way Windows refuses a remote drive.
NETWORK_FILESYSTEMS = frozenset(
    {
        "nfs",
        "nfs4",
        "cifs",
        "smb3",
        "smbfs",
        "9p",
        "afs",
        "ceph",
        "glusterfs",
        "lustre",
        "fuse.sshfs",
        "fuse.rclone",
        "davfs",
        "fuse.davfs2",
        "afpfs",
        "webdav",
        "ftp",
    }
)
# Prefix entries deny themselves and everything beneath; the environment names them all.
_PREFIX_VARIABLES = (
    ("TEMP", "temp"),
    ("TMP", "temp"),
    ("LOCALAPPDATA", "localappdata"),
    ("APPDATA", "appdata"),
    ("ProgramData", "programdata"),
    ("ProgramFiles", "program_files"),
    ("ProgramFiles(x86)", "program_files"),
    ("SystemRoot", "system_root"),
)
_CLOUD_VARIABLES = ("OneDrive", "OneDriveConsumer", "OneDriveCommercial")
# The fixed system locations of Linux and macOS as (path, category, prefix). An exact entry
# denies only itself, so the users' and mounted volumes' own folders below it stay registrable.
_LINUX_DENY: tuple[tuple[str, str, bool], ...] = (
    *(
        (path, "system", True)
        for path in (
            "/bin",
            "/boot",
            "/dev",
            "/etc",
            "/lib",
            "/lib32",
            "/lib64",
            "/opt",
            "/proc",
            "/root",
            "/run",
            "/sbin",
            "/snap",
            "/srv",
            "/sys",
            "/tmp",
            "/usr",
            "/var",
        )
    ),
    *((path, "system", False) for path in ("/home", "/media", "/mnt")),
)
# Removable drives auto-mount under /run/media, and Fedora Atomic's homes live in /var/home.
_LINUX_CARVE_OUTS = {"/run": ("/run/media",), "/var": ("/var/home",)}
_DARWIN_DENY: tuple[tuple[str, str, bool], ...] = (
    *(
        (path, "system", True)
        for path in (
            "/Applications",
            "/Library",
            "/System",
            "/bin",
            "/cores",
            "/dev",
            "/etc",
            "/opt",
            "/private",
            "/sbin",
            "/tmp",
            "/usr",
            "/var",
        )
    ),
    *((path, "system", False) for path in ("/Users", "/Volumes")),
)
# Prefixes under the injected home, as (relative path, category). The macOS cloud folders come
# before ~/Library, so they refuse as cloud sync, the way the Windows OneDrive roots do.
_LINUX_HOME_DENY = ((".cache", "system"), (".config", "system"), (".local", "system"))
_DARWIN_HOME_DENY = (
    ("Library/Mobile Documents", "onedrive"),
    ("Library/CloudStorage", "onedrive"),
    ("Library", "system"),
)
if sys.platform == "win32":
    SYSTEM_DENY: tuple[tuple[str, str, bool], ...] = ()
    _HOME_DENY: tuple[tuple[str, str], ...] = ()
    _CARVE_OUTS: dict[str, tuple[str, ...]] = {}
elif sys.platform == "darwin":
    SYSTEM_DENY, _HOME_DENY, _CARVE_OUTS = _DARWIN_DENY, _DARWIN_HOME_DENY, {}
else:
    SYSTEM_DENY, _HOME_DENY, _CARVE_OUTS = _LINUX_DENY, _LINUX_HOME_DENY, _LINUX_CARVE_OUTS

_MESSAGES = {
    "invalid_path": (
        "Check the folder's location. Use an ordinary path that starts with a drive letter."
    ),
    "not_found": "The folder does not exist.",
    "not_directory": "The path is not a folder.",
    "unsafe_path": ("The path contains a link or redirect. Use an ordinary folder instead."),
    "unsupported_location": (
        "This location isn't supported. Use an ordinary folder on a local disk."
    ),
    "denied_location": (
        "VIKI needs this location for itself, so it can't be used here. Choose another location."
    ),
    "case_collision": (
        "A folder differing only in letter case is already registered. "
        "Open that registered folder instead."
    ),
    "protected_overlap": "This folder lies inside, or contains, a protected vault.",
    # The three protected refusals below name the vault and a path ({name}, {path}): they are
    # the owner's own folders, and the way out depends on them.
    "protected_unresolved": (
        "VIKI Agent can't tell whether this folder holds the protected vault {name}, which is no "
        "longer at {path}. Open that vault from where it is now. If you deleted it, make a "
        "folder at {path}, open it as a vault and confirm that it replaces the old one."
    ),
    "protected_recreated": (
        "A protected vault, {name}, was registered at this path, and the folder here now is a "
        "different one. If you moved that vault, open it from where it is now. If you deleted "
        "it, confirm that this folder takes its place and stays protected."
    ),
    "protected_moved": (
        "The protected vault {name} now lives at {path}. Open it from there, or move it back "
        "before you use this path."
    ),
    # The same code and refusal when that place is the Recycle Bin (`extra["in_bin"]` is True):
    # a path inside the bin is no place to open it from.
    "protected_moved_in_bin": (
        "The protected vault {name} is in the Recycle Bin. Restore it, or empty the Recycle Bin, "
        "then try again."
    ),
    "protected_nested": (
        "{name}, at {path}, holds this protected project, lies inside it or can't be checked for "
        "it. Removing the project would end its protection there. Move one folder out of the "
        "other, then remove the project."
    ),
    "stale_inspection": (
        "This folder changed since you read its trust page. Read it again before you trust it."
    ),
    "project_busy": (
        "This project still has a running preview, check or terminal. Stop it, then remove the "
        "project."
    ),
    "overlaps_registration": "This folder overlaps a registered vault.",
    "registered_folder_gone": (
        "The folder of a registered vault or project is gone from {display}. Use another name or "
        "location, or make that folder again and open it."
    ),
    "destination_not_empty": "The destination already has content.",
    "protected_root": "A protected vault's policy cannot be changed.",
    "invalid_transition": "That policy change is not allowed from the current policy.",
    "stale_revision": "Changed elsewhere; review the current values.",
    "acknowledgement_required": "Review the items before allowing this.",
    "root_unavailable": "The folder is not where it was registered.",
    "unknown_workspace": "No such registration.",
    "invalid_name": "Not a usable name.",
    "not_app_created": "The folder holds files this app did not create; nothing was removed.",
    "not_removable": "Only projects can be removed from this list.",
    "worktrees_present": "This project still has worktrees. Remove them in Projects first.",
    "unavailable": "Couldn't write to the destination. Check the free space and access rights.",
    "kind_mismatch": ("This folder is already registered as the other kind (vault or code)."),
    "vault_required": "Only a vault can be the launch folder.",
}


class _Filled(dict[str, Any]):
    """A message's values; a placeholder with no value stays as it is."""

    def __missing__(self, key: str) -> str:
        return "{" + key + "}"


class WorkspaceError(RuntimeError):
    """A safe service/API error; no native error or storage message escapes, and no path but
    the protected vault's own in the refusals that name it as the way out ({name}, {path})."""

    def __init__(self, code: str, **extra: Any) -> None:
        self.code = code
        wording = f"{code}_in_bin" if extra.get("in_bin") is True else code
        self.message = _MESSAGES.get(wording, _MESSAGES[code]).format_map(_Filled(extra))
        self.extra: Mapping[str, Any] = extra
        super().__init__(self.message)


@dataclass(frozen=True)
class DenyEntry(CanonicalRoot):
    """A denied root and its tier. A plain `CanonicalRoot` in a deny set is a prefix entry."""

    category: str = "denied"
    prefix: bool = True  # False: the entry denies only itself (drive roots, the profile root)
    carve_outs: tuple[str, ...] = ()  # keys whose strict descendants the prefix does not deny


@dataclass(frozen=True)
class InstructionFile:
    path: str
    bytes: int
    sha256: str | None  # None when larger than MAX_INSTRUCTION_BYTES, or behind a link
    head: str | None
    too_large: bool


@dataclass(frozen=True)
class PolicyInspection:
    workspace_id: str
    policy: PolicyKind
    policy_revision: int
    root_available: bool
    aliased: bool
    markers: Mapping[str, bool]
    instructions: list[InstructionFile]
    identity: Mapping[str, object]
    overlaps: list[str]
    admissible: Mapping[str, object]
    excluded_from_writes: list[str]
    acknowledgements_required: list[str]
    # sha256 over what the trust page shows and binds: the instruction files, the markers, the
    # settings files and `.mcp.json`, and the names in `.claude/hooks/` (`_inspection_digest`).
    digest: str


Located = Literal["here", "moved", "gone", "unknown"]


class ProtectedPlace(NamedTuple):
    """Where a protected row is: its stored key, and the key its folder has now (None when the
    folder is not known to be anywhere). `located` says how that is known:

    - `here`: the stored path still resolves to the row's physical id;
    - `moved`: the file system found the folder by its file id at `current_key`, and only that
      key counts: a folder made again at the old path is refused (`protected_moved`);
    - `gone`: the file system says no folder on that volume has the id: the row protects
      nothing on that drive but its stored key, and a folder made again there takes its place;
    - `unknown`: the file system cannot be asked (macOS and Linux, another volume or none at
      the drive letter, no file ids, a failed call, the lookup bound): the bounded search runs,
      and the row is re-pointed only on the owner's confirmation (`protected_recreated`)."""

    workspace_id: str
    physical_id: str
    stored_key: str
    current_key: str | None
    device: str  # the part of `physical_id` before `:`
    located: Located = "unknown"
    name: str = ""
    stored_display: str = ""
    current_display: str | None = None


def _place_keys(place: ProtectedPlace) -> tuple[str, ...]:
    """The keys a protected place holds now: a moved vault only where it is now."""
    if place.located == "moved" and place.current_key is not None:
        return (place.current_key,)
    return tuple(key for key in (place.stored_key, place.current_key) if key is not None)


class GitProbe(NamedTuple):
    """The Git half of an identity probe. `ok` is False when Git did not run or any read failed
    or timed out: the values are then incomplete, never a statement that there is no Git."""

    git_root_oids: tuple[str, ...]
    git_common_dir: str | None
    ok: bool


if sys.platform == "win32":
    from ctypes import wintypes

    _kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
    _GetVolumePathNameW = _kernel32.GetVolumePathNameW
    _GetVolumePathNameW.restype = wintypes.BOOL
    _GetVolumePathNameW.argtypes = (wintypes.LPCWSTR, wintypes.LPWSTR, wintypes.DWORD)
    _GetDriveTypeW = _kernel32.GetDriveTypeW
    _GetDriveTypeW.restype = wintypes.UINT
    _GetDriveTypeW.argtypes = (wintypes.LPCWSTR,)

    def volume_path(path: str) -> str:
        """The mount point that owns `path`; a folder-mounted volume returns that folder."""
        buffer = ctypes.create_unicode_buffer(4096)
        if not _GetVolumePathNameW(path, buffer, len(buffer)):
            raise WorkspaceError("unsupported_location", reason="mount_point")
        return buffer.value

    def drive_type(root: str) -> int:
        return int(_GetDriveTypeW(root))


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def root_key(path: str | Path) -> str:
    """The comparison key of a root path on this OS."""
    return _key_for(str(path), sys.platform)


def _key_for(text: str, platform: str) -> str:
    if platform == "win32":
        return ntpath.normcase(text)
    if platform == "darwin":
        # APFS is case- and normalization-insensitive by default. On a case-sensitive volume
        # this key merges more names than the disk does, so it refuses more, never less.
        return unicodedata.normalize("NFC", text).casefold()
    return text


def _under(child: str, parent: str) -> bool:
    """True when the key `child` lies strictly beneath the key `parent`."""
    prefix = parent if parent.endswith(os.sep) else parent + os.sep
    return child.startswith(prefix)


def _syntax_ok(raw: str) -> bool:
    """The Windows path gate, applied to the raw and the resolved string: a drive-letter path
    with no device syntax, second colon, control character, component ending in a space or dot,
    or reserved device name."""
    if not _DRIVE_SYNTAX.match(raw) or "\\\\?\\" in raw or "\\\\.\\" in raw:
        return False
    if raw.count(":") != 1 or any(character < " " for character in raw):
        return False
    for component in raw[3:].split("\\"):
        if not component:
            continue  # a trailing separator or a doubled one is normalised by resolve()
        if component[-1] in " ." or component.split(".", 1)[0].upper() in RESERVED_NAMES:
            return False
    return True


def _syntax_ok_posix(raw: str) -> bool:
    """The POSIX path gate, applied to the raw and the resolved string."""
    if not raw.startswith("/") or any(ch < " " or ch == "\x7f" for ch in raw):
        return False
    try:
        encoded = raw.encode("utf-8")
    except UnicodeEncodeError:  # a lone surrogate, as a non-UTF-8 name decodes
        return False
    if len(encoded) > 4096:
        return False
    return all(part not in (b".", b"..") and len(part) <= 255 for part in encoded.split(b"/"))


def _reparse(info: os.stat_result) -> bool:
    return bool(
        stat.S_ISLNK(info.st_mode)
        or getattr(info, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
    )


def chain_has_reparse(path: Path, *, strict: bool = False) -> bool:
    """Whether the chain has a reparse point; strict inspection propagates an unreadable part."""
    for candidate in (path, *path.parents):
        try:
            if _reparse(candidate.lstat()):
                return True
        except OSError:
            if strict:
                raise
            continue
    return False


def refuse_denied(key: str, deny: Sequence[CanonicalRoot]) -> None:
    """The deny set, applied on keys: a key that equals, lies under or holds a denied root is
    refused. A path the app has not created yet is judged by this too."""
    for entry in deny:
        prefix = entry.prefix if isinstance(entry, DenyEntry) else True
        category = entry.category if isinstance(entry, DenyEntry) else "denied"
        carve_outs = entry.carve_outs if isinstance(entry, DenyEntry) else ()
        below = prefix and _under(key, entry.key) and not any(_under(key, c) for c in carve_outs)
        if key == entry.key or below or _under(entry.key, key):
            if category == "onedrive":
                raise WorkspaceError("unsupported_location", reason="cloud_sync")
            raise WorkspaceError("denied_location", denied=category)


def canonical_root(raw: str, *, deny: Sequence[CanonicalRoot]) -> CanonicalRoot:
    """Canonicalise one root; every refusal is a typed `WorkspaceError`."""
    if sys.platform != "win32":
        return _canonical_root_posix(raw, deny)
    if not isinstance(raw, str) or not 3 <= len(raw) <= 4096 or not _syntax_ok(raw):
        raise WorkspaceError("invalid_path")
    try:
        resolved = Path(raw).resolve(strict=True)
    except FileNotFoundError:
        raise WorkspaceError("not_found") from None
    except OSError, ValueError:
        raise WorkspaceError("invalid_path") from None
    display = str(resolved)
    # resolve() falls back to a device form for volume-GUID and other unusual inputs; the
    # second gate refuses exactly those results, which no longer name a drive-letter path.
    if not _syntax_ok(display):
        raise WorkspaceError("unsafe_path")
    try:
        info = resolved.lstat()
    except OSError:
        raise WorkspaceError("not_found") from None
    if not stat.S_ISDIR(info.st_mode):
        raise WorkspaceError("not_directory")
    if chain_has_reparse(resolved):
        # resolve() already followed every link, so a reparse point here means it gave up.
        raise WorkspaceError("unsafe_path")
    drive = resolved.drive + "\\"
    if root_key(volume_path(display)) != root_key(drive):
        raise WorkspaceError("unsupported_location", reason="mount_point")
    if drive_type(drive) not in (_DRIVE_FIXED, _DRIVE_REMOVABLE):
        raise WorkspaceError("unsupported_location", reason="drive_type")
    return _identified(resolved, display, deny, aliased=chain_has_reparse(Path(raw)))


def _canonical_root_posix(raw: str, deny: Sequence[CanonicalRoot]) -> CanonicalRoot:
    """The same steps on macOS and Linux, with the POSIX grammar and a network-mount check.

    A symlink anywhere in the typed path refuses as `unsafe_path`; only a Windows junction is
    taken as an alias of its target.
    """
    if sys.platform == "win32":
        raise WorkspaceError("invalid_path")
    if not isinstance(raw, str) or not 1 <= len(raw) <= 4096 or not _syntax_ok_posix(raw):
        raise WorkspaceError("invalid_path")
    try:
        resolved = Path(raw).resolve(strict=True)
    except FileNotFoundError:
        raise WorkspaceError("not_found") from None
    except OSError, ValueError:
        raise WorkspaceError("invalid_path") from None
    try:
        info = resolved.lstat()
    except OSError:
        raise WorkspaceError("not_found") from None
    if not stat.S_ISDIR(info.st_mode):
        raise WorkspaceError("not_directory")
    display = str(resolved)
    if sys.platform == "darwin":
        # The spelling on disk, which is the one the CLI's working directory carries.
        try:
            fd = os.open(resolved, os.O_RDONLY | os.O_DIRECTORY)
            try:
                display = osfs.final_path(fd)
            finally:
                os.close(fd)
        except OSError:
            raise WorkspaceError("not_found") from None
    if not _syntax_ok_posix(display):
        raise WorkspaceError("unsafe_path")
    if chain_has_reparse(Path(raw)) or chain_has_reparse(resolved):
        raise WorkspaceError("unsafe_path")
    try:
        network = osfs.filesystem_type(display) in NETWORK_FILESYSTEMS
    except OSError:
        raise WorkspaceError("unsupported_location", reason="mount_point") from None
    if network:
        raise WorkspaceError("unsupported_location", reason="network")
    return _identified(resolved, display, deny, aliased=False)


def _identified(
    resolved: Path, display: str, deny: Sequence[CanonicalRoot], *, aliased: bool
) -> CanonicalRoot:
    """The physical identity, the key and the deny set: the last steps on every OS."""
    try:
        identity = os.stat(resolved)
    except OSError:
        raise WorkspaceError("not_found") from None
    if not identity.st_dev or not identity.st_ino:
        # A volume without a usable file index (FAT32 is unmeasured) is refused
        # rather than registered under an identity two directories could share.
        raise WorkspaceError("unsupported_location", reason="no_identity")
    key = root_key(display)
    refuse_denied(key, deny)
    return CanonicalRoot(
        key=key,
        display=display,
        physical_id=f"{identity.st_dev}:{identity.st_ino}",
        aliased=aliased,
    )


def denied_roots(
    env: Mapping[str, str],
    *,
    data_dir: Path,
    home: Path,
    install: Path,
    claude_homes: Sequence[Path] = (),
) -> tuple[CanonicalRoot, ...]:
    """The deny set, derived only from `env` and these parameters — never `os.environ`.
    `claude_homes` are the extra Claude accounts' homes (`accounts.ClaudeAccounts`), each a
    provider home like `~/.claude`.

    `%TEMP%` lies beneath `%LOCALAPPDATA%` on a standard profile, so a set read from the
    real environment would deny every `tmp_path` root and the e2e harness's scratch home.
    """

    def entry(
        path: str | Path,
        category: str,
        *,
        prefix: bool = True,
        carve_outs: tuple[str, ...] = (),
        resolve: bool = True,
    ) -> list[DenyEntry]:
        def denied(text: str) -> DenyEntry:
            if sys.platform == "win32":
                key = root_key(text.rstrip("\\") if len(text) > 3 else text)
            else:
                key = root_key(text)
            return DenyEntry(
                key=key,
                display=text,
                physical_id="0:0",  # the deny set is compared on keys only
                aliased=False,
                category=category,
                prefix=prefix,
                carve_outs=tuple(root_key(os.path.realpath(c)) for c in carve_outs),
            )

        if sys.platform != "win32":
            # A candidate is keyed after resolve(), so an entry reached through a link (macOS
            # /tmp, /var and /etc live under /private) is keyed by its target as well.
            return [denied(os.path.realpath(path))]
        # Windows keys a candidate after resolve() too: the entry keeps its literal spelling and
        # adds the folder it really reaches (a junction, a symbolic link, an 8.3 name).
        literal = denied(os.path.abspath(str(path)))
        real = _real_spelling(literal.display) if resolve else None
        if real is None:
            return [literal]
        other = denied(real)
        return [literal] if other.key == literal.key else [literal, other]

    entries = [
        *entry(data_dir, "data_dir"),
        *entry(data_dir / "edge", "edge_profile"),
        *entry(data_dir / "scratch", "scratch"),
        *entry(install, "install"),
        *(found for row in PROVIDERS for found in entry(home / row.home, f"{row.id}_home")),
        *entry(home, "profile", prefix=False),
    ]
    # The Claude home CLAUDE_CONFIG_DIR names is a provider home too; a relative value is no
    # home the app uses (config._claude_home), so it denies nothing.
    config_dir = next(
        (
            value
            for name, value in env.items()
            if (name.upper() if sys.platform == "win32" else name) == "CLAUDE_CONFIG_DIR"
        ),
        "",
    )
    if config_dir and os.path.isabs(config_dir):
        entries += entry(config_dir, "claude_home")
    for path in claude_homes:
        if path.is_absolute():
            entries += entry(path, "claude_home")
    if sys.platform != "win32":
        entries += entry("/", "drive_root", prefix=False)
        if env.get("TMPDIR"):
            entries += entry(env["TMPDIR"], "temp")
        for relative, category in _HOME_DENY:
            entries += entry(home / relative, category)
        for path, category, prefix in SYSTEM_DENY:
            entries += entry(path, category, prefix=prefix, carve_outs=_CARVE_OUTS.get(path, ()))
        return tuple(entries)
    # Windows names are case-insensitive, and a scrubbed `os.environ` holds them upper-cased.
    named = {name.upper(): value for name, value in env.items()}
    for name, category in _PREFIX_VARIABLES:
        if named.get(name.upper()):
            entries += entry(named[name.upper()], category)
    for name in _CLOUD_VARIABLES:
        if named.get(name.upper()):
            entries += entry(named[name.upper()], "onedrive")
    # A drive root is never a workspace; naming all 26 needs neither the environment nor a
    # volume scan, and each denies only itself so ordinary folders below stay registrable.
    # A drive root is never resolved: a candidate drive root is keyed by its own letter.
    for letter in _DRIVE_LETTERS:
        entries += entry(f"{letter}:\\", "drive_root", prefix=False, resolve=False)
    return tuple(entries)


def _local_drive(path: str) -> bool:
    """Whether a Windows path names a drive letter on a fixed or removable disk; a mapped
    network drive, an absent letter or any other form is not one."""
    if sys.platform != "win32":
        return False
    drive = ntpath.splitdrive(path)[0]
    if len(drive) != 2 or drive[1] != ":":
        return False
    return drive_type(drive + "\\") in (_DRIVE_FIXED, _DRIVE_REMOVABLE)


def _real_spelling(literal: str) -> str | None:
    """The folder a Windows deny entry really reaches, or None when it is not followed: an
    entry or a target that names a host, or one that is not on a local disk (a redirected or
    mapped network folder is never opened to find out)."""
    if winproc._names_host(literal) or not _local_drive(literal):
        return None
    try:
        real = os.path.realpath(literal)
    except OSError, ValueError:
        return None
    if winproc._names_host(real) or not _local_drive(real):
        return None
    return real


def _measure_file(path: Path) -> tuple[int, str | None] | None:
    """(bytes, sha256) of one instruction file, read once and closed.

    None when the file is absent or unreadable; a null digest when it is larger than
    `MAX_INSTRUCTION_BYTES`, so the inspection can still report that it is there.
    """
    try:
        data = osfs.read_regular(path, MAX_INSTRUCTION_BYTES + 1)
        if len(data) > MAX_INSTRUCTION_BYTES:
            return path.stat().st_size, None
    except OSError:
        return None
    return len(data), hashlib.sha256(data).hexdigest()


def unlinked(root: Path, name: str) -> Path | None:
    """Where an instruction file of a folder is read, None when it is not. One in a folder of its
    own, such as `.github`, is not when a part of that way is a link: nobody may trust the folder
    yet, and a link can lead to another computer, which would then know who asks."""
    place = root
    for part in name.split("/") if "/" in name else ():
        place /= part
        if place.is_symlink() or place.is_junction():
            return None
    return root / name


def _has_dot_git(path: Path) -> bool:
    """Whether a `.git` entry exists at `path`: a file, a folder, or a link, dangling included
    (`lstat` succeeds for a broken link where `exists()` would report nothing there)."""
    try:
        path.lstat()
    except OSError:
        return False
    return True


def _has_claude_md(folder: Path) -> bool:
    """Whether a `CLAUDE.md` or `CLAUDE.local.md` sits in `folder` or any folder above it:
    Claude Code reads both from the working folder up to the root, so one in a parent reaches
    chats here too. `.claude/` is left to `folder` itself: the user's own `~/.claude` sits above
    every folder under home."""
    return any(
        (level / name).is_file()
        for level in (folder, *folder.parents)
        for name in (_CLAUDE_MD, _CLAUDE_LOCAL)
    )


def _has_git_metadata(folder: Path) -> bool:
    """Whether Git opens `folder`, or any folder above it, as a repository of its own: a `.git`
    entry, or a bare layout of plain files (`HEAD`, `objects/`, `refs/`) with no `.git` at all,
    as an unpacked archive can hold. The app's own reads refuse that layout
    (`winproc.untrusted_git`); Git outside the app, Claude Code's own `git status` included,
    discovers a repository in any parent folder, so this applies the same per-level test up the
    chain (`folder, *folder.parents`) rather than to `folder` alone. Plain stat calls only: this
    never runs Git."""
    for level in (folder, *folder.parents):
        if _has_dot_git(level / ".git"):
            return True
        if (
            (level / "HEAD").is_file()
            and (level / "objects").is_dir()
            and (level / "refs").is_dir()
        ):
            return True
    return False


def probe_identity(root: CanonicalRoot, *, git_available: bool) -> RootIdentity:
    """Record what identifies this directory: Git root commits, common dir, instruction hashes.

    An absent Git, a scope override or any failure leaves the physical identity and the hashes
    to carry the binding."""
    git = probe_git_identity(root, git_available=git_available, trusted=False)
    return RootIdentity(
        git_root_oids=git.git_root_oids,
        git_common_dir=git.git_common_dir,
        instruction_hashes=_instruction_hashes(root),
        established=bool(git.git_root_oids or git.git_common_dir),
        inherits_from=None,
        probed_at=_now(),
    )


def probe_git_identity(root: CanonicalRoot, *, git_available: bool, trusted: bool) -> GitProbe:
    """The Git half of `probe_identity`: two capped read-only calls, inside
    `winproc.untrusted_git` unless `trusted`. `ok` only when both ran and answered.

    Only a code row already admitted `ordinary` passes `trusted=True`, so that its identity
    survives repository settings the untrusted read refuses (a shared clone's alternates, a
    local include), as its rail lookups do. A vault stays untrusted at every policy — that
    promise is unconditional — and so does every registration probe, trusted project
    included. A folder where Bots work (one with a Bot-copy Git settings baseline) is never
    probed with Git on inspection: `WorkspaceService._refresh_identity` passes
    `git_available=False` and keeps the stored Git fields."""
    if not git_available or rails._has_git_scope_override():
        return GitProbe((), None, False)

    def try_git(*args: str) -> str | None:
        try:
            return winproc.git(root.display, *args, timeout=GIT_TIMEOUT_S).strip()
        except Exception as exc:  # a path or Git stderr never reaches the log
            logger.warning("workspace git probe failed: %s (%s)", args[0], type(exc).__name__)
            return None

    scope = contextlib.nullcontext() if trusted else winproc.untrusted_git()
    with scope:
        # A missing object would start a lazy promisor fetch, which runs the folder's own
        # `uploadpack` or `sshCommand`: nothing in a folder runs before it is trusted. The
        # closing `--` keeps a top-level entry named `HEAD` (or `head` on a case-insensitive
        # volume) from making the revision ambiguous, which would fail the probe and leave
        # a copy of a protected root bound by its instruction files alone.
        listed = try_git(*ROOT_COMMITS)
        named = try_git("rev-parse", "--git-common-dir")
    oids: tuple[str, ...] = ()
    common_dir: str | None = None
    if listed:
        oids = tuple(sorted(listed.split()))[:MAX_IDENTITY_OIDS]
    if named:
        try:
            common_dir = root_key(Path(root.display, named).resolve(strict=True))
        except OSError:
            common_dir = None
    return GitProbe(oids, common_dir, bool(oids) and common_dir is not None)


def _instruction_hashes(root: CanonicalRoot) -> dict[str, str]:
    files = {name: unlinked(Path(root.display), name) for name in INSTRUCTION_FILES}
    return instruction_hashes({name: path for name, path in files.items() if path is not None})


def instruction_hashes(files: Mapping[str, Path]) -> dict[str, str]:
    """Keep the instruction's original name even for a verified link to another file."""
    hashes = {}
    for name, path in files.items():
        measured = _measure_file(path)
        if measured is not None and measured[1] is not None:
            hashes[name] = measured[1]
    return hashes


def _kept_git_fields(probed: GitProbe, stored: RootIdentity) -> tuple[tuple[str, ...], str | None]:
    """The Git fields to record: the probe's when it answered in full; otherwise each field the
    probe left empty keeps its stored value, so a failed or timed-out read never blanks it."""
    if probed.ok:
        return probed.git_root_oids, probed.git_common_dir
    return (
        probed.git_root_oids or stored.git_root_oids,
        probed.git_common_dir or stored.git_common_dir,
    )


def _settings_state(path: Path) -> str:
    """A settings file for the inspection digest: its sha256, or what stands in for it."""
    try:
        data = osfs.read_regular(path, MAX_INSTRUCTION_BYTES + 1)
    except FileNotFoundError:
        return "absent"
    except OSError:
        return "unreadable"
    if len(data) > MAX_INSTRUCTION_BYTES:
        return "too_large"
    return hashlib.sha256(data).hexdigest()


def _hooks_state(folder: Path) -> list[list[Any]] | str:
    """`.claude/hooks/` for the inspection digest, by name order: `[name, size, sha256]` for a
    file read whole; `[name, size, "too_large", mtime_ns]` past `MAX_HOOK_BYTES`; `[name, size,
    "not_read", mtime_ns]` past `MAX_HOOK_FILES_READ`; `[name, "folder"]`, `[name, "other"]` (a
    link or anything not a plain file) and `[name, "unreadable"]`; past `MAX_HOOK_NAMES` entries,
    `["too_many", count, sha256 over the unlisted names, sizes and times]` closes the list.
    A file the digest cannot read whole is bound by its name, size and modification time, not
    by its content. "absent" or "unreadable" stand in for the folder."""
    try:
        names = sorted(os.listdir(folder))
    except FileNotFoundError:
        return "absent"
    except OSError:
        return "unreadable"
    entries: list[list[Any]] = []
    read = 0
    for name in names[:MAX_HOOK_NAMES]:
        path = folder / name
        try:
            info = os.lstat(path)
        except OSError:
            entries.append([name, "unreadable"])
            continue
        if stat.S_ISDIR(info.st_mode) and not _reparse(info):
            entries.append([name, "folder"])
            continue
        if not stat.S_ISREG(info.st_mode) or _reparse(info):
            entries.append([name, "other"])
            continue
        if read >= MAX_HOOK_FILES_READ:
            entries.append([name, info.st_size, "not_read", info.st_mtime_ns])
            continue
        read += 1
        try:
            data = osfs.read_regular(path, MAX_HOOK_BYTES + 1)
        except OSError:
            entries.append([name, "unreadable"])
            continue
        if len(data) > MAX_HOOK_BYTES:
            entries.append([name, info.st_size, "too_large", info.st_mtime_ns])
            continue
        entries.append([name, len(data), hashlib.sha256(data).hexdigest()])
    if len(names) > MAX_HOOK_NAMES:
        entries.append(["too_many", len(names), _unlisted_hooks(folder, names[MAX_HOOK_NAMES:])])
    return entries


def _unlisted_hooks(folder: Path, names: Sequence[str]) -> str:
    """One sha256 over the names, sizes and modification times of hook entries past the name
    cap; an entry that cannot be stat'ed counts as unreadable instead of being left out."""
    parts: list[list[Any]] = []
    for name in names:
        try:
            info = os.lstat(folder / name)
        except OSError:
            parts.append([name, "unreadable"])
            continue
        parts.append([name, info.st_size, info.st_mtime_ns])
    text = json.dumps(parts, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _inspection_digest(
    display: Path, instructions: Sequence[InstructionFile], markers: Mapping[str, bool]
) -> str:
    """sha256 over a canonical JSON of what the trust page shows and Trust applies to."""
    document = {
        "instructions": [[item.path, item.sha256, item.bytes] for item in instructions],
        "markers": dict(markers),
        "settings": {
            **{name: _settings_state(display / _CLAUDE_DIR / name) for name in TRUST_SETTINGS},
            _MCP_JSON: _settings_state(display / _MCP_JSON),
        },
        "hooks": _hooks_state(display / _CLAUDE_DIR / "hooks"),
    }
    text = json.dumps(document, sort_keys=True, separators=(",", ":"), ensure_ascii=True)
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _device_of(path: Path) -> str | None:
    """The device of `path`, or of its nearest existing folder above; None when none is."""
    for level in (path, *path.parents):
        try:
            return str(os.lstat(level).st_dev)
        except OSError:
            continue
    return None


def _held_by(path: Path, wanted: Collection[str]) -> str | None:
    """The wanted physical id of `path` itself or of any existing folder above it."""
    for level in (path, *path.parents):
        try:
            info = os.lstat(level)
        except OSError:
            continue
        found = f"{info.st_dev}:{info.st_ino}"
        if found in wanted:
            return found
    return None


def _search_physical_ids(start: Path, wanted: Collection[str]) -> tuple[str | None, bool]:
    """Look for a folder with a wanted physical id below `start`: (the id found, True), (None,
    True) when every folder was listed without it, (None, False) when the search could not
    finish: `MAX_PROTECTED_SEARCH_DIRS` folders listed, `PROTECTED_SEARCH_S` passed, or a folder
    that cannot be read. Breadth first over plain folders; a reparse point is never entered.
    Each id comes from `os.lstat` (on Windows a `DirEntry`'s own stat carries no file index)."""
    deadline = _clock() + PROTECTED_SEARCH_S
    queue: deque[str] = deque([os.fspath(start)])
    listed = seen = 0
    while queue:
        if listed >= MAX_PROTECTED_SEARCH_DIRS or _clock() > deadline:
            return None, False
        folder = queue.popleft()
        listed += 1
        try:
            with os.scandir(folder) as entries:
                for entry in entries:
                    seen += 1
                    if seen % 1024 == 0 and _clock() > deadline:
                        return None, False  # one folder holding a great many entries
                    if not entry.is_dir(follow_symlinks=False):
                        continue
                    info = os.lstat(entry.path)
                    if _reparse(info):
                        continue
                    found = f"{info.st_dev}:{info.st_ino}"
                    if found in wanted:
                        return found, True
                    queue.append(entry.path)
        except OSError:
            return None, False  # an unreadable folder could hold it
    return None, True


def _look_up(row: WorkspaceRow) -> tuple[Located, CanonicalRoot | None]:
    """Where a registration's folder is now, asked of the file system by its file id on the
    volume its stored path names (`file_ids.find_folder`; Windows, NTFS and ReFS). `moved` comes
    with the folder's root, re-canonicalised and matched to the row's physical id; `gone` and
    `unknown` come with None. Only a local drive is asked: never a network or absent letter."""
    device, _, index = row["physical_id"].partition(":")
    drive = ntpath.splitdrive(row["display_root"])[0]
    if (
        sys.platform != "win32"
        or not device.isdigit()
        or not index.isdigit()
        or not _local_drive(row["display_root"])
    ):
        return "unknown", None
    found = find_folder(drive + "\\", int(device), int(index))
    if found.answer == "gone":
        return "gone", None
    if found.answer != "found" or found.path is None:
        return "unknown", None
    try:
        root = canonical_root(found.path, deny=())
    except WorkspaceError:
        return "unknown", None
    if root.physical_id != row["physical_id"]:
        return "unknown", None
    return "moved", root


_ID_NAMESPACE = "viki-agent"  # persisted: ids derived from this fixed string must not change


def scratch_path(data_dir: Path) -> Path:
    """Where the shared chat-only working directory lives. Creates nothing, checks nothing."""
    return data_dir.joinpath(*SCRATCH_CHAT)


def scratch_root(data_dir: Path) -> Path:
    """The one shared chat-only working directory, app-created private and chain-checked."""
    root = scratch_path(data_dir)
    for level in (data_dir, root.parent, root):
        if not level.exists():
            protection.create_private_directory(level)
    # `check_file` walks the unresolved chain and refuses a link anywhere in it. The sentinel
    # is never created; naming a file inside the root is what makes the root itself an ancestor.
    storage.check_file(root / SCRATCH_SENTINEL)
    return root


def scratch_workspace(data_dir: Path) -> Workspace:
    """The built-in chat-only workspace. Never a row: `persistent` is False."""
    root = scratch_root(data_dir)
    info = os.stat(root)
    stamp = _now()
    return Workspace(
        workspace_id=SCRATCH_WORKSPACE_ID,
        kind="scratch",
        root=CanonicalRoot(
            key=root_key(root),
            display=str(root),
            physical_id=f"{info.st_dev}:{info.st_ino}",
            aliased=False,
        ),
        name=SCRATCH_NAME,
        policy=SCRATCH_POLICY,
        policy_revision=1,
        revision=1,
        source="builtin",
        layout="scratch",
        portable_id=None,
        identity=RootIdentity((), None, {}, False, None, stamp),
        face_dir=None,
        bootstrap="none",
        persistent=False,
        created_at=stamp,
        updated_at=stamp,
    )


def _identity_json(identity: RootIdentity) -> str:
    """The stored identity document, kept inside the column's 4 KiB bound.

    Only `git_common_dir` is unbounded (it is a path), so dropping it is what makes an
    oversize document fit; the row's CHECK must never be what refuses a registration.
    """
    document: dict[str, Any] = {
        "git_root_oids": list(identity.git_root_oids),
        "git_common_dir": identity.git_common_dir,
        "instruction_hashes": dict(identity.instruction_hashes),
        "established": identity.established,
        "inherits_from": identity.inherits_from,
        "probed_at": identity.probed_at,
    }
    for attempt in range(2):
        text = json.dumps(document, ensure_ascii=True, separators=(",", ":"))
        if len(text.encode("utf-8")) <= MAX_IDENTITY_BYTES:
            return text
        if attempt == 0:
            document["git_common_dir"] = None
    raise WorkspaceError("unavailable")


def _identity_of(row: WorkspaceRow) -> RootIdentity:
    try:
        stored = json.loads(row["identity"])
        if not isinstance(stored, dict):
            raise ValueError
    except ValueError:
        return RootIdentity((), None, {}, False, None, "")
    oids = stored.get("git_root_oids") or []
    hashes = stored.get("instruction_hashes") or {}
    return RootIdentity(
        git_root_oids=tuple(str(oid) for oid in oids if isinstance(oid, str)),
        git_common_dir=stored.get("git_common_dir"),
        instruction_hashes={k: v for k, v in hashes.items() if isinstance(v, str)},
        established=bool(stored.get("established")),
        inherits_from=stored.get("inherits_from"),
        probed_at=str(stored.get("probed_at") or ""),
    )


def _to_workspace(row: WorkspaceRow) -> Workspace:
    return Workspace(
        workspace_id=row["workspace_id"],
        kind=row["kind"],
        root=CanonicalRoot(
            key=row["canonical_key"],
            display=row["display_root"],
            physical_id=row["physical_id"],
            aliased=False,  # the stored row records the final path; aliasing is re-observed
        ),
        name=row["name"],
        policy=row["policy"],
        policy_revision=row["policy_revision"],
        revision=row["revision"],
        source=row["source"],
        layout=row["layout"],
        portable_id=row["portable_id"],
        identity=_identity_of(row),
        face_dir=row["face_dir"],
        bootstrap=row["bootstrap"],
        persistent=True,
        created_at=row["created_at"],
        updated_at=row["updated_at"],
    )


def _new_row(
    workspace_id: str,
    *,
    root: CanonicalRoot,
    name: str,
    policy: PolicyKind,
    source: WorkspaceSource,
    layout: Layout,
    identity: RootIdentity,
    portable_id: str | None = None,
    face_dir: str | None = None,
    bootstrap: Bootstrap = "none",
    command_id: str | None = None,
    kind: RowKind = "vault",
) -> WorkspaceRow:
    stamp = _now()
    return {
        "workspace_id": workspace_id,
        "kind": kind,
        "canonical_key": root.key,
        "display_root": root.display,
        "physical_id": root.physical_id,
        "name": name[:256],
        "policy": policy,
        "policy_revision": 1,
        "revision": 1,
        "source": source,
        "layout": layout,
        "portable_id": portable_id,
        "identity": _identity_json(identity),
        "face_dir": face_dir,
        "bootstrap": bootstrap,
        "command_id": command_id,
        "active": 0,
        "created_at": stamp,
        "updated_at": stamp,
    }


# The policies each one may move to. `protected` is one-way: nothing leaves it.
_TRANSITIONS: dict[str, tuple[PolicyKind, ...]] = {
    "ordinary": ("existing_readonly", "protected"),
    "existing_readonly": ("ordinary", "protected"),
    "protected": (),
}


def _refuse_transition(current: str, policy: PolicyKind) -> None:
    if current == "protected":
        raise WorkspaceError("protected_root")
    if policy not in _TRANSITIONS[current]:
        raise WorkspaceError("invalid_transition")


def _with_policy(current: WorkspaceRow, policy: PolicyKind, command_id: str) -> WorkspaceRow:
    """`current` moved to `policy`: the row both `set_policy` and a protected registration write."""
    _refuse_transition(current["policy"], policy)
    row = dict(current)
    row.update(
        policy=policy,
        policy_revision=current["policy_revision"] + 1,
        revision=current["revision"] + 1,
        command_id=command_id,
        updated_at=_now(),
    )
    return row


def _shares_identity(candidate: RootIdentity, row: WorkspaceRow) -> bool:
    stored = _identity_of(row)
    if candidate.git_root_oids and set(candidate.git_root_oids) & set(stored.git_root_oids):
        return True
    if candidate.git_common_dir and candidate.git_common_dir == stored.git_common_dir:
        return True
    return any(
        digest == stored.instruction_hashes.get(name)
        for name, digest in candidate.instruction_hashes.items()
    )


def _inherited_project(row: WorkspaceRow) -> bool:
    """Whether a project is protected only because it matched a protected folder when it was
    registered or re-pointed, never because its user protected it."""
    return (
        row["kind"] == "code"
        and row["policy"] == "protected"
        and _identity_of(row).inherits_from is not None
    )


def _in_recycle_bin(display: str | None) -> bool:
    """Whether `display` lies in a Recycle Bin folder: `$Recycle.Bin`, in any letter case,
    directly under a drive root."""
    drive, rest = ntpath.splitdrive(display or "")
    parts = [part for part in rest.replace("/", "\\").split("\\") if part]
    return bool(drive) and bool(parts) and parts[0].casefold() == "$recycle.bin"


def _refuse_recreated(
    row: WorkspaceRow, places: Sequence[ProtectedPlace], *, confirmed: bool
) -> None:
    """A folder made again at protected `row`'s path takes its place only once the old folder
    is known to be gone: the file system reported it gone, or the owner confirmed it. Found
    elsewhere is `protected_moved`, naming where it is now; not known is `protected_recreated`."""
    place = next(
        (
            place
            for place in places
            if place.workspace_id == row["workspace_id"] and place.physical_id == row["physical_id"]
        ),
        None,
    )
    located = "unknown" if place is None else place.located
    if located == "gone":
        return
    if located == "moved" and place is not None:
        extra: dict[str, Any] = {
            "workspace_id": row["workspace_id"],
            "name": row["name"],
            "path": place.current_display,
        }
        if _in_recycle_bin(place.current_display):
            extra["in_bin"] = True
        raise WorkspaceError("protected_moved", **extra)
    if located == "here":  # it resolved again meanwhile: a per-directory case difference
        raise WorkspaceError("case_collision", display=row["display_root"])
    if not confirmed:
        raise WorkspaceError(
            "protected_recreated",
            workspace_id=row["workspace_id"],
            name=row["name"],
            path=row["display_root"],
        )


def _overlaps(key: str, other: str) -> bool:
    return _under(key, other) or _under(other, key)


def _refuse_unacknowledged(inspection: PolicyInspection, acknowledged: Sequence[str]) -> None:
    """Refuse, naming exactly the required items `acknowledged` leaves out."""
    missing = [name for name in inspection.acknowledgements_required if name not in acknowledged]
    if missing:
        raise WorkspaceError("acknowledgement_required", required=missing)


def _require_bootstrap(row: WorkspaceRow, command_id: str | None) -> None:
    """Only a created-vault bootstrap row may resume or replay a command."""
    if (
        command_id is None
        or row["command_id"] != command_id
        or row["kind"] != "vault"
        or row["source"] != "created"
        or row["bootstrap"] not in {"pending", "complete"}
        or (
            row["bootstrap"] == "pending"
            and (row["policy"] != "ordinary" or row["physical_id"] != f"pending:{command_id}")
        )
    ):
        raise WorkspaceError("not_app_created")


class WorkspaceService:
    """Registrations, policy and the active workspace. Writes nothing inside a root."""

    def __init__(
        self,
        store: SessionStore,
        *,
        env: Mapping[str, str],
        data_dir: Path,
        home: Path,
        install_dir: Path,
        git_available: Callable[[], bool],
        hide_previews: Callable[[], bool],
        claude_homes: Sequence[Path] = (),
    ) -> None:
        self._store = store
        # The extra Claude accounts' homes, denied as provider homes.
        self._claude_homes = tuple(claude_homes)
        self._env = dict(env)
        self._data_dir = data_dir
        self._home = home
        self._install_dir = install_dir
        self._git_available = git_available
        self._hide_previews = hide_previews
        self._active: ActiveWorkspace | None = None
        self._deny: tuple[CanonicalRoot, ...] | None = None
        # (name, check): whether a project still has live work of that kind (`add_live_check`).
        self._live_checks: list[tuple[str, Callable[[str], bool]]] = []
        # One registry lock; use destination reservations if unrelated updates need
        # concurrency. Bootstrap holds it across its guarded service calls; a backup holds it
        # without keeping a SQLite transaction open. Both acquire it in their worker thread.
        self.registration_lock = threading.RLock()
        self._clone_keys: tuple[str, ...] = ()

    @property
    def home(self) -> Path:
        """The injected user home the deny set and the default work home are derived from."""
        return self._home

    def _update_workspace(
        self,
        workspace_id: str,
        changed: Callable[[WorkspaceRow | None, list[WorkspaceRow]], WorkspaceRow | None],
    ) -> WorkspaceRow | None:
        def guarded(current: WorkspaceRow | None, rows: list[WorkspaceRow]) -> WorkspaceRow | None:
            row = changed(current, rows)
            if row is not None:
                self._refuse_clone_overlap(row["canonical_key"])
            return row

        with self.registration_lock:
            return self._store.update_workspace(
                workspace_id, guarded if self._clone_keys else changed
            )

    def _refuse_clone_overlap(self, key: str) -> None:
        if any(key == other or _overlaps(key, other) for other in self._clone_keys):
            raise WorkspaceError("overlaps_registration")

    def reserve_clone(
        self, temporary: Path, destination: Path, *, work_home: Path, bot_area: Path
    ) -> None:
        """Called under registration_lock before mkdir and again before publication."""
        parent = destination.parent
        anchor = parent if os.path.lexists(parent) else parent.parent
        if (
            rails._has_git_scope_override()
            or chain_has_reparse(anchor, strict=True)
            or self.planned_key(parent) != root_key(parent)
            or _has_git_metadata(parent)
        ):
            raise WorkspaceError("denied_location")
        if os.path.lexists(destination):
            raise WorkspaceError("destination_not_empty")
        keys = (root_key(temporary), root_key(destination))
        if self._clone_keys and keys != self._clone_keys:
            raise WorkspaceError("overlaps_registration")
        fenced = [self.resolve_active().workspace.root.key]
        fenced.extend(row["canonical_key"] for row in self._store.list_workspaces())
        for path in (work_home, bot_area, self._data_dir):
            fenced.extend((root_key(path), root_key(os.path.realpath(path))))
        places = self.protected_places()
        for path, key in zip((temporary, destination), keys, strict=True):
            if self.planned_key(path) != key or any(
                key == other or _overlaps(key, other) for other in fenced
            ):
                raise WorkspaceError("denied_location")
            self.refuse_protected_overlap(key, search=path, places=places)
        self._clone_keys = keys

    def release_clone(self) -> None:
        with self.registration_lock:
            self._clone_keys = ()

    def deny(self) -> tuple[CanonicalRoot, ...]:
        # Computed once: it runs on every canonicalise and save, its Windows entries read where
        # each folder really is on disk, and its inputs are fixed at construction.
        if self._deny is None:
            self._deny = denied_roots(
                self._env,
                data_dir=self._data_dir,
                home=self._home,
                install=self._install_dir,
                claude_homes=self._claude_homes,
            )
        return self._deny

    def add_live_check(self, name: str, check: Callable[[str], bool]) -> None:
        """Register a check that answers whether a project (by workspace id) still has live
        work: `preview`, `check` or `terminal`. `remove` refuses while any answers True."""
        self._live_checks.append((name, check))

    def protected_places(self, rows: Sequence[WorkspaceRow] | None = None) -> list[ProtectedPlace]:
        """Every protected row's stored key and where its folder is now (`ProtectedPlace`).

        A row whose stored path no longer resolves to its physical id is looked up by its file
        id (`_look_up`), within `MAX_PROTECTED_LOOKUPS` and `PROTECTED_LOOKUP_S` per call; a
        row past the bound is `unknown`. Rows that resolve cost no lookup."""
        places = []
        lookups = 0
        deadline = _clock() + PROTECTED_LOOKUP_S
        for row in self._store.list_workspaces() if rows is None else rows:
            if row["policy"] != "protected":
                continue
            current = self.current_root(_to_workspace(row))
            located: Located = "here"
            if current is None:
                located = "unknown"
                if lookups < MAX_PROTECTED_LOOKUPS and (lookups == 0 or _clock() < deadline):
                    lookups += 1
                    located, current = _look_up(row)
            places.append(
                ProtectedPlace(
                    workspace_id=row["workspace_id"],
                    physical_id=row["physical_id"],
                    stored_key=row["canonical_key"],
                    current_key=None if current is None else current.key,
                    device=row["physical_id"].partition(":")[0],
                    located=located,
                    name=row["name"],
                    stored_display=row["display_root"],
                    current_display=None if current is None else current.display,
                )
            )
        return places

    def refuse_protected_overlap(
        self,
        key: str,
        *,
        physical_id: str | None = None,
        search: Path | None = None,
        places: list[ProtectedPlace] | None = None,
        skip: str | None = None,
    ) -> None:
        """Refuse a folder that is, lies under or holds a protected vault, wherever that vault
        is now. `key` is compared with the keys each protected row holds now (`_place_keys`:
        a vault the file system found elsewhere only by its current key), and `physical_id`
        with its physical id; `skip` names the candidate's own row.

        With `search` (the candidate folder, which may not exist yet), a protected row on the
        candidate's drive whose place is `unknown` is looked for in the folders above `search`
        and, within `MAX_PROTECTED_SEARCH_DIRS` and `PROTECTED_SEARCH_S`, below it: found is
        `protected_overlap`; a search that cannot finish is `protected_unresolved`, since the
        vault may be inside. A protected row on another drive (an unplugged one) never blocks,
        and nothing is searched while every protected row on the drive resolves or was found or
        reported gone by its file id. Never call this with `search` inside a writer
        transaction. Raises `WorkspaceError`; returns nothing when the folder is clear.
        """
        places = self.protected_places() if places is None else places
        for place in places:
            if place.workspace_id == skip:
                continue
            if physical_id is not None and physical_id == place.physical_id:
                raise WorkspaceError("protected_overlap", workspace_id=place.workspace_id)
            for other in _place_keys(place):
                if key == other or _overlaps(key, other):
                    raise WorkspaceError("protected_overlap", workspace_id=place.workspace_id)
        if search is not None:
            self._refuse_moved_inside(search, places, physical_id=physical_id, skip=skip)

    @staticmethod
    def _refuse_moved_inside(
        search: Path, places: list[ProtectedPlace], *, physical_id: str | None, skip: str | None
    ) -> None:
        """The search half of `refuse_protected_overlap`."""
        if physical_id is not None and not physical_id.startswith("pending:"):
            device: str | None = physical_id.partition(":")[0]
        else:
            device = _device_of(search)
        wanted = {
            place.physical_id: place
            for place in places
            if place.workspace_id != skip
            and place.current_key is None
            and place.located != "gone"
            and place.device == device
        }
        if not wanted:
            return
        found = _held_by(search, wanted)
        complete = True
        if found is None and os.path.isdir(search):
            found, complete = _search_physical_ids(search, wanted)
        if found is not None:
            raise WorkspaceError("protected_overlap", workspace_id=wanted[found].workspace_id)
        if not complete:
            first = next(iter(wanted.values()))
            raise WorkspaceError(
                "protected_unresolved",
                workspace_id=first.workspace_id,
                name=first.name,
                path=first.stored_display,
            )

    @staticmethod
    def _places_in(
        rows: Sequence[WorkspaceRow], places: Sequence[ProtectedPlace] | None
    ) -> list[ProtectedPlace]:
        """The protected places of `rows` without touching the disk: each row's stored key, and
        the current key `places` (read before the transaction) found for the same folder."""
        current = {place.workspace_id: place for place in places or ()}
        found = []
        for row in rows:
            if row["policy"] != "protected":
                continue
            known = current.get(row["workspace_id"])
            same = (
                known is not None
                and known.physical_id == row["physical_id"]
                and known.stored_key == row["canonical_key"]
            )
            found.append(
                ProtectedPlace(
                    workspace_id=row["workspace_id"],
                    physical_id=row["physical_id"],
                    stored_key=row["canonical_key"],
                    current_key=known.current_key if same and known else None,
                    device=row["physical_id"].partition(":")[0],
                    located=known.located if same and known else "unknown",
                    name=row["name"],
                    stored_display=row["display_root"],
                    current_display=known.current_display if same and known else None,
                )
            )
        return found

    def canonicalise(self, raw: str) -> CanonicalRoot:
        return canonical_root(raw, deny=self.deny())

    def planned_key(self, path: Path) -> str:
        """The canonical key `path` would take, judged through its nearest existing ancestor.

        Nothing is created here. The ancestor passes the full rules (deny set, mount point,
        drive type, reparse chain), so a path under a junctioned home is judged by where it
        really lands rather than by the name the caller typed.
        """
        missing: list[str] = []
        candidate = path
        try:
            while not candidate.exists():
                if candidate.parent == candidate or len(missing) > 64:
                    raise WorkspaceError("invalid_path")
                missing.append(candidate.name)
                candidate = candidate.parent
        except OSError:
            raise WorkspaceError("invalid_path") from None
        # The ancestor is the anchor, not the candidate: it is resolved without the deny set
        # (every folder above the app data directory "contains a denied root"), and the deny
        # set is then applied to the path that would actually be created.
        root = canonical_root(str(candidate), deny=())
        key = root_key(Path(root.display, *reversed(missing)))
        refuse_denied(key, self.deny())
        return key

    def refuse_inside_registration(self, key: str) -> None:
        """Refuse a path that is, or lies under, a registration - before anything is created.

        Containment the other way round is fine: a parent folder may hold registrations,
        which is what the suggested `%USERPROFILE%\\VIKI\\Vaults` does after the first vault.
        """
        with self.registration_lock:
            if any(key == other or _under(key, other) for other in self._clone_keys):
                raise WorkspaceError("overlaps_registration")
        for row in sorted(
            self._store.list_workspaces(), key=lambda row: row["policy"] != "protected"
        ):
            if key == row["canonical_key"] or _under(key, row["canonical_key"]):
                code = (
                    "protected_overlap" if row["policy"] == "protected" else "overlaps_registration"
                )
                raise WorkspaceError(code, workspace_id=row["workspace_id"])

    def refuse_while_frozen(self) -> None:
        """Raise `StateError("recovery_required")` while a live publication or operation row
        freezes every registration change. It is `update_workspace`'s own probe, run for an id
        no row has, so it changes nothing."""
        self._update_workspace(str(uuid.uuid4()), lambda _current, _rows: None)

    def current_root(self, workspace: Workspace) -> CanonicalRoot | None:
        """Re-canonicalise a registration; None when it no longer resolves to its identity."""
        try:
            root = canonical_root(workspace.root.display, deny=self.deny())
        except WorkspaceError:
            return None
        return root if root.physical_id == workspace.root.physical_id else None

    # Vaults by default, so no vault service ever sees a project; `kind=None` is every row.

    def list(self, *, kind: WorkspaceKind | None = "vault") -> list[Workspace]:
        return [
            _to_workspace(row)
            for row in self._store.list_workspaces()
            if kind is None or row["kind"] == kind
        ]

    def get(self, workspace_id: str, *, kind: WorkspaceKind | None = "vault") -> Workspace:
        row = self._store.get_workspace(workspace_id)
        if row is None or (kind is not None and row["kind"] != kind):
            raise WorkspaceError("unknown_workspace")
        return _to_workspace(row)

    def by_command(self, command_id: str) -> Workspace | None:
        """The registration a bootstrap command already made, for resume and replay."""
        for row in self._store.list_workspaces():
            if row["command_id"] == command_id:
                _require_bootstrap(row, command_id)
                return _to_workspace(row)
        return None

    def contains_data_dir(self, data_dir: Path) -> Workspace | None:
        """The registration that holds the app's own data directory, for the launcher's stop.
        Rows are keyed by where folders really are, so the data directory is compared by its
        literal spelling and by the folder it really reaches (a junction, a link, an 8.3 name)."""
        keys = {root_key(os.path.abspath(str(data_dir))), root_key(os.path.realpath(data_dir))}
        for row in self._store.list_workspaces():
            if any(
                key == row["canonical_key"] or _under(key, row["canonical_key"]) for key in keys
            ):
                return _to_workspace(row)
        return None

    def register_existing(
        self,
        command_id: str,
        raw_path: str,
        *,
        bind_protected: bool = False,
        kind: RowKind = "vault",
        confirm_recreated: bool = False,
    ) -> tuple[Workspace, bool]:
        """Register an existing folder read-only, or return the registration it already has.

        `bind_protected` binds a new row protected in the transaction that creates it, through
        `set_policy`'s own transition, so no commit holds it at a policy the user could later
        make writable. A registration that already exists is returned as it is. A project
        starts untrusted (`existing_readonly`); the other kind's row for it is `kind_mismatch`.

        A folder made again at a protected row's path takes that row's place, staying
        protected, only once the old folder is known to be gone: the file system reports it gone
        (Windows), or `confirm_recreated` carries the owner's word that it was deleted. While the
        file system finds the old folder elsewhere the answer is `protected_moved`, confirmed or
        not; while it cannot tell, it is `protected_recreated` until the owner confirms.
        """
        root = self.canonicalise(raw_path)
        with self.registration_lock:
            self._refuse_clone_overlap(root.key)
        identity = probe_identity(root, git_available=self._git_available())
        return self._bind(
            command_id,
            root,
            identity=identity,
            policy="existing_readonly",
            source="opened",
            layout="unknown",
            name=Path(root.display).name or root.display,
            bind_protected=bind_protected,
            kind=kind,
            confirm_recreated=confirm_recreated,
        )

    def register_clone(
        self, command_id: str, destination: Path, roots: tuple[str, ...], hashes: dict[str, str]
    ) -> tuple[Workspace, bool]:
        """Bind the clone checked before publication, under the caller's registration lock.

        A fresh standalone clone has its own .git directory even when it has no commits.
        Its common directory key must name the published folder, never the temporary one.
        """
        root = self.canonicalise(str(destination))
        common = Path(root.display, ".git")
        info = common.lstat()
        if _reparse(info) or not stat.S_ISDIR(info.st_mode):
            raise WorkspaceError("unavailable")
        identity = RootIdentity(
            git_root_oids=tuple(sorted(roots))[:MAX_IDENTITY_OIDS],
            git_common_dir=root_key(common),
            instruction_hashes=hashes,
            established=True,
            inherits_from=None,
            probed_at=_now(),
        )
        return self._bind(
            command_id,
            root,
            identity=identity,
            policy="existing_readonly",
            source="opened",
            layout="unknown",
            name=destination.name,
            kind="code",
        )

    def register_created(
        self, command_id: str, root: CanonicalRoot, name: str, *, portable_id: str | None
    ) -> Workspace:
        """Reserve the destination of a bootstrap before the folder exists."""
        workspace_id = str(uuid.uuid4())
        placeholder = CanonicalRoot(
            key=root.key,
            display=root.display,
            # No candidate can match this under criterion 1, so a pending row is only ever
            # reached by its canonical key — which is what makes criterion 2 decidable.
            physical_id=f"pending:{command_id}",
            aliased=root.aliased,
        )
        # Read before the transaction: where each protected vault is now, and whether the
        # destination's folders above lie inside one that moved (the destination is created
        # empty, so there is nothing below it to search).
        places = self.protected_places()
        self._refuse_moved_inside(Path(root.display), places, physical_id=None, skip=None)
        result: dict[str, WorkspaceRow] = {}

        def changed(current: WorkspaceRow | None, rows: list[WorkspaceRow]) -> WorkspaceRow | None:
            for row in rows:
                if row["command_id"] == command_id:
                    _require_bootstrap(row, command_id)
                    if row["canonical_key"] != root.key or row["display_root"] != root.display:
                        raise WorkspaceError("not_app_created")
                    result["row"] = row  # the same command resumes or replays its own work
                    return None  # its row already exists under its own id; nothing to write
                if row["canonical_key"] != root.key:
                    continue
                if row["bootstrap"] == "pending":
                    raise WorkspaceError(
                        "destination_not_empty",
                        hint="cancel_bootstrap",
                        workspace_id=row["workspace_id"],
                    )
                if self._folder_gone(row):
                    raise WorkspaceError("registered_folder_gone", display=row["display_root"])
                raise WorkspaceError("destination_not_empty", hint="open_existing")
            self._refuse_overlaps(root.key, rows, places=places)
            row = _new_row(
                workspace_id,
                root=placeholder,
                name=name,
                policy="ordinary",
                source="created",
                layout="unknown",
                identity=RootIdentity((), None, {}, False, None, _now()),
                portable_id=portable_id,
                bootstrap="pending",
                command_id=command_id,
            )
            result["row"] = row
            return row

        self._update_workspace(workspace_id, changed)
        return _to_workspace(result["row"])

    def complete_bootstrap(self, workspace_id: str, root: CanonicalRoot) -> Workspace:
        """Record the created folder's real identity and mark the reservation complete."""
        with self.registration_lock:
            current = self._store.get_workspace(workspace_id)
            if current is None:
                raise WorkspaceError("unknown_workspace")
            command_id = current["command_id"]
            _require_bootstrap(current, command_id)
            if current["bootstrap"] == "complete":
                if (
                    root.key != current["canonical_key"]
                    or root.display != current["display_root"]
                    or root.physical_id != current["physical_id"]
                ):
                    raise WorkspaceError("not_app_created")
                return _to_workspace(current)
            identity = probe_identity(root, git_available=self._git_available())
            result: dict[str, WorkspaceRow] = {}

            def changed(
                current: WorkspaceRow | None, rows: list[WorkspaceRow]
            ) -> WorkspaceRow | None:
                if current is None:
                    raise WorkspaceError("unknown_workspace")
                _require_bootstrap(current, command_id)
                if current["bootstrap"] != "pending":
                    raise WorkspaceError("not_app_created")
                others = [row for row in rows if row["workspace_id"] != workspace_id]
                if any(row["physical_id"] == root.physical_id for row in others):
                    raise WorkspaceError("overlaps_registration")
                if root.key != current["canonical_key"]:
                    # Preserve the existing specific refusal for an inadmissible new key,
                    # then refuse a different destination even when it would be admissible.
                    refuse_denied(root.key, self.deny())
                    for row in others:
                        if row["canonical_key"] == root.key:
                            raise WorkspaceError("case_collision", display=row["display_root"])
                    self._refuse_overlaps(root.key, others)
                    raise WorkspaceError("not_app_created")
                if root.display != current["display_root"]:
                    # Older reservations may spell a case-insensitive directory differently.
                    # A folded key alone cannot prove that on a case-sensitive volume.
                    try:
                        reserved = os.stat(current["display_root"])
                        observed = os.stat(root.display)
                    except OSError, ValueError:
                        raise WorkspaceError("not_app_created") from None
                    if (
                        not os.path.samestat(reserved, observed)
                        or root.physical_id != f"{observed.st_dev}:{observed.st_ino}"
                    ):
                        raise WorkspaceError("not_app_created")
                row = dict(current)
                row.update(
                    display_root=root.display,
                    physical_id=root.physical_id,
                    identity=_identity_json(identity),
                    bootstrap="complete",
                    revision=current["revision"] + 1,
                    updated_at=_now(),
                )
                result["row"] = row
                return row

            self._update_workspace(workspace_id, changed)
            return _to_workspace(result["row"])

    def remove_pending(self, workspace_id: str) -> None:
        """Drop a pending bootstrap row, never a protected one."""

        def changed(current: WorkspaceRow | None, rows: list[WorkspaceRow]) -> WorkspaceRow | None:
            if current is None:
                return None
            if current["bootstrap"] != "pending" or current["policy"] == "protected":
                raise WorkspaceError("not_app_created")
            return None

        self._update_workspace(workspace_id, changed)

    def remove(self, workspace_id: str) -> None:
        """Delete a project's registration row. Nothing inside the root is touched (ADR-050).
        A code row an earlier version stored as the selection goes too: the selection is the
        row's own `active` flag, so the delete clears it in the same write.

        A protected row stays, except a project that is protected only by a match
        (`_inherited_project`): adding it again judges it afresh, so a real copy is protected
        again, and one that matched by chance has a way out. It stays too while something
        depends on it (`_refuse_needed_protection`)."""

        def refuse(current: WorkspaceRow | None) -> None:
            if current is None:
                raise WorkspaceError("unknown_workspace")
            if current["policy"] == "protected" and not _inherited_project(current):
                raise WorkspaceError("protected_root")
            if current["kind"] != "code":
                raise WorkspaceError("not_removable")

        checked = self._store.get_workspace(workspace_id)
        refuse(checked)
        # Worktrees live in their own table, unreachable from the `update_workspace`
        # callback below, so this read and the delete cannot share one transaction; a worktree
        # created in the gap slips through. Add a lock shared with worktree creation if that
        # race starts mattering.
        worktrees = self._store.worktrees_in_states(("creating", "ready", "removing", "kept"))
        if any(row["workspace_id"] == workspace_id for row in worktrees):
            raise WorkspaceError("worktrees_present")
        # A running preview, check or terminal would outlive the row, where no screen lists or
        # stops it; the same gap as the worktree read above applies to work started meanwhile.
        for name, running in self._live_checks:
            if running(workspace_id):
                raise WorkspaceError("project_busy", running=name)
        if checked is not None and checked["policy"] == "protected":
            self._refuse_needed_protection(checked, worktrees)

        def changed(current: WorkspaceRow | None, rows: list[WorkspaceRow]) -> WorkspaceRow | None:
            refuse(current)
            if (
                current is not None
                and checked is not None
                and current["policy"] == "protected"
                and current["revision"] != checked["revision"]
            ):
                raise WorkspaceError("stale_revision")  # moved or re-pointed since the checks
            return None

        self._update_workspace(workspace_id, changed)

    def _refuse_needed_protection(
        self, row: WorkspaceRow, worktrees: Sequence[Mapping[str, Any]]
    ) -> None:
        """Refuse to drop inherited project `row` while its protection may be the only one:

        - a protected vault it matches is not known to be on its drive, so this folder may be
          that vault, moved or restored here;
        - another registration or a worktree holds this folder or lies inside it, or may: writes
          there are refused only because of this row."""
        rows = self._store.list_workspaces()
        places = {place.workspace_id: place for place in self.protected_places(rows)}
        place = places.get(row["workspace_id"])
        if place is None or place.located == "gone":
            return
        identity = _identity_of(row)
        # A copy of a copy names only the project it matched first: follow it to the vault.
        by_id = {other["workspace_id"]: other for other in rows}
        sources: set[str] = set()
        source = identity.inherits_from
        while source is not None and source in by_id and source not in sources:
            sources.add(source)
            source = _identity_of(by_id[source]).inherits_from
        for other in rows:
            if (
                other["workspace_id"] == row["workspace_id"]
                or other["policy"] != "protected"
                or _inherited_project(other)
                or not (other["workspace_id"] in sources or _shares_identity(identity, other))
            ):
                continue
            vault = places[other["workspace_id"]]
            if vault.located in ("gone", "unknown"):
                raise WorkspaceError(
                    "protected_unresolved",
                    workspace_id=vault.workspace_id,
                    name=vault.name,
                    path=vault.stored_display,
                )
            if vault.located == "moved" and _in_recycle_bin(vault.current_display):
                raise WorkspaceError(
                    "protected_moved",
                    workspace_id=vault.workspace_id,
                    name=vault.name,
                    path=vault.current_display,
                    in_bin=True,
                )
        neighbours = [
            (other["canonical_key"], other["name"], other["display_root"])
            for other in rows
            if other["policy"] != "protected"
        ]
        neighbours += [
            (root_key(tree["path"]), Path(tree["path"]).name, tree["path"]) for tree in worktrees
        ]
        for key, name, path in neighbours:
            try:
                self.refuse_protected_overlap(key, search=Path(path), places=[place])
            except WorkspaceError:
                raise WorkspaceError("protected_nested", name=name, path=path) from None

    def _refuse_overlaps(
        self,
        key: str,
        rows: Sequence[WorkspaceRow],
        *,
        places: Sequence[ProtectedPlace] | None = None,
        skip: str | None = None,
    ) -> None:
        # Protection first: an overlap with a protected root has its own typed reason, judged on
        # its stored key and on the key `places` found it at now (read before the transaction).
        self.refuse_protected_overlap(key, places=self._places_in(rows, places), skip=skip)
        for row in rows:
            if row["workspace_id"] == skip or row["policy"] == "protected":
                continue
            if _overlaps(key, row["canonical_key"]):
                if self._folder_gone(row):
                    raise WorkspaceError("registered_folder_gone", display=row["display_root"])
                raise WorkspaceError("overlaps_registration", workspace_id=row["workspace_id"])

    def _folder_gone(self, row: WorkspaceRow) -> bool:
        """Whether a registration's folder is no longer at its path, so a refusal says that and
        not that a folder is in the way. A vault still being set up has no identity to compare."""
        return row["bootstrap"] != "pending" and self.current_root(_to_workspace(row)) is None

    def _collision(self, row: WorkspaceRow) -> WorkspaceError:
        """Why another folder can't take this registration's key."""
        code = "registered_folder_gone" if self._folder_gone(row) else "case_collision"
        return WorkspaceError(code, display=row["display_root"])

    def _bind(
        self,
        command_id: str,
        root: CanonicalRoot,
        *,
        identity: RootIdentity,
        policy: PolicyKind,
        source: WorkspaceSource,
        layout: Layout,
        name: str,
        bind_protected: bool = False,
        kind: RowKind = "vault",
        confirm_recreated: bool = False,
    ) -> tuple[Workspace, bool]:
        """Bind a registration in `_evaluate`'s numbered order, decided inside the writer
        transaction that writes it.

        What needs the disk is read first, outside the transaction: where each protected vault
        is now (`protected_places`), which same-key rows no longer resolve (a folder made again
        at a registered path), and the bounded search for a protected vault that moved.
        """
        workspace_id = str(uuid.uuid4())
        result: dict[str, Any] = {}
        before = self._store.list_workspaces()
        places = self.protected_places(before)
        stale = frozenset(
            row["workspace_id"]
            for row in before
            if row["canonical_key"] == root.key
            and row["physical_id"] != root.physical_id
            and row["bootstrap"] != "pending"
            and self.current_root(_to_workspace(row)) is None
        )
        searched = self._search_verdict(root, before, places, stale)

        def changed(current: WorkspaceRow | None, rows: list[WorkspaceRow]) -> WorkspaceRow | None:
            row, created, mode, inherit = self._evaluate(
                command_id,
                root,
                rows,
                identity=identity,
                policy=policy,
                source=source,
                layout=layout,
                name=name,
                workspace_id=workspace_id,
                kind=kind,
                places=places,
                stale=stale,
                searched=searched,
                confirm_recreated=confirm_recreated,
            )
            if bind_protected and created and row["policy"] != "protected":
                # `set_policy`'s checks for `protected`: the transition rule runs here, and its
                # root is available because this call canonicalised it a moment ago.
                row = _with_policy(row, "protected", command_id)
            result["row"], result["created"] = row, created
            result["mode"], result["inherit"] = mode, inherit
            # The store writes only under the id it was given, so an existing row is written
            # by its own call below; this transaction still read every row before deciding.
            return row if created else None

        self._update_workspace(workspace_id, changed)
        if result["mode"] == "reattach":
            result["row"] = self._reattach(result["row"]["workspace_id"], root)
        elif result["mode"] == "relink":
            result["row"] = self._relink(
                result["row"]["workspace_id"],
                root,
                identity,
                inherit=result["inherit"],
                places=places,
            )
        row: WorkspaceRow = result["row"]
        return _to_workspace(row), bool(result["created"])

    def _evaluate(
        self,
        command_id: str,
        root: CanonicalRoot,
        rows: list[WorkspaceRow],
        *,
        identity: RootIdentity,
        policy: PolicyKind,
        source: WorkspaceSource,
        layout: Layout,
        name: str,
        workspace_id: str,
        kind: RowKind,
        places: Sequence[ProtectedPlace] = (),
        stale: Collection[str] = (),
        searched: WorkspaceError | None = None,
        confirm_recreated: bool = False,
    ) -> tuple[WorkspaceRow, bool, Literal["reattach", "relink"] | None, str | None]:
        """(row, created, mode, inherit): `created` rows are written by the calling transaction;
        `mode` names the follow-up write of an existing row (`_reattach`, `_relink`), and
        `inherit` the protected row a re-pointed folder now shares its identity with.

        `places`, `stale` and `searched` were read before the transaction (`_bind`): where each
        protected vault is now, the same-key rows that no longer resolve, and the verdict of the
        bounded search for a protected vault that moved, raised where criterion 4 runs."""
        # 1. the same directory through any alias, reattached when it moved within its volume;
        # a row of the other kind is never relabelled
        for row in rows:
            if row["physical_id"] != root.physical_id:
                continue
            if row["kind"] != kind:
                raise WorkspaceError("kind_mismatch")
            moved = row["canonical_key"] != root.key or row["display_root"] != root.display
            if moved:
                # The new path is a new place in the tree: a folder moved inside a protected
                # root must not keep its old policy there, and it must not take another
                # registration's key. Criteria 3, 4 and 6 run again before the row moves.
                others = [other for other in rows if other["workspace_id"] != row["workspace_id"]]
                for other in others:
                    if other["canonical_key"] == root.key:
                        raise self._collision(other)
                if row["policy"] == "protected":
                    # Protection follows the folder: only another protected vault holds it
                    # back. A registration around its new place is then refused by its key.
                    self.refuse_protected_overlap(
                        root.key, places=self._places_in(rows, places), skip=row["workspace_id"]
                    )
                else:
                    self._refuse_overlaps(root.key, others, places=places)
                    if searched is not None:
                        raise searched
            return row, False, "reattach" if moved else None, None
        relink: WorkspaceRow | None = None
        for row in rows:
            if row["canonical_key"] != root.key:
                continue
            # 2. a reservation still holds this key; its own command resumes it
            if row["bootstrap"] == "pending":
                if row["command_id"] == command_id:
                    return row, False, None, None
                raise WorkspaceError(
                    "destination_not_empty",
                    hint="cancel_bootstrap",
                    workspace_id=row["workspace_id"],
                )
            # 3. same key, different directory: a folder made again where a registration's
            # folder no longer resolves is re-pointed (criteria 4 to 6 still run for it), a
            # protected one only once its old folder is known to be gone; while the registered
            # folder still resolves it is a per-directory case difference
            if row["workspace_id"] in stale:
                if row["kind"] != kind:
                    raise WorkspaceError("kind_mismatch")
                if row["policy"] == "protected":
                    _refuse_recreated(row, places, confirmed=confirm_recreated)
                relink = row
                break
            raise WorkspaceError("case_collision", display=row["display_root"])
        skip = None if relink is None else relink["workspace_id"]
        protected = [
            row for row in rows if row["policy"] == "protected" and row["workspace_id"] != skip
        ]
        # 4. an ancestor or descendant of a protected root never becomes a row, wherever that
        # root is now (its stored key, the key it resolves to, or the bounded search for it)
        self.refuse_protected_overlap(
            root.key,
            physical_id=root.physical_id,
            places=self._places_in(rows, places),
            skip=skip,
        )
        if searched is not None:
            raise searched
        # 5. a clone, copy, worktree or cross-volume move of a protected root stays protected
        for row in protected:
            if _shares_identity(identity, row):
                if relink is not None:
                    others = [other for other in rows if other["workspace_id"] != skip]
                    self._refuse_overlaps(root.key, others, places=places, skip=skip)
                    return relink, False, "relink", row["workspace_id"]
                inherited = RootIdentity(
                    git_root_oids=identity.git_root_oids,
                    git_common_dir=identity.git_common_dir,
                    instruction_hashes=identity.instruction_hashes,
                    established=identity.established,
                    inherits_from=row["workspace_id"],
                    probed_at=identity.probed_at,
                )
                return (
                    _new_row(
                        workspace_id,
                        root=root,
                        name=name,
                        policy="protected",
                        source=source,
                        layout=layout,
                        identity=inherited,
                        command_id=command_id,
                        kind=kind,
                    ),
                    True,
                    None,
                    None,
                )
        # 6. overlap with any other registration
        self._refuse_overlaps(
            root.key, [row for row in rows if row["workspace_id"] != skip], places=places
        )
        if relink is not None:
            return relink, False, "relink", None
        # 7. the route's own policy
        return (
            _new_row(
                workspace_id,
                root=root,
                name=name,
                policy=policy,
                source=source,
                layout=layout,
                identity=identity,
                command_id=command_id,
                kind=kind,
            ),
            True,
            None,
            None,
        )

    def _search_verdict(
        self,
        root: CanonicalRoot,
        rows: Sequence[WorkspaceRow],
        places: list[ProtectedPlace],
        stale: Collection[str],
    ) -> WorkspaceError | None:
        """The bounded search of `refuse_protected_overlap` for a registration, run before its
        transaction: only for a new row or a moved one, never for a protected row's own move
        (its protection follows it) or a row already at this path. The refusal, or None."""
        same = next((row for row in rows if row["physical_id"] == root.physical_id), None)
        if same is not None and (
            same["policy"] == "protected"
            or (same["canonical_key"] == root.key and same["display_root"] == root.display)
        ):
            return None
        skip = same["workspace_id"] if same is not None else next(iter(stale), None)
        try:
            self._refuse_moved_inside(
                Path(root.display), places, physical_id=root.physical_id, skip=skip
            )
        except WorkspaceError as exc:
            return exc
        return None

    def _relink(
        self,
        workspace_id: str,
        root: CanonicalRoot,
        identity: RootIdentity,
        *,
        inherit: str | None,
        places: Sequence[ProtectedPlace],
    ) -> WorkspaceRow:
        """Point a registration whose folder no longer resolves at the folder made again at its
        path (a restore, a fresh clone, a copy back). A protected row stays protected; an
        ordinary one drops to `existing_readonly`, so the owner trusts the new folder again; a
        folder that shares a protected row's identity (`inherit`) becomes protected.

        Chats would load the new folder's hooks and settings, so at every policy the row stops
        being the selected one and counts as `opened`: `select` asks before it is chosen again.
        The policy revision always moves, so a trust page read before this is stale."""
        result: dict[str, WorkspaceRow] = {}

        def changed(current: WorkspaceRow | None, rows: list[WorkspaceRow]) -> WorkspaceRow | None:
            if (
                current is None
                or current["canonical_key"] != root.key
                or current["bootstrap"] == "pending"
            ):
                raise WorkspaceError("unknown_workspace")
            if current["physical_id"] == root.physical_id:
                result["row"] = current  # another call re-pointed it already
                return current  # None would delete the registration
            others = [row for row in rows if row["workspace_id"] != workspace_id]
            for other in others:
                if other["physical_id"] == root.physical_id or other["canonical_key"] == root.key:
                    raise self._collision(other)
            if current["policy"] == "protected":
                self.refuse_protected_overlap(
                    root.key, places=self._places_in(rows, places), skip=workspace_id
                )
            else:
                self._refuse_overlaps(root.key, others, places=places)
            stored = _identity_of(current)
            policy: PolicyKind = current["policy"]
            inherits_from = stored.inherits_from
            if policy != "protected" and inherit is not None:
                policy, inherits_from = "protected", inherit
            elif policy == "ordinary":
                policy = "existing_readonly"
            row = dict(current)
            row.update(
                physical_id=root.physical_id,
                canonical_key=root.key,
                display_root=root.display,
                identity=_identity_json(replace(identity, inherits_from=inherits_from)),
                policy=policy,
                policy_revision=current["policy_revision"] + 1,
                revision=current["revision"] + 1,
                source="opened",
                active=0,
                updated_at=_now(),
            )
            result["row"] = row
            return row

        self._update_workspace(workspace_id, changed)
        return result["row"]

    def _reattach(self, workspace_id: str, root: CanonicalRoot) -> WorkspaceRow:
        """Point an existing registration at the same directory's new path, policy unchanged.

        A name the user never customised — still the old root's own basename — follows
        the move to the new one, the same way a fresh registration derives a name; any other
        name stays. A protected row is held back only by another protected row: its protection
        follows the folder. A recorded Git folder inside the old root moves with it here, since
        a project where Bots work is never read with Git again (`_refresh_identity`).
        """
        places = self.protected_places()  # read before the transaction
        result: dict[str, WorkspaceRow] = {}

        def changed(current: WorkspaceRow | None, rows: list[WorkspaceRow]) -> WorkspaceRow | None:
            if current is None or current["physical_id"] != root.physical_id:
                raise WorkspaceError("unknown_workspace")
            others = [row for row in rows if row["workspace_id"] != workspace_id]
            for other in others:
                if other["canonical_key"] == root.key:
                    raise self._collision(other)
            if current["policy"] == "protected":
                self.refuse_protected_overlap(
                    root.key, places=self._places_in(rows, places), skip=workspace_id
                )
            else:
                self._refuse_overlaps(root.key, others, places=places)
            row = dict(current)
            name = row["name"]
            if name == Path(current["display_root"]).name:
                name = Path(root.display).name or root.display
            identity, old_key = _identity_of(current), current["canonical_key"]
            common = identity.git_common_dir
            if common is not None and _under(common, old_key):
                inside = common[len(old_key) :].lstrip(os.sep)
                identity = replace(identity, git_common_dir=os.path.join(root.key, inside))
            row.update(
                canonical_key=root.key,
                display_root=root.display,
                identity=_identity_json(identity),
                name=name,
                revision=current["revision"] + 1,
                updated_at=_now(),
            )
            result["row"] = row
            return row

        self._update_workspace(workspace_id, changed)
        return result["row"]

    def inspect_policy(self, workspace_id: str) -> PolicyInspection:
        return self._inspect(workspace_id, trusting=False)

    def _inspect(self, workspace_id: str, *, trusting: bool) -> PolicyInspection:
        workspace = self.get(workspace_id, kind=None)
        root = self.current_root(workspace)
        available = root is not None
        # `trusting` is `set_policy` moving a code row from `existing_readonly` to `ordinary`:
        # it re-probes trusted right after the commit, so the untrusted probe here would only
        # be replaced.
        skip_probe = (
            trusting and workspace.kind == "code" and workspace.policy == "existing_readonly"
        )
        if root is not None and not skip_probe:
            # The identity is recorded at registration AND at every inspection, so a vault
            # whose instructions or Git history changed still binds its own copies. `set_policy`
            # trusting a code folder is the one inspection that does not record it.
            workspace = self._refresh_identity(workspace, root)
        display = Path(workspace.root.display)
        markers = {
            "claude_md": _has_claude_md(display),
            "agents_md": (display / _AGENTS_MD).is_file(),
            "claude_dir": (display / _CLAUDE_DIR).is_dir(),
            "hooks": self._has_hooks(display),
            "git": _has_git_metadata(display),
            "viki_manifest": (display / _VIKI_DIR / "vault.json").is_file(),
            "mcp_json": (display / _MCP_JSON).is_file(),
        }
        hidden = self._hide_previews()
        instructions = []
        for name in INSTRUCTION_FILES:
            path = unlinked(display, name)
            measured = (0, None) if path is None else _measure_file(path)
            if measured is None:
                continue
            size, digest = measured
            instructions.append(
                InstructionFile(
                    path=name,
                    bytes=size,
                    sha256=digest,
                    head=None if hidden or path is None else self._head(path),
                    too_large=digest is None and path is not None,
                )
            )
        key = workspace.root.key
        overlaps = [
            row["workspace_id"]
            for row in self._store.list_workspaces()
            if row["workspace_id"] != workspace_id and _overlaps(key, row["canonical_key"])
        ]
        # A protected vault counts where it is now as well (moved, or reached through a
        # junction left behind). The bounded search is left to Trust itself: the page answers
        # at once.
        held = [
            place.workspace_id
            for place in self.protected_places()
            if place.workspace_id != workspace_id
            and any(other == key or _overlaps(key, other) for other in _place_keys(place))
        ]
        overlaps += [found for found in held if found not in overlaps]
        required = self._acknowledgements(markers, listed=bool(instructions))
        protected = workspace.policy == "protected"
        reason = (
            "protected_root"
            if protected
            else "root_unavailable"
            if not available
            else "protected_overlap"
            if held
            else None
        )
        return PolicyInspection(
            workspace_id=workspace_id,
            policy=workspace.policy,
            policy_revision=workspace.policy_revision,
            root_available=available,
            aliased=root.aliased if root is not None else False,
            markers=markers,
            instructions=instructions,
            identity={
                "established": workspace.identity.established,
                "git_root_oids": len(workspace.identity.git_root_oids),
                "physical_id_matches": None if root is None else True,
                "inherits_from": workspace.identity.inherits_from,
            },
            overlaps=overlaps,
            admissible={
                "ordinary": available and not protected and not held,
                "protected": available and not protected,  # already protected: nothing to set
                "reason": reason,
            },
            excluded_from_writes=list(
                CODE_EDITOR_REFUSES if workspace.kind == "code" else EXCLUDED_FROM_WRITES
            ),
            acknowledgements_required=required,
            digest=_inspection_digest(display, instructions, markers),
        )

    def _refresh_identity(self, workspace: Workspace, root: CanonicalRoot) -> Workspace:
        """Re-probe and store this root's identity, keeping what it was bound from.

        Probes trusted only for a code row already admitted `ordinary`: a vault stays untrusted
        at every policy, and so does a code row at any other policy. This runs from every
        `inspect_policy` call, and from `set_policy`'s precondition check unless that moves a
        code row to `ordinary`, where `workspace` still carries the policy the row has *before*
        that transition; `set_policy` re-probes right after committing a code row `ordinary`,
        so this method never has to guess a policy that has not landed yet.

        The row `revision` is not touched: observing the same directory again is not a
        change to the registration, and the caller of `set_policy` compares that number.
        Recording is best effort; an inspection answers even when the store cannot be written.

        A project where Bots work (a trusted code row with a Bot-copy Git settings baseline) is
        read with no Git at all: a Bot copy can change the folder's shared Git settings (an
        include, for one), which the app's own Git refuses through that baseline, so its stored
        Git fields stay. Whenever the Git read does not answer in full (no Git, a failure, a
        timeout), the stored Git fields are kept rather than written empty.
        """
        trusted = workspace.kind == "code" and workspace.policy == "ordinary"
        git_available = self._git_available()
        if trusted and self._store.bot_code_baseline(workspace.workspace_id) is not None:
            git_available = False
        git = probe_git_identity(root, git_available=git_available, trusted=trusted)
        hashes = _instruction_hashes(root)
        stamp = _now()

        def recorded(stored: RootIdentity) -> RootIdentity:
            oids, common_dir = _kept_git_fields(git, stored)
            return RootIdentity(
                git_root_oids=oids,
                git_common_dir=common_dir,
                instruction_hashes=hashes,
                established=bool(oids or common_dir) or (not git.ok and stored.established),
                inherits_from=stored.inherits_from,
                probed_at=stamp,
            )

        result: dict[str, WorkspaceRow] = {}

        def changed(current: WorkspaceRow | None, rows: list[WorkspaceRow]) -> WorkspaceRow | None:
            if current is None:
                raise WorkspaceError("unknown_workspace")
            if current["physical_id"] != root.physical_id:
                result["row"] = current  # re-pointed meanwhile: what was read is another folder's
                return current
            row = dict(current)
            row["identity"] = _identity_json(recorded(_identity_of(current)))
            row["updated_at"] = _now()
            result["row"] = row
            return row

        try:
            self._update_workspace(workspace.workspace_id, changed)
        except StateError as exc:
            # Recording is best effort: a busy or read-only store must still answer the
            # inspection with a document. The response carries what was just observed and
            # the row keeps what it had. The code is the whole log entry; never a path.
            logger.warning("workspace identity not recorded: %s", exc.code)
            return replace(workspace, identity=recorded(workspace.identity))
        return _to_workspace(result["row"])

    @staticmethod
    def _acknowledgements(markers: Mapping[str, bool], *, listed: bool) -> list[str]:
        required = []
        if listed or markers["claude_md"] or markers["agents_md"]:
            required.append("instructions_present")
        if markers["hooks"]:
            required.append("hooks_present")
        if markers["git"]:
            required.append("git_present")
        if markers["claude_dir"] or markers["mcp_json"]:
            required.append("claude_config_present")
        return required

    @staticmethod
    def _has_hooks(display: Path) -> bool:
        """Whether a hook could run in this folder: the hooks folder, or either settings file
        naming one. A settings file this cannot read, parse or decode, or that is larger than
        `MAX_INSTRUCTION_BYTES`, fails closed (hooks present): it cannot prove the opposite. A
        missing file is skipped, not a failure."""
        if (display / _CLAUDE_DIR / "hooks").is_dir():
            return True
        for name in TRUST_SETTINGS:
            path = display / _CLAUDE_DIR / name
            try:
                raw = osfs.read_regular(path, MAX_INSTRUCTION_BYTES + 1)
            except FileNotFoundError:
                continue
            except OSError:
                return True  # present but unreadable: cannot prove it holds no hooks
            if len(raw) > MAX_INSTRUCTION_BYTES:
                return True  # too large to read in full: cannot prove it holds no hooks
            try:
                document = json.loads(raw.decode("utf-8-sig"))
            except ValueError, RecursionError:
                # ValueError covers UnicodeDecodeError (not valid UTF-8) and json.JSONDecodeError
                # (not valid JSON); either way this cannot prove the file holds no hooks.
                return True
            if isinstance(document, dict) and document.get("hooks"):
                return True
        return False

    @staticmethod
    def _head(path: Path) -> str | None:
        """At most `HEAD_BYTES` BYTES of the file; a character read would quote four times that."""
        try:
            data = osfs.read_regular(path, HEAD_BYTES)
        except OSError:
            return None
        return data.decode("utf-8", errors="replace")

    def set_policy(
        self,
        command_id: str,
        workspace_id: str,
        expected_policy_revision: int,
        policy: PolicyKind,
        acknowledged: Sequence[str],
        *,
        inspection_digest: str | None = None,
    ) -> Workspace:
        """Move a registration to `policy`. `inspection_digest`, the `digest` of the inspection
        the trust page showed, binds the change to what the owner read: when the folder's
        instructions, hooks or settings changed since, the change is `stale_inspection`. Making
        a folder `ordinary` also refuses one that is, lies under or holds a protected vault,
        wherever that vault is now (`refuse_protected_overlap`, with its bounded search)."""
        inspection = self._inspect(workspace_id, trusting=policy == "ordinary")
        _refuse_transition(inspection.policy, policy)
        if not inspection.root_available:
            raise WorkspaceError("root_unavailable")
        if inspection_digest is not None and inspection_digest != inspection.digest:
            raise WorkspaceError("stale_inspection")
        if policy == "ordinary":
            current = self.current_root(self.get(workspace_id, kind=None))
            if current is None:
                raise WorkspaceError("root_unavailable")
            self.refuse_protected_overlap(
                current.key,
                physical_id=current.physical_id,
                search=Path(current.display),
                skip=workspace_id,
            )
            _refuse_unacknowledged(inspection, acknowledged)
        result: dict[str, WorkspaceRow] = {}

        def changed(current: WorkspaceRow | None, rows: list[WorkspaceRow]) -> WorkspaceRow | None:
            if current is None:
                raise WorkspaceError("unknown_workspace")
            if current["policy"] == "protected":
                raise WorkspaceError("protected_root")
            if current["policy_revision"] != expected_policy_revision:
                raise WorkspaceError(
                    "stale_revision", current_policy_revision=current["policy_revision"]
                )
            row = _with_policy(current, policy, command_id)
            result["row"] = row
            return row

        self._update_workspace(workspace_id, changed)
        workspace = _to_workspace(result["row"])
        if workspace.kind == "code" and policy == "ordinary":
            # The Trust step: an earlier, untrusted registration probe can have found nothing
            # for a folder `_refuse_network_metadata` fails closed on — alternates, a
            # local include, a network-path config value. Re-probe trusted now that the row
            # is committed `ordinary`, so the stored common dir exists before the first
            # worktree or checkout lease reads it (`code/worktrees.py` `_lease`,
            # `OrdinaryMutationRoot.from_trusted_code_folder`).
            root = self.current_root(workspace)
            if root is not None:
                workspace = self._refresh_identity(workspace, root)
        return workspace

    def select(
        self,
        command_id: str,
        workspace_id: str | None,
        acknowledged: Sequence[str] = (),
        *,
        before_commit: Callable[[], None] | None = None,
    ) -> None:
        """Record the choice. Selection is idempotent, so `command_id` only names the intent.

        Only a vault is chosen: a project is `vault_required`, trusted or not. Choosing a
        vault the user opened is its trust step, as Trust is for a project: chats
        there load its settings, hooks, MCP servers, plugins and Git settings. Unless it is
        `ordinary` (acknowledged when it was made writable), it is chosen only when
        `acknowledged` names every item its inspection requires; the acknowledgement is not
        stored, so choosing it again asks again. A vault the app created and a row carried
        over from an earlier version (`migrated`) are chosen as before.

        A vault that is, lies under or holds another protected vault, wherever that vault is now,
        is not chosen (`refuse_protected_overlap`, with its bounded search): chats there could
        edit the protected vault's files.
        """
        physical_id = None
        if workspace_id is not None:
            row = self._store.get_workspace(workspace_id)
            if row is None:
                raise WorkspaceError("unknown_workspace")
            if row["kind"] != "vault":
                raise WorkspaceError("vault_required")
            physical_id = row["physical_id"]
            if row["source"] == "opened" and row["policy"] != "ordinary":
                inspection = self.inspect_policy(workspace_id)
                if not inspection.root_available:
                    raise WorkspaceError("root_unavailable")
                _refuse_unacknowledged(inspection, acknowledged)
            current = self.current_root(_to_workspace(row))
            if current is not None:
                self.refuse_protected_overlap(
                    current.key,
                    physical_id=current.physical_id,
                    search=Path(current.display),
                    skip=workspace_id,
                )
        if before_commit is not None:
            before_commit()
        if not self._store.select_workspace(workspace_id, physical_id):
            raise WorkspaceError("stale_revision")

    def selected_id(self) -> str | None:
        return next(
            (row["workspace_id"] for row in self._store.list_workspaces() if row["active"]), None
        )

    def resolve_active(self) -> ActiveWorkspace:
        """The launch's active workspace, resolved once; selecting another needs a restart."""
        if self._active is None:
            self._active = self._resolve_active()
        return self._active

    def _resolve_active(self) -> ActiveWorkspace:
        rows = self._store.list_workspaces()
        selected = next((row["workspace_id"] for row in rows if row["active"]), None)
        override = self._env.get("VIKI_VAULT")
        if override:
            workspace = self._environment_workspace(override, rows)
            if workspace is not None:
                return ActiveWorkspace(
                    workspace=workspace,
                    cwd=Path(workspace.root.display),
                    selected_id=selected,
                    selected_by="environment",
                    chat_only=False,
                )
        if selected is not None:
            row = next(row for row in rows if row["workspace_id"] == selected)
            workspace = _to_workspace(row)
            # A code selection an earlier version stored launches Chat only; it stays stored.
            if (
                row["kind"] == "vault"
                and workspace.bootstrap != "pending"
                and self.current_root(workspace) is not None
            ):
                return ActiveWorkspace(
                    workspace=workspace,
                    cwd=Path(workspace.root.display),
                    selected_id=selected,
                    selected_by="registration",
                    chat_only=False,
                )
        scratch = scratch_workspace(self._data_dir)
        return ActiveWorkspace(
            workspace=scratch,
            cwd=Path(scratch.root.display),
            selected_id=selected,
            selected_by="builtin",
            chat_only=True,
        )

    def _environment_workspace(self, override: str, rows: list[WorkspaceRow]) -> Workspace | None:
        """`VIKI_VAULT` runs criteria 1 and 3–5. A folder it names is never registered; one that is
        registered and moved is reattached, as opening it does."""
        try:
            root = canonical_root(override, deny=self.deny())
        except WorkspaceError as exc:
            logger.warning("VIKI_VAULT ignored: %s", exc.code)
            return None
        for row in rows:
            if row["physical_id"] == root.physical_id or row["canonical_key"] == root.key:
                if row["bootstrap"] == "pending":
                    logger.warning("VIKI_VAULT ignored: pending_bootstrap")
                    return None
                if row["physical_id"] != root.physical_id:
                    logger.warning("VIKI_VAULT ignored: %s", self._collision(row).code)
                    return None
                if row["kind"] == "code":
                    logger.warning("VIKI_VAULT ignored: code_root")
                    return None
                if row["canonical_key"] != root.key or row["display_root"] != root.display:
                    searched = self._search_verdict(root, rows, self.protected_places(rows), ())
                    try:
                        if searched is not None:
                            raise searched
                        row = self._reattach(row["workspace_id"], root)
                    except (WorkspaceError, StateError) as exc:  # an unfinished save freezes rows
                        logger.warning("VIKI_VAULT ignored: %s", exc.code)
                        return None
                return _to_workspace(row)
        identity = probe_identity(root, git_available=self._git_available())
        protected = [row for row in rows if row["policy"] == "protected"]
        try:
            self.refuse_protected_overlap(
                root.key,
                physical_id=root.physical_id,
                search=Path(root.display),
                places=self.protected_places(rows),
            )
        except WorkspaceError as exc:
            logger.warning("VIKI_VAULT ignored: %s", exc.code)
            return None
        policy: PolicyKind = "existing_readonly"
        inherits = None
        for row in protected:
            if _shares_identity(identity, row):
                policy, inherits = "protected", row["workspace_id"]
                break
        stamp = _now()
        return Workspace(
            workspace_id=str(
                uuid.uuid5(uuid.NAMESPACE_URL, f"{_ID_NAMESPACE}:environment:{root.key}")
            ),
            kind="vault",
            root=root,
            name=Path(root.display).name or root.display,
            policy=policy,
            policy_revision=1,
            revision=1,
            source="environment",
            layout="unknown",
            portable_id=None,
            identity=RootIdentity(
                git_root_oids=identity.git_root_oids,
                git_common_dir=identity.git_common_dir,
                instruction_hashes=identity.instruction_hashes,
                established=identity.established,
                inherits_from=inherits,
                probed_at=identity.probed_at,
            ),
            face_dir=None,
            bootstrap="none",
            persistent=False,
            created_at=stamp,
            updated_at=stamp,
        )
