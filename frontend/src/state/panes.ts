import { isValidRef, isValidWorkspaceId } from "./paneFormat";
import { moveTabTo, orderTabs } from "./sessionOrganization";

/**
 * A pane layout is a binary tree of splits down to groups of tabs. Every exported operation
 * takes and returns a normalized `PaneLayout`: a split has >= 2 children and never directly
 * holds a same-direction child split (those flatten into it); a split's `sizes` sum to 1 (4
 * decimals); an empty group is dropped unless the whole tree would otherwise hold none, or it's
 * the last chat group left while a file group survives; a tab lives in exactly one
 * group; `pinned` is a subset of the open tabs; and each group's own `tabs` list keeps pinned
 * tabs first (stable order otherwise). An operation that would not change any of this returns
 * its input `l` as-is, so callers can compare by reference.
 *
 * A group may mix tab kinds (chats, files, terminals, threads); `kindOf` calls it "file" only
 * when every tab in it is a file tab. `preview` marks file tabs the next preview-open replaces
 * (see `openFileTab`); it is window-local state.
 */

export const MAX_PANES = 4;
export const MAX_TABS = 64;
/** Terminal tabs are `t1..t16`, so a window shows at most this many terminals. */
export const MAX_TERMINALS = 16;
/** Thread tabs are `b1..b20`, as many as a vault holds shared Bot threads. */
export const MAX_THREAD_TABS = 20;
export const PANE_MIN = { width: 420, height: 240 };
export const FILE_PANE_MIN = { width: 320, height: 160 };

export type Edge = "left" | "right" | "top" | "bottom";
export type Zone = Edge | "center";

export interface PaneGroup {
  kind: "group";
  id: string;
  tabs: readonly string[];
  active: string | null;
}

export interface PaneSplit {
  kind: "split";
  id: string;
  dir: "row" | "column";
  children: readonly PaneNode[];
  sizes: readonly number[];
}

export type PaneNode = PaneGroup | PaneSplit;

export interface PaneLayout {
  root: PaneNode;
  focused: string;
  pinned: readonly string[];
  /** The last focused group that held chats; survives a focus move into a file group so a
   * save (see `state/usePanes.ts`'s `structureOf`) never loses track of it. Derived, never
   * hand-set: kept current by every focus, open, move and close. */
  focusedChat: string | null;
  /** File tabs' identity, keyed by their `f1..f64` tab id. A chat tab has no entry here. */
  files: Readonly<Record<string, { workspaceId: string; ref: string }>>;
  /** Terminal tabs' identity, keyed by their `t1..t16` tab id; the value is the server's
   * terminal id (a canonical UUID). A window holds at most one tab per terminal. A chat or file
   * tab has no entry here, and a `tN` tab without one is not kept (see `canonicalize`). */
  terminals: Readonly<Record<string, string>>;
  /** Shared Bot thread tabs' identity, keyed by their `b1..b20` tab id; the value is the thread's
   * id (a canonical UUID). The thread id stays in this table: the tab id `bN` is what the tree,
   * `active` and `focused` hold, so neither ever reads as a chat session id. A window holds at
   * most one tab per thread, and a `bN` tab without an entry is not kept (see `canonicalize`). */
  threads: Readonly<Record<string, string>>;
  /** File tabs that are previews: the next preview open in their group replaces them. Window-local,
   * never written to storage or the setting. `canonicalize` keeps only live, unpinned file tabs
   * with a `files` entry, at most one per group (the first in the group's order), in tree order. */
  preview: readonly string[];
  /** Editor id to tab number. Closing or sending one draft keeps the other numbers stable. */
  drafts?: Readonly<Record<string, number>>;
}

function group(id: string, tabs: readonly string[], active: string | null): PaneGroup {
  return { kind: "group", id, tabs, active };
}

function split(
  id: string,
  dir: PaneSplit["dir"],
  children: readonly PaneNode[],
  sizes: readonly number[],
): PaneSplit {
  return { kind: "split", id, dir, children, sizes };
}

function groupsOf(node: PaneNode): PaneGroup[] {
  return node.kind === "group" ? [node] : node.children.flatMap(groupsOf);
}

/** Replace the group with `id` via `fn`; every other node is left as a plain tree rebuild. */
function mapGroup(node: PaneNode, id: string, fn: (g: PaneGroup) => PaneGroup): PaneNode {
  if (node.kind === "group") return node.id === id ? fn(node) : node;
  return { ...node, children: node.children.map((child) => mapGroup(child, id, fn)) };
}

function replaceNode(node: PaneNode, id: string, next: PaneNode): PaneNode {
  if (node.id === id) return next;
  if (node.kind === "group") return node;
  return { ...node, children: node.children.map((child) => replaceNode(child, id, next)) };
}

/** Drop `tab` from whichever group holds it. If it was that group's active tab, active passes
 * to the tab now at its old index, else the one before, else null. */
