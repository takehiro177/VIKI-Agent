/**
 * Session roots and worktrees as the server lists them, held in memory only. A module store in the
 * pattern of `codeBuffers.ts`: refreshes retain known immutable roots and replace worktrees;
 * `noteRoot` and `noteWorktree` add one row between refreshes.
 */
import { useSyncExternalStore } from "react";
import type { WorkspaceJson } from "../clients/app/shellApi";
import type { RootsApi, SessionRootJson, WorktreeJson } from "../clients/code/rootsApi";
import { shareable } from "./sharedProjects";

export interface RootsSnapshot {
  roots: ReadonlyMap<string, SessionRootJson>;
  worktrees: readonly WorktreeJson[];
  loaded: boolean;
  /** Missing roots justify the legacy vault fallback only with complete local coverage. */
  rootsComplete: boolean;
  /** Retained rows after a failed refresh cannot establish a current task binding. */
  worktreesStale?: true;
}

// Matches session_roots.MAX_ROOT_ROWS; overflow keeps missing identities unknown until reset.
const MAX_ROOT_ROWS = 4096;
let rootsOverflowed = false;
let refreshGeneration = 0;
let snapshot: RootsSnapshot = {
  roots: new Map(),
  worktrees: [],
  loaded: false,
  rootsComplete: false,
};
const listeners = new Set<() => void>();

