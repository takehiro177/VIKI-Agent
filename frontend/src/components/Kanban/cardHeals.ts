/**
 * Decides, from a Kanban read, which stopped cards the window-side heal runner may retry, which
 * troubled cards it may deliver to the Ops Bot, what each card's chip says and which stopped cards
 * leave Needs you while they heal. Pure and read-only: one `HealInput` (the lanes, the Bots list,
 * the held bodies, the hashes and keyed sessions derived so far, the clock and the runner's memory)
 * feeds every decider; the caller claims the run and starts the thread. The server's keys, caps,
 * gates and holds are what bind; this only keeps the window from asking for what it can already
 * see is refused.
 *
 * Keys (lowercase SHA-256 of a text, `cardChecks.reviewKey`): the start key hashes `healText`, the
 * retry key `retryText(healText)`, the Ops key `opsText(healText, trouble)`. Each key's keyed
 * session id (`cardStarts.keyedSession`) is in `sessions` under `attemptId(workspace, ref, key)`.
 * `healKeyTexts` lists the texts to hash and the sessions to derive for the input so far (a
 * trouble found once its first texts are hashed asks for its Ops text on the next pass).
 *
 * A card is stopped by `kanbanCards.cardStopped` over W (`cardChecks.workerRun`). It is in scope
 * when its vault is on (a plain card, `autoVault`) or its project is on (a code card, `autoIds`);
 * nothing below acts on a card out of scope, and a card whose body is not read is left alone (its
 * key text would change when the body arrives).
 *
 * The retry, for a stopped card with no trouble: not due until
 * `RETRY_WAIT_S` after W ended (`nextAtMs` is the earliest such time), then one `RetryAction` for
 * W's Bot under the retry key, at most the room left under `MAX_AUTO_CARDS`. A retry whose key
 * session is W's own, or the runner saw used, refused or fail, or whose W Bot is archived, or that
 * the server started (`memory.started`, when it was asked) before W ended, is used: the card is
 * `stalled`. `starts` (the sum of every Bot's `starts` for the card) at `MAX_CARD_STARTS`, or a
 * `spent` answer in memory, makes it `spent`.
 *
 * A run its owner stopped stays in Needs you, checked before any retry: a card whose ended W its owner stopped (`run.stopped`, or W's session in
 * `memory.stopped`), whatever `cardStopped` says, has no trouble, retry, chip or `away`: it stays in
 * Needs you. A stopped card stays in `HealView.stopped`.
 *
 * `cardTrouble`, first match: `unread`, `no_bot` (a todo card whose owner tags name a seat and no
 * Bot holds one; a card with no owner tag or only `owner/owner` has none), `waits_dead`, `spent`,
 * `seat_locked`, `stalled`, `check_capped`, `check_missing`.
 *
 * `opsActions` delivers a troubled card to the Ops Bot when every gate holds: G1 Ops is seated and
 * the card is not `owner/ops`; G2 the card is in scope; G3 Ops has no live task run; G4 Ops has
 * fewer than `MAX_OPS_RUNS_DAY` task runs started in the last 24 hours (a pre-filter); G5 the card's
 * newest Handoff seat is not `ops`; G6 Ops's newest run on the card did not end at or after the
 * card's last change; G7 there is room under `MAX_AUTO_CARDS`; G8 the attempt is not in the memory.
 * One card at a time, the oldest change first.
 *
 * `healChip`, in priority order: `ops_live` (Ops's live task run is on the card), `ops_failed` (a
 * trouble, and G5 or G6 fails because Ops already ran, or the runner saw its delivery refused or
 * fail), `retry_soon` (a stopped card whose retry is still ahead). `healView` is the `StopRule` the
 * three Needs you counts share, with the chips: `away` holds the stopped cards in scope whose retry
 * is pending, or that Ops can take (G1 and G4 hold and no `ops_failed`). An `ops_failed` chip also
 * shows when the runner saw an Ops answer used. A kind in `HealInput.held` (the server answered
 * held for this read) takes the cards waiting on it out of `away` and, for a retry, off the
 * `retry_soon` chip, so they stay in Needs you until the hold clears.
 */
