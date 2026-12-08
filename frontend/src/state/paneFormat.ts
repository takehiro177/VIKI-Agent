import type { PaneLayout, PaneNode, PaneSplit } from "./panes";
import {
  closeTab,
  groups,
  isTerminalTab,
  isThreadTab,
  MAX_PANES,
  MAX_TABS,
  normalize,
  tabKind,
} from "./panes";

/**
 * The wire form of a `PaneLayout`: a versioned JSON string, capped in size so a corrupt or
 * hand-edited setting can never balloon. Wire nodes spell their id as the `group`/`split` key
 * itself, so the key set alone proves which kind of node it is: `{ group, tabs, active }` or
 * `{ split, dir, sizes, children }`. `parseLayout` is fail-closed: any size, shape, count, or
 * cross-reference problem returns `null` instead of throwing, so a caller always has a clean
 * fallback. A successful parse is handed to `normalize` so it comes back canonical.
 *
 * v2 adds `files`, wire-compact as `{ "fN": [workspaceId, ref] }`; v1 (no `files` key) still
 * parses. `serializeLayout` only reaches for v2 when there's at least one file tab, so a
 * files-less layout keeps producing byte-identical v1 text. `focusedChat` is window-local
 * and never written; a parse derives it (see `panes.ts`'s `deriveFocusedChat`).
 *
 * v3 is v2 plus `terminals`, `{ "tN": terminalId }`, written only when a terminal tab exists, so
 * a terminal-free layout still writes v1 or v2. Only the window's own sessionStorage holds v3:
 * the `layout.panes` setting gets `serializeLayout(l, { terminals: false })`, which drops every
 * terminal tab and writes v1 or v2 (see `withoutTerminals`).
 *
 * v4 is v3 plus `threads`, `{ "bN": threadId }`, written only when a thread tab exists, so a
 * thread-free layout writes exactly what it wrote before v4. Unlike terminals, thread tabs are
 * part of the setting: with one open, both forms are v4, and the setting's form carries
 * `"terminals":{}`. A build older than v4 reads a v4 text as no layout at all.
 *
 * v5 has v4's keys and lifts the two rules v1 to v4 hold on tab kinds: a group may mix a chat tab
 * with a file, terminal or thread tab, and a layout may hold file groups alone. Each form is
 * written as v5 only when it breaks one of those rules (`olderBuildsRead`), so every layout that
 * keeps them writes the same bytes as before, and the storage form can be v5 while the setting's
 * form is not. A build older than v5 reads a v5 text as no layout at all and starts with a single
 * pane (`parseLayout`'s version gate, then `usePanes`'s fallback). A preview tab (see
 * `PaneLayout.preview`) is never written: `serializeLayout` closes each one first
 * (`withoutPreviews`), so opening or replacing one changes neither form.
 */

export const MAX_LAYOUT_CHARS = 8192;
/** The cap of v3 and v4. Such a text is its setting's form (within MAX_LAYOUT_CHARS, thread tabs
 * included) plus what terminals add, well under one more MAX_LAYOUT_CHARS: the map, at most
 * 16 × `"t16":"<36-char uuid>",` (45) + `,"terminals":{}` (15) = 735; 16 tab ids `"t16",` = 96; and the panes that hold only
 * terminals, at most 3 groups (`{"group":"g9","tabs":[],"active":"t16"},` ≈ 40 each) and 3
 * splits (`{"split":"s9","dir":"column","sizes":[…4 sizes],"children":[]},` ≈ 90 each) ≈ 390,
 * plus a few size digits: about 1,250 in all. */
export const MAX_V3_LAYOUT_CHARS = 2 * MAX_LAYOUT_CHARS;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const GROUP_ID = /^g[1-9]$/;
const SPLIT_ID = /^s[1-9]$/;
const FILE_ID = /^f([1-9]|[1-5][0-9]|6[0-4])$/;
const MAX_NODES = 7;
const WORKSPACE_ID_MAX_CHARS = 64;
const REF_MAX_CHARS = 1024;

