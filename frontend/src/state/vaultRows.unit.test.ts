// @vitest-environment node
import { expect, test } from "vitest";
import { vaultRows } from "./vaultRows";

const wire = (paths: unknown, truncated: unknown = false) => ({ paths, truncated });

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