function dropTab(node: PaneNode, tab: string): PaneNode {
  if (node.kind === "group") {
    const at = node.tabs.indexOf(tab);
    if (at < 0) return node;
    const tabs = node.tabs.filter((t) => t !== tab);
    const active = node.active !== tab ? node.active : (tabs[at] ?? tabs[at - 1] ?? null);
    return group(node.id, tabs, active);
  }
  return { ...node, children: node.children.map((child) => dropTab(child, tab)) };
}

function collectIds(node: PaneNode, out: Set<string> = new Set()): Set<string> {
  out.add(node.id);
  if (node.kind === "split") for (const child of node.children) collectIds(child, out);
  return out;
}

/** The smallest unused `g1..g9` (groups) or `s1..s9` (splits); MAX_PANES keeps this well
 * under 9 in practice (at most 4 groups and 3 splits). */
function freeId(ids: ReadonlySet<string>, prefix: "g" | "s"): string {
  for (let n = 1; n <= 9; n += 1) {
    const id = `${prefix}${n}`;
    if (!ids.has(id)) return id;
  }
  throw new Error(`panes: no free ${prefix} id`);
}

const FILE_TAB = /^f([1-9]|[1-5][0-9]|6[0-4])$/;

function isFileTab(tab: string): boolean {
  return FILE_TAB.test(tab);
}

/** The smallest unused `f1..f64` file tab id (MAX_TABS keeps this in range: files share the
 * same 64-tab budget as chats). */
export function freeFileId(files: Readonly<Record<string, unknown>>): string {
  for (let n = 1; n <= MAX_TABS; n += 1) {
    const id = `f${n}`;
    if (!(id in files)) return id;
  }
  throw new Error("panes: no free file id");
}

const TERMINAL_TAB = /^t([1-9]|1[0-6])$/;
const THREAD_TAB = /^b([1-9]|1[0-9]|20)$/;
/** A server id: terminals and threads are both named by a canonical lower-case UUID. */
const SERVER_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** True for `t1..t16`, the only tab ids that name a terminal. */
export function isTerminalTab(tab: string): boolean {
  return TERMINAL_TAB.test(tab);
}

/** The server terminal id `tab` shows. Own keys only, so a tab named like an `Object`
 * prototype member (`constructor`) never resolves. */
export function terminalOf(l: PaneLayout, tab: string): string | undefined {
  return Object.hasOwn(l.terminals, tab) ? l.terminals[tab] : undefined;
}

/** The tab that shows terminal `id`, if this window has one. */
export function terminalTabOf(l: PaneLayout, id: string): string | undefined {
  return Object.keys(l.terminals).find((tab) => l.terminals[tab] === id);
}

/** The smallest unused `t1..t16` terminal tab id, or null when all sixteen are taken. */
function freeTerminalTab(l: PaneLayout): string | null {
  for (let n = 1; n <= MAX_TERMINALS; n += 1) {
    const id = `t${n}`;
    if (!Object.hasOwn(l.terminals, id) && !groupOf(l, id)) return id;
  }
  return null;
}

/** True for `b1..b20`, the only tab ids that name a shared Bot thread. */
export function isThreadTab(tab: string): boolean {
  return THREAD_TAB.test(tab);
}

/** The thread id `tab` shows. Own keys only, as `terminalOf`. */
export function threadOf(l: PaneLayout, tab: string): string | undefined {
  return Object.hasOwn(l.threads, tab) ? l.threads[tab] : undefined;
}

/** The tab that shows thread `id`, if this window has one. */
export function threadTabOf(l: PaneLayout, id: string): string | undefined {
  return Object.keys(l.threads).find((tab) => l.threads[tab] === id);
}

/** The smallest unused `b1..b20` thread tab id, or null when all twenty are taken. */
function freeThreadTab(l: PaneLayout): string | null {
  for (let n = 1; n <= MAX_THREAD_TABS; n += 1) {
    const id = `b${n}`;
    if (!Object.hasOwn(l.threads, id) && !groupOf(l, id)) return id;
  }
  return null;
}

export type TabKind = "chat" | "file" | "terminal" | "thread";

/** What a tab id names. Anything that is not a file, terminal or thread tab id may name a chat
 * session; the id's own shape is not checked here. */
export function tabKind(tab: string): TabKind {
  if (isFileTab(tab)) return "file";
  if (isTerminalTab(tab)) return "terminal";
  if (isThreadTab(tab)) return "thread";
  return "chat";
}

/** True for a tab id that may name a chat session: neither a file, a terminal nor a thread tab. */
export function isChatTab(tab: string): boolean {
  return tabKind(tab) === "chat";
}

/** "file" when the group holds tabs and every one is a file tab, else "chat": an empty group,
 * and any group that mixes in a chat, terminal or thread tab, is where chats and the message box
 * go. */
export function kindOf(g: PaneGroup): "chat" | "file" {
  return g.tabs.length > 0 && g.tabs.every(isFileTab) ? "file" : "chat";
}

function roundTo4(n: number): number {
  return Math.round(n * 10000) / 10000;
}

/** Scale `sizes` to sum to exactly 1, rounded to 4 decimals (rounding drift lands on the last
 * entry, so the total stays exact). */
