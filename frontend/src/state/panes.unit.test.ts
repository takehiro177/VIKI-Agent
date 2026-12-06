import { expect, test } from "vitest";
import { parseLayout, serializeLayout } from "./paneFormat";
import type { PaneGroup, PaneLayout, PaneSplit, TabKind } from "./panes";
import {
  clearActive,
  closeTab,
  FILE_PANE_MIN,
  focusedGroup,
  focusGroup,
  groupOf,
  groups,
  isChatTab,
  isTerminalTab,
  keepTab,
  kindOf,
  MAX_PANES,
  MAX_TABS,
  MAX_TERMINALS,
  minSize,
  moveTab,
  normalize,
  openFile,
  openFileTab,
  openTab,
  openTerminal,
  PANE_MIN,
  pinTab,
  rebindTerminal,
  resize,
  retainTabs,
  retainTerminals,
  singlePane,
  splitFile,
  tabKind,
  terminalOf,
  terminalTabOf,
} from "./panes";

const FILE_A = { workspaceId: "w1", ref: "notes/a.md" };
const FILE_B = { workspaceId: "w1", ref: "notes/b.md" };

test("singlePane starts with one empty focused group and no pins", () => {
  const l = singlePane();
  expect(groups(l)).toEqual([{ kind: "group", id: "g1", tabs: [], active: null }]);
  expect(l.focused).toBe("g1");
  expect(l.pinned).toEqual([]);
  expect(focusedGroup(l)).toEqual(groups(l)[0]);
});

test("openTab appends a new tab to the focused group and activates it", () => {
  const l = openTab(singlePane(), "c1");
  const g = groups(l)[0] as PaneGroup;
  expect(g.tabs).toEqual(["c1"]);
  expect(g.active).toBe("c1");
  expect(l.focused).toBe(g.id);
});

test("openTab on an already-open tab activates it without duplicating", () => {
  let l = openTab(singlePane(), "c1");
  l = openTab(l, "c2");
  const before = l;
  l = openTab(l, "c1");
  const g = groups(l)[0] as PaneGroup;
  expect(g.tabs).toEqual(["c1", "c2"]);
  expect(g.active).toBe("c1");
  expect(l).not.toBe(before);
});

test("groupOf finds a tab's group and is undefined for an unknown tab", () => {
  const l = openTab(singlePane(), "c1");
  expect(groupOf(l, "c1")).toEqual(groups(l)[0]);
  expect(groupOf(l, "nope")).toBeUndefined();
});

test("focusGroup activates the group's last tab when it had none active", () => {
  let l = openTab(singlePane(), "c1");
  l = openTab(l, "c2");
  l = clearActive(l);
  const gid = (groups(l)[0] as PaneGroup).id;
  l = focusGroup(l, gid);
  const g = groups(l)[0] as PaneGroup;
  expect(g.active).toBe("c2");
  expect(l.focused).toBe(gid);
});

test("focusGroup on an unknown id is a no-op", () => {
  const l = openTab(singlePane(), "c1");
  expect(focusGroup(l, "nope")).toBe(l);
});

test("clearActive nulls the focused group's active tab and is then idempotent", () => {
  const l = openTab(singlePane(), "c1");
  const cleared = clearActive(l);
  expect((groups(cleared)[0] as PaneGroup).active).toBeNull();
  expect(clearActive(cleared)).toBe(cleared);
});

test("closeTab moves active to the tab now at its index, else the one before", () => {
  let l = openTab(singlePane(), "c1");
  l = openTab(l, "c2");
  l = openTab(l, "c3"); // [c1,c2,c3], active c3
  l = openTab(l, "c2"); // reactivate the middle tab, order unchanged
  l = closeTab(l, "c2"); // removes the active middle tab: the one now at its slot (c3) activates
  let g = groups(l)[0] as PaneGroup;
  expect(g.tabs).toEqual(["c1", "c3"]);
  expect(g.active).toBe("c3");

  l = closeTab(l, "c3"); // removes the active last tab: falls back to the one before
  g = groups(l)[0] as PaneGroup;
  expect(g.tabs).toEqual(["c1"]);
  expect(g.active).toBe("c1");
});

test("closeTab removing a focused group's last tab hands focus to the group before it", () => {
  let l = openTab(singlePane(), "c1");
  l = openTab(l, "c2");
  const g1 = (groups(l)[0] as PaneGroup).id;
  l = moveTab(l, "c2", { group: g1, zone: "right" }); // left:[c1], right:[c2] (new group last); focus -> right
  const [left, right] = groups(l) as [PaneGroup, PaneGroup];
  expect(left.id).toBe(g1);
  expect(l.focused).toBe(right.id);

  l = closeTab(l, "c2"); // empties and removes the focused (second) group
  expect(groups(l)).toHaveLength(1);
  expect((groups(l)[0] as PaneGroup).id).toBe(g1);
  expect(l.focused).toBe(g1);
});

test("closeTab hands focus to the new first group when the vanishing one led the tree order", () => {
  let l = openTab(singlePane(), "c1");
  l = openTab(l, "c2");
  const g1 = (groups(l)[0] as PaneGroup).id;
  l = moveTab(l, "c2", { group: g1, zone: "left" }); // new group first, g1 second; focus -> new group
  const [first, second] = groups(l) as [PaneGroup, PaneGroup];
  expect(second.id).toBe(g1);
  expect(l.focused).toBe(first.id);

  l = closeTab(l, "c2"); // empties and removes the focused (first) group
  expect(groups(l)).toHaveLength(1);
  expect(l.focused).toBe(g1);
});

test("closeTab on the sole group's last tab leaves it as an empty group, not removed", () => {
  const l = openTab(singlePane(), "c1");
  const closed = closeTab(l, "c1");
  expect(groups(closed)).toHaveLength(1);
  const g = groups(closed)[0] as PaneGroup;
  expect(g.tabs).toEqual([]);
  expect(g.active).toBeNull();
  expect(closed.focused).toBe(g.id);
});

test("closeTab on an unknown tab is a no-op", () => {
  const l = openTab(singlePane(), "c1");
  expect(closeTab(l, "nope")).toBe(l);
});

test("moveTab center within the same group reorders before the given tab", () => {
  let l = openTab(singlePane(), "c1");
  l = openTab(l, "c2");
  l = openTab(l, "c3"); // [c1,c2,c3]
  const gid = (groups(l)[0] as PaneGroup).id;
  l = moveTab(l, "c3", { group: gid, zone: "center", before: "c1" });
  const g = groups(l)[0] as PaneGroup;
  expect(g.tabs).toEqual(["c3", "c1", "c2"]);
  expect(g.active).toBe("c3");
  expect(l.focused).toBe(gid);
});

test("moveTab center with no before moves to the end of its pin class", () => {
  let l = openTab(singlePane(), "c1");
  l = openTab(l, "c2");
  l = openTab(l, "c3"); // [c1,c2,c3]
  const gid = (groups(l)[0] as PaneGroup).id;
  l = pinTab(l, "c1", true); // pinned: [c1]; tabs stay [c1,c2,c3]
  l = moveTab(l, "c2", { group: gid, zone: "center" }); // unpinned, no before: end of the unpinned class
  expect((groups(l)[0] as PaneGroup).tabs).toEqual(["c1", "c3", "c2"]);
});

test("moveTab center across groups empties and removes the source group, landing active+focused in the destination", () => {
  let l = openTab(singlePane(), "c1");
  l = openTab(l, "c2");
  const g1 = (groups(l)[0] as PaneGroup).id;
  l = moveTab(l, "c2", { group: g1, zone: "right" }); // left:[c1] (g1), right:[c2]
  const [, right] = groups(l) as [PaneGroup, PaneGroup];

  l = moveTab(l, "c1", { group: right.id, zone: "center" }); // g1's only tab leaves
  expect(groups(l)).toHaveLength(1); // g1 is gone, not merely empty
  const g = groups(l)[0] as PaneGroup;
  expect(g.id).toBe(right.id);
  expect(g.tabs).toEqual(["c2", "c1"]);
  expect(g.active).toBe("c1");
  expect(l.focused).toBe(right.id);
});