/** True if `value` holds a C0 control character or DEL. Checked by code point (not a regex
 * literal) because a literal control character in a regex is itself flagged as suspicious. */
function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x20 || code === 0x7f) return true;
  }
  return false;
}

type WireNode =
  | { group: string; tabs: readonly string[]; active: string | null }
  | { split: string; dir: PaneSplit["dir"]; sizes: readonly number[]; children: WireNode[] };

type WireFiles = Record<string, readonly [string, string]>;

/** `dropped` tab ids are left out of every group's wire `tabs`, so the tree and `files` stay
 * cross-reference-consistent while `serializeLayout` is shrinking toward MAX_LAYOUT_CHARS. */
function toWire(node: PaneNode, dropped?: ReadonlySet<string>): WireNode {
  if (node.kind === "group") {
    const tabs = dropped && dropped.size > 0 ? node.tabs.filter((t) => !dropped.has(t)) : node.tabs;
    return { group: node.id, tabs, active: node.active };
  }
  return {
    split: node.id,
    dir: node.dir,
    sizes: node.sizes,
    children: node.children.map((child) => toWire(child, dropped)),
  };
}

/** `files`, minus `dropped`, as `{ "fN": [workspaceId, ref] }` ordered by ascending file
 * number — independent of `files`' own (insertion) key order, so the same set of files always
 * serializes to the same text. */
function toWireFiles(files: PaneLayout["files"], dropped: ReadonlySet<string>): WireFiles {
  const ids = Object.keys(files)
    .filter((id) => !dropped.has(id))
    .sort((a, b) => Number(a.slice(1)) - Number(b.slice(1)));
  const out: WireFiles = {};
  for (const id of ids) {
    const f = files[id];
    if (f) out[id] = [f.workspaceId, f.ref];
  }
  return out;
}

/** The wire `pinned` list: `l.pinned` minus `dropped`, so a dropped tab is never named there
 * (`parseLayout` rejects a pinned id that is not in the tree). */
function toWirePinned(l: PaneLayout, dropped: ReadonlySet<string>): readonly string[] {
  return dropped.size > 0 ? l.pinned.filter((t) => !dropped.has(t)) : l.pinned;
}

/** Inactive file tabs eligible for eviction, last group first (then each group's own tab
 * order): the drop order `serializeLayout` walks when the text is still too long. Unpinned tabs
 * only, or with `pinned` true only the pinned ones, which go after every other candidate. */
function droppableFileTabs(l: PaneLayout, pinned = false): string[] {
  const out: string[] = [];
  for (const g of [...groups(l)].reverse()) {
    for (const tab of g.tabs) {
      if (tab !== g.active && tab in l.files && l.pinned.includes(tab) === pinned) out.push(tab);
    }
  }
  return out;
}

/** Inactive thread tabs, in the order `droppableFileTabs` walks: dropped only after every
 * inactive file tab, since a thread tab costs far less than a file tab can. */
function droppableThreadTabs(l: PaneLayout): string[] {
  const out: string[] = [];
  for (const g of [...groups(l)].reverse()) {
    for (const tab of g.tabs) {
      if (tab !== g.active && Object.hasOwn(l.threads, tab)) out.push(tab);
    }
  }
  return out;
}

/** `terminals` as `{ "tN": terminalId }` or `threads` as `{ "bN": threadId }`, minus `dropped`,
 * ordered by ascending tab number for the same reason `toWireFiles` orders its keys. */
function toWireIds(
  table: Readonly<Record<string, string>>,
  dropped?: ReadonlySet<string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const tab of Object.keys(table).sort((a, b) => Number(a.slice(1)) - Number(b.slice(1))))
    if (!dropped?.has(tab)) out[tab] = table[tab] as string;
  return out;
}

