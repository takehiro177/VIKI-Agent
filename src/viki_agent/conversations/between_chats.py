"""Received messages between Claude Code sessions, parsed from the listed chats' own transcripts.

A session that sends another one a message leaves no useful record of it in the sender's own
transcript; the record lives in the RECEIVING session's transcript instead, wrapped in a
`<cross-session-message>` element that one of three shapes carries it as: a `queue-operation`
"enqueue" entry's `content`, an `attachment` "queued_command" entry's `prompt`, or an `isMeta`
user turn's injected text. All three are untrusted — another process wrote them — so parsing
fails closed: an entry that is not one of these three shapes, or whose tag does not parse exactly
as described below, contributes nothing rather than a best guess.

A message that the user sent from another chat with one click (`chat_messages`) stands in the same
places without that element, or as a plain user turn: the app's own tail names the chat it came
from, and nothing says which session that is.

`received_messages` extracts every such message from one transcript's raw bytes.
`between_chats` reads the vault's listed chats (bounded) and turns what it finds into the wire
shape: `at`, `from_name`, `from_session_id` (resolved only against the running-sessions registry
and the listing itself, never against a path), `to_session_id`, `text`.
"""

from __future__ import annotations

import heapq
import json
import re
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any, TypedDict

from viki_agent.catalog import _UUID_RE, Catalog, _iter_lines, _stat_for_read, _tail_window
from viki_agent.conversations import chat_messages
from viki_agent.drivers.roster import PROVIDERS
from viki_agent.session import _registry

# Bounds: the newest listed, non-other sessions scanned, the newest whole lines read from each
# (one open-read-close per file), and the newest messages returned across all of them.
SCAN_SESSIONS = 30
SCAN_BYTES = 8 * 1024 * 1024
MAX_MESSAGES = 20
TEXT_CHARS = 200
NAME_CHARS = 64
# The open tag's match window: far more than any real tag (from, from-name and
# optionally hop-chain, from-mode, timestamp) ever needs, so an unterminated attribute run only
# ever costs a bounded scan rather than the whole (up to SCAN_BYTES) carrier.
OPEN_TAG_MAX_CHARS = 4096

_MARKER = b"<cross-session-message"
_SENT_MARKER = chat_messages.MARKER.strip().encode()
_AGENT_NAMES: dict[str, str] = {record.id: record.name for record in PROVIDERS}
_ENQUEUE_PREFIX = "Another Claude session sent a message:"
_CLOSE_TAG = "</cross-session-message>"
# The element's opening tag: space-separated `name="value"` attributes (names lowercase and
# hyphens, values anything but a quote), only trailing whitespace before `>` is free. Anything
# else at the start of the carrier — a different tag, stray text, no tag at all — is not a match.
# The repeat is possessive (no backtracking back into already-matched attributes) and ASCII-only;
# the `.match()` call below also bounds the scan to OPEN_TAG_MAX_CHARS.
_OPEN_TAG_RE = re.compile(r'^<cross-session-message((?: [a-z][a-z-]*="[^"]*")*+)\s*>', re.ASCII)
_ATTR_RE = re.compile(r' ([a-z][a-z-]*)="([^"]*)"', re.ASCII)
_TIMESTAMP_RE = re.compile(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,6})?Z", re.ASCII)


@dataclass(frozen=True, kw_only=True)
class Received:
    at: str  # the first carrier's own time, or its entry's, verbatim
    from_address: str  # the raw `from` attribute: a "uds:" address, or any other string
    from_name: str  # the `from-name` attribute, clipped
    text: str  # the first non-blank body line, clipped


class _Message(TypedDict):
    at: str
    from_name: str
    from_session_id: str | None
    to_session_id: str
    text: str


# Each scanned transcript's newest messages by (size, mtime_ns): an unchanged tail is not re-read.
_TAILS: dict[Path, tuple[int, int, tuple[Received, ...]]] = {}


def _utf16_len(s: str) -> int:
    """The length the client's JS `.length` sees: UTF-16 code units, not code points."""
    return len(s.encode("utf-16-le", "surrogatepass")) // 2


def _clip16(text: str, limit: int) -> str:
    """Like catalog's `_clip`, but in UTF-16 units: the wire is JSON with `ensure_ascii=True`
    and the client counts `.length`, not code points. Whitespace runs collapsed to one space,
    exactly as `_clip` does; within `limit` returned as-is, else cut at a code-point boundary —
    Python strings are sequences of code points, so slicing here never splits a surrogate pair —
    so the kept part plus "…" stays within `limit`."""
    collapsed = " ".join(text.split())
    if _utf16_len(collapsed) <= limit:
        return collapsed
    budget = limit - 1  # "…" costs one UTF-16 unit
    used = 0
    kept = 0
    for ch in collapsed:
        cost = 2 if ord(ch) > 0xFFFF else 1
        if used + cost > budget:
            break
        used += cost
        kept += 1
    return collapsed[:kept] + "…"


