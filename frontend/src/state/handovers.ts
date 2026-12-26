/** What a handover card says. The other chat itself says how its work goes while it is live; the
 * server's record says it otherwise, and wins over what the asking chat's transcript says. */
import { useEffect, useRef, useSyncExternalStore } from "react";
import type { HandoverEntry, HandoversApi } from "../clients/conversations/handoversApi";
import { formatResetTime } from "../components/Cards/ErrorCard";
import { type HandoverState, refusedLine } from "../components/Handover/words";
import { tf } from "../i18n/t";
import { agentLabel, isChatAgent } from "./chatAgents";
import { chatLine, cutLine } from "./liveNow";
import { toolLine } from "./runGroups";
import { noteLine } from "./threadPosts";
import type { HandbackBlock, HandoverBlock, SessionView, Turn } from "./view";
import type { Actions } from "./viki";

export interface HandoversStore {
  subscribe(listener: () => void): () => void;
  /** By asking chat. */
  snapshot(): ReadonlyMap<string, readonly HandoverEntry[]>;
  refresh(parentId: string): Promise<void>;
  stop(parentId: string, handover: string): Promise<void>;
  give(parentId: string): Promise<void>;
  /** The chat that handed `sessionId` its work, from that chat's own last read; undefined until
   * it was read. */
  askedBy(sessionId: string): string | null | undefined;
  /** Whether `sessionId` was asked for a check, from its own last read. */
  reads(sessionId: string): boolean;
}

export function createHandoversStore(api: HandoversApi): HandoversStore {
  let entries: ReadonlyMap<string, readonly HandoverEntry[]> = new Map();
  const askers = new Map<string, string | null>();
  const readers = new Set<string>();
  const listeners = new Set<() => void>();
  const reading = new Set<string>();
  const stale = new Set<string>();

  function set(parentId: string, next: readonly HandoverEntry[]): void {
    entries = new Map(entries).set(parentId, next);
    for (const listener of [...listeners]) listener();
  }

  async function refresh(parentId: string): Promise<void> {
    // One read at a time per chat; a change during it asks for one more.
    if (reading.has(parentId)) {
      stale.add(parentId);
      return;
    }
    reading.add(parentId);
    try {
      do {
        stale.delete(parentId);
        const read = await api.list(parentId);
        askers.set(parentId, read.askedBy);
        if (read.reads) readers.add(parentId);
        set(parentId, read.entries);
      } while (stale.has(parentId));
    } catch {
      // The cards keep what they had; the next change reads again.
    } finally {
      reading.delete(parentId);
    }
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => entries,
    refresh,
    async stop(parentId, handover) {
      const entry = await api.stop(parentId, handover);
      const rest = entries.get(parentId) ?? [];
      set(
        parentId,
        rest.map((item) => (item.callId === entry.callId ? entry : item)),
      );
    },
    async give(parentId) {
      try {
        await api.give(parentId);
      } finally {
        // Refused or not, what waits may have changed.
        await refresh(parentId);
      }
    },
    askedBy: (sessionId) => askers.get(sessionId),
    reads: (sessionId) => readers.has(sessionId),
  };
}

export const handoverBlocks = (view: SessionView): HandoverBlock[] =>
  view.turns.flatMap((turn) => turn.blocks.filter((block) => block.kind === "handover"));

export const isOpenEntry = (entry: HandoverEntry): boolean =>
  entry.state === "working" || entry.state === "needs_user";

/** The server gives a chat its results before the first of these, or before the second when it
 * has to start the chat's agent for it. */
const REREADS_MS = [3_000, 30_000];

/** An ask that has ended, unread, with nothing yet saying whether the chat gets it by itself. */
function justEnded(entry: HandoverEntry, child: SessionView | undefined): boolean {
  if (entry.givenAt !== null || entry.held || entry.state === "stopped") return false;
  if (!isOpenEntry(entry)) return true;
  const live = liveState(child);
  return live === "finished" || live === "failed";
}

const turnKeys = new WeakMap<Turn, readonly string[]>();

/** Kept per turn: a turn that did not change is the same object, and every update asks again. */
function turnKey(turn: Turn): readonly string[] {
  let key = turnKeys.get(turn);
  if (!key) {
    key = turn.blocks.flatMap((block) =>
      block.kind === "handover" || block.kind === "handback"
        ? [`${block.id}:${"status" in block ? block.status : block.done}:${turn.status}`]
        : [],
    );
    // Its line needs the record even when no call of this chat is loaded.
    if (turn.returned) key = [`${turn.id}:returned:${turn.status}`, ...key];
    turnKeys.set(turn, key);
  }
  return key;
}

