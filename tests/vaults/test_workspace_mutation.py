from __future__ import annotations

import uuid
from collections.abc import Callable
from dataclasses import replace
from pathlib import Path

import pytest

from tests.app.test_workspaces import COMMAND, protected_at, service_at
from tests.workspace_code.test_workspaces_code import folder, trusted
from viki_agent.domain import CanonicalRoot, RootIdentity, Workspace
from viki_agent.vault_storage import VaultBootstrap
from viki_agent.vaults.vault_mutation import MutationError
from viki_agent.vaults.workspace_mutation import WorkspaceMutationResolver, admits_note_writes
from viki_agent.workspaces import (
    RowKind,
    WorkspaceError,
    WorkspaceService,
    probe_identity,
    root_key,
)


def _identity(
    *,
    oid: str | None = None,
    common: str | None = None,
    instruction: str | None = None,
    inherits_from: str | None = None,
) -> RootIdentity:
    return RootIdentity(
        (oid,) if oid else (),
        common,
        {"CLAUDE.md": instruction} if instruction else {},
        bool(oid or common),
        inherits_from,
        "2026-09-21T00:00:00.000Z",
    )


def _workspace(
    root: Path,
    *,
    policy: str = "ordinary",
    identity: RootIdentity | None = None,
) -> Workspace:
    resolved = root.resolve()
    info = resolved.stat()
    return Workspace(
        str(uuid.uuid4()),
        "vault",
        CanonicalRoot(
            root_key(resolved),
            str(resolved),
            f"{info.st_dev}:{info.st_ino}",
            False,
        ),
        "scratch",
        policy,  # type: ignore[arg-type]
        4,
        7,
        "created",
        "unknown",
        None,
        identity or _identity(),
        None,
        "complete",
        True,
        "2026-09-21T00:00:00.000Z",
        "2026-09-21T00:00:00.000Z",
    )


class _Workspaces:
    def __init__(self, workspace: Workspace, *others: Workspace) -> None:
        self.workspace = workspace
        self.others = list(others)
        self.gets = 0

    def get(self, workspace_id: str, *, kind: RowKind | None = "vault") -> Workspace:
        self.gets += 1
        if workspace_id != self.workspace.workspace_id:
            raise AssertionError("unexpected workspace")
        if kind is not None and self.workspace.kind != kind:
            raise WorkspaceError("unknown_workspace")  # as `WorkspaceService.get` does
        return self.workspace

    def current_root(self, workspace: Workspace) -> CanonicalRoot | None:
        return workspace.root

    def list(self, *, kind: str | None = "vault") -> list[Workspace]:
        rows = [self.workspace, *self.others]
        return [row for row in rows if kind is None or row.kind == kind]


class _UnavailableRoot(_Workspaces):
    def current_root(self, workspace: Workspace) -> CanonicalRoot | None:
        return None


def _resolver(workspaces: _Workspaces) -> WorkspaceMutationResolver:
    return WorkspaceMutationResolver(workspaces, git_available=lambda: False)


