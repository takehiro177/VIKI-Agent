/**
 * Handed-over chats stand with the chat that asked for the work: who stands under whom, in which
 * order, and how each one goes. Pure and React-free, with no clock of its own.
 * `components/LeftRail/HandedOver.tsx` draws them in both lists, and
 * `components/RightRail/HandedOverRun.tsx` beside the subagents.
 *
 * A handed-over chat follows its asking chat: into Live now or the dated list, to its date, into
 * Pinned and the archive. It has a row of its own while it needs the user, when the user pinned or
 * archived it, and when the asking chat has no row on show, here or in the archive.
 */
import type { HandoverEntry } from "../clients/conversations/handoversApi";
import { type HandoverState, isRunning } from "../components/Handover/words";
import type { AgentProvider, SearchHit, SearchResult, SessionRow } from "../protocol";
import { belowSearchFloor } from "./catalog";
import { agentLabel, isChatAgent } from "./chatAgents";
import { type CardFacts, cardFacts, cardStateOf, isOpenEntry, liveState } from "./handovers";
import { type LiveNowGroup, type LiveNowRow, type PlacedLiveNow, turnEnd } from "./liveNow";
import { type SessionView, turnStartedAt } from "./view";

/** What each asking chat's record says, by asking chat (`HandoversStore.snapshot`). */
export type HandoverRecords = ReadonlyMap<string, readonly HandoverEntry[]>;

/** Each handed-over chat's asking chat. The list knows it before any chat is read; the asking
 * chat's record knows it before the list has the new chat. */
export function askingChats(
  rows: readonly SessionRow[],
  records: HandoverRecords,
): ReadonlyMap<string, string> {
  const askers = new Map<string, string>();
  for (const [asker, entries] of records)
    for (const { sessionId } of entries) askers.set(sessionId, asker);
  for (const row of rows) if (row.asked_by) askers.set(row.session_id, row.asked_by);
  return askers;
}

export interface PlaceHandedOver {
  /** What `placeLiveNow` returned. It alone decides group and order, so this comes after it and
   * only takes rows away. */
  groups: PlacedLiveNow<LiveNowRow>["groups"];
  /** Every chat the dated list may show, Live now's among them. */
  rows: readonly SessionRow[];
  /** `askingChats`. */
  askers: ReadonlyMap<string, string>;
  isPinned(sessionId: string): boolean;
  isArchived(sessionId: string): boolean;
  /** The dated list shows the archive. */
  archive: boolean;
  /** The chat in front, which always has a row. */
  onScreen(sessionId: string): boolean;
}

export interface HandedOverPlaces {
  groups: PlacedLiveNow<LiveNowRow>["groups"];
  /** What is left for the dated list. */
  rows: SessionRow[];
  /** By asking chat, the chats that stand under it. */
  under: ReadonlyMap<string, readonly string[]>;
}

export function placeHandedOver({
  groups,
  rows,
  askers,
  isPinned,
  isArchived,
  archive,
  onScreen,
}: PlaceHandedOver): HandedOverPlaces {
  const live = new Map<string, LiveNowGroup>();
  for (const entry of groups)
    for (const { sessionId } of entry.rows) if (sessionId) live.set(sessionId, entry.group);
  // Other is folded: a chat that stood under one of its rows would be out of sight.
  const dated = new Set(
    rows.flatMap((row) =>
      !row.other && isArchived(row.session_id) === archive ? row.session_id : [],
    ),
  );
  const inArchive = new Set(
    rows.flatMap((row) => (!row.other && isArchived(row.session_id) ? row.session_id : [])),
  );
  const own = new Set(live.keys());
  const under = new Map<string, string[]>();
  const placed = new Set<string>();
  for (const id of new Set([...own, ...rows.map((row) => row.session_id)])) {
    const asker = askers.get(id);
    // A chat that was handed over hands nothing over itself.
    if (asker === undefined || askers.has(asker)) continue;
    if (!live.has(asker) && !dated.has(asker)) {
      // It went into the archive with its asking chat, and stands under it there.
      if (inArchive.has(asker) && !live.has(id) && !isPinned(id) && !onScreen(id)) placed.add(id);
      continue;
    }
    if (live.get(id) === "needs") continue;
    if (isPinned(id)) {
      if (dated.has(id)) own.delete(id);
      continue;
    }
    // Archived by the user, it is out of the way, or in the archive with its asking chat.
    if (isArchived(id) && !live.has(id) && (!archive || live.has(asker))) continue;
    under.set(asker, [...(under.get(asker) ?? []), id]);
    placed.add(id);
    own.delete(id);
  }
  return {
    groups: groups
      .map((entry) => ({
        ...entry,
        rows: entry.rows.filter(({ sessionId }) => !sessionId || own.has(sessionId)),
      }))
      .filter((entry) => entry.rows.length > 0),
    rows: rows.filter((row) => !own.has(row.session_id) && !placed.has(row.session_id)),
    under,
  };
}

/** How a handed-over chat goes, in the card's words, and since when. `state` is null when nothing
 * here says: the list alone does not. */
