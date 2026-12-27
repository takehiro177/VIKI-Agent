/**
 * Live now, the live list in the docs: the chats, Bot chats and routine runs of this window that
 * need the user or are still going, each with one line VIKI derives from what the window already holds. Pure and React-free,
 * with no clock read: `components/LeftRail/LiveNow.tsx` renders the rows App builds from what this
 * module computes, and App supplies the lookups (titles, Bot and routine identity, folders, unread
 * marks, when it last showed each chat, open-request times) it already keeps.
 *
 * Who is a candidate: a session the server's live list names (or whose `session.started` came
 * after that list, `LiveReport.startedSince`), one with an open request, which the server's list
 * can be seconds behind on, or one whose handed-over work goes on. This window must hold its view
 * and not have closed it.
 * A session another process holds is left out; its list row already says it is live elsewhere.
 *
 * What shows, the first rule that matches: Needs you (an open permission, plan or question card),
 * Working (the last turn is running, or the chat's background agents or the chats it handed work
 * to still run), Failed (a start
 * or crash error, or a last turn that ended in error and has not been seen), Done (the last turn
 * succeeded and has not been seen). An idle or seen chat does not show. Unseen means the chat is
 * not the one on screen and either its last turn finished since this window last showed it
 * (`finishedSinceShown`) or it is marked unread.
 *
 * The `Pin` keeps rows from jumping: the chat on screen holds the place it had when it came on
 * screen. A pin with `live` keeps it in the list (as Ready once it has nothing to say), a pin
 * without `live` keeps it out until it needs the user or fails: what needs the user is always in
 * the list, so the count of it is the same however a chat came on screen.
 *
 * `placeLiveNow` puts the rows in groups (Needs you, Finished, Working, and terminals at their
 * prompt), the longest first. App keeps the places it returns and hands them to the next render,
 * so a row keeps its place until its group changes.
 *
 * The line, the first source that has one: the waiting card (`approvalLine`'s words, a plan
 * approval, or the question itself), a start or crash error's own message, the running turn's
 * newest tool as `toolLine` words it, else the agents it waits for (`waitingFor`), else who works on
 * what was handed over, else Thinking or Writing, else the count of background agents, else the last
 * turn's own newest assistant text (`latestNote`), else a failed last turn's own error text (before
 * handed-over work), else the newest text of an older turn. Flattened to one line and cut at
 * `LINE_CHARS`. Callers render it as a text node only.
 */

import type { SessionColor } from "../clients/conversations/sessionMetadataApi";
import { type HandoverState, waitingFor } from "../components/Handover/words";
import { t, tf } from "../i18n/t";
import type { AgentProvider } from "../protocol";
import { agentLabel, isChatAgent } from "./chatAgents";
import { approvalLine, type RunRequests, toolLine } from "./runGroups";
import { serverTurnId } from "./skillTriggers";
import type { AppSnapshot } from "./store";
import { latestNote } from "./threadPosts";
import {
  type Card,
  presence,
  type SessionView,
  type ToolRowView,
  type Turn,
  turnStartedAt,
} from "./view";

export type LiveNowKind = "chat" | "bot" | "routine" | "terminal" | "thread" | "card" | "proposal";
export type LiveNowState = "needs" | "working" | "failed" | "done" | "ready";

/** Who does the work, for the mark in a row's kind slot: a terminal's agent (a roster id or
 * "shell"; `label` names a letter tile) or a chat's model (`connection` is the saved connection's
 * name when the caller has it; `before` the other agents that wrote a part of it). Data only: it
 * changes neither order nor attention. */
export type LiveNowWho =
  | { kind: "agent"; agent: string; label?: string }
  | {
      kind: "chat";
      model: string | null;
      connection?: string | null;
      provider?: AgentProvider;
      before?: readonly AgentProvider[];
    };

/** Handed-over work that goes on: whose, what its chat is called, and whether it waits for the
 * user. */
export interface HandedWork {
  agent: AgentProvider;
  title: string;
  needs?: boolean;
}