test("moveTab edge creates a row split: new group first for left, last for right", () => {
  const base = openTab(openTab(singlePane(), "c1"), "c2");
  const g1 = (groups(base)[0] as PaneGroup).id;

  const left = moveTab(base, "c2", { group: g1, zone: "left" });
  const leftRoot = left.root as PaneSplit;
  expect(leftRoot.dir).toBe("row");
  expect(leftRoot.sizes).toEqual([0.5, 0.5]);
  const [lfirst, lsecond] = groups(left) as [PaneGroup, PaneGroup];
  expect(lfirst.tabs).toEqual(["c2"]);
  expect(lsecond.id).toBe(g1);

  const right = moveTab(base, "c2", { group: g1, zone: "right" });
  const [rfirst, rsecond] = groups(right) as [PaneGroup, PaneGroup];
  expect(rfirst.id).toBe(g1);
  expect(rsecond.tabs).toEqual(["c2"]);
});

test("moveTab edge creates a column split: new group first for top, last for bottom", () => {
  const base = openTab(openTab(singlePane(), "c1"), "c2");
  const g1 = (groups(base)[0] as PaneGroup).id;

  const top = moveTab(base, "c2", { group: g1, zone: "top" });
  expect((top.root as PaneSplit).dir).toBe("column");
  const [tfirst] = groups(top) as [PaneGroup, PaneGroup];
  expect(tfirst.tabs).toEqual(["c2"]);

  const bottom = moveTab(base, "c2", { group: g1, zone: "bottom" });
  const [, bsecond] = groups(bottom) as [PaneGroup, PaneGroup];
  expect(bsecond.tabs).toEqual(["c2"]);
});

test("moveTab edge is a no-op for a group's only tab dropped onto its own group", () => {
  const l = openTab(singlePane(), "c1");
  const g1 = (groups(l)[0] as PaneGroup).id;
  expect(moveTab(l, "c1", { group: g1, zone: "right" })).toBe(l);
});

test("moveTab edge refuses a split that would exceed MAX_PANES groups", () => {
  let l = singlePane();
  l = openTab(l, "c1");
  l = openTab(l, "c2");
  l = moveTab(l, "c2", { group: (groups(l)[0] as PaneGroup).id, zone: "right" }); // 2 groups
  l = openTab(l, "c3");
  l = moveTab(l, "c3", { group: l.focused, zone: "right" }); // 3 groups
  l = openTab(l, "c4");
  l = moveTab(l, "c4", { group: l.focused, zone: "right" }); // 4 groups == MAX_PANES
  expect(groups(l)).toHaveLength(MAX_PANES);

  l = openTab(l, "c5"); // appended into the focused group, which now holds 2 tabs
  const before = l;
  const refused = moveTab(l, "c5", { group: l.focused, zone: "right" }); // would make a 5th group
  expect(refused).toBe(before);
  expect(groups(refused)).toHaveLength(MAX_PANES);
});

test("normalize flattens nested same-direction splits and keeps proportions", () => {
  const nested: PaneLayout = {
    root: {
      kind: "split",
      id: "s1",
      dir: "row",
      children: [
        {
          kind: "split",
          id: "s2",
          dir: "row",
          children: [
            { kind: "group", id: "g1", tabs: ["c1"], active: "c1" },
            { kind: "group", id: "g2", tabs: ["c2"], active: "c2" },
          ],
          sizes: [0.25, 0.75],
        },
        { kind: "group", id: "g3", tabs: ["c3"], active: "c3" },
      ],
      sizes: [0.4, 0.6],
    },
    focused: "g3",
    pinned: [],
    focusedChat: "g3",
    files: {},
    terminals: {},
    threads: {},
    preview: [],
  };
  const flat = normalize(nested);
  const root = flat.root as PaneSplit;
  expect(root.kind).toBe("split");
  expect(root.children.map((c) => c.id)).toEqual(["g1", "g2", "g3"]);
  // g1: 40% of 25% = 10%; g2: 40% of 75% = 30%; g3: 60%. Proportions preserved.
  expect(root.sizes).toEqual([0.1, 0.3, 0.6]);
});

test("retainTabs drops tabs not kept and prunes the emptied group when another survives", () => {
  let l = openTab(singlePane(), "c1");
  l = openTab(l, "c2");
  const g1 = (groups(l)[0] as PaneGroup).id;
  l = moveTab(l, "c2", { group: g1, zone: "right" }); // g1:[c1], other:[c2] (focused)

  const dropped = retainTabs(l, ["c1"]);
  expect(groups(dropped)).toHaveLength(1);
  expect((groups(dropped)[0] as PaneGroup).tabs).toEqual(["c1"]);
});

test("retainTabs keeps one empty group when nothing survives anywhere", () => {
  let l = openTab(singlePane(), "c1");
  l = openTab(l, "c2");
  const g1 = (groups(l)[0] as PaneGroup).id;
  l = moveTab(l, "c2", { group: g1, zone: "right" });

  const emptied = retainTabs(l, []);
  expect(groups(emptied)).toHaveLength(1);
  expect((groups(emptied)[0] as PaneGroup).tabs).toEqual([]);
});

test("pinTab pins and unpins a tab, sorting each group's tabs pinned-first (stable)", () => {
  let l = openTab(singlePane(), "c1");
  l = openTab(l, "c2");
  l = openTab(l, "c3"); // [c1,c2,c3]
  l = pinTab(l, "c3", true);
  expect((groups(l)[0] as PaneGroup).tabs).toEqual(["c3", "c1", "c2"]);
  expect(l.pinned).toEqual(["c3"]);

  l = pinTab(l, "c3", false);
  expect(l.pinned).toEqual([]);
  expect((groups(l)[0] as PaneGroup).tabs).toEqual(["c3", "c1", "c2"]); // order sticks, now unpinned

  l = pinTab(l, "c1", true);
  expect(l.pinned).toEqual(["c1"]);
  expect((groups(l)[0] as PaneGroup).tabs).toEqual(["c1", "c3", "c2"]);
});

test("resize updates a split's sizes; wrong length, non-finite or non-positive numbers are no-ops", () => {
  let l = openTab(singlePane(), "c1");
  l = openTab(l, "c2");
  const g1 = (groups(l)[0] as PaneGroup).id;
  l = moveTab(l, "c2", { group: g1, zone: "right" });
  const splitId = (l.root as PaneSplit).id;

  const resized = resize(l, splitId, [0.3, 0.7]);
  expect((resized.root as PaneSplit).sizes).toEqual([0.3, 0.7]);

  expect(resize(l, splitId, [0.3])).toBe(l); // wrong length
  expect(resize(l, splitId, [0.3, Number.NaN])).toBe(l); // non-finite
  expect(resize(l, splitId, [0.3, 0])).toBe(l); // non-positive
  expect(resize(l, "unknown", [0.5, 0.5])).toBe(l); // unknown split id
});

test("minSize: a group is PANE_MIN; a row sums width and maxes height; a column the reverse", () => {
  const g = (id: string): PaneGroup => ({ kind: "group", id, tabs: [], active: null });
  expect(minSize(g("g1"))).toEqual(PANE_MIN);

  const row: PaneSplit = {
    kind: "split",
    id: "s1",
    dir: "row",
    children: [g("g1"), g("g2")],
    sizes: [0.5, 0.5],
  };
  expect(minSize(row)).toEqual({ width: PANE_MIN.width * 2, height: PANE_MIN.height });

  const column: PaneSplit = { ...row, id: "s2", dir: "column" };
  expect(minSize(column)).toEqual({ width: PANE_MIN.width, height: PANE_MIN.height * 2 });
});

test("normalize is a no-op on an already-normalized layout", () => {
  const l = openTab(singlePane(), "c1");
  expect(normalize(l)).toBe(l);
  const fresh = singlePane();
  expect(normalize(fresh)).toBe(fresh);
});

