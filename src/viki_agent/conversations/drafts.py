"""Encrypted unsent editor buffers. Saving a draft never accepts or dispatches a command."""

from __future__ import annotations

import hashlib
import logging
import os
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, ClassVar

from viki_agent import protection
from viki_agent.conversations.turn_parts import ExcerptPart
from viki_agent.state import AppState
from viki_agent.storage import DraftRecord, SessionStore, StateError, draft_context
from viki_agent.turn_input import Attachment, TurnInput, TurnInputError, coerce
from viki_agent.workspaces import root_key

MAX_TEXT_BYTES = 1 << 20
MAX_CIPHERTEXT_BYTES = MAX_TEXT_BYTES + (64 << 10)
MAX_REVISION = (1 << 53) - 1
MAX_NONEMPTY_DRAFTS = 100
MAX_SCOPE_BYTES = 16 << 20
MAX_DRAFT_KEYS = 4096
MAX_PAGE_SIZE = 100

_MESSAGES = {
    "invalid_key": "Couldn't check the draft's save location.",
    "invalid_revision": "The draft's revision number isn't valid.",
    "invalid_text": "The draft has characters that can't be saved.",
    "invalid_attachment": "Check the attachment.",
    "invalid_page": "The draft list's paging isn't valid.",
    "too_large": "The draft is too large to save. Shorten the content, then save again.",
    "capacity": "The draft storage limit has been reached. Check your saved drafts.",
    "conflict": "The draft has been updated. Check the saved content.",
    "protection": (
        "Couldn't safely read or write the draft. Check the save location's access rights "
        "and " + protection.ACCOUNT_HINT + "."
    ),
    "corrupt": (
        "Couldn't read the draft's saved data. Keep the original file and check the recovery steps."
    ),
    "unsafe_path": "Couldn't check the draft's save location.",
    "unavailable": "Couldn't read or write the draft. Check the save location.",
}
# The key cap's answer once no empty row of a chat that never sent is left to free. Each chat
# that has sent keeps its row; the Send history reset lets the next save free those.
_KEYS_FULL = (
    "This vault's draft storage is full. In the app menu, open Data locations and reset "
    "Send history, then try again."
)
logger = logging.getLogger(__name__)


class DraftError(RuntimeError):
    """A safe service/API error; caller-supplied content and storage exceptions stay private."""

    def __init__(self, code: str, message: str | None = None) -> None:
        self.code = code
        self.message = message if message is not None else _MESSAGES[code]
        super().__init__(self.message)


class DraftConflict(DraftError):
    def __init__(self, current_revision: int) -> None:
        self.current_revision = current_revision
        super().__init__("conflict")


class _KeysFull(DraftError):
    """`capacity` from the key count alone: freeing empty rows can make room."""

    def __init__(self) -> None:
        super().__init__("capacity", _KEYS_FULL)


@dataclass(frozen=True)
class Draft:
    key: str
    revision: int
    text: str
    saved_at: str | None
    attachments: tuple[Attachment, ...] = ()
    parts: tuple[ExcerptPart, ...] = ()
    # True only on the save that replaced a stored draft this account could not open. A class
    # attribute, not a field, so the draft routes' JSON keeps its released shape.
    replaced_unreadable: ClassVar[bool] = False


@dataclass(frozen=True)
class _ReplacedDraft(Draft):
    replaced_unreadable: ClassVar[bool] = True


@dataclass(frozen=True)
class DraftSummary:
    key: str
    revision: int
    saved_at: str
    bytes: int


@dataclass(frozen=True)
class DraftPage:
    drafts: list[DraftSummary]
    next_after: str | None


def _key(value: Any, *, code: str = "invalid_key") -> str:
    if value == "new":
        return value
    if isinstance(value, str) and len(value) == 36:
        try:
            if str(uuid.UUID(value)) == value:
                return value
        except ValueError:
            pass
    raise DraftError(code)


def _metadata(record: DraftRecord) -> tuple[int, int, str]:
    revision, size, saved_at = record["revision"], record["text_bytes"], record["saved_at"]
    if (
        type(revision) is not int
        or not 1 <= revision <= MAX_REVISION
        or type(size) is not int
        or not 0 <= size <= MAX_TEXT_BYTES
        or not isinstance(saved_at, str)
        or len(saved_at) != 24
    ):
        raise DraftError("corrupt")
    try:
        canonical = datetime.fromisoformat(saved_at).isoformat(timespec="milliseconds")
    except ValueError:
        raise DraftError("corrupt") from None
    if canonical.replace("+00:00", "Z") != saved_at:
        raise DraftError("corrupt")
    return revision, size, saved_at


