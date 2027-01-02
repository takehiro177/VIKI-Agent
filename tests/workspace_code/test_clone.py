"""Clones use a synthetic bare origin. No network or developer Git configuration."""

from __future__ import annotations

import builtins
import io
import json
import os
import stat
import sys
import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any
from unittest.mock import MagicMock

import pytest
from starlette.applications import Starlette
from starlette.testclient import TestClient

from tests.app.test_settings import _service
from tests.app.test_workspace_api import HANG_GUARD_S, MUTATION, RESOURCES, app_at
from tests.app.test_workspaces import COMMAND, OTHER_COMMAND, service_at, store_at
from tests.test_server import BASE, BEARER, ORIGIN, _p1_app
from tests.vaults.test_vault_restore import harness
from tests.workspace_code.test_projects import link
from viki_agent import osfs, winproc, workspaces
from viki_agent.code import clone, clone_api, issues
from viki_agent.code.code_files import CodeError
from viki_agent.code.projects import MIN_FREE_BYTES
from viki_agent.server import SecurityMiddleware
from viki_agent.vault_storage import VaultBootstrap
from viki_agent.vaults.vault_restore import BackupRestoreError, BackupRestoreService
from viki_agent.workspaces import WorkspaceError

HTTPS = "https://github.com/team/sample.git"
AT = "@"
SSH = f"git{AT}github.com:team/sample.git"
URL = "/api/v2/code/clone"
HEADERS = {**BEARER, "origin": ORIGIN}


@pytest.mark.parametrize(
    "raw",
    [
        "host/name/extra",
        "https://other.test/a/b",
        "http://github.com/a/b",
        f"https://user:secret{AT}github.com/a/b",
        f"https://user{AT}github.com/a/b",
        "https://github.com:443/a/b",
        f"ssh://git{AT}github.com:22/a/b",
        f"git{AT}other.test:a/b.git",
        "team/-n",
        ".a/n",
        "team/.n",
        "a/CON.txt",
        "a/Lpt1.git",
        "a/..",
        "a/b?secret",
        "a/b#ref",
        "a/b%2Fc",
        "a/b.",
        "a/b\n",
    ],
)
def test_bad_address(raw: str) -> None:
    with pytest.raises(CodeError, match="^not_github$"):
        clone.parse_repository(raw)


@pytest.fixture
def clean_git(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    for name in os.environ.copy():
        if name.upper().startswith("GIT_"):
            monkeypatch.delenv(name)
    monkeypatch.setenv("HOME", str(tmp_path))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path))
    native = winproc.run

    def run(argv: list[str], **kwargs: Any) -> Any:
        if "clone" in argv:
            assert kwargs["env"]["GIT_ALLOW_PROTOCOL"] == "file"
            assert Path(argv[-2]).is_absolute()
        if "env" in kwargs:
            kwargs["env"] = {**kwargs["env"], "GIT_CONFIG_NOSYSTEM": "1"}
        return native(argv, **kwargs)

    monkeypatch.setattr(winproc, "run", run)


class Rig:
    def __init__(self, root: Path) -> None:
        self.root = root
        store = store_at(root)
        self.settings = _service(store)
        self.active = root / "active"
        self.active.mkdir()
        self.spaces = service_at(root, store, env={"VIKI_VAULT": str(self.active)}, git=True)
        self.spaces.home.mkdir()
        self.spaces.resolve_active()
        self.parent = root / "projects"
        self.parent.mkdir()
        self.dest = self.parent / "sample"
        self.gh = MagicMock()
        self.gh.output.side_effect = CodeError("gh_missing")
        self.free = MIN_FREE_BYTES
        self.now = 0.0
        self.service = clone.CloneService(
            self.spaces,
            self.settings,
            self.gh,
            root / "data-worktrees",
            clock=lambda: self.now,
            free_bytes=lambda _: self.free,
        )

    def start(self, raw: str = HTTPS, parent: Path | None = None, command: str = COMMAND) -> Any:
        return self.service.start(command, raw, str(parent or self.parent))["clone"]

    def result(self) -> Any:
        self.service.wait(HANG_GUARD_S)
        assert not self.service.busy()
        return self.service.status()["clone"]

    def bare(
        self, files: dict[str, str], *, module: bool = False, symlink: str | None = None
    ) -> Path:
        source = self.root / "source"
        source.mkdir()
        winproc.git(source, "init", "-q", "-b", "main")
        if files:
            for name, value in files.items():
                (source / name).parent.mkdir(parents=True, exist_ok=True)
                (source / name).write_text(value, encoding="utf-8")
            winproc.git(source, "add", "-A")
            if symlink:
                blob = winproc.git(source, "rev-parse", f":{symlink}").strip()
                winproc.git(source, "update-index", "--cacheinfo", f"120000,{blob},{symlink}")
            if module:
                winproc.git(
                    source, "update-index", "--add", "--cacheinfo", f"160000,{'1' * 40},lib"
                )
            winproc.git(
                source,
                "-c",
                "user.email=t@example.com",
                "-c",
                "user.name=t",
                "commit",
                "-m",
                "base",
            )
        origin = self.root / "origin.git"
        winproc.git(self.root, "clone", "--bare", str(source), str(origin), allowed_protocol="file")
        return origin


@pytest.fixture
def rig(tmp_path: Path, clean_git: None) -> Rig:
    return Rig(tmp_path)