/** Changes whenever the record may have: a handover appears or is answered, its turn ends, or the
 * other chat's turn or background work ends or closes. */
export function recordKey(
  view: SessionView,
  entries: readonly HandoverEntry[],
  sessions: Readonly<Record<string, SessionView | undefined>>,
  /** The chat handed work over, whether or not a card of it is loaded. */
  asks = false,
  /** The list says that it was handed its work itself; its first message may not be loaded. */
  handed = false,
): string {
  const parts = view.turns.flatMap(turnKey);
  // A chat that was handed its work is read once, for the way back.
  if (parts.length === 0 && !asks) return handed || view.turns[0]?.user?.fromAgent ? "asked" : "";
  // A message sent into a reply splits it: the part that ends may hold no handover.
  parts.push(`${view.turns.at(-1)?.status}`);
  const children = new Set([
    ...entries.map((entry) => entry.sessionId),
    ...handoverBlocks(view).map((block) => block.childId),
  ]);
  for (const id of children) {
    const child = sessions[id];
    if (child?.synced)
      parts.push(`${id}:${liveState(child)}:${child.turns.at(-1)?.status}:${child.closed}`);
  }
  return parts.join("|");
}

/** How the other chat goes right now; null when it cannot tell. */
export function liveState(
  child: SessionView | undefined,
): "needs" | "working" | "finished" | "failed" | "stopped" | null {
  if (!child || child.closed) return null;
  if (child.cards.length > 0) return "needs";
  const last = child.turns.at(-1);
  if (!last) return null;
  if (last.status === "running" || (child.background ?? 0) > 0 || (child.steers?.length ?? 0) > 0)
    return "working";
  // A turn read from history keeps no status, so it says nothing about how it ended.
  if (last.history) return null;
  if (last.status === "success") return "finished";
  return last.status === "error" ? "failed" : "stopped";
}

/** The part of the other chat that answers one ask. */
export interface ChildWork {
  task: string;
  /** The last five tool steps, oldest first. */
  steps: string[];
  result: string;
  files?: { count: number; added: number; removed: number };
}

const DIFF_TAIL = /^\+(\d+)(?: −(\d+))?$/;

export function childWork(
  child: SessionView,
  entries: readonly HandoverEntry[],
  callId: string,
): ChildWork {
  const asks = child.turns.flatMap((turn, index) => (turn.user?.fromAgent ? [index] : []));
  const calls = entries.filter((entry) => entry.sessionId === child.sessionId);
  const at = calls.findIndex((entry) => entry.callId === callId);
  // Counted from the end: older history may not be loaded, down to an ask's last words (-1) or
  // nothing of it.
  const nth = at < 0 ? asks.length - 1 : asks.length - calls.length + at;
  const end = nth < -1 ? 0 : (asks[nth + 1] ?? child.turns.length);
  const doneAt = Date.parse(calls[at]?.doneAt ?? "");
  let turns: Turn[] = child.turns.slice(asks[nth] ?? 0, end);
  // What the user writes there once the work has ended is their own talk with that agent.
  const talk = turns.findIndex((turn) => Date.parse(turn.user?.at ?? "") > doneAt);
  if (talk >= 0) turns = turns.slice(0, talk);
  const blocks = turns.flatMap((turn) => turn.blocks);
  const rows = blocks.flatMap((block) =>
    block.kind === "tools" ? block.rows : block.kind === "routing" ? block.tools : [],
  );
  const changed = new Set<string>();
  let added = 0;
  let removed = 0;
  for (const row of rows) {
    const diff = DIFF_TAIL.exec(row.row.tail);
    if (!diff) continue;
    changed.add(row.row.rest);
    added += Number(diff[1]);
    removed += Number(diff[2] ?? 0);
  }
  return {
    task: nth === -1 && asks.length > 0 ? "" : (turns[0]?.user?.text ?? ""),
    steps: rows.slice(-5).map(toolLine),
    result: blocks.findLast((block) => block.kind === "text")?.text ?? "",
    ...(changed.size > 0 ? { files: { count: changed.size, added, removed } } : {}),
  };
}

