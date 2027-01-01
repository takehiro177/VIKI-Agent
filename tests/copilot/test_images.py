"""Image intake, the receiving agent's limits and the prompt on its pipe."""

import base64
from dataclasses import asdict
from io import BytesIO
from pathlib import Path

import pytest
from PIL import Image
from starlette.testclient import TestClient

from tests.copilot.stage import Stage, submit, window
from tests.fake_acp import Frame
from tests.media.test_assets_api import PNG
from tests.profiles.test_profile_launch_api import AUTH, WRITE
from tests.providers.stage import event, opened
from viki_agent.drivers.copilot.record import COPILOT


def upload(client: TestClient, png: bytes) -> Frame:
    uploaded = client.post(
        "/api/v2/assets", headers={**WRITE, "x-file-name": "test.png"}, content=png
    )
    assert uploaded.status_code == 201, uploaded.text
    return uploaded.json()


def test_a_picture_goes_with_the_message(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    stage = Stage(tmp_path, monkeypatch, {"session/prompt": [{"say": "A dot"}]})
    with stage.client() as client, window(client) as ws:
        chat = opened(ws, "copilot")
        posted = submit(client, chat, "Describe", attachments=(upload(client, PNG),))
        assert posted.status_code == 202, posted.text
        frames = []
        assert event(ws, frames, "text.done")["data"]["text"] == "A dot"
        assert event(ws, frames, "turn.done")["data"]["status"] == "success"
        (prompt,) = stage.calls("session/prompt")
        assert prompt["prompt"] == [
            {"type": "text", "text": "Describe"},
            {"type": "image", "mimeType": "image/png", "data": base64.b64encode(PNG).decode()},
        ]


def test_unsupported_and_oversized_images_never_start_copilot(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    stage = Stage(tmp_path, monkeypatch, {})
    limits = COPILOT.image_limits
    assert limits is not None
    with stage.client() as client, window(client) as ws:
        chat = opened(ws, "copilot")
        caps = client.get(
            "/api/v2/attachment-capabilities", headers={**AUTH, "x-viki-provider": "copilot"}
        ).json()
        assert caps["provider"] == "copilot"
        assert asdict(limits).items() <= caps.items()
        assert "image/gif" not in caps["media_types"]
        gif = BytesIO()
        Image.new("RGB", (1, 1)).save(gif, "GIF")
        refused = client.post(
            "/api/v2/assets", headers={**WRITE, "x-file-name": "dot.gif"}, content=gif.getvalue()
        )
        assert refused.status_code == 415 and refused.json()["error"]["code"] == "decode_failed"
        wide = BytesIO()
        Image.new("RGB", (limits.max_dimension + 1, 1)).save(wide, "PNG")
        posted = submit(client, chat, "Describe", attachments=(upload(client, wide.getvalue()),))
        assert posted.status_code == 400, posted.text
        error = posted.json()["error"]
        assert error["code"] == "unsupported_attachment" and not stage.processes
        assert "Claude Code" not in error["message"]


def test_three_small_enough_files_can_exceed_copilots_total(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    stage = Stage(tmp_path, monkeypatch, {})
    limits = COPILOT.image_limits
    assert limits is not None
    with stage.client() as client, window(client) as ws:
        chat = opened(ws, "copilot")
        pictures = []
        for color in ("red", "green", "blue"):
            png = BytesIO()
            Image.new("RGB", (1024, 1200), color).save(png, "PNG", compress_level=0)
            pictures.append(upload(client, png.getvalue()))
        assert max(p["byte_size"] for p in pictures) <= limits.max_file_bytes
        assert sum(p["byte_size"] for p in pictures) > limits.max_turn_bytes
        posted = submit(client, chat, "Compare", attachments=tuple(pictures))
        assert posted.status_code == 400, posted.text
        assert posted.json()["error"]["code"] == "unsupported_attachment"
        assert not stage.processes
