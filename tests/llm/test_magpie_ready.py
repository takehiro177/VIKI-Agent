"""Synthetic startup and ownership checks. No dashboard or provider is started."""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import cast

import httpx2
import pytest

from tests.llm.test_magpie import Child, compressed_bundle, rig
from viki_agent import winproc
from viki_agent.llm import magpie


@pytest.mark.parametrize("unverified", [magpie.WEB_PORT, magpie.GATEWAY_PORT])
async def test_readiness_waits_for_both_listeners_before_the_authenticated_step(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, unverified: int
) -> None:
    service = magpie.Magpie(tmp_path)
    calls: list[int] = []
    initial: list[bool] = []

    def check(_child: winproc.Child, port: int) -> bool:
        calls.append(port)
        return port != unverified

    def respond(request: httpx2.Request) -> httpx2.Response:
        initial.append(not request.url.query and "cookie" not in request.headers)
        return httpx2.Response(401)

    original = httpx2.AsyncClient
    monkeypatch.setattr(
        magpie.httpx2,
        "AsyncClient",
        lambda **kwargs: original(transport=httpx2.MockTransport(respond), **kwargs),
    )
    monkeypatch.setattr(magpie, "_listeners_owned", check)
    monkeypatch.setattr(magpie, "STARTUP_S", 0.3)
    monkeypatch.setattr(magpie, "POLL_S", 0.01)
    with pytest.raises(magpie.MagpieError, match="listener_unverified"):
        await service._ready(cast(winproc.Child, Child()))
    assert unverified in calls
    assert initial and all(initial)


