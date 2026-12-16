"""Synthetic endpoint checks for model setup. No tools, subprocesses or live providers."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import httpx2
import pytest
from starlette.testclient import TestClient

from tests.llm.test_connection_api import app
from tests.llm.test_connections import AUTH, BASE, FORM, service
from tests.llm.test_gateway import sse
from viki_agent.llm.connections import ApiMode, ConnectionError, parse_connection
from viki_agent.llm.gateway import Gateway

LOCAL = {
    **FORM,
    "base_url": "http://127.0.0.1:11434/v1",
    "api_mode": "chat_completions",
    "api_key": "",
}
ARGS = '{"text":"OK"}'
CALL = {"index": 0, "id": "test-call", "function": {"name": "VikiEcho", "arguments": ARGS}}


def frame(delta: dict[str, Any], reason: str | None = None) -> dict[str, Any]:
    return {"choices": [{"index": 0, "delta": delta, "finish_reason": reason}]}


def stream(*rows: dict[str, Any]) -> httpx2.Response:
    return httpx2.Response(200, headers={"content-type": "text/event-stream"}, content=sse(*rows))


@pytest.mark.parametrize("mode", ["chat_completions", "responses", "anthropic"])
async def test_two_synthetic_turns_use_the_selected_model_and_no_real_tool(mode: ApiMode) -> None:
    seen: list[dict[str, Any]] = []

    def respond(request: httpx2.Request) -> httpx2.Response:
        assert "authorization" not in request.headers
        body = json.loads(request.content)
        assert body["model"] == FORM["model"]
        assert len(body["tools"]) == 1
        assert "VikiEcho" in json.dumps(body["tools"])
        seen.append(body)
        first = len(seen) == 1
        if mode == "responses":
            return stream(
                {
                    "type": "response.output_item.done",
                    "item": {
                        "type": "function_call",
                        "arguments": ARGS,
                        "call_id": "test-call",
                        "name": "VikiEcho",
                    },
                    "output_index": 0,
                }
                if first
                else {"type": "response.output_text.delta", "delta": "OK", "output_index": 0},
                {"type": "response.completed", "response": {}},
            )
        if mode == "anthropic":
            return stream(
                {
                    "type": "message_start",
                    "message": {
                        "id": "test",
                        "type": "message",
                        "role": "assistant",
                        "content": [],
                    },
                },
                {
                    "type": "content_block_start",
                    "index": 0,
                    "content_block": {
                        "type": "tool_use",
                        "name": "VikiEcho",
                        "id": "test-call",
                        "input": {},
                    }
                    if first
                    else {"type": "text", "text": ""},
                },
                {
                    "type": "content_block_delta",
                    "index": 0,
                    "delta": {"type": "input_json_delta", "partial_json": ARGS}
                    if first
                    else {"type": "text_delta", "text": "OK"},
                },
                {"type": "content_block_stop", "index": 0},
                {
                    "type": "message_delta",
                    "delta": {"stop_reason": "tool_use" if first else "end_turn"},
                },
                {"type": "message_stop"},
            )
        if first:
            return stream(
                frame(
                    {
                        "tool_calls": [
                            {**CALL, "function": {"name": "VikiEcho", "arguments": ARGS[:8]}}
                        ]
                    }
                ),
                frame(
                    {"tool_calls": [{"index": 0, "function": {"arguments": ARGS[8:]}}]},
                    "tool_calls",
                ),
                {"choices": [], "usage": {}},
            )
        return stream(frame({"content": "OK", "tool_calls": None}, "stop"))

    gateway = Gateway(transport=httpx2.MockTransport(respond))
    await gateway.test_tools(parse_connection({**LOCAL, "api_mode": mode}))
    assert len(seen) == 2
    assert "test-call" not in json.dumps(seen[0])
    assert json.dumps(seen[1]).count("test-call") == 2


@pytest.mark.parametrize(
    "rows",
    [
        [frame({"content": "OK"}, "stop")],
        [frame({"tool_calls": []}, "tool_calls")],
        [frame({"tool_calls": [{**CALL, "id": ""}]}, "tool_calls")],
        [frame({"tool_calls": [CALL, {**CALL, "index": 1}]}, "tool_calls")],
        [
            frame({"tool_calls": [CALL]}),
            frame({"tool_calls": [{**CALL, "id": "other"}]}, "tool_calls"),
        ],
        [frame({"tool_calls": [CALL]}, "tool_calls"), frame({"content": "late"})],
        [frame({"tool_calls": [CALL]}, "tool_calls"), {"error": {"message": "upstream detail"}}],
        [frame({"tool_calls": [CALL]}, "length")],
        [frame({"tool_calls": [CALL]})],
        [
            frame(
                {"tool_calls": [{**CALL, "function": {"name": "Other", "arguments": ARGS}}]},
                "tool_calls",
            )
        ],
        [
            frame(
                {"tool_calls": [{**CALL, "function": {"name": "VikiEcho", "arguments": "{}"}}]},
                "tool_calls",
            )
        ],
    ],
)
async def test_failed_probe_never_follows_or_retries(rows: list[dict[str, Any]]) -> None:
    seen = []

    def respond(request: httpx2.Request) -> httpx2.Response:
        seen.append(request)
        return stream(*rows)

    gateway = Gateway(transport=httpx2.MockTransport(respond))
    with pytest.raises(ConnectionError):
        await gateway.test_tools(parse_connection(LOCAL))
    assert len(seen) == 1


async def test_empty_reply_fails_both_probes() -> None:
    def respond(request: httpx2.Request) -> httpx2.Response:
        body = json.loads(request.content)
        if "tools" in body and len(body["messages"]) == 1:
            return stream(frame({"tool_calls": [CALL]}, "tool_calls"))
        return stream(frame({"content": "  "}, "stop"))

    gateway = Gateway(transport=httpx2.MockTransport(respond))
    for check in (gateway.test, gateway.test_tools):
        with pytest.raises(ConnectionError, match="empty_response"):
            await check(parse_connection(LOCAL))


def test_api_requires_explicit_tool_check_and_stores_nothing(tmp_path: Path) -> None:
    _, connections = service(tmp_path)
    seen = []

    def respond(request: httpx2.Request) -> httpx2.Response:
        seen.append(request)
        if len(seen) == 1:
            return stream(frame({"tool_calls": [CALL]}, "tool_calls"))
        return stream(frame({"content": "OK"}, "stop"))

    gateway = Gateway(transport=httpx2.MockTransport(respond))
    path = "/api/v2/llm/connections/test"
    with TestClient(app(connections, gateway), base_url=BASE) as client:
        for bad in ({"check": "invalid"}, {"check": "tools", "data": "unsafe"}, {"check": True}):
            assert (
                client.post(path, headers=AUTH, json={"connection": LOCAL, **bad}).status_code
                == 400
            )
        assert not seen
        reply = client.post(path, headers=AUTH, json={"connection": LOCAL, "check": "tools"})
        assert reply.json() == {"ok": True, "check": "tools"}
    assert len(seen) == 2
    assert connections.read() == (0, [])
