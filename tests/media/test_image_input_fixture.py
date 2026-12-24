"""The live image-input smoke's scrubbed transcript, replayed through the history mapper."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any, cast

import pytest

from viki_agent.drivers.claude.mapper import Mapper
from viki_agent.events import UserMessage
from viki_agent.profiles.profile_capabilities import PROVEN_VERSIONS
from viki_agent.turn_input import Attachment

FIXTURES = Path(__file__).parents[1] / "fixtures" / "transcripts"
# One smoke transcript per proven Claude Code version (profile_capabilities.PROVEN_VERSIONS).
TRANSCRIPTS = {
    "2.1.281": "image-input.jsonl",
    "2.1.332": "image-input-2.1.332.jsonl",
    "2.1.358": "image-input-2.1.358.jsonl",
}
SHA256 = "a2d099ed969bdc91a4df7c65ba324846b930de9a7853c2c9fddb4bdb93f6a8ca"
BYTE_SIZE = 114


def _attachment(*value: object) -> Attachment:
    digest, media_type, size, name = cast(tuple[str, str, int, str], value)
    return Attachment(
        f"{digest[:8]}-0000-4000-8000-000000000000", media_type, size, 1, 1, name, source="history"
    )


def test_every_proven_version_has_an_image_transcript() -> None:
    assert tuple(TRANSCRIPTS) == PROVEN_VERSIONS


@pytest.mark.parametrize(("version", "name"), TRANSCRIPTS.items())
def test_the_smoke_transcript_yields_exactly_one_image_attachment(version: str, name: str) -> None:
    calls: list[tuple[str, str, int, str]] = []

    def resolve(*value: object) -> Attachment:
        calls.append(cast(tuple[str, str, int, str], value))
        return _attachment(*value)

    mapper = Mapper(vault="C:/Vault", mode="default", history_media=resolve)
    entries = [
        json.loads(line) for line in (FIXTURES / name).read_text(encoding="utf-8").splitlines()
    ]
    assert {entry["version"] for entry in entries} == {version}
    messages: list[UserMessage] = []
    for entry in entries:
        for event in mapper.entry(cast(dict[str, Any], entry)):
            if isinstance(event, UserMessage):
                messages.append(event)

    attachments = [a for message in messages for a in message.attachments]
    assert len(attachments) == 1
    assert attachments[0].byte_size == BYTE_SIZE
    assert calls == [(SHA256, "image/png", BYTE_SIZE, "history-image.png")]