test("openTab over MAX_TABS evicts the first tab that is neither pinned nor any group's active", () => {
  let l = openTab(singlePane(), "c1");
  l = openTab(l, "c2");
  const a = (groups(l)[0] as PaneGroup).id;
  l = moveTab(l, "c2", { group: a, zone: "right" }); // A:[c1] active c1, B:[c2] active c2, focus -> B
  for (let i = 3; i <= MAX_TABS; i += 1) l = openTab(l, `c${i}`); // B grows to [c2..c64]
  l = pinTab(l, "c3", true);
  expect(groups(l).flatMap((g) => g.tabs)).toHaveLength(MAX_TABS); // exactly at the cap: no eviction yet

  l = openTab(l, "c65"); // one over the cap
  const all = groups(l).flatMap((g) => g.tabs);
  expect(all).toHaveLength(MAX_TABS);
  expect(all).toContain("c1"); // group A's active tab: spared even though it's the oldest
  expect(all).toContain("c3"); // pinned: spared
  expect(all).not.toContain("c2"); // first tab in tree order that is neither pinned nor active
});

test("kindOf: file only for a non-empty group whose every tab is a file tab, else chat", () => {
  const g = (tabs: string[]): PaneGroup => ({ kind: "group", id: "g1", tabs, active: null });
  expect(kindOf(g([]))).toBe("chat");
  expect(kindOf(g(["c1"]))).toBe("chat");
  expect(kindOf(g(["f1"]))).toBe("file");
  expect(kindOf(g(["f64"]))).toBe("file");
  expect(kindOf(g(["f1", "f2", "f64"]))).toBe("file");
  expect(kindOf(g(["f65"]))).toBe("chat"); // out of range: not a file tab id
  expect(kindOf(g(["f1", "c1"]))).toBe("chat"); // a mixed group is a chat group
  expect(kindOf(g(["c1", "f1"]))).toBe("chat");
  expect(kindOf(g(["f1", "t1"]))).toBe("chat");
  expect(kindOf(g(["f1", "b1"]))).toBe("chat");
});

test("tabKind names the kind of every tab id shape, and isChatTab agrees", () => {
  const table: Array<[string, TabKind]> = [
    ["f1", "file"],
    ["f64", "file"],
    ["f65", "chat"],
    ["f0", "chat"],
    ["t1", "terminal"],
    ["t16", "terminal"],
    ["t17", "chat"],
    ["b1", "thread"],
    ["b20", "thread"],
    ["b21", "chat"],
    ["c1", "chat"],
    [chatId(1), "chat"],
    ["", "chat"],
  ];
  for (const [tab, kind] of table) {
    expect(tabKind(tab)).toBe(kind);
    expect(isChatTab(tab)).toBe(kind === "chat");
  }
});

test("minSize floors a file group at FILE_PANE_MIN and a chat group at PANE_MIN", () => {
  const fileGroup: PaneGroup = { kind: "group", id: "g1", tabs: ["f1"], active: "f1" };
  const chatGroup: PaneGroup = { kind: "group", id: "g2", tabs: ["c1"], active: "c1" };
  expect(minSize(fileGroup)).toEqual(FILE_PANE_MIN);
  expect(minSize(chatGroup)).toEqual(PANE_MIN);
  const row: PaneSplit = {
    kind: "split",
    id: "s1",
    dir: "row",
    children: [fileGroup, chatGroup],
    sizes: [0.5, 0.5],
  };
  expect(minSize(row)).toEqual({
    width: FILE_PANE_MIN.width + PANE_MIN.width,
    height: Math.max(FILE_PANE_MIN.height, PANE_MIN.height),
  });
});

test("openFile with no file group splits focusedChat right when there's room", () => {
  const l = openTab(singlePane(), "c1");
  const opened = openFile(l, FILE_A, () => true) as PaneLayout;
  expect(opened).not.toBeNull();
  expect(groups(opened)).toHaveLength(2);
  const fileGroup = groups(opened).find((g) => kindOf(g) === "file") as PaneGroup;
  expect(fileGroup.tabs).toEqual(["f1"]);
  expect(opened.files.f1).toEqual(FILE_A);
  expect(opened.focused).toBe(fileGroup.id);
  expect(opened.focusedChat).toBe("g1"); // unaffected by the focus move into the file pane
  expect((opened.root as PaneSplit).dir).toBe("row");
});

test("openFile falls back to a bottom split when right has no room", () => {
  const l = openTab(singlePane(), "c1");
  const opened = openFile(l, FILE_A, (_id, edge) => edge === "bottom") as PaneLayout;
  expect((opened.root as PaneSplit).dir).toBe("column");
});

test("openFile returns null when neither edge has room", () => {
  const l = openTab(singlePane(), "c1");
  expect(openFile(l, FILE_A, () => false)).toBeNull();
});

test("openFile reuses the focused file group: adds a new file, reactivates a matching one", () => {
  let l = openTab(singlePane(), "c1");
  l = openFile(l, FILE_A, () => true) as PaneLayout;
  l = openFile(l, FILE_B, () => true) as PaneLayout; // same (focused) file group: adds f2
  let fileGroup = groups(l).find((g) => kindOf(g) === "file") as PaneGroup;
  expect(fileGroup.tabs).toEqual(["f1", "f2"]);
  expect(fileGroup.active).toBe("f2");

  l = openFile(l, FILE_A, () => true) as PaneLayout; // already open: reactivate, don't duplicate
  fileGroup = groups(l).find((g) => kindOf(g) === "file") as PaneGroup;
  expect(fileGroup.tabs).toEqual(["f1", "f2"]);
  expect(fileGroup.active).toBe("f1");
});

test("openFile reuses an existing file group even while a chat group is focused", () => {
  let l = openTab(singlePane(), "c1");
  l = openFile(l, FILE_A, () => true) as PaneLayout;
  const chatId = (groups(l).find((g) => kindOf(g) === "chat") as PaneGroup).id;
  l = focusGroup(l, chatId);
  l = openFile(l, FILE_B, () => true) as PaneLayout;
  expect(groups(l)).toHaveLength(2); // reused the existing file group, not a 3rd
  const fileGroup = groups(l).find((g) => kindOf(g) === "file") as PaneGroup;
  expect(fileGroup.tabs).toEqual(["f1", "f2"]);
});

test("openFile respects MAX_PANES: refuses a split that would exceed it", () => {
  let l = singlePane();
  l = openTab(l, "c1");
  l = openTab(l, "c2");
  l = moveTab(l, "c2", { group: (groups(l)[0] as PaneGroup).id, zone: "right" }); // 2
  l = openTab(l, "c3");
  l = moveTab(l, "c3", { group: l.focused, zone: "right" }); // 3
  l = openTab(l, "c4");
  l = moveTab(l, "c4", { group: l.focused, zone: "right" }); // 4 == MAX_PANES
  expect(groups(l)).toHaveLength(MAX_PANES);
  expect(openFile(l, FILE_A, () => true)).toBeNull(); // no file group to reuse, no room to split
});

test("moveTab center onto an empty group is not redirected; the group adopts the new kind, and the vacated group stays as the chat anchor", () => {
  let l = singlePane();
  const g1 = l.focused;
  l = openFile(l, FILE_A, () => true) as PaneLayout; // g1 stays empty, splits off a file group
  const fileGroupId = (groups(l).find((g) => kindOf(g) === "file") as PaneGroup).id;

  l = moveTab(l, "f1", { group: g1, zone: "center" }); // center onto the still-empty g1
  expect(groups(l)).toHaveLength(2); // the vacated file group survives, empty: the chat anchor
  const adopted = groups(l).find((g) => g.id === g1) as PaneGroup;
  expect(adopted.tabs).toEqual(["f1"]);
  expect(kindOf(adopted)).toBe("file"); // g1 adopted file kind from its first tab
  const anchor = groups(l).find((g) => g.id === fileGroupId) as PaneGroup;
  expect(anchor.tabs).toEqual([]);
  expect(l.focusedChat).toBe(fileGroupId);
});

