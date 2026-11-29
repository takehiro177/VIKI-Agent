/**
 * At a glance: every chat with a process in this app, each in one column by what it needs from the
 * user, with one line VIKI derives from what the window already holds. Pure and React-free —
 * `components/Glance/Glance.tsx` renders what this module computes; App supplies the lookups (titles,
 * Bot and routine identity, folders, unread marks, open-request times) it already keeps.
 *
 * Who is on it: a session the server's live list names (or whose `session.started` came after
 * that list, `LiveReport.startedSince`) and whose view this window holds and has not closed. A
 * session another process holds (`others`) and that is not already on the glance shows in Idle,
 * marked live elsewhere, with no actions.
 *
 * Columns, the first rule that matches: Needs you (an open permission, plan or question card),
 * Working (the last turn is running), Failed (a start or crash error, or the last turn ended in
 * error), Done (the last turn succeeded and the chat is marked unread), else Idle.
 *
 * The line, the first source that has one: the waiting card (`approvalLine`'s words, a plan
 * approval, or the question itself), the running turn's newest tool as `toolLine` words it, else
 * Thinking or Writing, else the newest finished assistant text (`latestNote`). Flattened to one
 * line and cut at `LINE_CHARS`. Callers render it as a text node only.
 */
import { t, tf } from "../i18n/t";
import type { OtherSession } from "../protocol";
import { approvalLine, type RunRequests, toolLine } from "./runGroups";
import type { AppSnapshot } from "./store";
import { latestNote } from "./threadPosts";
import { type Card, presence, type SessionView, type ToolRowView, type Turn } from "./view";

export type GlanceColumn = "needs" | "working" | "failed" | "done" | "idle";

/** The columns in the order At a glance shows them. */
export const GLANCE_COLUMNS: readonly GlanceColumn[] = [
  "needs",
  "working",
  "failed",
  "done",
  "idle",
];

/** The longest line a card shows, in characters, the ellipsis included. */
export const LINE_CHARS = 120;

/** What a card belongs to: a Bot (its name, "" when not known yet), a routine, or a plain chat
 * (with its folder label when it has one). */
export type GlanceGroup =
  | { kind: "bot"; name: string }
  | { kind: "routine"; name: string }
  | { kind: "chat"; folder: string | null };

export interface GlanceCard {
  sessionId: string;
  title: string;
  group: GlanceGroup;
  column: GlanceColumn;
  /** When the card entered its state, as an ISO time; absent when the window cannot tell. */
  since?: string;
  line: string;
  /** Held by another process: shown, never acted on. */
  elsewhere: boolean;
  /** The last turn is running, so Stop has something to stop. */
  stoppable: boolean;
}

export type Glance = Readonly<Record<GlanceColumn, readonly GlanceCard[]>>;

export interface GlanceLookups {
  titleOf(sessionId: string): string;
  /** The Bot a session belongs to, or null for any other session. */
  botOf(sessionId: string): { name: string } | null;
  /** The name of the routine whose run this session is, or null. */
  routineOf(sessionId: string): string | null;
  folderOf?(sessionId: string): string | null;
  unreadOf(sessionId: string): boolean;
  /** Open requests' arrival times, for a Needs you card's `since`. */
  requests?: RunRequests;
}

export function glanceOf(snapshot: AppSnapshot, lookups: GlanceLookups): Glance {
  const glance: Record<GlanceColumn, GlanceCard[]> = {
    needs: [],
    working: [],
    failed: [],
    done: [],
    idle: [],
  };
  const ids = new Set([...(snapshot.live?.ids ?? []), ...(snapshot.live?.startedSince ?? [])]);
  const placed = new Set<string>();
  for (const id of ids) {
    const view = snapshot.sessions[id];
    if (!view || view.closed) continue;
    const card = cardOf(view, lookups);
    glance[card.column].push(card);
    placed.add(id);
  }
  for (const other of snapshot.others) {
    if (placed.has(other.session_id)) continue;
    glance.idle.push(elsewhereCard(other, lookups));
    placed.add(other.session_id);
  }
  for (const column of GLANCE_COLUMNS) glance[column].sort(byGroupThenTitle);
  return glance;
}

/** The rail's count: the cards that need the user (Needs you and Failed). */
export function glanceAttention(glance: Glance): number {
  return glance.needs.length + glance.failed.length;
}

export interface GlanceCardGroup {
  key: string;
  label: string;
  cards: GlanceCard[];
}

/** One column's cards in runs of the same group, in the column's order (Bots, routines, chats). */
export function glanceGroups(cards: readonly GlanceCard[]): GlanceCardGroup[] {
  const groups: GlanceCardGroup[] = [];
  for (const card of cards) {
    const key = groupKey(card.group);
    const last = groups.at(-1);
    if (last?.key === key) last.cards.push(card);
    else groups.push({ key, label: groupLabel(card.group), cards: [card] });
  }
  return groups;
}

export function groupLabel(group: GlanceGroup): string {
  if (group.kind === "bot")
    return group.name
      ? tf("glance.group.bot", { name: group.name })
      : t("glance.group.bot_unnamed");
  if (group.kind === "routine") return tf("glance.group.routine", { name: group.name });
  return group.folder
    ? tf("glance.group.chats_folder", { folder: group.folder })
    : t("glance.group.chats");
}