/** `node` without its terminal tabs; a group whose active tab was a terminal gets no active tab. */
function stripTerminalTabs(node: PaneNode): PaneNode {
  if (node.kind === "split") return { ...node, children: node.children.map(stripTerminalTabs) };
  const active = node.active !== null && isTerminalTab(node.active) ? null : node.active;
  return { ...node, tabs: node.tabs.filter((t) => !isTerminalTab(t)), active };
}

/** `l` as the `layout.panes` setting stores it, for writing and comparing only: no terminal tab,
 * since a terminal does not outlive the app. Thread tabs and their `threads` entries stay. A group left empty goes the way `normalize` drops
 * any empty group. Which empty group survives (the chat anchor beside file groups, or the single
 * group when nothing is left) is picked by tree order, not by focus, so moving focus between
 * terminal-only panes leaves this form's shape alone; `focused` is then put back when its group
 * survives. `l` itself when it has no terminal, so a terminal-free layout serializes to the same
 * bytes either way. */
export function withoutTerminals(l: PaneLayout): PaneLayout {
  if (Object.keys(l.terminals).length === 0) return l;
  const first = groups(l)[0]?.id ?? l.focused;
  const stripped = normalize({
    ...l,
    root: stripTerminalTabs(l.root),
    terminals: {},
    focused: first,
    focusedChat: null,
  });
  return groups(stripped).some((g) => g.id === l.focused)
    ? { ...stripped, focused: l.focused }
    : stripped;
}

/** `l` with every preview tab closed (the active tab falls to its neighbour, as for any close):
 * what a saved form holds, since a preview never outlives its window. `l` itself when it has none,
 * so a layout without previews serializes to the same bytes it always did. A hand-built layout may
 * lack the field. */
export function withoutPreviews(l: PaneLayout): PaneLayout {
  return (l.preview ?? []).reduce((next, tab) => closeTab(next, tab), l);
}

/** Whether a build that reads only v1 to v4 would accept `l` as written: every group holds only
 * file tabs or none, and when a group holds only file tabs another group is empty or holds a
 * non-file tab (v1 to v4 want a chat group beside any file group). */
function olderBuildsRead(l: PaneLayout): boolean {
  let fileGroup = false;
  let otherGroup = false;
  for (const g of groups(l)) {
    const files = g.tabs.filter((tab) => tabKind(tab) === "file").length;
    if (files === 0) otherGroup = true;
    else if (files === g.tabs.length) fileGroup = true;
    else return false;
  }
  return otherGroup || !fileGroup;
}

export interface SerializeOptions {
  /** False writes the setting's form (see `withoutTerminals`). Default true: the full form. */
  terminals?: boolean;
}

/** The v1/v2 text of a terminal-free `l`, and the inactive file tabs dropped to bring it within
 * MAX_LAYOUT_CHARS, pinned ones last (none when it fits, or every candidate when even that does
 * not). A dropped tab leaves `pinned` too. */
function fitTerminalFree(l: PaneLayout): { text: string; dropped: ReadonlySet<string> } {
  const dropped = new Set<string>();
  if (Object.keys(l.files).length === 0) {
    const text = JSON.stringify({
      v: 1,
      focused: l.focused,
      pinned: l.pinned,
      root: toWire(l.root),
    });
    return { text, dropped };
  }
  const candidates = [...droppableFileTabs(l), ...droppableFileTabs(l, true)];
  for (;;) {
    const text = JSON.stringify({
      v: 2,
      focused: l.focused,
      pinned: toWirePinned(l, dropped),
      root: toWire(l.root, dropped),
      files: toWireFiles(l.files, dropped),
    });
    const next = candidates.find((tab) => !dropped.has(tab));
    if (text.length <= MAX_LAYOUT_CHARS || !next) return { text, dropped };
    dropped.add(next);
  }
}

/** The v4 setting's form of a terminal-free `l` that has a thread tab (or its v5 form, which has
 * the same keys), and the tabs dropped to bring it within MAX_LAYOUT_CHARS: inactive file tabs
 * first, then inactive thread tabs, then pinned inactive file tabs (none when it fits, or every
 * candidate when even that does not). A dropped tab leaves `pinned` too. */