function shareSizes(sizes: readonly number[]): readonly number[] {
  const total = sizes.reduce((sum, s) => sum + s, 0) || 1;
  const scaled = sizes.map((s) => roundTo4(s / total));
  const last = scaled.length - 1;
  const drift = 1 - scaled.reduce((sum, s) => sum + s, 0);
  return scaled.map((s, i) => (i === last ? roundTo4(s + drift) : s));
}

/** Bottom-up: drop empty groups except `keepEmpty`'s (the chat anchor — see `canonicalize`),
 * flatten a split's same-direction child splits into itself (scaling their share of the slot),
 * and collapse a split left with one child into that child. Returns null when everything under
 * `node` was empty; `canonicalize` is the one that falls back to a single fresh group so a
 * layout never ends with zero groups. */
function shape(node: PaneNode, keepEmpty?: string): PaneNode | null {
  if (node.kind === "group") return node.tabs.length === 0 && node.id !== keepEmpty ? null : node;
  const entries = node.children
    .map((child, i) => ({ shaped: shape(child, keepEmpty), size: node.sizes[i] ?? 0 }))
    .filter((e): e is { shaped: PaneNode; size: number } => e.shaped !== null)
    .flatMap((e) => {
      const child = e.shaped;
      if (child.kind === "split" && child.dir === node.dir) {
        const total = child.sizes.reduce((sum, s) => sum + s, 0) || 1;
        return child.children.map((grandchild, j) => ({
          shaped: grandchild,
          size: (e.size * (child.sizes[j] ?? 0)) / total,
        }));
      }
      return [e];
    });
  if (entries.length === 0) return null;
  if (entries.length === 1) {
    const [only] = entries;
    return only ? only.shaped : null;
  }
  return split(
    node.id,
    node.dir,
    entries.map((e) => e.shaped),
    shareSizes(entries.map((e) => e.size)),
  );
}

function sortGroupTabs(node: PaneNode, pinned: readonly string[]): PaneNode {
  if (node.kind === "group") return group(node.id, orderTabs(node.tabs, pinned), node.active);
  return { ...node, children: node.children.map((child) => sortGroupTabs(child, pinned)) };
}

/** `focused` itself when it's a chat group; else `prevFocusedChat` when that group still
 * exists and is still chat; else the first chat group in tree order; else `focused`, since a
 * layout of file-only groups still has one group where chats, terminals and threads go. The same
 * rule serves a live op (real `prevFocusedChat`) and a fresh parse (`prevFocusedChat` always
 * null, which skips straight to the tree-order fallback). */
function deriveFocusedChat(
  liveGroups: readonly PaneGroup[],
  focused: string,
  prevFocusedChat: string | null,
): string {
  const focusedGroupNode = liveGroups.find((g) => g.id === focused);
  if (focusedGroupNode && kindOf(focusedGroupNode) === "chat") return focused;
  if (
    prevFocusedChat !== null &&
    liveGroups.some((g) => g.id === prevFocusedChat && kindOf(g) === "chat")
  ) {
    return prevFocusedChat;
  }
  const firstChat = liveGroups.find((g) => kindOf(g) === "chat");
  return firstChat ? firstChat.id : focused;
}

/** Per group in tree order, the first of its tabs that is wanted, live (`files` already holds
 * only live tabs), unpinned and a file tab; one preview per group. */
function pickPreviews(
  root: PaneNode,
  wanted: readonly string[],
  files: PaneLayout["files"],
  pinned: readonly string[],
): string[] {
  const want = new Set(wanted);
  return groupsOf(root).flatMap((g) => {
    const first = g.tabs.find(
      (t) => want.has(t) && isFileTab(t) && Object.hasOwn(files, t) && !pinned.includes(t),
    );
    return first === undefined ? [] : [first];
  });
}

function pruneFiles(
  files: PaneLayout["files"],
  liveTabs: ReadonlySet<string>,
): PaneLayout["files"] {
  return Object.fromEntries(Object.entries(files).filter(([id]) => liveTabs.has(id)));
}

function pruneTerminals(
  terminals: PaneLayout["terminals"],
  liveTabs: ReadonlySet<string>,
): PaneLayout["terminals"] {
  return Object.fromEntries(
    Object.entries(terminals).filter(([id]) => isTerminalTab(id) && liveTabs.has(id)),
  );
}

function pruneThreads(
  threads: PaneLayout["threads"],
  liveTabs: ReadonlySet<string>,
): PaneLayout["threads"] {
  return Object.fromEntries(
    Object.entries(threads).filter(([id]) => isThreadTab(id) && liveTabs.has(id)),
  );
}

/** Drop every `tN` tab that has no `terminals` entry and every `bN` tab that has no `threads`
 * entry. A group's active tab falls to its last remaining tab, as `retainTabs` does. */
