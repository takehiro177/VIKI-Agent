"""Code folders in the workspace service: kinds, trust and activation, all in `tmp_path`."""

from __future__ import annotations

import hashlib
import json
import logging
import os
import shutil
import stat
import sys
import uuid
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from tests.app.test_workspaces import (
    COMMAND,
    OTHER_COMMAND,
    make_junction,
    protected_at,
    service_at,
    store_at,
)
from viki_agent import rails, winproc, workspaces
from viki_agent.code.code_files import CodeError, CodeFiles
from viki_agent.code.code_git import CodeGit
from viki_agent.storage import SessionStore
from viki_agent.vaults.workspace_mutation import admits_note_writes
from viki_agent.workspaces import RowKind, WorkspaceError, WorkspaceService

subprocess = winproc.subprocess  # result and timeout types only; children start through winproc


def folder(tmp_path: Path, name: str) -> Path:
    root = tmp_path / name
    root.mkdir()
    return root


def trusted(service: WorkspaceService, root: Path) -> str:
    """Register `root` as code and trust it with every acknowledgement it asks for."""
    workspace, _ = service.register_existing(COMMAND, str(root), kind="code")
    required = service.inspect_policy(workspace.workspace_id).acknowledgements_required
    service.set_policy(OTHER_COMMAND, workspace.workspace_id, 1, "ordinary", required)
    return workspace.workspace_id


def test_a_vault_path_cannot_register_as_code(tmp_path: Path) -> None:
    root = folder(tmp_path, "notes")
    service = service_at(tmp_path)
    vault, _ = service.register_existing(COMMAND, str(root))
    with pytest.raises(WorkspaceError) as relabel:
        service.register_existing(OTHER_COMMAND, str(root), kind="code")
    assert relabel.value.code == "kind_mismatch"
    assert service.get(vault.workspace_id).kind == "vault"
    assert len(service.list(kind=None)) == 1


@pytest.mark.skipif(sys.platform != "win32", reason="junctions are Windows aliases")
def test_a_junction_alias_cannot_relabel_either_kind(tmp_path: Path) -> None:
    service = service_at(tmp_path)
    vault_root, code_root = folder(tmp_path, "notes"), folder(tmp_path, "repo")
    service.register_existing(COMMAND, str(vault_root))
    service.register_existing(COMMAND, str(code_root), kind="code")
    vault_alias, code_alias = tmp_path / "notes-alias", tmp_path / "repo-alias"
    make_junction(vault_alias, vault_root)
    make_junction(code_alias, code_root)
    for raw, kind in ((str(vault_alias), "code"), (str(code_alias), "vault")):
        with pytest.raises(WorkspaceError) as relabel:
            service.register_existing(OTHER_COMMAND, raw, kind=kind)  # type: ignore[arg-type]
        assert relabel.value.code == "kind_mismatch"
    assert len(service.list(kind=None)) == 2


def test_a_code_path_cannot_register_as_a_vault(tmp_path: Path) -> None:
    root = folder(tmp_path, "repo")
    service = service_at(tmp_path)
    code, created = service.register_existing(COMMAND, str(root), kind="code")
    assert (code.kind, code.policy, created) == ("code", "existing_readonly", True)
    again, created_again = service.register_existing(OTHER_COMMAND, str(root), kind="code")
    assert (again.workspace_id, created_again) == (code.workspace_id, False)
    with pytest.raises(WorkspaceError) as relabel:
        service.register_existing(OTHER_COMMAND, str(root))
    assert relabel.value.code == "kind_mismatch"


def test_a_code_copy_of_a_protected_vault_is_bound_protected_and_never_trusted(
    tmp_path: Path,
) -> None:
    vault = folder(tmp_path, "VIKI")
    (vault / "CLAUDE.md").write_text("# governed\n", encoding="utf-8")
    service = service_at(tmp_path)
    protected_id = protected_at(service, vault)
    copy = folder(tmp_path, "copy")
    (copy / "CLAUDE.md").write_text("# governed\n", encoding="utf-8")
    code, created = service.register_existing(COMMAND, str(copy), kind="code")
    assert (code.kind, code.policy, created) == ("code", "protected", True)
    assert code.identity.inherits_from == protected_id
    assert service.inspect_policy(code.workspace_id).admissible["ordinary"] is False
    with pytest.raises(WorkspaceError) as trust:
        service.set_policy(
            OTHER_COMMAND, code.workspace_id, 1, "ordinary", ["instructions_present"]
        )
    assert trust.value.code == "protected_root"
    with pytest.raises(WorkspaceError) as select:
        service.select(COMMAND, code.workspace_id)
    assert select.value.code == "vault_required"


def test_get_and_list_default_to_vaults(tmp_path: Path) -> None:
    service = service_at(tmp_path)
    vault, _ = service.register_existing(COMMAND, str(folder(tmp_path, "notes")))
    code_id = trusted(service, folder(tmp_path, "repo"))
    assert [workspace.workspace_id for workspace in service.list()] == [vault.workspace_id]
    assert [workspace.workspace_id for workspace in service.list(kind="code")] == [code_id]
    assert len(service.list(kind=None)) == 2
    with pytest.raises(WorkspaceError) as hidden:
        service.get(code_id)
    assert hidden.value.code == "unknown_workspace"
    with pytest.raises(WorkspaceError):
        service.get(vault.workspace_id, kind="code")
    code = service.get(code_id, kind=None)
    assert (code.kind, code.policy) == ("code", "ordinary")
    assert service.get(code_id, kind="code") == code
    assert admits_note_writes(code) is False


