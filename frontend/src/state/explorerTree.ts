import type { ChangeStatus, CodeChanges } from "../clients/code/codeApi";
import type { VaultRow } from "./vaultRows";

// Pure rows for the right rail's Explorer: no React, no reads, no clock. The component memoises on
// the flatten input, so every function here is deterministic in its arguments.

export type GitLetter = "A" | "M" | "D" | "R" | "U" | "!";
export interface ChatMarks {
  /** What the chat changed: each `pathKey` with the path in the chat's own spelling. */
  changed: ReadonlyMap<string, string>;
  read: ReadonlySet<string>;
}
export interface TreeChild {
  name: string;
  dir: boolean;
}
/** "links": the folder holds only links and other special entries, which the tree leaves out. */
export type DirStatus = "loading" | "error" | "gone" | "links";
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
  /** A file with a letter is a changed file: the opener asks for its diff. A folder has a letter only
   * when Git tracks nothing in it. */
  letter: GitLetter | null;
  mine: boolean;
  read: boolean;
  status: DirStatus | "empty" | null;
}

const slashes = (path: string): string => path.replaceAll("\\", "/");

/** Windows paths differ only by case, a chat's tool paths may carry backslashes, and a Mac can store
 * a name with its marks apart while Git prints them joined. */
export function pathKey(path: string): string {
  return slashes(path).toLowerCase().normalize("NFC");
}

export function chatMarks(changed: readonly string[], read: readonly string[]): ChatMarks {
  return {
    changed: new Map(changed.map((path) => [pathKey(path), slashes(path)])),
    read: new Set(read.map(pathKey)),
  };
}

const has = (a: ChangeStatus, b: ChangeStatus, ...codes: ChangeStatus[]): boolean =>
  codes.includes(a) || codes.includes(b);

/** One letter per change: untracked U, unmerged !, then D > A > R (rename or copy) > M (modify or
 * type change). A pair with nothing changed has no letter. Keys use forward slashes, as the tree's.
 * Git names an untracked folder and not its files: that key keeps its trailing slash, and `letterOf`
 * reads it for every path below. */
export function codeLetters(changes: CodeChanges): Map<string, GitLetter> {
  const out = new Map<string, GitLetter>();
  for (const e of changes.entries) {
    const path = slashes(e.path);
    if (path === "") continue;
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

/** `codeLetters` for the vault's rows, with the same folder keys. VaultLetter is a subset of GitLetter. */
export function vaultLetters(rows: readonly VaultRow[]): Map<string, GitLetter> {
  return new Map(rows.map((r) => [slashes(r.path), r.letter]));
}

/** The letter of a file, or of a folder named with a trailing slash: its own, else that of the
 * untracked folder it is in. */
export function letterOf(letters: ReadonlyMap<string, GitLetter>, path: string): GitLetter | null {
  const own = letters.get(path);
  if (own) return own;
  const joined = path.normalize("NFC"); // as Git prints a Mac's file name
  if (joined !== path) return letterOf(letters, joined);
  for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) {
    const folder = letters.get(path.slice(0, at + 1));
    if (folder) return folder;
  }
  return null;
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

/** Paths whose last segment contains the query (trimmed, casefolded, either Unicode spelling). An empty query is every path. A
 * folder entry (trailing slash) matches on its own name, so its files do not match through it. */
export function findPaths(paths: readonly string[], query: string): string[] {
  const q = query.trim().normalize("NFC").toLowerCase();
  if (q === "") return [...paths];
  return paths.filter((p) => {
    const bare = slashes(p).replace(/\/+$/, "");
    return bare
      .slice(bare.lastIndexOf("/") + 1)
      .normalize("NFC")
      .toLowerCase()
      .includes(q);
  });
}

/** Changed only: the files of `among` with a git letter or changed by this chat, no folders, in
 * `among`'s spelling and order. */
export function changedPaths(
  letters: ReadonlyMap<string, GitLetter>,
  marks: ChatMarks | null,
  among: readonly string[],
): string[] {
  const mine = marks?.changed;
  return among.filter((p) => {
    const q = slashes(p);
    return !q.endsWith("/") && (letterOf(letters, q) !== null || mine?.has(pathKey(q)) === true);
  });
}

/** A folder's children once it is listed. One that holds only links is, and has none to show. */
export function listedIn(dirs: DirMap, ref: string): readonly TreeChild[] | null {
  const value = dirs.get(ref);
  if (value === "links") return [];
  return value === undefined || typeof value === "string" ? null : value;
}

/** The untracked folders, with a trailing slash, that a filtered tree must draw by themselves: Git
 * does not name their files, and a folder that is closed or not listed may hold more than the window
 * has seen. Folders inside an open one count too. */
export function untrackedFolders(
  dirs: DirMap,
  letters: ReadonlyMap<string, GitLetter>,
  open: ReadonlySet<string>,
): string[] {
  const out: string[] = [];
  const visit = (ref: string): void => {
    const listed = open.has(ref) ? listedIn(dirs, ref) : null;
    if (!listed?.length) out.push(`${ref}/`);
    else for (const child of listed) if (child.dir) visit(`${ref}/${child.name}`);
  };
  for (const key of letters.keys()) if (key.endsWith("/")) visit(key.slice(0, -1));
  return out;
}

/** The tree of a filter's `files` and `folders` (`untrackedFolders`). A closed folder is a toggle,
 * with what is known of it below; an open one that lists no file shows its status. */
export function filteredTree(
  files: readonly string[],
  folders: readonly string[],
  dirs: DirMap,
  open: ReadonlySet<string>,
): { dirs: DirMap; closed: ReadonlySet<string> } {
  const out = new Map(dirsFromPaths([...files, ...folders]));
  const closed = new Set<string>();
  for (const folder of folders) {
    const ref = folder.slice(0, -1);
    if (open.has(ref)) {
      const value = dirs.get(ref) ?? "loading";
      if (typeof value === "string") out.set(ref, value);
    } else {
      closed.add(ref);
      if (out.get(ref)?.length === 0) out.delete(ref);
    }
  }
  return { dirs: out, closed };
}

/** The visible rows, in draw order. `open: "all"` (Changed only, Find) draws every folder open and
 * not as a toggle, but for those in `closed`. A folder with a status, or with no entries, gets one
 * status row under it. Keys are the ref, with a NUL before a status so no file name can collide
 * with it. */
export function flattenRows(input: {
  dirs: DirMap;
  open: ReadonlySet<string> | "all";
  closed?: ReadonlySet<string>;
  depth?: number;
  letters: ReadonlyMap<string, GitLetter>;
  marks: ChatMarks | null;
}): ExplorerRow[] {
  const { dirs, open, closed, letters, marks } = input;
  const rows: ExplorerRow[] = [];
  const walk = (ref: string, depth: number): void => {
    const value = dirs.get(ref);
    if (value === undefined) return;
    const status = typeof value === "string" ? value : value.length === 0 ? "empty" : null;
    if (status) {
      rows.push({
        key: `${ref}\u0000${status}`,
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
        key: path,
        ref: path,
        name: child.name,
        depth,
        dir: child.dir,
        open: !child.dir ? null : open !== "all" ? shown : closed?.has(path) ? false : null,
        letter: letterOf(letters, child.dir ? `${path}/` : path),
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
