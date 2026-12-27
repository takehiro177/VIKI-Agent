import type { BotCardRun, BotRow } from "../../clients/messaging/botsApi";
import { folderListing } from "../../state/folderListing";
import { metadataRef, type VaultMetadataItem } from "../../state/vaultApi";
import { fallbackTitle } from "../../state/vaultOverviewStats";
import { botName, teamRoster } from "../Bots/team";
import { type CardRead, handOffSeat, matchesProof, waitsLine } from "./kanbanBody";

export const KANBAN_FOLDER = "kanban";
export const KANBAN_BATCH = 32;
export const KANBAN_READ_CAP = 128;
export const KANBAN_BODY_CAP = 48;
export const LANDING_WAIT_MS = 24 * 60 * 60 * 1000;

export const STALE_WORKING_DAYS = 1; // contracts.CARD_STALE_WORKING (pinned by tests/test_kanban_names.py)
export const STALE_TODO_DAYS = 3; // contracts.CARD_STALE_TODO

export interface KanbanListing {
  refs: string[];
  modified: ReadonlyMap<string, number>;
  partial: boolean;
  reasons: string[];
  omitted: number;
}

export function kanbanListing(body: Record<string, unknown>): KanbanListing {
  const {
    entries,
    partial,
    partial_reasons: reasons,
    omitted,
  } = folderListing(body, KANBAN_FOLDER, true);
  const refs: string[] = [];
  const modified = new Map<string, number>();
  for (const entry of entries) {
    const { ref, modified: time } = entry;
    if (typeof ref !== "string") throw new Error("invalid_response");
    if (time !== undefined) {
      if (typeof time !== "number" || !Number.isFinite(time)) throw new Error("invalid_response");
      modified.set(ref, time);
    }
    refs.push(ref);
  }
  return { refs, modified, partial, reasons: reasons as string[], omitted };
}

export function kanbanReadRefs(refs: readonly string[]): string[] {
  return refs.filter(metadataRef).slice(0, KANBAN_READ_CAP);
}

export type KanbanLaneId =
  | "todo"
  | "working"
  | "blocked"
  | "review"
  | "done"
  | "cancelled"
  | "other"
  | "unread";
export type UnreadCode =
  | "unsupported"
  | "truncated"
  | "changed"
  | "unreadable"
  | "stopped"
  | "retry"
  | "name"
  | "cap";
export interface KanbanCard {
  ref: string;
  title: string;
  owners: string[];
  /** The slug of the card's one `project/<slug>` tag; absent with none or with several. */
  project?: string;
  /** True when the card has several different `project/` tags, so `project` is absent. */
  severalProjects?: true;
  status: string | null;
  ageDays: number | null;
  stale: boolean;
  unread: { code: UnreadCode; reason: string | null } | null;
}
export interface KanbanLane {
  id: KanbanLaneId;
  cards: KanbanCard[];
}

const STATUS_LANES = new Map<string | null, KanbanLaneId>(
  (["todo", "working", "blocked", "review", "done", "cancelled"] as const).map((id) => [id, id]),
);
const DAY_MS = 86_400_000;
const STALE_AFTER_MS: Record<string, number> = {
  working: STALE_WORKING_DAYS * DAY_MS,
  todo: STALE_TODO_DAYS * DAY_MS,
};

function localDay(ms: number): number {
  const d = new Date(ms);
  return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / DAY_MS;
}

function owners(tags: readonly string[]): string[] {
  return tags
    .filter((tag) => tag.startsWith("owner/") && tag.length > 6)
    .map((t) => (t === "owner/checker" ? "verifier" : t.slice(6)));
}

function projectOf(tags: readonly string[]): Pick<KanbanCard, "project" | "severalProjects"> {
  const slugs = new Set(
    tags.filter((tag) => tag.startsWith("project/") && tag.length > 8).map((t) => t.slice(8)),
  );
  const [only] = slugs;
  if (slugs.size > 1) return { severalProjects: true };
  return only === undefined ? {} : { project: only };
}