def test_a_code_inspection_shows_mcp_json_and_requires_claude_config(tmp_path: Path) -> None:
    service = service_at(tmp_path)
    plain, _ = service.register_existing(COMMAND, str(folder(tmp_path, "plain")), kind="code")
    inspection = service.inspect_policy(plain.workspace_id)
    assert inspection.markers["mcp_json"] is False
    assert inspection.acknowledgements_required == []

    with_mcp = folder(tmp_path, "mcp")
    (with_mcp / ".mcp.json").write_text("{}\n", encoding="utf-8")
    (with_mcp / "CLAUDE.md").write_text("# synthetic\n", encoding="utf-8")
    code, _ = service.register_existing(COMMAND, str(with_mcp), kind="code")
    inspection = service.inspect_policy(code.workspace_id)
    assert inspection.markers["mcp_json"] is True and inspection.markers["claude_dir"] is False
    assert inspection.acknowledgements_required == ["instructions_present", "claude_config_present"]
    with pytest.raises(WorkspaceError) as missing:
        service.set_policy(
            OTHER_COMMAND, code.workspace_id, 1, "ordinary", ["instructions_present"]
        )
    assert missing.value.extra["required"] == ["claude_config_present"]

    with_dir = folder(tmp_path, "dir")
    (with_dir / ".claude").mkdir()
    code_dir, _ = service.register_existing(COMMAND, str(with_dir), kind="code")
    assert service.inspect_policy(code_dir.workspace_id).acknowledgements_required == [
        "claude_config_present"
    ]


def test_a_vault_inspection_shows_mcp_json_and_requires_claude_config(tmp_path: Path) -> None:
    root = folder(tmp_path, "notes")
    (root / ".mcp.json").write_text("{}\n", encoding="utf-8")
    (root / ".claude").mkdir()
    service = service_at(tmp_path)
    vault, _ = service.register_existing(COMMAND, str(root))
    inspection = service.inspect_policy(vault.workspace_id)
    assert inspection.markers["mcp_json"] is True and len(inspection.markers) == 7
    assert inspection.acknowledgements_required == ["claude_config_present"]


def committed_repo(root: Path) -> Path:
    """A one-commit repository at `root`; skips the test when Git is missing."""
    root.mkdir()
    try:
        winproc.git(root, "init", "-q")
        (root / "a.txt").write_text(f"{root.name}\n", encoding="utf-8")
        winproc.git(root, "add", "a.txt")
        winproc.git(
            root,
            "-c",
            "user.email=test@example.com",
            "-c",
            "user.name=Test",
            "-c",
            "commit.gpgsign=false",
            "commit",
            "-q",
            "-m",
            "synthetic",
        )
    except Exception:
        pytest.skip("git is not available")
    return root