/** What the row component draws; App builds one per session and one per open terminal. */
export interface LiveNowRow {
  /** `${source}:${id}`, unique across kinds. */
  key: string;
  /** The chat the row is, for a chat's, Bot chat's or routine run's row. */
  sessionId?: string;
  kind: LiveNowKind;
  state: LiveNowState;
  title: string;
  caption: string;
  line: string;
  since?: string;
  color?: SessionColor | null;
  who?: LiveNowWho;
  /** Only for a handed-over chat that stands under its asking chat: that chat, and how the work
   * goes in the card's words (null when nothing says). */
  handed?: { askerId: string; state: HandoverState | null; unread: boolean };
  selected: boolean;
  onOpen(): void;
  onStop?(): void;
  onClose?(): void;
}

export function chatRowKey(sessionId: string): string {
  return `session:${sessionId}`;
}

/** One session's place in Live now, before App turns it into a row. */
export interface LiveNowSession {
  sessionId: string;
  kind: LiveNowKind;
  state: LiveNowState;
  title: string;
  /** The Bot's name, the routine's name, the asking chat of a handed-over one or the folder label;
   * "" when there is none. */
  caption: string;
  line: string;
  /** When the session entered its state, as an ISO time; absent when the window cannot tell. */
  since?: string;
  /** The last turn is running, so Stop has something to stop. */
  stoppable: boolean;
}

/** The chat on screen's place: in Live now (`live`) or not when it came on screen. */
export interface Pin {
  sessionId: string;
  live: boolean;
}

export interface LiveNowLookups {
  titleOf(sessionId: string): string;
  /** The Bot a session belongs to, or null for any other session. */
  botOf(sessionId: string): { name: string } | null;
  /** The name of the routine whose run this session is, or null. */
  routineOf(sessionId: string): string | null;
  folderOf?(sessionId: string): string | null;
  unreadOf(sessionId: string): boolean;
  /** When this window last showed the chat to the user (ms since the epoch), or null if never. */
  lastShownOf(sessionId: string): number | null;
  /** The chat's last turn as this window last showed it: its id if it had finished, else null. */
  shownTurnOf(sessionId: string): string | null;
  /** The chat on screen now, or null when no chat is. */
  onScreen: string | null;
  /** Whether work this chat handed to another agent still runs. */
  handingOf?(sessionId: string): boolean;
  /** That work, for the chat's line. */
  workOf?(sessionId: string): readonly HandedWork[];
  /** What the chat that handed this one its work is called, or null. */
  askerOf?(sessionId: string): string | null;
  /** Open requests' arrival times, for a Needs you row's `since`. */
  requests?: RunRequests;
}

/** The longest line a row shows, in characters, the ellipsis included. */
export const LINE_CHARS = 120;

/** The sessions that belong in Live now, in the live list's order; `placeLiveNow` fixes the order
 * shown. The pin overrides the rules for its one session: in when `pin.live` is true, and when it
 * is false out, unless the session needs the user or failed. */
export function liveNowOf(
  snapshot: AppSnapshot,
  lookups: LiveNowLookups,
  pin: Pin | null,
): LiveNowSession[] {
  const sessions: LiveNowSession[] = [];
  const kept = Object.values(snapshot.sessions).filter(
    (view) => view.cards.length > 0 || lookups.handingOf?.(view.sessionId),
  );
  const ids = new Set([
    ...(snapshot.live?.ids ?? []),
    ...(snapshot.live?.startedSince ?? []),
    ...kept.map((view) => view.sessionId),
  ]);
  for (const id of ids) {
    const view = snapshot.sessions[id];
    if (!view || view.closed) continue;
    const pinned = pin?.sessionId === id;
    const state = stateOf(view, lookups, pinned);
    if (state === null) continue;
    if (pinned && !pin.live && state !== "needs" && state !== "failed") continue;
    sessions.push(sessionOf(view, state, lookups));
  }
  return sessions;
}

/** The list's groups, in the order they are read. `idle` holds terminals at their prompt: they
 * need nothing and finished nothing. */
export const LIVE_NOW_GROUPS = ["needs", "done", "working", "idle"] as const;
export type LiveNowGroup = (typeof LIVE_NOW_GROUPS)[number];

/** Where a row stands, kept from one render to the next. */
export interface LiveNowPlace {
  group: LiveNowGroup;
  /** When the row entered the group, in ms since the epoch. */
  at: number;
  /** `at` is the row's own time. Until that is known it is when this window first saw the row in
   * the group. */
  known: boolean;
  /** The row is Failed, or was when its chat came on screen. */
  failed: boolean;
}

