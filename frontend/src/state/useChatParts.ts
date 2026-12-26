/** The window's side of chatParts.ts: which sessions make one chat, and what is loaded of them.
 *
 * The session list says it for every chat it holds, and the answer to the message that changed
 * the agent before the next listing does. A chat that neither knows is asked for. */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DurableApi } from "../clients/conversations/durableApi";
import type { SessionMetadata } from "../clients/conversations/sessionMetadataApi";
import type { ChatPart, SessionRow } from "../protocol";
import { type ChatTurns, chatTurns, type KeptPart, keepParts } from "./chatParts";
import { useChildLeases } from "./handovers";
import type { RestStore } from "./rest";
import type { SessionView } from "./view";
import { useSnapshot, type Viki } from "./viki";

/** A chat of more than one part, whole. */
export interface Chat extends ChatTurns {
  /** Its newest session, with the turns of every part that is loaded. */
  view: SessionView;
}

/** What this window knows of a chat besides the list, by the chat's first session. */
interface Held {
  parts: readonly ChatPart[];
  kept: readonly (KeptPart | undefined)[];
}

type Index = ReadonlyMap<string, readonly ChatPart[]>;

/** Every session of a chat of several parts, with those parts. The longest list is the newest. */
function indexed(rows: readonly SessionRow[], held: ReadonlyMap<string, Held>): Index {
  const index = new Map<string, readonly ChatPart[]>();
  for (const { parts = [] } of [...rows, ...held.values()])
    for (const { session_id } of parts)
      if (parts.length > (index.get(session_id)?.length ?? 1)) index.set(session_id, parts);
  return index;
}

/** One item for each chat, under the session that stands for it. */
function folded<T extends { session_id: string }>(
  items: readonly T[],
  index: Index,
  more: (parts: readonly ChatPart[]) => Partial<T>,
): T[] {
  const own = new Set(items.map((item) => item.session_id));
  return items.flatMap((item) => {
    const parts = index.get(item.session_id);
    const newest = parts?.at(-1)?.session_id;
    if (!parts || !newest || newest === item.session_id) return [item];
    if (own.has(newest)) return [];
    own.add(newest);
    return [{ ...item, session_id: newest, ...more(parts) }];
  });
}

/** What a reader sees at the top: it changes once something older is there. */
function topOf(chat: Chat): string {
  const id = chat.turns[0]?.id ?? "";
  return `${id} ${chat.starts.get(id)?.lost.length ?? 0}`;
}