function unreadOf(
  ref: string,
  item: VaultMetadataItem | undefined,
  readRefs: readonly string[],
): { code: UnreadCode; reason: string | null } {
  const front = item?.display_metadata?.frontmatter_state;
  if (front === "unsupported") return { code: "unsupported", reason: null };
  if (front === "truncated") return { code: "truncated", reason: null };
  if (item?.state === "changed") return { code: "changed", reason: null };
  if (item?.state === "unreadable") return { code: "unreadable", reason: item.reason };
  if (item?.state === "unknown") return { code: "stopped", reason: item.reason };
  if (item) return { code: "retry", reason: null };
  if (!metadataRef(ref)) return { code: "name", reason: null };
  if (!readRefs.includes(ref)) return { code: "cap", reason: null };
  return { code: "retry", reason: null };
}

export function kanbanLanes(
  listing: KanbanListing,
  items: ReadonlyMap<string, VaultMetadataItem>,
  nowMs: number,
): KanbanLane[] {
  const readRefs = kanbanReadRefs(listing.refs);
  const cards = new Map<KanbanLaneId, KanbanCard[]>();
  for (const ref of listing.refs) {
    const item = items.get(ref);
    const meta = item?.display_metadata ?? null;
    const readable =
      meta && (meta.frontmatter_state === "ready" || meta.frontmatter_state === "absent");
    const status = readable ? meta.status : null;
    const time = listing.modified.get(ref);
    const card: KanbanCard = {
      ref,
      title: meta?.display_title ?? fallbackTitle(ref),
      owners: readable ? owners(meta.tags ?? []) : [],
      ...(readable ? projectOf(meta.tags ?? []) : {}),
      status,
      ageDays: time === undefined ? null : Math.max(0, localDay(nowMs) - localDay(time * 1000)),
      stale:
        time !== undefined &&
        status !== null &&
        Object.hasOwn(STALE_AFTER_MS, status) &&
        nowMs - time * 1000 >= (STALE_AFTER_MS[status] ?? Number.POSITIVE_INFINITY),
      unread: readable ? null : unreadOf(ref, item, readRefs),
    };
    const id: KanbanLaneId = !readable ? "unread" : (STATUS_LANES.get(status) ?? "other");
    const lane = cards.get(id);
    if (lane) lane.push(card);
    else cards.set(id, [card]);
  }
  const ids: KanbanLaneId[] = [
    "todo",
    "working",
    "blocked",
    "review",
    "done",
    "cancelled",
    "other",
    "unread",
  ];
  return ids
    .filter(
      (id) =>
        (id !== "cancelled" && id !== "other" && id !== "unread") ||
        (cards.get(id)?.length ?? 0) > 0,
    )
    .map((id) => ({ id, cards: cards.get(id) ?? [] }));
}

/** Blocked and review cards, oldest change first; a card with no modified time sorts last. */
export function kanbanNeedsYou(lanes: readonly KanbanLane[], listing: KanbanListing): KanbanCard[] {
  const cards = lanes
    .filter((lane) => lane.id === "blocked" || lane.id === "review")
    .flatMap((lane) => lane.cards);
  return [...cards].sort((a, b) => {
    const ta = listing.modified.get(a.ref);
    const tb = listing.modified.get(b.ref);
    if (ta === undefined) return tb === undefined ? 0 : 1;
    if (tb === undefined) return -1;
    return ta - tb;
  });
}

/** Keep ordinary reads bounded. Always include reviews in Kanban and completed proofs,
 * even beyond the activity budget, without exceeding the Kanban limit. */
export function kanbanBodyRefs(lanes: readonly KanbanLane[], listing: KanbanListing): string[] {
  const laneCards = (id: KanbanLaneId) => lanes.find((lane) => lane.id === id)?.cards ?? [];
  const cards = [
    ...kanbanNeedsYou(lanes, listing),
    ...laneCards("working"),
    ...laneCards("todo"),
    ...laneCards("done"),
  ];
  return cards
    .filter(
      (card, i) =>
        i < KANBAN_BODY_CAP ||
        card.status === "review" ||
        card.status === "done" ||
        card.status === "blocked",
    )
    .slice(0, KANBAN_READ_CAP)
    .map((card) => card.ref);
}

export function kanbanAttention(
  listing: KanbanListing,
  lanes: readonly KanbanLane[],
): { review: number; blocked: number } | null {
  const count = (id: KanbanLaneId) => lanes.find((l) => l.id === id)?.cards.length ?? 0;
  if (
    listing.partial ||
    listing.omitted !== 0 ||
    listing.refs.length > KANBAN_READ_CAP ||
    count("unread") > 0
  )
    return null;
  return { review: count("review"), blocked: count("blocked") };
}

