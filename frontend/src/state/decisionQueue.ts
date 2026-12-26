/**
 * The Decision page's Waiting for you tab, as data. First everything under Needs you: the live
 * list's own rows in its order, so the page's number is the window's one count. Then what VIKI
 * lists for when there is time: the launcher's items, less those that only repeat a row above.
 * Pure and React-free.
 *
 * A chat that asks is answered on the page, on the chat's own cards. Every other row is answered
 * where it lives (a stopped chat has no card, a thread is answered in its tab, an answer to a
 * card and its undo belong to Kanban), so it only says why it waits and opens that place.
 */
import type { DecisionCandidate, ItemEvidence, ItemView } from "../clients/decisionLoop/types";
import type { LiveNowRow } from "./liveNow";
import type { Card, SessionView } from "./view";

export type QueueKind =
  | "question"
  | "plan"
  | "permission"
  | "stopped"
  | "terminal"
  | "thread"
  | "card"
  | "proposal"
  | "routine";

export interface QueueRow {
  /** The live row's key. */
  key: string;
  kind: QueueKind;
  /** What it asks or says, on one line. */
  line: string;
  /** The chat's, card's, thread's or routine's name. */
  title: string;
  /** The Bot, the routine or the folder; "" for none. */
  caption: string;
  /** When it began to wait, as an ISO time. */
  since?: string;
  /** The chat answered on the page, and its open requests in order; absent for a row that is
   * answered in its own place. */
  asks?: { sessionId: string; requests: readonly string[] };
  /** Goes to where the row lives. */
  onOpen(): void;
}

type Sessions = Readonly<Record<string, SessionView | undefined>>;

/** The rows under Needs you, in the order given. */
export function queueRows(needing: readonly LiveNowRow[], sessions: Sessions): QueueRow[] {
  return needing.map((row) => {
    const cards =
      row.state === "needs" && row.sessionId ? (sessions[row.sessionId]?.cards ?? []) : [];
    const first = cards[0];
    return {
      key: row.key,
      kind: first ? askKind(first) : placeKind(row),
      line: row.line || row.title,
      title: row.title,
      caption: row.caption,
      ...(row.since ? { since: row.since } : {}),
      ...(first && row.sessionId
        ? { asks: { sessionId: row.sessionId, requests: cards.map(requestId) } }
        : {}),
      onOpen: () => row.onOpen(),
    };
  });
}

/** What tells one open request from the next, also the key its half-made answer is kept under. */
export function requestId(card: Card): string {
  return card.nativeRequest?.request_id ?? card.data.tool_use_id;
}

function askKind(card: Card): QueueKind {
  if (card.kind === "question") return "question";
  return card.data.kind === "plan" ? "plan" : "permission";
}

function placeKind(row: LiveNowRow): QueueKind {
  if (row.sessionId !== undefined) return "stopped";
  return row.kind === "chat" || row.kind === "bot" ? "stopped" : row.kind;
}

/** What Needs you already covers, by the ids the launcher's items name. */
export interface Covered {
  chats: ReadonlySet<string>;
  /** Kanban card refs, also of a card whose chat is the row. */
  cards: ReadonlySet<string>;
  /** Something above waits for an approval: a chat's request or a proposal. */
  approvals: boolean;
}

/** The launcher's item types that say no more than the row above for the same thing. */
const REPEATS: Partial<Record<DecisionCandidate, (item: ItemView, covered: Covered) => boolean>> = {
  approvals: (_item, covered) => covered.approvals,
  chat_waiting: (item, { chats }) => targets(item, "session_id").some((id) => chats.has(id)),
  seat_waiting: (item, { chats }) => targets(item, "session_id").some((id) => chats.has(id)),
  card_needs_you: (item, { cards }) => targets(item, "ref").some((ref) => cards.has(ref)),
};

function targets(item: ItemView, field: "session_id" | "ref"): string[] {
  return [...item.evidence, ...item.actions].flatMap((part) => part[field] ?? []);
}

/** What the launcher lists, less what a row above already says. */
export function queueIdeas(items: readonly ItemView[], covered: Covered): ItemView[] {
  return items.filter((item) => REPEATS[item.candidate]?.(item, covered) !== true);
}

/** The settled decisions named by the item that repeats this Kanban card's row, each a note the
 * item can open. */
export function decidedFor(
  row: QueueRow,
  items: readonly ItemView[],
): { item: ItemView; note: ItemEvidence }[] {
  return items
    .filter((item) => targets(item, "ref").some((ref) => row.key === `card:${ref}`))
    .flatMap((item) =>
      item.evidence
        .filter((evidence) => evidence.ref?.startsWith("decisions/"))
        .map((note) => ({ item, note })),
    );
}

/** The entry on screen and its place in the list. */
export interface ShownEntry {
  key: string;
  at: number;
}

/** The entry to show: the last one while it is listed, wherever it now stands, else the one that
 * took its place, so an answer opens the next. Null for an empty list. */
export function nextShown(keys: readonly string[], last: ShownEntry | null): ShownEntry | null {
  const kept = last ? keys.indexOf(last.key) : 0;
  const at = kept >= 0 ? kept : Math.min(last?.at ?? 0, keys.length - 1);
  const key = keys[at];
  return key === undefined ? null : { key, at };
}

/** The chat's newest finished reply text, whole; "" for a chat with none. */
export function lastMessage(view: SessionView): string {
  for (const turn of view.turns.toReversed()) {
    const block = turn.blocks.findLast(
      (candidate) => candidate.kind === "text" && candidate.done && candidate.text.trim() !== "",
    );
    if (block?.kind === "text") return block.text;
  }
  return "";
}
