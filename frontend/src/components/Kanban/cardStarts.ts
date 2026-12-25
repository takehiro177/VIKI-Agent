/**
 * Decides, from a Kanban read, which todo cards the window-side start runner
 * (`CardStartRunner.tsx`) may start by itself. Pure and read-only:
 * takes one snapshot of the lanes, the held bodies and the Bots list, answers what to start; the
 * caller claims the run and starts the task thread. The server's first-start rule, key rule, cap
 * and holds are what bind; this only keeps the window from asking for what it can already see is
 * refused.
 *
 * A card that carries the hand-off marker (`handOffSeat`) starts under a keyed session id: the start
 * key is the SHA-256 of its state text (`stateText`), and `keyedSession` derives the session id the
 * server expects for that key (the same vector as `card_line.keyed_session`). A card with a
 * `waits:` line starts only once every card it names is done or has passed its check (`waitState`).
 *
 * `startActions` walks the todo lane and the first row that matches decides, the rows in order:
 *  1. `startTarget` is not `start`: skip.
 *  2. A code card whose project is not in `autoIds`, or a plain card without `autoVault`: skip.
 *  3. No body read: skip.
 *  4. The newest non-thread run is live: replay when the card is `kept` and the run is a live
 *     automatic claim, else skip.
 *  5. `waitState` is not met: skip (the card shows a waiting note).
 *  6. The card has the marker and its start key (or its keyed session) is not derived yet: skip.
 *  7. No non-thread run is visible: start, with the key when the marker is present; message `first`.
 *  8. An ended run and no marker: skip.
 *  9. An ended run, the marker, and no visible run holds the key's session: start with the key;
 *     message `wait_over` when the card waits, else `handoff`.
 * A row 4, 7 or 9 start whose attempt id (`attemptId`: workspace, ref and key) is in `skip` is
 * dropped before the cap, so a refused key never blocks a new key and holds no slot.
 */
import type { CardCheckItem } from "../../clients/code/cardLineApi";
import type { BotCardRun, BotRow } from "../../clients/messaging/botsApi";
import { satisfiesWait } from "./cardChecks";
import {
  type CardRead,
  cardsByName,
  cardWaits,
  handOffSeat,
  handoffKeyText,
  nameOf,
  newestHandoff,
  predicateText,
  waitsLine,
} from "./kanbanBody";
import {
  cardRuns,
  type KanbanCard,
  type KanbanLane,
  type KanbanListing,
  startTarget,
  wakeTarget,
} from "./kanbanCards";
import type { ArchivedCard } from "./useKanbanRead";

/** How many cards may run from an automatic start at once (the server's `MAX_AUTO_CARDS`). */
export const MAX_AUTO_CARDS = 2;

/** How many cards a `waits:` line may name; more is a dead wait that never starts by itself. */
export const MAX_WAITS = 8;

/** Which text the start's first message uses (`App` picks the wording). */
export type StartMessage = "first" | "handoff" | "wait_over";

export interface StartAction {
  ref: string;
  card: KanbanCard;
  /** The card's owner Bot. */
  bot: BotRow;
  /** The start key this start is keyed by (a hand-off), or null for an unkeyed first start. */
  startKey: string | null;
  message: StartMessage;
}

/** What the runner remembers about a start whose answer was lost or came back busy. */
export interface KeptStart {
  startKey: string | null;
  message: StartMessage;
}

/** One attempt: a card's start under one key (null for an unkeyed first start). */
export function attemptId(workspaceId: string, ref: string, key: string | null): string {
  return JSON.stringify([workspaceId, ref, key]);
}

/** The text a card's start key hashes: its newest worker Handoff entries, its owners and its waits. */
export function stateText(card: KanbanCard, source: string): string {
  return `${handoffKeyText(source) ?? ""}\n${card.owners.join(",")}\n${cardWaits(source).join(",")}`;
}

/** The session id the server expects for `key`: a version 4 UUID from the first 16 bytes of the
 * SHA-256 of `vaultId`, `ref` and `key`, NUL-separated (`card_line.keyed_session`). */
export async function keyedSession(vaultId: string, ref: string, key: string): Promise<string> {
  const bytes = new TextEncoder().encode(`${vaultId}\0${ref}\0${key}`);
  const head = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)).slice(0, 16);
  head[6] = ((head[6] ?? 0) & 0x0f) | 0x40;
  head[8] = ((head[8] ?? 0) & 0x3f) | 0x80;
  const hex = [...head].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join("-");
}