def _carrier_of(entry: dict[str, Any]) -> str | None:
    """The string that might start with a `<cross-session-message>` element, from whichever of
    the three shapes a received message is carried as, else None for anything else — including
    the tag merely quoted in a tool result, assistant text or plain user turn, none of which
    match one of these three shapes."""
    etype = entry.get("type")
    if etype == "queue-operation" and entry.get("operation") == "enqueue":
        content = entry.get("content")
        return content if isinstance(content, str) else None
    if etype == "attachment":
        attachment = entry.get("attachment")
        if isinstance(attachment, dict) and attachment.get("type") == "queued_command":
            prompt = attachment.get("prompt")
            return prompt if isinstance(prompt, str) else None
        return None
    if etype == "user" and entry.get("isMeta") is True:
        message = entry.get("message")
        content = message.get("content") if isinstance(message, dict) else None
        if isinstance(content, str) and content.startswith(_ENQUEUE_PREFIX):
            return content[len(_ENQUEUE_PREFIX) :].lstrip()
    return None


def _sent_from_chat(entry: dict[str, Any]) -> tuple[Received, str] | None:
    """The message in `entry` that the user sent from another chat, as it is listed and whole;
    None for any other entry."""
    text = _carrier_of(entry)
    if text is None and entry.get("type") == "user" and not entry.get("isSidechain"):
        message = entry.get("message")
        content = message.get("content") if isinstance(message, dict) else None
        if isinstance(content, list) and len(content) == 1 and isinstance(content[0], dict):
            content = content[0].get("text")
        text = content if isinstance(content, str) else None
    body, sender = chat_messages.split(text or "")
    at = entry.get("timestamp")
    if sender is None or not isinstance(at, str) or not _TIMESTAMP_RE.fullmatch(at):
        return None
    name = _AGENT_NAMES[sender.agent]
    first_line = next((line for line in body.split("\n") if line.strip()), "")
    listed = Received(
        at=at,
        from_address=name,  # no address: it names no session
        from_name=_clip16(sender.title, NAME_CHARS) or name,
        text=_clip16(first_line, TEXT_CHARS),
    )
    return listed, body


def received_messages(raw: bytes) -> list[Received]:
    """Every `<cross-session-message>` element `raw` (one transcript's bytes, or a tail window of
    one) carries through a recognised carrier, deduped by sender and body within these bytes (one
    message's carriers differ in `hop-chain`) — the first carrier to record one wins. Its `at` is
    the element's `timestamp`, else the transcript entry's own.

    Fails closed line by line: a line that does not hold the marker, is not one of the three
    carrier shapes, or whose tag does not parse exactly as the module docstring describes
    (a duplicate attribute, an empty or missing `from`/`from-name`, no closing tag, or a time
    that does not fullmatch the ISO 8601 shape), contributes nothing."""
    out: list[Received] = []
    seen: set[tuple[str, str, str, str]] = set()
    for line in _iter_lines(raw):
        sent = _SENT_MARKER in line
        if not sent and _MARKER not in line:
            continue
        try:
            entry = json.loads(line.decode("utf-8", errors="replace"))
        except ValueError, RecursionError:
            continue
        if not isinstance(entry, dict):
            continue
        if sent and (found := _sent_from_chat(entry)) is not None:
            one, body = found
            key = (one.from_address, one.from_name, "", body)
            if key not in seen:
                seen.add(key)
                out.append(one)
            continue
        carrier = _carrier_of(entry)
        if carrier is None:
            continue
        match = _OPEN_TAG_RE.match(carrier, 0, OPEN_TAG_MAX_CHARS)
        if match is None:
            continue
        attrs: dict[str, str] = {}
        duplicate = False
        for name, value in _ATTR_RE.findall(match.group(1)):
            if name in attrs:
                duplicate = True
                break
            attrs[name] = value
        if duplicate:
            continue
        from_address, from_name = attrs.get("from", ""), attrs.get("from-name", "")
        if not from_address or not from_name:
            continue
        clipped_name = _clip16(from_name, NAME_CHARS)
        if not clipped_name:
            continue
        close_at = carrier.find(_CLOSE_TAG, match.end())
        if close_at == -1:
            continue
        own_time = attrs.get("timestamp", "")
        at = own_time or entry.get("timestamp")
        if not isinstance(at, str) or not _TIMESTAMP_RE.fullmatch(at):
            continue
        body = carrier[match.end() : close_at]
        key = (from_address, from_name, own_time, body)
        if key in seen:
            continue
        seen.add(key)
        first_line = next((ln for ln in body.split("\n") if ln.strip()), "")
        out.append(
            Received(
                at=at,
                from_address=from_address,
                from_name=clipped_name,
                text=_clip16(first_line, TEXT_CHARS),
            )
        )
    return out