function dropOrphanTabs(
  node: PaneNode,
  terminals: PaneLayout["terminals"],
  threads: PaneLayout["threads"],
): PaneNode {
  if (node.kind === "split") {
    return {
      ...node,
      children: node.children.map((c) => dropOrphanTabs(c, terminals, threads)),
    };
  }
  const tabs = node.tabs.filter(
    (t) =>
      (!isTerminalTab(t) || Object.hasOwn(terminals, t)) &&
      (!isThreadTab(t) || Object.hasOwn(threads, t)),
  );
  if (tabs.length === node.tabs.length) return node;
  const active =
    node.active !== null && tabs.includes(node.active)
      ? node.active
      : (tabs[tabs.length - 1] ?? null);
  return group(node.id, tabs, active);
}

/** The empty group to exempt from `shape`'s drop so the layout keeps one chat group
 * while any file group survives — `preferred` (`focusedChat` going in) when it's in the tree
 * and empty, else the first empty group in tree order. Null when none is empty: a public
 * mutator always leaves a vanishing chat group's node behind (empty, not yet removed) for this
 * to find, so null here means there was no chat group to begin with. */
function pickEmptyAnchor(root: PaneNode, preferred: string | null): string | null {
  const empty = groupsOf(root).filter((g) => g.tabs.length === 0);
  if (preferred !== null && empty.some((g) => g.id === preferred)) return preferred;
  return empty[0]?.id ?? null;
}

function canonicalize(input: PaneLayout): PaneLayout {
  // A terminal or thread tab is only real while its table names its terminal or thread; an
  // orphan goes before `shape`, so a group it alone held is dropped like any other empty one.
  const candidate = {
    ...input,
    root: dropOrphanTabs(input.root, input.terminals, input.threads),
  };
  const plain = shape(candidate.root);
  const plainGroups = plain ? groupsOf(plain) : [];
  const losesLastChat =
    plainGroups.some((g) => kindOf(g) === "file") && !plainGroups.some((g) => kindOf(g) === "chat");
  const anchor = losesLastChat ? pickEmptyAnchor(candidate.root, candidate.focusedChat) : null;
  const shaped =
    (anchor ? shape(candidate.root, anchor) : plain) ?? group(candidate.focused, [], null);
  const liveTabs = new Set(groupsOf(shaped).flatMap((g) => g.tabs));
  // Every mutator ends here, so this is the one place that keeps terminal and thread tabs unpinned.
  const pinned = candidate.pinned.filter(
    (id) => liveTabs.has(id) && !isTerminalTab(id) && !isThreadTab(id),
  );
  const root = sortGroupTabs(shaped, pinned);
  const liveGroups = groupsOf(root);
  const focused = liveGroups.some((g) => g.id === candidate.focused)
    ? candidate.focused
    : (liveGroups[0] as PaneGroup).id;
  const files = pruneFiles(candidate.files, liveTabs);
  const terminals = pruneTerminals(candidate.terminals, liveTabs);
  const threads = pruneThreads(candidate.threads, liveTabs);
  const focusedChat = deriveFocusedChat(liveGroups, focused, candidate.focusedChat);
  const preview = pickPreviews(root, candidate.preview, files, pinned);
  const drafts = Object.entries(candidate.drafts ?? {}).filter(([id]) => liveTabs.has(id));
  return {
    root,
    focused,
    pinned,
    files,
    terminals,
    threads,
    focusedChat,
    preview,
    ...(drafts.length ? { drafts: Object.fromEntries(drafts) } : {}),
  };
}

function sameNode(a: PaneNode, b: PaneNode): boolean {
  if (a.kind === "group" && b.kind === "group")
    return (
      a.id === b.id &&
      a.active === b.active &&
      a.tabs.length === b.tabs.length &&
      a.tabs.every((t, i) => t === b.tabs[i])
    );
  if (a.kind === "split" && b.kind === "split")
    return (
      a.id === b.id &&
      a.dir === b.dir &&
      a.children.length === b.children.length &&
      a.sizes.every((s, i) => s === b.sizes[i]) &&
      a.children.every((c, i) => sameNode(c, b.children[i] as PaneNode))
    );
  return false;
}

function sameFiles(a: PaneLayout["files"], b: PaneLayout["files"]): boolean {
  const aIds = Object.keys(a);
  if (aIds.length !== Object.keys(b).length) return false;
  return aIds.every((id) => {
    const bf = b[id];
    return bf !== undefined && a[id]?.workspaceId === bf.workspaceId && a[id]?.ref === bf.ref;
  });
}

function sameIds(
  a: Readonly<Record<string, string | number>>,
  b: Readonly<Record<string, string | number>>,
): boolean {
  const aIds = Object.keys(a);
  return aIds.length === Object.keys(b).length && aIds.every((id) => a[id] === b[id]);
}

function sameLayout(a: PaneLayout, b: PaneLayout): boolean {
  return (
    a.focused === b.focused &&
    a.focusedChat === b.focusedChat &&
    a.pinned.length === b.pinned.length &&
    a.pinned.every((p, i) => p === b.pinned[i]) &&
    sameFiles(a.files, b.files) &&
    sameIds(a.terminals, b.terminals) &&
    sameIds(a.threads, b.threads) &&
    a.preview.length === b.preview.length &&
    a.preview.every((t, i) => t === b.preview[i]) &&
    sameIds(a.drafts ?? {}, b.drafts ?? {}) &&
    sameNode(a.root, b.root)
  );
}