/** What `waitState` reads: the vault's cards by name (file name without `.md`), the archived cards
 * some body waits on, the held bodies, the SHA-256 of each text hashed so far and the Bots. */
export interface WaitContext {
  workspaceId: string;
  bots: readonly BotRow[];
  cards: ReadonlyMap<string, KanbanCard | null>;
  archive: ReadonlyMap<string, ArchivedCard>;
  bodies: ReadonlyMap<string, CardRead>;
  hashes: ReadonlyMap<string, string>;
  modified: ReadonlyMap<string, number>;
}

export interface WaitState {
  state: "met" | "waiting" | "dead";
  /** The first dead card's name, else the first waiting one; null when met or past `MAX_WAITS`. */
  card: string | null;
}

export { nameOf };

export function waitContext(
  input: Pick<
    StartActionsInput,
    "workspaceId" | "bots" | "lanes" | "listing" | "bodies" | "archive" | "hashes"
  >,
): WaitContext {
  const cards = cardsByName(input.lanes.flatMap((lane) => lane.cards));
  return {
    workspaceId: input.workspaceId,
    bots: input.bots,
    cards,
    archive: input.archive,
    bodies: input.bodies,
    hashes: input.hashes,
    modified: input.listing.modified,
  };
}

function proofMet(card: KanbanCard, ctx: WaitContext): boolean {
  const read = ctx.bodies.get(card.ref) ?? null;
  const text = read === null ? null : handoffKeyText(read.source);
  const key = read?.reviewKey ?? (text === null ? null : (ctx.hashes.get(text) ?? null));
  const modifiedS = ctx.modified.get(card.ref);
  return satisfiesWait({ card, read, modifiedS, key }, ctx.bots, ctx.workspaceId);
}

function ownerClosed(read: CardRead | undefined): boolean {
  const handoff = read && newestHandoff(read.source);
  return handoff?.seat === "owner" && handoff.status === "done";
}

function nameState(name: string, ctx: WaitContext): WaitState["state"] {
  const card = ctx.cards.get(name);
  if (card === null) return "waiting";
  if (card) {
    if (card.status === "done") {
      const read = ctx.bodies.get(card.ref);
      return ownerClosed(read) || proofMet(card, ctx) ? "met" : "waiting";
    }
    if (card.status === "cancelled") return "dead";
    return card.status === "review" && proofMet(card, ctx) ? "met" : "waiting";
  }
  const archived = ctx.archive.get(name);
  if (archived === undefined) return "dead";
  if (archived.status === "done") {
    const read = archived.read;
    if (ownerClosed(read)) return "met";
    if (!read?.proofKey || !read.reviewKey) return "waiting";
    // The run was recorded under the file's name in kanban/, which can differ from the link's.
    const ref = `kanban/${archived.ref.slice(archived.ref.lastIndexOf("/") + 1)}`;
    const card: KanbanCard = {
      ref,
      title: name,
      owners: [],
      status: "done",
      ageDays: null,
      stale: false,
      unread: null,
    };
    return satisfiesWait(
      { card, read, key: read.reviewKey, modifiedS: undefined },
      ctx.bots,
      ctx.workspaceId,
    )
      ? "met"
      : "waiting";
  }
  return archived.status === "cancelled" ? "dead" : "waiting";
}

/** Whether the cards `source` waits on are ready: a card is met when it is done, or in review with a
 * current passed check; waiting while it is anything else; dead when it is cancelled or missing. A
 * done card, in the vault or archive, needs a current proof or the owner’s closing line. More than
 * `MAX_WAITS` names is dead. */
export function waitState(source: string, ctx: WaitContext): WaitState {
  const { names, unreadable } = waitsLine(source);
  if (unreadable || names.length > MAX_WAITS) return { state: "dead", card: null };
  let dead: string | null = null;
  let waiting: string | null = null;
  for (const name of names) {
    const state = nameState(name, ctx);
    if (state === "dead") dead ??= name;
    else if (state === "waiting") waiting ??= name;
  }
  if (dead !== null) return { state: "dead", card: dead };
  if (waiting !== null) return { state: "waiting", card: waiting };
  return { state: "met", card: null };
}

export type HandOffNote =
  | { kind: "waiting"; card: string | null }
  | { kind: "handed"; bot: string };

/** The note a todo card shows: waiting while its waits are not met, else handed (to its owner Bot's
 * name, else the owner seat) when it carries the hand-off marker, else none. */
