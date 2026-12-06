import type { ChangeStatus, CodeChanges } from "../clients/code/codeApi";
import type { VaultRow } from "./vaultRows";

// Pure rows for the right rail's Explorer: no React, no reads, no clock. The component memoises on
// the flatten input, so every function here is deterministic in its arguments.

export type GitLetter = "A" | "M" | "D" | "R" | "U" | "!";
export interface ChatMarks {
  changed: ReadonlySet<string>;
  read: ReadonlySet<string>;
}
export interface TreeChild {
  name: string;
  dir: boolean;
}
export type DirStatus = "loading" | "error" | "gone" | "truncated";
/** A folder's children, or why it has none yet. "" is the root. */
export type DirMap = ReadonlyMap<string, readonly TreeChild[] | DirStatus>;
export interface ExplorerRow {
  key: string;
  ref: string;
  name: string;
  depth: number;
  dir: boolean;
  /** null: not a toggle (a file, a status row, or a tree drawn open by Find or Changed only). */
  open: boolean | null;
  /** A file with a letter is a changed file: the opener asks for its diff (amendment Am-1). */
  letter: GitLetter | null;
  mine: boolean;
  read: boolean;
  status: DirStatus | "empty" | null;
}

const slashes = (path: string): string => path.replaceAll("\\", "/");

/** Windows paths differ only by case, and a chat's tool paths may carry backslashes (as vaultRows' key). */
export function pathKey(path: string): string {
  return slashes(path).toLowerCase();
}

export function chatMarks(changed: readonly string[], read: readonly string[]): ChatMarks {
  return { changed: new Set(changed.map(pathKey)), read: new Set(read.map(pathKey)) };
}

const has = (a: ChangeStatus, b: ChangeStatus, ...codes: ChangeStatus[]): boolean =>
  codes.includes(a) || codes.includes(b);

/** One letter per changed file: untracked U, unmerged !, then D > A > R (rename or copy) > M (modify or
 * type change). A pair with nothing changed has no letter. Keys use forward slashes, as the tree's. */
export function codeLetters(changes: CodeChanges): Map<string, GitLetter> {
  const out = new Map<string, GitLetter>();
  for (const e of changes.entries) {
    const path = slashes(e.path);
    // A folder entry is not a file the Explorer can open.
    if (path === "" || path.endsWith("/")) continue;
    const { index: i, worktree: w } = e;
    let letter: GitLetter | null = null;
    if (e.kind === "untracked" || has(i, w, "?")) letter = "U";
    else if (e.kind === "unmerged" || has(i, w, "U")) letter = "!";
    else if (has(i, w, "D")) letter = "D";
    else if (has(i, w, "A")) letter = "A";
    else if (has(i, w, "R", "C")) letter = "R";
    else if (has(i, w, "M", "T")) letter = "M";
    if (letter) out.set(path, letter);
  }
  return out;
}

/** File rows only: a folder row is not a file. VaultLetter is a subset of GitLetter. */
export function vaultLetters(rows: readonly VaultRow[]): Map<string, GitLetter> {
  const out = new Map<string, GitLetter>();
  for (const r of rows) if (!r.folder) out.set(slashes(r.path), r.letter);
  return out;
}

const byName = (a: TreeChild, b: TreeChild): number => {
  if (a.dir !== b.dir) return a.dir ? -1 : 1;
  const x = a.name.toLowerCase();
  const y = b.name.toLowerCase();
  if (x !== y) return x < y ? -1 : 1;
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
};

/** The tree a flat path list implies, in the server's sort order (folders first, then casefold name,
 * then name; code_files.py CodeFiles.tree). A trailing slash names an empty folder. A name used both
 * as a file and as a folder is one folder. */
