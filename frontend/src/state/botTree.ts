/**
 * The left rail's Bot tree as data: the active vault's Bots in roster order, each with the chats the rail
 * lists under it. Pure: the clock comes in as `nowMs`, and nothing here reads React, the DOM or the network.
 */
import type { BotRow } from "../clients/messaging/botsApi";
import { type BotStatus, botStatus, type TeamLive } from "../components/Bots/botStatus";
import { botName, type SeatId, teamRoster } from "../components/Bots/team";
import type { LiveNowState } from "./liveNow";

/** Structural, so a session row from before the owner fields existed fits without them. */
export interface BotTreeRow {
  session_id: string;
  modified: string;
  bot_id?: string | null;
  bot_role?: "main" | "chat" | "run" | null;
}

export interface BotTreeInput {
  bots: readonly BotRow[] | null;
  activeWorkspaceId: string | null;
  rows: readonly BotTreeRow[];
  /** sessionId -> botId: held, sent-to chats that no row names yet. */
  pending: ReadonlyMap<string, string>;
  selectedId: string | null;
  folds: ReadonlyMap<string, boolean>;
  nowMs: number;
  /** True when the session listing is complete, so a missing row means a missing transcript. */
  listingComplete: boolean;
  archived: ReadonlySet<string>;
  live: TeamLive;
  stateOf(sessionId: string): LiveNowState | null;
  titleOf(sessionId: string): string;
}

export interface BotTreeChat {
  sessionId: string;
  main: boolean;
  title: string;
  modified: string | null;
  state: LiveNowState | null;
  blocked: "archived" | "transcript_missing" | null;
  selected: boolean;
}

export interface BotTreeBot {
  bot: BotRow;
  name: string;
  seat: SeatId | null;
  status: BotStatus;
  open: boolean;
  working: number;
  newest: string | null;
  chats: BotTreeChat[];
  older: BotTreeChat[];
  olderOpen: boolean;
}

export interface BotTree {
  open: boolean;
  count: number | null;
  bots: BotTreeBot[];
}

export const BOTS_FOLD = "bots";
export const CHATS_FOLD = "chats";
export const botFoldKey = (botId: string): string => `bot:${botId}`;
export const olderFoldKey = (botId: string): string => `older:${botId}`;

const DAY_MS = 86_400_000;

/** A manual fold or unfold wins; the fallback is the default for a key never touched. */
export function foldOpen(
  folds: ReadonlyMap<string, boolean>,
  key: string,
  fallback: boolean,
): boolean {
  return folds.get(key) ?? fallback;
}

/** A chat without a `modified` (held, or a main chat with no row) counts as the newest. */
function stamp(modified: string | null): number {
  if (modified === null) return Number.POSITIVE_INFINITY;
  const t = Date.parse(modified);
  return Number.isNaN(t) ? Number.POSITIVE_INFINITY : t;
}

/** Needs you and failed lead (Live now's attention rank), then working, then the rest. */
function rank(state: LiveNowState | null): number {
  if (state === "needs" || state === "failed") return 0;
  return state === "working" ? 1 : 2;
}

function byRankThenNewest(a: BotTreeChat, b: BotTreeChat): number {
  const byRank = rank(a.state) - rank(b.state);
  if (byRank !== 0) return byRank;
  const ta = stamp(a.modified);
  const tb = stamp(b.modified);
  if (ta !== tb) return ta > tb ? -1 : 1;
  return a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0;
}

function botEntry(
  input: BotTreeInput,
  rowById: ReadonlyMap<string, BotTreeRow>,
  ownRows: ReadonlyMap<string, BotTreeRow[]>,
  bot: BotRow,
  seat: SeatId | null,
): BotTreeBot {
  const chat = (sessionId: string, main: boolean, modified: string | null): BotTreeChat => {
    const gone = input.archived.has(sessionId) || (main && bot.chat.archived);
    const missing = main && bot.chat.started && input.listingComplete && !rowById.has(sessionId);
    return {
      sessionId,
      main,
      title: input.titleOf(sessionId),
      modified,
      state: input.stateOf(sessionId),
      blocked: gone ? "archived" : missing ? "transcript_missing" : null,
      selected: sessionId === input.selectedId,
    };
  };

  const mainId = bot.chat_session_id;
  const main = chat(mainId, true, rowById.get(mainId)?.modified ?? null);
  const listed = new Set([mainId]);
  const others: BotTreeChat[] = [];
  for (const row of ownRows.get(bot.bot_id) ?? []) {
    if (listed.has(row.session_id)) continue;
    listed.add(row.session_id);
    others.push(chat(row.session_id, false, row.modified));
  }
  for (const [sessionId, botId] of input.pending) {
    if (botId !== bot.bot_id || listed.has(sessionId)) continue;
    listed.add(sessionId);
    others.push(chat(sessionId, false, null));
  }
  others.sort(byRankThenNewest);

  const settled = (c: BotTreeChat): boolean =>
    c.state === null &&
    !c.selected &&
    c.modified !== null &&
    input.nowMs - stamp(c.modified) > DAY_MS;
  const oldCount = others.filter(settled).length;
  // One old chat is shown in place: a fold for a single row costs more than it saves.
  const older = oldCount >= 2 ? others.filter(settled) : [];
  const chats = [main, ...(oldCount >= 2 ? others.filter((c) => !settled(c)) : others)];

  const all = [main, ...others];
  let newest: string | null = null;
  let newestAt = Number.NEGATIVE_INFINITY;
  for (const c of all) {
    const t = c.modified === null ? Number.NaN : Date.parse(c.modified);
    if (!Number.isNaN(t) && t > newestAt) {
      newestAt = t;
      newest = c.modified;
    }
  }

  return {
    bot,
    name: botName(bot),
    seat,
    status: botStatus(bot, input.live, input.activeWorkspaceId),
    open: foldOpen(
      input.folds,
      botFoldKey(bot.bot_id),
      input.selectedId !== null && all.some((c) => c.sessionId === input.selectedId),
    ),
    working: all.filter((c) => c.state === "working").length,
    newest,
    chats,
    older,
    olderOpen: foldOpen(input.folds, olderFoldKey(bot.bot_id), false),
  };
}

export function botTree(input: BotTreeInput): BotTree {
  const open = foldOpen(input.folds, BOTS_FOLD, true);
  if (input.bots === null) return { open, count: null, bots: [] };
  if (input.activeWorkspaceId === null) return { open, count: 0, bots: [] };
  const roster = teamRoster(input.bots, input.activeWorkspaceId);
  const ordered: { bot: BotRow; seat: SeatId | null }[] = [
    ...roster.seats.flatMap((s) => (s.bot ? [{ bot: s.bot, seat: s.seat.seat }] : [])),
    ...roster.others.map((bot) => ({ bot, seat: null })),
  ];
  // Built once for all Bots; the first row of a session id wins.
  const rowById = new Map<string, BotTreeRow>();
  for (const row of input.rows) if (!rowById.has(row.session_id)) rowById.set(row.session_id, row);
  // The main and chat rows of each Bot, grouped once, in listing order.
  const ownRows = new Map<string, BotTreeRow[]>();
  for (const row of rowById.values()) {
    if (!row.bot_id || (row.bot_role !== "main" && row.bot_role !== "chat")) continue;
    const mine = ownRows.get(row.bot_id);
    if (mine) mine.push(row);
    else ownRows.set(row.bot_id, [row]);
  }
  return {
    open,
    count: ordered.length,
    bots: ordered.map(({ bot, seat }) => botEntry(input, rowById, ownRows, bot, seat)),
  };
}
