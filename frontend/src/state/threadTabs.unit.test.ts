// @vitest-environment node
import { expect, test } from "vitest";
import { MAX_LAYOUT_CHARS, parseLayout, serializeLayout, withoutTerminals } from "./paneFormat";
import {
  closeTab,
  focusGroup,
  groupOf,
  groups,
  isChatTab,
  isThreadTab,
  MAX_TABS,
  MAX_THREAD_TABS,
  moveTab,
  normalize,
  openFile,
  openTab,
  openTerminal,
  openThread,
  type PaneGroup,
  type PaneLayout,
  pinTab,
  resize,
  singlePane,
  threadOf,
  threadTabOf,
} from "./panes";

function uuid(n: number): string {
  return `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
}

function threadId(n: number): string {
  return `cccccccc-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
}

const CHAT_A = uuid(1);
const TERM_1 = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const FILE_A = { workspaceId: "w1", ref: "notes/a.md" };

/** CHAT_A, then `n` thread tabs, all in g1. */
function withThreads(n: number): PaneLayout {
  let l = openTab(singlePane(), CHAT_A);
  for (let i = 1; i <= n; i += 1) l = openThread(l, threadId(i)) as PaneLayout;
  return l;
}

// -- panes.ts: the side table -----------------------------------------------------------------

test("isThreadTab names b1..b20 only, and isChatTab is every other id", () => {
  for (const tab of ["b1", "b9", "b10", "b19", "b20"]) expect(isThreadTab(tab)).toBe(true);
  for (const tab of ["b0", "b21", "b01", "b", "B1", "t1", "f1", CHAT_A]) {
    expect(isThreadTab(tab)).toBe(false);
  }
  expect(isChatTab(CHAT_A)).toBe(true);
  for (const tab of ["b1", "t1", "f1"]) expect(isChatTab(tab)).toBe(false);
});

test("openThread mints the smallest free bN; the thread's UUID lives only in the side table", () => {
  const l = withThreads(2);
  expect(groups(l)[0]).toMatchObject({ tabs: [CHAT_A, "b1", "b2"], active: "b2" });
  expect(l.threads).toEqual({ b1: threadId(1), b2: threadId(2) });
  expect(threadOf(l, "b1")).toBe(threadId(1));
  expect(threadTabOf(l, threadId(2))).toBe("b2");
  const allTabs = groups(l).flatMap((g) => [...g.tabs, g.active]);
  expect(allTabs).not.toContain(threadId(1));
  expect(groupOf(l, threadId(1))).toBeUndefined();
  for (const tab of ["b3", "constructor", "__proto__", "toString"]) {
    expect(threadOf(l, tab)).toBeUndefined();
  }
});

test("openThread reuses the tab already showing the thread", () => {
  let l = withThreads(2);
  l = moveTab(l, "b1", { group: "g1", zone: "right" });
  const home = groupOf(l, "b1") as PaneGroup;
  l = focusGroup(l, "g1");
  const again = openThread(l, threadId(1)) as PaneLayout;
  expect(again.threads).toEqual(l.threads);
  expect(again.focused).toBe(home.id);
  expect(groupOf(again, "b1")?.active).toBe("b1");
});

test.each(["", "b1", "not-a-uuid", "CCCCCCCC-0000-4000-8000-000000000001"])(
  "openThread refuses %j, which is not a canonical lower-case UUID",
  (id) => {
    expect(openThread(singlePane(), id)).toBeNull();
  },
);

test("openThread returns null past MAX_THREAD_TABS, but still reopens a known one", () => {
  const l = withThreads(MAX_THREAD_TABS);
  expect(Object.keys(l.threads)).toHaveLength(20);
  expect(openThread(l, threadId(21))).toBeNull();
  expect(openThread(l, threadId(3))).not.toBeNull();
});

test("openThread goes to the chat group while a file group has focus", () => {
  const l = openFile(openTab(singlePane(), CHAT_A), FILE_A, () => true) as PaneLayout;
  const next = openThread(l, threadId(1)) as PaneLayout;
  expect(groupOf(next, "b1")?.id).toBe(groupOf(l, CHAT_A)?.id);
});