/** The last state a later `handover_result` in this chat read for `number`. */
function readBack(view: SessionView | undefined, number: string): HandoverState | null {
  if (!view || number === "") return null;
  const states = view.turns.flatMap((turn) =>
    turn.blocks.flatMap((block) => (block.kind === "handback" ? block.states : [])),
  );
  const state = states.findLast((item) => item.handover === number)?.state;
  return state === undefined ? null : cardStateOf(state);
}

export const cardStateOf = (state: string): HandoverState =>
  state === "needs_user" ? "needs" : (state as HandoverState);

export interface CardFacts {
  /** null: nothing here says how it went. */
  state: HandoverState | null;
  line: string;
  startedAt: string | null;
  endedAt: string | null;
}

/** How the reply that `turn` is a part of goes: a message sent into it splits it, and its last
 * part ends with it. */
function replyStatus(turn: Turn, parent: SessionView | undefined): Turn["status"] {
  const turns = parent?.turns ?? [];
  let at = turns.findIndex((item) => item.id === turn.id);
  while (at >= 0 && turns[at]?.steered && turns[at + 1]) at += 1;
  return (turns[at] ?? turn).status;
}

export function cardFacts(
  block: HandoverBlock,
  turn: Turn,
  parent: SessionView | undefined,
  entry: HandoverEntry | undefined,
  child: SessionView | undefined,
  work: ChildWork | undefined,
): CardFacts {
  const times = { startedAt: entry?.askedAt ?? null, endedAt: entry?.doneAt ?? null };
  const live = liveState(child);
  const reply = replyStatus(turn, parent);
  let state: HandoverState | null;
  if (entry) {
    state = isOpenEntry(entry) ? (live ?? cardStateOf(entry.state)) : cardStateOf(entry.state);
  } else if (block.status === "refused") {
    state = !block.refusal && reply === "cancelled" ? "stopped" : "refused";
  } else if (block.status === "starting") {
    const asks = parent?.cards.some((card) => card.data.tool_use_id === block.id);
    state = asks
      ? "needs"
      : reply === "running"
        ? "starting"
        : reply === "cancelled"
          ? "stopped"
          : "failed";
  } else {
    state = live ?? readBack(parent, block.handover) ?? (reply === "running" ? "working" : null);
  }
  let line = "";
  if (state === "refused") line = refusedLine(block.refusal, block.agent);
  else if (state === "limit" && entry?.resetsAt) {
    line = tf("handover.resets", { time: formatResetTime(entry.resetsAt * 1000, Date.now()) });
  } else if (child && (state === "needs" || state === "working" || state === "failed")) {
    line = cutLine(chatLine(child));
    if (child.cards[0]?.kind === "question") line = tf("handover.asks", { question: line });
  } else if (state === "finished") line = noteLine(work?.result ?? "");
  return { state, line, ...times };
}

export interface HandbackFacts {
  id: string;
  agent: string;
  title: string;
  state: HandoverState;
  startedAt: string | null;
  endedAt: string | null;
}

/** The id of the line at the top of a turn the app opened because handed-over work ended. */
export const returnedId = (turn: Turn): string => `returned:${turn.id}`;

/** The handovers asked for before `block` stands in the chat. */
function askedBefore(parent: SessionView, block: HandbackBlock): HandoverBlock[] {
  const before: HandoverBlock[] = [];
  for (const turn of parent.turns) {
    if (returnedId(turn) === block.id) return before;
    for (const item of turn.blocks) {
      if (item.kind === "handback" && item.id === block.id) return before;
      if (item.kind === "handover") before.push(item);
    }
  }
  return before;
}

/** Who a `handover_result` call waits for, and after it, what it brought back. A follow-up keeps
 * its handover's number, so a call reads the newest ask made before it. */
export function handbackFacts(
  block: HandbackBlock,
  parent: SessionView,
  entries: readonly HandoverEntry[],
  sessions: Readonly<Record<string, SessionView | undefined>>,
): HandbackFacts[] {
  const before = askedBefore(parent, block);
  const named = block.done
    ? block.states.map((item) => [item.handover, cardStateOf(item.state)] as const)
    : [...new Set([...entries.filter(isOpenEntry).map((entry) => entry.handover)])].map(
        (number) => [number, null] as const,
      );
  return named.map(([number, ended]) => {
    const call = before.findLast((item) => item.handover === number);
    const entry =
      entries.find((item) => item.callId === call?.id) ??
      entries.findLast((item) => item.handover === number);
    const live = liveState(sessions[entry?.sessionId ?? call?.childId ?? ""]);
    const agent = entry?.agent ?? call?.agent ?? "";
    return {
      id: number,
      agent,
      // The call may stand in a part of the chat that is not loaded.
      title: call?.title ?? (isChatAgent(agent) ? agentLabel(agent) : agent),
      state: ended ?? live ?? (entry ? cardStateOf(entry.state) : "working"),
      startedAt: entry?.askedAt ?? null,
      endedAt: entry?.doneAt ?? null,
    };
  });
}

