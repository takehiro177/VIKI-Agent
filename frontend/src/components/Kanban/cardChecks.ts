/**
 * Decides, from a Kanban read, whether a reviewed card needs the window-side Checker launcher
 * (`CardCheckRunner.tsx`) to claim a check or a send-back fix, or just needs a note while it
 * waits. Pure and read-only: takes one snapshot of Bots and
 * cards, answers what to do; the caller claims the run and starts the thread.
 *
 * Each Bot's `card_runs` holds only that Bot's own newest run per card, so a card's history
 * across Bots is at most one entry per Bot per `ref`; the rules below read that shape directly
 * rather than through `kanbanCards.ts`'s `cardRuns()` (which collapses to the single newest view
 * across every Bot, losing the per-kind detail a check/fix decision needs).
 */
import type { BotCardRun, BotRow } from "../../clients/messaging/botsApi";
import { teamRoster } from "../Bots/team";
import { type CardBody, type CardRead, newestHandoff } from "./kanbanBody";
import { type CardRunView, type KanbanCard, wakeTarget } from "./kanbanCards";

/**
 * SHA-256 hex of `text`'s UTF-8 bytes: the review key, hashed from the
 * card's `handoffKeyText`. Same technique as `useCardAnswer.ts`'s `sha256Hex`.
 * Tests stub `crypto.subtle.digest` with `node:crypto` as a microtask (the WebCrypto timer
 * lesson: the real digest settles on its own native thread, outside vitest's fake timers).
 */