/** Canonicalize `candidate`; if that equals `original`, return `original` so callers can
 * compare an op's result by reference. Every exported mutator funnels through this. */
function finish(original: PaneLayout, candidate: PaneLayout): PaneLayout {
  const next = canonicalize(candidate);
  return sameLayout(next, original) ? original : next;
}

export function singlePane(): PaneLayout {
  return {
    root: group("g1", [], null),
    focused: "g1",
    pinned: [],
    focusedChat: "g1",
    files: {},
    terminals: {},
    threads: {},
    preview: [],
  };
}

export function groups(l: PaneLayout): readonly PaneGroup[] {
  return groupsOf(l.root);
}

export function groupOf(l: PaneLayout, tab: string): PaneGroup | undefined {
  return groups(l).find((g) => g.tabs.includes(tab));
}

export function focusedGroup(l: PaneLayout): PaneGroup {
  const list = groups(l);
  return (list.find((g) => g.id === l.focused) ?? list[0]) as PaneGroup;
}

export function normalize(l: PaneLayout): PaneLayout {
  return finish(l, l);
}

/** Over `limit`, drop the first tab in tree order that is neither pinned, nor any group's active
 * tab, nor a draft: a draft's tab is the only way back to its unsent text. */
function evictOverCap(l: PaneLayout, limit = MAX_TABS): PaneLayout {
  const all = groups(l).flatMap((g) => g.tabs);
  if (all.length <= limit) return l;
  const pinned = new Set(l.pinned);
  const active = new Set(groups(l).flatMap((g) => (g.active !== null ? [g.active] : [])));
  const evict = all.find((t) => !pinned.has(t) && !active.has(t) && !l.drafts?.[t]);
  return evict === undefined ? l : { ...l, root: dropTab(l.root, evict) };
}

export function openTab(l: PaneLayout, tab: string): PaneLayout {
  const existing = groupOf(l, tab);
  const targetId = existing ? existing.id : focusedGroup(l).id;
  const root = mapGroup(l.root, targetId, (g) =>
    existing ? group(g.id, g.tabs, tab) : group(g.id, [...g.tabs, tab], tab),
  );
  return finish(l, evictOverCap({ ...l, root, focused: targetId }));
}

/** A provider change keeps the active conversation in its original pinned position. */
export function replaceChatTab(l: PaneLayout, source: string, target: string): PaneLayout {
  const owner = groupOf(l, source);
  if (!owner || groupOf(l, target)) return l;
  const replace = (id: string) => (id === source ? target : id);
  const root = mapGroup(l.root, owner.id, (g) =>
    group(g.id, g.tabs.map(replace), g.active === source ? target : g.active),
  );
  return finish(l, { ...l, root, pinned: l.pinned.map(replace) });
}

export function focusGroup(l: PaneLayout, id: string): PaneLayout {
  const target = groups(l).find((g) => g.id === id);
  if (!target) return l;
  const root =
    target.active === null && target.tabs.length > 0
      ? mapGroup(l.root, id, (g) => group(g.id, g.tabs, g.tabs[g.tabs.length - 1] ?? null))
      : l.root;
  return finish(l, { ...l, root, focused: id });
}

export function clearActive(l: PaneLayout): PaneLayout {
  const target = focusedGroup(l);
  return finish(l, { ...l, root: mapGroup(l.root, target.id, (g) => group(g.id, g.tabs, null)) });
}

export function closeTab(l: PaneLayout, tab: string): PaneLayout {
  const order = groups(l);
  const owner = order.find((g) => g.tabs.includes(tab));
  if (!owner) return l;
  let focused = l.focused;
  if (owner.id === l.focused && owner.tabs.length === 1 && order.length > 1) {
    const at = order.findIndex((g) => g.id === owner.id);
    const before = at > 0 ? order[at - 1] : order[1];
    focused = (before as PaneGroup).id;
  }
  return finish(l, { ...l, root: dropTab(l.root, tab), focused });
}