import type { BotRow } from "../../clients/messaging/botsApi";
import { seatOf, teamRoster } from "../Bots/team";
import { checkNote, type RunEntry, workerEntries, workerRun } from "./cardChecks";
import {
  attemptId,
  liveAutoCards,
  MAX_AUTO_CARDS,
  stateText,
  waitContext,
  waitState,
} from "./cardStarts";
import {
  type CardRead,
  handOffSeat,
  handoffKeyText,
  hasReplanned,
  newestHandoff,
  predicateText,
} from "./kanbanBody";
import {
  type CardRunView,
  cardStopped,
  type KanbanCard,
  type KanbanLane,
  type KanbanListing,
  type StopRule,
  wakeTarget,
} from "./kanbanCards";
import { forChief, type Trouble } from "./kanbanMessage";
import type { ArchivedCard } from "./useKanbanRead";
import type { SessionFor } from "./useStartKeys";

export const RETRY_WAIT_S = 60; // card_line.RETRY_WAIT_S (pinned by tests/test_card_heal_names.py)
export const MAX_OPS_RUNS_DAY = 6; // card_line.MAX_OPS_RUNS_DAY
export const MAX_CARD_STARTS = 8; // card_line.MAX_CARD_STARTS
export const SEAT_LOCK_S = 120;

const OPS_DAY_MS = 86_400_000;

/** The troubles, in the card protocol's order: the first that matches wins. */
export const TROUBLES: readonly Trouble[] = [
  "unread",
  "no_bot",
  "waits_dead",
  "spent",
  "seat_locked",
  "stalled",
  "check_capped",
  "check_missing",
  "question",
  "unproven",
  "no_predicate",
];

export type HealChip = "ops_live" | "ops_failed" | "chief_live" | "chief_failed" | "retry_soon";

/** What a heal attempt is: a card's retry, or its delivery to Ops. */
export type HealKind = "retry" | "ops";

/** One attempt: a card's retry or Ops delivery under one key. */
export function healAttemptId(
  workspaceId: string,
  ref: string,
  kind: HealKind,
  key: string,
): string {
  return JSON.stringify([workspaceId, ref, kind, key]);
}

/** The memory id of a card an `auto_budget` answer called spent. */
export function spentId(workspaceId: string, ref: string): string {
  return JSON.stringify([workspaceId, ref]);
}

/** What the runner remembers for the window's life, by `healAttemptId` (`spent` by `spentId`). */
export interface HealMemory {
  /** Attempts asked of the server and not answered busy: not asked again. */
  tried: ReadonlySet<string>;
  /** Retry attempts the server answered used: the card's retry is used. */
  used: ReadonlySet<string>;
  /** Attempts answered refused or failed: a retry counts as used, an Ops delivery is `ops_failed`. */
  dead: ReadonlySet<string>;
  /** Cards the server's start budget answered spent. */
  spent: ReadonlySet<string>;
  /** Sessions of runs an attempt's answer called stopped by their owner. */
  stopped?: ReadonlySet<string> | undefined;
  /** Attempts whose last answer said the Bot's profile can't start a chat: the card is not away. */
  unready?: ReadonlySet<string> | undefined;
  /** Attempts the server answered started, with when (epoch ms) they were asked. */
  started?: ReadonlyMap<string, number> | undefined;
}

/** The text a card's keys hash: its state text, or `unread` and its modified seconds without a body. */
export function healText(
  card: KanbanCard,
  read: CardRead | null | undefined,
  modifiedS: number | undefined,
): string {
  return read ? stateText(card, read.source) : `unread\n${modifiedS ?? ""}`;
}

