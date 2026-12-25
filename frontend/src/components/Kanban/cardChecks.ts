/**
 * Decides, from a Kanban read, whether a reviewed card needs the window-side Verifier launcher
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
import {
  type CardBody,
  type CardRead,
  handoffKeyText,
  matchesProof,
  newestHandoff,
  predicateText,
  proofContext,
} from "./kanbanBody";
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

export async function withProofKeys(read: CardRead): Promise<CardRead> {
  const predicate = predicateText(read.source);
  if (predicate === null) return read;
  const handoff = handoffKeyText(read.source);
  const newest = newestHandoff(read.source);
  const previous =
    newest?.status === "done" && newest.seat !== "verifier"
      ? handoffKeyText(read.source, true)
      : null;
  const context = proofContext(read.source, read.projectTags);
  return {
    ...read,
    proofKey: await reviewKey(predicate),
    checkContext: await reviewKey(context.text),
    ...(context.completion !== undefined ? { completion: context.completion } : {}),
    ...(handoff ? { reviewKey: await reviewKey(handoff) } : {}),
    ...(previous ? { priorReviewKey: await reviewKey(previous) } : {}),
  };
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
    for (const run of bot.kanban_runs ?? bot.card_runs ?? []) {
      if (run.ref === ref) out.push({ bot, run });
    }
  }
  return out;
}

/** Keep the worker visible through an Ops/Chief delivery without making
 * an earlier check count as the latest proof. */
export function workerEntries(
  bots: readonly BotRow[],
  workspaceId: string,
  ref: string,
): RunEntry[] {
  const entries = runsForRef(bots, workspaceId, ref);
  for (const bot of bots) {
    if (bot.workspace_id !== workspaceId) continue;
    const worker = bot.kanban_workers?.find((run) => run.ref === ref);
    if (worker) entries.push({ bot, run: worker });
  }
  return entries;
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
    entries.filter(
      ({ bot, run }) =>
        run.kind !== "thread" &&
        run.auto_kind !== "chief" &&
        run.auto_kind !== "ops" &&
        (ownsOps || bot.bot_id !== opsBotId),
    ),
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
  run: BotCardRun,
  read: CardRead,
  modifiedS: number | undefined,
): CardBody["verdict"] {
  const counted = modifiedS !== undefined && modifiedS * 1000 >= Date.parse(run.started_at) - 999;
  if (run.stopped || run.state !== "ended") return null;
  if (run.verdict === "NOT PROVEN") return run.verdict;
  if (run.verdict === "PROVEN") {
    return matchesProof(read, run) ? run.verdict : null;
  }
  // Old checks carry no server proof. Keep their manual controls only.
  return counted && !run.proof_key && (read.body.verdict === "PASS" || read.body.verdict === "FAIL")
    ? read.body.verdict
    : null;
}