test("moveTab center of a chat tab onto a file group joins it: the group becomes a mixed chat group", () => {
  let l = openTab(singlePane(), "c1");
  l = openTab(l, "c2"); // g1 chat: [c1, c2]
  l = openFile(l, FILE_A, () => true) as PaneLayout; // g1:[c1,c2], file group:[f1] (focused)
  const fileGroupId = (groups(l).find((g) => kindOf(g) === "file") as PaneGroup).id;

  l = moveTab(l, "c2", { group: fileGroupId, zone: "center" });
  expect(groups(l)).toHaveLength(2); // no redirect split
  const joined = groups(l).find((g) => g.id === fileGroupId) as PaneGroup;
  expect(joined.tabs).toEqual(["f1", "c2"]);
  expect(joined.active).toBe("c2");
  expect(kindOf(joined)).toBe("chat");
  expect(l.focused).toBe(fileGroupId);
});

test("moveTab center of a file tab onto a chat group joins it", () => {
  let l = openTab(singlePane(), "c1");
  l = openFile(l, FILE_A, () => true) as PaneLayout; // g1:[c1], file group:[f1]
  l = moveTab(l, "f1", { group: "g1", zone: "center" });
  expect(groups(l).map((g) => g.tabs)).toEqual([["c1", "f1"]]); // the emptied file group is dropped
  expect(l.files.f1).toEqual(FILE_A);
});

test("splitFile copies the file into a new adjacent group; the original tab is untouched", () => {
  let l = openTab(singlePane(), "c1");
  l = openFile(l, FILE_A, () => true) as PaneLayout;
  const fileGroupId = (groups(l).find((g) => kindOf(g) === "file") as PaneGroup).id;

  l = splitFile(l, "f1", "right");
  expect(groups(l)).toHaveLength(3);
  const original = groups(l).find((g) => g.id === fileGroupId) as PaneGroup;
  expect(original.tabs).toEqual(["f1"]);
  const copy = groups(l).find((g) => g.id !== fileGroupId && kindOf(g) === "file") as PaneGroup;
  expect(copy.tabs).toHaveLength(1);
  const copyTab = copy.tabs[0] as string;
  expect(copyTab).not.toBe("f1");
  expect(l.files[copyTab]).toEqual(FILE_A);
  expect(l.focused).toBe(copy.id);
});

test("splitFile is a no-op for a chat tab or an unknown file tab", () => {
  const l = openTab(singlePane(), "c1");
  expect(splitFile(l, "c1", "right")).toBe(l);
  expect(splitFile(l, "f1", "right")).toBe(l);
});

test("splitFile respects MAX_PANES: refuses a split that would exceed it", () => {
  let l = singlePane();
  l = openTab(l, "c1");
  l = openTab(l, "c2");
  l = moveTab(l, "c2", { group: (groups(l)[0] as PaneGroup).id, zone: "right" }); // 2
  l = openTab(l, "c3");
  l = moveTab(l, "c3", { group: l.focused, zone: "right" }); // 3
  l = openFile(l, FILE_A, () => true) as PaneLayout; // 4 == MAX_PANES
  expect(groups(l)).toHaveLength(MAX_PANES);
  const before = l;
  expect(splitFile(l, "f1", "right")).toBe(before);
});

test("closing a file tab prunes its files entry", () => {
  let l = openTab(singlePane(), "c1");
  l = openFile(l, FILE_A, () => true) as PaneLayout;
  expect(l.files.f1).toEqual(FILE_A);
  l = closeTab(l, "f1");
  expect(l.files.f1).toBeUndefined();
  expect(groups(l)).toHaveLength(1); // the emptied file group was pruned
});

test("focusedChat tracks focus across chat groups, surviving a focus move into a file group", () => {
  let l = openTab(singlePane(), "c1");
  const g1 = l.focused;
  l = openTab(l, "c2");
  l = moveTab(l, "c2", { group: g1, zone: "right" }); // g1:[c1], g2:[c2] (focused)
  expect(l.focusedChat).toBe(l.focused); // g2

  l = focusGroup(l, g1);
  expect(l.focusedChat).toBe(g1);

  l = openFile(l, FILE_A, () => true) as PaneLayout; // splits off focusedChat (g1)
  expect(l.focusedChat).toBe(g1); // kept, even though focus moved to the new file group
  expect(kindOf(focusedGroup(l))).toBe("file");
});

test("closing the only chat tab with one file pane left keeps the chat group, empty", () => {
  let l = openTab(singlePane(), "c1");
  const chatId = l.focused;
  l = openFile(l, FILE_A, () => true) as PaneLayout; // chat:[c1], file:[f1] (file focused)
  expect(l.focusedChat).toBe(chatId);

  l = closeTab(l, "c1");
  expect(groups(l)).toHaveLength(2); // the chat group survives, empty, not pruned
  expect(l.root.kind).toBe("split"); // root stays a split, not collapsed to the lone file group
  const chatGroup = groups(l).find((g) => g.id === chatId) as PaneGroup;
  expect(chatGroup.tabs).toEqual([]);
  expect(chatGroup.active).toBeNull();
  expect(l.focusedChat).toBe(chatId); // still names it
});

test("closing the only chat tab with two file panes left keeps the chat group, empty", () => {
  let l = openTab(singlePane(), "c1");
  const chatId = l.focused;
  l = openFile(l, FILE_A, () => true) as PaneLayout; // chat:[c1], fileA:[f1] (focused)
  l = splitFile(l, "f1", "bottom"); // + fileB: a second view of f1's file
  expect(groups(l)).toHaveLength(3);

  l = closeTab(l, "c1");
  expect(groups(l)).toHaveLength(3); // the chat group survives alongside both file panes
  const chatGroup = groups(l).find((g) => g.id === chatId) as PaneGroup;
  expect(chatGroup.tabs).toEqual([]);
  expect(l.focusedChat).toBe(chatId);
  expect(groups(l).filter((g) => kindOf(g) === "file")).toHaveLength(2);
});

test("retainTabs dropping every chat tab while file panes remain keeps exactly one, empty", () => {
  let l = openTab(singlePane(), "c1");
  const chat1 = l.focused;
  l = openTab(l, "c2");
  l = moveTab(l, "c2", { group: chat1, zone: "right" }); // chat1:[c1], chat2:[c2] (focused)
  const chat2 = l.focused;
  expect(l.focusedChat).toBe(chat2);
  l = openFile(l, FILE_A, () => true) as PaneLayout; // splits a file group off chat2
  expect(groups(l)).toHaveLength(3);

  l = retainTabs(l, ["f1"]); // drops every chat tab; only the file tab survives
  expect(groups(l)).toHaveLength(2); // chat1 is pruned away; chat2 is kept as the one anchor
  expect(groups(l).some((g) => g.id === chat1)).toBe(false);
  const survivor = groups(l).find((g) => g.id === chat2) as PaneGroup;
  expect(survivor.tabs).toEqual([]);
  expect(l.focusedChat).toBe(chat2);
});

test("moving a lone chat tab out by an edge split leaves no extra empty group behind", () => {
  let l = openTab(singlePane(), "c1");
  const chat1 = l.focused;
  l = openFile(l, FILE_A, () => true) as PaneLayout; // chat1:[c1], fileGroup:[f1]
  const fileGroupId = (groups(l).find((g) => kindOf(g) === "file") as PaneGroup).id;

  l = moveTab(l, "c1", { group: fileGroupId, zone: "right" }); // chat1 empties; c1 lands in a fresh group
  expect(groups(l)).toHaveLength(2); // not 3: chat1's emptied node is dropped, not kept alongside the fresh one
  expect(groups(l).some((g) => g.id === chat1)).toBe(false);
  const newChatGroup = groupOf(l, "c1") as PaneGroup;
  expect(newChatGroup.tabs).toEqual(["c1"]);
  expect(l.focusedChat).toBe(newChatGroup.id); // the fresh group, not the vanished chat1
});