/** The text the retry key hashes. */
export function retryText(text: string): string {
  return `${text}\nretry`;
}

/** The text the Ops key hashes for `trouble`. */
export function opsText(text: string, trouble: Trouble): string {
  if (forChief(trouble)) return `chief/${trouble}`;
  return `${text}\nops/${trouble}`;
}

export interface HealInput {
  workspaceId: string;
  bots: readonly BotRow[];
  /** Registered projects of the same Bots list read, project slug to workspace id. */
  projects: ReadonlyMap<string, string>;
  lanes: readonly KanbanLane[];
  listing: KanbanListing;
  /** The held card bodies by ref. */
  bodies: ReadonlyMap<string, CardRead>;
  /** Archived cards some body waits on, by name. */
  archive: ReadonlyMap<string, ArchivedCard>;
  /** SHA-256 hex of each text hashed so far. */
  hashes: ReadonlyMap<string, string>;
  /** The keyed session of each `attemptId(workspace, ref, key)` derived so far. */
  sessions: ReadonlyMap<string, string>;
  /** Workspace ids of the projects switched to Bots work on their own. */
  autoIds: ReadonlySet<string>;
  /** Whether this vault is switched to Bots work on their own (plain cards). */
  autoVault?: boolean | undefined;
  /** A refused first start waits for the owner, including before a retry or an Ops delivery. */
  awaitingStart?: ReadonlySet<string> | undefined;
  nowMs: number;
  memory?: HealMemory | undefined;
  /** Attempt ids to pass over before the caps (busy on this read), so they hold no slot. */
  skip?: ReadonlySet<string> | undefined;
  /** The kinds the server answered held on this read: a card waiting on one is not away. */
  held?: ReadonlySet<HealKind> | undefined;
}

export interface RetryAction {
  ref: string;
  card: KanbanCard;
  /** W's Bot. */
  bot: BotRow;
  /** The retry key. */
  key: string;
  /** The keyed session of the retry key. */
  sessionId: string;
}

export interface OpsAction {
  ref: string;
  card: KanbanCard;
  /** The Ops Bot. */
  bot: BotRow;
  trouble: Trouble;
  /** The Ops key of `trouble`. */
  key: string;
  /** The keyed session of the Ops key. */
  sessionId: string;
}

/** What to do now, and when (epoch ms) the answer next changes by itself; null when it does not. */
export interface HealActions<T> {
  actions: T[];
  nextAtMs: number | null;
}

export type HealView = StopRule & {
  workspaceId: string;
  chips: ReadonlyMap<string, HealChip>;
};

interface Gates {
  seat: boolean;
  idle: boolean;
  day: boolean;
  handoff: boolean;
  fresh: boolean;
  room: boolean;
  untried: boolean;
}

interface CardHeal {
  card: KanbanCard;
  read: CardRead | undefined;
  text: string;
  w: CardRunView | null;
  inScope: boolean;
  stopped: boolean;
  /** W was stopped by the owner, so the card waits in Needs you. */
  ownerStopped: boolean;
  trouble: Trouble | null;
  /** When a `seat_locked` card not yet unchanged for `SEAT_LOCK_S` turns into one. */
  wakeMs: number | null;
  retryKey: string | null;
  retrySession: string | null;
  opsKey: string | null;
  opsSession: string | null;
  recipient: BotRow | null;
  opsId: string | null;
  gates: Gates;
  chip: HealChip | null;
  away: boolean;
}

interface Analysis {
  cards: CardHeal[];
  byRef: Map<string, CardHeal>;
  /** How many more cards may start by themselves. */
  room: number;
  modified: ReadonlyMap<string, number>;
}

const analyses = new WeakMap<HealInput, Analysis>();

function inScope(card: KanbanCard, input: HealInput): boolean {
  if (card.severalProjects) return false;
  if (card.project === undefined)
    return input.autoVault === true && !input.awaitingStart?.has(card.ref);
  const project = input.projects.get(card.project);
  return project !== undefined && input.autoIds.has(project);
}