export interface CardRunView {
  bot: BotRow;
  run: BotCardRun;
}

/** This workspace's Bots' run per card ref: the live one, else the newest by `started_at`. An older
 * chat can pick its run up again, and a card has one live run at most. A Bot in another workspace,
 * or with no `card_runs` at all (an older server's row, or a Bot with none yet), contributes
 * nothing. */
export function cardRuns(bots: readonly BotRow[], workspaceId: string): Map<string, CardRunView> {
  const runs = new Map<string, CardRunView>();
  for (const bot of bots) {
    if (bot.workspace_id !== workspaceId) continue;
    for (const run of bot.kanban_runs ?? bot.card_runs ?? []) {
      const current = runs.get(run.ref);
      const live = Number(run.state === "live") - Number(current?.run.state === "live");
      const newer = !current || Date.parse(run.started_at) > Date.parse(current.run.started_at);
      if (live > 0 || (live === 0 && newer)) {
        runs.set(run.ref, { bot, run });
      }
    }
  }
  return runs;
}

/** True when `view`'s run ended while its card was still todo or working, and the listing's own
 * read of the card (`modifiedS`, seconds) is no newer than that end — so the read that found
 * "todo"/"working" is not stale against the run's own end, and the Bot really did stop before
 * moving the card on. A card with no known modified time (`modifiedS === undefined`) never
 * qualifies: there is nothing to show it wasn't touched after the run ended. A todo card whose
 * `read` carries a hand-off marker or a `waits:` line is passed on or waiting, not stopped. */
export function runStopped(
  card: KanbanCard,
  view: CardRunView,
  modifiedS: number | undefined,
  read?: CardRead | null,
): boolean {
  const { run } = view;
  if (
    card.status === "todo" &&
    read &&
    (handOffSeat(read.source) !== null ||
      ((waits) => waits.names.length > 0 || waits.unreadable)(waitsLine(read.source)))
  ) {
    return false;
  }
  return (
    run.state === "ended" &&
    run.ended_at !== null &&
    (card.status === "todo" || card.status === "working") &&
    modifiedS !== undefined &&
    modifiedS <= Date.parse(run.ended_at) / 1000
  );
}

function endedAtMs(view: CardRunView | undefined): number {
  return view?.run.ended_at ? Date.parse(view.run.ended_at) : Number.POSITIVE_INFINITY;
}

/** The keyed session ids (`cardStarts.keyedSession`) of a card's current start key and retry key;
 * null while a key is not hashed yet. */
export interface StartKeys {
  start: string | null;
  retry: string | null;
}

/** Whether a card is stopped: no run on it is live, and its worker run has ended. `w` is the card's worker run
 * (`cardChecks.workerRun`), `live` says some run on the card is live, `keys` the start and retry
 * keyed sessions (null while unknown, which counts as stopped). A todo card with a hand-off marker
 * is stopped only when `w` ran under one of the keys; otherwise `cardStarts` starts it. A todo card with a
 * `waits:` line is never stopped: a retry is a start, and starts need their waits met. */
export function cardStopped(
  card: KanbanCard,
  w: CardRunView | null,
  live: boolean,
  modifiedS: number | undefined,
  read: CardRead | null | undefined,
  keys: StartKeys | null,
): boolean {
  if (live || w === null || w.run.state !== "ended" || w.run.ended_at === null) return false;
  if (card.status !== "todo" && card.status !== "working") return false;
  if (modifiedS === undefined || modifiedS > Date.parse(w.run.ended_at) / 1000) return false;
  if (card.status === "working") return true;
  if (read) {
    const waits = waitsLine(read.source);
    if (waits.names.length > 0 || waits.unreadable) return false;
  }
  if (!read || handOffSeat(read.source) === null) return true;
  if (keys === null || keys.start === null || keys.retry === null) return true;
  const session = w.run.session_id;
  return session !== undefined && (session === keys.start || session === keys.retry);
}

/** Which todo and working cards the heal view calls stopped (`stopped`), and which of those are
 * `away`: waiting on a retry or Ops, so out of Needs you. */