export function moveTab(
  l: PaneLayout,
  tab: string,
  target: { group: string; zone: Zone; before?: string },
): PaneLayout {
  const destGroup = groups(l).find((g) => g.id === target.group);
  if (!destGroup) return l;
  const source = groupOf(l, tab);
  const zone = target.zone;
  // A tab the user moves has been picked up on purpose, so it stops being a preview.
  const moved = { ...l, preview: l.preview.filter((t) => t !== tab) };

  if (zone === "center") {
    if (source && source.id === destGroup.id) {
      const tabs = moveTabTo(destGroup.tabs, tab, target.before ?? null, l.pinned);
      const root = mapGroup(l.root, destGroup.id, (g) => group(g.id, tabs, tab));
      return finish(l, { ...moved, root, focused: destGroup.id });
    }
    const withoutTab = source ? dropTab(l.root, tab) : l.root;
    const root = mapGroup(withoutTab, destGroup.id, (g) => {
      const at = target.before ? g.tabs.indexOf(target.before) : -1;
      const tabs = at < 0 ? [...g.tabs, tab] : [...g.tabs.slice(0, at), tab, ...g.tabs.slice(at)];
      return group(g.id, tabs, tab);
    });
    return finish(l, { ...moved, root, focused: destGroup.id });
  }

  // Edge: wrap the target group in a new split holding a fresh group with `tab`.
  if (source && source.id === destGroup.id && source.tabs.length === 1) return l;
  const withoutTab = source ? dropTab(l.root, tab) : l.root;
  const dest = groupsOf(withoutTab).find((g) => g.id === destGroup.id);
  if (!dest) return l;
  const ids = collectIds(l.root);
  const freshId = freeId(ids, "g");
  const fresh = group(freshId, [tab], tab);
  const dir: PaneSplit["dir"] = zone === "left" || zone === "right" ? "row" : "column";
  const firstIsFresh = zone === "left" || zone === "top";
  const wrapped = split(
    freeId(ids, "s"),
    dir,
    firstIsFresh ? [fresh, dest] : [dest, fresh],
    [0.5, 0.5],
  );
  const root = replaceNode(withoutTab, destGroup.id, wrapped);
  const result = finish(l, { ...moved, root, focused: freshId });
  return groups(result).length > MAX_PANES ? l : result;
}

function sameFile(
  a: { workspaceId: string; ref: string } | undefined,
  b: { workspaceId: string; ref: string },
): boolean {
  return a !== undefined && a.workspaceId === b.workspaceId && a.ref === b.ref;
}

/** Reserve capacity before allocating a file, terminal or thread tab id. Appending replaces
 * `targetId`'s active selection, so its former active tab can be evicted; a split keeps
 * existing selections. */
function reserveTab(l: PaneLayout, targetId?: string): PaneLayout | null {
  const root = targetId ? mapGroup(l.root, targetId, (g) => group(g.id, g.tabs, null)) : l.root;
  const next = evictOverCap({ ...l, root }, MAX_TABS - 1);
  const liveTabs = new Set(groups(next).flatMap((g) => g.tabs));
  if (liveTabs.size >= MAX_TABS) return null;
  return {
    ...next,
    files: pruneFiles(next.files, liveTabs),
    terminals: pruneTerminals(next.terminals, liveTabs),
    threads: pruneThreads(next.threads, liveTabs),
    // An evicted preview's id is free again; left listed it would make the next tab to take
    // that id a preview.
    preview: next.preview.filter((t) => liveTabs.has(t)),
  };
}

/** Wraps `anchorId`'s group in a new split (new group first for left/top, last for
 * right/bottom, sized evenly) holding a fresh group with one new file tab copied from `file`,
 * reserving capacity within MAX_TABS. Null when `anchorId` doesn't resolve or no tab can make
 * room. */
function splitOffFile(
  l: PaneLayout,
  anchorId: string,
  edge: Edge,
  file: { workspaceId: string; ref: string },
): PaneLayout | null {
  const next = reserveTab(l);
  if (!next) return null;
  const anchor = groupsOf(next.root).find((g) => g.id === anchorId);
  if (!anchor) return null;
  const ids = collectIds(next.root);
  const fileId = freeFileId(next.files);
  const freshId = freeId(ids, "g");
  const fresh = group(freshId, [fileId], fileId);
  const dir: PaneSplit["dir"] = edge === "left" || edge === "right" ? "row" : "column";
  const firstIsFresh = edge === "left" || edge === "top";
  const wrapped = split(
    freeId(ids, "s"),
    dir,
    firstIsFresh ? [fresh, anchor] : [anchor, fresh],
    [0.5, 0.5],
  );
  const root = replaceNode(next.root, anchorId, wrapped);
  return finish(l, { ...next, root, focused: freshId, files: { ...next.files, [fileId]: file } });
}

/** Opens `file`: reuses the focused file group, else the first one (activating a matching tab
 * there, or adding one), else splits a fresh file group off `focusedChat` — right, then bottom,
 * whichever `room` allows — else null when neither fits or both would exceed MAX_PANES. Null
 * too when no tab can make room within MAX_TABS or `file` fails paneFormat's own bounds. */
export function openFile(
  l: PaneLayout,
  file: { workspaceId: string; ref: string },
  room: (groupId: string, edge: Edge) => boolean,
): PaneLayout | null {
  if (!isValidWorkspaceId(file.workspaceId) || !isValidRef(file.ref)) return null;
  const current = focusedGroup(l);
  const target = kindOf(current) === "file" ? current : groups(l).find((g) => kindOf(g) === "file");

  if (target) {
    const existing = target.tabs.find((t) => sameFile(l.files[t], file));
    if (existing !== undefined) {
      const root = mapGroup(l.root, target.id, (g) => group(g.id, g.tabs, existing));
      return finish(l, { ...l, root, focused: target.id });
    }
    const next = reserveTab(l, target.id);
    if (!next) return null;
    const id = freeFileId(next.files);
    const root = mapGroup(next.root, target.id, (g) => group(g.id, [...g.tabs, id], id));
    return finish(l, { ...next, root, focused: target.id, files: { ...next.files, [id]: file } });
  }

  const chatId = l.focusedChat;
  if (chatId === null) return null;
  for (const edge of ["right", "bottom"] as const) {
    if (!room(chatId, edge)) continue;
    const result = splitOffFile(l, chatId, edge, file);
    if (result && groups(result).length <= MAX_PANES) return result;
  }
  return null;
}

