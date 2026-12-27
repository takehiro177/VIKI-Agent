/**
 * The window's `terminal.list` subscription, the `terminal.agents`/`terminal.start` request/reply
 * calls, and the fire-and-forget `terminal.close` — all `terminal.*` frames (terminalProtocol.ts)
 * riding the one authenticated socket (SocketClient). A terminal has no chat session, so none of
 * this goes through state/viki.ts's per-session tracking.
 *
 * Rules:
 * - The list has no session id to resubscribe by, so this module resends `terminal.list`, with a
 *   fresh `request_id`, on every `onStatus("open")` (first connect and every reconnect), and
 *   accepts a `terminal.list` reply only while its `request_id` matches the one just sent.
 * - `getSnapshot().ready` turns true on the first accepted reply and stays true; `rows` keeps the
 *   last accepted list rather than emptying it while disconnected.
 * - Among accepted replies, one with a different `generation` than the held one always replaces
 *   it; one with the same `generation` is ignored unless its `seq` is greater than the held one.
 * - `message` arrives typed as the chat `ServerMessage` union, which does not include
 *   `terminal.*` shapes at all (protocol.ts), so every frame is parsed fail-closed, field by
 *   field, against terminalProtocol.ts's `TerminalFrame` before use; anything that is not a
 *   recognised `terminal.*` shape, or fails that check, is ignored, never thrown.
 * - `agents()` and `start()` each send their own request and resolve once a reply matches its own
 *   `request_id`; a disconnect, a failed send, or `timeoutMs` with no reply resolves `null`
 *   (`agents`), and for `start` `{ code: "no_answer" }` after a disconnect or
 *   `{ code: "unavailable" }` after the other two.
 */
import type { SocketClient } from "./socket";
import type { AgentRow, TerminalFrame, TerminalRow } from "./terminalProtocol";

const MAX_ABANDONED_STARTS = 16;

export interface TerminalsSnapshot {
  ready: boolean;
  supported: boolean;
  windowsBuild: number | null;
  rows: readonly TerminalRow[];
}

export interface TerminalsOptions {
  /** Bounds `agents()` and `start()` replies. Tests inject fake timers. */
  timeoutMs?: number;
}

export interface StartTerminalArgs {
  workspaceId: string;
  worktreeId: string | null;
  agent: string;
  cols: number;
  rows: number;
}

export type TerminalRefusalCode = Extract<
  TerminalFrame,
  { type: "terminal.refused" }
>["data"]["code"];

/** `no_answer`: the connection dropped, so the terminal may run. */
export type StartTerminalResult =
  | { terminalId: string }
  | { code: TerminalRefusalCode | "no_answer" };

export interface Terminals {
  getSnapshot(): TerminalsSnapshot;
  subscribe(listener: () => void): () => void;
  agents(): Promise<AgentRow[] | null>;
  start(args: StartTerminalArgs): Promise<StartTerminalResult>;
  close(terminalId: string): boolean;
}

const ACTIVITIES: ReadonlySet<string> = new Set(["working", "waiting", "idle"]);
/** Every code the server can refuse a start with; `i18n/terminals.ts` has a row for each. */
export const REFUSAL_CODES: ReadonlySet<string> = new Set([
  "unsupported_platform",
  "unknown_workspace",
  "trust_required",
  "root_unavailable",
  "unknown_worktree",
  "worktree_not_ready",
  "unknown_agent",
  "agent_not_found",
  "unsupported_path",
  "terminal_limit",
  "start_failed",
  "overloaded",
  "unavailable",
  "unknown_terminal",
]);
const UNAVAILABLE: StartTerminalResult = { code: "unavailable" };

function isTerminalRow(value: unknown): boolean {
  const row = value as Partial<TerminalRow> | null;
  return (
    typeof row === "object" &&
    row !== null &&
    typeof row.terminal_id === "string" &&
    typeof row.workspace_id === "string" &&
    (row.worktree_id === null || typeof row.worktree_id === "string") &&
    typeof row.agent === "string" &&
    typeof row.label === "string" &&
    typeof row.title === "string" &&
    (row.activity === null || ACTIVITIES.has(row.activity as string)) &&
    typeof row.failed === "boolean" &&
    (row.exit_code === null || typeof row.exit_code === "number") &&
    typeof row.ended === "boolean" &&
    typeof row.created_at === "string" &&
    typeof row.cols === "number" &&
    typeof row.rows === "number"
  );
}

function isAgentRow(value: unknown): boolean {
  const row = value as Partial<AgentRow> | null;
  return (
    typeof row === "object" &&
    row !== null &&
    typeof row.id === "string" &&
    typeof row.label === "string" &&
    typeof row.url === "string" &&
    typeof row.installed === "boolean"
  );
}

/** `message`, parsed fail-closed into one of terminalProtocol.ts's `TerminalFrame` shapes, or
 * `null` for anything else: another frame type entirely, or a `terminal.*` frame whose `data`
 * does not match its declared shape. */