export interface StopRule {
  stopped: ReadonlySet<string>;
  away: ReadonlySet<string>;
}

/** Stopped cards (todo/working lanes only), oldest `ended_at` first. With `rule`: those in
 * `rule.stopped`, not in `rule.away`, whose newest run in `runs` is not live. Without it:
 * `runStopped` each against its newest run in `runs`. */
export function kanbanStopped(
  lanes: readonly KanbanLane[],
  listing: KanbanListing,
  runs: ReadonlyMap<string, CardRunView>,
  bodies?: ReadonlyMap<string, CardRead>,
  rule?: StopRule,
): KanbanCard[] {
  const laneCards = (id: KanbanLaneId) => lanes.find((lane) => lane.id === id)?.cards ?? [];
  const stopped: { card: KanbanCard; view: CardRunView | undefined }[] = [];
  for (const card of [...laneCards("todo"), ...laneCards("working")]) {
    const view = runs.get(card.ref);
    const is = rule
      ? rule.stopped.has(card.ref) && !rule.away.has(card.ref) && view?.run.state !== "live"
      : view !== undefined &&
        runStopped(card, view, listing.modified.get(card.ref), bodies?.get(card.ref));
    if (is) stopped.push({ card, view });
  }
  return stopped.sort((a, b) => endedAtMs(a.view) - endedAtMs(b.view)).map((entry) => entry.card);
}

/** What needs the owner right now: the one rule KanbanView's Needs you and every other count of it
 * share. The count is `cards.length + stopped.length + asking.length`; `held` is not counted. */
export interface NeedsYouSet {
  cards: KanbanCard[];
  held: KanbanCard[];
  stopped: KanbanCard[];
  /** Todo, working and review cards whose live run's chat waits on the owner (a permission card
   * or a question): counted, and taken out of `cards` and `held` so a card shows once. */
  asking: KanbanCard[];
}

/** `waitingSince` (the read's per-card first-seen-waiting time) replaces the listing's modified
 * times for ordering, so an edited card keeps its place. A review card whose newest run is a live
 * check or fix is the Verifier's or its worker's to finish right now, not the owner's: it goes to
 * `held`, out of `cards`, until it needs the owner again (a kept PASS/FAIL verdict, or no run at
 * all, still counts as usual). `rule` (the heal view's `StopRule`) replaces `runStopped` for the
 * `stopped` list. */
export function needsYouSet(
  lanes: readonly KanbanLane[],
  listing: KanbanListing,
  runs: ReadonlyMap<string, CardRunView>,
  waitingSince?: ReadonlyMap<string, number>,
  asking?: ReadonlySet<string>,
  bodies?: ReadonlyMap<string, CardRead>,
  rule?: StopRule,
  nowMs = Date.now(),
  /** `reviewPlaces`: the owner's cards are never held, the server's are. */
  places?: { owner: ReadonlySet<string>; server: ReadonlySet<string> },
): NeedsYouSet {
  const waiting = kanbanNeedsYou(lanes, {
    ...listing,
    modified: waitingSince ?? listing.modified,
  });
  const cards: KanbanCard[] = [];
  const held: KanbanCard[] = [];
  const askingCards: KanbanCard[] = [];
  const isAsking = (card: KanbanCard) => {
    const view = runs.get(card.ref);
    const sessionId = view?.run.state === "live" ? view.run.session_id : undefined;
    return sessionId !== undefined && asking?.has(sessionId) === true;
  };
  for (const lane of lanes) {
    if (lane.id === "todo" || lane.id === "working")
      askingCards.push(...lane.cards.filter(isAsking));
  }
  for (const card of waiting) {
    if (
      isAsking(card) &&
      (card.status === "review" || runs.get(card.ref)?.run.auto_kind === "chief")
    ) {
      askingCards.push(card);
      continue;
    }
    const view = runs.get(card.ref);
    const checking =
      view?.run.state === "live" &&
      (view.run.auto_kind === "chief" ||
        (card.status === "review" && (view.run.kind === "check" || view.run.kind === "fix")));
    const read = bodies?.get(card.ref);
    const run = view?.run;
    const landing =
      card.status === "review" &&
      run?.kind === "check" &&
      run.state === "ended" &&
      !run.stopped &&
      run.verdict === "PROVEN" &&
      read &&
      matchesProof(read, run) &&
      read.reviewKey === run.review_key &&
      (run.landing === "merged" ||
        run.landing === "checking" ||
        (run.landing_at
          ? Date.parse(run.landing_at) + LANDING_WAIT_MS > nowMs
          : ["creating", "merging", "queued", "waiting", "postcheck", "reverting"].includes(
              run.landing ?? "",
            )));
    const closing =
      card.status === "review" &&
      run?.kind === "check" &&
      run.landing === "merged" &&
      run.closing === true;
    const owned = places?.owner.has(card.ref) === true;
    const landed = closing || places?.server.has(card.ref) === true;
    (checking || (!owned && (landed || landing)) ? held : cards).push(card);
  }
  return {
    cards,
    held,
    stopped: kanbanStopped(lanes, listing, runs, bodies, rule),
    asking: askingCards,
  };
}