def local(monkeypatch: pytest.MonkeyPatch, origin: Path) -> None:
    git = winproc.git

    def replace_url(cwd: Path, *args: str, **kwargs: Any) -> str:
        if "clone" in args:
            assert args[-2] == HTTPS and kwargs["allowed_protocol"] == "https"
            args = (*args[:-2], str(origin), args[-1])
            kwargs["allowed_protocol"] = "file"
        return git(cwd, *args, **kwargs)

    monkeypatch.setattr(winproc, "git", replace_url)


@pytest.mark.parametrize(
    ("raw", "choice", "url"),
    [
        (HTTPS[:-4], "ssh", HTTPS),
        (HTTPS, "ssh", HTTPS),
        (SSH, "https", SSH),
        (f"ssh://git{AT}github.com/team/sample", "https", SSH),
        ("team/sample", "ssh", SSH),
        ("team/sample", "https", HTTPS),
        ("team/sample", None, HTTPS),
    ],
)
def test_built_url_and_protocol(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, raw: str, choice: str | None, url: str
) -> None:
    if choice:
        rig.gh.output.side_effect = None
        rig.gh.output.return_value = choice + "\n"
    git = MagicMock(side_effect=RuntimeError("stop"))
    monkeypatch.setattr(winproc, "git", git)
    rig.start(raw)
    assert rig.result()["code"] == "clone_failed"
    args, options = git.call_args
    assert args[-2] == url
    assert options["allowed_protocol"] == ("ssh" if url == SSH else "https")
    if raw == "team/sample":
        assert list(rig.gh.output.call_args.args[1]) == [
            "config",
            "get",
            "git_protocol",
            "-h",
            "github.com",
        ]
    else:
        rig.gh.output.assert_not_called()