function parseTerminalFrame(message: unknown): TerminalFrame | null {
  const frame = message as Record<string, unknown> | null;
  if (
    typeof frame !== "object" ||
    frame === null ||
    frame.v !== 2 ||
    frame.session_id !== "" ||
    typeof frame.generation !== "string" ||
    typeof frame.request_id !== "string" ||
    typeof frame.seq !== "number" ||
    typeof frame.data !== "object" ||
    frame.data === null
  )
    return null;
  const data = frame.data as Record<string, unknown>;
  switch (frame.type) {
    case "terminal.list":
      if (
        typeof data.supported !== "boolean" ||
        (data.windows_build !== null && typeof data.windows_build !== "number") ||
        !Array.isArray(data.terminals) ||
        !data.terminals.every(isTerminalRow)
      )
        return null;
      return frame as unknown as TerminalFrame;
    case "terminal.agents":
      if (!Array.isArray(data.agents) || !data.agents.every(isAgentRow)) return null;
      return frame as unknown as TerminalFrame;
    case "terminal.started":
      if (typeof data.terminal_id !== "string") return null;
      return frame as unknown as TerminalFrame;
    case "terminal.refused":
      if (typeof data.code !== "string" || !REFUSAL_CODES.has(data.code)) return null;
      return frame as unknown as TerminalFrame;
    default:
      return null;
  }
}

export function createTerminals(
  client: SocketClient,
  { timeoutMs = 15_000 }: TerminalsOptions = {},
): Terminals {
  let snapshot: TerminalsSnapshot = {
    ready: false,
    supported: false,
    windowsBuild: null,
    rows: [],
  };
  const listeners = new Set<() => void>();
  let listRequestId: string | null = null;
  let generation: string | null = null;
  let seq = -1;
  const pending = new Map<string, (frame: TerminalFrame | null) => void>();
  const abandoned = new Set<string>();

  function abandonStart(requestId: string): void {
    abandoned.add(requestId);
    if (abandoned.size > MAX_ABANDONED_STARTS) {
      const oldest = abandoned.values().next().value;
      if (oldest !== undefined) abandoned.delete(oldest);
    }
  }

  function commit(patch: Partial<TerminalsSnapshot>): void {
    snapshot = { ...snapshot, ...patch };
    for (const listener of [...listeners]) listener();
  }

  /** One `terminal.agents`/`terminal.start` round trip: resolves `unavailable` at once when
   * `send` fails or on `timeoutMs` with no reply, and `lost` on a disconnect; otherwise resolves what
   * `onFrame` makes of whichever `terminal.*` reply arrives matching this call's own request id. */
  function call<T>(
    send: (requestId: string) => boolean,
    onFrame: (frame: TerminalFrame) => T,
    unavailable: T,
    lost: T,
    onTimeout?: (requestId: string) => void,
  ): Promise<T> {
    const requestId = crypto.randomUUID();
    return new Promise<T>((resolve) => {
      let settled = false;
      const settle = (value: T) => {
        if (settled) return;
        settled = true;
        pending.delete(requestId);
        clearTimeout(timer);
        resolve(value);
      };
      const timer = setTimeout(() => {
        onTimeout?.(requestId);
        settle(unavailable);
      }, timeoutMs);
      pending.set(requestId, (frame) => settle(frame ? onFrame(frame) : lost));
      if (!send(requestId)) settle(unavailable);
    });
  }

  client.onStatus((status) => {
    if (status === "open") {
      listRequestId = crypto.randomUUID();
      client.send({ type: "terminal.list", request_id: listRequestId });
      return;
    }
    for (const [requestId, deliver] of [...pending]) {
      pending.delete(requestId);
      deliver(null);
    }
  });

  client.onMessage((message) => {
    const frame = parseTerminalFrame(message);
    if (!frame) return;
    if (frame.type === "terminal.list") {
      if (frame.request_id !== listRequestId) return;
      if (frame.generation === generation && frame.seq <= seq) return;
      generation = frame.generation;
      seq = frame.seq;
      commit({
        ready: true,
        supported: frame.data.supported,
        windowsBuild: frame.data.windows_build,
        rows: frame.data.terminals,
      });
      return;
    }
    // The window gave up on this start. Its reply can still arrive after the user retries.
    if (
      (frame.type === "terminal.started" || frame.type === "terminal.refused") &&
      abandoned.delete(frame.request_id)
    ) {
      if (frame.type === "terminal.started") {
        client.send({ type: "terminal.close", terminal_id: frame.data.terminal_id });
      }
      return;
    }
    pending.get(frame.request_id)?.(frame);
  });

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    agents() {
      return call<AgentRow[] | null>(
        (requestId) => client.send({ type: "terminal.agents", request_id: requestId }),
        (frame) => (frame.type === "terminal.agents" ? frame.data.agents : null),
        null,
        null,
      );
    },
    start(args) {
      return call<StartTerminalResult>(
        (requestId) =>
          client.send({
            type: "terminal.start",
            request_id: requestId,
            workspace_id: args.workspaceId,
            worktree_id: args.worktreeId,
            agent: args.agent,
            cols: args.cols,
            rows: args.rows,
          }),
        (frame) => {
          if (frame.type === "terminal.started") return { terminalId: frame.data.terminal_id };
          if (frame.type === "terminal.refused") return { code: frame.data.code };
          return UNAVAILABLE;
        },
        UNAVAILABLE,
        { code: "no_answer" },
        abandonStart,
      );
    },
    close(terminalId) {
      return client.send({ type: "terminal.close", terminal_id: terminalId });
    },
  };
}