export function handOffNote(
  card: KanbanCard,
  source: string,
  wait: WaitState,
  bots: readonly BotRow[],
  workspaceId: string,
): HandOffNote | null {
  if (wait.state !== "met") return { kind: "waiting", card: wait.card };
  if (card.status !== "todo" || handOffSeat(source) === null) return null;
  const owner = wakeTarget(card.owners, bots, workspaceId);
  if (owner === null) return null;
  return { kind: "handed", bot: "bot" in owner ? owner.name : owner.seat };
}

/** The cards of `lanes` that show a Start button, in lane order, as the server's dry run takes
 * them. A handed card is left out until its state text is hashed: without its start key the first
 * answer would be `card_started`. */
export function startChecks({
  workspaceId,
  bots,
  projects,
  lanes,
  bodies,
  hashes,
  autoIds,
  autoVault,
}: {
  workspaceId: string;
  bots: readonly BotRow[];
  projects: ReadonlyMap<string, string>;
  lanes: readonly KanbanLane[];
  bodies: ReadonlyMap<string, CardRead>;
  hashes: ReadonlyMap<string, string>;
  autoIds: ReadonlySet<string> | undefined;
  autoVault: boolean | undefined;
}): CardCheckItem[] {
  const runs = cardRuns(bots, workspaceId);
  const items: CardCheckItem[] = [];
  for (const card of lanes.flatMap((lane) => lane.cards)) {
    if (runs.get(card.ref)?.run.state === "live") continue;
    const target = startTarget(card, bots, workspaceId);
    if (target?.kind !== "start") continue;
    const project = card.project === undefined ? undefined : projects.get(card.project);
    const auto =
      card.status === "todo" &&
      (card.project === undefined
        ? autoVault === true
        : project !== undefined && autoIds?.has(project) === true);
    const source = bodies.get(card.ref)?.source;
    let startKey: string | undefined;
    if (auto && source !== undefined && handOffSeat(source) !== null) {
      startKey = hashes.get(stateText(card, source));
      if (startKey === undefined) continue;
    }
    items.push({
      ref: card.ref,
      bot_id: target.botId,
      auto,
      ...(startKey === undefined ? {} : { start_key: startKey }),
    });
  }
  return items;
}

/** What an automatic dry run's answer says of the owner's first Start: still needed, already
 * given, or null when the refusal is about something else. */
export function firstStartMissing(code: string | null | undefined): boolean | null {
  if (code === "auto_unapproved") return true;
  return code === null || code === "card_started" || code === "auto_budget" ? false : null;
}

export interface StartActionsInput {
  workspaceId: string;
  bots: readonly BotRow[];
  /** Registered projects of the same Bots list read, project slug to workspace id. */
  projects: ReadonlyMap<string, string>;
  lanes: readonly KanbanLane[];
  listing: KanbanListing;
  /** The held card bodies by ref; a todo card with none is not started. */
  bodies: ReadonlyMap<string, CardRead>;
  /** Archived cards some body waits on, by name. */
  archive: ReadonlyMap<string, ArchivedCard>;
  /** SHA-256 hex of each text hashed so far (state texts and waited review texts). */
  hashes: ReadonlyMap<string, string>;
  /** The keyed session of each attempt id derived so far. */
  sessions: ReadonlyMap<string, string>;
  /** Workspace ids of the projects switched to Bots work on their own. */
  autoIds: ReadonlySet<string>;
  /** Whether this vault is switched to Bots work on their own: a plain card (no project tag) starts
   * only then. */
  autoVault?: boolean | undefined;
  awaitingStart?: ReadonlySet<string> | undefined;
  /** Attempt ids to pass over before the cap is applied (starts this window has seen refused or
   * fail, and attempts that answered busy on this read), so they do not hold one of its slots. */
  skip?: ReadonlySet<string> | undefined;
  /** Per ref, the start the runner holds a kept session id for (a start whose answer was lost or
   * came back busy). Such a card is let through while its newest run is the live automatic claim
   * that session made, so the server can replay it, and that run does not take the slot it replays
   * into. */
  kept?: ReadonlyMap<string, KeptStart> | undefined;
}

/** Whether `run` is a live task run from an automatic start: the claim a kept session made. */
export function isLiveAutoClaim(run: BotCardRun): boolean {
  return run.kind === "task" && run.auto === true && run.state === "live";
}