/** Keeps the chats `ids` observed while the caller is mounted. A chat that closes leaves the
 * window's store, so it is observed again, for its history. */
export function useChildLeases(
  observe: Actions["observeHistorySession"],
  ids: readonly string[],
  sessions: Readonly<Record<string, SessionView | undefined>>,
): void {
  const leases = useRef(new Map<string, () => void>());
  useEffect(() => {
    for (const [id, release] of leases.current) {
      if (ids.includes(id)) continue;
      leases.current.delete(id);
      release();
    }
    if (!observe) return;
    for (const id of ids) {
      if (leases.current.has(id) && sessions[id]) continue;
      leases.current.get(id)?.();
      leases.current.set(id, observe(id));
    }
  });
  useEffect(
    () => () => {
      for (const release of leases.current.values()) release();
      leases.current.clear();
    },
    [],
  );
}

/** The records, each also under the session its chat goes on in. The server moves the work there
 * with the message that changes the agent; until that is read here, the last session's record says
 * how the work goes. */
export function movedRecords(
  records: ReadonlyMap<string, readonly HandoverEntry[]>,
  newestOf: (sessionId: string) => string,
): ReadonlyMap<string, readonly HandoverEntry[]> {
  const moved = new Map<string, readonly HandoverEntry[]>();
  for (const [id, entries] of records) {
    const newest = newestOf(id);
    if (entries.length && !records.get(newest)?.length) moved.set(newest, entries);
  }
  return moved.size ? new Map([...records, ...moved]) : records;
}

/** For the window as a whole: reads each chat's record when it may have changed, and keeps the
 * other chats that still work observed. */
export function useHandoverSync(
  store: HandoversStore | null,
  observe: Actions["observeHistorySession"],
  sessions: Readonly<Record<string, SessionView | undefined>>,
  /** Each handed-over chat's asking chat. */
  askers: ReadonlyMap<string, string> = NOBODY,
): void {
  const records = useSyncExternalStore(
    store?.subscribe ?? noSubscribe,
    store?.snapshot ?? noRecords,
  );
  const keys = useRef(new Map<string, string>());
  useEffect(() => {
    if (!store) return;
    const asks = new Set(askers.values());
    for (const view of Object.values(sessions)) {
      if (!view?.synced) continue;
      const { sessionId } = view;
      const own = records.get(sessionId) ?? [];
      const key = recordKey(view, own, sessions, asks.has(sessionId), askers.has(sessionId));
      if (key === "" || keys.current.get(view.sessionId) === key) continue;
      keys.current.set(view.sessionId, key);
      void store.refresh(view.sessionId);
    }
  }, [store, records, sessions, askers]);
  const open = [...records].flatMap(([parent, entries]) =>
    sessions[parent] && !sessions[parent]?.closed ? entries.filter(isOpenEntry) : [],
  );
  useChildLeases(observe, [...new Set(open.map((entry) => entry.sessionId))], sessions);
  // Results the app does not send send no event: an idle chat's record is read again.
  const reread = useRef(new Set<string>());
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(() => {
    if (!store) return;
    for (const [parentId, entries] of records) {
      const last = sessions[parentId]?.turns.at(-1);
      if (!last || last.status === "running") continue;
      for (const entry of entries) {
        const key = `${parentId}:${entry.callId}:${last.id}`;
        if (reread.current.has(key) || !justEnded(entry, sessions[entry.sessionId])) continue;
        reread.current.add(key);
        for (const delay of REREADS_MS)
          timers.current.push(setTimeout(() => void store.refresh(parentId), delay));
      }
    }
  }, [store, records, sessions]);
  useEffect(() => () => timers.current.forEach(clearTimeout), []);
}

export const NO_RECORDS: ReadonlyMap<string, readonly HandoverEntry[]> = new Map();
const NOBODY: ReadonlyMap<string, string> = new Map();
const noRecords = () => NO_RECORDS;
const noSubscribe = () => () => {};