export type LiveNowPlaces = ReadonlyMap<string, LiveNowPlace>;

export interface PlacedLiveNow<T> {
  /** The groups that have rows. A row's `since` is its place's time; an idle row has none. */
  groups: { group: LiveNowGroup; rows: T[] }[];
  /** How many rows need the user: the one count every badge and heading shows. */
  attention: number;
  places: LiveNowPlaces;
}

/** Groups the rows, the longest first in each, and says where each one stands. `before` is the
 * last render's `places`: a row keeps its time while its group is the same, so nothing but a
 * change of group moves it. The one exception is the row's own time, which can arrive after the
 * row does (a request's time is read separately): it is taken once, and only when it is earlier. */
export function placeLiveNow<
  T extends Pick<LiveNowRow, "key" | "kind" | "state" | "title" | "since">,
>(rows: readonly T[], before: LiveNowPlaces, nowMs: number): PlacedLiveNow<T> {
  const places = new Map<string, LiveNowPlace>();
  for (const row of rows) places.set(row.key, placeOf(row, before.get(row.key), nowMs));
  const placed = (group: LiveNowGroup) =>
    rows
      .flatMap((row) => {
        const place = places.get(row.key);
        return place?.group === group ? [{ row, place }] : [];
      })
      .sort(
        (a, b) =>
          (group === "idle" ? 0 : a.place.at - b.place.at) ||
          a.row.title.localeCompare(b.row.title) ||
          a.row.key.localeCompare(b.row.key),
      )
      .map(({ row, place }) => drawn(row, place));
  const groups = LIVE_NOW_GROUPS.map((group) => ({ group, rows: placed(group) })).filter(
    (entry) => entry.rows.length > 0,
  );
  return {
    groups,
    attention: groups.find((entry) => entry.group === "needs")?.rows.length ?? 0,
    places,
  };
}

function placeOf(
  row: Pick<LiveNowRow, "kind" | "state" | "since">,
  before: LiveNowPlace | undefined,
  nowMs: number,
): LiveNowPlace {
  // Opening a failed chat marks its error seen, which makes it Ready. It stays under Needs you
  // until the user leaves it, so the row they clicked does not move.
  const failed = row.state === "failed" || (row.state === "ready" && before?.failed === true);
  const group = failed ? "needs" : groupOf(row);
  const own = row.since === undefined ? Number.NaN : Date.parse(row.since);
  const known = Number.isFinite(own);
  if (before?.group !== group) {
    return { group, at: known ? Math.min(own, nowMs) : nowMs, known, failed };
  }
  if (before.known || !known) return { ...before, failed };
  return { group, at: Math.min(own, before.at), known, failed };
}

function groupOf(row: Pick<LiveNowRow, "kind" | "state">): LiveNowGroup {
  switch (row.state) {
    case "needs":
    case "failed":
      return "needs";
    case "working":
      return "working";
    case "done":
      return "done";
    case "ready":
      return row.kind === "terminal" ? "idle" : "done";
  }
}

function drawn<T extends Pick<LiveNowRow, "state" | "since">>(row: T, place: LiveNowPlace): T {
  const { since: _since, ...rest } = row;
  return {
    ...rest,
    state: place.failed ? "failed" : row.state,
    ...(place.group === "idle" ? {} : { since: new Date(place.at).toISOString() }),
  } as T;
}

/** `text` on one line, whitespace runs collapsed, cut to `LINE_CHARS` with an ellipsis. Counts
 * code points, so a cut never splits a surrogate pair. */
export function cutLine(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const chars = Array.from(flat);
  return chars.length > LINE_CHARS ? `${chars.slice(0, LINE_CHARS - 1).join("")}…` : flat;
}

function sessionOf(
  view: SessionView,
  state: LiveNowState,
  lookups: LiveNowLookups,
): LiveNowSession {
  const id = view.sessionId;
  const since = sinceOf(view, state, lookups.requests);
  return {
    sessionId: id,
    ...identityOf(id, lookups),
    state,
    title: lookups.titleOf(id),
    line: cutLine(chatLine(view, lookups.workOf?.(id))),
    ...(since ? { since } : {}),
    stoppable: view.turns.at(-1)?.status === "running",
  };
}

