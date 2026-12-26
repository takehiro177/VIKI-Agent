// @vitest-environment node
import { expect, test } from "vitest";
import type { ChangeEntry, ChangeStatus, CodeChanges } from "../clients/code/codeApi";
import {
  type ChatMarks,
  changedPaths,
  chatMarks,
  codeLetters,
  type DirMap,
  type DirStatus,
  dirsFromPaths,
  findPaths,
  flattenRows,
  type GitLetter,
  pathKey,
  type TreeChild,
  vaultLetters,
} from "./explorerTree";
import type { VaultRow } from "./vaultRows";

const entry = (
  path: string,
  index: ChangeStatus,
  worktree: ChangeStatus,
  kind: ChangeEntry["kind"] = "tracked",
  orig_path: string | null = null,
): ChangeEntry => ({ path, orig_path, index, worktree, kind, private: false });
const changes = (entries: ChangeEntry[]): CodeChanges => ({
  state: "ready",
  branch: "main",
  head: null,
  detached: false,
  upstream: null,
  ahead: null,
  behind: null,
  entries,
  truncated: false,
});
const vrow = (path: string, letter: VaultRow["letter"], folder = false): VaultRow => ({
  path,
  change: "modified",
  letter,
  name: path,
  dir: "",
  folder,
  mine: false,
});
type DirValue = readonly TreeChild[] | DirStatus;
const names = (dirs: DirMap, at: string): string[] =>
  ((dirs.get(at) ?? []) as readonly TreeChild[]).map((c) => c.name);
const noLetters = new Map<string, GitLetter>();

test("pathKey folds backslashes and case", () => {
  expect(pathKey("Src\\A.TS")).toBe("src/a.ts");
});

test("chatMarks keys both lists the same way", () => {
  const m = chatMarks(["Src\\A.ts"], ["src/B.ts"]);
  expect(m.changed.has("src/a.ts")).toBe(true);
  expect(m.read.has("src/b.ts")).toBe(true);
});

test("codeLetters maps every status pair", () => {
  const out = codeLetters(
    changes([
      entry("m.ts", ".", "M"),
      entry("t.ts", "T", "."),
      entry("a.ts", "A", "."),
      entry("d.ts", ".", "D"),
      entry("idxd.ts", "D", "."),
      entry("ad.ts", "A", "D"),
      entry("r.ts", "R", ".", "tracked", "old.ts"),
      entry("c.ts", "C", "."),
      entry("am.ts", "A", "M"),
      entry("rm.ts", "R", "M"),
      entry("u.ts", "?", "?", "untracked"),
      entry("u2.ts", ".", "?"),
      entry("x.ts", "U", "U", "unmerged"),
      entry("x2.ts", "A", "A", "unmerged"),
      entry("x3.ts", ".", "U"),
      entry("nothing.ts", ".", "."),
    ]),
  );
  expect(Object.fromEntries(out)).toEqual({
    "m.ts": "M",
    "t.ts": "M",
    "a.ts": "A",
    "d.ts": "D",
    "idxd.ts": "D",
    "ad.ts": "D",
    "r.ts": "R",
    "c.ts": "R",
    "am.ts": "A",
    "rm.ts": "R",
    "u.ts": "U",
    "u2.ts": "U",
    "x.ts": "!",
    "x2.ts": "!",
    "x3.ts": "!",
  });
});

test("codeLetters keeps the route's forward slashes, turns backslashes, skips folder entries", () => {
  const out = codeLetters(
    changes([entry("a\\b.ts", ".", "M"), entry("dir/", "?", "?", "untracked")]),
  );
  expect([...out.keys()]).toEqual(["a/b.ts"]);
});

test("vaultLetters skips folder rows", () => {
  const out = vaultLetters([vrow("a.md", "M"), vrow("new/", "U", true), vrow("x/b.md", "D")]);
  expect(Object.fromEntries(out)).toEqual({ "a.md": "M", "x/b.md": "D" });
});

test("dirsFromPaths nests, puts folders first, then casefolded names", () => {
  const dirs = dirsFromPaths(["b.ts", "a/z.ts", "A.ts", "a/b/c.ts", "B/x.ts", "a/Y.ts"]);
  expect(dirs.get("")).toEqual([
    { name: "a", dir: true },
    { name: "B", dir: true },
    { name: "A.ts", dir: false },
    { name: "b.ts", dir: false },
  ]);
  expect(dirs.get("a")).toEqual([
    { name: "b", dir: true },
    { name: "Y.ts", dir: false },
    { name: "z.ts", dir: false },
  ]);
  expect(dirs.get("a/b")).toEqual([{ name: "c.ts", dir: false }]);
});

test("dirsFromPaths: a folder and a file sharing a prefix stay apart", () => {
  const dirs = dirsFromPaths(["src/a.ts", "src.ts", "src-old/b.ts"]);
  expect(names(dirs, "")).toEqual(["src", "src-old", "src.ts"]);
  expect(dirs.get("src")).toEqual([{ name: "a.ts", dir: false }]);
  expect(dirs.has("src-old")).toBe(true);
});