function set(next: RootsSnapshot): void {
  snapshot = next;
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useRoots(): RootsSnapshot {
  return useSyncExternalStore(subscribe, () => snapshot);
}

/** Only a current read can vouch for missing roots. Keep known identities across failures. */
export async function refreshRoots(api: RootsApi, signal?: AbortSignal): Promise<void> {
  const generation = ++refreshGeneration;
  const before = snapshot.worktrees;
  const read = async () => Promise.all([api.roots(signal), api.worktrees(signal)]);
  const [roots, worktrees] = await read().catch((error) => {
    if (generation === refreshGeneration && !signal?.aborted && !snapshot.worktreesStale)
      set({ ...snapshot, rootsComplete: false, worktreesStale: true });
    throw error;
  });
  if (generation !== refreshGeneration || signal?.aborted) return;
  const known = new Map(snapshot.roots);
  for (const root of roots.roots) {
    if (known.has(root.session_id)) continue;
    if (known.size >= MAX_ROOT_ROWS) rootsOverflowed = true;
    else known.set(root.session_id, root);
  }
  // A create or removal acknowledged during this read is newer than its snapshot.
  // noteWorktree replaces only the changed row, preserving all other references.
  let listed = worktrees.worktrees;
  if (before !== snapshot.worktrees) {
    const prior = new Set(before);
    const changes = snapshot.worktrees.filter((tree) => !prior.has(tree));
    const ids = new Set(changes.map((tree) => tree.worktree_id));
    listed = [...changes, ...listed.filter((tree) => !ids.has(tree.worktree_id))];
  }
  set({
    roots: known,
    worktrees: listed,
    loaded: true,
    rootsComplete: !roots.truncated && !rootsOverflowed,
  });
}

export function noteRoot(root: SessionRootJson): void {
  const roots = new Map(snapshot.roots);
  if (roots.has(root.session_id) || roots.size < MAX_ROOT_ROWS) roots.set(root.session_id, root);
  else rootsOverflowed = true;
  set({ ...snapshot, roots, rootsComplete: snapshot.rootsComplete && !rootsOverflowed });
}

/** Inserts the worktree, or replaces the one with its id. */
export function noteWorktree(worktree: WorktreeJson): void {
  const rows = snapshot.worktrees;
  const known = rows.some((row) => row.worktree_id === worktree.worktree_id);
  set({
    ...snapshot,
    worktrees: known
      ? rows.map((row) => (row.worktree_id === worktree.worktree_id ? worktree : row))
      : [worktree, ...rows],
  });
}

/** Clears the store, for tests. */
export function resetRoots(): void {
  refreshGeneration++;
  rootsOverflowed = false;
  set({ roots: new Map(), worktrees: [], loaded: false, rootsComplete: false });
}

/**
 * The folder text for a session with multiple folders, a worktree or a different workspace.
 * Single-folder sessions in the active workspace return null.
 * A worktree reads "{project} › {name ?? branch}". A removed or unlisted worktree gets a removed suffix.
 */
export function folderLabel(
  sessionId: string,
  roots: RootsSnapshot,
  folders: readonly { workspace_id: string; name: string }[],
  activeWorkspaceId: string | null,
): string | null {
  const root = roots.roots.get(sessionId);
  if (!root) return null;
  const ids = [root.workspace_id, ...(root.additional_workspace_ids ?? [])];
  if (root.worktree_id === null && ids.length === 1 && root.workspace_id === activeWorkspaceId)
    return null;
  const name = ids
    .map((id) => folders.find((folder) => folder.workspace_id === id)?.name ?? "Unknown folder")
    .join(" · ");
  if (root.worktree_id === null) return name;
  const worktree = roots.worktrees.find((row) => row.worktree_id === root.worktree_id);
  const label = worktree ? `${name} › ${worktree.name ?? worktree.branch}` : name;
  return !worktree || worktree.state === "removed" ? `${label} (removed)` : label;
}

/**
 * The code folder a session's chat should open to: its recorded root's workspace, unless that
 * root sits in a worktree (a worktree is not itself a listed folder); with no recorded root, the
 * workspace currently active in the window. Null while root tracking is on but its first load
 * has not settled, and null whenever the resolved id has no `code` folder with an available root.
 */
export function codeFolderOf(
  sessionId: string,
  roots: RootsSnapshot,
  rootsTracked: boolean,
  folders: readonly WorkspaceJson[],
  activeWorkspaceId: string | null,
): WorkspaceJson | null {
  if (rootsTracked && !roots.loaded) return null;
  const root = roots.roots.get(sessionId);
  const workspaceId = root
    ? root.worktree_id === null
      ? root.workspace_id
      : null
    : activeWorkspaceId;
  return (
    folders.find(
      (folder) =>
        folder.kind === "code" && folder.workspace_id === workspaceId && folder.root_available,
    ) ?? null
  );
}

/**
 * The worktree chat `sessionId` works in, for the window's surfaces that show where a chat works
 * (the right sidebar and the header's place chip): its root's worktree. A recorded root decides
 * alone: on a main checkout or any other folder, null. With no root, a chat whose active workspace
 * is a code folder (available or not) has a folder of its own: null. Otherwise (as for a vault
 * chat) the newest worktree it made itself with `viki-agent worktree new` (`origin` `cli`,
 * `owner_session` the chat) that is not removed or being removed. Null while root tracking is on
 * but its first load has not settled. The chat's spawns, transcripts and terminals still follow
 * its root.
 */
export function workTreeOf(
  sessionId: string,
  roots: RootsSnapshot,
  rootsTracked: boolean,
  folders: readonly WorkspaceJson[],
  activeWorkspaceId: string | null,
  // Only verified earlier segments still visible in this conversation. This affects
  // the rail, never the chat's registered root, grant or worktree ownership.
  earlier?: { sessions: ReadonlySet<string>; sharedWorkspaceIds: readonly string[] },
): { workspaceId: string; worktreeId: string } | null {
  const root = roots.roots.get(sessionId);
  if (root)
    return root.worktree_id
      ? { workspaceId: root.workspace_id, worktreeId: root.worktree_id }
      : null;
  if (rootsTracked && !roots.loaded) return null;
  if (folders.some((folder) => folder.kind === "code" && folder.workspace_id === activeWorkspaceId))
    return null;
  let made: WorktreeJson | null = null;
  for (const row of roots.worktrees) {
    if (
      row.origin !== "cli" ||
      (row.owner_session !== sessionId &&
        !(
          row.owner_session &&
          earlier?.sessions.has(row.owner_session) &&
          roots.rootsComplete &&
          row.state === "ready" &&
          earlier.sharedWorkspaceIds.includes(row.workspace_id) &&
          folders.some((folder) => folder.workspace_id === row.workspace_id && shareable(folder))
        )) ||
      row.state === "removed" ||
      row.state === "removing"
    )
      continue;
    if (made === null || row.created_at > made.created_at) made = row;
  }
  return made ? { workspaceId: made.workspace_id, worktreeId: made.worktree_id } : null;
}
