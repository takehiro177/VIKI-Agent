import { expect, test } from "vitest";
import { MAX_LAYOUT_CHARS, MAX_V3_LAYOUT_CHARS, parseLayout, serializeLayout } from "./paneFormat";
import {
  closeTab,
  groups,
  kindOf,
  moveTab,
  openFile,
  openTab,
  openTerminal,
  type PaneGroup,
  type PaneLayout,
  pinTab,
  resize,
  singlePane,
  splitFile,
} from "./panes";

function uuid(n: number): string {
  return `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
}

const TAB_A = uuid(1);
const TAB_B = uuid(2);
const TAB_C = uuid(3);
const TAB_D = uuid(4);

const BASE_ROOT = { group: "g1", tabs: [TAB_A], active: TAB_A };

test("round trips a single group", () => {
  const l = openTab(openTab(singlePane(), TAB_A), TAB_B);
  expect(groups(l)).toHaveLength(1);
  expect(parseLayout(serializeLayout(l))).toEqual(l);
});

test("round trips two groups", () => {
  let l = openTab(singlePane(), TAB_A);
  l = moveTab(l, TAB_B, { group: "g1", zone: "right" });
  expect(groups(l)).toHaveLength(2);
  expect(parseLayout(serializeLayout(l))).toEqual(l);
});

test("round trips four groups, pinned tabs included", () => {
  let l = openTab(singlePane(), TAB_A);
  l = moveTab(l, TAB_B, { group: "g1", zone: "right" });
  l = moveTab(l, TAB_C, { group: "g1", zone: "bottom" });
  l = moveTab(l, TAB_D, { group: "g1", zone: "left" });
  l = pinTab(l, TAB_A, true);
  expect(groups(l)).toHaveLength(4);
  expect(l.pinned).toEqual([TAB_A]);
  expect(parseLayout(serializeLayout(l))).toEqual(l);
});

test("rejects an extra top-level key", () => {
  const text = JSON.stringify({ v: 1, focused: "g1", pinned: [], root: BASE_ROOT, extra: true });
  expect(parseLayout(text)).toBeNull();
});

test("rejects a version other than 1", () => {
  const text = JSON.stringify({ v: 2, focused: "g1", pinned: [], root: BASE_ROOT });
  expect(parseLayout(text)).toBeNull();
});

test("rejects the same tab open in two groups", () => {
  const text = JSON.stringify({
    v: 1,
    focused: "g1",
    pinned: [],
    root: {
      split: "s1",
      dir: "row",
      sizes: [0.5, 0.5],
      children: [
        { group: "g1", tabs: [TAB_A], active: TAB_A },
        { group: "g2", tabs: [TAB_A], active: TAB_A },
      ],
    },
  });
  expect(parseLayout(text)).toBeNull();
});

test("rejects an uppercase UUID", () => {
  const upper = "0123456a-89ab-4cde-8f01-23456789abcd".toUpperCase();
  const text = JSON.stringify({
    v: 1,
    focused: "g1",
    pinned: [],
    root: { group: "g1", tabs: [upper], active: upper },
  });
  expect(parseLayout(text)).toBeNull();
});

test("rejects text over MAX_LAYOUT_CHARS", () => {
  expect(parseLayout("a".repeat(MAX_LAYOUT_CHARS + 1))).toBeNull();
});

test("rejects a non-finite size", () => {
  const text = JSON.stringify({
    v: 1,
    focused: "g1",
    pinned: [],
    root: {
      split: "s1",
      dir: "row",
      sizes: [Number.NaN, 0.5],
      children: [
        { group: "g1", tabs: [TAB_A], active: TAB_A },
        { group: "g2", tabs: [TAB_B], active: TAB_B },
      ],
    },
  });
  expect(parseLayout(text)).toBeNull();
});

test("rejects a tree over 7 nodes", () => {
  const leaf = (id: string, tab: string) => ({ group: id, tabs: [tab], active: tab });
  const text = JSON.stringify({
    v: 1,
    focused: "g1",
    pinned: [],
    root: {
      split: "s1",
      dir: "row",
      sizes: [0.34, 0.33, 0.33],
      children: [
        {
          split: "s2",
          dir: "column",
          sizes: [0.5, 0.5],
          children: [
            {
              split: "s3",
              dir: "row",
              sizes: [0.5, 0.5],
              children: [leaf("g4", TAB_D), leaf("g5", uuid(5))],
            },
            leaf("g3", TAB_C),
          ],
        },
        leaf("g1", TAB_A),
        leaf("g2", TAB_B),
      ],
    },
  });
  expect(parseLayout(text)).toBeNull();
});

test("rejects a non-string input", () => {
  expect(parseLayout(42)).toBeNull();
});

test("serializes 64 tabs and 64 pins within MAX_LAYOUT_CHARS", () => {
  const allTabs = Array.from({ length: 64 }, (_, i) => uuid(i));
  let l = singlePane();
  for (const tab of allTabs) l = openTab(l, tab);
  for (const tab of allTabs) l = pinTab(l, tab, true);
  expect(l.pinned).toHaveLength(64);
  expect(serializeLayout(l).length).toBeLessThanOrEqual(MAX_LAYOUT_CHARS);
});

const FILE_A = { workspaceId: "w1", ref: "notes/a.md" };
const FILE_B = { workspaceId: "w1", ref: "notes/b.md" };

test("a files-less layout still serializes as v1 (no files key)", () => {
  const l = openTab(singlePane(), TAB_A);
  const text = serializeLayout(l);
  expect(JSON.parse(text).v).toBe(1);
  expect("files" in JSON.parse(text)).toBe(false);
});

test("round trips a layout with file tabs as v2", () => {
  let l = openTab(singlePane(), TAB_A);
  l = openFile(l, FILE_A, () => true) as PaneLayout;
  l = openFile(l, FILE_B, () => true) as PaneLayout; // same file group: adds a second file tab
  const text = serializeLayout(l);
  const parsedJson = JSON.parse(text);
  expect(parsedJson.v).toBe(2);
  expect(parsedJson.files).toBeDefined();
  expect(parseLayout(text)).toEqual(l);
});

test("serializeLayout writes files in ascending f-number order regardless of insertion order", () => {
  let l = openFile(singlePane(), FILE_A, () => true) as PaneLayout; // f1
  l = openFile(l, FILE_B, () => true) as PaneLayout; // f2
  const FILE_C = { workspaceId: "w1", ref: "notes/c.md" };
  l = openFile(l, FILE_C, () => true) as PaneLayout; // f3
  l = closeTab(l, "f2"); // frees f2; files' insertion order is now f1, f3
  const FILE_D = { workspaceId: "w1", ref: "notes/d.md" };
  l = openFile(l, FILE_D, () => true) as PaneLayout; // reuses f2 (smallest free)
  expect(Object.keys(l.files)).toEqual(["f1", "f3", "f2"]); // scrambled insertion order, confirmed

  const text = serializeLayout(l);
  const wireFiles = JSON.parse(text).files as Record<string, unknown>;
  expect(Object.keys(wireFiles)).toEqual(["f1", "f2", "f3"]); // written in ascending order regardless
});

test("parseLayout accepts v1 (no files key) exactly as before", () => {
  const text = JSON.stringify({ v: 1, focused: "g1", pinned: [], root: BASE_ROOT });
  expect(parseLayout(text)).not.toBeNull();
});

test("rejects a files key under v1 (extra top-level key)", () => {
  const text = JSON.stringify({
    v: 1,
    focused: "g1",
    pinned: [],
    root: BASE_ROOT,
    files: {},
  });
  expect(parseLayout(text)).toBeNull();
});

test("accepts a v2 payload with an empty files object", () => {
  const text = JSON.stringify({ v: 2, focused: "g1", pinned: [], root: BASE_ROOT, files: {} });
  expect(parseLayout(text)).not.toBeNull();
});

test("rejects a file tab id out of range", () => {
  for (const badId of ["f0", "f65", "f100"]) {
    const text = JSON.stringify({
      v: 2,
      focused: "g1",
      pinned: [],
      root: { group: "g1", tabs: [badId], active: badId },
      files: { [badId]: ["w1", "ref.md"] },
    });
    expect(parseLayout(text)).toBeNull();
  }
});

test("rejects a file tab with no matching files entry", () => {
  const text = JSON.stringify({
    v: 2,
    focused: "g1",
    pinned: [],
    root: { group: "g1", tabs: ["f1"], active: "f1" },
    files: {},
  });
  expect(parseLayout(text)).toBeNull();
});

test("rejects an orphan files entry with no matching tab", () => {
  const text = JSON.stringify({
    v: 2,
    focused: "g1",
    pinned: [],
    root: { group: "g1", tabs: ["f1"], active: "f1" },
    files: { f1: ["w1", "a.md"], f2: ["w1", "b.md"] },
  });
  expect(parseLayout(text)).toBeNull();
});

test("rejects a group mixing a chat tab and a file tab", () => {
  const text = JSON.stringify({
    v: 2,
    focused: "g1",
    pinned: [],
    root: { group: "g1", tabs: [TAB_A, "f1"], active: TAB_A },
    files: { f1: ["w1", "a.md"] },
  });
  expect(parseLayout(text)).toBeNull();
});

// A chat group alongside the file group, needed only so these ref/workspace-id-bound fixtures
// don't trip the separate "a file group needs a chat group too" rule.
const FILE_PLUS_CHAT_ROOT = {
  split: "s1",
  dir: "row",
  sizes: [0.5, 0.5],
  children: [BASE_ROOT, { group: "g2", tabs: ["f1"], active: "f1" }],
};

test("rejects an invalid workspace id (empty, too long, or a control character)", () => {
  const refFor = (workspaceId: string) =>
    JSON.stringify({
      v: 2,
      focused: "g1",
      pinned: [],
      root: FILE_PLUS_CHAT_ROOT,
      files: { f1: [workspaceId, "a.md"] },
    });
  expect(parseLayout(refFor(""))).toBeNull();
  expect(parseLayout(refFor("w".repeat(65)))).toBeNull();
  expect(parseLayout(refFor("w1\u0007"))).toBeNull();
  expect(parseLayout(refFor("w".repeat(64)))).not.toBeNull(); // exactly at the bound: fine
});

test("rejects an invalid ref (empty, too long, a control character, or a leading slash)", () => {
  const layoutWithRef = (ref: string) =>
    JSON.stringify({
      v: 2,
      focused: "g1",
      pinned: [],
      root: FILE_PLUS_CHAT_ROOT,
      files: { f1: ["w1", ref] },
    });
  expect(parseLayout(layoutWithRef(""))).toBeNull();
  expect(parseLayout(layoutWithRef("x".repeat(1025)))).toBeNull();
  expect(parseLayout(layoutWithRef("a\u0000b"))).toBeNull();
  expect(parseLayout(layoutWithRef("/abs/path.md"))).toBeNull();
  expect(parseLayout(layoutWithRef("\\abs\\path.md"))).toBeNull();
  expect(parseLayout(layoutWithRef("x".repeat(1024)))).not.toBeNull(); // exactly at the bound
});

test("serializeLayout drops inactive file tabs from the last group first to stay within budget", () => {
  // group A (tree-first): small, one inactive tab — must survive untouched. The chat-group rule
  // keeps the bare singlePane's original (empty) chat group alongside it; look group A up by its
  // tab rather than assuming it is groups(l)[0].
  let l = openFile(singlePane(), FILE_A, () => true) as PaneLayout;
  l = openFile(l, FILE_B, () => true) as PaneLayout; // group A: [f1 inactive, f2 active]
  const groupA = groups(l).find((g) => g.tabs.includes("f1")) as PaneGroup;
  expect(groupA.tabs).toEqual(["f1", "f2"]);

  // group B (tree-last): bulked up with many large, inactive file tabs.
  l = splitFile(l, "f1", "right") as PaneLayout; // group B: [copy of f1], focused
  for (let i = 0; i < 20; i += 1) {
    l = openFile(
      l,
      { workspaceId: "w1", ref: `large-${i}-${"x".repeat(1000)}` },
      () => true,
    ) as PaneLayout;
  }
  const groupB = groups(l).find((g) => g.id !== groupA.id && kindOf(g) === "file") as PaneGroup;
  const groupBActive = groupB.active as string;

  const text = serializeLayout(l);
  expect(text.length).toBeLessThanOrEqual(MAX_LAYOUT_CHARS);
  const parsed = parseLayout(text);
  expect(parsed).not.toBeNull();
  const after = parsed as PaneLayout;

  expect(after.files.f1).toEqual(FILE_A); // group A's (tree-first) inactive tab survived
  expect(after.files[groupBActive]).toBeDefined(); // the active tab is never dropped
  const afterGroupB = groups(after).find((g) => g.id === groupB.id) as PaneGroup;
  expect(afterGroupB.tabs.length).toBeLessThan(groupB.tabs.length); // something was dropped
});

test("splitFile's eviction keeps a 64-tab layout parseable; a bad ref never enters files", () => {
  let l = openTab(singlePane(), uuid(100));
  for (let i = 101; i <= 162; i += 1) l = openTab(l, uuid(i)); // chat group: 63 tabs
  l = openFile(l, FILE_A, () => true) as PaneLayout; // + file group: f1 (64 tabs total, at the cap)

  l = splitFile(l, "f1", "right"); // copies f1 into f2: one tab over the cap
  const all = groups(l).flatMap((g) => g.tabs);
  expect(all).toHaveLength(64); // evicted back down to the cap, never left over it

  const parsed = parseLayout(serializeLayout(l));
  expect(parsed).not.toBeNull();
  expect(groups(parsed as PaneLayout).flatMap((g) => g.tabs)).toHaveLength(64);

  // An over-long, control-character or leading-slash ref is refused before it ever reaches `files`.
  expect(openFile(l, { workspaceId: "w1", ref: "x".repeat(1025) }, () => true)).toBeNull();
  expect(openFile(l, { workspaceId: "w1", ref: "a\u0000b" }, () => true)).toBeNull();
  expect(openFile(l, { workspaceId: "w1", ref: "/abs.md" }, () => true)).toBeNull();
  expect(Object.keys(l.files)).toEqual(["f1", "f2"]); // untouched by the three refusals above
});

// -- v3: terminal tabs, kept out of the setting's form ------------------------------------------

const TERM_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TERM_2 = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

test("a terminal-free layout writes the same bytes in both forms", () => {
  const v1 = openTab(singlePane(), TAB_A);
  expect(serializeLayout(v1)).toBe(
    `{"v":1,"focused":"g1","pinned":[],"root":{"group":"g1","tabs":["${TAB_A}"],"active":"${TAB_A}"}}`,
  );
  expect(serializeLayout(v1, { terminals: false })).toBe(serializeLayout(v1));
  const v2 = openFile(v1, FILE_A, () => true) as PaneLayout;
  expect(serializeLayout(v2, { terminals: false })).toBe(serializeLayout(v2));
});

test("round trips a layout with terminal tabs as v3", () => {
  let l = openTab(singlePane(), TAB_A);
  l = openTerminal(l, TERM_1) as PaneLayout;
  l = openTerminal(l, TERM_2) as PaneLayout;
  const text = serializeLayout(l);
  const wire = JSON.parse(text);
  expect(wire.v).toBe(3);
  expect(wire.terminals).toEqual({ t1: TERM_1, t2: TERM_2 });
  expect(wire.files).toEqual({});
  expect(parseLayout(text)).toEqual(l);
});

test("round trips terminal tabs beside file tabs as v3", () => {
  let l = openTerminal(openTab(singlePane(), TAB_A), TERM_1) as PaneLayout;
  l = openFile(l, FILE_A, () => true) as PaneLayout;
  const text = serializeLayout(l);
  expect(JSON.parse(text).v).toBe(3);
  expect(parseLayout(text)).toEqual(l);
});

test("the setting's form drops terminal tabs; an active terminal leaves its group with no active tab", () => {
  const l = openTerminal(openTab(singlePane(), TAB_A), TERM_1) as PaneLayout;
  expect(groups(l)[0]?.active).toBe("t1");
  const text = serializeLayout(l, { terminals: false });
  expect(text).toBe(
    `{"v":1,"focused":"g1","pinned":[],"root":{"group":"g1","tabs":["${TAB_A}"],"active":null}}`,
  );
  const withFile = openFile(l, FILE_A, () => true) as PaneLayout;
  const v2 = serializeLayout(withFile, { terminals: false });
  expect(JSON.parse(v2).v).toBe(2);
  expect(v2).not.toMatch(/"t1"|terminals/);
  expect(parseLayout(v2)).not.toBeNull();
});

test("the setting's form drops a group that held only terminal tabs", () => {
  let l = openTab(singlePane(), TAB_A);
  l = openTerminal(l, TERM_1) as PaneLayout;
  l = moveTab(l, "t1", { group: "g1", zone: "right" });
  expect(groups(l)).toHaveLength(2);
  expect(serializeLayout(l, { terminals: false })).toBe(
    serializeLayout(openTab(singlePane(), TAB_A)),
  );
});

/** A v3 text: TAB_A and `tabs` in g1, which is active on TAB_A. */
function v3Text(
  tabs: readonly string[],
  terminals: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    v: 3,
    focused: "g1",
    pinned: [],
    root: { group: "g1", tabs: [TAB_A, ...tabs], active: TAB_A },
    files: {},
    terminals,
    ...extra,
  });
}

test("accepts a well-formed v3 text", () => {
  expect(parseLayout(v3Text(["t1"], { t1: TERM_1 }))).not.toBeNull();
});

test("rejects a terminal tab in a file group", () => {
  const text = JSON.stringify({
    v: 3,
    focused: "g1",
    pinned: [],
    root: {
      split: "s1",
      dir: "row",
      sizes: [0.5, 0.5],
      children: [BASE_ROOT, { group: "g2", tabs: ["f1", "t1"], active: "f1" }],
    },
    files: { f1: ["w1", "a.md"] },
    terminals: { t1: TERM_1 },
  });
  expect(parseLayout(text)).toBeNull();
});

test("rejects a pinned terminal tab", () => {
  expect(parseLayout(v3Text(["t1"], { t1: TERM_1 }, { pinned: ["t1"] }))).toBeNull();
});

test("rejects a terminal id that is not a canonical lower-case UUID", () => {
  expect(parseLayout(v3Text(["t1"], { t1: TERM_1.toUpperCase() }))).toBeNull();
});

test("rejects a terminals key outside t1..t16", () => {
  expect(parseLayout(v3Text(["t17"], { t17: TERM_1 }))).toBeNull();
});

test("rejects two tabs for one terminal", () => {
  expect(parseLayout(v3Text(["t1", "t2"], { t1: TERM_1, t2: TERM_1 }))).toBeNull();
});

test("rejects a terminals entry with no tab", () => {
  expect(parseLayout(v3Text(["t1"], { t1: TERM_1, t2: TERM_2 }))).toBeNull();
});

test("rejects a terminal tab with no terminals entry", () => {
  expect(parseLayout(v3Text(["t1", "t2"], { t1: TERM_1 }))).toBeNull();
});

test("rejects a terminals map under v1", () => {
  const text = JSON.stringify({
    v: 1,
    focused: "g1",
    pinned: [],
    root: BASE_ROOT,
    terminals: {},
  });
  expect(parseLayout(text)).toBeNull();
});

test("rejects a terminals map under v2", () => {
  const text = JSON.stringify({
    v: 2,
    focused: "g1",
    pinned: [],
    root: BASE_ROOT,
    files: {},
    terminals: {},
  });
  expect(parseLayout(text)).toBeNull();
});

test("rejects a terminal tab under v1", () => {
  const text = JSON.stringify({
    v: 1,
    focused: "g1",
    pinned: [],
    root: { group: "g1", tabs: [TAB_A, "t1"], active: TAB_A },
  });
  expect(parseLayout(text)).toBeNull();
});

test("rejects a terminal tab under v2", () => {
  const text = JSON.stringify({
    v: 2,
    focused: "g1",
    pinned: [],
    root: { group: "g1", tabs: [TAB_A, "t1"], active: TAB_A },
    files: {},
  });
  expect(parseLayout(text)).toBeNull();
});

// JSON allows trailing whitespace, so padding changes only the length.
test("caps a v3 text at MAX_V3_LAYOUT_CHARS", () => {
  const text = v3Text(["t1"], { t1: TERM_1 });
  expect(parseLayout(text.padEnd(MAX_V3_LAYOUT_CHARS, " "))).not.toBeNull();
  expect(parseLayout(text.padEnd(MAX_V3_LAYOUT_CHARS + 1, " "))).toBeNull();
});

test("still caps a v1 or v2 text at MAX_LAYOUT_CHARS", () => {
  const v1 = JSON.stringify({ v: 1, focused: "g1", pinned: [], root: BASE_ROOT });
  const v2 = JSON.stringify({ v: 2, focused: "g1", pinned: [], root: BASE_ROOT, files: {} });
  for (const text of [v1, v2]) {
    expect(parseLayout(text.padEnd(MAX_LAYOUT_CHARS, " "))).not.toBeNull();
    expect(parseLayout(text.padEnd(MAX_LAYOUT_CHARS + 1, " "))).toBeNull();
  }
});

// -- goldens: the bytes a thread-free layout wrote before thread tabs existed -------------------

/** g1 [A pinned, B] beside g2 [C], sized 1:2, then a file pane and a terminal tab on top. */
function goldenLayouts(): { v1: PaneLayout; v2: PaneLayout; v3: PaneLayout } {
  let v1 = openTab(openTab(singlePane(), TAB_A), TAB_B);
  v1 = pinTab(v1, TAB_A, true);
  v1 = moveTab(v1, TAB_C, { group: "g1", zone: "right" });
  v1 = resize(v1, "s1", [1, 2]);
  const v2 = openFile(v1, FILE_A, () => true) as PaneLayout;
  const v3 = openTerminal(v2, TERM_1) as PaneLayout;
  return { v1, v2, v3 };
}

// Taken from `serializeLayout` as it stood before v4; a thread-free layout must keep writing these.
const GOLDEN_GROUP_1 = `{"group":"g1","tabs":["${TAB_A}","${TAB_B}"],"active":"${TAB_B}"}`;
const GOLDEN_V1 = `{"v":1,"focused":"g2","pinned":["${TAB_A}"],"root":{"split":"s1","dir":"row","sizes":[0.3333,0.6667],"children":[${GOLDEN_GROUP_1},{"group":"g2","tabs":["${TAB_C}"],"active":"${TAB_C}"}]}}`;
const GOLDEN_V2 = `{"v":2,"focused":"g3","pinned":["${TAB_A}"],"root":{"split":"s1","dir":"row","sizes":[0.3333,0.3334,0.3333],"children":[${GOLDEN_GROUP_1},{"group":"g2","tabs":["${TAB_C}"],"active":"${TAB_C}"},{"group":"g3","tabs":["f1"],"active":"f1"}]},"files":{"f1":["w1","notes/a.md"]}}`;
const GOLDEN_V3 = `{"v":3,"focused":"g2","pinned":["${TAB_A}"],"root":{"split":"s1","dir":"row","sizes":[0.3333,0.3334,0.3333],"children":[${GOLDEN_GROUP_1},{"group":"g2","tabs":["${TAB_C}","t1"],"active":"t1"},{"group":"g3","tabs":["f1"],"active":"f1"}]},"files":{"f1":["w1","notes/a.md"]},"terminals":{"t1":"${TERM_1}"}}`;
const GOLDEN_V3_SETTING = `{"v":2,"focused":"g2","pinned":["${TAB_A}"],"root":{"split":"s1","dir":"row","sizes":[0.3333,0.3334,0.3333],"children":[${GOLDEN_GROUP_1},{"group":"g2","tabs":["${TAB_C}"],"active":null},{"group":"g3","tabs":["f1"],"active":"f1"}]},"files":{"f1":["w1","notes/a.md"]}}`;

test("thread-free layouts keep their bytes", () => {
  const { v1, v2, v3 } = goldenLayouts();
  expect(serializeLayout(v1)).toBe(GOLDEN_V1);
  expect(serializeLayout(v1, { terminals: false })).toBe(GOLDEN_V1);
  expect(serializeLayout(v2)).toBe(GOLDEN_V2);
  expect(serializeLayout(v2, { terminals: false })).toBe(GOLDEN_V2);
  expect(serializeLayout(v3)).toBe(GOLDEN_V3);
  expect(serializeLayout(v3, { terminals: false })).toBe(GOLDEN_V3_SETTING);
  // `focusedChat` is window-local (never written), so the texts are compared, not the layouts.
  for (const text of [GOLDEN_V1, GOLDEN_V2, GOLDEN_V3, GOLDEN_V3_SETTING]) {
    expect(serializeLayout(parseLayout(text) as PaneLayout)).toBe(text);
  }
});

test("the full form drops the same file tabs as the setting's form", () => {
  let l = openTab(singlePane(), TAB_A);
  for (let i = 1; i <= 9; i += 1) {
    l = openFile(
      l,
      { workspaceId: "w1", ref: `${i}-${"x".repeat(818)}` },
      () => true,
    ) as PaneLayout;
  }
  for (let i = 1; i <= 16; i += 1) l = openTerminal(l, uuid(1000 + i)) as PaneLayout;
  expect(Object.keys(l.terminals)).toHaveLength(16);

  const setting = serializeLayout(l, { terminals: false });
  const full = serializeLayout(l);
  expect(setting.length).toBeLessThanOrEqual(MAX_LAYOUT_CHARS);
  expect(Object.keys(JSON.parse(setting).files)).toHaveLength(9); // the setting's form fits whole
  expect(full.length).toBeGreaterThan(MAX_LAYOUT_CHARS); // only v3's own cap lets it keep them all
  expect(Object.keys(JSON.parse(full).files)).toEqual(Object.keys(JSON.parse(setting).files));
  const parsed = parseLayout(full);
  expect(parsed).toEqual(l);
  expect(serializeLayout(parsed as PaneLayout, { terminals: false })).toBe(setting);
});