function fitWithThreads(l: PaneLayout, v: 4 | 5): { text: string; dropped: ReadonlySet<string> } {
  const dropped = new Set<string>();
  const candidates = [
    ...droppableFileTabs(l),
    ...droppableThreadTabs(l),
    ...droppableFileTabs(l, true),
  ];
  for (;;) {
    const text = JSON.stringify({
      v,
      focused: l.focused,
      pinned: toWirePinned(l, dropped),
      root: toWire(l.root, dropped),
      files: toWireFiles(l.files, dropped),
      terminals: {},
      threads: toWireIds(l.threads, dropped),
    });
    const next = candidates.find((tab) => !dropped.has(tab));
    if (text.length <= MAX_LAYOUT_CHARS || !next) return { text, dropped };
    dropped.add(next);
  }
}

export function serializeLayout(l: PaneLayout, options: SerializeOptions = {}): string {
  const whole = withoutPreviews(l);
  const settingForm = withoutTerminals(whole);
  // Each form picks its version on its own; one that keeps v1 to v4's rules writes what it wrote
  // before v5. A thread tab makes both forms v4; without one, this writes exactly what v1 to v3 wrote.
  const settingV5 = !olderBuildsRead(settingForm);
  const setting =
    settingV5 || Object.keys(whole.threads).length > 0
      ? fitWithThreads(settingForm, settingV5 ? 5 : 4)
      : fitTerminalFree(settingForm);
  if (options.terminals === false) return setting.text;
  // The full form drops exactly the tabs the setting's form drops, so a reload restores the same
  // files the next save writes; MAX_V3_LAYOUT_CHARS leaves room for what terminals add.
  if (!olderBuildsRead(whole)) {
    return JSON.stringify({
      v: 5,
      focused: whole.focused,
      pinned: toWirePinned(whole, setting.dropped),
      root: toWire(whole.root, setting.dropped),
      files: toWireFiles(whole.files, setting.dropped),
      terminals: toWireIds(whole.terminals),
      threads: toWireIds(whole.threads, setting.dropped),
    });
  }
  if (Object.keys(whole.threads).length > 0) {
    return JSON.stringify({
      v: 4,
      focused: whole.focused,
      pinned: toWirePinned(whole, setting.dropped),
      root: toWire(whole.root, setting.dropped),
      files: toWireFiles(whole.files, setting.dropped),
      terminals: toWireIds(whole.terminals),
      threads: toWireIds(whole.threads, setting.dropped),
    });
  }
  if (Object.keys(whole.terminals).length === 0) return setting.text; // no terminal: the two forms are one
  return JSON.stringify({
    v: 3,
    focused: whole.focused,
    pinned: toWirePinned(whole, setting.dropped),
    root: toWire(whole.root, setting.dropped),
    files: toWireFiles(whole.files, setting.dropped),
    terminals: toWireIds(whole.terminals),
  });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (!isPlainObject(value) || Object.keys(value).length !== keys.length) return false;
  return keys.every((key) => key in value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item) => typeof item === "string");
}

function isSizes(value: unknown, length: number): value is number[] {
  return (
    Array.isArray(value) &&
    value.length === length &&
    value.every((s) => typeof s === "number" && Number.isFinite(s) && s > 0)
  );
}

export function isValidWorkspaceId(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= WORKSPACE_ID_MAX_CHARS &&
    !hasControlChar(value)
  );
}

export function isValidRef(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= REF_MAX_CHARS &&
    !hasControlChar(value) &&
    !value.startsWith("/") &&
    !value.startsWith("\\")
  );
}

/** Validates v2's wire `files`: every key a file tab id, every value a `[workspaceId, ref]`
 * pair within bounds. Null on any problem, same fail-closed contract as the rest of this
 * parser; cross-referencing those ids against the tree is `parseLayout`'s job below. */
