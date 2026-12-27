"""App MCP servers: the closed schema of a profile's `tools.mcp_configuration`, the
generated `--mcp-config` file and its sweep.

A profile document may name at most eight stdio or http servers, and nothing else: the schema
refuses an environment, headers, variable expansion and secret-shaped text (as
`diagnostics._looks_secret` defines it). This module never logs a server name, a path or a
definition.
"""

from __future__ import annotations

import contextlib
import errno
import hashlib
import itertools
import json
import logging
import os
import re
import shlex
import stat
import threading
import unicodedata
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import cast
from urllib.parse import urlsplit

from viki_agent import osfs, protection
from viki_agent.api_json import unique_object
from viki_agent.app.diagnostics import _looks_secret, is_credential_key

logger = logging.getLogger(__name__)

SERVER_PREFIX = "viki_"
MAX_SERVERS = 8
MAX_ARGS = 32
MAX_TEXT_BYTES = 1024
MAX_URL_BYTES = 2048
MAX_IMPORT_BYTES = 64 << 10
# A line is at most 32 arguments of `MAX_TEXT_BYTES`; the cap bounds the shell-style split.
MAX_LINE_BYTES = 16 << 10
MAX_TOKENS = 4 * MAX_ARGS
MAX_SWEEP_ENTRIES = 1024

_ROOT = "tools.mcp_configuration"
_SERVERS_PATH = f"{_ROOT}.servers"
_NAME_MAX = 26
_KEY_FLAGS = frozenset({"-e", "--env", "-H", "--header", "--client-id", "--client-secret"})
# Credential words a flag or `NAME=` token may end on beyond `diagnostics.is_credential_key`. The
# word must follow a separator, so `--token-file` and `--public-key-path` stay accepted.
_MORE_CREDENTIAL_RE = re.compile(
    r"(?:^|[._-])(?:auth|bearer|credentials?|key|pat|passphrase|secret|token|password|passwd)$",
    re.IGNORECASE,
)
# A command of this shape sets an environment value, which no server may carry.
_ASSIGNMENT_RE = re.compile(r"[A-Za-z_][A-Za-z0-9_]*=")
_OFF_SWITCH_PREFIXES = ("no-", "skip-", "disable-", "without-")
_SCOPES = frozenset({"local", "user", "project"})
_SKIPPED_LABELS = frozenset({"www", "mcp", "api"})
# A command starts like a program or a path, never like punctuation, a flag or a comment.
_COMMAND_START_RE = re.compile(r"[A-Za-z0-9_./\\~]")
_CONFIG_KEYS = ("servers",)
_SERVER_KEYS = ("name", "transport", "command", "args", "url", "note")
_TRANSPORTS = ("stdio", "http")
# At most 26 characters, so the live name `viki_<name>` stays below the 32-character run that
# `_looks_secret` refuses.
_NAME_RE = re.compile(r"[a-z][a-z0-9_-]{0,25}")
# `${` would be expanded by the CLI from its environment; control characters (C0, DEL and C1)
# could split or hide a value in the generated file, the preview or the editor.
_FORBIDDEN_RE = re.compile(r"\$\{|[\x00-\x1f\x7f-\x9f]")
_LOCAL_HOSTS = frozenset({"127.0.0.1", "localhost", "::1"})
_GENERATED_NAME_RE = re.compile(r"[0-9a-f]{64}\.json")
# One process writes the folder (the app is single-instance); the lock keeps a start from
# reading a file another start is still writing.
_WRITE_LOCK = threading.Lock()


class McpConfigError(Exception):
    """A value outside the schema: `code` is the reason, `field` the dotted path to it."""

    def __init__(self, code: str, field: str) -> None:
        super().__init__(f"{code} at {field}")
        self.code = code
        self.field = field