def draft_scope(vault: Path) -> str:
    try:
        canonical = root_key(vault.resolve()).encode("utf-8")
    except OSError, RuntimeError, UnicodeError:
        raise DraftError("unsafe_path") from None
    return hashlib.sha256(canonical).hexdigest()


def require_private_store(store: SessionStore) -> None:
    protection.require_private_directory(store.path.parent)
    protection.require_private_file(store.path)
    for suffix in ("-journal", "-wal", "-shm"):
        path = Path(f"{store.path}{suffix}")
        # A concurrent commit may delete the journal mid-check, or create it after the check
        # found none. An absent sidecar holds nothing to protect; a present one gets a second
        # look, and only a second failure on a file still present refuses.
        for last in (False, True):
            try:
                protection.require_private_file(path)
                break
            except protection.ProtectionError:
                if not _present(path):
                    break
                if last:
                    raise


def _present(path: Path) -> bool:
    # Only a fresh FileNotFoundError means absent: Path.exists() also answers False on a
    # denied stat, and an unreadable file must still refuse.
    try:
        os.lstat(path)
    except FileNotFoundError:
        return False
    except OSError:
        pass
    return True


def decode_draft(scope: str, key: str, record: DraftRecord) -> Draft:
    revision, size, saved_at = _metadata(record)
    ciphertext = record["body"]
    if ciphertext is None:  # the chat has sent and has no row (`SessionStore._get_draft`)
        return Draft(key, revision, "", saved_at)
    if not isinstance(ciphertext, bytes) or not 0 < len(ciphertext) <= MAX_CIPHERTEXT_BYTES:
        raise DraftError("corrupt")
    format_value = record.get("format", 1)
    if format_value not in {1, 2, 3}:
        raise DraftError("corrupt")
    context = draft_context(scope, key, revision, format_value)
    plaintext = protection.unprotect(ciphertext, context=context)
    if len(plaintext) > MAX_CIPHERTEXT_BYTES:
        raise DraftError("corrupt")
    if format_value == 1:
        if len(plaintext) != size or len(plaintext) > MAX_TEXT_BYTES:
            raise DraftError("corrupt")
        try:
            text = plaintext.decode("utf-8")
        except UnicodeError:
            raise DraftError("corrupt") from None
        return Draft(key, revision, text, saved_at)
    try:
        turn = TurnInput.decode(plaintext)
    except TurnInputError:
        raise DraftError("corrupt") from None
    if turn.text_bytes != size:
        raise DraftError("corrupt")
    return Draft(key, revision, turn.text, saved_at, turn.attachments, turn.parts)


def _stored_size(current: Draft, record: DraftRecord | None, unreadable: bool) -> int:
    """The text bytes the stored row counts toward the vault's quota. A row that does not open
    still counts its plain `text_bytes` column."""
    if unreadable and record is not None:
        return record["text_bytes"]
    return len(current.text.encode("utf-8"))