test("parseLayout rejects a layout with file groups but no chat group", () => {
  const text = JSON.stringify({
    v: 2,
    focused: "g1",
    pinned: [],
    root: {
      split: "s1",
      dir: "row",
      sizes: [0.5, 0.5],
      children: [
        { group: "g1", tabs: ["f1"], active: "f1" },
        { group: "g2", tabs: ["f2"], active: "f2" },
      ],
    },
    files: { f1: ["w1", "a.md"], f2: ["w1", "b.md"] },
  });
  expect(parseLayout(text)).toBeNull();
});

test("openFile refuses a workspace id or ref that paneFormat's wire format would reject", () => {
  const l = openTab(singlePane(), "c1");
  expect(openFile(l, { workspaceId: "", ref: "a.md" }, () => true)).toBeNull();
  expect(openFile(l, { workspaceId: "w1", ref: "" }, () => true)).toBeNull();
  expect(openFile(l, { workspaceId: "w1", ref: "/abs.md" }, () => true)).toBeNull();
  expect(openFile(l, { workspaceId: "w1", ref: "\\abs.md" }, () => true)).toBeNull();
  expect(openFile(l, { workspaceId: "w1", ref: "a\u0000b" }, () => true)).toBeNull();
  expect(openFile(l, { workspaceId: "w1", ref: "x".repeat(1025) }, () => true)).toBeNull();
  expect(openFile(l, { workspaceId: "w".repeat(65), ref: "a.md" }, () => true)).toBeNull();
  expect(openFile(l, { workspaceId: "w1", ref: "a.md" }, () => true)).not.toBeNull(); // valid: sanity check
});

test("splitFile refuses a file tab whose stored file fails paneFormat's bounds", () => {
  const invalid: PaneLayout = {
    root: { kind: "group", id: "g1", tabs: ["f1"], active: "f1" },
    focused: "g1",
    pinned: [],
    focusedChat: null,
    files: { f1: { workspaceId: "", ref: "a.md" } },
    terminals: {},
    threads: {},
    preview: [],
  };
  expect(splitFile(invalid, "f1", "right")).toBe(invalid);
});

test("splitFile evicts over MAX_TABS exactly as openTab does, never leaving more than the cap", () => {
  let l = openTab(singlePane(), "c1");
  for (let i = 2; i <= 63; i += 1) l = openTab(l, `c${i}`); // chat group: 63 tabs, c63 active
  l = openFile(l, FILE_A, () => true) as PaneLayout; // + file group: f1 (64 tabs total, at the cap)
  expect(groups(l).flatMap((g) => g.tabs)).toHaveLength(MAX_TABS);

  l = splitFile(l, "f1", "right"); // copies f1 into a second file tab: one over the cap
  const all = groups(l).flatMap((g) => g.tabs);
  expect(all).toHaveLength(MAX_TABS); // evicted back down to the cap, never left over it
  expect(all).not.toContain("c1"); // first tab in tree order that is neither pinned nor active
  expect(groups(l).filter((g) => kindOf(g) === "file")).toHaveLength(2);
});

