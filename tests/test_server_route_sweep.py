"""Keep the assembled HTTP route table covered by the server contracts.

test_server_accept checks the three original read endpoints. test_server
collects versioned methods via _v2_routes, and test_gateway exercises model
requests. This inventory needs no client.
"""

from __future__ import annotations

from pathlib import Path

from starlette.routing import Route

from tests.test_server import _p1_app, _v2_routes


def test_each_http_method_has_one_registration_in_a_known_contract(tmp_path: Path) -> None:
    app = _p1_app(tmp_path)
    original = {("/api/sessions", "GET"), ("/api/rails", "GET"), ("/api/search", "GET")}
    gateway = "/api/llm/runtime/{runtime_id}/v1/{operation:path}"
    runtime = {(gateway, "GET"), (gateway, "POST")}
    registered: list[tuple[str, str]] = []
    for route in app.routes:
        if not isinstance(route, Route):
            continue
        assert route.methods, route.path
        for method in route.methods:
            if method in {"OPTIONS", "HEAD"}:
                continue
            registered.append((route.path, method))
    assert set(registered) == original | runtime | set(_v2_routes(app))
    assert len(registered) == len(set(registered))
