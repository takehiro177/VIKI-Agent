/**
 * Saved folder groups, `code.folder_groups` as the server stores it: a compact JSON array of at
 * most 16 `{id, name, workspace_ids}` entries, each naming 2 to 8 code folders, the first the
 * primary one. The setting is personal and applies at once. A group keeps the ids it was saved
 * with; a folder removed since then is shown as missing, never dropped from the saved group.
 */
import type { ShellSnapshot, ShellStore } from "../../state/shell";

export const GROUPS_KEY = "code.folder_groups";
export const MAX_GROUPS = 16;
export const MAX_GROUP_NAME = 40;
export const MIN_TASK_FOLDERS = 2;

export interface FolderGroup {
  id: string;
  name: string;
  workspace_ids: readonly string[];
}

/** What the Code view's group controls need: the saved groups and a write that applies a change
 * to the newest saved list at call time. */
export interface WorkbenchGroups {
  groups: readonly FolderGroup[];
  /** The settings document is not loaded or is read-only. */
  disabled: boolean;
  /** Rejects with the store's error (a `ShellApiError`). */
  change(update: (current: readonly FolderGroup[]) => readonly FolderGroup[]): Promise<void>;
}

/** The saved groups in their order; anything unreadable reads as none. */
export function savedGroups(value: unknown): FolderGroup[] {
  if (typeof value !== "string") return [];
  let list: unknown;
  try {
    list = JSON.parse(value);
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  return list.flatMap((item): FolderGroup[] =>
    item !== null &&
    typeof item === "object" &&
    typeof item.id === "string" &&
    typeof item.name === "string" &&
    Array.isArray(item.workspace_ids) &&
    item.workspace_ids.every((id: unknown) => typeof id === "string")
      ? [{ id: item.id, name: item.name, workspace_ids: [...item.workspace_ids] }]
      : [],
  );
}

/** The value the server accepts: exactly the three keys, in a compact array. */
export function groupsValue(groups: readonly FolderGroup[]): string {
  return JSON.stringify(
    groups.map((group) => ({
      id: group.id,
      name: group.name,
      workspace_ids: [...group.workspace_ids],
    })),
  );
}

/** Why a group name cannot be saved, as a `field.*` code, or null. Counted in code points, as
 * the server counts them. */
export function groupNameProblem(name: string): "too_long" | "control_characters" | null {
  if (/\p{Cc}/u.test(name)) return "control_characters";
  const length = [...name].length;
  return length < 1 || length > MAX_GROUP_NAME ? "too_long" : null;
}

export function folderGrouping(store: ShellStore, snapshot: ShellSnapshot): WorkbenchGroups {
  const settings = snapshot.settings;
  return {
    groups: savedGroups(settings?.effective[GROUPS_KEY]),
    disabled: settings === null || settings.read_only,
    async change(update) {
      const latest = savedGroups(store.getSnapshot().settings?.effective[GROUPS_KEY]);
      await store.patch({ [GROUPS_KEY]: groupsValue(update(latest)) });
    },
  };
}