/** "preview" opens a tab the next preview open replaces; "keep" opens one that stays. */
export type OpenIntent = "preview" | "keep";

/** Opens `file` as a tab of a chat group, with no split. The target group T is the focused group
 * when it is a chat group (`kindOf`), else `focusedChat`'s group. A tab already showing `file`,
 * in T or else in any group in tree order, is activated and its group focused ("keep" also takes
 * it out of `preview`); otherwise a "preview" open takes the place of T's preview tab under a
 * new tab id (so the old tab's view unmounts), and any other open appends a new tab to T. Null
 * when `file` fails paneFormat's bounds, no chat group exists, no tab can make room within
 * MAX_TABS, or a preview has no file id to take besides its own. */
export function openFileTab(
  l: PaneLayout,
  file: { workspaceId: string; ref: string },
  intent: OpenIntent,
): PaneLayout | null {
  if (!isValidWorkspaceId(file.workspaceId) || !isValidRef(file.ref)) return null;
  const focused = focusedGroup(l);
  const target =
    kindOf(focused) === "chat" ? focused : groups(l).find((g) => g.id === l.focusedChat);
  if (!target) return null;

  const showing = (g: PaneGroup) => g.tabs.find((t) => sameFile(l.files[t], file));
  const holder = showing(target) !== undefined ? target : groups(l).find((g) => showing(g));
  const known = holder ? showing(holder) : undefined;
  if (holder && known !== undefined) {
    const root = mapGroup(l.root, holder.id, (g) => group(g.id, g.tabs, known));
    const preview = intent === "keep" ? l.preview.filter((t) => t !== known) : l.preview;
    return finish(l, { ...l, root, focused: holder.id, preview });
  }

  const replaced =
    intent === "preview" ? target.tabs.find((t) => l.preview.includes(t)) : undefined;
  if (replaced !== undefined) {
    if (Object.keys(l.files).length >= MAX_TABS) return null;
    // Allocated while the old tab still holds its id, so the new tab never reuses it.
    const id = freeFileId(l.files);
    const others = Object.fromEntries(Object.entries(l.files).filter(([t]) => t !== replaced));
    const root = mapGroup(l.root, target.id, (g) =>
      group(
        g.id,
        g.tabs.map((t) => (t === replaced ? id : t)),
        id,
      ),
    );
    const preview = [...l.preview.filter((t) => t !== replaced), id];
    return finish(l, { ...l, root, focused: target.id, files: { ...others, [id]: file }, preview });
  }

  const next = reserveTab(l, target.id);
  if (!next) return null;
  const id = freeFileId(next.files);
  const root = mapGroup(next.root, target.id, (g) => group(g.id, [...g.tabs, id], id));
  const preview = intent === "preview" ? [...next.preview, id] : next.preview;
  return finish(l, {
    ...next,
    root,
    focused: target.id,
    files: { ...next.files, [id]: file },
    preview,
  });
}

/** Makes preview tab `tab` a kept tab. `l` itself when it is not a preview. */
export function keepTab(l: PaneLayout, tab: string): PaneLayout {
  if (!l.preview.includes(tab)) return l;
  return finish(l, { ...l, preview: l.preview.filter((t) => t !== tab) });
}

/** Splits `tab` (an existing file tab) into a new adjacent group holding a copy of the same
 * file — an intentional second view, unlike `openFile`'s dedup. No-op if `tab` isn't a known file
 * tab, its file fails paneFormat's bounds, or no tab can make room within MAX_TABS or the
 * split would exceed MAX_PANES. */
export function splitFile(l: PaneLayout, tab: string, edge: Edge): PaneLayout {
  const file = l.files[tab];
  const anchorId = groupOf(l, tab)?.id;
  if (!file || !anchorId || !isValidWorkspaceId(file.workspaceId) || !isValidRef(file.ref))
    return l;
  const result = splitOffFile(l, anchorId, edge, file);
  if (!result) return l;
  return groups(result).length > MAX_PANES ? l : result;
}

/** Opens a tab for terminal `id`. A terminal this window already shows is not opened twice: its
 * tab becomes active in its own group and that group takes focus. Otherwise a new tab, the
 * smallest free `tN`, joins the focused group when that is a chat group, else `focusedChat`,
 * and becomes active there. Null when `id` is not a canonical lower-case UUID, no `tN` is free,
 * no chat group exists, or no tab can make room within MAX_TABS. */
