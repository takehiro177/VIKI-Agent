// @vitest-environment node
import { expect, test } from "vitest";
import type { GitChip } from "../protocol";
import { vaultChangeState, vaultRows } from "./vaultRows";

const wire = (paths: unknown, truncated: unknown = false) => ({ paths, truncated });

const git = (over: Partial<GitChip> = {}) => ({
  git: {
    branch: "main",
    head: "abc1234",
    committed_at: "",
    dirty: 2,
    state: "known",
    ref_state: "branch",
    ...over,
  } satisfies GitChip,
});

test("the change state tells a list from the reasons there is none", () => {
  const listed = vaultRows(wire([]), []);
  const cut = vaultRows(wire([], true), []);
  expect(vaultChangeState(git(), "ready", listed)).toBe("listed");
  expect(vaultChangeState(git(), "loading", listed)).toBe("listed");
  expect(vaultChangeState(git(), "ready", cut)).toBe("cut");
  expect(vaultChangeState(null, "loading", null)).toBe("loading");
  expect(vaultChangeState(git(), "error", listed)).toBe("unknown");
  expect(vaultChangeState(git({ state: "unknown", dirty: null }), "ready", null)).toBe("unknown");
  expect(vaultChangeState(git({ state: "not_repository" }), "ready", null)).toBe("no_git");
  // Git answers and the server lists nothing: the vault lies in a bigger repository.
  expect(vaultChangeState(git(), "ready", null)).toBe("outside");
  expect(vaultChangeState(git({ dirty: 0 }), "ready", null)).toBe("listed");
});

test("a note row gets a letter, a name and its folder", () => {
  const out = vaultRows(
    wire([
      { path: "30-knowledge/Deny rules hold.md", change: "modified" },
      { path: "a.md", change: "added" },
      { path: "old/b.md", change: "deleted" },
      { path: "c.md", change: "untracked" },
      { path: "d.md", change: "conflicted" },
    ]),
    [],
  );
  expect(out?.rows.map((r) => [r.letter, r.name, r.dir, r.folder])).toEqual([
    ["M", "Deny rules hold.md", "30-knowledge", false],
    ["A", "a.md", "", false],
    ["D", "b.md", "old", false],
    ["U", "c.md", "", false],
    ["!", "d.md", "", false],
  ]);
  expect(out?.truncated).toBe(false);
});

test("an untracked folder keeps no trailing slash in its name", () => {
  const out = vaultRows(wire([{ path: "00-inbox/", change: "untracked" }]), []);
  expect(out?.rows[0]).toMatchObject({
    name: "00-inbox",
    dir: "",
    folder: true,
    path: "00-inbox/",
  });
  const nested = vaultRows(wire([{ path: "10-projects/x/", change: "untracked" }]), []);
  expect(nested?.rows[0]).toMatchObject({ name: "x", dir: "10-projects", folder: true });
});

test("a value that is not an object is null; bad rows are dropped", () => {
  for (const bad of [null, undefined, "x", 3, [], wire("nope")]) {
    expect(vaultRows(bad, [])).toBeNull();
  }
  const out = vaultRows(
    wire(
      [
        null,
        "x",
        { path: "", change: "added" },
        { path: 4, change: "added" },
        { path: "a.md", change: "renamed" },
        { path: "ok.md", change: "added" },
        { path: "ok.md", change: "modified" },
      ],
      "yes",
    ),
    [],
  );
  expect(out?.rows.map((r) => r.path)).toEqual(["ok.md"]);
  expect(out?.truncated).toBe(false);
  expect(vaultRows(wire([], true), [])?.truncated).toBe(true);
});

test("mine matches the chat's changed paths ignoring case and separators", () => {
  const out = vaultRows(
    wire([
      { path: "30-knowledge/Deny Rules.md", change: "modified" },
      { path: "other.md", change: "modified" },
      { path: "00-inbox/", change: "untracked" },
      { path: "elsewhere/", change: "untracked" },
    ]),
    ["30-KNOWLEDGE\\deny rules.md", "00-inbox/capture.md"],
  );
  expect(out?.rows.map((r) => r.mine)).toEqual([true, false, true, false]);
});