def _socket_map(*claude_homes: Path) -> dict[str, str]:
    """`{messagingSocketPath: sessionId}` for every registry entry, in every Claude home, with
    both as strings — the registry a `uds:` sender address is checked against."""
    socket_map: dict[str, str] = {}
    for entry in _registry(*claude_homes):
        socket, session_id = entry.get("messagingSocketPath"), entry.get("sessionId")
        if isinstance(socket, str) and isinstance(session_id, str):
            socket_map[socket] = session_id
    return socket_map


def _resolve_sender(
    from_address: str, socket_map: dict[str, str], listed_ids: set[str]
) -> str | None:
    """The sending session's id, only when `from_address` is a `uds:` socket this run's registry
    maps to a session that is itself listed and not `other`, and is a lowercase UUID — never a
    bare path, and never a session this run cannot otherwise show or the client would refuse."""
    if not from_address.startswith("uds:"):
        return None
    session_id = socket_map.get(from_address[len("uds:") :])
    if session_id is None or session_id not in listed_ids:
        return None
    return session_id if _UUID_RE.fullmatch(session_id) else None


def between_chats(catalog: Catalog, newest: Mapping[str, str] | None = None) -> dict[str, object]:
    """The newest messages the vault's listed chats received from other Claude Code sessions: at
    most MAX_MESSAGES, newest first, read from the newest SCAN_SESSIONS listed non-other
    sessions' newest SCAN_BYTES of whole lines. Messages are not deduped across sessions, so one
    message sent to several chats is one row per chat it reached. `newest` names, for a session
    that is an earlier part of a chat, the one that stands for the chat now.

    `partial` when the listing itself is not ready, or a scanned transcript could not be read; a
    transcript that simply vanished, or holds nothing of the shape sought, is not a failure."""
    global _TAILS
    newest = newest or {}
    listing = catalog.list_sessions()
    # Only a lowercase-UUID session id can ever pass the client's `to_session_id`/
    # `from_session_id` checks, so a listed row shaped otherwise is skipped outright.
    non_other = [
        row for row in listing.sessions if not row.other and _UUID_RE.fullmatch(row.session_id)
    ]
    listed_ids = {row.session_id for row in non_other}
    socket_map = _socket_map(*catalog.homes)

    partial = listing.state != "ready"
    messages: list[_Message] = []
    scanned = non_other[:SCAN_SESSIONS]
    paths = catalog.paths_for([row.session_id for row in scanned])
    tails = _TAILS
    fresh: dict[Path, tuple[int, int, tuple[Received, ...]]] = {}
    for row in scanned:
        path = paths.get(row.session_id)
        if path is None or not path.is_file():
            continue
        stat = _stat_for_read(path)
        if isinstance(stat, str):
            if stat == "unreadable":
                partial = True
            continue
        key = (stat.st_size, stat.st_mtime_ns)
        known = tails.get(path)
        if known is not None and known[:2] == key:
            tail = known[2]
        else:
            try:
                raw = _tail_window(path, stat.st_size, window=SCAN_BYTES)
            except FileNotFoundError:
                continue
            except OSError:
                partial = True
                continue
            # Keep only each tail's own newest MAX_MESSAGES before adding to the request's list:
            # the global cap below can never keep more than MAX_MESSAGES from any one tail anyway,
            # so this bounds the cost of a tail holding far more distinct elements than that.
            tail = (
                tuple(heapq.nlargest(MAX_MESSAGES, received_messages(raw), key=lambda r: r.at))
                if _MARKER in raw or _SENT_MARKER in raw
                else ()
            )
        fresh[path] = (*key, tail)
        for received in tail:
            sender = _resolve_sender(received.from_address, socket_map, listed_ids)
            messages.append(
                _Message(
                    at=received.at,
                    from_name=received.from_name,
                    from_session_id=newest.get(sender, sender) if sender else None,
                    to_session_id=newest.get(row.session_id, row.session_id),
                    text=received.text,
                )
            )

    _TAILS = fresh
    messages.sort(key=lambda m: m["at"], reverse=True)
    return {"messages": messages[:MAX_MESSAGES], "partial": partial}