def parse_source(text: object, taken: object, name: object = None) -> dict[str, object]:
    """Turn one pasted field into a checked profile configuration of the servers to add, without
    I/O. `taken` lists the names the profile already has and `name` optionally overrides the name
    of a single server.

    Four forms are recognised: one URL, a `claude mcp add` line, a bare command line, and a JSON
    `mcpServers` or `servers` block. Whatever else arrives is refused, and no error carries any
    part of the text: a code and a field path only. An environment, a header or secret-shaped
    text is `needs_key` (keys stay in Claude Code), `sse` is `sse_unsupported`, and anything
    unfamiliar is `unrecognized`. `name` renames a single-server form and is ignored for JSON,
    which names its own entries.
    """
    if (
        not isinstance(text, str)
        or not isinstance(taken, list)
        or not all(isinstance(item, str) for item in taken)
        or not (name is None or isinstance(name, str))
    ):
        raise McpConfigError("invalid_type", _ROOT)
    try:
        size = len(text.encode("utf-8"))
    except UnicodeEncodeError:
        raise McpConfigError("forbidden_text", _ROOT) from None
    if not 1 <= size <= MAX_IMPORT_BYTES:
        raise McpConfigError("invalid_length", _ROOT)
    if len(taken) > MAX_SERVERS:
        raise McpConfigError("invalid_count", _ROOT)
    if name is not None and not _NAME_RE.fullmatch(name):
        raise McpConfigError("invalid_name", f"{_SERVERS_PATH}[0].name")
    body = text.strip()
    if not body:
        raise McpConfigError("invalid_length", _ROOT)
    # Before any parsing, so a secret never decides which form the text is.
    if "${" in body or _looks_secret(body):
        raise McpConfigError("needs_key", _ROOT)
    servers = _json_servers(body) if body.startswith("{") else [_single_server(body, taken, name)]
    if len(taken) + len(servers) > MAX_SERVERS:
        raise McpConfigError("invalid_count", _SERVERS_PATH)
    for index, server in enumerate(servers):
        if server["name"] in taken:
            raise McpConfigError("duplicate_name", f"{_SERVERS_PATH}[{index}].name")
    result: dict[str, object] = {"servers": servers}
    check_configuration(result)
    return result


def _json_servers(body: str) -> list[dict[str, object]]:
    try:
        value = json.loads(body, object_pairs_hook=unique_object)
    except ValueError, RecursionError:
        raise McpConfigError("invalid_json", _ROOT) from None
    config = _object(value, _ROOT)
    if set(config) == {"mcpServers"}:
        raw_servers = config["mcpServers"]
    elif set(config) == {"servers"}:
        raw_servers = config["servers"]
    else:
        raise McpConfigError("unknown_key", _ROOT)
    entries = _object(raw_servers, _ROOT)
    if not 1 <= len(entries) <= MAX_SERVERS:
        raise McpConfigError("invalid_count", _SERVERS_PATH)
    objects = [
        (name, _object(raw, f"{_SERVERS_PATH}[{i}]"))
        for i, (name, raw) in enumerate(entries.items())
    ]
    # Dropping an environment or a header would change what the server runs, so the whole block
    # is refused; the key and SSE reasons come before any other, whatever entry holds them.
    if any(
        "env" in entry
        or "headers" in entry
        or _sets_environment(entry.get("command"))
        or _has_key_arg(entry.get("args"))
        for _, entry in objects
    ):
        raise McpConfigError("needs_key", _ROOT)
    if any(entry.get("type") == "sse" for _, entry in objects):
        raise McpConfigError("sse_unsupported", _ROOT)
    servers: list[dict[str, object]] = []
    for index, (name, entry) in enumerate(objects):
        if set(entry) - {"type", "command", "args", "url"}:
            # Do not echo an unknown key: source JSON can contain credentials as keys too.
            raise McpConfigError("unsupported_import", f"{_SERVERS_PATH}[{index}]")
        servers.append(
            {
                "name": name,
                "transport": entry.get("type", "http" if "url" in entry else "stdio"),
                "command": entry.get("command"),
                "args": entry.get("args", []),
                "url": entry.get("url"),
                "note": None,
            }
        )
    return servers


def _single_server(body: str, taken: list[str], name: str | None) -> dict[str, object]:
    """The URL, `claude mcp add` or bare command form. The name comes from `name`, else the
    line's own, else a free one derived from the host or the package."""
    if "\n" in body or "\r" in body or len(body.encode("utf-8")) > MAX_LINE_BYTES:
        raise McpConfigError("unrecognized", _ROOT)
    fixed: str | None = None
    if len(body.split()) == 1 and _is_url(body):
        server = _entry(url=body)
        suggested = _host_name(body)
    else:
        tokens = _tokens(body)
        if tokens[0] == "claude":
            fixed, server = _claude_add(tokens)
            suggested = fixed
        else:
            server = _command_entry(tokens)
            suggested = _package_name(tokens[0], tokens[1:])
    chosen = name or fixed
    if chosen is None:
        chosen = _free_name(suggested, taken)
    server["name"] = chosen
    return server


