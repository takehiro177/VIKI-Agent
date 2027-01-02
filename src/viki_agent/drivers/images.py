"""The images of a turn, read from the app's own store for an agent's frame."""

from __future__ import annotations

import asyncio
import base64
from collections.abc import Awaitable, Callable, Iterable

from viki_agent.turn_input import Attachment, AttachmentUnavailable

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
