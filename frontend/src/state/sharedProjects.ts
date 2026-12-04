/** Which projects vault chats also work in: the `chat.workspace_ids` setting (a JSON string of
 * workspace ids), kept sorted and capped. Pure; the caller writes the result with the settings
 * store. */
import type { WorkspaceJson } from "../clients/app/shellApi";

export const MAX_SHARED = 3;

/** A row chats can share: a trusted, present, persistent code project. */
export function shareable(row: WorkspaceJson): boolean {
  return row.kind === "code" && row.policy === "ordinary" && row.root_available && row.persistent;
}

/** The ids in the effective `chat.workspace_ids` value; anything unreadable is none. */
export function sharedIds(effective: unknown): string[] {
  if (typeof effective !== "string") return [];
  try {
    const parsed: unknown = JSON.parse(effective);
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

/** The stored ids with `id` shared or unshared, sorted. Sharing needs a shareable row and a free
 * slot; otherwise the stored ids come back unchanged. Unsharing is always allowed. */
export function withShare(
  stored: readonly string[],
  id: string,
  on: boolean,
  rows: readonly WorkspaceJson[],
): string[] {
  const next = new Set(stored);
  if (on) {
    const target = rows.find((row) => row.workspace_id === id);
    if (target === undefined || !shareable(target)) return [...stored].sort();
    if (!next.has(id) && next.size >= MAX_SHARED) return [...stored].sort();
    next.add(id);
  } else {
    next.delete(id);
  }
  return [...next].sort();
}

/** The stored ids whose row is still a trusted code project, sorted. A folder that is only
 * missing keeps its share; a removed or untrusted project loses it. */
export function pruned(stored: readonly string[], rows: readonly WorkspaceJson[]): string[] {
  const keep = new Set(
    rows
      .filter((row) => row.kind === "code" && row.policy === "ordinary")
      .map((r) => r.workspace_id),
  );
  return stored.filter((id) => keep.has(id)).sort();
}