def _entry(
    *, url: str | None = None, command: str | None = None, args: list[str] | None = None
) -> dict[str, object]:
    return {
        "name": "",
        "transport": "http" if url is not None else "stdio",
        "command": command,
        "args": args or [],
        "url": url,
        "note": None,
    }


def _is_url(token: str) -> bool:
    return token.lower().startswith(("http://", "https://"))


def _tokens(line: str) -> list[str]:
    """Split one line like a POSIX shell without backslash escapes (so a Windows path survives).
    An unclosed quote, too many tokens or no token is `unrecognized`."""
    lex = shlex.shlex(line, posix=True)
    lex.whitespace_split = True
    lex.escape = ""
    lex.commenters = ""
    tokens: list[str] = []
    try:
        for token in lex:
            if len(tokens) == MAX_TOKENS:
                raise McpConfigError("unrecognized", _ROOT)
            tokens.append(token)
    except ValueError:
        raise McpConfigError("unrecognized", _ROOT) from None
    if not tokens:
        raise McpConfigError("unrecognized", _ROOT)
    return tokens


def _command_entry(tokens: list[str]) -> dict[str, object]:
    command, args = tokens[0], tokens[1:]
    if not _COMMAND_START_RE.match(command) or "://" in command:
        raise McpConfigError("unrecognized", _ROOT)
    if _sets_environment(command) or any(_is_key_token(arg) for arg in args):
        raise McpConfigError("needs_key", _ROOT)
    return _entry(command=command, args=args)


def _sets_environment(command: object) -> bool:
    return isinstance(command, str) and _ASSIGNMENT_RE.match(command) is not None


def _has_key_arg(args: object) -> bool:
    """Whether a JSON entry's `args` list holds a token `_is_key_token` refuses."""
    return isinstance(args, list) and any(
        isinstance(arg, str) and _is_key_token(arg) for arg in cast(list[object], args)
    )


def _is_key_token(token: str) -> bool:
    """A token that passes a key, wherever it stands: `-e`, `--env`, `-H`, `--header`,
    `--client-id` or `--client-secret` (also as `--flag=value` or `--flag:value`); an attached
    `-eKEY=value` or `-H"X: y"`; a flag whose name is or ends in a credential word
    (`--api-key`, `--secret-key`, `--pat`, `--access_token`, `--auth`, alone or joined to its
    value); a `NAME=value` whose NAME is (`API_KEY=...`); or a URL with a query or userinfo."""
    if _is_url(token):
        return _url_carries_credentials(token)
    if not token.startswith("-"):
        name = token.partition("=")[0] if "=" in token else ""
        return bool(name) and _credential_name(name)
    # `:` joins a flag to its value like `=` does (`--token:abc`).
    head = re.split(r"[=:]", token, maxsplit=1)[0]
    if head in _KEY_FLAGS:
        return True
    if not token.startswith("--"):
        if token.startswith("-e"):
            return True
        # The attached header form needs a colon after its name: `-HName:value`, not `-Hostname`.
        if token.startswith("-H") and ":" in token:
            return True
    name = head.lstrip("-")
    # `--no-auth` and its kin switch a feature off; they carry no value to hide.
    if name.lower().replace("_", "-").startswith(_OFF_SWITCH_PREFIXES):
        return False
    return bool(name) and _credential_name(name)


def _credential_name(name: str) -> bool:
    return is_credential_key(name) or bool(_MORE_CREDENTIAL_RE.search(name))


def _url_carries_credentials(url: str) -> bool:
    """Whether a URL argument has a query or userinfo, the shapes `_check_url` refuses for a
    server's own URL. A malformed one counts too: it could hide either."""
    try:
        netloc = urlsplit(url).netloc
    except ValueError:
        return True
    return "?" in url or "@" in netloc


