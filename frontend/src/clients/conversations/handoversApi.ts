/** The work a chat handed to other agents, as the server records it, Stop for one of them and
 * Give for the results that wait. */
import type { AgentProvider } from "../../protocol";
import { isChatAgent } from "../../state/chatAgents";
import { boundedJson } from "../boundedResponse";

const STATES = [
  "working",
  "needs_user",
  "finished",
  "failed",
  "limit",
  "stopped",
  "interrupted",
] as const;
export type HandoverServerState = (typeof STATES)[number];

export interface HandoverEntry {
  handover: string;
  callId: string;
  /** The other chat. */
  sessionId: string;
  agent: AgentProvider;
  state: HandoverServerState;
  askedAt: string;
  doneAt: string | null;
  givenAt: string | null;
  /** Epoch seconds, only at a usage limit. */
  resetsAt: number | null;
  /** Ended, unread, and nothing gives it to the chat by itself: the card offers to. */
  held: boolean;
  /** Set for a check: the other agent reads a copy and changes nothing. */
  review?: boolean;
  /** How many files of the folder had changed when a check ended; absent while unknown. */
  moved?: number;
}

export interface Handovers {
  /** One entry per call, newest last. */
  entries: HandoverEntry[];
  /** The chat that handed this one its work, if one did. */
  askedBy: string | null;
  /** This chat was asked for a check: it reads a copy and can change nothing. */
  reads?: boolean;
}

export interface HandoversApi {
  list(sessionId: string): Promise<Handovers>;
  stop(sessionId: string, handover: string): Promise<HandoverEntry>;
  /** Sends the chat every result that waits, now. */
  give(sessionId: string): Promise<void>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const NUMBER = /^h[1-9]\d{0,3}$/;
const TIMEOUT_MS = 15_000;
const MAX_RESPONSE_BYTES = 1 << 18;

function object(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const timeOrNull = (value: unknown): value is string | null =>
  value === null || typeof value === "string";

function parseEntry(value: unknown): HandoverEntry | null {
  if (!object(value)) return null;
  const { handover, call_id, session_id, agent, asked_at, done_at, given_at, resets_at } = value;
  const state = STATES.find((known) => known === value.state);
  if (
    typeof handover !== "string" ||
    !NUMBER.test(handover) ||
    typeof call_id !== "string" ||
    typeof session_id !== "string" ||
    !UUID.test(session_id) ||
    !isChatAgent(agent) ||
    state === undefined ||
    typeof asked_at !== "string" ||
    !timeOrNull(done_at) ||
    !timeOrNull(given_at) ||
    !(resets_at === null || typeof resets_at === "number")
  )
    return null;
  return {
    handover,
    callId: call_id,
    sessionId: session_id,
    agent,
    state,
    askedAt: asked_at,
    doneAt: done_at,
    givenAt: given_at,
    resetsAt: resets_at,
    held: value.held === true,
    ...(value.role === "review" ? { review: true } : {}),
    ...(typeof value.moved === "number" ? { moved: value.moved } : {}),
  };
}

export function createHandoversApi(token: string, fetchImpl: typeof fetch = fetch): HandoversApi {
  async function request(path: string, method: "GET" | "POST"): Promise<unknown> {
    const response = await fetchImpl(path, {
      method,
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: {
        authorization: `Bearer ${token}`,
        ...(method === "POST" ? { "content-type": "application/json" } : {}),
      },
      ...(method === "POST" ? { body: "{}" } : {}),
    });
    const body = await boundedJson(response, MAX_RESPONSE_BYTES);
    if (!response.ok) throw new Error("handovers_refused");
    return body;
  }

  return {
    async list(sessionId) {
      if (!UUID.test(sessionId)) throw new Error("invalid_input");
      const raw = await request(`/api/v2/handovers/${sessionId}`, "GET");
      if (!object(raw) || !Array.isArray(raw.handovers)) throw new Error("invalid_response");
      const { asked_by: askedBy } = raw;
      return {
        entries: raw.handovers.map(parseEntry).filter((entry) => entry !== null),
        askedBy: typeof askedBy === "string" && UUID.test(askedBy) ? askedBy : null,
        ...(raw.role === "review" ? { reads: true } : {}),
      };
    },
    async stop(sessionId, handover) {
      if (!UUID.test(sessionId) || !NUMBER.test(handover)) throw new Error("invalid_input");
      const raw = await request(`/api/v2/handovers/${sessionId}/${handover}/stop`, "POST");
      const entry = parseEntry(raw);
      if (!entry) throw new Error("invalid_response");
      return entry;
    },
    async give(sessionId) {
      if (!UUID.test(sessionId)) throw new Error("invalid_input");
      await request(`/api/v2/handovers/${sessionId}/give`, "POST");
    },
  };
}