const botGone = (bot: BotRow): boolean => bot.profile === null || bot.profile.archived;

function endedMs(view: CardRunView): number {
  return view.run.ended_at === null ? Number.POSITIVE_INFINITY : Date.parse(view.run.ended_at);
}

function newest(entries: readonly RunEntry[]): RunEntry | null {
  let found: RunEntry | null = null;
  for (const entry of entries) {
    if (!found || Date.parse(entry.run.started_at) > Date.parse(found.run.started_at))
      found = entry;
  }
  return found;
}

/** `seat_locked`: a handed todo code card whose newest task run is another Bot's than its owner's.
 * It counts once the card is unchanged for `SEAT_LOCK_S`; before that `wakeMs` says when. */
function seatLock(
  h: Pick<CardHeal, "card" | "read" | "w">,
  entries: readonly RunEntry[],
  modifiedS: number | undefined,
  opsBotId: string | null,
  input: HealInput,
): { locked: boolean; wakeMs: number | null } {
  const { card, read } = h;
  const none = { locked: false, wakeMs: null };
  if (card.status !== "todo" || card.project === undefined || read === undefined) return none;
  if (handOffSeat(read.source) === null || modifiedS === undefined) return none;
  if (entries.some(({ run }) => run.state === "live")) return none;
  const owner = wakeTarget(card.owners, input.bots, input.workspaceId);
  if (owner === null || !("bot" in owner)) return none;
  const task = workerRun(
    card,
    entries.filter(({ run }) => run.kind === "task"),
    opsBotId,
  );
  if (task === null || task.bot.bot_id === owner.bot.bot_id) return none;
  const wakeMs = (modifiedS + SEAT_LOCK_S) * 1000;
  // A file stamped before the clock was set back is no fresh change.
  return Math.abs(input.nowMs - modifiedS * 1000) >= SEAT_LOCK_S * 1000
    ? { locked: true, wakeMs: null }
    : { locked: false, wakeMs };
}