class DraftService:
    def __init__(self, state: AppState, vault: Path) -> None:
        self._store = state.store
        self._scope = draft_scope(vault)
        self._reclaimed = False
        self._reclaim_refused = False
        self._read_empty: set[tuple[str, int]] = set()

    def _private(self) -> None:
        require_private_store(self._store)

    def _context(self, key: str, revision: int, format_value: int = 1) -> bytes:
        return draft_context(self._scope, key, revision, format_value)

    def _decode(self, key: str, record: DraftRecord) -> Draft:
        return decode_draft(self._scope, key, record)

    def _current(self, key: str, record: DraftRecord | None) -> tuple[Draft, bool]:
        """The stored draft, and True when its body does not open on this account (sealed under
        another account, or damaged). Such a draft reads as empty at its stored revision, so
        the next save replaces it; the row itself stays until then. When this account cannot
        seal at all, the protection failure stands."""
        if record is None:
            return Draft(key, 0, "", None), False
        try:
            return self._decode(key, record), False
        except protection.ProtectionError:
            revision, _size, saved_at = _metadata(record)
            format_value = record.get("format", 1)
            if format_value not in {1, 2, 3}:
                raise DraftError("corrupt") from None
            # Seal and open a probe under the same context form: it passes only when protection
            # works on this account, which tells an unreadable row from a broken account.
            context = self._context(key, revision, format_value)
            protection.unprotect(protection.protect(b"{}", context=context), context=context)
            # A failure that was only momentary must not read a draft as empty: look once more.
            try:
                return self._decode(key, record), False
            except protection.ProtectionError:
                pass
            return Draft(key, revision, "", saved_at), True

    def _commit(self, write: Callable[[], DraftRecord | None]) -> DraftRecord | None:
        """Run one draft write; at the key cap free empty rows once and retry once."""
        try:
            return write()
        except _KeysFull:
            if not self._reclaim():
                raise
        return write()

    def _reclaim(self) -> bool:
        try:
            freed = self._store.reclaim_drafts(self._scope, max_keys=MAX_DRAFT_KEYS)
        except StateError as refusal:
            # A lock collision answers `busy`; the full table is still the true answer. Once per
            # launch, so a contended store cannot grow the rotating log by a line per save.
            if not self._reclaim_refused:
                self._reclaim_refused = True
                logger.warning("draft reclaim refused: %s", refusal.code)
            return False
        if freed and not self._reclaimed:
            # Once per launch: from the moment a vault is full every new chat's save reclaims.
            self._reclaimed = True
            logger.warning("drafts reclaimed: %d", freed)
        return freed > 0

    @staticmethod
    def _replaced(draft: Draft) -> Draft:
        logger.warning("draft replaced: an unsent draft this account cannot open")
        return _ReplacedDraft(
            draft.key, draft.revision, draft.text, draft.saved_at, draft.attachments, draft.parts
        )

    def get(self, key: str) -> Draft:
        key = _key(key)
        try:
            self._private()
            record = self._store.get_draft(self._scope, key)
            draft, unreadable = self._current(key, record)
            if unreadable and (key, draft.revision) not in self._read_empty:
                self._read_empty.add((key, draft.revision))
                logger.warning("draft read as empty: an unsent draft this account cannot open")
            return draft
        except protection.ProtectionError:
            raise DraftError("protection") from None
        except StateError as exc:
            raise DraftError(exc.code, exc.message) from None

    def list(self, *, after: str | None = None, limit: int = 50) -> DraftPage:
        if type(limit) is not int or not 1 <= limit <= MAX_PAGE_SIZE:
            raise DraftError("invalid_page")
        cursor = _key(after, code="invalid_page") if after is not None else ""
        try:
            self._private()
            rows = self._store.list_drafts(self._scope, cursor, limit + 1)
            summaries: list[DraftSummary] = []
            for row in rows[:limit]:
                key = _key(row["key"], code="corrupt")
                revision, size, saved_at = _metadata(row)
                summaries.append(DraftSummary(key, revision, saved_at, size))
            return DraftPage(summaries, summaries[-1].key if len(rows) > limit else None)
        except protection.ProtectionError:
            raise DraftError("protection") from None
        except StateError as exc:
            raise DraftError(exc.code, exc.message) from None

    def save(
        self,
        key: str,
        expected_revision: int,
        text: str | TurnInput,
        attachments: tuple[Attachment, ...] | None = None,
        parts: tuple[ExcerptPart, ...] | None = None,
    ) -> Draft:
        key = _key(key)
        if type(expected_revision) is not int or not 0 <= expected_revision <= MAX_REVISION:
            raise DraftError("invalid_revision")
        typed = attachments is not None or parts is not None
        legacy = isinstance(text, str) and not typed
        if isinstance(text, str):
            try:
                raw_text = text.encode("utf-8")
            except UnicodeError:
                raise DraftError("invalid_text") from None
            if len(raw_text) > MAX_TEXT_BYTES:
                raise DraftError("too_large")
        try:
            if typed and not isinstance(text, str):
                raise TurnInputError("invalid text")
            turn = TurnInput(str(text), attachments or (), parts or ()) if typed else coerce(text)
        except TurnInputError as exc:
            raise DraftError(
                "invalid_text" if str(exc) == "invalid text" else "invalid_attachment"
            ) from None
        plaintext = turn.text.encode("utf-8")

        if not legacy:
            # v2 stores the canonical JSON envelope, whose JSON escaping can make control
            # characters much larger than the text byte count.  Keep the same encryption
            # headroom as the text-only format and report an input limit, never a protection
            # failure after an otherwise valid request has entered the transaction.
            encoded = turn.encode()
            if len(encoded) > MAX_TEXT_BYTES:
                raise DraftError("too_large")
            return self._save_input(key, expected_revision, turn, encoded)

        replaced = False

        def changed(record: DraftRecord | None, usage: tuple[int, int, int]) -> DraftRecord | None:
            nonlocal replaced
            current, unreadable = self._current(key, record)
            if expected_revision != current.revision:
                if (
                    expected_revision + 1 == current.revision
                    and turn.text == current.text
                    and not current.attachments
                    and not current.parts
                ):
                    # The previous save committed, but its response was lost. A revision that
                    # holds attachments or excerpts is never echoed as text-only: the editor
                    # would then send images or quotes the user has already removed.
                    return record
                raise DraftConflict(current.revision)
            if turn.text == current.text and not current.attachments and not current.parts:
                return record  # Includes the absent empty buffer; no row/revision is created.
            if current.revision == MAX_REVISION:
                raise DraftError("capacity")
            keys, nonempty, total_bytes = usage
            previous_size = _stored_size(current, record, unreadable)
            previous_nonempty = bool(previous_size or current.attachments)
            if (
                nonempty - previous_nonempty + turn.sendable > MAX_NONEMPTY_DRAFTS
                or total_bytes - previous_size + len(plaintext) > MAX_SCOPE_BYTES
            ):
                raise DraftError("capacity")
            if (record is None or record["body"] is None) and keys >= MAX_DRAFT_KEYS:
                raise _KeysFull()
            revision = current.revision + 1
            ciphertext = protection.protect(
                plaintext, context=self._context(key, revision, turn.wire_format)
            )
            if not isinstance(ciphertext, bytes) or not 0 < len(ciphertext) <= MAX_CIPHERTEXT_BYTES:
                raise DraftError("protection")
            replaced = unreadable
            return {
                "revision": revision,
                "body": ciphertext,
                "format": turn.wire_format,
                "text_bytes": len(plaintext),
                "saved_at": datetime.now(UTC)
                .isoformat(timespec="milliseconds")
                .replace("+00:00", "Z"),
            }

        try:
            self._private()
            record = self._commit(lambda: self._store.update_draft(self._scope, key, changed))
            # No plaintext gets published until the transaction context has committed.
            draft = (
                Draft(key, record["revision"], turn.text, record["saved_at"])
                if record
                else Draft(key, 0, "", None)
            )
            return self._replaced(draft) if replaced else draft
        except protection.ProtectionError:
            raise DraftError("protection") from None
        except StateError as exc:
            raise DraftError(exc.code, exc.message) from None

    def _save_input(
        self, key: str, expected_revision: int, turn: TurnInput, encoded: bytes
    ) -> Draft:
        refs = tuple(
            (item.asset_id, f"attachment.{index}") for index, item in enumerate(turn.attachments)
        )
        # A typed save stores the JSON envelope, so its row is never format 1 -- not even for a
        # turn that carries neither an attachment nor an excerpt.
        format_value = max(2, turn.wire_format)
        replaced = False

        def changed(
            record: DraftRecord | None, usage: tuple[int, int, int], metadata: list[dict[str, Any]]
        ) -> DraftRecord | None:
            nonlocal replaced
            current, unreadable = self._current(key, record)
            if len(metadata) != len(turn.attachments) or any(
                row["asset_id"] != item.asset_id
                or row["media_type"] != item.media_type
                or row["byte_size"] != item.byte_size
                or row["width"] != item.width
                or row["height"] != item.height
                for row, item in zip(metadata, turn.attachments, strict=True)
            ):
                raise DraftError("invalid_attachment")
            if expected_revision != current.revision:
                if expected_revision + 1 == current.revision and (
                    current.text == turn.text
                    and current.attachments == turn.attachments
                    and current.parts == turn.parts
                ):
                    return record
                raise DraftConflict(current.revision)
            if (
                current.text == turn.text
                and current.attachments == turn.attachments
                and current.parts == turn.parts
            ):
                return record
            if current.revision == MAX_REVISION:
                raise DraftError("capacity")
            keys, nonempty, total_bytes = usage
            previous_size = _stored_size(current, record, unreadable)
            previous_nonempty = bool(previous_size or current.attachments)
            if (
                nonempty - previous_nonempty + turn.sendable > MAX_NONEMPTY_DRAFTS
                or total_bytes - previous_size + turn.text_bytes > MAX_SCOPE_BYTES
            ):
                raise DraftError("capacity")
            if (record is None or record["body"] is None) and keys >= MAX_DRAFT_KEYS:
                raise _KeysFull()
            revision = current.revision + 1
            ciphertext = protection.protect(
                encoded, context=self._context(key, revision, format_value)
            )
            if not isinstance(ciphertext, bytes) or not 0 < len(ciphertext) <= MAX_CIPHERTEXT_BYTES:
                raise DraftError("protection")
            replaced = unreadable
            return {
                "revision": revision,
                "body": ciphertext,
                "format": format_value,
                "text_bytes": turn.text_bytes,
                "saved_at": datetime.now(UTC)
                .isoformat(timespec="milliseconds")
                .replace("+00:00", "Z"),
            }

        try:
            self._private()
            record = self._commit(
                lambda: self._store.update_draft_input(self._scope, key, refs, changed)
            )
            draft = (
                Draft(
                    key,
                    record["revision"],
                    turn.text,
                    record["saved_at"],
                    turn.attachments,
                    turn.parts,
                )
                if record
                else Draft(key, 0, "", None)
            )
            return self._replaced(draft) if replaced else draft
        except protection.ProtectionError:
            raise DraftError("protection") from None
        except StateError as exc:
            raise DraftError(exc.code, exc.message) from None
