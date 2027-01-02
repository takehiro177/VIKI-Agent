"""The images of a turn, read from the app's own store for an agent's frame."""

from __future__ import annotations

import asyncio
import base64
import hashlib
from collections.abc import Awaitable, Callable, Iterable
from typing import Literal

from viki_agent.events import UnavailableAttachment
from viki_agent.turn_input import IMAGE_MEDIA_TYPES, Attachment, AttachmentUnavailable

ReadImage = Callable[[Attachment], Awaitable[bytes]]


async def encoded(
    attachments: Iterable[Attachment], read: ReadImage | None
) -> list[tuple[str, str]]:
    """Each image's media type and its bytes as base64. Raises `AttachmentUnavailable`, so every
    image is there before any of a turn goes out."""
    images = []
    for attachment in attachments:
        if read is None:
            raise AttachmentUnavailable
        try:
            data = await read(attachment)
        except Exception as exc:  # never CancelledError: a shutdown stays a cancellation
            transient = getattr(exc, "code", None) == "busy"
            raise AttachmentUnavailable(transient=transient) from None
        if not isinstance(data, bytes) or len(data) != attachment.byte_size:
            raise AttachmentUnavailable
        text = await asyncio.to_thread(base64.b64encode, data)
        images.append((attachment.media_type, text.decode("ascii")))
    return images


_HISTORY_IMAGE_LIMIT = 10
_HISTORY_IMAGE_BYTES = 50 << 20
_HISTORY_IMAGE_MAX_BYTES = 5 << 20
_HISTORY_EXTENSIONS = {"image/png": "png", "image/jpeg": "jpg", "image/webp": "webp"}

HistoryMedia = Callable[[str, str, int, str], Attachment | None]


def history_images(
    sources: Iterable[object], resolver: HistoryMedia | None
) -> tuple[tuple[Attachment, ...], tuple[UnavailableAttachment, ...]]:
    """Match native base64 data to verified local copies. Never carry it into history."""
    attachments: list[Attachment] = []
    unavailable: list[UnavailableAttachment] = []
    decoded_total = 0
    for image_count, source in enumerate(sources):
        if image_count == _HISTORY_IMAGE_LIMIT:
            if len(unavailable) < _HISTORY_IMAGE_LIMIT:
                unavailable.append(_unavailable_image(source, "limit"))
            break
        found, missing, decoded = _history_image(source, decoded_total, resolver)
        decoded_total += decoded
        if found is not None:
            if not any(existing.asset_id == found.asset_id for existing in attachments):
                attachments.append(found)
        elif missing is not None:
            unavailable.append(missing)
    return tuple(attachments), tuple(unavailable)


def _history_image(
    source: object, decoded_total: int, resolver: HistoryMedia | None
) -> tuple[Attachment | None, UnavailableAttachment | None, int]:
    if not isinstance(source, dict) or source.get("type") != "base64":
        return None, _unavailable_image(source, "invalid_native_media"), 0
    media_type = source.get("media_type")
    data = source.get("data")
    if (
        not isinstance(media_type, str)
        or media_type not in IMAGE_MEDIA_TYPES
        or not isinstance(data, str)
        or not data.isascii()
    ):
        return None, _unavailable_image(source, "invalid_native_media"), 0
    declared = source.get("byte_size", source.get("size"))
    if declared is not None and (type(declared) is not int or declared < 0):
        return None, _unavailable_image(source, "invalid_native_media"), 0
    if declared is not None and declared > _HISTORY_IMAGE_MAX_BYTES:
        return None, _unavailable_image(source, "too_large", declared), 0
    encoded_limit = 4 * ((_HISTORY_IMAGE_MAX_BYTES + 2) // 3)
    if len(data) > encoded_limit:
        return None, _unavailable_image(source, "too_large"), 0
    try:
        decoded = base64.b64decode(data, validate=True)
    except ValueError:
        return None, _unavailable_image(source, "invalid_native_media"), 0
    if base64.b64encode(decoded).decode("ascii") != data:
        return None, _unavailable_image(source, "invalid_native_media"), 0
    size = len(decoded)
    if not size:
        return None, _unavailable_image(source, "invalid_native_media"), 0
    if declared is not None and declared != size:
        return None, _unavailable_image(source, "invalid_native_media"), 0
    if size > _HISTORY_IMAGE_MAX_BYTES:
        return None, _unavailable_image(source, "too_large", size), 0
    if decoded_total + size > _HISTORY_IMAGE_BYTES:
        return None, _unavailable_image(source, "limit", size), 0
    name = f"history-image.{_HISTORY_EXTENSIONS[media_type]}"
    digest = hashlib.sha256(decoded).hexdigest()
    try:
        attachment = resolver(digest, media_type, size, name) if resolver is not None else None
    except Exception:
        attachment = None
    if attachment is None:
        return (
            None,
            UnavailableAttachment(
                name=name,
                media_type=media_type,
                byte_size=size,
                reason="not_in_local_assets",
            ),
            size,
        )
    return attachment, None, size


def _unavailable_image(
    source: object,
    reason: Literal["invalid_native_media", "too_large", "limit"],
    byte_size: int = 0,
) -> UnavailableAttachment:
    media_type = source.get("media_type") if isinstance(source, dict) else ""
    if not isinstance(media_type, str) or media_type not in IMAGE_MEDIA_TYPES:
        return UnavailableAttachment(
            name="history-image",
            media_type="application/octet-stream",
            byte_size=byte_size,
            reason=reason,
        )
    return UnavailableAttachment(
        name=f"history-image.{_HISTORY_EXTENSIONS[media_type]}",
        media_type=media_type,
        byte_size=byte_size,
        reason=reason,
    )