function analyse(input: HealInput): Analysis {
  const cached = analyses.get(input);
  if (cached) return cached;
  const { workspaceId, bots, hashes, sessions, memory } = input;
  const roster = teamRoster(bots, workspaceId);
  const opsBot = roster.seats.find((seat) => seat.seat.seat === "ops")?.bot ?? null;
  const chief = roster.seats.find((seat) => seat.seat.seat === "chief")?.bot ?? null;
  const opsBotId = opsBot?.bot_id ?? null;
  const room = MAX_AUTO_CARDS - liveAutoCards(bots, workspaceId, undefined);
  const wait = waitContext(input);
  const cards: CardHeal[] = [];
  for (const card of input.lanes.flatMap((lane) => lane.cards)) {
    const { ref } = card;
    const read = input.bodies.get(ref);
    const modifiedS = input.listing.modified.get(ref);
    const entries = workerEntries(bots, workspaceId, ref);
    const w = workerRun(card, entries, opsBotId);
    const text = healText(card, read, modifiedS);
    const sessionOf = (keyText: string): string | null => {
      const key = hashes.get(keyText);
      return key === undefined ? null : (sessions.get(attemptId(workspaceId, ref, key)) ?? null);
    };
    const retryKey = hashes.get(retryText(text)) ?? null;
    const retrySession = sessionOf(retryText(text));
    const stopped = cardStopped(
      card,
      w,
      entries.some(({ run }) => run.state === "live"),
      modifiedS,
      read,
      { start: sessionOf(text), retry: retrySession },
    );
    const ownerStopped =
      w !== null &&
      w.run.state === "ended" &&
      (w.run.stopped === true ||
        (w.run.session_id !== undefined && memory?.stopped?.has(w.run.session_id) === true));
    const scoped = inScope(card, input);
    // A card with no body (and not an unreadable one) keeps no key text yet: it is left alone.
    const known = read !== undefined || card.unread !== null;
    const retryId = retryKey === null ? null : healAttemptId(workspaceId, ref, "retry", retryKey);
    const retryUsed =
      stopped &&
      w !== null &&
      (botGone(w.bot) ||
        w.run.auto_kind === "retry" ||
        (retrySession !== null && w.run.session_id === retrySession) ||
        (retryId !== null &&
          (memory?.used.has(retryId) === true ||
            memory?.dead.has(retryId) === true ||
            endedMs(w) >= (memory?.started?.get(retryId) ?? Number.POSITIVE_INFINITY))));
    const starts = entries.reduce((sum, { run }) => sum + (run.starts ?? 0), 0);
    const lock = seatLock({ card, read, w }, entries, modifiedS, opsBotId, input);

    let trouble: Trouble | null = null;
    if (known && !ownerStopped) {
      if (card.unread?.code === "unsupported" || card.unread?.code === "truncated") {
        trouble = "unread";
      } else if (
        card.status === "blocked" &&
        read &&
        newestHandoff(read.source)?.seat !== "owner"
      ) {
        trouble = "question";
      } else if (card.status === "todo" && read && predicateText(read.source) === null) {
        trouble = "no_predicate";
      } else if (card.status === "todo" && card.owners.some(isSeat) && !hasBot(card, input)) {
        trouble = "no_bot";
      } else if (
        card.status === "todo" &&
        read !== undefined &&
        waitState(read.source, wait).state === "dead"
      ) {
        trouble = "waits_dead";
      } else if (
        stopped &&
        (starts >= MAX_CARD_STARTS || memory?.spent.has(spentId(workspaceId, ref)) === true)
      ) {
        trouble = "spent";
      } else if (lock.locked) {
        trouble = "seat_locked";
      } else if (retryUsed) {
        trouble = "stalled";
      } else if (card.status === "review" && read !== undefined) {
        const key = hashes.get(handoffKeyText(read.source) ?? "") ?? null;
        const note = checkNote({ card, read, modifiedS, key }, bots, workspaceId);
        if (note === "capped") {
          trouble = entries.some(({ run }) => run.kind === "check" && run.verdict === "NOT PROVEN")
            ? "unproven"
            : "check_capped";
        } else if (note === "missing") trouble = "check_missing";
      }
    }

    const opsKeyText = trouble === null ? null : opsText(text, trouble);
    const opsKey = opsKeyText === null ? null : (hashes.get(opsKeyText) ?? null);
    const opsId = opsKey === null ? null : healAttemptId(workspaceId, ref, "ops", opsKey);
    const chiefDelivery = trouble !== null && forChief(trouble);
    const recipient = chiefDelivery ? chief : opsBot;
    const seat = chiefDelivery ? "chief" : "ops";
    const recipientRuns = recipient?.kanban_runs ?? recipient?.card_runs ?? [];
    const busy = recipientRuns.some((run) => run.kind === "task" && run.state === "live");
    const today = recipientRuns.filter(
      (run) => run.kind === "task" && Date.parse(run.started_at) >= input.nowMs - OPS_DAY_MS,
    ).length;
    const lastOps = newest(
      entries.filter(
        ({ bot, run }) =>
          recipient !== null && bot.bot_id === recipient.bot_id && run.kind !== "thread",
      ),
    );
    const opsLive = lastOps?.run.kind === "task" && lastOps.run.state === "live";
    const ranSince =
      lastOps !== null &&
      lastOps.run.state === "ended" &&
      lastOps.run.ended_at !== null &&
      ((chiefDelivery &&
        lastOps.run.session_id !== undefined &&
        lastOps.run.session_id === sessionOf(opsKeyText ?? "")) ||
        modifiedS === undefined ||
        Date.parse(lastOps.run.ended_at) >= modifiedS * 1000);
    const handoffOk =
      read === undefined ||
      (newestHandoff(read.source)?.seat !== seat &&
        !(trouble === "unproven" && hasReplanned(read.source)));
    const gates: Gates = {
      seat: recipient !== null && !botGone(recipient) && !card.owners.includes(seat),
      idle: !busy && !entries.some(({ run }) => run.state === "live"),
      day: today < MAX_OPS_RUNS_DAY,
      handoff: handoffOk,
      fresh: !ranSince,
      room: room > 0,
      untried:
        opsId === null ||
        !(
          memory?.tried.has(opsId) === true ||
          memory?.used.has(opsId) === true ||
          memory?.dead.has(opsId) === true
        ),
    };
    const opsFailed =
      trouble !== null &&
      (!handoffOk ||
        ranSince ||
        (opsId !== null && (memory?.dead.has(opsId) === true || memory?.used.has(opsId) === true)));
    const unready = (id: string | null): boolean =>
      id !== null && memory?.unready?.has(id) === true;
    const waitsRetry =
      stopped && trouble === null && input.held?.has("retry") !== true && !unready(retryId);
    let chip: HealChip | null = null;
    if (scoped && known && !ownerStopped) {
      if (opsLive) chip = chiefDelivery ? "chief_live" : "ops_live";
      else if (opsFailed) chip = chiefDelivery ? "chief_failed" : "ops_failed";
      else if (waitsRetry) chip = "retry_soon";
    }
    const away =
      scoped &&
      known &&
      stopped &&
      !ownerStopped &&
      (trouble === null
        ? waitsRetry
        : gates.seat &&
          gates.day &&
          !opsFailed &&
          input.held?.has("ops") !== true &&
          !unready(opsId));
    cards.push({
      card,
      read,
      text,
      w,
      inScope: scoped,
      stopped,
      ownerStopped,
      trouble,
      wakeMs: lock.wakeMs,
      retryKey,
      retrySession,
      opsKey,
      recipient,
      opsSession: opsKeyText === null ? null : sessionOf(opsKeyText),
      opsId,
      gates,
      chip,
      away,
    });
  }
  const analysis: Analysis = {
    cards,
    byRef: new Map(cards.map((h) => [h.card.ref, h])),
    room,
    modified: input.listing.modified,
  };
  analyses.set(input, analysis);
  return analysis;
}

