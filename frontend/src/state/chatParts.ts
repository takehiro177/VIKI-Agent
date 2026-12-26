/** A chat whose agent changed, as one list of turns.
 *
 * Its parts are stretches of its agents' own sessions, oldest first, and a session stands there
 * once for each time the chat went to its agent. Every message that changed the agent has
 * `earlier`, so a session's turns are cut before each of those. The stretches are counted from
 * the session's end, because its start may not be loaded yet. */
import type { AgentProvider, ChatPart } from "../protocol";
import type { SessionView, Turn } from "./view";

export interface AgentChange {
  from: AgentProvider;
  to: AgentProvider;
  model: string | null;
}

/** What stands above the first turn of a part. */
export interface PartStart {
  change: AgentChange;
  /** The parts just above that cannot be read, oldest first: the change that began each, null for
   * the chat's first. The turn's own `earlier` quotes the last one. */
  lost: readonly (AgentChange | null)[];
  /** This part's own start cannot be read. */
  cut: boolean;
}

/** A part as this window showed it when it closed the part's session. */
export interface KeptPart {
  turns: readonly Turn[];
  whole: boolean;
}

export interface ChatTurns {
  turns: Turn[];
  /** By the id of the turn it stands above. */
  starts: ReadonlyMap<string, PartStart>;
  /** The newest part has no turn yet: what stands above its first one. */
  tail: PartStart | null;
  /** The session at the top of what is shown. */
  top: string;
  /** What to load when the reader comes to the top. `lease`: that session is not open here. */
  next: { sessionId: string; lease: boolean } | null;
  loading: boolean;
}

/** The stretch with `later` others after it. The chat's `first` part takes all before it too. */
function stretch(turns: readonly Turn[], later: number, first: boolean) {
  let end = turns.length;
  let left = later;
  for (let at = end - 1; at >= 0; at -= 1) {
    if (!turns[at]?.earlier || (left === 0 && first)) continue;
    if (left === 0) return { turns: turns.slice(at, end), begins: true };
    end = at;
    left -= 1;
  }
  return { turns: left === 0 ? turns.slice(0, end) : [], begins: false };
}

/** `whole`: nothing more of this part can be loaded. */
function readPart(
  view: SessionView | undefined,
  kept: KeptPart | undefined,
  later: number,
  first: boolean,
): { turns: readonly Turn[]; whole: boolean } {
  if (kept?.whole) return kept;
  const read = view ? stretch(view.turns, later, first) : { turns: [], begins: false };
  const whole = read.begins || Boolean(view && (view.openRefused || view.historyCursor === null));
  if (!kept) return { turns: read.turns, whole };
  // The same messages come back as other objects. What is on screen stays, and goes on upwards
  // with what stands before it. Its first message's time and words find the place.
  const from = kept.turns.findIndex((turn) => turn.user);
  const message = kept.turns[from]?.user;
  const at = read.turns.findIndex(
    ({ user }) => user && user.at === message?.at && user.text === message.text,
  );
  if (at > 0) return { turns: [...read.turns.slice(0, at), ...kept.turns.slice(from)], whole };
  return { turns: at < 0 && whole && read.turns.length ? read.turns : kept.turns, whole };
}

/** `kept` with what is loaded of the parts that `view` holds, for when its session closes here. */
export function keepParts(
  parts: readonly ChatPart[],
  view: SessionView,
  kept: readonly (KeptPart | undefined)[],
): (KeptPart | undefined)[] {
  const next = [...kept];
  let later = 0;
  for (const [index, part] of [...parts.entries()].reverse()) {
    if (part.session_id !== view.sessionId) continue;
    next[index] = readPart(view, kept[index], later, index === 0);
    later += 1;
  }
  return next;
}

const earlierTurns = new WeakMap<Turn, Turn>();

/** Saved turns count from one in every session, so an earlier part's ids carry its session. */
function earlierTurn(turn: Turn, part: ChatPart): Turn {
  let own = earlierTurns.get(turn);
  if (!own) {
    const { session_id: sessionId, provider } = part;
    own = { ...turn, id: `${sessionId}:${turn.id}`, part: { sessionId, provider } };
    earlierTurns.set(turn, own);
  }
  return own;
}

/** The turns to draw and what to load next. A part shows only when all between it and the newest
 * one is there. `kept` goes by the part's place in `parts`. */
export function chatTurns(
  parts: readonly ChatPart[],
  sessions: Readonly<Record<string, SessionView>>,
  kept: readonly (KeptPart | undefined)[] = [],
): ChatTurns {
  const last = parts.length - 1;
  const shown: { turns: Turn[]; change: AgentChange | null; cut: boolean; newest: boolean }[] = [];
  const seen = new Map<string, number>();
  let top = parts[last]?.session_id ?? "";
  let next: ChatTurns["next"] = null;
  let loading = false;
  for (const [index, part] of [...parts.entries()].reverse()) {
    const id = part.session_id;
    const view = sessions[id];
    const newest = index === last;
    const later = seen.get(id) ?? 0;
    seen.set(id, later + 1);
    const { turns, whole } =
      last === 0 && view
        ? { turns: view.turns, whole: view.historyCursor === null }
        : readPart(view, newest ? undefined : kept[index], later, index === 0);
    const own = newest ? (turns as Turn[]) : turns.map((turn) => earlierTurn(turn, part));
    if (!whole) {
      if (own.length || newest) shown.push({ turns: own, change: null, cut: false, newest });
      top = id;
      loading = view?.historyLoading ?? false;
      if (!view) next = { sessionId: id, lease: true };
      else if (typeof view.historyCursor === "string" && view.historyError !== "busy")
        next = { sessionId: id, lease: false };
      break;
    }
    const before = parts[index - 1];
    shown.push({
      turns: own,
      change: before ? { from: before.provider, to: part.provider, model: part.model } : null,
      cut: Boolean(before && turns[0] && !turns[0].earlier),
      newest,
    });
    if (turns.length) top = id;
    // The chat itself cannot be read: that is said at its top, as for any other.
    else if (newest && (view?.openRefused || view?.historyError)) break;
  }

  const [only] = shown;
  if (only && shown.length === 1 && !only.change)
    return { turns: only.turns, starts: new Map(), tail: null, top, next, loading };
  const starts = new Map<string, PartStart>();
  const turns: Turn[] = [];
  let tail: PartStart | null = null;
  let lost: (AgentChange | null)[] = [];
  for (const { turns: own, change, cut, newest } of shown.reverse()) {
    const [first] = own;
    if (!first && !newest) {
      lost.push(change);
      continue;
    }
    if (change) {
      if (first) starts.set(first.id, { change, lost, cut });
      else tail = { change, lost, cut };
    }
    lost = [];
    turns.push(...own);
  }
  return { turns, starts, tail, top, next, loading };
}