/** The whole decision table for one card, over every Bot's `card_runs` for its ref. */
function decide(entry: CardCheckEntry, bots: readonly BotRow[], workspaceId: string): Decision {
  const { card, read, modifiedS, key } = entry;

  // Eligibility: a review card whose newest Handoff line is itself a review, from a seat that is
  // neither the owner (so Review as is never checks) nor the Verifier (who adds no Handoff line).
  if (card.status !== "review" || read === null || key === null) return NOTHING;
  const handoff = newestHandoff(read.source);
  if (handoff?.status !== "review" || handoff.seat === "owner" || handoff.seat === "verifier")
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

  const checkEntry = newestOf(
    runs.filter((r) => r.run.kind === "check" && r.run.review_key === key),
  );
  if (!checkEntry) {
    // No check has this key yet. Check when the Check section is empty, or when the app has
    // already been checking this card (any check or fix entry at all, any key) — otherwise a
    // pre-existing verdict (a worker's subagent, or a card reviewed before this slice) is kept.
    const anyCheckOrFix = runs.some((r) => r.run.kind === "check" || r.run.kind === "fix");
    if (
      (read.body.verdict === "PASS" || read.body.verdict === "FAIL") &&
      !anyCheckOrFix &&
      !runs.some(({ run }) => run.proof_key)
    )
      return NOTHING;
    const verifier = teamRoster(bots, workspaceId).seats.find(
      (s) => s.seat.seat === "verifier",
    )?.bot;
    return verifier?.profile && !verifier.profile.archived
      ? { action: { kind: "check", ref: card.ref, reviewKey: key, bot: verifier }, note: null }
      : NOTHING;
  }

  // A check already ran for this exact key (and, since no run is live, it has ended).
  const verdict = countedVerdict(checkEntry.run, read, modifiedS);
  if (verdict === null) return { action: null, note: "missing" };
  if (verdict === "PASS" || verdict === "PROVEN") return NOTHING;

  // Send back once per key, capped at two fixes per card, to a Bot if one can be found.
  const fixEntry = runs.find((r) => r.run.kind === "fix" && r.run.review_key === key);
  if (fixEntry) return NOTHING;
  if (checkEntry.run.fixes >= 2) return { action: null, note: "capped" };

  // An Ops hand-off is a repair, not the worker's: the fix goes to the card's owner Bot.
  const seatBot =
    handoff.seat === "ops" || handoff.seat === "chief"
      ? undefined
      : teamRoster(bots, workspaceId).seats.find((s) => s.seat.seat === handoff.seat)?.bot;
  const managers = teamRoster(bots, workspaceId).seats.filter(
    ({ seat }) => seat.seat === "chief" || seat.seat === "ops" || seat.seat === "verifier",
  );
  const author = newestOf(
    runs.filter(
      ({ bot, run }) =>
        (run.kind === "task" || run.kind === "fix") &&
        !managers.some((seat) => seat.bot?.bot_id === bot.bot_id),
    ),
  )?.bot;
  const bot = author ?? seatBot ?? botOf(wakeTarget(card.owners, bots, workspaceId));
  if (!bot || bot.bot_id === checkEntry.bot.bot_id || !bot.profile || bot.profile.archived)
    return { action: null, note: "no_worker" };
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

/** A card's own Check text alone cannot identify a Verifier run for this handoff. */
export function currentCheck(
  entry: CardCheckEntry,
  bots: readonly BotRow[],
  workspaceId: string,
): BotCardRun | null {
  const { card, read, key } = entry;
  if ((card.status !== "review" && card.status !== "done") || read === null || key === null)
    return null;
  const runs = runsForRef(bots, workspaceId, card.ref);
  if (runs.some((r) => r.run.state === "live")) return null;
  const check = newestOf(runs);
  if (check?.run.kind !== "check") return null;
  // The author closes a merged card from the main chat. Match exactly the
  // previous handoff only when the latest check records that merge.
  const closedAfterMerge =
    card.status === "done" &&
    check.run.landing === "merged" &&
    !!read.priorReviewKey &&
    check.run.review_key === read.priorReviewKey;
  if (!closedAfterMerge && check.run.review_key !== key) return null;
  if (!check.run.verdict && !check.run.proof_key) return check.run;
  const verifier = teamRoster(bots, workspaceId).seats.find((s) => s.seat.seat === "verifier")?.bot;
  if (!verifier?.profile || verifier.profile.archived || verifier.bot_id !== check.bot.bot_id)
    return null;
  if (check.run.state !== "ended" || check.run.stopped) return null;
  if (check.run.verdict === "PROVEN" && !matchesProof(read, check.run)) return null;
  return check.run;
}

function currentVerdict(
  entry: CardCheckEntry,
  bots: readonly BotRow[],
  workspaceId: string,
): CardBody["verdict"] {
  const check = currentCheck(entry, bots, workspaceId);
  return check && entry.read ? countedVerdict(check, entry.read, entry.modifiedS) : null;
}

export function requiresProof(
  card: KanbanCard,
  bots: readonly BotRow[],
  workspaceId: string,
): boolean {
  return workerEntries(bots, workspaceId, card.ref).some(({ run }) => run.proof_key || run.verdict);
}

export function isProven(
  entry: CardCheckEntry,
  bots: readonly BotRow[],
  workspaceId: string,
): boolean {
  return currentVerdict(entry, bots, workspaceId) === "PROVEN";
}

/** A proven card whose draft pull request the owner published: they merge it on GitHub, then close
 * the card with Approve. The server lands no such card. */
export function publishedByOwner(
  entry: CardCheckEntry,
  bots: readonly BotRow[],
  workspaceId: string,
): boolean {
  return (
    entry.card.status === "review" &&
    isProven(entry, bots, workspaceId) &&
    currentCheck(entry, bots, workspaceId)?.landing === "published"
  );
}

/** The server has begun to land the commit and settles it itself (`card_landing.LANDING`). */
export const LANDING_IN_FLIGHT: ReadonlySet<string> = new Set([
  "checking",
  "creating",
  "waiting",
  "merging",
  "queued",
  "postcheck",
  "trunk_red",
  "reverting",
]);

export type OwnerCloses = "published" | "merged" | "no_verifier";

/** Why a review card is the owner's to close with Approve although it needs proof: its merge is done
 * and the server will not close it, the owner published its draft, or no Verifier is seated to check
 * it. Null while a run is live or the server is landing it. It is never proof of anything. */
export function ownerCloses(
  entry: CardCheckEntry,
  bots: readonly BotRow[],
  workspaceId: string,
): OwnerCloses | null {
  if (entry.card.status !== "review") return null;
  const runs = runsForRef(bots, workspaceId, entry.card.ref);
  if (runs.some(({ run }) => run.state === "live")) return null;
  const newest = newestOf(runs)?.run;
  const landing = newest?.kind === "check" ? newest.landing : undefined;
  // An answer without `closing` has no live run left to close the card.
  if (landing === "merged") return newest?.closing === true ? null : "merged";
  if (landing !== undefined && LANDING_IN_FLIGHT.has(landing)) return null;
  if (publishedByOwner(entry, bots, workspaceId)) return "published";
  const verifier = teamRoster(bots, workspaceId).seats.find((s) => s.seat.seat === "verifier")?.bot;
  return verifier?.profile && !verifier.profile.archived ? null : "no_verifier";
}

/** The review cards of `cards` that are the owner's to close, so `needsYouSet` never holds them. */
export function ownerClosedRefs(
  cards: readonly KanbanCard[],
  bodies: ReadonlyMap<string, CardRead>,
  modified: ReadonlyMap<string, number>,
  bots: readonly BotRow[],
  workspaceId: string,
): ReadonlySet<string> {
  const refs = new Set<string>();
  for (const card of cards) {
    const read = bodies.get(card.ref) ?? null;
    const entry = {
      card,
      read,
      modifiedS: modified.get(card.ref),
      key: read?.reviewKey ?? null,
    };
    if (ownerCloses(entry, bots, workspaceId) !== null) refs.add(card.ref);
  }
  return refs;
}

/** A code dependency becomes available only once the merged base has passed proof. */
export function satisfiesWait(
  entry: CardCheckEntry,
  bots: readonly BotRow[],
  workspaceId: string,
): boolean {
  const check = currentCheck(entry, bots, workspaceId);
  return !!check && check.verdict === "PROVEN" && (!check.head_oid || check.landing === "merged");
}

/** The manual Publish button belongs to legacy cards only. */
export function checkPassed(
  entry: CardCheckEntry,
  bots: readonly BotRow[],
  workspaceId: string,
): boolean {
  return entry.card.status === "review" && currentVerdict(entry, bots, workspaceId) === "PASS";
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