/** A routine run is never a Bot-bound session, so a routine match wins over a Bot one. */
function identityOf(id: string, lookups: LiveNowLookups): Pick<LiveNowSession, "kind" | "caption"> {
  const routine = lookups.routineOf(id);
  if (routine !== null) return { kind: "routine", caption: routine };
  const bot = lookups.botOf(id);
  if (bot) return { kind: "bot", caption: bot.name };
  const asker = lookups.askerOf?.(id);
  if (asker) return { kind: "chat", caption: tf("handover.for", { chat: asker }) };
  return { kind: "chat", caption: lookups.folderOf?.(id) || "" };
}

/** The state a candidate shows, or null when it stays out. A pinned session that would stay out
 * shows as Ready, so the row the user is looking at does not vanish under them. */
function stateOf(view: SessionView, lookups: LiveNowLookups, pinned: boolean): LiveNowState | null {
  return chatState(view, lookups) ?? (pinned ? "ready" : null);
}

/** What one chat has to say, the one rule Live now, the Bot chat rows and the tabs share: needs,
 * working, failed, done, or null for a chat with nothing to say (never "ready", which only the pin
 * gives). Unseen means the chat is not on screen, and its last turn finished since it was last
 * shown or it is marked unread. */
export function chatState(
  view: SessionView,
  seen: Pick<LiveNowLookups, "onScreen" | "unreadOf" | "lastShownOf" | "shownTurnOf" | "handingOf">,
): Exclude<LiveNowState, "ready"> | null {
  const id = view.sessionId;
  const unseen =
    id !== seen.onScreen &&
    (seen.unreadOf(id) || finishedSinceShown(view, seen.lastShownOf(id), seen.shownTurnOf(id)));
  return derivedState(view, unseen, seen.handingOf?.(id) ?? false);
}

function derivedState(
  view: SessionView,
  unseen: boolean,
  handing: boolean,
): Exclude<LiveNowState, "ready"> | null {
  if (view.cards.length > 0) return "needs";
  const last = view.turns.at(-1);
  if (last?.status === "running" || (view.background ?? 0) > 0 || handing) return "working";
  if (view.error !== null || (last?.status === "error" && unseen)) return "failed";
  if (last?.status === "success" && unseen) return "done";
  return null;
}

/** True when the last turn finished after `lastShown`, or the chat was never shown in this
 * window. A turn read from history finished before this window could show it, so it never is;
 * a live turn whose end is unknown (Claude Code started it by itself when background agents ended,
 * so it has no prompt) counts unless it is `shownTurn`, the finished turn that was on screen. */
export function finishedSinceShown(
  view: SessionView,
  lastShown: number | null,
  shownTurn: string | null,
): boolean {
  const last = view.turns.at(-1);
  if (!last || last.status === "running" || last.history) return false;
  if (lastShown === null) return true;
  const ended = turnEnd(view.turns);
  return ended === null ? last.id !== shownTurn : ended > lastShown;
}

/** When the last of `turns`, finished, ended: its prompt's time plus its reported duration, which
 * covers the messages it took on the way too, so the time is its first part's. Null if unknown. */
export function turnEnd(turns: readonly Turn[]): number | null {
  const last = turns.at(-1);
  if (!last || last.durationMs <= 0) return null;
  const first = turns.findLast((turn) => turn.id === serverTurnId(last.id));
  const started = Date.parse((first && turnStartedAt(first)) ?? "");
  return Number.isFinite(started) ? started + last.durationMs : null;
}

function sinceOf(
  view: SessionView,
  state: LiveNowState,
  requests: RunRequests | undefined,
): string | null {
  const last = view.turns.at(-1);
  if (state === "needs") {
    const known = requests?.get(view.sessionId);
    const times = view.cards
      .map((card) => known?.get(card.data.tool_use_id)?.raisedAt)
      .filter((at): at is number => at !== undefined);
    return times.length > 0 ? new Date(Math.min(...times)).toISOString() : null;
  }
  const at = last && turnStartedAt(last);
  if (!last || at === undefined || last.history) return null;
  // A turn that runs began at its prompt; background agents alone began when the turn ended.
  if (state === "working" && last.status === "running") return at;
  // A start or crash error says nothing about when it came; a finished turn ended at its start
  // plus its reported duration.
  if (state === "failed" && last.status !== "error") return null;
  const ended = turnEnd(view.turns);
  return ended === null ? null : new Date(ended).toISOString();
}

