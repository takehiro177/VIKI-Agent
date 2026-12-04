"""Code folders in the workspace service: kinds, trust and activation, all in `tmp_path`."""

from __future__ import annotations

import logging
import stat
import sys
import uuid
from pathlib import Path

import pytest

from tests.app.test_workspaces import (
    COMMAND,
    OTHER_COMMAND,
    make_junction,
    protected_at,
    service_at,
    store_at,
)
from viki_agent import rails, winproc
from viki_agent.storage import SessionStore
from viki_agent.vaults.workspace_mutation import admits_note_writes
from viki_agent.workspaces import RowKind, WorkspaceError, WorkspaceService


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


# --- no relabelling ---------------------------------------------------------------------------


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


# --- vault services never see a code folder ---------------------------------------------------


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


# --- trust acknowledgements -------------------------------------------------------------------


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


# --- untrusted runs nothing -----------------------------------------------------------------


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


# --- a code selection stored by an earlier version ----------------------------------------------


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


# --- removing a code folder -------------------------------------------------------------------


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


def test_remove_refuses_a_protected_code_row_and_leaves_it_and_its_vault_untouched(
    tmp_path: Path,
) -> None:
    vault = folder(tmp_path, "VIKI")
    (vault / "CLAUDE.md").write_text("# governed\n", encoding="utf-8")
    service = service_at(tmp_path)
    protected_id = protected_at(service, vault)
    copy = folder(tmp_path, "copy")
    (copy / "CLAUDE.md").write_text("# governed\n", encoding="utf-8")
    code, _ = service.register_existing(COMMAND, str(copy), kind="code")
    assert code.policy == "protected"

    with pytest.raises(WorkspaceError) as refused:
        service.remove(code.workspace_id)
    assert refused.value.code == "protected_root"

    after = service.get(code.workspace_id, kind=None)
    assert after.policy == "protected" and after.identity.inherits_from == protected_id
    assert service.get(protected_id, kind=None).policy == "protected"
    assert len(service.list(kind=None)) == 2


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