const isSeat = (owner: string): boolean => seatOf(owner) !== null;

function hasBot(card: KanbanCard, input: HealInput): boolean {
  const owner = wakeTarget(card.owners, input.bots, input.workspaceId);
  return owner !== null && "bot" in owner;
}

function oldestFirst<T extends { ref: string }>(found: T[], a: Analysis): T[] {
  return found.sort((x, y) => {
    const tx = a.modified.get(x.ref);
    const ty = a.modified.get(y.ref);
    if (tx === undefined) return ty === undefined ? 0 : 1;
    if (ty === undefined) return -1;
    return tx - ty;
  });
}

function earliest(times: readonly number[]): number | null {
  return times.length === 0 ? null : Math.min(...times);
}

/** The texts to hash and the keyed sessions to derive for `input` so far: each todo or working card
 * with a worker run gets its retry text (and its state text when it carries the hand-off marker),
 * each review card its Handoff text (the review key), each troubled card its Ops text. */
export function healKeyTexts(input: HealInput): { texts: Set<string>; sessionFor: SessionFor[] } {
  const texts = new Set<string>();
  const sessionFor: SessionFor[] = [];
  const ask = (ref: string, text: string): void => {
    texts.add(text);
    sessionFor.push({ ref, text });
  };
  for (const h of analyse(input).cards) {
    const { card, read } = h;
    if (card.status === "review" && read !== undefined) {
      const text = handoffKeyText(read.source);
      if (text !== null) texts.add(text);
    }
    if ((card.status === "todo" || card.status === "working") && read !== undefined && h.w) {
      if (handOffSeat(read.source) !== null) ask(card.ref, h.text);
      ask(card.ref, retryText(h.text));
    }
    if (h.trouble !== null) ask(card.ref, opsText(h.text, h.trouble));
  }
  return { texts, sessionFor };
}