def _claude_add(tokens: list[str]) -> tuple[str, dict[str, object]]:
    if tokens[1:3] != ["mcp", "add"]:
        raise McpConfigError("unrecognized", _ROOT)
    rest = tokens[3:]
    command: list[str] | None = None
    if "--" in rest:
        split = rest.index("--")
        rest, command = rest[:split], rest[split + 1 :]
    if any(_is_key_token(token) for token in rest):
        raise McpConfigError("needs_key", _ROOT)
    transport: str | None = None
    positional: list[str] = []
    pending: str | None = None
    for token in rest:
        if pending is not None:
            value, flag, pending = token, pending, None
        elif token in {"-t", "--transport", "-s", "--scope"}:
            pending = token
            continue
        elif token.startswith(("--transport=", "--scope=")):
            flag, _, value = token.partition("=")
        elif token.startswith("-"):
            raise McpConfigError("unrecognized", _ROOT)
        else:
            positional.append(token)
            continue
        if flag in {"-t", "--transport"}:
            transport = value
        elif value not in _SCOPES:  # the scope is checked, then ignored
            raise McpConfigError("unrecognized", _ROOT)
    if pending is not None:
        raise McpConfigError("unrecognized", _ROOT)
    if transport == "sse":
        raise McpConfigError("sse_unsupported", _ROOT)
    if transport not in {None, "http", "stdio"}:
        raise McpConfigError("unrecognized", _ROOT)
    if command is not None:
        if len(positional) != 1 or transport == "http" or not command:
            raise McpConfigError("unrecognized", _ROOT)
        return positional[0], _command_entry(command)
    if len(positional) != 2 or transport == "stdio" or not _is_url(positional[1]):
        raise McpConfigError("unrecognized", _ROOT)
    return positional[0], _entry(url=positional[1])


def _host_name(url: str) -> str:
    try:
        host = urlsplit(url).hostname or ""
    except ValueError:
        raise McpConfigError("invalid_url", f"{_SERVERS_PATH}[0].url") from None
    labels = host.split(".")
    while labels and labels[0] in _SKIPPED_LABELS:
        labels.pop(0)
    return _fit_name(labels[0] if labels else "")


def _package_name(command: str, args: list[str]) -> str:
    """The first argument that is not a flag names the package: its last path segment, without a
    version, a file extension or `server-`/`mcp-` affixes. With none, the command's base name."""
    package = next((arg for arg in args if arg and not arg.startswith("-")), None)
    base = re.split(r"[\\/]", package or command)[-1].lower()
    if package is not None:
        base = base.split("@")[0] or base
    if "." in base[1:]:
        base = base[: base.rindex(".")]
    return _fit_name(_strip_affixes(base) if package is not None else base)


def _strip_affixes(base: str) -> str:
    changed = True
    while changed:
        changed = False
        for affix in ("server-", "mcp-"):
            if base.startswith(affix) and len(base) > len(affix):
                base, changed = base[len(affix) :], True
        for affix in ("-server", "-mcp"):
            if base.endswith(affix) and len(base) > len(affix):
                base, changed = base[: -len(affix)], True
    return base


def _fit_name(raw: str) -> str:
    """Fit `raw` to `_NAME_RE`: lowercase, other characters to `-`, a leading letter, at most 26
    characters."""
    cleaned = re.sub(r"[^a-z0-9_-]+", "-", raw[:256].lower())
    cleaned = re.sub(r"^[^a-z]+", "", cleaned)[:_NAME_MAX].rstrip("-_")
    return cleaned or "server"


def _free_name(base: str, taken: list[str]) -> str:
    """`base`, else `base-2`, `base-3`... the first not in `taken`, still within `_NAME_RE`."""
    candidate, number = base, 2
    while candidate in taken:
        suffix = f"-{number}"
        candidate, number = base[: _NAME_MAX - len(suffix)] + suffix, number + 1
    return candidate


def check_configuration(value: object) -> None:
    """Raise `McpConfigError` unless `value` is a conforming `tools.mcp_configuration`. Any
    Mapping reads as an object and any list or tuple as an array, so a frozen document checks
    the same as its plain form."""
    config = _object(value, _ROOT)
    _require_keys(config, _CONFIG_KEYS, _ROOT)
    path = f"{_ROOT}.servers"
    servers = _array(config["servers"], path)
    if not 1 <= len(servers) <= MAX_SERVERS:
        raise McpConfigError("invalid_count", path)
    names: set[str] = set()
    for index, server in enumerate(servers):
        _check_server(server, f"{path}[{index}]", names)


def canonical_servers(value: object) -> tuple[bytes, ...]:
    """The whole server object's canonical JSON bytes, in document order. The bytes identify
    one server for revocation: any change to its name, transport, command, args, url or note
    gives different bytes. Raises `McpConfigError` first, as `check_configuration`."""
    check_configuration(value)
    config = _object(value, _ROOT)
    servers = _array(config["servers"], f"{_ROOT}.servers")
    canonical: list[bytes] = []
    for raw in servers:
        server = _object(raw, _ROOT)
        whole = {key: server[key] for key in _SERVER_KEYS}
        whole["args"] = list(_array(server["args"], _ROOT))
        canonical.append(_canonical_bytes(whole))
    return tuple(canonical)