async def test_each_dashboard_start_is_prepared_before_checking_ports_and_has_its_own_key(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service, children, launches = rig(tmp_path, monkeypatch)
    steps: list[str] = []
    verify = magpie.verified_bundle

    def verified(binary: Path) -> Path:
        steps.append("verify")
        return verify(binary)

    def prepare(source: Path, root: Path, *, verified: bool = False) -> Path:
        steps.append("prepared" if verified else "unverified")
        return source

    def environment(root: Path, key: str) -> dict[str, str]:
        steps.append("env")
        return {"MAGPIE_WEB_KEY": key}

    monkeypatch.setattr(magpie, "materialize", prepare)
    monkeypatch.setattr(magpie, "_environment", environment)
    monkeypatch.setattr(magpie, "_ports_free", lambda: steps.append("ports"))
    monkeypatch.setattr(magpie, "verified_bundle", verified)
    try:
        await service.start()
        await service.start()
        assert len(children) == 1
        children[0].kill_tree()
        assert service._watcher is not None
        await service._watcher
        await service.start(explicit=True)
        assert len(children) == 2
        assert launches[0]["env"]["MAGPIE_WEB_KEY"] != launches[1]["env"]["MAGPIE_WEB_KEY"]
        assert steps == ["verify", "prepared", "env", "ports"] * 2
    finally:
        await service.close()


def test_materialize_uses_the_existing_bundle_check_and_still_checks_the_payload(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    source, payload = compressed_bundle(tmp_path, monkeypatch)
    root = tmp_path / "copy"
    magpie._private_directory(root)
    magpie.verified_bundle(source)
    monkeypatch.setattr(
        magpie, "verified_bundle", lambda _source: pytest.fail("second verification")
    )
    assert magpie.materialize(source, root, verified=True).read_bytes() == payload


def test_dashboard_environment_starts_from_the_scrubbed_base(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("ANTHROPIC_TEST_MARKER", "synthetic")
    monkeypatch.setenv("CLAUDE_CODE_TEST_MARKER", "synthetic")
    monkeypatch.setenv("VIKI_TEST_MARKER", "synthetic")
    monkeypatch.setenv("MAGPIE_TEST_MARKER", "synthetic")
    monkeypatch.setenv("KEPT_TEST_MARKER", "synthetic")
    env = magpie._environment(tmp_path / "root", "test")
    assert env["KEPT_TEST_MARKER"] == "synthetic"
    for prefix in ("ANTHROPIC", "CLAUDE_CODE", "VIKI", "MAGPIE"):
        assert f"{prefix}_TEST_MARKER" not in env


def _child(*pids: int) -> winproc.Child:
    return cast(
        winproc.Child,
        SimpleNamespace(
            process=SimpleNamespace(returncode=None),
            job=SimpleNamespace(holds=lambda pid: pid in pids),
        ),
    )


@pytest.mark.parametrize(
    "owners,ok", [(set(), False), ({17}, True), ({17, 18}, True), ({17, 99}, False)]
)
def test_windows_ownership_requires_every_listener(
    monkeypatch: pytest.MonkeyPatch, owners: set[int], ok: bool
) -> None:
    monkeypatch.setattr(magpie, "sys", SimpleNamespace(platform="win32"))
    monkeypatch.setattr(winproc, "tcp_listeners", lambda port: frozenset(owners))
    assert magpie._listeners_owned(_child(17, 18), magpie.WEB_PORT) is ok


def test_ownership_check_errors_are_not_permission_to_proceed(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def unavailable(_port: int) -> frozenset[int]:
        raise OSError("unavailable")

    monkeypatch.setattr(magpie, "sys", SimpleNamespace(platform="win32"))
    monkeypatch.setattr(winproc, "tcp_listeners", unavailable)
    assert not magpie._listeners_owned(_child(17), magpie.WEB_PORT)


def test_linux_matches_each_socket_to_a_child_descriptor(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    net = tmp_path / "net"
    net.mkdir()

    def row(address: str, port: int, inode: int) -> str:
        return f"0: {address}:{port:04X} 00000000:0000 0A 0:0 0:0 00 1000 0 {inode}\n"

    tcp = net / "tcp"
    tcp6 = net / "tcp6"
    tcp.write_text(
        "header\n"
        + row("0100007F", magpie.WEB_PORT, 123)
        + row("00000000", magpie.GATEWAY_PORT, 789),
        encoding="ascii",
    )
    tcp6.write_text("header\n", encoding="ascii")
    for pid in (17, 18):
        fd = tmp_path / str(pid) / "fd"
        fd.mkdir(parents=True)
        (fd / "5").touch()

    def target(fd: Path) -> str:
        return {"17": "socket:[123]", "18": "socket:[456]"}[fd.parent.parent.name]

    monkeypatch.setattr(magpie, "os", SimpleNamespace(readlink=target))
    assert magpie._linux_owned(_child(17), magpie.WEB_PORT, tmp_path)
    assert not magpie._linux_owned(_child(18), magpie.WEB_PORT, tmp_path)
    assert not magpie._linux_owned(_child(17, 18), magpie.GATEWAY_PORT, tmp_path)
    for address in ("0" * 32, "0000000000000000FFFF00000100007F"):
        tcp6.write_text("header\n" + row(address, magpie.WEB_PORT, 456), encoding="ascii")
        assert not magpie._linux_owned(_child(17), magpie.WEB_PORT, tmp_path)
        assert magpie._linux_owned(_child(17, 18), magpie.WEB_PORT, tmp_path)
    tcp6.write_text("header\n" + row("0" * 32, magpie.WEB_PORT, 0), encoding="ascii")
    assert not magpie._linux_owned(_child(17, 18), magpie.WEB_PORT, tmp_path)
    tcp.write_text("header\n", encoding="ascii")
    tcp6.write_text("header\n", encoding="ascii")
    assert not magpie._linux_owned(_child(17, 18), magpie.WEB_PORT, tmp_path)


@pytest.mark.parametrize(
    "listing,code,ok",
    [
        ("17\n18\n", 0, True),
        ("17\n99\n", 0, False),
        ("", 0, False),
        ("17\n", 1, False),
        ("bad\n", 0, False),
        (None, 0, False),
    ],
)
def test_macos_checks_the_bounded_listing(
    monkeypatch: pytest.MonkeyPatch, listing: str | None, code: int, ok: bool
) -> None:
    calls: list[tuple[list[str], float]] = []

    def run(argv: list[str], *, timeout: float, **_kwargs: object) -> SimpleNamespace:
        calls.append((argv, timeout))
        if listing is None:
            raise TimeoutError
        return SimpleNamespace(returncode=code, stdout=listing)

    monkeypatch.setattr(magpie, "sys", SimpleNamespace(platform="darwin"))
    monkeypatch.setattr(winproc, "run", run)
    assert magpie._listeners_owned(_child(17, 18), magpie.WEB_PORT) is ok
    assert calls == [
        (["/usr/sbin/lsof", "-nP", "-a", f"-iTCP:{magpie.WEB_PORT}", "-sTCP:LISTEN", "-t"], 2)
    ]


@pytest.mark.parametrize("close", [False, True])
async def test_delayed_readiness_clears_early_cookies_and_respects_close(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, close: bool
) -> None:
    service = magpie.Magpie(tmp_path)
    seen: list[tuple[bool, bool]] = []
    checks = 0

    def ready(_child: winproc.Child) -> bool:
        nonlocal checks
        checks += 1
        if checks == 2 and close:
            service._closing = True
        return checks == 2

    def respond(request: httpx2.Request) -> httpx2.Response:
        seen.append((bool(request.url.query), "cookie" in request.headers))
        if len(seen) < 3:
            return httpx2.Response(401, headers={"Set-Cookie": "early=test; Path=/"})
        if len(seen) == 3:
            return httpx2.Response(
                303, headers={"Location": "/", "Set-Cookie": f"dashboard={service._key}; Path=/"}
            )
        return httpx2.Response(200, headers={"Content-Type": "text/html"})

    original = httpx2.AsyncClient
    monkeypatch.setattr(
        magpie.httpx2,
        "AsyncClient",
        lambda **kwargs: original(transport=httpx2.MockTransport(respond), **kwargs),
    )
    monkeypatch.setattr(magpie, "_endpoints_ready", ready)
    monkeypatch.setattr(magpie, "POLL_S", 0.001)
    monkeypatch.setattr(magpie, "STARTUP_S", 3.0)
    child = cast(winproc.Child, Child())
    if close:
        with pytest.raises(magpie.MagpieError, match="unavailable"):
            await service._ready(child)
        assert seen == [(False, False)] * 2
    else:
        await service._ready(child)
        assert seen == [(False, False), (False, False), (True, False), (False, True)]
    assert checks == 2