export async function reviewKey(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return [...digest].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export type CheckAction = {
  kind: "check" | "fix";
  ref: string;
  reviewKey: string;
  bot: BotRow;
};

/** One card's worth of a Kanban read: its model, its body (null unread), the listing's own
 * `modified` (seconds), and the review key already hashed from its `handoffKeyText` (null when
 * the Handoff section has no line or the hash isn't ready yet). */
export interface CardCheckEntry {
  card: KanbanCard;
  read: CardRead | null;
  modifiedS: number | undefined;
  key: string | null;
}

type CheckNote = "capped" | "missing" | "no_worker" | null;

export interface RunEntry {
  bot: BotRow;
  run: BotCardRun;
}

/** Every Bot's own run for `ref`, this workspace only (a Bot carries at most one per card, so
 * this is at most one entry per Bot). */
export function runsForRef(bots: readonly BotRow[], workspaceId: string, ref: string): RunEntry[] {
  const out: RunEntry[] = [];
  for (const bot of bots) {
    if (bot.workspace_id !== workspaceId) continue;
    for (const run of bot.card_runs ?? []) {
      if (run.ref === ref) out.push({ bot, run });
    }
  }
  return out;
}

/** W, the card's worker run: the newest entry by `started_at` that is not a thread run, leaving
 * out the Ops Bot's runs unless the card is owned by `ops` (card protocol "Stopped"). It lives here
 * because `kanbanCards.ts` importing this file would close a cycle through `wakeTarget`. */
export function workerRun(
  card: KanbanCard,
  entries: readonly RunEntry[],
  opsBotId: string | null,
): CardRunView | null {
  const ownsOps = card.owners.includes("ops");
  return newestOf(
    entries.filter(({ bot, run }) => run.kind !== "thread" && (ownsOps || bot.bot_id !== opsBotId)),
  );
}

/** The single newest entry by `started_at`, across every kind and Bot, or null when none. */
function newestOf(runs: readonly RunEntry[]): RunEntry | null {
  let newest: RunEntry | null = null;
  for (const entry of runs) {
    if (!newest || Date.parse(entry.run.started_at) > Date.parse(newest.run.started_at)) {
      newest = entry;
    }
  }
  return newest;
}

function botOf(target: ReturnType<typeof wakeTarget>): BotRow | null {
  return target !== null && "bot" in target ? target.bot : null;
}

interface Decision {
  action: CheckAction | null;
  note: CheckNote;
}

const NOTHING: Decision = { action: null, note: null };

/** A check's verdict counts only once the card changed at or after the check started: fail closed
 * otherwise, same as an unread body or a missing Verdict line. */
function countedVerdict(
  check: RunEntry,
  read: CardRead,
  modifiedS: number | undefined,
): CardBody["verdict"] {
  const counted =
    modifiedS !== undefined && modifiedS * 1000 >= Date.parse(check.run.started_at) - 999;
  return counted ? read.body.verdict : null;
}

/** The whole decision table for one card, over every Bot's `card_runs` for its ref. */
function decide(entry: CardCheckEntry, bots: readonly BotRow[], workspaceId: string): Decision {
  const { card, read, modifiedS, key } = entry;

  // Eligibility: a review card whose newest Handoff line is itself a review, from a seat that is
  // neither the owner (so Review as is never checks) nor the Checker (who adds no Handoff line).
  if (card.status !== "review" || read === null || key === null) return NOTHING;
  const handoff = newestHandoff(read.source);
  if (handoff?.status !== "review" || handoff.seat === "owner" || handoff.seat === "checker")
    return NOTHING;

  const runs = runsForRef(bots, workspaceId, card.ref);

  // Skip while a run is live, or while the newest run is a thread run the card is unchanged
  // since (a Bot thread's own card: the relay checks it, not this launcher).
  if (runs.some((r) => r.run.state === "live")) return NOTHING;
  const newest = newestOf(runs);
  if (newest && newest.run.kind === "thread") {
    const endedAt = newest.run.ended_at === null ? null : Date.parse(newest.run.ended_at);
    if (endedAt === null || modifiedS === undefined || modifiedS * 1000 <= endedAt) return NOTHING;
  }

  const checkEntry = runs.find((r) => r.run.kind === "check" && r.run.review_key === key) ?? null;
  if (!checkEntry) {
    // No check has this key yet. Check when the Check section is empty, or when the app has
    // already been checking this card (any check or fix entry at all, any key) — otherwise a
    // verdict written by someone else (a worker's subagent, or by hand) is kept.
    const anyCheckOrFix = runs.some((r) => r.run.kind === "check" || r.run.kind === "fix");
    if (read.body.verdict !== null && !anyCheckOrFix) return NOTHING;
    const checker = teamRoster(bots, workspaceId).seats.find((s) => s.seat.seat === "checker")?.bot;
    return checker
      ? { action: { kind: "check", ref: card.ref, reviewKey: key, bot: checker }, note: null }
      : NOTHING;
  }

  // A check already ran for this exact key (and, since no run is live, it has ended).
  const verdict = countedVerdict(checkEntry, read, modifiedS);
  if (verdict === null) return { action: null, note: "missing" };
  if (verdict === "PASS") return NOTHING;

  // FAIL: send back once per key, capped at two fixes per card, to a Bot if one can be found.
  const fixEntry = runs.find((r) => r.run.kind === "fix" && r.run.review_key === key);
  if (fixEntry) return NOTHING;
  if (checkEntry.run.fixes >= 2) return { action: null, note: "capped" };

  // An Ops hand-off is a repair, not the worker's: the fix goes to the card's owner Bot.
  const seatBot =
    handoff.seat === "ops"
      ? undefined
      : teamRoster(bots, workspaceId).seats.find((s) => s.seat.seat === handoff.seat)?.bot;
  const bot = seatBot ?? botOf(wakeTarget(card.owners, bots, workspaceId));
  if (!bot) return { action: null, note: "no_worker" };
  return { action: { kind: "fix", ref: card.ref, reviewKey: key, bot }, note: null };
}

/** Every check or fix the launcher should start right now, one per eligible card. */
export function checkActions({
  workspaceId,
  bots,
  cards,
}: {
  workspaceId: string;
  bots: readonly BotRow[];
  cards: readonly CardCheckEntry[];
}): CheckAction[] {
  const actions: CheckAction[] = [];
  for (const entry of cards) {
    const { action } = decide(entry, bots, workspaceId);
    if (action) actions.push(action);
  }
  return actions;
}

/** A card's own Check text alone cannot identify a Checker run for this handoff. */
function currentVerdict(
  entry: CardCheckEntry,
  bots: readonly BotRow[],
  workspaceId: string,
): CardBody["verdict"] {
  const { card, read, modifiedS, key } = entry;
  if (card.status !== "review" || read === null || key === null) return null;
  const runs = runsForRef(bots, workspaceId, card.ref);
  if (runs.some((r) => r.run.state === "live")) return null;
  const check = runs.find((r) => r.run.kind === "check" && r.run.review_key === key);
  return check ? countedVerdict(check, read, modifiedS) : null;
}

export function checkPassed(
  entry: CardCheckEntry,
  bots: readonly BotRow[],
  workspaceId: string,
): boolean {
  return currentVerdict(entry, bots, workspaceId) === "PASS";
}

/** "A publish is waiting": a review card whose Checker passed on its current key, with a copy
 * whose pull request is neither open nor merged. */
export function publishWaits(
  entry: CardCheckEntry,
  copy: { openPr: boolean; merged?: boolean } | null,
  bots: readonly BotRow[],
  workspaceId: string,
): boolean {
  return (
    copy !== null && !copy.openPr && copy.merged !== true && checkPassed(entry, bots, workspaceId)
  );
}

/** Why a review card with no live or pending action is still waiting, for Kanban's Needs you. */
export function checkNote(
  entry: CardCheckEntry,
  bots: readonly BotRow[],
  workspaceId: string,
): CheckNote {
  return decide(entry, bots, workspaceId).note;
}

/** A potential automatic action is only eligibility. A live run in needsYouSet is the evidence
 * that a Bot took it, so an eligible but unclaimed card keeps all its owner controls. */
export function reviewAssessment(
  entry: CardCheckEntry,
  bots: readonly BotRow[],
  workspaceId: string,
  stale = false,
) {
  if (stale || entry.card.status !== "review" || entry.read === null) return null;
  const { action, note } = decide(entry, bots, workspaceId);
  return {
    verdict: currentVerdict(entry, bots, workspaceId),
    eligible: action?.kind ?? null,
    note,
  };
}