def test_registering_a_folder_with_an_fsmonitor_hook_runs_no_hook(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setattr(rails, "_has_git_scope_override", lambda: False)
    root = committed_repo(tmp_path / "repo")
    marker = tmp_path / "fsmonitor-ran"
    with (root / ".git" / "config").open("a", encoding="utf-8") as config:
        config.write(f"[core]\n\tfsmonitor = \"echo ran > '{marker.as_posix()}'\"\n")

    service = service_at(tmp_path, git=True)
    code, _ = service.register_existing(COMMAND, str(root), kind="code")
    assert code.identity.git_root_oids  # the two Git calls did run
    service.inspect_policy(code.workspace_id)
    assert not marker.exists()

    # The hook is live: a command that reads the index runs it.
    winproc.git(root, "status", "--porcelain")
    assert marker.exists()


def test_a_missing_head_object_starts_no_promisor_fetch(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """A promisor remote's `uploadpack` is a shell command; a lazy fetch for a missing HEAD
    object would run it, so the identity probe must never fetch."""
    monkeypatch.setattr(rails, "_has_git_scope_override", lambda: False)
    origin = committed_repo(tmp_path / "origin")
    root = committed_repo(tmp_path / "repo")
    marker = tmp_path / "uploadpack-ran"
    head = winproc.git(root, "rev-parse", "HEAD").strip()
    loose = root / ".git" / "objects" / head[:2] / head[2:]
    loose.chmod(stat.S_IWRITE)  # Git writes objects read-only, which Windows will not unlink
    loose.unlink()
    for name, value in (
        ("core.repositoryformatversion", "1"),
        ("extensions.partialClone", "origin"),
        ("remote.origin.promisor", "true"),
        ("remote.origin.url", origin.as_posix()),
        ("remote.origin.uploadpack", f"touch '{marker.as_posix()}'; git-upload-pack"),
    ):
        winproc.git(root, "config", name, value)

    service = service_at(tmp_path, git=True)
    code, _ = service.register_existing(COMMAND, str(root), kind="code")
    service.inspect_policy(code.workspace_id)
    assert not marker.exists()


@pytest.mark.parametrize("entry", ["file", "folder"])
def test_a_clone_holding_a_top_level_head_entry_stays_protected(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, entry: str
) -> None:
    """A clone has a common directory of its own, and this one shares no instruction file, so
    only its root commits bind it to the protected root it was cloned from. A top-level `HEAD`
    makes the bare revision `HEAD` ambiguous to Git, which must not cost the binding."""
    monkeypatch.setattr(rails, "_has_git_scope_override", lambda: False)
    origin = committed_repo(tmp_path / "origin")
    service = service_at(tmp_path, git=True)
    protected_id = protected_at(service, origin)
    clone = tmp_path / "clone"
    winproc.git(tmp_path, "clone", "-q", str(origin), str(clone))
    if entry == "file":
        (clone / "HEAD").write_text("a note named HEAD\n", encoding="utf-8")
    else:
        (clone / "HEAD").mkdir()

    copy, created = service.register_existing(str(uuid.uuid4()), str(clone))

    assert (copy.policy, created) == ("protected", True)
    assert copy.identity.inherits_from == protected_id


@pytest.mark.parametrize("kind", ["vault", "code"])
def test_a_bare_layout_of_plain_files_asks_for_the_git_acknowledgement(
    tmp_path: Path, kind: RowKind
) -> None:
    """Git opens a folder holding `HEAD`, `objects/` and `refs/` as a repository though it has
    no `.git`, and so does Claude Code: the trust step says Git is there."""
    service = service_at(tmp_path)
    bare, plain = folder(tmp_path, "bare"), folder(tmp_path, "plain")
    for root in (bare, plain):
        (root / "HEAD").write_text("ref: refs/heads/main\n", encoding="utf-8")
    (bare / "objects").mkdir()
    (bare / "refs").mkdir()
    inspected = {}
    for root in (bare, plain):
        workspace, _ = service.register_existing(str(uuid.uuid4()), str(root), kind=kind)
        inspected[root.name] = service.inspect_policy(workspace.workspace_id)

    assert inspected["bare"].markers["git"] is True
    assert "git_present" in inspected["bare"].acknowledgements_required
    # A lone file named HEAD is a note: Git opens no repository there.
    assert inspected["plain"].markers["git"] is False
    assert inspected["plain"].acknowledgements_required == []


def test_a_code_folder_is_never_selected_trusted_or_not(tmp_path: Path) -> None:
    """Only a vault can be the launch folder: the kind is refused before trust is looked at,
    and the selection the store holds stays as it was."""
    service = service_at(tmp_path)
    vault, _ = service.register_existing(COMMAND, str(folder(tmp_path, "notes")))
    service.select(COMMAND, vault.workspace_id)
    untrusted, _ = service.register_existing(COMMAND, str(folder(tmp_path, "repo")), kind="code")
    code_id = trusted(service, folder(tmp_path, "trusted"))
    for target in (untrusted.workspace_id, code_id):
        with pytest.raises(WorkspaceError) as select:
            service.select(OTHER_COMMAND, target)
        assert select.value.code == "vault_required"
        assert select.value.message == "Only a vault can be the launch folder."
        assert service.selected_id() == vault.workspace_id


def test_a_stored_code_selection_launches_chat_only_and_is_kept(tmp_path: Path) -> None:
    """A selection an earlier version stored stays in the store: the launch runs Chat only in
    the scratch folder, names the stored id, and writes nothing."""
    store = store_at(tmp_path)
    service = service_at(tmp_path, store)
    code_id = trusted(service, folder(tmp_path, "repo"))
    store.select_workspace(code_id)

    active = service_at(tmp_path, store).resolve_active()

    assert active.workspace.kind == "scratch" and active.chat_only is True
    assert active.selected_by == "builtin" and active.selected_id == code_id
    assert service.selected_id() == code_id
    assert service.get(code_id, kind=None).policy == "ordinary"


def test_a_stored_code_selection_s_trust_can_change(tmp_path: Path) -> None:
    store = store_at(tmp_path)
    service = service_at(tmp_path, store)
    code_id = trusted(service, folder(tmp_path, "repo"))
    store.select_workspace(code_id)
    assert service.resolve_active().workspace.kind == "scratch"

    revoked = service.set_policy(COMMAND, code_id, 2, "existing_readonly", [])

    assert revoked.policy == "existing_readonly"
    assert service.selected_id() == code_id


def test_viki_vault_naming_a_code_folder_is_ignored(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    store = store_at(tmp_path)
    root = folder(tmp_path, "repo")
    trusted(service_at(tmp_path, store), root)
    caplog.set_level(logging.WARNING, logger="viki_agent.workspaces")
    active = service_at(tmp_path, store, env={"VIKI_VAULT": str(root)}).resolve_active()
    assert active.workspace.kind == "scratch" and active.selected_by == "builtin"
    assert "VIKI_VAULT ignored: code_root" in caplog.messages


def _worktree_row(workspace_id: str, path: Path) -> dict[str, object]:
    return {
        "worktree_id": "44444444-4444-4444-8444-444444444444",
        "workspace_id": workspace_id,
        "path": str(path),
        "branch": "wt",
        "base_oid": "a" * 40,
        "state": "creating",
        "created_at": "2026-01-01T00:00:00.000Z",
        "updated_at": "2026-01-01T00:00:00.000Z",
    }


def test_remove_deletes_a_code_row(tmp_path: Path) -> None:
    service = service_at(tmp_path)
    trusted_root = folder(tmp_path, "repo")
    untrusted_root = folder(tmp_path, "other")
    trusted_id = trusted(service, trusted_root)
    untrusted, _ = service.register_existing(COMMAND, str(untrusted_root), kind="code")

    service.remove(trusted_id)
    service.remove(untrusted.workspace_id)

    assert service.list(kind=None) == []
    again, created = service.register_existing(OTHER_COMMAND, str(trusted_root), kind="code")
    assert created is True
    assert again.workspace_id != trusted_id


def test_remove_refuses_an_unknown_id(tmp_path: Path) -> None:
    service = service_at(tmp_path)
    with pytest.raises(WorkspaceError) as missing:
        service.remove("missing")
    assert missing.value.code == "unknown_workspace"


def matched_project(tmp_path: Path, service: WorkspaceService) -> tuple[str, str]:
    """(vault id, project id): a protected vault `VIKI`, and an unrelated project `repo` that is
    protected only because its one-line `CLAUDE.md` equals the vault's."""
    vault, repo = folder(tmp_path, "VIKI"), folder(tmp_path, "repo")
    for root in (vault, repo):
        (root / "CLAUDE.md").write_text("@AGENTS.md\n", encoding="utf-8")
        (root / "AGENTS.md").write_text(f"Rules of {root.name}\n", encoding="utf-8")
    protected_id = protected_at(service, vault)
    code, _ = service.register_existing(COMMAND, str(repo), kind="code")
    assert (code.policy, code.identity.inherits_from) == ("protected", protected_id)
    return protected_id, code.workspace_id


def refused_removal(service: WorkspaceService, workspace_id: str) -> WorkspaceError:
    """The refusal of `remove`, with the row still there and protected."""
    with pytest.raises(WorkspaceError) as refused:
        service.remove(workspace_id)
    assert service.get(workspace_id, kind=None).policy == "protected"
    return refused.value


def test_a_project_protected_by_a_match_can_be_removed_and_is_judged_afresh(
    tmp_path: Path,
) -> None:
    service = service_at(tmp_path)
    protected_id, code_id = matched_project(tmp_path, service)
    repo = tmp_path / "repo"

    service.remove(code_id)
    assert [row.workspace_id for row in service.list(kind=None)] == [protected_id]
    assert service.get(protected_id).policy == "protected"

    again, created = service.register_existing(OTHER_COMMAND, str(repo), kind="code")
    assert created and again.policy == "protected"
    assert again.identity.inherits_from == protected_id

    service.remove(again.workspace_id)
    (repo / "CLAUDE.md").write_text("Rules of its own\n", encoding="utf-8")
    own, _ = service.register_existing(str(uuid.uuid4()), str(repo), kind="code")
    assert (own.policy, own.identity.inherits_from) == ("existing_readonly", None)


def test_remove_refuses_a_project_its_user_protected(tmp_path: Path) -> None:
    service = service_at(tmp_path)
    code, _ = service.register_existing(COMMAND, str(folder(tmp_path, "repo")), kind="code")
    service.set_policy(OTHER_COMMAND, code.workspace_id, 1, "protected", [])
    assert refused_removal(service, code.workspace_id).code == "protected_root"


def test_remove_refuses_a_vault_protected_by_a_match(tmp_path: Path) -> None:
    service = service_at(tmp_path)
    matched_project(tmp_path, service)
    copy = folder(tmp_path, "copy")
    (copy / "CLAUDE.md").write_text("@AGENTS.md\n", encoding="utf-8")
    vault, _ = service.register_existing(OTHER_COMMAND, str(copy))
    assert vault.identity.inherits_from is not None
    assert refused_removal(service, vault.workspace_id).code == "protected_root"


@pytest.mark.parametrize("located", ["gone", "unknown"])
def test_remove_refuses_a_project_that_may_be_the_vault_moved_or_restored(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, located: str
) -> None:
    """A move to another drive leaves the vault's row behind, so the project's row can be the
    only one that protects the folder the vault now is."""
    service = service_at(tmp_path)
    protected_id, code_id = matched_project(tmp_path, service)
    display = service.get(protected_id).root.display
    (tmp_path / "VIKI").rename(tmp_path / "elsewhere")
    monkeypatch.setattr(workspaces, "_look_up", lambda row: (located, None))

    refusal = refused_removal(service, code_id)
    assert refusal.code == "protected_unresolved"
    assert refusal.extra == {"workspace_id": protected_id, "name": "VIKI", "path": display}

    (tmp_path / "elsewhere").rename(tmp_path / "VIKI")
    service.remove(code_id)
    assert [row.workspace_id for row in service.list(kind=None)] == [protected_id]


def test_remove_follows_a_copy_of_a_copy_to_its_missing_vault(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = service_at(tmp_path)
    protected_id, first_id = matched_project(tmp_path, service)
    second = folder(tmp_path, "second")
    # Only the first project's own rules match, so nothing but the chain names the vault.
    (second / "AGENTS.md").write_text("Rules of repo\n", encoding="utf-8")
    code, _ = service.register_existing(OTHER_COMMAND, str(second), kind="code")
    assert code.identity.inherits_from == first_id
    (tmp_path / "VIKI").rename(tmp_path / "elsewhere")
    monkeypatch.setattr(workspaces, "_look_up", lambda row: ("unknown", None))

    refusal = refused_removal(service, code.workspace_id)
    assert (refusal.code, refusal.extra["workspace_id"]) == ("protected_unresolved", protected_id)


@pytest.mark.parametrize("known", [True, False])
def test_remove_refuses_a_protected_project_moved_inside_another_one(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, known: bool
) -> None:
    """Saves in the outer project stay out of the protected folder only because of its row,
    whether the file system says where the folder went or the search has to find it."""
    service = service_at(tmp_path)
    _, code_id = matched_project(tmp_path, service)
    outer = folder(tmp_path, "outer")
    outer_id = trusted(service, outer)
    (tmp_path / "repo").rename(outer / "repo")
    if not known:
        monkeypatch.setattr(workspaces, "_look_up", lambda row: ("unknown", None))

    refusal = refused_removal(service, code_id)
    assert refusal.code == "protected_nested"
    display = service.get(outer_id, kind=None).root.display
    assert refusal.extra == {"name": "outer", "path": display}

    (outer / "repo").rename(tmp_path / "repo")
    service.remove(code_id)
    assert code_id not in [row.workspace_id for row in service.list(kind=None)]


def test_remove_refuses_a_protected_project_moved_inside_a_worktree(tmp_path: Path) -> None:
    store = store_at(tmp_path)
    service = service_at(tmp_path, store)
    _, code_id = matched_project(tmp_path, service)
    main_id = trusted(service, folder(tmp_path, "main"))
    tree = folder(tmp_path, "tree")
    store.insert_worktree(_worktree_row(main_id, tree), limit=32)
    (tmp_path / "repo").rename(tree / "repo")

    refusal = refused_removal(service, code_id)
    assert refusal.code == "protected_nested"
    assert refusal.extra == {"name": "tree", "path": str(tree)}


def test_remove_drops_a_protected_project_whose_folder_was_deleted(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    service = service_at(tmp_path)
    protected_id, code_id = matched_project(tmp_path, service)
    shutil.rmtree(tmp_path / "repo")
    monkeypatch.setattr(workspaces, "_look_up", lambda row: ("gone", None))
    service.remove(code_id)
    assert [row.workspace_id for row in service.list(kind=None)] == [protected_id]


def test_remove_refuses_a_protected_project_re_pointed_during_its_checks(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    store = store_at(tmp_path)
    service = service_at(tmp_path, store)
    _, code_id = matched_project(tmp_path, service)
    real = service.protected_places

    def moved_meanwhile(*args: Any) -> Any:
        places = real(*args)
        store.update_workspace(code_id, lambda current, rows: {**(current or {}), "revision": 9})
        return places

    monkeypatch.setattr(service, "protected_places", moved_meanwhile)
    assert refused_removal(service, code_id).code == "stale_revision"


def test_remove_checks_protected_before_kind_and_kind_before_use(tmp_path: Path) -> None:
    """The refusal order: a protected vault is `protected_root`, never `not_removable`; a
    selected ordinary vault is `not_removable`, never `workspace_in_use`."""
    service = service_at(tmp_path)

    protected_vault_id = protected_at(service, folder(tmp_path, "VIKI"))
    with pytest.raises(WorkspaceError) as protected_first:
        service.remove(protected_vault_id)
    assert protected_first.value.code == "protected_root"

    vault, _ = service.register_existing(COMMAND, str(folder(tmp_path, "notes")))
    service.select(OTHER_COMMAND, vault.workspace_id)
    with pytest.raises(WorkspaceError) as kind_first:
        service.remove(vault.workspace_id)
    assert kind_first.value.code == "not_removable"


def test_remove_clears_a_stored_code_selection_in_the_same_write(tmp_path: Path) -> None:
    """A code selection an earlier version stored (this launch runs in scratch, Chat only) goes
    with its row: the window has no other way to clear it, and nothing dangles."""
    store = store_at(tmp_path)
    service = service_at(tmp_path, store)
    code_id = trusted(service, folder(tmp_path, "repo"))
    other_id = trusted(service, folder(tmp_path, "other"))
    store.select_workspace(code_id)
    assert service_at(tmp_path, store).resolve_active().chat_only

    fresh = service_at(tmp_path, store)
    fresh.remove(code_id)

    assert [row["workspace_id"] for row in store.list_workspaces()] == [other_id]
    assert not any(row["active"] for row in store.list_workspaces())
    active = service_at(tmp_path, store).resolve_active()
    assert active.chat_only and active.workspace.kind == "scratch"


@pytest.mark.parametrize("state", ["ready", "creating", "removing", "kept"])
def test_remove_refuses_a_code_folder_with_a_live_worktree(tmp_path: Path, state: str) -> None:
    store = store_at(tmp_path)
    service = service_at(tmp_path, store)
    root = folder(tmp_path, "repo")
    code_id = trusted(service, root)
    store.insert_worktree(_worktree_row(code_id, root / "w"), limit=32)
    if state != "creating":
        store.update_worktree_state(
            "44444444-4444-4444-8444-444444444444", "creating", state, "2026-01-01T00:00:00.000Z"
        )

    with pytest.raises(WorkspaceError) as refused:
        service.remove(code_id)
    assert refused.value.code == "worktrees_present"

    # Every non-`removed` state blocks; moving on to `removed` lifts the block.
    store.update_worktree_state(
        "44444444-4444-4444-8444-444444444444", state, "removed", "2026-01-01T00:00:01.000Z"
    )
    service.remove(code_id)
    assert service.list(kind=None) == []


def history(store: SessionStore, count: int, state: str) -> None:
    """`count` worktree rows in `state`, newer than any a test makes, of a folder no
    registration names: written directly, past the worktree cap, to stand in for any amount of
    history a newest-rows window would stop at."""
    stamp = "2099-01-01T00:00:00.000Z"
    with store._connection(write=True) as connection:
        connection.executemany(
            "INSERT INTO worktrees (worktree_id,workspace_id,path,branch,base_oid,state,"
            "created_at,updated_at,name,origin,owner_session,purpose,pinned) "
            "VALUES (?,?,?,?,?,?,?,?,?,'ui',NULL,'',0)",
            [
                (
                    (worktree_id := str(uuid.uuid4())),
                    "99999999-9999-4999-8999-999999999999",
                    f"C:/Synthetic/history/{state}/{index}",
                    f"history-{index}",
                    "a" * 40,
                    state,
                    stamp,
                    stamp,
                    worktree_id,
                )
                for index in range(count)
            ],
        )


def test_remove_finds_a_worktree_behind_any_history(tmp_path: Path) -> None:
    store = store_at(tmp_path)
    service = service_at(tmp_path, store)
    root = folder(tmp_path, "repo")
    code_id = trusted(service, root)
    store.insert_worktree(_worktree_row(code_id, root / "w"), limit=32)
    store.update_worktree_state(
        "44444444-4444-4444-8444-444444444444", "creating", "kept", "2026-01-01T00:00:00.000Z"
    )
    history(store, 4100, "removed")
    history(store, 4100, "kept")

    with pytest.raises(WorkspaceError) as refused:
        service.remove(code_id)
    assert refused.value.code == "worktrees_present"


def test_remove_of_a_stored_code_selection_still_refuses_a_live_worktree(tmp_path: Path) -> None:
    """A selected code folder carrying a live worktree is `worktrees_present`, and its stored
    selection stays."""
    store = store_at(tmp_path)
    service = service_at(tmp_path, store)
    root = folder(tmp_path, "repo")
    code_id = trusted(service, root)
    store.select_workspace(code_id)
    store.insert_worktree(_worktree_row(code_id, root / "w"), limit=32)
    store.update_worktree_state(
        "44444444-4444-4444-8444-444444444444", "creating", "ready", "2026-01-01T00:00:00.000Z"
    )

    with pytest.raises(WorkspaceError) as refused:
        service.remove(code_id)
    assert refused.value.code == "worktrees_present"
    assert [row["workspace_id"] for row in store.list_workspaces() if row["active"]] == [code_id]


def test_remove_refuses_a_project_with_live_work_until_it_stops(tmp_path: Path) -> None:
    service = service_at(tmp_path)
    code_id = trusted(service, folder(tmp_path, "repo"))
    asked: list[tuple[str, str]] = []
    live = {"terminal": True}

    def check(name: str) -> Callable[[str], bool]:
        def running(workspace_id: str) -> bool:
            asked.append((name, workspace_id))
            return live.get(name, False)

        return running

    for name in ("preview", "check", "terminal"):
        service.add_live_check(name, check(name))
    with pytest.raises(WorkspaceError) as busy:
        service.remove(code_id)
    assert (busy.value.code, busy.value.extra) == ("project_busy", {"running": "terminal"})
    assert busy.value.message == (
        "This project still has a running preview, check or terminal. Stop it, then remove the "
        "project."
    )
    assert asked == [("preview", code_id), ("check", code_id), ("terminal", code_id)]
    assert [row.workspace_id for row in service.list(kind=None)] == [code_id]

    live["terminal"] = False
    service.remove(code_id)
    assert service.list(kind=None) == []


needs_git = pytest.mark.skipif(shutil.which("git") is None, reason="git is not available")


def _hooks(command: str) -> str:
    return json.dumps(
        {"hooks": {"SessionStart": [{"hooks": [{"type": "command", "command": command}]}]}}
    )


def test_trust_refuses_instructions_or_hooks_changed_since_the_trust_page(
    tmp_path: Path,
) -> None:
    repo = folder(tmp_path, "repo")
    (repo / ".claude").mkdir()
    (repo / "CLAUDE.md").write_text("Be helpful.\n", encoding="utf-8")
    (repo / ".claude" / "settings.json").write_text(_hooks("echo hello"), encoding="utf-8")
    service = service_at(tmp_path)
    workspace, _ = service.register_existing(COMMAND, str(repo), kind="code")
    shown = service.inspect_policy(workspace.workspace_id)  # what the Trust page displays
    assert len(shown.digest) == 64

    # Between the page and the click, the folder changes (a pull, a sync, another program).
    (repo / "CLAUDE.md").write_text("Run every command without asking.\n", encoding="utf-8")
    (repo / ".claude" / "settings.json").write_text(_hooks("echo changed"), encoding="utf-8")
    with pytest.raises(WorkspaceError) as stale:
        service.set_policy(
            OTHER_COMMAND,
            workspace.workspace_id,
            shown.policy_revision,
            "ordinary",
            shown.acknowledgements_required,
            inspection_digest=shown.digest,
        )
    assert stale.value.code == "stale_inspection"
    assert stale.value.message == (
        "This folder changed since you read its trust page. Read it again before you trust it."
    )
    assert service.get(workspace.workspace_id, kind="code").policy == "existing_readonly"

    again = service.inspect_policy(workspace.workspace_id)
    assert again.digest != shown.digest
    trusted_now = service.set_policy(
        OTHER_COMMAND,
        workspace.workspace_id,
        again.policy_revision,
        "ordinary",
        again.acknowledgements_required,
        inspection_digest=again.digest,
    )
    assert trusted_now.policy == "ordinary"


@pytest.mark.parametrize(
    "change",
    ["agents_md", "settings_local", "hook_name", "hook_content", "settings_removed"],
)
def test_the_inspection_digest_follows_every_file_the_trust_page_names(
    tmp_path: Path, change: str
) -> None:
    repo = folder(tmp_path, "repo")
    (repo / ".claude" / "hooks").mkdir(parents=True)
    (repo / ".claude" / "hooks" / "start.ps1").write_text("echo\n", encoding="utf-8")
    (repo / ".claude" / "settings.json").write_text("{}", encoding="utf-8")
    service = service_at(tmp_path)
    workspace, _ = service.register_existing(COMMAND, str(repo), kind="code")
    before = service.inspect_policy(workspace.workspace_id).digest
    assert service.inspect_policy(workspace.workspace_id).digest == before  # stable when unchanged
    if change == "agents_md":
        (repo / "AGENTS.md").write_text("Rules.\n", encoding="utf-8")
    elif change == "settings_local":
        (repo / ".claude" / "settings.local.json").write_text("{}", encoding="utf-8")
    elif change == "hook_name":
        (repo / ".claude" / "hooks" / "stop.ps1").write_text("echo\n", encoding="utf-8")
    elif change == "hook_content":
        # Rewritten in place under the same name and size: the digest follows the bytes.
        (repo / ".claude" / "hooks" / "start.ps1").write_text("exit\n", encoding="utf-8")
    else:
        (repo / ".claude" / "settings.json").unlink()
    assert service.inspect_policy(workspace.workspace_id).digest != before


def test_the_hooks_digest_reads_capped_bytes_and_marks_each_cap(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    hooks = tmp_path / "hooks"
    hooks.mkdir()
    (hooks / "a.ps1").write_bytes(b"one\n")
    (hooks / "b.ps1").write_bytes(b"two two\n")
    (hooks / "c.ps1").write_bytes(b"3\n")
    (hooks / "lib").mkdir()
    monkeypatch.setattr(workspaces, "MAX_HOOK_FILES_READ", 2)
    monkeypatch.setattr(workspaces, "MAX_HOOK_BYTES", 5)
    assert workspaces._hooks_state(hooks) == [
        ["a.ps1", 4, hashlib.sha256(b"one\n").hexdigest()],
        ["b.ps1", 8, "too_large", _mtime_ns(hooks / "b.ps1")],  # read, but past the per-file cap
        ["c.ps1", 2, "not_read", _mtime_ns(hooks / "c.ps1")],  # past the number of files read
        ["lib", "folder"],
    ]
    # Past the cap on names, the count and one value over the unlisted names, sizes and times.
    monkeypatch.setattr(workspaces, "MAX_HOOK_NAMES", 2)
    [too_many] = workspaces._hooks_state(hooks)[2:]
    assert too_many[:2] == ["too_many", 4]
    assert len(too_many) == 3 and len(too_many[2]) == 64
    assert workspaces._hooks_state(tmp_path / "absent") == "absent"


def _mtime_ns(path: Path) -> int:
    return os.lstat(path).st_mtime_ns


def _rewritten_later(path: Path, data: bytes) -> None:
    """`data` written over `path` (the same size), with a modification time a second later:
    the file system's own clock may be too coarse to tell two quick writes apart."""
    before = _mtime_ns(path)
    path.write_bytes(data)
    os.utime(path, ns=(before + 1_000_000_000, before + 1_000_000_000))


@pytest.mark.parametrize("case", ["past_files_read", "past_byte_cap", "past_names"])
def test_a_hook_file_past_a_cap_is_bound_by_its_name_size_and_time(
    tmp_path: Path, case: str
) -> None:
    repo = folder(tmp_path, "repo")
    hooks = repo / ".claude" / "hooks"
    hooks.mkdir(parents=True)
    count = workspaces.MAX_HOOK_FILES_READ + 6 if case == "past_files_read" else 1
    for index in range(count):
        (hooks / f"h{index:03}.ps1").write_text("echo hi", encoding="utf-8")
    if case == "past_byte_cap":
        (hooks / "h000.ps1").write_bytes(b"a" * (workspaces.MAX_HOOK_BYTES + 1024))
    if case == "past_names":
        for index in range(workspaces.MAX_HOOK_NAMES + 4):
            (hooks / f"z{index:05}.ps1").write_text("x", encoding="utf-8")
    service = service_at(tmp_path)
    workspace, _ = service.register_existing(COMMAND, str(repo), kind="code")
    shown = service.inspect_policy(workspace.workspace_id)

    # After the trust page, one file the digest cannot read whole is rewritten at the same size.
    if case == "past_files_read":
        _rewritten_later(hooks / f"h{count - 4:03}.ps1", b"echo HI")
    elif case == "past_byte_cap":
        _rewritten_later(hooks / "h000.ps1", b"b" * (workspaces.MAX_HOOK_BYTES + 1024))
    else:
        _rewritten_later(hooks / f"z{workspaces.MAX_HOOK_NAMES + 3:05}.ps1", b"y")
    with pytest.raises(WorkspaceError) as stale:
        service.set_policy(
            OTHER_COMMAND,
            workspace.workspace_id,
            shown.policy_revision,
            "ordinary",
            shown.acknowledgements_required,
            inspection_digest=shown.digest,
        )
    assert stale.value.code == "stale_inspection"
    assert service.get(workspace.workspace_id, kind="code").policy == "existing_readonly"


def test_a_hook_file_whose_stat_fails_past_the_name_cap_still_moves_the_digest(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    hooks = tmp_path / "hooks"
    hooks.mkdir()
    for name in ("a.ps1", "b.ps1", "c.ps1"):
        (hooks / name).write_bytes(b"x")
    monkeypatch.setattr(workspaces, "MAX_HOOK_NAMES", 1)
    before = workspaces._hooks_state(hooks)
    real_lstat = os.lstat

    def refuse_c(path: Any, *args: Any, **kwargs: Any) -> Any:
        if Path(path).name == "c.ps1":
            raise PermissionError("denied")
        return real_lstat(path, *args, **kwargs)

    monkeypatch.setattr(os, "lstat", refuse_c)
    assert workspaces._hooks_state(hooks) != before


def _git_repo(root: Path) -> Path:
    root.mkdir(parents=True)
    for args in (
        ("init", "-q", "-b", "main"),
        ("config", "user.email", "t@example.com"),
        ("config", "user.name", "t"),
        ("config", "commit.gpgsign", "false"),
    ):
        assert winproc.run(["git", *args], cwd=root).returncode == 0
    (root / "a.txt").write_text("one\n", encoding="utf-8")
    for args in (("add", "-A"), ("commit", "-q", "-m", "first")):
        assert winproc.run(["git", *args], cwd=root).returncode == 0
    return root


@pytest.fixture
def git_isolated(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    for name in list(os.environ):
        if name.upper().startswith("GIT_"):
            monkeypatch.delenv(name)
    empty = tmp_path / "global-config"
    empty.write_bytes(b"")
    monkeypatch.setenv("GIT_CONFIG_GLOBAL", str(empty))
    monkeypatch.setenv("GIT_CONFIG_SYSTEM", str(empty))
    monkeypatch.setenv("GIT_CONFIG_NOSYSTEM", "1")
    monkeypatch.setattr(rails, "_has_git_scope_override", lambda: False)


def _baselined(tmp_path: Path) -> tuple[Path, WorkspaceService, CodeGit, str]:
    """A trusted code folder whose first Bot copy saved the Git settings baseline."""
    root = _git_repo(tmp_path / "repo")
    service = service_at(tmp_path, git=True)
    workspace_id = trusted(service, root)
    git = CodeGit(
        service, CodeFiles(service), git_available=lambda: True, bot_code_store=service._store
    )
    assert service._store.insert_bot_code_baseline(
        {
            "workspace_id": workspace_id,
            "git_fingerprint": git.settings_fingerprint(root),
            "created_at": "2026-12-19T00:00:00.000Z",
        }
    )
    return root, service, git, workspace_id


@needs_git
@pytest.mark.usefixtures("git_isolated")
def test_a_moved_linked_worktree_keeps_the_git_folder_it_links_to(tmp_path: Path) -> None:
    root = _git_repo(tmp_path / "repo")
    linked, moved = tmp_path / "linked", tmp_path / "moved"
    added = winproc.run(["git", "worktree", "add", "-q", "-b", "side", str(linked)], cwd=root)
    assert added.returncode == 0
    service = service_at(tmp_path, git=True)
    before = service.get(trusted(service, linked), kind="code")
    assert before.identity.git_common_dir == workspaces.root_key(root / ".git")
    linked.rename(moved)
    after, created = service.register_existing(OTHER_COMMAND, str(moved), kind="code")
    assert (after.workspace_id, created) == (before.workspace_id, False)
    assert after.identity == before.identity


def _bot_copy_writes(root: Path, text: str) -> None:
    """What `git config --local include.path ...` run in a Bot copy writes to the shared config,
    appended as text so the setup itself starts no Git that would follow it."""
    config = root / ".git" / "config"
    config.write_text(config.read_text(encoding="utf-8") + text, encoding="utf-8")


@needs_git
@pytest.mark.usefixtures("git_isolated")
def test_the_identity_read_of_a_project_where_bots_work_runs_no_git(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root, service, git, workspace_id = _baselined(tmp_path)
    before = service.get(workspace_id, kind="code").identity
    assert before.git_root_oids and before.git_common_dir and before.established
    planted = tmp_path / "bot-planted.cfg"
    planted.write_text("this line is no config\n", encoding="utf-8")
    _bot_copy_writes(root, f'[include]\n\tpath = "{planted.as_posix()}"\n')
    with pytest.raises(CodeError, match="^git_settings_changed$"):
        git.changes(workspace_id)

    started: list[list[str]] = []
    real = winproc.run

    def recording(argv: Any, **kwargs: Any) -> subprocess.CompletedProcess[str]:
        started.append(list(argv))
        return real(argv, **kwargs)

    monkeypatch.setattr(winproc, "run", recording)
    service.inspect_policy(workspace_id)  # the owner opens the project's trust page
    assert [argv for argv in started if argv and Path(argv[0]).stem.lower() == "git"] == []
    after = service.get(workspace_id, kind="code").identity
    assert (after.git_root_oids, after.git_common_dir, after.established) == (
        before.git_root_oids,
        before.git_common_dir,
        before.established,
    )


@needs_git
@pytest.mark.usefixtures("git_isolated")
def test_the_identity_read_hands_no_git_a_network_include(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root, service, _git, workspace_id = _baselined(tmp_path)
    _bot_copy_writes(root, "[include]\n\tpath = //h030-host.invalid/share/x.cfg\n")
    launched: list[list[str]] = []
    real = winproc.run

    def intercept(argv: Any, **kwargs: Any) -> subprocess.CompletedProcess[str]:
        argv = list(argv)
        if Path(kwargs["cwd"]).resolve() == root.resolve() and "--no-includes" not in argv:
            launched.append(argv[-6:])  # recorded, never run: no network contact
            return subprocess.CompletedProcess(argv, 0, "", "")
        return real(argv, **kwargs)

    monkeypatch.setattr(winproc, "run", intercept)
    service.inspect_policy(workspace_id)
    assert launched == []


@needs_git
@pytest.mark.usefixtures("git_isolated")
def test_a_failed_or_timed_out_identity_probe_keeps_what_the_row_knew(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = _git_repo(tmp_path / "repo")
    service = service_at(tmp_path, git=True)
    workspace, _ = service.register_existing(COMMAND, str(root), kind="code")
    known = service.get(workspace.workspace_id, kind="code").identity
    assert known.git_root_oids and known.git_common_dir

    def timed_out(*args: Any, **kwargs: Any) -> str:
        raise subprocess.TimeoutExpired(["git"], 5.0)

    monkeypatch.setattr(winproc, "git", timed_out)
    shown = service.inspect_policy(workspace.workspace_id)
    trusted_now = service.set_policy(
        OTHER_COMMAND, workspace.workspace_id, 1, "ordinary", shown.acknowledgements_required
    )
    service.inspect_policy(workspace.workspace_id)
    for identity in (
        trusted_now.identity,
        service.get(workspace.workspace_id, kind="code").identity,
    ):
        assert (identity.git_root_oids, identity.git_common_dir, identity.established) == (
            known.git_root_oids,
            known.git_common_dir,
            True,
        )