test("a thread tab is never pinned; closing it prunes its entry; an orphan bN is dropped", () => {
  const l = withThreads(2);
  expect(pinTab(l, "b1", true)).toBe(l);
  expect(normalize({ ...l, pinned: ["b1", CHAT_A] }).pinned).toEqual([CHAT_A]);
  expect(closeTab(l, "b1").threads).toEqual({ b2: threadId(2) });
  expect(normalize({ ...l, threads: { ...l.threads, b9: threadId(9) } })).toEqual(l);
  const orphan = openTab(l, "b7");
  expect(groupOf(orphan, "b7")).toBeUndefined();
  expect(orphan.threads).toEqual(l.threads);
});

test("a thread tab at MAX_TABS evicts an inactive tab, and the evicted thread leaves the table", () => {
  let l = pinTab(withThreads(1), CHAT_A, true); // [CHAT_A pinned, b1]: b1 is the first evictable
  for (let n = 2; n < MAX_TABS; n += 1) l = openTab(l, uuid(n));
  expect(groups(l).flatMap((g) => g.tabs)).toHaveLength(MAX_TABS);
  const next = openThread(l, threadId(2)) as PaneLayout;
  expect(groups(next).flatMap((g) => g.tabs)).toHaveLength(MAX_TABS);
  expect(next.threads).toEqual({ b1: threadId(2) });
  expect(groupOf(next, "b1")?.active).toBe("b1");
});

// -- paneFormat.ts: wire format v4 ------------------------------------------------------------

test("v4 round-trips", () => {
  let l = withThreads(2);
  l = openTerminal(l, TERM_1) as PaneLayout;
  l = openFile(l, FILE_A, () => true) as PaneLayout;
  const full = serializeLayout(l);
  const wire = JSON.parse(full);
  expect(wire.v).toBe(4);
  expect(wire.threads).toEqual({ b1: threadId(1), b2: threadId(2) });
  expect(wire.terminals).toEqual({ t1: TERM_1 });
  expect(parseLayout(full)).toEqual(l);

  const setting = serializeLayout(l, { terminals: false });
  const settingWire = JSON.parse(setting);
  expect(settingWire.v).toBe(4);
  expect(settingWire.terminals).toEqual({});
  expect(settingWire.threads).toEqual({ b1: threadId(1), b2: threadId(2) });
  expect(setting).not.toContain('"t1"');
  const adopted = parseLayout(setting) as PaneLayout;
  expect(adopted.threads).toEqual(l.threads);
  expect(serializeLayout(adopted, { terminals: false })).toBe(setting);
  expect(withoutTerminals(l).threads).toEqual(l.threads);
});

test("opening a thread tab changes the setting's form, so the layout is saved", () => {
  const l = openTab(singlePane(), CHAT_A);
  const next = openThread(l, threadId(1)) as PaneLayout;
  expect(serializeLayout(next, { terminals: false })).not.toBe(
    serializeLayout(l, { terminals: false }),
  );
  expect(serializeLayout(closeTab(next, "b1"), { terminals: false })).toBe(
    serializeLayout(l, { terminals: false }),
  );
});

/** A v4 text: CHAT_A and `tabs` in g1, which is active on CHAT_A. */
function v4Text(
  tabs: readonly string[],
  threads: Record<string, unknown>,
  extra: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    v: 4,
    focused: "g1",
    pinned: [],
    root: { group: "g1", tabs: [CHAT_A, ...tabs], active: CHAT_A },
    files: {},
    terminals: {},
    threads,
    ...extra,
  });
}

test("accepts a well-formed v4 text", () => {
  expect(parseLayout(v4Text(["b1"], { b1: threadId(1) }))?.threads).toEqual({ b1: threadId(1) });
  expect(
    parseLayout(v4Text(["t1", "b1"], { b1: threadId(1) }, { terminals: { t1: TERM_1 } })),
  ).not.toBeNull();
});