def config_bytes(value: object) -> bytes:
    """The generated `--mcp-config` file's bytes: `{"mcpServers": {"viki_<name>": ...}}`, `note`
    absent. Raises `McpConfigError` first, as `check_configuration`."""
    check_configuration(value)
    config = _object(value, _ROOT)
    servers = _array(config["servers"], f"{_ROOT}.servers")
    mcp_servers: dict[str, object] = {}
    for server in servers:
        obj = _object(server, _ROOT)
        mcp_servers[f"{SERVER_PREFIX}{obj['name']}"] = _render_server(obj)
    return _canonical_bytes({"mcpServers": mcp_servers})


def config_path(directory: Path, data: bytes) -> Path:
    """The file's content-addressed name, so equal configurations share one file."""
    return directory.absolute() / f"{hashlib.sha256(data).hexdigest()}.json"


def write_config(directory: Path, data: bytes) -> Path:
    """Write `data` once to its private content-addressed file and return the absolute path.

    An existing file must be private, regular, single-link and hold exactly `data` (a start
    racing another, or an earlier write). Other bytes raise OSError(EEXIST) without a path in
    the message. A write that fails removes the file it created. ProtectionError and OSError
    propagate.
    """
    path = config_path(directory, data)
    with _WRITE_LOCK:
        protection.create_private_directory(path.parent)  # False when it already exists
        protection.require_private_directory(path.parent)  # refuses a link, junction or other owner
        try:
            target = osfs.open_new_private(path)
        except FileExistsError:
            pass  # the comparison below decides
        else:
            try:
                with target:
                    target.write(data)
                    target.flush()
                    os.fsync(target.fileno())
                osfs.fsync_dir(path.parent)
            except BaseException:
                with contextlib.suppress(OSError):
                    os.unlink(path)  # a partial file would refuse every later start
                raise
        protection.require_private_file(path)
        checked = os.lstat(path)
        if (
            not stat.S_ISREG(checked.st_mode)
            or checked.st_nlink != 1
            or getattr(checked, "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT
        ):
            raise OSError(errno.EINVAL, "refusing an aliased generated config file")

        def check_opened(fd: int) -> None:
            opened = os.fstat(fd)
            if (
                not stat.S_ISREG(opened.st_mode)
                or opened.st_nlink != 1
                or not os.path.samestat(checked, opened)
            ):
                raise OSError(errno.EINVAL, "generated config file changed before read")

        if (
            osfs.read_regular(path, len(data) + 1, follow_symlinks=False, pre_read=check_opened)
            != data
        ):
            raise OSError(errno.EEXIST, "mcp config file holds other bytes")
    return path


def sweep_mcp_directory(directory: Path) -> None:
    """Delete the generated files an earlier launch left: regular, single-link files with a
    generated name, among at most `MAX_SWEEP_ENTRIES` entries. A folder that is not private, or
    whose parent is not (a link, a junction, another owner), is left whole. Logs an errno name
    only; never raises."""
    try:
        if not os.path.lexists(directory):
            return
        try:
            # The parent too: whoever can rename in it could swap the folder after its check.
            protection.require_private_directory(directory.parent)
            protection.require_private_directory(directory)
        except protection.ProtectionError:
            logger.warning("mcp config folder is not private; nothing swept")
            return
        with os.scandir(directory) as entries:
            names = [entry.name for entry in itertools.islice(entries, MAX_SWEEP_ENTRIES)]
    except OSError as exc:
        _log_os_error(exc)
        return
    for name in names:
        if not _GENERATED_NAME_RE.fullmatch(name):
            continue
        path = directory / name
        try:
            # os.lstat, not DirEntry.stat: on Windows the entry's st_nlink is always zero.
            info = os.lstat(path)
            if stat.S_ISREG(info.st_mode) and info.st_nlink == 1:
                os.unlink(path)
        except OSError as exc:
            _log_os_error(exc)


def _log_os_error(exc: OSError) -> None:
    logger.warning("mcp config sweep failed: %s", errno.errorcode.get(exc.errno or 0, "unknown"))


def _render_server(server: Mapping[object, object]) -> dict[str, object]:
    if server["transport"] == "stdio":
        return {"command": server["command"], "args": server["args"]}
    return {"type": "http", "url": server["url"]}


def _canonical_bytes(value: object) -> bytes:
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=True).encode(
        "ascii"
    )


