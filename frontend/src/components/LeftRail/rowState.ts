/** Derives a session row's label and status from the session, vault and other-process observations. */
import type { SessionRow } from "../../protocol";
import { entrypointBadge } from "../../state/entrypoint";
import type { LiveNowState } from "../../state/liveNow";
import { timeLabel } from "../../state/rows";
import type { AppSnapshot } from "../../state/store";
import { presence, type SessionView, type Turn } from "../../state/view";

const WORKING_TEXT = {
  writing: "writing…",
  command: "Awaiting result",
  tool: "Using tool…",
  backgroundCommand: "Background command",
  backgroundAgent: "Background agent",
  backgroundWork: "Background work",
};
export type RowState =
  | keyof typeof WORKING_TEXT
  | "waiting"
  | "elsewhere"
  | "live"
  | "plain"
  | "offline"
  | "syncing"
  | "unavailable"
  | "testQueue";

export interface RowContext {
  app: AppSnapshot;
  /** session_id → the entrypoint of the process holding it, from vault.sessions others. */
  elsewhere: ReadonlyMap<string, string>;
}

/** The view the app holds for this row, or null when there is none or it is closed —
 * `unsavedWork()` treats a closed view the same way, for the same reason (session.py leaves a
 * closed session's last turn status as it was, so a mid-turn close must not read as held). */
function heldView(row: Pick<SessionRow, "session_id">, ctx: RowContext): SessionView | null {
  const view = ctx.app.sessions[row.session_id];
  if (!view || view.closed) return null;
  return view;
}

function pendingCall(turn: Turn): "command" | "tool" | null {
  let pending = false;
  for (const block of turn.blocks) {
    if (block.kind === "handback" && !block.done) pending = true;
    if (block.kind === "handover" && block.status === "starting") pending = true;
    if (block.kind === "message" && block.status === "asking") pending = true;
    if (block.kind !== "tools" && !(block.kind === "routing" && block.status === "running"))
      continue;
    for (const call of block.kind === "tools" ? block.rows : block.tools) {
      if (call.done) continue;
      if (
        call.command !== undefined ||
        call.tool === "Shell" ||
        call.tool === "Bash" ||
        call.tool === "PowerShell"
      )
        return "command";
      pending = true;
    }
  }
  return pending ? "tool" : null;
}

function runningState(turns: Turn[]): RowState {
  let state: RowState = "writing";
  // A steer splits the displayed turn while calls can still finish in an earlier part.
  for (let i = turns.length - 1; i >= 0; i--) {
    const turn = turns[i];
    if (!turn || turn.history || (i < turns.length - 1 && !turn.steered)) break;
    const pending = pendingCall(turn);
    if (pending === "command") return pending;
    if (pending === "tool") state = pending;
  }
  return state;
}

export function rowState(row: Pick<SessionRow, "session_id">, ctx: RowContext): RowState {
  const view = heldView(row, ctx);
  const elsewhere = ctx.elsewhere.has(row.session_id);
  if (!view) return elsewhere ? "elsewhere" : "plain";
  if (view.openRefused) return "unavailable";
  const activity = presence(view);
  if (activity === "waiting") return "waiting";
  const heldElsewhere = view.blocked || (elsewhere && activity === "idle");
  if (heldElsewhere) return "elsewhere";
  if (ctx.app.status !== "open") return "offline";
  const subscribed = view.requestId !== null || view.generation !== null;
  if (subscribed && !view.synced) return "syncing";
  if (activity === "writing" || activity === "thinking") {
    return view.synced ? runningState(view.turns) : "writing";
  }
  if (view.synced) {
    const agents = (view.background ?? 0) > 0;
    if (view.backgroundShells?.length) return agents ? "backgroundWork" : "backgroundCommand";
    if (agents) return "backgroundAgent";
  }
  return "live";
}

/** The meta line as the design draws it: an optional `.chip` badge, an optional 6px dot,
 * then text. The design never writes a literal "·" between a chip and what follows it — that
 * separator only exists in the joined string below, which the frozen contract pins. Splitting
 * the joined string back apart at the call site would make the separator load-bearing; this
 * keeps one source for the words and lets each caller take the shape it needs. */
export interface RowMetaParts {
  /** The badge's text, "" when this state has none. */
  chip: string;
  /** The badge is the dim variant — the design uses it for a session held elsewhere. */
  chipDim: boolean;
  /** The dot before the text: filled while writing, a ring while idle-live, otherwise none. */
  dot: "none" | "filled" | "ring";
  mark: LiveNowState | null;
  /** What follows the chip or the dot. */
  text: string;
}

const NO_META: RowMetaParts = { chip: "", chipDim: false, dot: "none", mark: null, text: "" };

export function rowMetaParts(
  row: SessionRow,
  state: RowState,
  ctx: RowContext,
  nowMs: number,
): RowMetaParts {
  switch (state) {
    case "unavailable":
      return { ...NO_META, text: "Unavailable" };
    case "offline":
      return { ...NO_META, text: "Offline" };
    case "syncing":
      return { ...NO_META, text: "Syncing…" };
    case "testQueue":
      return { ...NO_META, text: "Test queue" };
    case "waiting":
      return {
        ...NO_META,
        mark: "needs",
        chip: "Needs review",
        text: timeLabel(row.modified, nowMs),
      };
    case "elsewhere":
      return {
        ...NO_META,
        chip: entrypointBadge(
          heldView(row, ctx)?.blocked?.holder.entrypoint ?? ctx.elsewhere.get(row.session_id) ?? "",
        ),
        chipDim: true,
        text: "live elsewhere",
      };
    case "live": {
      const view = heldView(row, ctx);
      const turn = view?.turns.at(-1);
      const completed =
        view &&
        !view.blocked &&
        !view.error &&
        !view.rateLimit &&
        !view.compacting &&
        turn?.status === "success" &&
        turn.history === false;
      return { ...NO_META, mark: completed ? "done" : null, dot: "ring", text: "live · idle" };
    }
    case "plain":
      return NO_META;
    default:
      return { ...NO_META, mark: "working", dot: "filled", text: WORKING_TEXT[state] };
  }
}

export function rowMeta(row: SessionRow, state: RowState, ctx: RowContext, nowMs: number): string {
  const { chip, text } = rowMetaParts(row, state, ctx, nowMs);
  return [chip, text].filter(Boolean).join(" · ");
}

/** The others list as rowState wants it: session_id → entrypoint. */
export function elsewhereMap(app: AppSnapshot): ReadonlyMap<string, string> {
  const map = new Map<string, string>();
  for (const other of app.others) map.set(other.session_id, other.entrypoint);
  return map;
}