test.each([
  ["a bN tab with no threads entry", v4Text(["b1", "b2"], { b1: threadId(1) })],
  ["a threads entry with no tab", v4Text(["b1"], { b1: threadId(1), b2: threadId(2) })],
  ["two tabs for one thread", v4Text(["b1", "b2"], { b1: threadId(1), b2: threadId(1) })],
  ["a pinned thread tab", v4Text(["b1"], { b1: threadId(1) }, { pinned: ["b1"] })],
  ["a non-UUID thread id", v4Text(["b1"], { b1: "not-a-uuid" })],
  ["an upper-case thread id", v4Text(["b1"], { b1: threadId(1).toUpperCase() })],
  ["a non-string thread id", v4Text(["b1"], { b1: 7 })],
  ["a threads key outside b1..b20", v4Text(["b21"], { b21: threadId(1) })],
  ["a threads map that is not an object", v4Text([], {}, { threads: [] })],
  ["a v4 text with no threads key", v4Text([], {}, { threads: undefined })],
  [
    "a thread tab in a file group",
    JSON.stringify({
      v: 4,
      focused: "g1",
      pinned: [],
      root: {
        split: "s1",
        dir: "row",
        sizes: [0.5, 0.5],
        children: [
          { group: "g1", tabs: [CHAT_A], active: CHAT_A },
          { group: "g2", tabs: ["f1", "b1"], active: "f1" },
        ],
      },
      files: { f1: ["w1", "a.md"] },
      terminals: {},
      threads: { b1: threadId(1) },
    }),
  ],
  [
    "a thread tab under v3",
    JSON.stringify({
      v: 3,
      focused: "g1",
      pinned: [],
      root: { group: "g1", tabs: [CHAT_A, "b1"], active: CHAT_A },
      files: {},
      terminals: {},
    }),
  ],
  [
    "a threads map under v3",
    JSON.stringify({
      v: 3,
      focused: "g1",
      pinned: [],
      root: { group: "g1", tabs: [CHAT_A], active: CHAT_A },
      files: {},
      terminals: {},
      threads: {},
    }),
  ],
  ["a version past 5", v4Text(["b1"], { b1: threadId(1) }, { v: 6 })],
])("rejects %s", (_label, text) => {
  expect(parseLayout(text)).toBeNull();
});

/** `chats` pinned, the first four each moved into its own pane (4 panes, 3 splits sized 1:2). */
function fourPanesOfPinnedChats(start: PaneLayout, chats: readonly string[]): PaneLayout {
  let l = start;
  for (const chat of chats) l = pinTab(openTab(l, chat), chat, true);
  l = moveTab(l, chats[1] as string, { group: "g1", zone: "right" });
  l = moveTab(l, chats[2] as string, { group: "g2", zone: "bottom" });
  l = moveTab(l, chats[3] as string, { group: "g3", zone: "right" });
  for (const split of ["s1", "s2", "s3"]) l = resize(l, split, [1, 2]);
  return l;
}

/** 20 thread tabs, five per pane, beside 44 pinned chats in 4 panes; a chat active in each. */
function twentyThreadsLayout(): PaneLayout {
  const chats = Array.from({ length: MAX_TABS - MAX_THREAD_TABS }, (_, i) => uuid(0x100 + i));
  let l = fourPanesOfPinnedChats(singlePane(), chats);
  for (const [g, chat] of [
    ["g1", chats[0]],
    ["g2", chats[1]],
    ["g3", chats[2]],
    ["g4", chats[3]],
  ] as const) {
    l = focusGroup(l, g);
    for (let i = 1; i <= MAX_THREAD_TABS / 4; i += 1) {
      l = openThread(l, threadId(Object.keys(l.threads).length + 1)) as PaneLayout;
    }
    l = openTab(l, chat as string); // a chat id as active is longer than a bN
  }
  return l;
}

/** One inactive thread tab, `b20`, beside 63 pinned chats in 4 panes; a chat active in each. A
 * pinned chat costs more characters than a thread tab, so this is the longest file-free form. */
function oneThreadLayout(): PaneLayout {
  const chats = Array.from({ length: MAX_TABS - 1 }, (_, i) => uuid(0x100 + i));
  let l = openTab(singlePane(), chats[0] as string);
  for (let i = 1; i <= MAX_THREAD_TABS; i += 1) l = openThread(l, threadId(i)) as PaneLayout;
  for (let n = 1; n < MAX_THREAD_TABS; n += 1) l = closeTab(l, `b${n}`);
  l = fourPanesOfPinnedChats(l, chats);
  l = openTab(l, chats[0] as string); // g1's active is a chat, so b20 is inactive
  return l;
}