def test_exact_ordinary_complete_workspace_is_admitted(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    workspace = _workspace(tmp_path)
    workspaces = _Workspaces(workspace)
    monkeypatch.setattr(
        "viki_agent.vaults.workspace_mutation.probe_identity",
        lambda *_args, **_kwargs: _identity(),
    )

    admitted = _resolver(workspaces)(
        workspace.workspace_id, workspace.policy_revision, workspace.root.physical_id
    )
    assert admitted.workspace_id == workspace.workspace_id
    assert admitted.path == tmp_path.resolve()
    assert workspaces.gets == 2


@pytest.mark.parametrize(
    "change",
    [
        {"policy": "protected"},
        {"persistent": False},
        {"bootstrap": "pending"},
        {"bootstrap": "none"},
    ],
)
def test_nonordinary_or_incomplete_workspace_is_refused(
    tmp_path: Path, change: dict[str, object]
) -> None:
    workspace = replace(_workspace(tmp_path), **change)  # type: ignore[arg-type]
    with pytest.raises(MutationError, match="ordinary_workspace_required"):
        _resolver(_Workspaces(workspace))(
            workspace.workspace_id, workspace.policy_revision, workspace.root.physical_id
        )


@pytest.mark.parametrize("kind", ["vault", "scratch"])
@pytest.mark.parametrize("policy", ["ordinary", "existing_readonly", "protected"])
@pytest.mark.parametrize("persistent", [True, False])
@pytest.mark.parametrize("bootstrap", ["complete", "pending", "none"])
def test_note_writes_are_admitted_only_for_an_ordinary_complete_persistent_vault(
    tmp_path: Path, kind: str, policy: str, persistent: bool, bootstrap: str
) -> None:
    workspace = replace(
        _workspace(tmp_path),
        kind=kind,  # type: ignore[arg-type]
        policy=policy,  # type: ignore[arg-type]
        persistent=persistent,
        bootstrap=bootstrap,  # type: ignore[arg-type]
    )
    expected = (kind, policy, persistent, bootstrap) == ("vault", "ordinary", True, "complete")
    assert admits_note_writes(workspace) is expected
    # The resolver's gate refuses exactly the workspaces the predicate does not admit.
    refused = False
    try:
        WorkspaceMutationResolver._require_expected(  # pyright: ignore[reportPrivateUsage]
            workspace, workspace.policy_revision, workspace.root.physical_id
        )
    except MutationError as exc:
        assert exc.code == "ordinary_workspace_required"
        refused = True
    assert refused is not expected


@pytest.mark.parametrize("wrong", ["revision", "physical"])
def test_expected_snapshot_must_match(tmp_path: Path, wrong: str) -> None:
    workspace = _workspace(tmp_path)
    with pytest.raises(MutationError, match="workspace_changed"):
        _resolver(_Workspaces(workspace))(
            workspace.workspace_id,
            workspace.policy_revision + (wrong == "revision"),
            "wrong" if wrong == "physical" else workspace.root.physical_id,
        )


def test_current_root_deny_or_identity_failure_is_refused(tmp_path: Path) -> None:
    workspace = _workspace(tmp_path)
    with pytest.raises(MutationError, match="workspace_changed"):
        _resolver(_UnavailableRoot(workspace))(
            workspace.workspace_id, workspace.policy_revision, workspace.root.physical_id
        )


def test_protected_overlap_or_alias_is_refused(tmp_path: Path) -> None:
    ordinary_root = tmp_path / "ordinary"
    ordinary_root.mkdir()
    workspace = _workspace(ordinary_root)
    protected = replace(
        _workspace(tmp_path, policy="protected"),
        root=replace(_workspace(tmp_path, policy="protected").root, physical_id="other"),
    )
    with pytest.raises(MutationError, match="ordinary_workspace_required"):
        _resolver(_Workspaces(workspace, protected))(
            workspace.workspace_id, workspace.policy_revision, workspace.root.physical_id
        )

    alias = replace(
        protected,
        root=replace(
            protected.root,
            key="x:\\elsewhere",
            physical_id=workspace.root.physical_id,
        ),
    )
    with pytest.raises(MutationError, match="ordinary_workspace_required"):
        _resolver(_Workspaces(workspace, alias))(
            workspace.workspace_id, workspace.policy_revision, workspace.root.physical_id
        )


@pytest.mark.parametrize("evidence", ["stored", "live"])
def test_protected_identity_evidence_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, evidence: str
) -> None:
    ordinary_root = tmp_path / "ordinary"
    protected_root = tmp_path / "protected"
    ordinary_root.mkdir()
    protected_root.mkdir()
    shared = "a" * 64
    stored = _identity(instruction=shared) if evidence == "stored" else _identity()
    live = _identity(oid=shared) if evidence == "live" else _identity()
    protected_identity = (
        _identity(instruction=shared) if evidence == "stored" else _identity(oid=shared)
    )
    workspace = _workspace(ordinary_root, identity=stored)
    protected = _workspace(protected_root, policy="protected", identity=protected_identity)
    monkeypatch.setattr(
        "viki_agent.vaults.workspace_mutation.probe_identity",
        lambda *_args, **_kwargs: live,
    )
    with pytest.raises(MutationError, match="ordinary_workspace_required"):
        _resolver(_Workspaces(workspace, protected))(
            workspace.workspace_id, workspace.policy_revision, workspace.root.physical_id
        )