export type WakeTarget = { bot: BotRow; name: string } | { seat: string } | null;

/** The first owner whose seat has a Bot, else the card's first owner's seat, else null. */
export function wakeTarget(
  owners: readonly string[],
  bots: readonly BotRow[],
  workspaceId: string,
): WakeTarget {
  const roster = teamRoster(bots, workspaceId);
  for (const owner of owners) {
    const bot = roster.seats.find(({ seat }) => seat.seat === owner)?.bot;
    if (bot) return { bot, name: botName(bot) };
  }
  const [first] = owners;
  return first === undefined ? null : { seat: first };
}

export type StartRefusal = "several_projects" | "no_owner";

/** Only a server refusal can put a card here. A missing run alone says nothing about approval. */
export function cardsAwaitingStart(
  lanes: readonly KanbanLane[],
  runs: ReadonlyMap<string, CardRunView>,
  waiting: ReadonlySet<string> | undefined,
  bots: readonly BotRow[],
  workspaceId: string,
): KanbanCard[] {
  if (!waiting?.size) return [];
  return lanes
    .flatMap((lane) => lane.cards)
    .filter(
      (card) =>
        waiting.has(card.ref) &&
        card.project === undefined &&
        runs.get(card.ref)?.run.state !== "live" &&
        startTarget(card, bots, workspaceId)?.kind === "start",
    );
}

export type StartTarget =
  | { kind: "start"; botId: string; bot: BotRow }
  | { kind: "refused"; reason: StartRefusal };

/** Where Start on a todo or working card goes: the card's owner Bot (`wakeTarget`'s pick) unless
 * the card has several project tags, else why not. A card with no project tag is worked in the
 * vault. Null for a card in any other status: it has no Start. */
export function startTarget(
  card: KanbanCard,
  bots: readonly BotRow[],
  workspaceId: string,
): StartTarget | null {
  if (card.status !== "todo" && card.status !== "working") return null;
  if (card.severalProjects) return { kind: "refused", reason: "several_projects" };
  const owner = wakeTarget(card.owners, bots, workspaceId);
  if (owner === null || !("bot" in owner)) return { kind: "refused", reason: "no_owner" };
  const { bot } = owner;
  return { kind: "start", botId: bot.bot_id, bot };
}

export type KanbanNotice = KanbanEnding & {
  /** How the answers given just before this one ended, for those whose Bot was not reached: their
   * cards have left Needs you, so nothing else says it. */
  missed?: readonly KanbanEnding[];
};
export type KanbanEnding =
  | { kind: "saved"; title: string; undo: boolean }
  | {
      kind:
        | "changed"
        | "failed"
        | "save_unknown"
        | "undone"
        | "no_owner"
        | "message_refused"
        | "message_changed"
        | "message_unread";
      title: string;
    }
  | {
      kind:
        | "woke"
        | "busy"
        | "thread"
        | "full"
        | "wake_failed"
        | "wake_unknown"
        | "message_busy"
        | "message_thread"
        | "message_full"
        | "message_failed"
        | "resumed"
        | "resume_full";
      title: string;
      bot: BotRow;
    }
  | { kind: "resume_failed"; title: string; bot: BotRow; reason?: string }
  | { kind: "no_bot"; title: string; seat: string }
  /** `ended`: the notice the answer would have ended with, had nobody pressed Undo. */
  | { kind: "undo_refused"; title: string; ended: KanbanEnding };