/** Cards of this workspace with a live run that began as an automatic start, not counting `kept`. */
export function liveAutoCards(
  bots: readonly BotRow[],
  workspaceId: string,
  kept: ReadonlySet<string> | undefined,
): number {
  const refs = new Set<string>();
  for (const bot of bots) {
    if (bot.workspace_id !== workspaceId) continue;
    for (const run of bot.card_runs ?? []) {
      if (run.auto === true && run.state === "live" && !kept?.has(run.ref)) refs.add(run.ref);
    }
  }
  return refs.size;
}

/** Whether any Bot of this workspace shows a run of `ref` in `sessionId`. */
function holdsSession(
  bots: readonly BotRow[],
  workspaceId: string,
  ref: string,
  sessionId: string,
): boolean {
  return bots.some(
    (bot) =>
      bot.workspace_id === workspaceId &&
      (bot.card_runs ?? []).some((run) => run.ref === ref && run.session_id === sessionId),
  );
}

/** The todo cards to start now (the rows above): first the `kept` cards that replay, then fresh
 * ones, each group oldest change first (a card with no modified time last, ties in listing order).
 * A replayed card holds a server slot already, so it counts against `MAX_AUTO_CARDS` with the other
 * live automatic runs, and fresh cards get what is left. */
export function startActions(input: StartActionsInput): StartAction[] {
  const { workspaceId, bots, projects, lanes, listing, bodies, hashes, sessions, autoIds } = input;
  const { autoVault, skip, kept } = input;
  if (autoIds.size === 0 && autoVault !== true) return [];
  // A Bot-thread run is no start: a card one Bot handed to another still starts by itself.
  const runs = cardRuns(
    bots.map((bot) => ({
      ...bot,
      card_runs: (bot.card_runs ?? []).filter((run) => run.kind !== "thread"),
    })),
    workspaceId,
  );
  const wait = waitContext(input);
  const replays: Found[] = [];
  const fresh: Found[] = [];
  for (const card of lanes.find((lane) => lane.id === "todo")?.cards ?? []) {
    const target = startTarget(card, bots, workspaceId);
    if (target?.kind !== "start") continue;
    if (card.project === undefined) {
      if (autoVault !== true || input.awaitingStart?.has(card.ref)) continue;
    } else {
      const project = projects.get(card.project);
      if (project === undefined || !autoIds.has(project)) continue;
    }
    const read = bodies.get(card.ref);
    if (read === undefined || predicateText(read.source) === null) continue;
    const newest = runs.get(card.ref);
    let start: KeptStart;
    let replay = false;
    if (newest?.run.state === "live") {
      const held = kept?.get(card.ref);
      if (held === undefined || !isLiveAutoClaim(newest.run)) continue;
      start = held;
      replay = true;
    } else {
      if (waitState(read.source, wait).state !== "met") continue;
      const marker = handOffSeat(read.source) !== null;
      let key: string | null = null;
      if (marker) {
        key = hashes.get(stateText(card, read.source)) ?? null;
        const session =
          key === null ? undefined : sessions.get(attemptId(workspaceId, card.ref, key));
        if (key === null || session === undefined) continue;
        if (newest !== undefined && holdsSession(bots, workspaceId, card.ref, session)) continue;
      }
      if (newest === undefined) start = { startKey: key, message: "first" };
      else if (!marker) continue;
      else
        start = {
          startKey: key,
          message: cardWaits(read.source).length > 0 ? "wait_over" : "handoff",
        };
    }
    if (skip?.has(attemptId(workspaceId, card.ref, start.startKey))) continue;
    (replay ? replays : fresh).push({
      action: { ref: card.ref, card, bot: target.bot, ...start },
      modified: listing.modified.get(card.ref),
    });
  }
  const replayRefs = new Set(replays.map((entry) => entry.action.ref));
  const room = MAX_AUTO_CARDS - liveAutoCards(bots, workspaceId, replayRefs) - replays.length;
  return [...oldestFirst(replays), ...oldestFirst(fresh).slice(0, Math.max(room, 0))].map(
    (entry) => entry.action,
  );
}

interface Found {
  action: StartAction;
  modified: number | undefined;
}

function oldestFirst(found: Found[]): Found[] {
  return found.sort((a, b) => {
    if (a.modified === undefined) return b.modified === undefined ? 0 : 1;
    if (b.modified === undefined) return -1;
    return a.modified - b.modified;
  });
}