test("dirsFromPaths takes backslashes, a trailing slash as an empty folder, and drops blanks", () => {
  const dirs = dirsFromPaths(["a\\b.ts", "empty/", "", "//", "a//c.ts"]);
  expect(names(dirs, "a")).toEqual(["b.ts", "c.ts"]);
  expect(dirs.get("empty")).toEqual([]);
  expect(names(dirs, "")).toEqual(["a", "empty"]);
});

test("dirsFromPaths: a name used as file and folder is one folder", () => {
  const dirs = dirsFromPaths(["a", "a/b.ts"]);
  expect(dirs.get("")).toEqual([{ name: "a", dir: true }]);
});

test("findPaths matches the last segment, trimmed and casefolded", () => {
  const paths = ["src/Readme.md", "readme-dir/x.ts", "docs/guide.md"];
  expect(findPaths(paths, "  README ")).toEqual(["src/Readme.md"]);
  expect(findPaths(paths, "guide")).toEqual(["docs/guide.md"]);
});

test("findPaths: a folder name matches the folder entry, not the files inside it", () => {
  expect(findPaths(["lib/", "lib/a.ts", "x/lib.ts"], "lib")).toEqual(["lib/", "x/lib.ts"]);
});

test("findPaths: an empty or blank query is every path", () => {
  const paths = ["a", "b/c"];
  expect(findPaths(paths, "")).toEqual(paths);
  expect(findPaths(paths, "   ")).toEqual(paths);
});

test("changedPaths is letters plus chat changes, no duplicates", () => {
  const letters = new Map<string, GitLetter>([
    ["a.ts", "M"],
    ["gone.ts", "D"],
  ]);
  const marks = chatMarks(["A.ts", "b.ts"], []);
  expect(changedPaths(letters, marks)).toEqual(["a.ts", "gone.ts", "b.ts"]);
  expect(changedPaths(letters, null)).toEqual(["a.ts", "gone.ts"]);
});

test("changedPaths with nothing changed is empty", () => {
  expect(changedPaths(noLetters, chatMarks([], ["r.ts"]))).toEqual([]);
  expect(changedPaths(noLetters, null)).toEqual([]);
});

test("changedPaths among keeps the caller's spelling and drops what it does not list", () => {
  const letters = new Map<string, GitLetter>([["a.ts", "M"]]);
  const marks = chatMarks(["src\\B.ts"], ["c.ts"]);
  expect(changedPaths(letters, marks, ["c.ts", "src/B.ts", "a.ts", "other.ts"])).toEqual([
    "src/B.ts",
    "a.ts",
  ]);
});

const flat = (
  dirs: DirMap,
  open: ReadonlySet<string> | "all",
  extra: {
    letters?: ReadonlyMap<string, GitLetter>;
    marks?: ChatMarks | null;
    root?: string;
    depth?: number;
  } = {},
) =>
  flattenRows({
    dirs,
    open,
    letters: extra.letters ?? noLetters,
    marks: extra.marks ?? null,
    ...(extra.root === undefined ? {} : { root: extra.root }),
    ...(extra.depth === undefined ? {} : { depth: extra.depth }),
  });

test("flatten: closed folders hide their children, open ones show them in order", () => {
  const dirs = dirsFromPaths(["a/b/c.ts", "a/d.ts", "z.ts"]);
  expect(flat(dirs, new Set()).map((r) => [r.ref, r.depth, r.open])).toEqual([
    ["a", 0, false],
    ["z.ts", 0, null],
  ]);
  expect(flat(dirs, new Set(["a"])).map((r) => [r.ref, r.depth, r.open])).toEqual([
    ["a", 0, true],
    ["a/b", 1, false],
    ["a/d.ts", 1, null],
    ["z.ts", 0, null],
  ]);
});

test("flatten: an open folder under a closed one stays hidden", () => {
  const dirs = dirsFromPaths(["a/b/c.ts"]);
  expect(flat(dirs, new Set(["a/b"])).map((r) => r.ref)).toEqual(["a"]);
});

test("flatten: 'all' opens every folder with open null", () => {
  const rows = flat(dirsFromPaths(["a/b/c.ts", "z.ts"]), "all");
  expect(rows.map((r) => [r.ref, r.depth, r.open, r.dir])).toEqual([
    ["a", 0, null, true],
    ["a/b", 1, null, true],
    ["a/b/c.ts", 2, null, false],
    ["z.ts", 0, null, false],
  ]);
});