export function useChatParts(
  viki: Viki,
  restStore: RestStore,
  durable: Pick<DurableApi, "getChatParts">,
) {
  const { sessions } = useSnapshot(viki.store);
  const native = useSnapshot(restStore);
  const [held, setHeld] = useState<ReadonlyMap<string, Held>>(() => new Map());
  const [leased, setLeased] = useState<readonly string[]>([]);
  const chats = useMemo(() => indexed(native.sessions, held), [native.sessions, held]);

  const newestOf = useCallback((id: string) => chats.get(id)?.at(-1)?.session_id ?? id, [chats]);
  const earlier = useMemo(
    () => new Set([...chats.keys()].filter((id) => newestOf(id) !== id)),
    [chats, newestOf],
  );

  // Each chat keeps its object until one of its own sessions changes.
  const drawn = useRef(new Map<string, { of: readonly unknown[]; chat: Chat }>());
  const whole = useMemo(() => {
    const next = new Map<string, Chat>();
    for (const [id, parts] of chats) {
      const newest = sessions[id];
      if (!newest || earlier.has(id)) continue;
      const kept = held.get(parts[0]?.session_id ?? "")?.kept;
      const of = [parts, kept, ...parts.map((part) => sessions[part.session_id])];
      const before = drawn.current.get(id);
      if (before?.of.length === of.length && of.every((item, at) => item === before.of[at])) {
        next.set(id, before.chat);
        continue;
      }
      const turns = chatTurns(parts, sessions, kept);
      const view: SessionView = {
        ...newest,
        turns: turns.turns,
        historyCursor: turns.next || turns.loading ? "earlier" : null,
        historyLoading: turns.loading,
        historyError: sessions[turns.top]?.historyError ?? null,
      };
      const chat = { ...turns, view };
      next.set(id, chat);
      drawn.current.set(id, { of, chat });
    }
    return next;
  }, [chats, sessions, held, earlier]);
  /** The window's sessions, where a chat's newest one has the turns of all its parts. */
  const views = useMemo(
    () =>
      whole.size
        ? { ...sessions, ...Object.fromEntries([...whole].map(([id, { view }]) => [id, view])) }
        : sessions,
    [sessions, whole],
  );

  /** The same, without the sessions that belong to a chat which another one stands for. */
  const each = useMemo(
    () =>
      earlier.size
        ? Object.fromEntries(Object.entries(views).filter(([id]) => !earlier.has(id)))
        : views,
    [views, earlier],
  );

  // An earlier part stays open for reading as long as its chat is open here.
  const inUse = leased.filter((id) => earlier.has(id) && sessions[newestOf(id)]);
  useChildLeases(viki.actions.observeHistorySession, inUse, sessions);
  // Asked for once, until something older shows: a page may hold only what is there already.
  const wanted = useRef(new Map<string, string>());
  function load({ next }: Chat): void {
    if (!next) return;
    const { sessionId, lease } = next;
    if (!lease) viki.actions.loadOlder(sessionId);
    else setLeased((ids) => (ids.includes(sessionId) ? ids : [...ids, sessionId]));
  }
  function loadOlder(id: string): void {
    const shown = whole.get(id);
    if (!shown) {
      viki.actions.loadOlder(id);
      return;
    }
    wanted.current.set(id, topOf(shown));
    if (!shown.loading) load(shown);
  }
  useEffect(() => {
    for (const [id, top] of wanted.current) {
      const shown = whole.get(id);
      if (!shown || topOf(shown) !== top || !(shown.next || shown.loading))
        wanted.current.delete(id);
      else if (!shown.loading) load(shown);
    }
  });

  const listed = useMemo(
    () => new Set(native.sessions.map((row) => row.session_id)),
    [native.sessions],
  );
  const unknown = (id: string) => !chats.has(id) && !listed.has(id) && !held.has(id);
  const asked = useRef(new Set<string>());
  useEffect(() => {
    for (const { sessionId: id, turns } of Object.values(sessions)) {
      if (asked.current.has(id) || !unknown(id)) continue;
      // A list that leaves chats out can leave out the one that this session is a part of.
      const cut = native.sessionsStatus === "partial";
      if (!turns.some((turn) => turn.earlier || (cut && turn.history))) continue;
      asked.current.add(id);
      const answer = (parts: readonly ChatPart[]) =>
        setHeld((current) =>
          current.has(id) ? current : new Map(current).set(id, { parts, kept: [] }),
        );
      durable.getChatParts(id).then(answer, () => answer([]));
    }
  });

  // A message that changed the agent shows in a session that its chat had left: the chat went on
  // there without a send of this window's. The list says so.
  const marks = useRef(new Set<string>());
  useEffect(() => {
    for (const { sessionId, turns } of Object.values(sessions)) {
      const mark = turns.findLast((turn) => turn.earlier && !turn.history);
      const key = `${sessionId} ${mark?.id}`;
      if (!mark || marks.current.has(key)) continue;
      marks.current.add(key);
      if (earlier.has(sessionId)) void restStore.refreshSessions();
    }
  }, [sessions, earlier, restStore]);

  /** The chat of `source` goes on in the last of `parts`. What is on screen of `source` stays
   * when its session closes. */
  function changed(source: SessionView, parts: readonly ChatPart[]): void {
    const first = parts[0]?.session_id ?? "";
    setHeld((current) => {
      const kept = keepParts(parts.slice(0, -1), source, current.get(first)?.kept ?? []);
      return new Map(current).set(first, { parts, kept });
    });
  }

  const listing = useMemo(
    () =>
      chats.size
        ? {
            ...native,
            sessions: folded(native.sessions, chats, (parts) => {
              const provider = parts.at(-1)?.provider;
              return { parts, ...(provider ? { provider } : {}) };
            }),
          }
        : native,
    [native, chats],
  );
  const labels = useRef<{ of: readonly unknown[]; sessions: SessionMetadata[] }>(null);
  /** A chat keeps its label when it goes on in another session. The server moves it there. */
  function labelled<T extends { sessions: readonly SessionMetadata[] }>(metadata: T): T {
    if (!chats.size) return metadata;
    const of = [metadata.sessions, chats];
    if (!labels.current || of.some((item, index) => item !== labels.current?.of[index]))
      labels.current = { of, sessions: folded(metadata.sessions, chats, () => ({})) };
    return { ...metadata, sessions: labels.current.sessions };
  }

  return {
    listing,
    labelled,
    views,
    each,
    partsOf: (id: string) => chats.get(id),
    newestOf,
    /** Sessions that belong to a chat which another one stands for. */
    earlier,
    /** The same for a chat while it goes on with other agents. */
    keyOf: (id: string) => chats.get(id)?.[0]?.session_id ?? id,
    /** Undefined for a chat of one part. */
    chat: (id: string) => whole.get(id),
    /** Nothing says yet whether this session is part of such a chat. */
    asking: unknown,
    loadOlder,
    changed,
  };
}

export type ChatPartsOfWindow = ReturnType<typeof useChatParts>;