function parseFiles(value: unknown): PaneLayout["files"] | null {
  if (!isPlainObject(value)) return null;
  const out: Record<string, { workspaceId: string; ref: string }> = {};
  for (const [id, entry] of Object.entries(value)) {
    if (!FILE_ID.test(id)) return null;
    if (!Array.isArray(entry) || entry.length !== 2) return null;
    const [workspaceId, ref] = entry;
    if (!isValidWorkspaceId(workspaceId) || !isValidRef(ref)) return null;
    out[id] = { workspaceId, ref };
  }
  return out;
}

/** Validates v3's wire `terminals` (`isTab` = `isTerminalTab`) or v4's `threads` (`isThreadTab`):
 * every key such a tab id, every value a canonical lower-case UUID, no id named twice. Null on
 * any problem; the tree cross-reference is `parseLayout`'s job below. */
function parseIds(
  value: unknown,
  isTab: (tab: string) => boolean,
): Readonly<Record<string, string>> | null {
  if (!isPlainObject(value)) return null;
  const out: Record<string, string> = {};
  const seen = new Set<string>();
  for (const [tab, id] of Object.entries(value)) {
    if (!isTab(tab) || typeof id !== "string" || !UUID.test(id) || seen.has(id)) return null;
    seen.add(id);
    out[tab] = id;
  }
  return out;
}

const WIRE_KEYS: Readonly<Record<1 | 2 | 3 | 4 | 5, readonly string[]>> = {
  1: ["v", "focused", "pinned", "root"],
  2: ["v", "focused", "pinned", "root", "files"],
  3: ["v", "focused", "pinned", "root", "files", "terminals"],
  4: ["v", "focused", "pinned", "root", "files", "terminals", "threads"],
  5: ["v", "focused", "pinned", "root", "files", "terminals", "threads"],
};

/** Parses and validates a serialized layout against the `v: 1` to `v: 5` schema: strict JSON,
 * exactly the expected keys at every level, ids and tabs in range and unique, sizes finite and
 * positive, and, for v1 to v4 only, groups homogeneous (a group's tabs are all chat or all file; a
 * terminal tab, v3 on, and a thread tab, v4 on, count as chat) and a chat group present whenever a
 * file group is (v5 lifts both). Always: no terminal or thread tab pinned, and every
 * cross-reference (`active`, `focused`, `pinned`, v2's `files`, v3's `terminals` and v4's
 * `threads`) resolving inside the tree. Anything else, including a parse error or an oversized
 * string (over MAX_LAYOUT_CHARS for v1 and v2, over MAX_V3_LAYOUT_CHARS for v3 to v5), returns
 * `null`. `focusedChat` is never read from the wire;
 * `normalize` derives it fresh (see `panes.ts`). */