/** The retries to start now, oldest change first, and when the next one falls due. */
export function retryActions(input: HealInput): HealActions<RetryAction> {
  const a = analyse(input);
  const found: RetryAction[] = [];
  const due: number[] = [];
  for (const h of a.cards) {
    const { card, w } = h;
    if (!h.inScope || !h.stopped || h.ownerStopped || h.trouble !== null || w === null) continue;
    if (card.unread !== null || h.read === undefined) continue;
    const waitMs = RETRY_WAIT_S * 1000;
    // An end far ahead was stamped before the computer's clock was set back: it has waited.
    if (Math.abs(input.nowMs - endedMs(w)) < waitMs) {
      due.push(endedMs(w) + waitMs);
      continue;
    }
    if (h.retryKey === null || h.retrySession === null) continue;
    const id = healAttemptId(input.workspaceId, card.ref, "retry", h.retryKey);
    if (input.memory?.tried.has(id) === true || input.skip?.has(id) === true) continue;
    found.push({
      ref: card.ref,
      card,
      bot: w.bot,
      key: h.retryKey,
      sessionId: h.retrySession,
    });
  }
  return {
    actions: oldestFirst(found, a).slice(0, Math.max(a.room, 0)),
    nextAtMs: earliest(due),
  };
}

/** The delivery to Ops to start now (one card at a time, the oldest change first), and when a
 * `seat_locked` card next turns troubled. */
export function opsActions(input: HealInput): HealActions<OpsAction> {
  const a = analyse(input);
  const found: OpsAction[] = [];
  const wakes: number[] = [];
  for (const h of a.cards) {
    if (h.inScope && h.wakeMs !== null) wakes.push(h.wakeMs);
    const { trouble, opsKey, opsSession, opsId, gates, recipient } = h;
    if (!h.inScope || recipient === null || trouble === null) continue;
    if (opsKey === null || opsSession === null || opsId === null) continue;
    if (!Object.values(gates).every(Boolean) || input.skip?.has(opsId) === true) continue;
    found.push({
      ref: h.card.ref,
      card: h.card,
      bot: recipient,
      trouble,
      key: opsKey,
      sessionId: opsSession,
    });
  }
  return { actions: oldestFirst(found, a).slice(0, 1), nextAtMs: earliest(wakes) };
}

/** The trouble `card` has, or null. */
export function cardTrouble(input: HealInput, card: KanbanCard): Trouble | null {
  return analyse(input).byRef.get(card.ref)?.trouble ?? null;
}

/** The chip `card` shows, or null. */
export function healChip(input: HealInput, card: KanbanCard): HealChip | null {
  return analyse(input).byRef.get(card.ref)?.chip ?? null;
}

/** W's session of a card, when W has ended: what an `owner_stopped` answer is remembered under. */
export function workerSession(input: HealInput, ref: string): string | null {
  const w = analyse(input).byRef.get(ref)?.w;
  return w?.run.state === "ended" ? (w.run.session_id ?? null) : null;
}

/** The stop rule and chips of the heal runner's view; null when no vault and no project is on. */
export function healView(input: HealInput): HealView | null {
  if (input.autoIds.size === 0 && input.autoVault !== true) return null;
  const stopped = new Set<string>();
  const away = new Set<string>();
  const chips = new Map<string, HealChip>();
  for (const h of analyse(input).cards) {
    if (h.stopped) stopped.add(h.card.ref);
    if (h.away) away.add(h.card.ref);
    if (h.chip !== null) chips.set(h.card.ref, h.chip);
  }
  return { workspaceId: input.workspaceId, stopped, away, chips };
}