def test_a_protected_code_folder_sharing_identity_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    ordinary_root = tmp_path / "ordinary"
    code_root = tmp_path / "code"
    ordinary_root.mkdir()
    code_root.mkdir()
    shared = _identity(instruction="a" * 64)
    workspace = _workspace(ordinary_root, identity=shared)
    protected_code = replace(
        _workspace(code_root, policy="protected", identity=shared), kind="code"
    )
    monkeypatch.setattr(
        "viki_agent.vaults.workspace_mutation.probe_identity",
        lambda *_args, **_kwargs: _identity(),
    )
    with pytest.raises(MutationError, match="ordinary_workspace_required"):
        _resolver(_Workspaces(workspace, protected_code))(
            workspace.workspace_id, workspace.policy_revision, workspace.root.physical_id
        )


def test_the_root_carries_every_other_protected_workspaces_instruction_hashes(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """An instruction save compares its new bytes with these, name by name, so it never gives
    the vault an identity the resolver then refuses. An ordinary workspace's files are no such
    evidence, and the pairs are not part of the root's own identity."""
    for name in ("ordinary", "vault", "code", "other"):
        (tmp_path / name).mkdir()

    def hashes(**named: str) -> RootIdentity:
        return replace(_identity(), instruction_hashes={f"{n}.md": d for n, d in named.items()})

    workspace = _workspace(tmp_path / "ordinary")
    protected_vault = _workspace(
        tmp_path / "vault", policy="protected", identity=hashes(AGENTS="a" * 64, CLAUDE="b" * 64)
    )
    protected_code = replace(
        _workspace(tmp_path / "code", policy="protected", identity=hashes(CLAUDE="c" * 64)),
        kind="code",
    )
    ordinary_other = _workspace(tmp_path / "other", identity=hashes(AGENTS="d" * 64))
    monkeypatch.setattr(
        "viki_agent.vaults.workspace_mutation.probe_identity",
        lambda *_args, **_kwargs: _identity(),
    )

    root = _resolver(_Workspaces(workspace, protected_vault, protected_code, ordinary_other))(
        workspace.workspace_id, workspace.policy_revision, workspace.root.physical_id
    )

    assert root.protected_instructions == {
        ("AGENTS.md", "a" * 64),
        ("CLAUDE.md", "b" * 64),
        ("CLAUDE.md", "c" * 64),
    }
    assert root == replace(root, protected_instructions=frozenset())


def test_policy_change_during_identity_probe_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    workspace = _workspace(tmp_path)
    workspaces = _Workspaces(workspace)

    def mutate(*_args: object, **_kwargs: object) -> RootIdentity:
        workspaces.workspace = replace(workspace, policy_revision=5)
        return _identity()

    monkeypatch.setattr("viki_agent.vaults.workspace_mutation.probe_identity", mutate)
    with pytest.raises(MutationError, match="workspace_changed"):
        _resolver(workspaces)(
            workspace.workspace_id, workspace.policy_revision, workspace.root.physical_id
        )


_LATER = "2026-09-22T00:00:00.000Z"


def _reprobed(workspace: Workspace) -> Workspace:
    """The row as a re-probe stores it: only `identity.probed_at` and `updated_at` move."""
    return replace(
        workspace, identity=replace(workspace.identity, probed_at=_LATER), updated_at=_LATER
    )


class _PinnedRoot(_Workspaces):
    """The live root stays the one first read, so only the stored row's comparison can refuse."""

    def __init__(self, workspace: Workspace, *others: Workspace) -> None:
        super().__init__(workspace, *others)
        self.root = workspace.root

    def current_root(self, workspace: Workspace) -> CanonicalRoot | None:
        return self.root


def test_a_reprobe_stamp_during_the_identity_probe_is_admitted(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    workspace = _workspace(tmp_path)
    workspaces = _PinnedRoot(workspace)

    def reprobe(*_args: object, **_kwargs: object) -> RootIdentity:
        workspaces.workspace = _reprobed(workspace)
        return _identity()

    monkeypatch.setattr("viki_agent.vaults.workspace_mutation.probe_identity", reprobe)
    admitted = _resolver(workspaces)(
        workspace.workspace_id, workspace.policy_revision, workspace.root.physical_id
    )
    assert admitted.workspace_id == workspace.workspace_id
    assert workspaces.gets == 2


_REGISTRATION_CHANGES: dict[str, Callable[[Workspace], Workspace]] = {
    "trust": lambda w: replace(w, policy="existing_readonly"),
    "policy_revision": lambda w: replace(w, policy_revision=w.policy_revision + 1),
    "revision": lambda w: replace(w, revision=w.revision + 1),
    "kind": lambda w: replace(w, kind="code"),
    "path": lambda w: replace(
        w, root=replace(w.root, key=w.root.key + "-moved", display=w.root.display + "-moved")
    ),
    "physical_id": lambda w: replace(w, root=replace(w.root, physical_id="0:0")),
    "git_root_oids": lambda w: replace(w, identity=replace(w.identity, git_root_oids=("b" * 40,))),
    "git_common_dir": lambda w: replace(w, identity=replace(w.identity, git_common_dir="x:\\git")),
    "instruction_hashes": lambda w: replace(
        w, identity=replace(w.identity, instruction_hashes={"CLAUDE.md": "c" * 64})
    ),
    "established": lambda w: replace(w, identity=replace(w.identity, established=True)),
    "inherits_from": lambda w: replace(w, identity=replace(w.identity, inherits_from="other")),
}


@pytest.mark.parametrize("field", sorted(_REGISTRATION_CHANGES))
def test_a_registration_change_beside_a_reprobe_stamp_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, field: str
) -> None:
    """Setting the re-probe stamps aside never hides another change that lands with them."""
    workspace = _workspace(tmp_path)
    workspaces = _PinnedRoot(workspace)

    def mutate(*_args: object, **_kwargs: object) -> RootIdentity:
        workspaces.workspace = _reprobed(_REGISTRATION_CHANGES[field](workspace))
        return _identity()

    monkeypatch.setattr("viki_agent.vaults.workspace_mutation.probe_identity", mutate)
    with pytest.raises(MutationError, match="workspace_changed"):
        _resolver(workspaces)(
            workspace.workspace_id,
            workspace.policy_revision,
            workspace.root.physical_id,
            kind=None,  # the reader's kind filter must not be what refuses the `kind` case
        )


# --- code folders -----------------------------------------------------------------------------


def _resolver_over(service: WorkspaceService) -> WorkspaceMutationResolver:
    return WorkspaceMutationResolver(service, git_available=lambda: False)


@pytest.mark.parametrize("kind", [None, "code"])
def test_a_trusted_code_folder_resolves_to_a_code_root(
    tmp_path: Path, kind: RowKind | None
) -> None:
    service = service_at(tmp_path)
    root = folder(tmp_path, "repo")
    code = service.get(trusted(service, root), kind="code")
    resolve = _resolver_over(service)
    admitted = resolve(code.workspace_id, code.policy_revision, code.root.physical_id, kind=kind)
    assert (admitted.kind, admitted.workspace_id, admitted.path, admitted.physical_id) == (
        "code",
        code.workspace_id,
        root.resolve(),
        code.root.physical_id,
    )
    # The default reads vault rows only, so every vault writer keeps refusing a code folder.
    with pytest.raises(MutationError, match="workspace_changed"):
        resolve(code.workspace_id, code.policy_revision, code.root.physical_id)


@pytest.mark.parametrize("bound", ["untrusted", "protected"])
def test_an_untrusted_or_protected_code_folder_is_refused(tmp_path: Path, bound: str) -> None:
    service = service_at(tmp_path)
    root = folder(tmp_path, "repo")
    if bound == "protected":
        vault = folder(tmp_path, "VIKI")
        (vault / "CLAUDE.md").write_text("# governed\n", encoding="utf-8")
        protected_at(service, vault)
        (root / "CLAUDE.md").write_text("# governed\n", encoding="utf-8")
    code, _ = service.register_existing(COMMAND, str(root), kind="code")
    assert code.policy == ("protected" if bound == "protected" else "existing_readonly")
    for kind in (None, "code"):
        with pytest.raises(MutationError, match="ordinary_workspace_required"):
            _resolver_over(service)(
                code.workspace_id, code.policy_revision, code.root.physical_id, kind=kind
            )


def test_a_code_folder_sharing_identity_with_a_protected_vault_is_refused(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    code_root, vault_root = tmp_path / "code", tmp_path / "protected"
    code_root.mkdir()
    vault_root.mkdir()
    shared = _identity(instruction="a" * 64)
    code = replace(_workspace(code_root, identity=shared), kind="code", bootstrap="none")
    protected = _workspace(vault_root, policy="protected", identity=shared)
    monkeypatch.setattr(
        "viki_agent.vaults.workspace_mutation.probe_identity",
        lambda *_args, **_kwargs: _identity(),
    )
    snapshot = (code.workspace_id, code.policy_revision, code.root.physical_id)
    assert _resolver(_Workspaces(code))(*snapshot, kind="code").kind == "code"
    for kind in (None, "code"):
        with pytest.raises(MutationError, match="ordinary_workspace_required"):
            _resolver(_Workspaces(code, protected))(*snapshot, kind=kind)


def test_a_policy_inspection_during_the_identity_probe_is_admitted(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """`GET /vaults/{id}/policy` re-probes the folder and rewrites the row's probe stamps; one
    landing between the resolver's two reads refuses no unrelated fetch or worktree create."""
    service = service_at(tmp_path)
    code = service.get(trusted(service, folder(tmp_path, "repo")), kind="code")
    stamp = "2099-01-01T00:00:00.000Z"

    def inspect_meanwhile(root: CanonicalRoot, **kwargs: bool) -> RootIdentity:
        monkeypatch.setattr("viki_agent.workspaces._now", lambda: stamp)
        service.inspect_policy(code.workspace_id)
        return probe_identity(root, **kwargs)

    monkeypatch.setattr("viki_agent.vaults.workspace_mutation.probe_identity", inspect_meanwhile)
    admitted = _resolver_over(service)(
        code.workspace_id, code.policy_revision, code.root.physical_id, kind="code"
    )
    assert (admitted.kind, admitted.workspace_id) == ("code", code.workspace_id)
    # The inspection did land between the reads, and it moved the two stamps and nothing else.
    latest = service.get(code.workspace_id, kind="code")
    assert (latest.identity.probed_at, latest.updated_at) == (stamp, stamp)
    unstamped = replace(
        latest,
        identity=replace(latest.identity, probed_at=code.identity.probed_at),
        updated_at=code.updated_at,
    )
    assert unstamped == code


def test_a_vault_resolves_alike_under_either_reading(tmp_path: Path) -> None:
    service = service_at(tmp_path)
    resources = folder(tmp_path, "resources")
    (resources / "welcome.en.md").write_text("# Welcome\n", encoding="utf-8")
    bootstrap = VaultBootstrap(service, resources=resources, home=tmp_path / "home")
    vault, created, _ = bootstrap.create(
        COMMAND, "Notes", str(folder(tmp_path, "vaults")), None, "en", False
    )
    assert created and vault.bootstrap == "complete"
    resolve = _resolver_over(service)
    snapshot = (vault.workspace_id, vault.policy_revision, vault.root.physical_id)
    default = resolve(*snapshot)
    assert default.kind == "vault"
    assert resolve(*snapshot, kind=None) == default


def test_a_stale_code_revision_is_refused(tmp_path: Path) -> None:
    service = service_at(tmp_path)
    code = service.get(trusted(service, folder(tmp_path, "repo")), kind="code")
    with pytest.raises(MutationError, match="workspace_changed"):
        _resolver_over(service)(
            code.workspace_id, code.policy_revision - 1, code.root.physical_id, kind=None
        )


# --- protected workspaces where their folders are now ------------------------------------------


class _MovedProtected(_Workspaces):
    """A reader whose protected rows' folders are where `now` says (None: nowhere found)."""

    def __init__(
        self, workspace: Workspace, *others: Workspace, now: dict[str, CanonicalRoot | None]
    ) -> None:
        super().__init__(workspace, *others)
        self.now = now

    def current_root(self, workspace: Workspace) -> CanonicalRoot | None:
        return self.now.get(workspace.workspace_id, workspace.root)


def _no_probe(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        "viki_agent.vaults.workspace_mutation.probe_identity",
        lambda *_args, **_kwargs: _identity(),
    )


@pytest.mark.parametrize("where", ["inside", "around", "same"])
def test_a_protected_vault_is_judged_where_its_folder_is_now(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, where: str
) -> None:
    """The stored key is where the protected vault was registered; the current key is where
    the folder is now (a junction left at the old path leads there)."""
    ordinary_root, elsewhere = tmp_path / "ordinary", tmp_path / "elsewhere"
    ordinary_root.mkdir()
    elsewhere.mkdir()
    workspace = _workspace(ordinary_root)
    protected = _workspace(elsewhere, policy="protected")
    now = {"inside": ordinary_root / "Private", "around": tmp_path, "same": ordinary_root}[where]
    moved = replace(protected.root, key=root_key(now), display=str(now))
    _no_probe(monkeypatch)
    snapshot = (workspace.workspace_id, workspace.policy_revision, workspace.root.physical_id)
    with pytest.raises(MutationError, match="ordinary_workspace_required"):
        _resolver(_MovedProtected(workspace, protected, now={protected.workspace_id: moved}))(
            *snapshot
        )
    # Where the folder is now decides: the same rows with the vault still at its stored place
    # admit the ordinary root.
    assert _resolver(_Workspaces(workspace, protected))(*snapshot).workspace_id == (
        workspace.workspace_id
    )


def test_the_root_carries_the_physical_id_of_every_protected_workspace(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The writer refuses any folder on a write's way that has one of these ids. A protected
    row whose folder is found nowhere still counts by its stored id; an ordinary row never
    does. Evidence about other workspaces, so equality ignores it."""
    for name in ("ordinary", "vault", "code", "gone", "other"):
        (tmp_path / name).mkdir()
    workspace = _workspace(tmp_path / "ordinary")
    protected_vault = _workspace(tmp_path / "vault", policy="protected")
    protected_code = replace(_workspace(tmp_path / "code", policy="protected"), kind="code")
    protected_gone = _workspace(tmp_path / "gone", policy="protected")
    ordinary_other = _workspace(tmp_path / "other")
    _no_probe(monkeypatch)
    reader = _MovedProtected(
        workspace,
        protected_vault,
        protected_code,
        protected_gone,
        ordinary_other,
        now={protected_gone.workspace_id: None},
    )

    root = _resolver(reader)(
        workspace.workspace_id, workspace.policy_revision, workspace.root.physical_id
    )

    assert root.protected_ids == {
        protected_vault.root.physical_id,
        protected_code.root.physical_id,
        protected_gone.root.physical_id,
    }
    assert root == replace(root, protected_ids=frozenset())


def test_a_vault_renamed_only_by_letter_case_still_resolves(tmp_path: Path) -> None:
    """The folder keeps its key and physical id; only the spelling on disk changed, so a save
    goes on working instead of answering `workspace_changed` for good."""
    service = service_at(tmp_path)
    resources = folder(tmp_path, "resources")
    (resources / "welcome.en.md").write_text("# Welcome\n", encoding="utf-8")
    bootstrap = VaultBootstrap(service, resources=resources, home=tmp_path / "home")
    vault, created, _ = bootstrap.create(
        COMMAND, "Notes", str(folder(tmp_path, "vaults")), None, "en", False
    )
    assert created
    path = Path(vault.root.display)
    respelled = path.with_name(path.name.swapcase())
    path.rename(respelled)
    if not path.exists() or {p.name for p in respelled.parent.iterdir()} != {respelled.name}:
        pytest.skip("this volume tells names apart by letter case")

    admitted = _resolver_over(service)(
        vault.workspace_id, vault.policy_revision, vault.root.physical_id
    )

    assert (admitted.workspace_id, admitted.physical_id, admitted.canonical_key) == (
        vault.workspace_id,
        vault.root.physical_id,
        vault.root.key,
    )


class _UnfilteredWorkspaces(_Workspaces):
    """A reader that ignores `kind`: the resolver must not rely on the reader's filter."""

    def get(self, workspace_id: str, *, kind: RowKind | None = "vault") -> Workspace:
        return super().get(workspace_id, kind=None)


def test_a_code_row_from_a_reader_that_ignores_kind_is_refused_to_vault_writers(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    code = replace(_workspace(tmp_path), kind="code", bootstrap="none")
    monkeypatch.setattr(
        "viki_agent.vaults.workspace_mutation.probe_identity",
        lambda *_args, **_kwargs: _identity(),
    )
    resolve = _resolver(_UnfilteredWorkspaces(code))
    snapshot = (code.workspace_id, code.policy_revision, code.root.physical_id)
    with pytest.raises(MutationError, match="workspace_changed"):
        resolve(*snapshot)
    with pytest.raises(MutationError, match="workspace_changed"):
        resolve(*snapshot, kind="vault")
    for kind in (None, "code"):
        assert resolve(*snapshot, kind=kind).kind == "code"