function chatId(n: number): string {
  return `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
}

function pinnedChats(count: number): PaneLayout {
  let l = singlePane();
  for (let n = 1; n <= count; n += 1) l = pinTab(openTab(l, chatId(n)), chatId(n), true);
  expect(parseLayout(serializeLayout(l))).not.toBeNull();
  return l;
}

function fullFileLayout(pinned: boolean): PaneLayout {
  let l = singlePane();
  for (let n = 1; n <= MAX_TABS; n += 1) {
    const next = openFile(l, { workspaceId: "w1", ref: `src/file${n}.ts` }, () => true);
    expect(next).not.toBeNull();
    l = next as PaneLayout;
    if (pinned) l = pinTab(l, `f${n}`, true);
  }
  expect(parseLayout(serializeLayout(l))).not.toBeNull();
  return l;
}

test("openFile returns null at the pinned chat cap without changing the reloadable layout", () => {
  const l = pinnedChats(MAX_TABS);
  const before = serializeLayout(l);
  expect(openFile(l, FILE_A, () => true)).toBeNull();
  expect(serializeLayout(l)).toBe(before);
});

test("openFile refuses a full pinned file budget without throwing and still selects an existing file", () => {
  const l = fullFileLayout(true);
  expect(groups(l).find((g) => kindOf(g) === "chat")?.tabs).toEqual([]);
  expect(openFile(l, FILE_A, () => true)).toBeNull();
  const selected = openFile(l, l.files.f1 as typeof FILE_A, () => false) as PaneLayout;
  expect(selected).not.toBeNull();
  expect(focusedGroup(selected).active).toBe("f1");
  expect(selected.files).toEqual(l.files);
  expect(selected.pinned).toEqual(l.pinned);
  expect(groups(selected).flatMap((g) => g.tabs)).toHaveLength(MAX_TABS);
  expect(parseLayout(serializeLayout(selected))).toEqual(selected);
});

test.each(["chat", "file"] as const)(
  "splitFile refuses at a protected %s tab cap and keeps the input layout",
  (kind) => {
    const l =
      kind === "file"
        ? fullFileLayout(true)
        : pinTab(openFile(pinnedChats(MAX_TABS - 1), FILE_A, () => true) as PaneLayout, "f1", true);
    expect(parseLayout(serializeLayout(l))).not.toBeNull();
    expect(splitFile(l, "f1", "right")).toBe(l);
    expect(groups(l).flatMap((g) => g.tabs)).toHaveLength(MAX_TABS);
  },
);

test("openFile reuses an eligible file id when every file id is allocated", () => {
  const l = fullFileLayout(false);
  const next = openFile(l, FILE_A, () => true) as PaneLayout;
  expect(next).not.toBeNull();
  expect(next.files.f1).toEqual(FILE_A);
  expect(next.files.f64).toEqual(l.files.f64);
  expect(focusedGroup(next).active).toBe("f1");
  expect(Object.values(next.files).some((file) => file.ref === "src/file1.ts")).toBe(false);
  expect(groups(next).flatMap((g) => g.tabs)).toHaveLength(MAX_TABS);
  expect(Object.keys(next.files)).toHaveLength(MAX_TABS);
  expect(parseLayout(serializeLayout(next))).toEqual(next);
  expect(l.files.f1?.ref).toBe("src/file1.ts");
});

test("splitFile reuses an eligible file id and keeps the original active file", () => {
  const l = fullFileLayout(false);
  const next = splitFile(l, "f64", "right");
  expect(groups(next)).toHaveLength(3);
  expect(groupOf(next, "f64")?.active).toBe("f64");
  expect(focusedGroup(next).active).toBe("f1");
  expect(next.files.f1).toEqual(l.files.f64);
  expect(groups(next).flatMap((g) => g.tabs)).toHaveLength(MAX_TABS);
  expect(Object.keys(next.files)).toHaveLength(MAX_TABS);
  expect(parseLayout(serializeLayout(next))).toEqual(next);
});

test("appending a file can evict the destination's previous active tab when it is the only candidate", () => {
  const l = openFile(pinnedChats(MAX_TABS - 1), FILE_A, () => true) as PaneLayout;
  const next = openFile(l, FILE_B, () => true) as PaneLayout;
  expect(next).not.toBeNull();
  expect(focusedGroup(next).id).toBe(focusedGroup(l).id);
  expect(Object.values(next.files)).toEqual([FILE_B]);
  expect(next.files[focusedGroup(next).active as string]).toEqual(FILE_B);
  expect(next.pinned).toEqual(l.pinned);
  expect(groups(next).flatMap((g) => g.tabs)).toHaveLength(MAX_TABS);
  expect(parseLayout(serializeLayout(next))).toEqual(next);
});

test("opening the first file at the chat cap evicts the first eligible inactive chat", () => {
  const l = pinTab(pinnedChats(MAX_TABS), chatId(1), false);
  const next = openFile(l, FILE_A, () => true) as PaneLayout;
  expect(next).not.toBeNull();
  expect(groupOf(next, chatId(1))).toBeUndefined();
  expect(groupOf(next, chatId(MAX_TABS))?.active).toBe(chatId(MAX_TABS));
  expect(next.files.f1).toEqual(FILE_A);
  expect(groups(next).flatMap((g) => g.tabs)).toHaveLength(MAX_TABS);
  expect(parseLayout(serializeLayout(next))).toEqual(next);
});

// -- terminal tabs ------------------------------------------------------------------------------

function terminalId(n: number): string {
  return `11111111-1111-4111-8111-${n.toString(16).padStart(12, "0")}`;
}

function withTerminals(count: number): PaneLayout {
  let l = singlePane();
  for (let n = 1; n <= count; n += 1) l = openTerminal(l, terminalId(n)) as PaneLayout;
  return l;
}

test("singlePane starts with no terminal tabs", () => {
  expect(singlePane().terminals).toEqual({});
});

test("isTerminalTab accepts exactly t1 to t16", () => {
  expect(isTerminalTab("t1")).toBe(true);
  expect(isTerminalTab("t16")).toBe(true);
  for (const tab of ["t0", "t17", "t01", "T1", "t", "f1", "constructor", chatId(1)]) {
    expect(isTerminalTab(tab)).toBe(false);
  }
});

test("openTerminal adds the smallest free tN to the focused chat group and focuses it", () => {
  const first = openTerminal(openTab(singlePane(), "c1"), terminalId(1)) as PaneLayout;
  expect(groups(first)[0]).toMatchObject({ tabs: ["c1", "t1"], active: "t1" });
  expect(first.terminals).toEqual({ t1: terminalId(1) });
  const second = openTerminal(first, terminalId(2)) as PaneLayout;
  expect(groups(second)[0]?.tabs).toEqual(["c1", "t1", "t2"]);
  expect(second.terminals).toEqual({ t1: terminalId(1), t2: terminalId(2) });
});

test("openTerminal reuses the freed tN after its tab closes", () => {
  let l = withTerminals(3);
  l = closeTab(l, "t2");
  expect(l.terminals).toEqual({ t1: terminalId(1), t3: terminalId(3) });
  l = openTerminal(l, terminalId(4)) as PaneLayout;
  expect(terminalTabOf(l, terminalId(4))).toBe("t2");
});

test("openTerminal on a known terminal opens no second tab: it activates the tab and focuses its group", () => {
  let l = openTab(singlePane(), "c1");
  l = openTerminal(l, terminalId(1)) as PaneLayout; // g1: [c1, t1]
  l = openTab(l, "c2"); // t1 is no longer active
  const g1 = l.focused;
  l = moveTab(l, "c2", { group: g1, zone: "right" }); // c2 in its own group, focused
  expect(l.focused).not.toBe(g1);
  const next = openTerminal(l, terminalId(1)) as PaneLayout;
  expect(next.focused).toBe(g1);
  expect(groupOf(next, "t1")?.active).toBe("t1");
  expect(Object.keys(next.terminals)).toEqual(["t1"]);
  expect(
    groups(next)
      .flatMap((g) => g.tabs)
      .filter(isTerminalTab),
  ).toEqual(["t1"]);
});

test.each([
  "",
  "t1",
  "not-a-uuid",
  "11111111-1111-4111-8111-00000000000A",
  " 11111111-1111-4111-8111-000000000001",
])("openTerminal refuses %j, which is not a canonical lower-case UUID", (id) => {
  expect(openTerminal(singlePane(), id)).toBeNull();
});

test("openTerminal goes to the chat group while a file group has focus", () => {
  let l = openTab(singlePane(), "c1");
  l = openFile(l, FILE_A, () => true) as PaneLayout; // chat g1, file group focused
  const chatGroup = (groups(l).find((g) => kindOf(g) === "chat") as PaneGroup).id;
  expect(kindOf(focusedGroup(l))).toBe("file");
  const next = openTerminal(l, terminalId(1)) as PaneLayout;
  expect(groupOf(next, "t1")?.id).toBe(chatGroup);
  expect(next.focused).toBe(chatGroup);
});

test("openTerminal returns null at 16 terminals, but still reopens a known one", () => {
  const l = withTerminals(MAX_TERMINALS);
  expect(Object.keys(l.terminals)).toHaveLength(16);
  expect(openTerminal(l, terminalId(17))).toBeNull();
  expect(openTerminal(l, terminalId(3))).not.toBeNull();
});

test("openTerminal at MAX_TABS evicts an inactive tab and never leaves more than the cap", () => {
  let l = singlePane();
  for (let n = 1; n <= MAX_TABS; n += 1) l = openTab(l, chatId(n));
  const next = openTerminal(l, terminalId(1)) as PaneLayout;
  expect(groups(next).flatMap((g) => g.tabs)).toHaveLength(MAX_TABS);
  expect(groupOf(next, "t1")?.active).toBe("t1");
  expect(groupOf(next, chatId(1))).toBeUndefined();
});

test("terminalOf reads only a layout's own keys, and terminalTabOf finds the tab", () => {
  const l = withTerminals(2);
  expect(terminalOf(l, "t2")).toBe(terminalId(2));
  for (const tab of ["t3", "constructor", "__proto__", "toString", "hasOwnProperty"]) {
    expect(terminalOf(l, tab)).toBeUndefined();
  }
  expect(terminalTabOf(l, terminalId(2))).toBe("t2");
  expect(terminalTabOf(l, terminalId(9))).toBeUndefined();
});

test("a terminal tab moved into a chat group stays there, with its terminal", () => {
  let l = openTab(singlePane(), "c1");
  l = openTerminal(l, terminalId(1)) as PaneLayout; // g1: [c1, t1]
  const g1 = l.focused;
  l = moveTab(l, "c1", { group: g1, zone: "right" }); // g1: [t1], new group: [c1]
  const other = groupOf(l, "c1") as PaneGroup;
  l = moveTab(l, "t1", { group: other.id, zone: "center" });
  expect(groupOf(l, "t1")?.id).toBe(other.id);
  expect(groupOf(l, "t1")?.tabs).toEqual(["c1", "t1"]);
  expect(l.terminals).toEqual({ t1: terminalId(1) });
  expect(l.focused).toBe(other.id);
});

test("a centre drop of a terminal tab on a file group joins it, with its terminal", () => {
  let l = openTab(singlePane(), "c1");
  l = openTerminal(l, terminalId(1)) as PaneLayout;
  l = openFile(l, FILE_A, () => true) as PaneLayout;
  const fileGroupId = (groups(l).find((g) => kindOf(g) === "file") as PaneGroup).id;
  const next = moveTab(l, "t1", { group: fileGroupId, zone: "center" });
  expect(groups(next)).toHaveLength(2);
  expect((groups(next).find((g) => g.id === fileGroupId) as PaneGroup).tabs).toEqual(["f1", "t1"]);
  expect(next.terminals).toEqual({ t1: terminalId(1) });
});

test("a terminal tab can never be pinned", () => {
  const l = openTerminal(openTab(singlePane(), "c1"), terminalId(1)) as PaneLayout;
  expect(pinTab(l, "t1", true)).toBe(l);
  expect(pinTab(l, "c1", true).pinned).toEqual(["c1"]);
  const handPinned = { ...l, pinned: ["t1", "c1"] };
  expect(normalize(handPinned).pinned).toEqual(["c1"]);
});

test("canonicalize drops a map entry with no tab, and a tN tab with no map entry", () => {
  const l = openTerminal(openTab(singlePane(), "c1"), terminalId(1)) as PaneLayout;
  const strayEntry = normalize({ ...l, terminals: { ...l.terminals, t2: terminalId(2) } });
  expect(strayEntry).toEqual(l);
  const orphanTab = normalize({
    ...l,
    root: { kind: "group", id: "g1", tabs: ["c1", "t1", "t5"], active: "t5" },
  });
  expect(groups(orphanTab)[0]).toMatchObject({ tabs: ["c1", "t1"], active: "t1" });
  expect(orphanTab.terminals).toEqual({ t1: terminalId(1) });
});

test("a group left holding only an orphan tN tab is dropped", () => {
  let l = openTab(singlePane(), "c1");
  l = openTab(l, "c2");
  l = moveTab(l, "c2", { group: l.focused, zone: "right" });
  const second = groupOf(l, "c2") as PaneGroup;
  const hand = normalize({
    ...l,
    root: {
      ...(l.root as PaneSplit),
      children: (l.root as PaneSplit).children.map((c) =>
        c.id === second.id ? { kind: "group" as const, id: c.id, tabs: ["t9"], active: "t9" } : c,
      ),
    },
  });
  expect(groups(hand)).toHaveLength(1);
});

test("closing a terminal tab prunes its map entry", () => {
  const l = withTerminals(2);
  const next = closeTab(l, "t1");
  expect(next.terminals).toEqual({ t2: terminalId(2) });
});

test("rebindTerminal keeps the tab id and its place, and the layout counts as changed", () => {
  let l = openTab(singlePane(), "c1");
  l = openTerminal(l, terminalId(1)) as PaneLayout;
  l = openTerminal(l, terminalId(2)) as PaneLayout; // g1: [c1, t1, t2]
  l = moveTab(l, "t1", { group: l.focused, zone: "right" }); // t1 in its own group
  const before = groupOf(l, "t1") as PaneGroup;
  const next = rebindTerminal(l, "t1", terminalId(3));
  expect(next).not.toBe(l);
  expect(next.terminals).toEqual({ t1: terminalId(3), t2: terminalId(2) });
  expect(groupOf(next, "t1")).toEqual(before);
  expect(next.focused).toBe(l.focused);
});

test("rebindTerminal is a no-op for an unknown tab, an invalid id, an id held by another tab or the same id", () => {
  const l = withTerminals(2);
  expect(rebindTerminal(l, "t9", terminalId(3))).toBe(l);
  expect(rebindTerminal(l, "c1", terminalId(3))).toBe(l);
  expect(rebindTerminal(l, "t1", "nope")).toBe(l);
  expect(rebindTerminal(l, "t1", terminalId(2))).toBe(l);
  expect(rebindTerminal(l, "t1", terminalId(1))).toBe(l);
});

test("retainTerminals drops tabs of unlisted terminals and treats the rest as retainTabs does", () => {
  let l = openTab(singlePane(), "c1");
  l = openTerminal(l, terminalId(1)) as PaneLayout;
  l = openTerminal(l, terminalId(2)) as PaneLayout; // g1: [c1, t1, t2], t2 active
  l = openFile(l, FILE_A, () => true) as PaneLayout;
  const next = retainTerminals(l, [terminalId(1)]);
  expect(groupOf(next, "t2")).toBeUndefined();
  expect(next.terminals).toEqual({ t1: terminalId(1) });
  expect(groupOf(next, "c1")?.tabs).toEqual(["c1", "t1"]);
  expect(groupOf(next, "c1")?.active).toBe("t1"); // retainTabs: the removed active falls to the last tab
  expect(next.files).toEqual(l.files);
  expect(retainTerminals(l, [terminalId(1), terminalId(2)])).toBe(l);
  const none = retainTerminals(l, []);
  expect(none.terminals).toEqual({});
  expect(groupOf(none, "c1")?.tabs).toEqual(["c1"]);
  expect(groupOf(none, "f1")).toBeDefined();
});

// -- mixed groups, file tabs and preview tabs ---------------------------------------------------

const FILE_C = { workspaceId: "w1", ref: "notes/c.md" };

function openAs(
  l: PaneLayout,
  file: { workspaceId: string; ref: string },
  intent: "preview" | "keep",
): PaneLayout {
  const next = openFileTab(l, file, intent);
  expect(next).not.toBeNull();
  return next as PaneLayout;
}

test("openFileTab keep joins the chat group while a file-only group is focused", () => {
  const l = openFile(openTab(singlePane(), "c1"), FILE_A, () => true) as PaneLayout;
  expect(l.focused).toBe("g2"); // g1:[c1], g2:[f1] focused
  const next = openAs(l, FILE_B, "keep");
  expect(groups(next).map((g) => g.tabs)).toEqual([["c1", "f2"], ["f1"]]);
  expect(groupOf(next, "f2")?.active).toBe("f2");
  expect(next.focused).toBe("g1");
  expect(next.files.f2).toEqual(FILE_B);
  expect(next.preview).toEqual([]);
});

test("openFileTab finds the file in the target group, then in any other group, and opens no second tab", () => {
  const first = openAs(openTab(singlePane(), "c1"), FILE_A, "keep");
  expect(openAs(first, FILE_A, "keep")).toBe(first); // already active and focused: nothing changes
  const second = openAs(first, FILE_B, "keep"); // g1:[c1,f1,f2], f2 active
  const back = openAs(second, FILE_A, "keep");
  expect(groupOf(back, "f1")?.active).toBe("f1");
  expect(Object.keys(back.files)).toEqual(["f1", "f2"]);

  const split = moveTab(back, "f2", { group: "g1", zone: "right" }); // f2 alone in g2, focused
  const into = openAs(focusGroup(split, "g1"), FILE_B, "keep");
  expect(into.focused).toBe("g2"); // the tab lives in g2: that group takes focus
  expect(groupOf(into, "f2")?.active).toBe("f2");
  expect(Object.keys(into.files)).toEqual(["f1", "f2"]);
  expect(groups(into).flatMap((g) => g.tabs)).toEqual(["c1", "f1", "f2"]);
});

test("openFileTab preview appends a preview tab to the chat group", () => {
  const l = openAs(openTab(singlePane(), "c1"), FILE_A, "preview");
  expect(groups(l).map((g) => g.tabs)).toEqual([["c1", "f1"]]);
  expect(groupOf(l, "f1")?.active).toBe("f1");
  expect(l.focused).toBe("g1");
  expect(l.preview).toEqual(["f1"]);
});

test("openFileTab preview replaces the group's preview in place, under a new tab id", () => {
  let l = openAs(openTab(singlePane(), "c1"), FILE_A, "preview"); // [c1, f1*]
  l = openTab(l, "c2"); // [c1, f1*, c2]
  const next = openAs(l, FILE_B, "preview");
  expect(groups(next)[0]?.tabs).toEqual(["c1", "f2", "c2"]); // f2 takes f1's index
  expect(groups(next)[0]?.active).toBe("f2");
  expect(next.files).toEqual({ f2: FILE_B }); // f1's entry goes with its tab
  expect(next.preview).toEqual(["f2"]);
});

test("openFileTab preview replacement leaves the focus group alone when the target is another group", () => {
  const l = openAs(openTab(singlePane(), "c1"), FILE_A, "preview");
  const next = openAs(l, FILE_B, "preview");
  expect(next.focused).toBe("g1");
  expect(groups(next)[0]?.tabs).toEqual(["c1", "f2"]);
});

test("openFileTab keep of an open preview tab keeps it open: it leaves preview, nothing else moves", () => {
  const l = openAs(openTab(singlePane(), "c1"), FILE_A, "preview");
  const kept = openAs(l, FILE_A, "keep");
  expect(kept.preview).toEqual([]);
  expect(groups(kept)).toEqual(groups(l));
  expect(kept.files).toEqual(l.files);
  expect(openAs(l, FILE_A, "preview")).toBe(l); // a preview open of the same file changes nothing
});

test("openFileTab keeps one preview per group: two groups hold two", () => {
  let l = openTab(singlePane(), "c1");
  l = openTab(l, "c2");
  l = moveTab(l, "c2", { group: "g1", zone: "right" }); // g1:[c1], g2:[c2] focused
  l = openAs(l, FILE_A, "preview"); // g2:[c2, f1*]
  l = openAs(focusGroup(l, "g1"), FILE_B, "preview"); // g1:[c1, f2*]
  expect(groups(l).map((g) => g.tabs)).toEqual([
    ["c1", "f2"],
    ["c2", "f1"],
  ]);
  expect(l.preview).toEqual(["f2", "f1"]); // tree order

  const replaced = openAs(l, FILE_C, "preview"); // g1 is focused: its preview goes
  expect(groups(replaced).map((g) => g.tabs)).toEqual([
    ["c1", "f3"],
    ["c2", "f1"],
  ]);
  expect(replaced.preview).toEqual(["f3", "f1"]);
});

test("openFileTab returns null at the tab cap and for a file paneFormat would reject", () => {
  expect(openFileTab(pinnedChats(MAX_TABS), FILE_A, "keep")).toBeNull();
  expect(openFileTab(pinnedChats(MAX_TABS), FILE_A, "preview")).toBeNull();
  const l = openTab(singlePane(), "c1");
  expect(openFileTab(l, { workspaceId: "", ref: "a.md" }, "keep")).toBeNull();
  expect(openFileTab(l, { workspaceId: "w1", ref: "/abs.md" }, "preview")).toBeNull();
  expect(openFileTab(l, { workspaceId: "w1", ref: "x".repeat(1025) }, "keep")).toBeNull();
});

test("openFileTab preview refuses, rather than reuse the preview's id, when all 64 file ids are taken", () => {
  let l = singlePane();
  for (let n = 1; n <= MAX_TABS; n += 1) {
    l = openAs(l, { workspaceId: "w1", ref: `src/file${n}.ts` }, "keep");
  }
  expect(Object.keys(l.files)).toHaveLength(MAX_TABS);
  const withPreview = normalize({ ...l, preview: ["f64"] });
  expect(withPreview.preview).toEqual(["f64"]);
  expect(openFileTab(withPreview, FILE_A, "preview")).toBeNull();
});

test("openFileTab with only file-only groups opens in the focused chat group, which is the focused one", () => {
  let l = openAs(openTab(singlePane(), "c1"), FILE_A, "keep");
  l = closeTab(l, "c1"); // g1:[f1], no chat group left
  const next = openAs(l, FILE_B, "keep");
  expect(groups(next).map((g) => g.tabs)).toEqual([["f1", "f2"]]);
});

test("keepTab drops a preview tab from preview and is the same layout for any other tab", () => {
  const l = openAs(openTab(singlePane(), "c1"), FILE_A, "preview");
  const kept = keepTab(l, "f1");
  expect(kept).not.toBe(l); // sameLayout sees a preview-only change
  expect(kept.preview).toEqual([]);
  expect(groups(kept)).toEqual(groups(l));
  expect(keepTab(kept, "f1")).toBe(kept);
  expect(keepTab(l, "c1")).toBe(l);
  expect(keepTab(l, "nope")).toBe(l);
});

test("a preview tab is pruned when it closes, and normalize leaves a canonical preview alone", () => {
  const l = openAs(openTab(singlePane(), "c1"), FILE_A, "preview");
  expect(normalize(l)).toBe(l);
  const closed = closeTab(l, "f1");
  expect(closed.preview).toEqual([]);
  expect(closed.files).toEqual({});
  expect(retainTabs(l, ["c1"]).preview).toEqual([]);
});

test("pinning a preview tab keeps it; moving one keeps it too", () => {
  const l = openAs(openTab(singlePane(), "c1"), FILE_A, "preview");
  const pinned = pinTab(l, "f1", true);
  expect(pinned.pinned).toEqual(["f1"]);
  expect(pinned.preview).toEqual([]);

  const moved = moveTab(l, "f1", { group: "g1", zone: "right" });
  expect(groupOf(moved, "f1")?.id).not.toBe("g1");
  expect(moved.preview).toEqual([]);
  const reordered = moveTab(l, "f1", { group: "g1", zone: "center", before: "c1" });
  expect(groups(reordered)[0]?.tabs).toEqual(["f1", "c1"]);
  expect(reordered.preview).toEqual([]);
});

test("splitFile's copy is kept, the original stays a preview", () => {
  const l = openAs(openTab(singlePane(), "c1"), FILE_A, "preview");
  const next = splitFile(l, "f1", "right");
  const copy = groups(next).find((g) => g.id !== "g1") as PaneGroup;
  expect(copy.tabs).toHaveLength(1);
  expect(next.preview).toEqual(["f1"]);
});

test("canonicalize keeps one eligible preview per group: the first, never a pinned or unknown tab", () => {
  let l = openAs(openTab(singlePane(), "c1"), FILE_A, "keep");
  l = openAs(l, FILE_B, "keep"); // g1:[c1, f1, f2]
  expect(normalize({ ...l, preview: ["f2", "f1"] }).preview).toEqual(["f1"]);
  expect(normalize({ ...l, preview: ["f2", "f1"], pinned: ["f1"] }).preview).toEqual(["f2"]);
  expect(normalize({ ...l, preview: ["c1", "f9", "constructor"] }).preview).toEqual([]);
});

test("the last chat tab closed out of a mixed group leaves a file-only group that takes chats and terminals", () => {
  let l = openAs(openTab(singlePane(), "c1"), FILE_A, "keep"); // g1:[c1, f1]
  expect(kindOf(groups(l)[0] as PaneGroup)).toBe("chat");
  l = closeTab(l, "c1");
  expect(groups(l).map((g) => g.tabs)).toEqual([["f1"]]);
  expect(kindOf(groups(l)[0] as PaneGroup)).toBe("file");
  expect(l.focusedChat).toBe("g1");
  const next = openTerminal(l, terminalId(1)) as PaneLayout;
  expect(groupOf(next, "t1")?.id).toBe("g1");
  expect(groups(next)[0]?.tabs).toEqual(["f1", "t1"]);
  const chatted = openTab(next, "c2");
  expect(groups(chatted)[0]?.tabs).toEqual(["f1", "t1", "c2"]);
  expect(kindOf(groups(chatted)[0] as PaneGroup)).toBe("chat");
});

// A group at the cap whose first tab is its preview f1, so the next reservation evicts it.
function cappedWithPreviewFirst(): PaneLayout {
  let l = openAs(openTab(singlePane(), chatId(1)), FILE_A, "preview"); // [c1, f1*]
  for (let n = 2; n <= MAX_TABS - 1; n += 1) l = openTab(l, chatId(n));
  l = closeTab(l, chatId(1)); // f1 is now first in tree order and not active
  l = openTab(l, chatId(MAX_TABS));
  expect(groups(l).flatMap((g) => g.tabs)).toHaveLength(MAX_TABS);
  expect(l.preview).toEqual(["f1"]);
  return l;
}

test("a keep open at the cap that evicts the preview does not inherit its id as a preview", () => {
  const next = openAs(cappedWithPreviewFirst(), FILE_B, "keep");
  const id = Object.keys(next.files).find((t) => next.files[t]?.ref === FILE_B.ref) as string;
  expect(id).toBe("f1"); // the evicted preview's id is the smallest free one
  expect(next.preview).toEqual([]);
  expect(serializeLayout(next, { terminals: false })).toContain(FILE_B.ref);
});

test("splitFile's copy at the cap that evicts the preview is not a preview", () => {
  let l = openAs(openTab(singlePane(), chatId(1)), FILE_A, "preview"); // f1 preview
  l = openAs(l, FILE_B, "keep"); // f2 kept
  for (let n = 2; groups(l).flatMap((g) => g.tabs).length < MAX_TABS; n += 1)
    l = openTab(l, chatId(n));
  l = closeTab(l, chatId(1));
  l = openTab(l, chatId(MAX_TABS + 1));
  expect(groups(l).flatMap((g) => g.tabs)).toHaveLength(MAX_TABS);
  expect(l.preview).toEqual(["f1"]);
  const next = splitFile(l, "f2", "right");
  expect(next.files.f1).toEqual(FILE_B); // the copy took the evicted preview's id
  expect(next.preview).toEqual([]);
});