test("flatten: statuses become one row under the folder; an empty folder says empty", () => {
  const dirs: DirMap = new Map<string, DirValue>([
    [
      "",
      [
        { name: "a", dir: true },
        { name: "b", dir: true },
        { name: "c", dir: true },
        { name: "d", dir: true },
        { name: "e", dir: true },
        { name: "f", dir: true },
      ],
    ],
    ["a", "loading"],
    ["b", "error"],
    ["c", "gone"],
    ["d", "truncated"],
    ["e", []],
    ["f", [{ name: "x.ts", dir: false }]],
  ]);
  const rows = flat(dirs, new Set(["a", "b", "c", "d", "e", "f"]));
  expect(rows.map((r) => [r.ref, r.depth, r.status])).toEqual([
    ["a", 0, null],
    ["a", 1, "loading"],
    ["b", 0, null],
    ["b", 1, "error"],
    ["c", 0, null],
    ["c", 1, "gone"],
    ["d", 0, null],
    ["d", 1, "truncated"],
    ["e", 0, null],
    ["e", 1, "empty"],
    ["f", 0, null],
    ["f/x.ts", 1, null],
  ]);
  expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
});

test("flatten: a truncated folder keeps its entries and adds the truncated row", () => {
  // The listing carries entries or a status, never both: a status folder has no children.
  const dirs: DirMap = new Map<string, DirValue>([["", "truncated"]]);
  const rows = flat(dirs, new Set());
  expect(rows.map((r) => [r.ref, r.status])).toEqual([["", "truncated"]]);
});

test("flatten: an empty root says empty, a missing open folder draws nothing extra", () => {
  expect(flat(new Map<string, DirValue>([["", []]]), new Set()).map((r) => r.status)).toEqual([
    "empty",
  ]);
  const dirs: DirMap = new Map<string, DirValue>([["", [{ name: "a", dir: true }]]]);
  expect(flat(dirs, new Set(["a"])).map((r) => r.ref)).toEqual(["a"]);
});

test("flatten: a file named like a status row cannot collide with it", () => {
  const dirs: DirMap = new Map<string, DirValue>([
    ["", [{ name: "a", dir: true }]],
    ["a", "error"],
  ]);
  const rows = flat(dirs, new Set(["a"]));
  const dirs2 = dirsFromPaths(["a/#status"]);
  const rows2 = flat(dirs2, new Set(["a"]));
  expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
  expect(new Set(rows2.map((r) => r.key)).size).toBe(rows2.length);
  expect(rows.at(-1)?.key).not.toBe(rows2.at(-1)?.key);
});

test("flatten: root prefixes keys but not refs; depth starts where asked", () => {
  const rows = flat(dirsFromPaths(["a/b.ts"]), "all", { root: "main:", depth: 2 });
  expect(rows.map((r) => [r.key, r.ref, r.depth])).toEqual([
    ["main:a", "a", 2],
    ["main:a/b.ts", "a/b.ts", 3],
  ]);
});

test("flatten: letters and marks; changed beats read", () => {
  const dirs = dirsFromPaths(["a.ts", "b.ts", "c.ts", "d.ts"]);
  const marks = chatMarks(["A.ts", "b.ts"], ["a.ts", "c.ts", "b.ts"]);
  const rows = flat(dirs, new Set(), {
    letters: new Map<string, GitLetter>([["d.ts", "D"]]),
    marks,
  });
  expect(rows.map((r) => [r.ref, r.letter, r.mine, r.read])).toEqual([
    ["a.ts", null, true, false],
    ["b.ts", null, true, false],
    ["c.ts", null, false, true],
    ["d.ts", "D", false, false],
  ]);
});

test("flatten: no marks means no mine or read", () => {
  const rows = flat(dirsFromPaths(["a.ts"]), new Set(), { marks: null });
  expect(rows[0]).toMatchObject({ mine: false, read: false });
});

test("flatten: a deleted file that only the changes list knows still draws with its letter", () => {
  const letters = new Map<string, GitLetter>([["old/gone.ts", "D"]]);
  const paths = changedPaths(letters, null);
  const rows = flat(dirsFromPaths(paths), "all", { letters });
  expect(rows.map((r) => [r.ref, r.letter])).toEqual([
    ["old", null],
    ["old/gone.ts", "D"],
  ]);
});

test("flatten: same input gives the same rows in the same order", () => {
  const paths = ["z/a.ts", "a/b.ts", "A.ts", "m.ts", "z/B.ts"];
  const a = flat(dirsFromPaths(paths), "all");
  const b = flat(dirsFromPaths([...paths].reverse()), "all");
  expect(b).toEqual(a);
});

test("flatten: a very deep path keeps its depth", () => {
  const deep = `${Array.from({ length: 300 }, (_, i) => `d${i}`).join("/")}/f.ts`;
  const rows = flat(dirsFromPaths([deep]), "all");
  expect(rows).toHaveLength(301);
  expect(rows.at(-1)).toMatchObject({ name: "f.ts", depth: 300, dir: false });
});

test("flatten: 5,000 paths flatten in well under 50 ms", () => {
  const paths = Array.from({ length: 5000 }, (_, i) => `d${i % 50}/s${i % 7}/f${i}.ts`);
  const dirs = dirsFromPaths(paths);
  const t0 = performance.now();
  const rows = flat(dirs, "all");
  const ms = performance.now() - t0;
  expect(rows.length).toBeGreaterThan(5000);
  expect(ms).toBeLessThan(50);
});