export function openTerminal(l: PaneLayout, id: string): PaneLayout | null {
  if (!SERVER_ID.test(id)) return null;
  const known = terminalTabOf(l, id);
  const owner = known === undefined ? undefined : groupOf(l, known);
  if (known !== undefined && owner) {
    const root = mapGroup(l.root, owner.id, (g) => group(g.id, g.tabs, known));
    return finish(l, { ...l, root, focused: owner.id });
  }
  const focused = focusedGroup(l);
  const target =
    kindOf(focused) === "chat" ? focused : groups(l).find((g) => g.id === l.focusedChat);
  if (!target) return null;
  const next = reserveTab(l, target.id);
  if (!next) return null;
  const tab = freeTerminalTab(next);
  if (tab === null) return null;
  const root = mapGroup(next.root, target.id, (g) => group(g.id, [...g.tabs, tab], tab));
  return finish(l, {
    ...next,
    root,
    focused: target.id,
    terminals: { ...next.terminals, [tab]: id },
  });
}

/** Opens a tab for shared Bot thread `id`, as `openTerminal` opens one for a terminal: a thread
 * this window already shows gets its tab activated and its group focused; otherwise the smallest
 * free `bN` joins the focused group when that is a chat group, else `focusedChat`. The tab id is
 * the only thing the tree holds; `id` goes into `threads`. Null when `id` is not a canonical
 * lower-case UUID, no `bN` is free, no chat group exists, or no tab can make room within MAX_TABS. */
export function openThread(l: PaneLayout, id: string): PaneLayout | null {
  if (!SERVER_ID.test(id)) return null;
  const known = threadTabOf(l, id);
  const owner = known === undefined ? undefined : groupOf(l, known);
  if (known !== undefined && owner) {
    const root = mapGroup(l.root, owner.id, (g) => group(g.id, g.tabs, known));
    return finish(l, { ...l, root, focused: owner.id });
  }
  const focused = focusedGroup(l);
  const target =
    kindOf(focused) === "chat" ? focused : groups(l).find((g) => g.id === l.focusedChat);
  if (!target) return null;
  const next = reserveTab(l, target.id);
  if (!next) return null;
  const tab = freeThreadTab(next);
  if (tab === null) return null;
  const root = mapGroup(next.root, target.id, (g) => group(g.id, [...g.tabs, tab], tab));
  return finish(l, { ...next, root, focused: target.id, threads: { ...next.threads, [tab]: id } });
}

/** Points terminal tab `tab` at terminal `id`, keeping the tab id and its place. A no-op when
 * `tab` is not a terminal tab here, `id` is not a canonical UUID or another tab already shows
 * it. */
export function rebindTerminal(l: PaneLayout, tab: string, id: string): PaneLayout {
  if (terminalOf(l, tab) === undefined || !SERVER_ID.test(id)) return l;
  const holder = terminalTabOf(l, id);
  if (holder !== undefined && holder !== tab) return l;
  return finish(l, { ...l, terminals: { ...l.terminals, [tab]: id } });
}

export function pinTab(l: PaneLayout, tab: string, pinned: boolean): PaneLayout {
  const next = pinned ? [...new Set([...l.pinned, tab])] : l.pinned.filter((id) => id !== tab);
  return finish(l, { ...l, pinned: next });
}

function findSplit(node: PaneNode, id: string): PaneSplit | undefined {
  if (node.kind !== "split") return undefined;
  if (node.id === id) return node;
  for (const child of node.children) {
    const found = findSplit(child, id);
    if (found) return found;
  }
  return undefined;
}

export function resize(l: PaneLayout, splitId: string, sizes: readonly number[]): PaneLayout {
  const target = findSplit(l.root, splitId);
  if (!target) return l;
  if (sizes.length !== target.children.length) return l;
  if (sizes.some((s) => !Number.isFinite(s) || s <= 0)) return l;
  const root = replaceNode(l.root, splitId, split(target.id, target.dir, target.children, sizes));
  return finish(l, { ...l, root });
}

export function retainTabs(l: PaneLayout, keep: Iterable<string>): PaneLayout {
  const keepSet = new Set(keep);
  const prune = (node: PaneNode): PaneNode => {
    if (node.kind === "group") {
      const tabs = node.tabs.filter((t) => keepSet.has(t));
      const active =
        node.active !== null && tabs.includes(node.active)
          ? node.active
          : (tabs[tabs.length - 1] ?? null);
      return group(node.id, tabs, active);
    }
    return { ...node, children: node.children.map(prune) };
  };
  return finish(l, { ...l, root: prune(l.root) });
}

export function minSize(node: PaneNode): { width: number; height: number } {
  if (node.kind === "group") return kindOf(node) === "file" ? FILE_PANE_MIN : PANE_MIN;
  const sizes = node.children.map(minSize);
  return node.dir === "row"
    ? {
        width: sizes.reduce((sum, s) => sum + s.width, 0),
        height: Math.max(...sizes.map((s) => s.height)),
      }
    : {
        width: Math.max(...sizes.map((s) => s.width)),
        height: sizes.reduce((sum, s) => sum + s.height, 0),
      };
}