@pytest.mark.skipif(sys.platform != "win32", reason="Git for Windows")
def test_windows_committed_link_is_text(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    name = "AGENTS.md"
    outside = rig.root / "outside-sentinel"
    outside.write_text("private", encoding="utf-8")
    target = f"../../{outside.name}"
    origin = rig.bare({name: target}, symlink=name)
    assert winproc.git(origin, "ls-tree", "HEAD", name).startswith("120000 ")
    local(monkeypatch, origin)
    extra = rig.root / "settings"
    extra.write_text("[core]\nsymlinks = true\n", encoding="utf-8")
    (rig.root / ".gitconfig").write_text(
        f'[includeIf "gitdir:**/.viki-clone-*/"]\npath = {extra.as_posix()}\n', encoding="utf-8"
    )
    touched = []

    def guard(operation: Callable[..., Any]) -> Callable[..., Any]:
        def checked(path: Any, *args: Any, **kw: Any) -> Any:
            if not isinstance(path, int) and os.path.basename(os.fsdecode(path)) == outside.name:
                touched.append(operation.__name__)
                raise OSError("outside checkout")
            return operation(path, *args, **kw)

        return checked

    for module, attr in ((os, "stat"), (os, "lstat"), (builtins, "open"), (io, "open")):
        monkeypatch.setattr(module, attr, guard(getattr(module, attr)))
    calls = MagicMock(wraps=winproc.git)
    monkeypatch.setattr(winproc, "git", calls)
    rig.start()
    result = rig.result()
    assert not touched
    clone_args = next(c.args for c in calls.call_args_list if "clone" in c.args)
    checkout = next(c.args for c in calls.call_args_list if "checkout" in c.args)
    option = ("-c", "core.symlinks=false")
    i = clone_args.index("clone")
    j = checkout.index("checkout")
    assert clone_args[i + 1 : i + 3] == option
    assert checkout[j - 2 : j] == option
    assert result["phase"] == "done"
    path = rig.dest / name
    assert stat.S_ISREG(path.lstat().st_mode)
    assert path.read_text(encoding="utf-8") == target
    assert winproc.git(rig.dest, "config", "--local", "--get", "core.symlinks").strip() == "false"


def test_download_checkout_and_register(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    pointer = "version https://git-lfs.github.com/spec/v1\noid sha256:" + "1" * 64 + "\nsize 123\n"
    origin = rig.bare(
        {
            ".gitattributes": "*.bin filter=lfs\n*.dat filter=trap\n",
            "asset.bin": pointer,
            "input.dat": "original\n",
            ".gitmodules": f'[submodule "lib"]\npath = lib\nurl = {rig.root.as_uri()}\n',
        },
        module=True,
    )
    local(monkeypatch, origin)
    marker = rig.root / "ran"
    template = rig.root / "template"
    hooks = template / "hooks"
    hooks.mkdir(parents=True)
    command = f"echo yes >> '{marker.as_posix()}'"
    for name in ("post-checkout", "reference-transaction", "post-index-change"):
        hook = hooks / name
        hook.write_bytes(f"#!/bin/sh\n{command}\n".encode())
        hook.chmod(0o755)
    extra = rig.root / "filters"
    extra.write_text(
        f'[filter "trap"]\nsmudge = {command}\n'
        f'[filter "lfs"]\nsmudge = {command}\nrequired = true\n',
        encoding="utf-8",
    )
    (rig.root / ".gitconfig").write_text(
        f'[includeIf "gitdir:**/.viki-clone-*/"]\npath = {extra.as_posix()}\n'
        f"[init]\ntemplateDir = {template.as_posix()}\n[core]\nhooksPath = {hooks.as_posix()}\n"
        "[submodule]\nrecurse = true\n",
        encoding="utf-8",
    )
    rig.start()
    result = rig.result()
    assert result["phase"] == "done", result
    assert set(result["notes"]) == {"submodules", "lfs"}
    assert result["created"] and result["workspace"]["policy"] == "existing_readonly"
    assert result["workspace"]["kind"] == "code"
    assert rig.spaces.list(kind="code")[0].identity.git_root_oids
    assert not (rig.dest / ".git/hooks/post-checkout").exists()
    assert not (rig.dest / "lib/.git").exists()
    assert (rig.dest / "asset.bin").read_text() == pointer
    assert (rig.dest / "input.dat").read_text() == "original\n"
    assert not marker.exists()
    assert winproc.git(rig.dest, "status", "--porcelain") == ""
    assert winproc.git(rig.dest, "symbolic-ref", "--short", "HEAD").strip() == "main"
    assert rig.settings.read().effective["code.clone_folder"] == str(rig.parent)
    assert rig.service.status()["default_parent"] == str(rig.parent)


@pytest.mark.parametrize("drivers", [["bad=name"], [f"d{i}" for i in range(33)]])
def test_refused_driver_stops_clone(
    rig: Rig, monkeypatch: pytest.MonkeyPatch, drivers: list[str]
) -> None:
    local(monkeypatch, rig.bare({"file": "content"}))
    (rig.root / ".gitconfig").write_text(
        "".join(f'[filter "{name}"]\nsmudge = cat\n' for name in drivers)
    )
    rig.start()
    assert rig.result()["code"] == "clone_failed"
    assert not list(rig.parent.iterdir())


def test_empty_repository_default_parent(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    local(monkeypatch, rig.bare({}))
    parent = rig.spaces.home / "viki-projects"
    assert rig.service.status() == {"clone": None, "default_parent": str(parent)}
    rig.start(parent=parent)
    assert rig.result()["phase"] == "done"
    assert (parent / "sample/.git").is_dir()


def test_copy_of_protected_registration(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    origin = rig.bare({"file": "content"})
    rig.spaces.register_existing(OTHER_COMMAND, str(rig.root / "source"), bind_protected=True)
    local(monkeypatch, origin)
    rig.start()
    assert rig.result()["workspace"]["policy"] == "protected"


@pytest.mark.parametrize(
    "entry", ["commondir", "AGENTS.md", "CLAUDE.md", ".claude", "inside", "identity"]
)
def test_arrival_checks(rig: Rig, monkeypatch: pytest.MonkeyPatch, entry: str) -> None:
    files = {"commondir": "outside"} if entry == "commondir" else {"file": "content"}
    local(monkeypatch, rig.bare(files))
    git = winproc.git

    def after_checkout(cwd: Path, *args: str, **kwargs: Any) -> str:
        if entry == "identity" and "rev-list" in args:
            return ""
        output = git(cwd, *args, **kwargs)
        if "checkout" in args:
            if entry == "inside":
                (cwd / "rules").mkdir()
                link(cwd / ".claude", cwd / "rules" if sys.platform == "win32" else Path("rules"))
            elif entry in ("CLAUDE.md", "AGENTS.md", ".claude"):
                link(cwd / entry, rig.active)
        return output

    monkeypatch.setattr(winproc, "git", after_checkout)
    rig.start()
    allowed = entry == "inside" and sys.platform != "win32"
    assert rig.result()["phase"] == ("done" if allowed else "failed")
    assert len(rig.spaces.list(kind="code")) == int(allowed)
    if not allowed:
        assert not list(rig.parent.iterdir())


@pytest.mark.parametrize(
    "case",
    [
        "vault",
        "code",
        "around",
        "equal",
        "active",
        "moved",
        "data",
        "data-worktrees",
        "work",
        "custom",
        "install",
        "git",
        "bare",
        "exists",
        "link",
        "missing",
        "missing_deep",
        "default",
        "scope",
        "disk",
    ],
)
def test_destination_before_writes(rig: Rig, monkeypatch: pytest.MonkeyPatch, case: str) -> None:
    parent = rig.parent
    expected = "denied_location"
    if case in ("vault", "code"):
        rig.spaces.register_existing(
            OTHER_COMMAND, str(parent), kind="code" if case == "code" else "vault"
        )
    elif case in ("around", "equal"):
        saved = rig.dest / "child" if case == "around" else rig.dest
        saved.mkdir(parents=True)
        rig.spaces.register_existing(OTHER_COMMAND, str(saved))
        rig.dest.rename(rig.root / "moved")
    elif case == "active":
        parent = rig.active
    elif case == "moved":
        rig.spaces.register_existing(OTHER_COMMAND, str(parent), bind_protected=True)
        parent = parent.rename(rig.root / "moved")
    elif case in ("data", "data-worktrees", "install"):
        parent = rig.root / case
        parent.mkdir(exist_ok=True)
    elif case == "work":
        parent = rig.spaces.home / "viki-work"
        parent.mkdir()
    elif case == "custom":
        rig.settings.patch(OTHER_COMMAND, 0, {"code.work_home": str(rig.dest / "nested")})
    elif case == "git":
        (parent / ".git").mkdir()
    elif case == "bare":
        winproc.git(parent, "init", "--bare")
    elif case == "exists":
        rig.dest.mkdir()
        expected = "destination_exists"
    elif case == "link":
        parent = rig.root / "alias"
        link(parent, rig.parent)
    elif case == "missing":
        parent = rig.root / "missing"
    elif case == "missing_deep":
        parent = rig.root / "missing" / "nested"
    elif case == "default":
        parent = rig.spaces.home / "viki-projects"
        (rig.spaces.home / ".git").mkdir()
    elif case == "scope":
        monkeypatch.setenv("GIT_DIR", str(rig.active))
    else:
        rig.free -= 1
        expected = "low_disk"
    git = MagicMock()
    monkeypatch.setattr(winproc, "git", git)
    rig.start(parent=parent)
    assert rig.result()["code"] == expected
    git.assert_not_called()
    if case in ("default", "missing", "missing_deep"):
        assert not parent.exists()


def test_reservation_and_cancel(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    entered, release = threading.Event(), threading.Event()

    def block(cwd: Path, *args: str, **kw: Any) -> str:
        entered.set()
        assert release.wait(HANG_GUARD_S)
        raise RuntimeError("download failed")

    monkeypatch.setattr(winproc, "git", block)
    first = rig.start()
    assert entered.wait(HANG_GUARD_S)
    (temp,) = rig.parent.iterdir()
    try:
        assert rig.start()["clone_id"] == first["clone_id"]
        with pytest.raises(CodeError, match="command_conflict"):
            rig.start(SSH)
        with pytest.raises(CodeError, match="command_conflict"):
            rig.service.start(COMMAND, HTTPS, str(rig.parent) + os.sep)
        with pytest.raises(CodeError, match="clone_busy"):
            rig.start(command=OTHER_COMMAND)
        bootstrap = VaultBootstrap(rig.spaces, resources=RESOURCES, home=rig.spaces.home)
        for path in (rig.parent, temp):
            for kind in ("code", "vault"):
                with pytest.raises(WorkspaceError):
                    rig.spaces.register_existing(OTHER_COMMAND, str(path), kind=kind)
        for path in (temp / "child", rig.dest):
            with pytest.raises(WorkspaceError):
                bootstrap.create(OTHER_COMMAND, path.name, str(path.parent), None, "en", False)
            assert not path.exists()
        assert not rig.spaces.list(kind=None)
    finally:
        release.set()
    rig.result()
    rig.spaces.register_existing(OTHER_COMMAND, str(rig.parent))


def test_status_reports_elapsed_and_cleanup(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    readings = []

    def fail(*args: Any, **kw: Any) -> str:
        rig.now += 42
        readings.append(rig.service.status()["clone"].get("elapsed_seconds"))
        raise RuntimeError

    monkeypatch.setattr(winproc, "git", fail)
    rig.start()
    assert rig.result()["kept"] is False
    assert readings == [42]


@pytest.mark.parametrize("reason", ["time", "disk", "writing"])
def test_watchdog(rig: Rig, monkeypatch: pytest.MonkeyPatch, reason: str) -> None:
    phases = []

    def git(cwd: Path, *args: str, **kw: Any) -> str:
        if "clone" in args and reason == "writing":
            return ""
        phases.append(rig.service.status()["clone"]["phase"])
        if reason == "time":
            rig.now += 1800
        else:
            rig.free -= 1
        assert kw["cancel"]()
        raise InterruptedError

    monkeypatch.setattr(winproc, "git", git)
    rig.start()
    assert rig.result()["code"] == ("timed_out" if reason == "time" else "low_disk")
    assert phases == ["writing" if reason == "writing" else "downloading"]
    assert not list(rig.parent.iterdir())


@pytest.mark.parametrize("replace", [False, True])
def test_cleanup_only_owned_tree(rig: Rig, monkeypatch: pytest.MonkeyPatch, replace: bool) -> None:
    keep = rig.active / "keep"
    keep.touch()

    def fail(cwd: Path, *args: str, **kw: Any) -> str:
        (temp,) = rig.parent.iterdir()
        if replace:
            temp.rename(rig.root / "original")
            temp.mkdir()
        (temp / "locked").touch()
        (temp / "locked").chmod(stat.S_IREAD)
        link(temp / "link", rig.active)
        raise RuntimeError("private text")

    monkeypatch.setattr(winproc, "git", fail)
    rig.start()
    result = rig.result()
    assert result["code"] == "clone_failed" and keep.exists()
    assert result["kept"] is replace
    if replace:
        (temp,) = rig.parent.iterdir()
        assert (temp / "locked").exists() and result["destination"] == str(temp)
    else:
        assert not list(rig.parent.iterdir())
    assert rig.settings.read().effective["code.clone_folder"] == ""


@pytest.mark.parametrize("stage", ["publish", "register", "recheck", "collision"])
def test_publication_boundary(rig: Rig, monkeypatch: pytest.MonkeyPatch, stage: str) -> None:
    local(monkeypatch, rig.bare({"file": "kept"}))
    entered, release = threading.Event(), threading.Event()

    def fail(*a: Any, **kw: Any) -> None:
        entered.set()
        assert release.wait(HANG_GUARD_S)
        if stage == "collision":
            raise FileExistsError
        raise OSError

    if stage == "recheck":
        git = winproc.git

        def occupy(cwd: Path, *args: str, **kw: Any) -> str:
            result = git(cwd, *args, **kw)
            if "checkout" in args:
                rig.dest.mkdir()
            return result

        monkeypatch.setattr(winproc, "git", occupy)
    elif stage in ("publish", "collision"):
        monkeypatch.setattr(osfs, "rename_no_replace", fail)
    else:
        monkeypatch.setattr(rig.spaces, "register_clone", fail)
    first = rig.start()
    if stage == "recheck":
        assert rig.result()["code"] == "destination_exists"
        assert not list(rig.dest.iterdir())
        return
    try:
        assert entered.wait(HANG_GUARD_S)
        with pytest.raises(CodeError, match="too_late"):
            rig.service.cancel(first["clone_id"])
    finally:
        release.set()
    result = rig.result()
    assert result["phase"] == "failed"
    if stage == "collision":
        assert result["code"] == "destination_exists"
    saved = Path(result["destination"])
    assert (saved / "file").read_text() == "kept"
    assert (saved == rig.dest) == (stage == "register")


def test_window_only_replay_stop_and_shutdown(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, clean_git: None
) -> None:
    entered = threading.Event()
    ended = threading.Event()

    def git(cwd: Path, *args: str, **kw: Any) -> str:
        entered.set()
        # Block on a real Job until its caller cancels it.
        try:
            winproc.run(
                [sys.executable, "-c", "import threading; threading.Event().wait()"],
                cwd=cwd,
                timeout=HANG_GUARD_S,
                cancel=kw["cancel"],
                env=os.environ,
            )
        finally:
            ended.set()
        return ""

    monkeypatch.setattr(winproc, "git", git)
    parent = tmp_path / "projects"
    parent.mkdir()
    body = {"command_id": COMMAND, "repository": HTTPS, "parent": str(parent)}
    with TestClient(_p1_app(tmp_path), base_url=BASE) as client:
        for method, path in (("GET", URL), ("POST", URL), ("POST", URL + "/bad/cancel")):
            assert client.request(method, path).status_code == 401
            assert (
                client.request(
                    method, path, headers={**BEARER, "origin": "https://other.test"}
                ).status_code
                == 403
            )
        assert client.get(URL, headers=HEADERS).json()["clone"] is None
        first = client.post(URL, headers=HEADERS, json=body)
        assert first.status_code == 202, first.text
        cancel = URL + "/" + first.json()["clone"]["clone_id"] + "/cancel"
        assert entered.wait(HANG_GUARD_S)
        assert client.post(URL, headers=HEADERS, json=body).json() == first.json()
        assert (
            client.post(URL, headers=HEADERS, json={**body, "repository": SSH}).status_code == 409
        )
        body["command_id"] = OTHER_COMMAND
        assert client.post(URL, headers=HEADERS, json=body).json()["error"]["code"] == "clone_busy"
        switch = client.post(
            "/api/v2/workspaces/select",
            headers=HEADERS,
            json={"command_id": OTHER_COMMAND, "workspace_id": COMMAND},
        )
        assert switch.status_code == 409 and switch.json()["error"]["code"] == "vault_busy"
        assert client.post(cancel, headers=HEADERS).json()["clone"]["phase"] == "cancelled"
        assert ended.is_set() and not list(parent.iterdir())
        entered.clear()
        ended.clear()
        assert client.post(URL, headers=HEADERS, json=body).status_code == 202
        assert entered.wait(HANG_GUARD_S)
        assert client.post(cancel, headers=HEADERS).status_code == 404
        assert not ended.is_set()
    assert ended.is_set() and not list(parent.iterdir())


def test_no_secret_in_response_or_log(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    clean_git: None,
    caplog: pytest.LogCaptureFixture,
) -> None:
    status = clone.CloneService.status

    def finished(service: clone.CloneService) -> dict[str, Any]:
        service.wait(HANG_GUARD_S)
        return status(service)

    monkeypatch.setattr(clone.CloneService, "status", finished)
    git = MagicMock(side_effect=RuntimeError("private-stderr"))
    monkeypatch.setattr(winproc, "git", git)
    parent = tmp_path / "projects"
    parent.mkdir()
    body = {
        "command_id": COMMAND,
        "repository": f"https://private-token{AT}github.com/a/b",
        "parent": str(parent),
    }
    with TestClient(_p1_app(tmp_path), base_url=BASE) as client:
        bad = client.post(URL, headers=HEADERS, json=body)
        assert bad.status_code == 400 and bad.json()["error"]["code"] == "not_github"
        git.assert_not_called()
        body["repository"] = HTTPS
        started = client.post(URL, headers=HEADERS, json=body)
        assert started.status_code == 202
        final = client.get(URL, headers=HEADERS)
        assert final.json()["clone"]["code"] == "clone_failed"
        assert client.post(URL, headers=HEADERS, json=body).json() == final.json()
        git.assert_called_once()
    assert "private-token" not in bad.text + caplog.text
    assert "private-stderr" not in started.text + final.text + caplog.text


REPOSITORIES = "/api/v2/code/github/repositories"


@pytest.fixture
def listing(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> tuple[TestClient, MagicMock, clone.GhCli]:
    run = MagicMock()
    gh = clone.GhCli(store_at(rig.root), MagicMock(), run=run)
    rig.service._gh = gh
    monkeypatch.setattr(winproc, "find_on_path", lambda *args: rig.root / "fake-gh")
    routes = clone_api.clone_routes(
        rig.service,
        authorized=lambda request: request.headers.get("authorization") == HEADERS["authorization"],
        origins=frozenset({ORIGIN}),
    )
    app = SecurityMiddleware(Starlette(routes=routes), dev=False)
    return TestClient(app, base_url=BASE), run, gh


def test_repository_read(listing: tuple[TestClient, MagicMock, clone.GhCli]) -> None:
    client, run, gh = listing
    assert client.get(REPOSITORIES).status_code == 401
    foreign = {**BEARER, "origin": "https://other.test"}
    assert client.get(REPOSITORIES, headers=foreign).status_code == 403
    assert client.get(REPOSITORIES + "?q=term", headers=HEADERS).status_code == 400
    with gh.slot(), gh.slot():
        assert client.get(REPOSITORIES, headers=HEADERS).json()["error"]["code"] == "overloaded"
    run.assert_not_called()
    row = dict(
        full_name="org/sample",
        private=True,
        fork=False,
        archived=True,
        pushed_at="2026-12-10T10:20:00Z",
    )
    empty = {**row, "full_name": "org/empty", "pushed_at": None}
    newer = {**row, "full_name": "org/newer", "pushed_at": "2026-12-11T01:00:00Z"}

    def read(argv: list[str], *, cwd: Path, timeout: float, env: dict[str, str]) -> MagicMock:
        assert not list(cwd.iterdir())
        assert env["GH_HOST"] == "github.com" and env["GH_PROMPT_DISABLED"] == "1"
        assert timeout == issues.GH_TIMEOUT_S
        assert argv[1:] == [
            "api",
            "user/repos?per_page=100&sort=pushed&affiliation=owner,collaborator,"
            "organization_member",
            "--jq",
            "map({full_name,private,archived,fork,pushed_at})",
        ]
        rows = [
            empty,
            None,
            {**row, "full_name": "org/CON"},
            {**row, "full_name": HTTPS},
            {**row, "private": 1},
            {**row, "fork": "true"},
            {**row, "archived": None},
            {**row, "pushed_at": "2026-99-01T00:00:00Z"},
            {key: value for key, value in row.items() if key != "pushed_at"},
            {**row, "avatar": "secret"},
            newer,
        ]
        return MagicMock(returncode=0, stdout=json.dumps(rows))

    run.side_effect = read
    response = client.get(REPOSITORIES, headers=HEADERS)
    assert response.json() == {"repositories": [newer, row, empty], "full": False}
    assert response.headers["cache-control"] == "no-store"
    run.assert_called_once()
    assert not run.call_args.kwargs["cwd"].exists()


def test_repository_page_full_before_validation(
    listing: tuple[TestClient, MagicMock, clone.GhCli],
) -> None:
    client, run, _ = listing
    rows = [
        dict(full_name=f"org/item{i}", private=False, archived=False, fork=False, pushed_at=None)
        for i in range(99)
    ]
    run.return_value = MagicMock(
        returncode=0, stdout=json.dumps([*rows, {**rows[0], "full_name": "org/.github"}])
    )
    assert client.get(REPOSITORIES, headers=HEADERS).json() == {"repositories": rows, "full": True}


@pytest.mark.parametrize(
    ("exit_code", "code"),
    [(None, "gh_missing"), (4, "gh_signed_out"), (1, "gh_failed"), (0, "gh_invalid_output")],
)
def test_repository_failure(
    listing: tuple[TestClient, MagicMock, clone.GhCli],
    monkeypatch: pytest.MonkeyPatch,
    caplog: pytest.LogCaptureFixture,
    exit_code: int | None,
    code: str,
) -> None:
    client, run, _ = listing
    if exit_code is None:
        monkeypatch.setattr(winproc, "find_on_path", lambda *args: None)
    run.return_value = MagicMock(
        returncode=exit_code, stderr="private-error", stdout="private-data"
    )
    response = client.get(REPOSITORIES, headers=HEADERS)
    assert response.json()["error"]["code"] == code
    assert "private-error" not in response.text + caplog.text
    assert "private-data" not in response.text + caplog.text


def test_repository_disclosure() -> None:
    security = Path(__file__).parents[2] / "docs/security.md"
    assert REPOSITORIES in security.read_text(encoding="utf-8")


def test_clone_disclosures() -> None:
    docs = Path(__file__).parents[2] / "docs"
    security = (docs / "security.md").read_text(encoding="utf-8")
    for term in (
        "code.clone_folder",
        "GIT_ALLOW_PROTOCOL",
        "insteadOf",
        "Git for Windows",
        "small text files",
        "CLAUDE.local.md",
        ".mcp.json",
        ".viki",
        "--no-checkout",
        "/api/v2/code/clone",
    ):
        assert term in security
    assert ".viki-clone-" in (docs / "troubleshooting.md").read_text(encoding="utf-8")


def test_no_restart_selection_ignores_background_work(tmp_path: Path) -> None:
    app, _ = app_at(tmp_path, switch_busy=lambda: True)
    with TestClient(app, base_url=BASE) as client:
        response = client.post(
            "/api/v2/workspaces/select",
            headers=MUTATION,
            json={"command_id": COMMAND, "workspace_id": None},
        )
    assert response.status_code == 200


def test_clone_reads_history_once_before_publish(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    local(monkeypatch, rig.bare({"AGENTS.md": "instructions"}))
    git = winproc.git
    reads = []

    def observe(cwd: Path, *args: str, **kw: Any) -> str:
        if "rev-list" in args:
            reads.append(
                (
                    rig.service.status()["clone"]["phase"],
                    rig.dest.exists(),
                    winproc._UNTRUSTED_GIT.get(),
                    kw["timeout"],
                    callable(kw.get("cancel")),
                    rig.spaces.registration_lock.locked(),
                )
            )
            rig.now += 8
            if kw["timeout"] <= 8:
                raise TimeoutError
        return git(cwd, *args, **kw)

    monkeypatch.setattr(winproc, "git", observe)
    rig.start()
    result = rig.result()
    assert reads == [("writing", False, True, 1800, True, False)]
    assert result["phase"] == "done"
    (row,) = rig.spaces.list(kind="code")
    monkeypatch.setattr(winproc, "git", git)
    normal = workspaces.probe_identity(row.root, git_available=True)
    assert row.identity.git_root_oids == normal.git_root_oids != ()
    assert (
        row.identity.git_common_dir
        == normal.git_common_dir
        == workspaces.root_key(rig.dest / ".git")
    )
    assert row.identity.instruction_hashes == normal.instruction_hashes != {}


def test_a_clone_is_known_by_the_instruction_files_a_project_is(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    names = ("AGENTS.md", ".github/copilot-instructions.md")
    local(monkeypatch, rig.bare({name: f"for {name}" for name in names}))
    rig.start()
    assert rig.result()["phase"] == "done"
    (row,) = rig.spaces.list(kind="code")
    assert set(row.identity.instruction_hashes) == set(names)
    assert row.identity.instruction_hashes == workspaces._instruction_hashes(row.root)


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX link expansion")
def test_a_linked_folder_of_instructions_is_checked_but_is_no_part_of_the_projects(
    tmp_path: Path,
) -> None:
    (tmp_path / "docs").mkdir()
    (tmp_path / "docs/copilot-instructions.md").write_text("words", encoding="utf-8")
    (tmp_path / ".github").symlink_to("docs")
    found = clone._checked(tmp_path, ".github/copilot-instructions.md")
    assert found == tmp_path / "docs/copilot-instructions.md"
    assert clone._check_links(tmp_path) == {}


def test_protocol_lookup_uses_short_timeout(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    run = MagicMock(side_effect=TimeoutError)
    rig.service._gh = clone.GhCli(store_at(rig.root), MagicMock(), run=run)
    monkeypatch.setattr(winproc, "find_on_path", lambda *args: rig.root / "cli")
    git = MagicMock(side_effect=RuntimeError("offline"))
    monkeypatch.setattr(winproc, "git", git)
    rig.start("team/sample")
    rig.result()
    assert run.call_args.kwargs["timeout"] <= 3
    assert git.call_args.kwargs["allowed_protocol"] == "https"


def test_second_cancel_waits_for_git(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    entered, joining, release = threading.Event(), threading.Event(), threading.Event()

    def block(*args: Any, **kw: Any) -> str:
        entered.set()
        assert release.wait(HANG_GUARD_S)
        assert kw["cancel"]()
        raise InterruptedError

    monkeypatch.setattr(winproc, "git", block)
    job = rig.start()
    assert entered.wait(HANG_GUARD_S)
    worker = rig.service._worker
    assert worker is not None
    join = worker.join

    def wait_for_both() -> None:
        if joining.is_set():
            release.set()
        joining.set()
        join(HANG_GUARD_S)

    monkeypatch.setattr(worker, "join", wait_for_both)
    with ThreadPoolExecutor(max_workers=1) as pool:
        first = pool.submit(rig.service.cancel, job["clone_id"])
        try:
            assert joining.wait(HANG_GUARD_S)
            second = rig.service.cancel(job["clone_id"])
            assert second == first.result(timeout=HANG_GUARD_S)
            assert second["clone"]["phase"] == "cancelled"
            assert not list(rig.parent.iterdir())
        finally:
            release.set()


def test_cancel_during_failure_cleanup_is_too_late(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(winproc, "git", MagicMock(side_effect=RuntimeError("sign_in_needed")))
    cleanup = osfs.remove_tree
    entered, release = threading.Event(), threading.Event()

    def cleaning(path: Path) -> None:
        entered.set()
        assert release.wait(HANG_GUARD_S)
        cleanup(path)

    monkeypatch.setattr(osfs, "remove_tree", cleaning)
    job = rig.start()
    try:
        assert entered.wait(HANG_GUARD_S)
        with pytest.raises(CodeError, match="too_late"):
            rig.service.cancel(job["clone_id"])
    finally:
        release.set()
        result = rig.result()
    assert (result["phase"], result["code"]) == ("failed", "sign_in_needed")


def test_close_stops_the_job_before_join(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    entered, closing = threading.Event(), threading.Event()
    stopped = []
    wait = rig.service.wait

    def joining() -> None:
        closing.set()
        wait(HANG_GUARD_S)

    def block(*args: Any, **kw: Any) -> str:
        entered.set()
        assert closing.wait(HANG_GUARD_S)
        stopped.append(kw["cancel"]())
        raise InterruptedError

    monkeypatch.setattr(winproc, "git", block)
    rig.start()
    assert entered.wait(HANG_GUARD_S)
    with monkeypatch.context() as patch:
        patch.setattr(rig.service, "wait", joining)
        rig.service.close()
    assert stopped == [True]
    assert rig.result()["phase"] == "cancelled"


def test_start_refused_after_close(rig: Rig, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(winproc, "git", MagicMock(side_effect=RuntimeError("offline")))
    rig.service.close()
    try:
        with pytest.raises(CodeError, match="clone_busy"):
            rig.start(command=OTHER_COMMAND)
    finally:
        rig.service.wait(HANG_GUARD_S)


async def test_restore_respects_clone_reservation(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    backup = await harness(rig.root / "backup-case")
    restore = BackupRestoreService(rig.spaces, denied_roots=lambda: [])
    entered, release = threading.Event(), threading.Event()

    def block(*args: Any, **kw: Any) -> str:
        entered.set()
        assert release.wait(HANG_GUARD_S)
        raise InterruptedError

    monkeypatch.setattr(winproc, "git", block)
    rig.start()
    try:
        assert entered.wait(HANG_GUARD_S)
        (temp,) = rig.parent.iterdir()
        for target in (rig.dest, temp / "inner"):
            with pytest.raises(BackupRestoreError) as exc:
                await restore.apply(
                    COMMAND if target == rig.dest else OTHER_COMMAND,
                    str(backup.backup),
                    str(target.parent),
                    target.name,
                )
            assert exc.value.code == "overlaps_registration"
            assert not target.exists()
    finally:
        release.set()
        rig.result()


def test_swapped_after_download_never_published_or_deleted(
    rig: Rig, monkeypatch: pytest.MonkeyPatch
) -> None:
    local(monkeypatch, rig.bare({"file": "source"}))
    download = rig.service._download

    def swap(*args: Any) -> Any:
        result = download(*args)
        (temp,) = rig.parent.iterdir()
        temp.rename(rig.root / "original")
        temp.mkdir()
        (temp / "other").touch()
        return result

    monkeypatch.setattr(rig.service, "_download", swap)
    rig.start()
    result = rig.result()
    assert not rig.dest.exists()
    (temp,) = rig.parent.iterdir()
    assert (temp / "other").exists() and result["destination"] == str(temp)
    assert (rig.root / "original/file").read_text(encoding="utf-8") == "source"


@pytest.mark.parametrize(
    "entry",
    [
        "CLAUDE.md",
        "AGENTS.md",
        ".claude",
        ".claude/settings.json",
        ".claude/deep/config",
        "CLAUDE.local.md",
        ".mcp.json",
        ".viki",
        ".viki/vault.json",
        ".viki/deep/config",
        ".github",
        ".github/copilot-instructions.md",
        "claude.md",
        ".Claude/settings.json",
    ],
)
def test_link_chain_never_followed(rig: Rig, monkeypatch: pytest.MonkeyPatch, entry: str) -> None:
    if sys.platform != "win32" and entry.startswith(("claude.", ".Claude")):
        pytest.skip("needs a case-insensitive volume")
    attempted = []
    resolve, read, readlink = Path.resolve, osfs.read_regular, os.readlink

    def guard(path: Path) -> None:
        if path.name.casefold() in (Path(entry).name.casefold(), "hop"):
            attempted.append(path.name)
            raise OSError("unsafe access")

    def resolving(path: Path, *args: Any, **kw: Any) -> Path:
        guard(path)
        return resolve(path, *args, **kw)

    def reading(path: Path, *args: Any, **kw: Any) -> bytes:
        guard(Path(path))
        return read(path, *args, **kw)

    def expanding(path: Any, **kw: Any) -> Any:
        guard(Path(path))
        return readlink(path, **kw)

    def git(cwd: Path, *args: str, **kw: Any) -> str:
        if "checkout" in args:
            path = cwd / entry
            path.parent.mkdir(parents=True, exist_ok=True)
            if sys.platform == "win32":
                link(path, rig.active)
            else:
                (cwd / "hop").symlink_to("../../active")
                path.symlink_to(os.path.relpath(cwd / "hop", path.parent))
        return "1" * 40

    monkeypatch.setattr(winproc, "git", git)
    monkeypatch.setattr(Path, "resolve", resolving)
    monkeypatch.setattr(osfs, "read_regular", reading)
    if sys.platform == "win32":
        monkeypatch.setattr(os, "readlink", expanding)
    rig.start()
    result = rig.result()
    assert not attempted
    assert result["phase"] == "failed" and not list(rig.parent.iterdir())


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX link expansion")
@pytest.mark.parametrize("target", ["//host/share", "/root", "..", "loop", "one/../../outside"])
def test_refuse_link_targets_before_stat(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, target: str
) -> None:
    (tmp_path / "loop").symlink_to(target)
    (tmp_path / "one").mkdir()
    allowed = {tmp_path / "loop", tmp_path / "one"}
    original = Path.lstat
    seen = []

    def checked(path: Path) -> os.stat_result:
        assert path in allowed
        seen.append(path)
        return original(path)

    with monkeypatch.context() as patch:
        patch.setattr(Path, "lstat", checked)
        with pytest.raises(CodeError, match="clone_failed"):
            clone._link_target(tmp_path, tmp_path / "loop")
    assert seen


@pytest.mark.skipif(sys.platform == "win32", reason="POSIX link expansion")
def test_relative_link_expands_before_parent_step(tmp_path: Path) -> None:
    (tmp_path / "deep").mkdir()
    (tmp_path / "deep/sub").mkdir()
    (tmp_path / "deep/file").touch()
    (tmp_path / "alias").symlink_to("deep/sub")
    (tmp_path / "AGENTS.md").symlink_to("alias/../file")
    assert clone._link_target(tmp_path, tmp_path / "AGENTS.md") == tmp_path / "deep/file"
