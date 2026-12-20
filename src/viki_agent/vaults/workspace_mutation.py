"""Read-only admission of registered ordinary workspaces for vault mutation."""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import replace
from typing import Protocol

from viki_agent.domain import CanonicalRoot, RootIdentity, Workspace, WorkspaceKind
from viki_agent.vaults.vault_mutation import MutationError, OrdinaryMutationRoot
from viki_agent.workspaces import RowKind, WorkspaceError, _overlaps, probe_identity


class WorkspaceReader(Protocol):
    def get(self, workspace_id: str, *, kind: RowKind | None = "vault") -> Workspace: ...

    def current_root(self, workspace: Workspace) -> CanonicalRoot | None: ...

    def list(self, *, kind: WorkspaceKind | None = "vault") -> list[Workspace]: ...


def admits_note_writes(workspace: Workspace) -> bool:
    """The stored half of the note-write gate; the resolver adds the live root checks."""
    return (
        workspace.kind == "vault"
        and workspace.policy == "ordinary"
        and workspace.persistent
        and workspace.bootstrap == "complete"
    )


def admits_code_writes(workspace: Workspace) -> bool:
    """The stored half of the code-write gate; a code folder has no bootstrap to complete."""
    return workspace.kind == "code" and workspace.policy == "ordinary" and workspace.persistent


def _shares_identity(candidate: RootIdentity, protected: RootIdentity) -> bool:
    if candidate.git_root_oids and set(candidate.git_root_oids) & set(protected.git_root_oids):
        return True
    if candidate.git_common_dir and candidate.git_common_dir == protected.git_common_dir:
        return True
    return any(
        digest == protected.instruction_hashes.get(name)
        for name, digest in candidate.instruction_hashes.items()
    )


def _same_registration(a: Workspace, b: Workspace) -> bool:
    """`a == b` with exactly `identity.probed_at` and the row's `updated_at` set aside.

    `WorkspaceService._refresh_identity` rewrites those two on every policy inspection, and
    observing the folder again is not a change to the registration. Every other field counts,
    every other identity field included, so a re-probe that observed a change still differs.
    """
    return replace(a, identity=replace(a.identity, probed_at=""), updated_at="") == replace(
        b, identity=replace(b.identity, probed_at=""), updated_at=""
    )


class WorkspaceMutationResolver:
    """Resolve an exact policy snapshot without changing stored workspace evidence."""

    def __init__(
        self,
        workspaces: WorkspaceReader,
        *,
        git_available: Callable[[], bool],
    ) -> None:
        self._workspaces = workspaces
        self._git_available = git_available

    def __call__(
        self,
        workspace_id: str,
        policy_revision: int,
        physical_id: str,
        *,
        kind: RowKind | None = "vault",
    ) -> OrdinaryMutationRoot:
        """`kind` picks the rows read: the default, vaults only, keeps code ids from vault
        writers; `None` reads a stored row of either kind."""
        workspace = self._get(workspace_id, kind)
        self._require_expected(workspace, policy_revision, physical_id)
        current = self._workspaces.current_root(workspace)
        # The same folder by key and physical id: a rename that changes only the letter case
        # on disk changes the display spelling, not the folder.
        if (
            current is None
            or current.key != workspace.root.key
            or current.physical_id != workspace.root.physical_id
        ):
            raise MutationError("workspace_changed")

        live_identity = probe_identity(current, git_available=self._git_available())
        protected_instructions: set[tuple[str, str]] = set()
        protected_ids: set[str] = set()
        for other in self._workspaces.list(kind=None):  # a protected code folder binds too
            if other.policy != "protected" or other.workspace_id == workspace_id:
                continue
            # Where the protected folder is now (a junction at its stored path leads there),
            # beside where it was registered; None when its stored path no longer leads to it.
            other_current = self._workspaces.current_root(other)
            keys = (
                [other.root.key] if other_current is None else [other.root.key, other_current.key]
            )
            if (
                current.physical_id == other.root.physical_id
                or any(current.key == key or _overlaps(current.key, key) for key in keys)
                or workspace.identity.inherits_from == other.workspace_id
                or _shares_identity(workspace.identity, other.identity)
                or _shares_identity(live_identity, other.identity)
            ):
                raise MutationError("ordinary_workspace_required")
            # The hashes `_shares_identity` compares by name, for a save about to change one.
            protected_instructions.update(other.identity.instruction_hashes.items())
            # The ids every write's folder walk refuses: a protected folder moved inside this
            # root, which no path comparison sees, is still known by its physical id
            # (`current_root` answers only a folder with that same id).
            protected_ids.add(other.root.physical_id)

        latest = self._get(workspace_id, kind)
        if (
            not _same_registration(latest, workspace)
            or self._workspaces.current_root(latest) != current
        ):
            raise MutationError("workspace_changed")
        if latest.kind == "code":
            root = OrdinaryMutationRoot.from_trusted_code_folder(latest)
        else:
            root = OrdinaryMutationRoot.from_admitted_workspace(latest)
        return replace(
            root,
            protected_instructions=frozenset(protected_instructions),
            protected_ids=frozenset(protected_ids),
        )

    def _get(self, workspace_id: str, kind: RowKind | None) -> Workspace:
        try:
            workspace = self._workspaces.get(workspace_id, kind=kind)
        except WorkspaceError as exc:
            raise MutationError("workspace_changed") from exc
        # The reader's filter is not the only guard: a vault writer never gets a code root.
        if kind is not None and workspace.kind != kind:
            raise MutationError("workspace_changed")
        return workspace

    @staticmethod
    def _require_expected(workspace: Workspace, policy_revision: int, physical_id: str) -> None:
        if (
            workspace.workspace_id == ""
            or workspace.policy_revision != policy_revision
            or workspace.root.physical_id != physical_id
        ):
            raise MutationError("workspace_changed")
        admits = admits_code_writes if workspace.kind == "code" else admits_note_writes
        if not admits(workspace):
            raise MutationError("ordinary_workspace_required")
