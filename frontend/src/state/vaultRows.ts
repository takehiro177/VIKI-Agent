export type VaultLetter = "A" | "M" | "D" | "U" | "!";
export type VaultChange = "added" | "modified" | "deleted" | "untracked" | "conflicted";

export interface VaultRow {
  /** As the server sent it; an untracked folder keeps its trailing "/". */
  path: string;
  change: VaultChange;
  letter: VaultLetter;
  /** The last path segment. */
  name: string;
  /** The parent folder, empty at the root. */
  dir: string;
  folder: boolean;
  /** This chat changed the note (or something inside the folder). */
  mine: boolean;
}

export interface VaultRows {
  rows: VaultRow[];
  truncated: boolean;
}

const LETTER: Record<VaultChange, VaultLetter> = {
  added: "A",
  modified: "M",
  deleted: "D",
  untracked: "U",
  conflicted: "!",
};

// Windows paths differ only by case, and a chat's tool paths may carry backslashes.
const key = (path: string): string => path.replaceAll("\\", "/").toLowerCase();

/** The vault's changed-note rows from the rails `changes` value. The value crossed the wire, so
 * it is checked here: bad rows are dropped, and anything that is not an object with a list is null. */
export function vaultRows(changes: unknown, mine: readonly string[]): VaultRows | null {
  if (typeof changes !== "object" || changes === null) return null;
  const { paths, truncated } = changes as { paths?: unknown; truncated?: unknown };
  if (!Array.isArray(paths)) return null;
  const chat = mine.map(key);
  const seen = new Set<string>();
  const rows: VaultRow[] = [];
  for (const item of paths) {
    if (typeof item !== "object" || item === null) continue;
    const { path, change } = item as { path?: unknown; change?: unknown };
    if (typeof path !== "string" || path === "" || path.replace(/\/+$/, "") === "") continue;
    if (typeof change !== "string" || !Object.hasOwn(LETTER, change)) continue;
    if (seen.has(path)) continue;
    seen.add(path);
    const folder = path.endsWith("/");
    const bare = path.replace(/\/+$/, "");
    const slash = bare.lastIndexOf("/");
    const at = key(path);
    rows.push({
      path,
      change: change as VaultChange,
      letter: LETTER[change as VaultChange],
      name: bare.slice(slash + 1),
      dir: slash < 0 ? "" : bare.slice(0, slash),
      folder,
      mine: chat.some((p) => (folder ? p.startsWith(at) : p === at)),
    });
  }
  return { rows, truncated: truncated === true };
}