export function parseLayout(text: unknown): PaneLayout | null {
  if (typeof text !== "string" || text.length > MAX_V3_LAYOUT_CHARS) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!isPlainObject(parsed)) return null;
  const wireVersion = parsed.v;
  if (
    wireVersion !== 1 &&
    wireVersion !== 2 &&
    wireVersion !== 3 &&
    wireVersion !== 4 &&
    wireVersion !== 5
  )
    return null;
  // Typed once so the nested `parseNode` below sees the narrowed union, not `unknown`.
  const v: 1 | 2 | 3 | 4 | 5 = wireVersion;
  if ((v === 1 || v === 2) && text.length > MAX_LAYOUT_CHARS) return null;
  if (!exactKeys(parsed, WIRE_KEYS[v])) return null;
  const { focused, pinned, root: rawRoot } = parsed;
  if (typeof focused !== "string" || !isStringArray(pinned)) return null;

  const seenIds = new Set<string>();
  const groupIds = new Set<string>();
  const tabs = new Set<string>();
  let nodeCount = 0;
  let sawFileGroup = false;
  let sawChatGroup = false;

  // A group may be empty anywhere in the tree, not just at the root: the chat anchor is an
  // empty non-root group living beside file groups. `normalize` (always run below) is the one
  // that then collapses any looser-than-canonical emptiness back down to at most one such group.
  function parseNode(value: unknown): PaneNode | null {
    nodeCount += 1;
    if (nodeCount > MAX_NODES || !isPlainObject(value)) return null;

    if ("group" in value) {
      if (!exactKeys(value, ["group", "tabs", "active"])) return null;
      const id = value.group;
      const groupTabs = value.tabs;
      const active = value.active;
      if (typeof id !== "string" || !GROUP_ID.test(id) || seenIds.has(id)) return null;
      if (!isStringArray(groupTabs)) return null;
      let fileGroup: boolean | null = null;
      for (const tab of groupTabs) {
        const fileLike = FILE_ID.test(tab);
        const terminalLike = v >= 3 && isTerminalTab(tab);
        const threadLike = v >= 4 && isThreadTab(tab);
        if ((!fileLike && !terminalLike && !threadLike && !UUID.test(tab)) || tabs.has(tab))
          return null;
        if (fileGroup === null) fileGroup = fileLike;
        else if (v < 5 && fileGroup !== fileLike) return null;
        tabs.add(tab);
      }
      if (fileGroup === true) sawFileGroup = true;
      else sawChatGroup = true;
      if (tabs.size > MAX_TABS || groupIds.size >= MAX_PANES) return null;
      if (active === null) {
        // no active tab: always valid
      } else if (typeof active !== "string" || !groupTabs.includes(active)) {
        return null;
      }
      seenIds.add(id);
      groupIds.add(id);
      return { kind: "group", id, tabs: groupTabs, active };
    }

    if ("split" in value) {
      if (!exactKeys(value, ["split", "dir", "sizes", "children"])) return null;
      const id = value.split;
      const dir = value.dir;
      const rawChildren = value.children;
      const sizes = value.sizes;
      if (typeof id !== "string" || !SPLIT_ID.test(id) || seenIds.has(id)) return null;
      if (dir !== "row" && dir !== "column") return null;
      if (!Array.isArray(rawChildren) || rawChildren.length < 2 || rawChildren.length > 4)
        return null;
      if (!isSizes(sizes, rawChildren.length)) return null;
      seenIds.add(id);
      const children: PaneNode[] = [];
      for (const child of rawChildren) {
        const parsedChild = parseNode(child);
        if (!parsedChild) return null;
        children.push(parsedChild);
      }
      return { kind: "split", id, dir, sizes, children };
    }

    return null;
  }

  const root = parseNode(rawRoot);
  if (!root) return null;
  // A layout with a file group must keep a chat group too, even an empty one, never file
  // groups alone. `normalize` below cannot invent a chat group that was never in the wire text,
  // so this is rejected here instead.
  if (v < 5 && sawFileGroup && !sawChatGroup) return null;
  if (new Set(pinned).size !== pinned.length || !pinned.every((tab) => tabs.has(tab))) return null;
  if (pinned.some((tab) => isTerminalTab(tab) || isThreadTab(tab))) return null;
  if (!groupIds.has(focused)) return null;

  const files = v === 1 ? {} : parseFiles(parsed.files);
  const terminals = v >= 3 ? parseIds(parsed.terminals, isTerminalTab) : {};
  const threads = v >= 4 ? parseIds(parsed.threads, isThreadTab) : {};
  if (!files || !terminals || !threads) return null;
  for (const tab of tabs) {
    if (FILE_ID.test(tab) && !(tab in files)) return null;
    if (isTerminalTab(tab) && !Object.hasOwn(terminals, tab)) return null;
    if (isThreadTab(tab) && !Object.hasOwn(threads, tab)) return null;
  }
  for (const id of [...Object.keys(files), ...Object.keys(terminals), ...Object.keys(threads)]) {
    if (!tabs.has(id)) return null;
  }

  return normalize({
    root,
    focused,
    pinned,
    files,
    terminals,
    threads,
    focusedChat: null,
    preview: [],
  });
}
