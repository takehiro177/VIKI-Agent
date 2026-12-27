/**
 * What waits for the user besides chats and terminals, as Live now rows: Bot threads, proposals,
 * Kanban cards and routines. With the chats and terminals App already lists, they make the one
 * list of what needs the user, and its length is the one count. Pure and React-free.
 *
 * One thing to go to is one row. A Kanban card whose chat needs the user is that chat's row, so
 * the card is left out while the chat is listed, whatever the card itself waits for; the same
 * holds for a routine and its run's chat.
 */

import { lastAttempts, type RoutineItem } from "../clients/automation/routinesApi";
import { t, tf } from "../i18n/t";
import { cutLine, type LiveNowRow } from "./liveNow";
import type { NeedRow, ProposalNeed } from "./needsYou";
import { reasonText, routineAttention, type SessionCards } from "./routines";

/** A Kanban card that needs the user, as `components/Kanban/cardNeeds.ts` reports it. */
export interface CardNeed {
  ref: string;
  title: string;
  why: "blocked" | "review" | "stopped" | "asking" | "start";
  /** What a blocked card asks, once the card has been read. */
  question?: string;
  /** The chat the card's newest run worked in. */
  sessionId?: string;
  /** When it began to wait, as an ISO time; absent when the vault cannot tell. */
  since?: string;
}

export interface WaitingSources {
  /** `needsYou`'s rows. */
  needs: readonly NeedRow[];
  cards: readonly CardNeed[];
  routines: readonly RoutineItem[];
  sessions: SessionCards;
  /** The chats already listed under Needs you. */
  listed: ReadonlySet<string>;
  /** When a thread last had a message, or null. */
  threadAt(threadId: string): string | null;
  /** Where a proposal comes from and what it is, in words. */
  proposalLine(item: ProposalNeed): string;
  open: {
    thread(threadId: string): void;
    proposal(item: ProposalNeed): void;
    card(ref: string): void;
    routine(routineId: string): void;
  };
}

export function waitingRows(sources: WaitingSources): LiveNowRow[] {
  return [
    ...sources.needs.flatMap((row) => needRow(row, sources)),
    ...sources.cards.flatMap((card) => cardRow(card, sources)),
    ...sources.routines.flatMap((item) => routineRow(item, sources)),
  ];
}

function rowOf(
  key: string,
  kind: LiveNowRow["kind"],
  title: string,
  line: string,
  since: string | null | undefined,
  onOpen: () => void,
): LiveNowRow {
  return {
    key,
    kind,
    state: "needs",
    title,
    caption: "",
    line: cutLine(line),
    ...(since ? { since } : {}),
    selected: false,
    onOpen,
  };
}

function needRow(row: NeedRow, { threadAt, proposalLine, open }: WaitingSources): LiveNowRow[] {
  if (row.kind === "thread") {
    const title = `# ${row.title.replace(/^#\s*/u, "") || t("bots.thread.untitled")}`;
    const line = tf(row.note, { bot: row.bot ?? "" });
    return [
      rowOf(row.key, "thread", title, line, threadAt(row.threadId), () =>
        open.thread(row.threadId),
      ),
    ];
  }
  const { item } = row;
  return [
    rowOf(row.key, "proposal", item.title, proposalLine(item), item.created_at, () =>
      open.proposal(item),
    ),
  ];
}

function cardRow(card: CardNeed, { listed, open }: WaitingSources): LiveNowRow[] {
  if (card.sessionId !== undefined && listed.has(card.sessionId)) return [];
  const line = card.question ?? t(`live_now.line.card.${card.why}`);
  return [
    rowOf(`card:${card.ref}`, "card", card.title, line, card.since, () => open.card(card.ref)),
  ];
}

function routineRow(item: RoutineItem, { sessions, listed, open }: WaitingSources): LiveNowRow[] {
  const attention = routineAttention(item, sessions);
  // A waiting run is its chat's row.
  if (attention === null || attention.kind === "waiting" || listed.has(attention.sessionId))
    return [];
  // It has waited since that run ended, which can be long after it started.
  const ended = lastAttempts(item).find((run) => run.session_id === attention.sessionId);
  const line =
    attention.kind === "expired"
      ? t("routines.attention.expired")
      : attention.reason === "needs_decision"
        ? t("routines.attention.needs_decision")
        : tf("routines.attention.blocked", { reason: reasonText(attention.reason) });
  return [
    rowOf(
      `routine:${item.routine_id}`,
      "routine",
      item.name,
      line,
      ended?.finished_at ?? item.last_attempt?.recorded_at,
      () => open.routine(item.routine_id),
    ),
  ];
}