export function dirsFromPaths(paths: readonly string[]): DirMap {
  const kids = new Map<string, Map<string, boolean>>([["", new Map()]]);
  for (const raw of paths) {
    const p = slashes(raw);
    const trailing = p.endsWith("/");
    const segs = p.split("/").filter((s) => s !== "");
    let parent = "";
    for (let i = 0; i < segs.length; i++) {
      const name = segs[i] as string;
      const dir = i < segs.length - 1 || trailing;
      const siblings = kids.get(parent) as Map<string, boolean>;
      siblings.set(name, dir || siblings.get(name) === true);
      const path = parent === "" ? name : `${parent}/${name}`;
      if (dir && !kids.has(path)) kids.set(path, new Map());
      parent = path;
    }
  }
  const out = new Map<string, TreeChild[]>();
  for (const [dir, children] of kids) {
    out.set(dir, [...children].map(([name, isDir]) => ({ name, dir: isDir })).sort(byName));
  }
  return out;
}

/** Paths whose last segment contains the query (trimmed, casefolded). An empty query is every path. A
 * folder entry (trailing slash) matches on its own name, so its files do not match through it. */
export function findPaths(paths: readonly string[], query: string): string[] {
  const q = query.trim().toLowerCase();
  if (q === "") return [...paths];
  return paths.filter((p) => {
    const bare = slashes(p).replace(/\/+$/, "");
    return bare
      .slice(bare.lastIndexOf("/") + 1)
      .toLowerCase()
      .includes(q);
  });
}

/** Changed only: files with a git letter plus files this chat changed, no folders. With `among` (the
 * paths the tree knows) the answer is those paths, in their spelling and order. Without it, a chat
 * mark carries only its folded key, as ChatMarks holds it, and follows the letters. */
export function changedPaths(
  letters: ReadonlyMap<string, GitLetter>,
  marks: ChatMarks | null,
  among?: readonly string[],
): string[] {
  const mine = marks?.changed;
  if (among) {
    return among.filter((p) => {
      const q = slashes(p);
      return !q.endsWith("/") && (letters.has(q) || mine?.has(pathKey(q)) === true);
    });
  }
  const out = [...letters.keys()];
  if (mine) {
    const seen = new Set(out.map(pathKey));
    for (const k of mine) if (!seen.has(k)) out.push(k);
  }
  return out;
}

/** The visible rows, in draw order. `open: "all"` (Changed only, Find) draws every folder open and not
 * as a toggle. A folder with a status, or with no entries, gets one status row under it. Keys are
 * `root + ref`, with a NUL before a status so no file name can collide with it. */
export function flattenRows(input: {
  dirs: DirMap;
  open: ReadonlySet<string> | "all";
  root?: string;
  depth?: number;
  letters: ReadonlyMap<string, GitLetter>;
  marks: ChatMarks | null;
}): ExplorerRow[] {
  const { dirs, open, letters, marks } = input;
  const root = input.root ?? "";
  const rows: ExplorerRow[] = [];
  const walk = (ref: string, depth: number): void => {
    const value = dirs.get(ref);
    if (value === undefined) return;
    const status = typeof value === "string" ? value : value.length === 0 ? "empty" : null;
    if (status) {
      rows.push({
        key: `${root}${ref}\u0000${status}`,
        ref,
        name: "",
        depth,
        dir: false,
        open: null,
        letter: null,
        mine: false,
        read: false,
        status,
      });
      return;
    }
    for (const child of value as readonly TreeChild[]) {
      const path = ref === "" ? child.name : `${ref}/${child.name}`;
      const k = pathKey(path);
      const mine = marks?.changed.has(k) === true;
      const shown = child.dir && (open === "all" || open.has(path));
      rows.push({
        key: root + path,
        ref: path,
        name: child.name,
        depth,
        dir: child.dir,
        open: child.dir ? (open === "all" ? null : shown) : null,
        letter: child.dir ? null : (letters.get(path) ?? null),
        mine,
        read: !mine && marks?.read.has(k) === true,
        status: null,
      });
      if (shown) walk(path, depth + 1);
    }
  };
  walk("", input.depth ?? 0);
  return rows;
}