test("20 thread tabs beside 44 pinned chats in 4 panes round-trip within the setting", () => {
  const l = twentyThreadsLayout();
  expect(groups(l)).toHaveLength(4);
  expect(l.pinned).toHaveLength(44);
  expect(Object.keys(l.threads)).toHaveLength(20);
  expect(groups(l).flatMap((g) => g.tabs)).toHaveLength(MAX_TABS);

  const setting = serializeLayout(l, { terminals: false });
  expect(setting.length).toBeLessThanOrEqual(MAX_LAYOUT_CHARS);
  expect(parseLayout(setting)).toEqual(l);
});

test("the longest layout without files, one thread tab beside 63 pinned chats, fits the setting", () => {
  const l = oneThreadLayout();
  expect(groups(l)).toHaveLength(4);
  expect(l.pinned).toHaveLength(63);
  expect(l.threads).toEqual({ b20: threadId(20) });
  expect(groups(l).flatMap((g) => g.tabs)).toHaveLength(MAX_TABS);
  const home = groupOf(l, "b20") as PaneGroup;
  expect(home.active).not.toBe("b20");
  expect(groups(l).every((g) => g.active !== null && isChatTab(g.active))).toBe(true);

  const setting = serializeLayout(l, { terminals: false });
  expect(setting.length).toBeLessThanOrEqual(MAX_LAYOUT_CHARS);
  expect(setting.length).toBeGreaterThan(
    serializeLayout(twentyThreadsLayout(), { terminals: false }).length,
  );
  const parsed = parseLayout(setting) as PaneLayout;
  expect(parsed).toEqual(l);
  expect(parsed.threads).toEqual({ b20: threadId(20) });
});

/** g1 [CHAT_A active, b1..b20] beside g2 [f1 active, f2], with f1's ref `pad` long. */
function overBudget(pad: number): PaneLayout {
  const threads = Object.fromEntries(
    Array.from({ length: 20 }, (_, i) => [`b${i + 1}`, threadId(i + 1)]),
  );
  return normalize({
    root: {
      kind: "split",
      id: "s1",
      dir: "row",
      sizes: [0.5, 0.5],
      children: [
        { kind: "group", id: "g1", tabs: [CHAT_A, ...Object.keys(threads)], active: CHAT_A },
        { kind: "group", id: "g2", tabs: ["f1", "f2"], active: "f1" },
      ],
    },
    focused: "g1",
    pinned: [],
    focusedChat: null,
    files: {
      f1: { workspaceId: "w1", ref: "x".repeat(pad) },
      f2: { workspaceId: "w1", ref: "y".repeat(1000) },
    },
    terminals: {},
    threads,
    preview: [],
  });
}

// Only a ref past paneFormat's own bound gets a layout this long, so the wire text is read
// directly: `parseLayout` would refuse the ref.
test("inactive thread tabs drop only after inactive file tabs, earliest first", () => {
  const filesEnough = JSON.parse(serializeLayout(overBudget(6600), { terminals: false }));
  expect(Object.keys(filesEnough.files)).toEqual(["f1"]);
  expect(Object.keys(filesEnough.threads)).toHaveLength(20);

  const l = overBudget(7000);
  const setting = serializeLayout(l, { terminals: false });
  expect(setting.length).toBeLessThanOrEqual(MAX_LAYOUT_CHARS);
  const wire = JSON.parse(setting);
  expect(Object.keys(wire.files)).toEqual(["f1"]);
  const left = Object.keys(wire.threads);
  expect(left.length).toBeGreaterThan(0);
  expect(left.length).toBeLessThan(20);
  expect(left).toEqual(Object.keys(l.threads).slice(20 - left.length));
  const g1 = wire.root.children[0];
  expect(g1).toEqual({ group: "g1", tabs: [CHAT_A, ...left], active: CHAT_A });

  const full = JSON.parse(serializeLayout(l));
  expect(full.threads).toEqual(wire.threads);
  expect(full.root).toEqual(wire.root);
});