export function handedFacts(
  entry: HandoverEntry | undefined,
  view: SessionView | undefined,
  modified: string | undefined,
): { state: HandoverState | null; since?: string } {
  const now = liveState(view);
  const open = entry !== undefined && isOpenEntry(entry);
  // The row is the chat, not one ask of it: once the user goes on talking there, it works again.
  const chatSays = now !== null && (open || isRunning(now));
  const state = entry && !chatSays ? cardStateOf(entry.state) : now;
  const last = view?.turns.at(-1);
  if (state !== null && isRunning(state)) {
    const since = open ? entry.askedAt : ((last && turnStartedAt(last)) ?? modified);
    return { state, ...(since ? { since } : {}) };
  }
  const times = [
    Date.parse(entry?.doneAt ?? ""),
    Date.parse(modified ?? ""),
    turnEnd(view?.turns ?? []) ?? Number.NaN,
  ].filter(Number.isFinite);
  return {
    state,
    ...(times.length > 0 ? { since: new Date(Math.max(...times)).toISOString() } : {}),
  };
}

export const handedAtWork = (row: LiveNowRow): boolean =>
  row.handed?.state != null && isRunning(row.handed.state);

/** The rows of one block: those at work first, then the newest first. */
export function orderHanded(rows: readonly LiveNowRow[]): LiveNowRow[] {
  const at = (row: LiveNowRow) => Date.parse(row.since ?? "") || 0;
  return [...rows].sort(
    (a, b) =>
      Number(handedAtWork(b)) - Number(handedAtWork(a)) ||
      at(b) - at(a) ||
      a.key.localeCompare(b.key),
  );
}

/** A handed-over chat as the right side lists it: its newest ask, as that ask's card says it. */
export interface HandedOverRun {
  /** The call's id, which stays when the asking chat goes on with another agent: what
   * "reviewed" remembers. */
  key: string;
  parentId: string;
  childId: string;
  agent: AgentProvider;
  /** The card's title, for a chat the list does not have. */
  title: string;
  /** What Stop names. */
  handover: string;
  facts: CardFacts;
}

export type HandedOverRuns = Record<"needs" | "working" | "review" | "done", HandedOverRun[]>;

/** The chats that the open chats handed work to, in the groups of `groupRuns` and its order.
 * `sessions` has each chat once and whole: a card may stand in an earlier part of its chat. */
export function handedOverRuns(
  sessions: Readonly<Record<string, SessionView>>,
  records: HandoverRecords,
  reviewed: ReadonlySet<string>,
): HandedOverRuns {
  const runs: HandedOverRuns = { needs: [], working: [], review: [], done: [] };
  for (const [parentId, parent] of Object.entries(sessions)) {
    const entries = records.get(parentId) ?? [];
    const newest = new Map<string, { run: HandedOverRun; history: boolean }>();
    // Work that goes on is there although its card is not loaded.
    for (const entry of entries.filter(isOpenEntry)) {
      const { callId: key, sessionId: childId, agent, handover, askedAt: startedAt } = entry;
      const state = liveState(sessions[childId]) ?? cardStateOf(entry.state);
      const facts = { state, line: "", startedAt, endedAt: null };
      const run = { key, parentId, childId, agent, title: agentLabel(agent), handover, facts };
      newest.set(childId, { run, history: false });
    }
    for (const turn of parent.turns) {
      for (const block of turn.blocks) {
        if (block.kind !== "handover") continue;
        const entry = entries.find((item) => item.callId === block.id);
        const childId = entry?.sessionId || block.childId;
        const agent = entry?.agent ?? block.agent;
        if (!childId || !isChatAgent(agent)) continue;
        const run = {
          key: block.id,
          parentId,
          childId,
          agent,
          title: block.title,
          handover: entry?.handover ?? block.handover,
          facts: cardFacts(block, turn, parent, entry, sessions[childId], undefined),
        };
        newest.delete(childId);
        newest.set(childId, { run, history: turn.history });
      }
    }
    for (const { run, history } of newest.values()) {
      const { state } = run.facts;
      if (state === "needs") runs.needs.push(run);
      else if (state !== null && isRunning(state)) runs.working.push(run);
      else if (
        (state === "finished" || state === "failed" || state === "limit") &&
        !history &&
        !reviewed.has(run.key)
      )
        runs.review.push(run);
      else runs.done.push(run);
    }
  }
  runs.review.reverse();
  runs.done.reverse();
  return runs;
}

/** The search does not read every agent's chats, nor the names given here, so what it found gets
 * the handed-over chats whose name has the words. */
export function withHandedOver(
  result: SearchResult,
  query: string,
  chats: readonly Pick<SearchHit, "session_id" | "title">[],
): SearchResult {
  if (result.state === "error" || belowSearchFloor(query)) return result;
  const words = query.normalize("NFKC").trim().toLowerCase();
  const named = new Set(result.hits.flatMap((hit) => (hit.role === "title" ? hit.session_id : [])));
  const more = chats
    .filter((chat) => !named.has(chat.session_id) && chat.title.toLowerCase().includes(words))
    .map((chat): SearchHit => ({ ...chat, role: "title", snippet: "", at: "" }));
  return { ...result, hits: [...more, ...result.hits] };
}
