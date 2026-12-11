/**
 * Helpers the scene builders share (a port of the render harness's `_kit.ts`): session frames, a
 * per-session feeder, `makeLive`, `until` and the context and limits clients. Browser-servable:
 * nothing here imports `vitest` or Node.
 * Session frames carry `request_id: ""`; frames can be sent only after `socket.open()`.
 */
import { GENERATION } from "../../../src/accept/m3b/fakes";
import type { ContextApi } from "../../../src/clients/conversations/contextApi";
import type { LimitsApi } from "../../../src/clients/conversations/limitsApi";
import type { Envelope, EventMap, ModelOption } from "../../../src/protocol";
import { HANG_GUARD_MS } from "../../../src/testing/hangGuard";

export const MODELS: ModelOption[] = [{ value: "sonnet", label: "Sonnet", description: "" }];

export interface Socketish {
  receive: (message: unknown) => void;
  open: () => void;
}

export function frame<K extends keyof EventMap>(
  sessionId: string,
  seq: number,
  type: K,
  data: EventMap[K],
): Envelope {
  return {
    v: 2,
    generation: GENERATION,
    request_id: "",
    type,
    session_id: sessionId,
    seq,
    data,
  } as Envelope;
}

function vaultSessions(seq: number, live: string[]): Envelope {
  return {
    v: 2,
    generation: GENERATION,
    request_id: "",
    type: "vault.sessions",
    session_id: "",
    seq,
    data: { others: [], live },
  } as Envelope;
}

/** The second identical report keeps the sessions live (as the unit tests do). */
export function makeLive(socket: Socketish, ids: string[]): void {
  socket.receive(vaultSessions(1, ids));
  socket.receive(vaultSessions(2, ids));
}

const USAGE = { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0 };

/** One session's frames with its own sequence counter. */
export function feeder(socket: Socketish, sessionId: string) {
  let seq = 0;
  const send = <K extends keyof EventMap>(type: K, data: EventMap[K]) =>
    socket.receive(frame(sessionId, ++seq, type, data));
  return {
    started: () =>
      send("session.started", {
        model: "sonnet",
        mode: "auto",
        effort: "low",
        commands: [],
        agents: [],
        models: MODELS,
        cli_version: "2.1.259",
        resumed: true,
      }),
    user: (text: string, at: string) => send("user.message", { text, command: "", at }),
    turnStarted: (id = "t1") => send("turn.started", { turn_id: id }),
    delta: (text: string, block = "b1") => send("text.delta", { block_id: block, text }),
    done: (text: string, block = "b1") => send("text.done", { block_id: block, text }),
    turnDone: (status: "success" | "cancelled" | "error" = "success", contextPercent?: number) =>
      send("turn.done", {
        status,
        usage: USAGE,
        context_percent: contextPercent ?? null,
        duration_ms: 1000,
      }),
  };
}

/** Resolves once `test()` holds (checked every animation frame); throws after the hang guard. */
export async function until(what: string, test: () => boolean): Promise<void> {
  const end = performance.now() + HANG_GUARD_MS;
  while (!test()) {
    if (performance.now() > end) throw new Error(`${what}: did not happen in ${HANG_GUARD_MS} ms`);
    await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  }
}

/** A context client whose report says `percent` of the window is used. */
export function contextApi(percent: number): ContextApi {
  const max = 200000;
  const used = Math.round((max * percent) / 100);
  return {
    get: async () => ({
      observed_at: new Date().toISOString(),
      total_tokens: used,
      max_tokens: max,
      raw_max_tokens: max,
      percentage: percent,
      auto_compact: { enabled: true, threshold: 180000, source: "cli" },
      categories: [
        { name: "Messages", tokens: used, kind: "used" },
        { name: "Free space", tokens: max - used, kind: "free" },
      ],
      memory_files: [],
      mcp_servers: [],
      skills: null,
      agents: [],
      reasons: {},
      hidden: { categories: 0, memory_files: 0, mcp_servers: 0, skills: 0, agents: 0 },
    }),
  };
}

/** A limits client with a five-hour reading at 37 % that resets in an hour. */
export function limitsApi(): LimitsApi {
  return {
    get: async () => {
      const resets_at = Math.floor(Date.now() / 1000) + 3600;
      return {
        observed_at: new Date().toISOString(),
        status: "allowed",
        limiting: "five_hour",
        utilization: 0.37,
        resets_at,
        windows: { five_hour: { utilization: 0.37, resets_at }, seven_day: null },
      };
    },
  };
}