/** The agents whose handed-over work this chat has not read the end of. */
function handedTo(view: SessionView): AgentProvider[] {
  const open = new Map<string, AgentProvider>();
  for (const turn of view.turns) {
    for (const [handover] of turn.returned ?? []) open.delete(handover);
    for (const block of turn.blocks) {
      if (block.kind === "handover" && block.handover && isChatAgent(block.agent)) {
        open.set(block.handover, block.agent);
      } else if (block.kind === "handback") {
        for (const { handover, state } of block.states) {
          if (state !== "working" && state !== "needs_user") open.delete(handover);
        }
      }
    }
  }
  return [...open.values()];
}

/** "Waiting for Codex" while the chat's agent waits for work it handed over; null otherwise. */
export function handoverWait(view: SessionView): string | null {
  const last = view.turns.at(-1);
  const waits =
    last?.status === "running" &&
    last.blocks.some((block) => block.kind === "handback" && !block.done);
  return waits ? waitingFor(handedTo(view)) : null;
}

/** "Codex works on Add settings tests", or how many agents are at work with the chat's own
 * `background` ones; first "Codex needs you" while one waits for the user. "" while no handed-over
 * work goes on. */
function handedLine(work: readonly HandedWork[], background: number): string {
  const [first] = work;
  if (!first) return "";
  const waits = work.find((one) => one.needs);
  if (waits) return tf("handover.needs", { agent: agentLabel(waits.agent) });
  const count = work.length + background;
  return count === 1
    ? tf("handover.works_on", { agent: agentLabel(first.agent), title: first.title })
    : tf("handover.agents_at_work", { count });
}

/** The one line a chat has to say, uncut; `cutLine` fits it to a row. Shared with the chat Home. */
export function chatLine(view: SessionView, work: readonly HandedWork[] = []): string {
  const first = view.cards.at(0);
  if (first) return cardLine(first, view.cards);
  if (view.error?.message.trim()) return view.error.message;
  const last = view.turns.at(-1);
  const background = view.background ?? 0;
  const handed = handedLine(work, background);
  if (last?.status === "running") {
    const tool = runningTool(last);
    if (tool) return toolLine(tool);
    const wait = handoverWait(view);
    if (wait) return wait;
    if (handed) return handed;
    return presence(view) === "thinking" ? t("live_now.line.thinking") : t("live_now.line.writing");
  }
  if (handed) return (last?.status === "error" && turnError(last)) || handed;
  if (background > 0) {
    return background === 1
      ? t("live_now.line.background.one")
      : tf("live_now.line.background.many", { count: background });
  }
  // The last turn speaks first: its own note, then its own error. Only a last turn with neither
  // lets an older turn's reply stand in, so a failed turn never shows a stale answer.
  const own = last ? latestNote(last) : null;
  if (own) return own;
  if (last?.status === "error") {
    const failure = turnError(last);
    if (failure) return failure;
  }
  for (let index = view.turns.length - 2; index >= 0; index--) {
    const turn = view.turns[index];
    const note = turn ? latestNote(turn) : null;
    if (note) return note;
  }
  return "";
}

/** The newest error notice a turn carries: its message, else its code; "" for none. */
function turnError(turn: Turn): string {
  const notice = turn.blocks.findLast((block) => block.kind === "notice" && block.tone === "error");
  return notice?.kind === "notice" ? notice.detail || notice.subject : "";
}

/** What a waiting card asks, uncut. `cards` is what its chat has open; alone, the card's own. */
export function cardLine(first: Card, cards: readonly Card[] = [first]): string {
  if (first.kind === "question") {
    const question = first.data.questions.at(0);
    return question?.question || question?.header || t("live_now.line.question");
  }
  if (first.data.kind === "plan") {
    const title = /^#{1,6}\s+(.+)$/m.exec(first.data.plan)?.[1]?.trim();
    return title ? tf("live_now.line.plan_titled", { title }) : t("live_now.line.plan");
  }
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
