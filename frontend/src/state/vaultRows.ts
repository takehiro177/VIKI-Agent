import type { Rails } from "../protocol";
import { pathKey } from "./explorerTree";
import type { RestSnapshot } from "./rest";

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

/** What the window knows of the open vault's changes. "outside": the vault lies in a bigger
 * repository, whose paths the server does not list (`rails.py` `vault_git`). */
export type VaultChangeState = "loading" | "unknown" | "no_git" | "outside" | "listed" | "cut";

export function vaultChangeState(
  rails: Pick<Rails, "git"> | null,
  status: RestSnapshot["railsStatus"],
  changes: VaultRows | null,
): VaultChangeState {
  if (status === "error") return "unknown";
  if (changes) return changes.truncated ? "cut" : "listed";
  if (!rails) return "loading";
  // The rails crossed the wire: an answer without a chip is unknown, as in `observeGit`.
  const chip: Partial<Rails["git"]> | undefined = rails.git;
  if (chip?.state === "not_repository") return "no_git";
  if (chip?.state !== "known") return "unknown";
  return chip.dirty === 0 ? "listed" : "outside";
}

const LETTER: Record<VaultChange, VaultLetter> = {
  added: "A",
  modified: "M",
  deleted: "D",
  untracked: "U",
  conflicted: "!",
};

/** The vault's changed-note rows from the rails `changes` value. The value crossed the wire, so
 * it is checked here: bad rows are dropped, and anything that is not an object with a list is null. */
export function vaultRows(changes: unknown, mine: readonly string[]): VaultRows | null {
  if (typeof changes !== "object" || changes === null) return null;
  const { paths, truncated } = changes as { paths?: unknown; truncated?: unknown };
  if (!Array.isArray(paths)) return null;
  const chat = mine.map(pathKey);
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
    const at = pathKey(path);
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