def _check_server(value: object, path: str, names: set[str]) -> None:
    server = _object(value, path)
    _require_keys(server, _SERVER_KEYS, path)

    name = server["name"]
    if not isinstance(name, str):
        raise McpConfigError("invalid_type", f"{path}.name")
    if not _NAME_RE.fullmatch(name):
        raise McpConfigError("invalid_name", f"{path}.name")
    _screen(name, f"{path}.name")
    if name in names:
        raise McpConfigError("duplicate_name", f"{path}.name")
    names.add(name)

    transport = server["transport"]
    if not isinstance(transport, str):
        raise McpConfigError("invalid_type", f"{path}.transport")
    if transport not in _TRANSPORTS:
        raise McpConfigError("invalid_transport", f"{path}.transport")

    command, url = server["command"], server["url"]
    if command is not None:
        _text(command, f"{path}.command", 1, MAX_TEXT_BYTES)
    if url is not None:
        url = _text(url, f"{path}.url", 0, MAX_URL_BYTES)
    if server["note"] is not None:
        _text(server["note"], f"{path}.note", 0, MAX_TEXT_BYTES)
    args = _array(server["args"], f"{path}.args")
    if len(args) > MAX_ARGS:
        raise McpConfigError("invalid_count", f"{path}.args")
    for index, arg in enumerate(args):
        _text(arg, f"{path}.args[{index}]", 0, MAX_TEXT_BYTES)

    if transport == "stdio":
        if command is None:
            raise McpConfigError("invalid_combination", f"{path}.command")
        if url is not None:
            raise McpConfigError("invalid_combination", f"{path}.url")
        return
    if url is None:
        raise McpConfigError("invalid_combination", f"{path}.url")
    if command is not None:
        raise McpConfigError("invalid_combination", f"{path}.command")
    if args:
        raise McpConfigError("invalid_combination", f"{path}.args")
    _check_url(url, f"{path}.url")


def _check_url(url: str, path: str) -> None:
    """https to any host, or http only to this machine; never userinfo, a query or a fragment."""
    if "?" in url or "#" in url:
        raise McpConfigError("invalid_url", path)
    try:
        parts = urlsplit(url)
        _ = parts.port  # raises ValueError for a malformed or out-of-range port
    except ValueError as exc:
        raise McpConfigError("invalid_url", path) from exc
    host = parts.hostname
    allowed = (parts.scheme == "https" and bool(host)) or (
        parts.scheme == "http" and host in _LOCAL_HOSTS
    )
    if not allowed or "@" in parts.netloc:
        raise McpConfigError("invalid_url", path)


def _text(value: object, path: str, min_bytes: int, max_bytes: int) -> str:
    if not isinstance(value, str):
        raise McpConfigError("invalid_type", path)
    try:
        size = len(value.encode("utf-8"))
    except UnicodeEncodeError as exc:  # a lone surrogate has no UTF-8 form
        raise McpConfigError("forbidden_text", path) from exc
    if not min_bytes <= size <= max_bytes:
        raise McpConfigError("invalid_length", path)
    _screen(value, path)
    return value


def _screen(text: str, path: str) -> None:
    # A format character (Cf: a bidi override or isolate, a zero-width space) would make a saved
    # row show a different command from the one that runs.
    if _FORBIDDEN_RE.search(text) or any(unicodedata.category(ch) == "Cf" for ch in text):
        raise McpConfigError("forbidden_text", path)
    if _looks_secret(text):
        raise McpConfigError("secret_value", path)


def _object(value: object, path: str) -> Mapping[object, object]:
    if not isinstance(value, Mapping):
        raise McpConfigError("invalid_type", path)
    return value


def _array(value: object, path: str) -> Sequence[object]:
    if not isinstance(value, (list, tuple)):
        raise McpConfigError("invalid_type", path)
    return value


def _require_keys(container: Mapping[object, object], keys: tuple[str, ...], path: str) -> None:
    for key in keys:
        if key not in container:
            raise McpConfigError("missing_key", f"{path}.{key}")
    for key in container:
        if key not in keys:
            raise McpConfigError("unknown_key", f"{path}.{key}")