/** `text` on one line, whitespace runs collapsed, cut to `LINE_CHARS` with an ellipsis. Counts
 * code points, so a cut never splits a surrogate pair. */
export function cutLine(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(flat);
  return chars.length > LINE_CHARS ? `${chars.slice(0, LINE_CHARS - 1).join("")}…` : flat;
}

function cardOf(view: SessionView, lookups: GlanceLookups): GlanceCard {
  const id = view.sessionId;
  const column = columnOf(view, lookups.unreadOf(id));
  const since = sinceOf(view, column, lookups.requests);
  return {
    sessionId: id,
    title: lookups.titleOf(id),
    group: groupOf(id, lookups),
    column,
    ...(since ? { since } : {}),
    line: cutLine(lineOf(view)),
    elsewhere: false,
    stoppable: view.turns.at(-1)?.status === "running",
  };
}

function elsewhereCard(other: OtherSession, lookups: GlanceLookups): GlanceCard {
  return {
    sessionId: other.session_id,
    title: other.title || lookups.titleOf(other.session_id),
    group: groupOf(other.session_id, lookups),
    column: "idle",
    line: "",
    elsewhere: true,
    stoppable: false,
  };
}

function columnOf(view: SessionView, unread: boolean): GlanceColumn {
  if (view.cards.length > 0) return "needs";
  const last = view.turns.at(-1);
  if (last?.status === "running") return "working";
  if (view.error !== null || last?.status === "error") return "failed";
  if (last?.status === "success" && unread) return "done";
  return "idle";
}

/** A routine run is never a Bot-bound session, so a routine match wins over a Bot one. */
function groupOf(id: string, lookups: GlanceLookups): GlanceGroup {
  const routine = lookups.routineOf(id);
  if (routine !== null) return { kind: "routine", name: routine };
  const bot = lookups.botOf(id);
  if (bot) return { kind: "bot", name: bot.name };
  return { kind: "chat", folder: lookups.folderOf?.(id) || null };
}

function sinceOf(
  view: SessionView,
  column: GlanceColumn,
  requests: RunRequests | undefined,
): string | null {
  const last = view.turns.at(-1);
  if (column === "needs") {
    const known = requests?.get(view.sessionId);
    const times = view.cards
      .map((card) => known?.get(card.data.tool_use_id)?.raisedAt)
      .filter((at): at is number => at !== undefined);
    return times.length > 0 ? new Date(Math.min(...times)).toISOString() : null;
  }
  if (!last?.user || last.history) return null;
  if (column === "working") return last.user.at;
  // A start or crash error says nothing about when it came; a finished turn ended at its start
  // plus its reported duration.
  if (column === "failed" && last.status !== "error") return null;
  const started = Date.parse(last.user.at);
  if (!Number.isFinite(started) || last.durationMs <= 0) return null;
  return new Date(started + last.durationMs).toISOString();
}

function lineOf(view: SessionView): string {
  const first = view.cards.at(0);
  if (first) return cardLine(first, view.cards);
  const last = view.turns.at(-1);
  if (last?.status === "running") {
    const tool = runningTool(last);
    if (tool) return toolLine(tool);
    return presence(view) === "thinking" ? t("glance.line.thinking") : t("glance.line.writing");
  }
  for (let index = view.turns.length - 1; index >= 0; index--) {
    const turn = view.turns[index];
    const note = turn ? latestNote(turn) : null;
    if (note) return note;
  }
  return "";
}

function cardLine(first: Card, cards: readonly Card[]): string {
  if (first.kind === "question") {
    const question = first.data.questions.at(0);
    return question?.question || question?.header || t("glance.line.question");
  }
  if (first.data.kind === "plan") return t("glance.line.plan");
  return approvalLine(
    cards.flatMap((card) =>
      card.kind === "permission" && card.data.kind === "tool" ? [card.data] : [],
    ),
  );
}

/** The newest tool row of the turn's last block: a main-thread tool group, or a running
 * subagent's own newest tool. */
function runningTool(turn: Turn): ToolRowView | undefined {
  const block = turn.blocks.at(-1);
  if (block?.kind === "tools") return block.rows.at(-1);
  if (block?.kind === "routing" && block.status === "running") return block.tools.at(-1);
  return undefined;
}

const GROUP_RANK: Record<GlanceGroup["kind"], number> = { bot: 0, routine: 1, chat: 2 };

function groupKey(group: GlanceGroup): string {
  return group.kind === "chat" ? `chat:${group.folder ?? ""}` : `${group.kind}:${group.name}`;
}

function groupName(group: GlanceGroup): string {
  return group.kind === "chat" ? (group.folder ?? "") : group.name;
}

function byGroupThenTitle(a: GlanceCard, b: GlanceCard): number {
  return (
    GROUP_RANK[a.group.kind] - GROUP_RANK[b.group.kind] ||
    groupName(a.group).localeCompare(groupName(b.group)) ||
    a.title.localeCompare(b.title)
  );
}
