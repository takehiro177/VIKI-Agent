/**
 * The voice client. The server keeps one capture slot for the whole app and frees it before it
 * closes a socket (`voice_socket_route`); a socket that connects while an earlier one still holds
 * the slot is closed 1013 (busy). One api serves one window, whose message boxes can hand the mic
 * to each other, so its sockets connect in turn: a new socket waits until each earlier socket of
 * this api has closed, and one closed while it waits never connects.
 */

import { boundedJson } from "../clients/boundedResponse";
import { type DictationWebSocket, openDictationSocket } from "./dictationSocket";
import type {
  CaptureFactory,
  DictationApi,
  DictationSetup,
  DictationSetupModel,
  DictationSetupState,
  HandsFreeReportEvent,
  Microphone,
  VoiceFallback,
  VoiceState,
  VoiceStatus,
} from "./dictationTypes";

// The wire format is the server's voice routes (`/api/v2/voice`, `/api/v2/voice/fallback/clear`,
// `/api/v2/voice/setup`, `/api/v2/voice/setup/install`, `/api/v2/voice/setup/cancel`).
const TIMEOUT = 15_000;
const STATUS_MAX = 64 * 1024;
const STATES: readonly unknown[] = [
  "ready",
  "setup_needed",
  "backend_missing",
  "engine_unavailable",
];
const STATUS_KEYS = [
  "state",
  "running",
  "model",
  "backend",
  "device",
  "languages",
  "language",
  "language_unavailable",
  "models",
  "backends",
  "fallback",
  "cpu_model",
  "slow_on_cpu",
];

/** The server's typed code, or "unavailable" when the answer carries none. */
export class DictationApiError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
export interface DictationApiDeps {
  workletUrl: string;
  startCapture: CaptureFactory;
  microphones(): Promise<Microphone[]>;
  location?: Pick<Location, "protocol" | "host">;
  createSocket?: (url: string) => DictationWebSocket;
}

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const str = (value: unknown): value is string => typeof value === "string";
const strings = (value: unknown): value is string[] => Array.isArray(value) && value.every(str);
const int = (value: unknown): value is number =>
  typeof value === "number" && Number.isInteger(value);
const unavailable = () => new DictationApiError("unavailable");
const exactKeys = (row: Record<string, unknown>, keys: string[]) => {
  const have = Object.keys(row);
  return have.length === keys.length && keys.every((key) => key in row);
};
const SETUP_STATES: readonly unknown[] = [
  "not_installed",
  "installing",
  "install_failed",
  "installed",
];

function parseFallback(value: unknown): VoiceFallback | null {
  if (value === null) return null;
  const row = record(value);
  if (
    !row ||
    !exactKeys(row, ["backend", "code", "detail"]) ||
    !str(row.backend) ||
    !str(row.code) ||
    !(row.detail === null || str(row.detail))
  )
    throw unavailable();
  return { backend: row.backend, code: row.code, detail: row.detail };
}

function parseStatus(answer: Record<string, unknown>): VoiceStatus {
  const row = record(answer.voice);
  if (
    !exactKeys(answer, ["voice"]) ||
    !row ||
    !exactKeys(row, STATUS_KEYS) ||
    !STATES.includes(row.state) ||
    typeof row.running !== "boolean" ||
    !(row.model === null || str(row.model)) ||
    !str(row.backend) ||
    !(row.device === null || str(row.device)) ||
    !strings(row.languages) ||
    !str(row.language) ||
    typeof row.language_unavailable !== "boolean" ||
    !strings(row.models) ||
    !strings(row.backends) ||
    !(row.cpu_model === null || str(row.cpu_model)) ||
    typeof row.slow_on_cpu !== "boolean"
  )
    throw unavailable();
  return {
    state: row.state as VoiceState,
    running: row.running,
    model: row.model,
    backend: row.backend,
    device: row.device,
    languages: row.languages,
    language: row.language,
    language_unavailable: row.language_unavailable,
    models: row.models,
    backends: row.backends,
    fallback: parseFallback(row.fallback),
    cpu_model: row.cpu_model,
    slow_on_cpu: row.slow_on_cpu,
  };
}

/** The setup model's progress; the server's one step is always "model" (unlike the natural-voices
 * pack's multi-step `{step, done, total}`), so the client type drops `step` once it's checked. */
function parseSetupProgress(value: unknown): { done: number; total: number } | null {
  if (value === null) return null;
  const row = record(value);
  if (
    !row ||
    !exactKeys(row, ["step", "done", "total"]) ||
    row.step !== "model" ||
    !int(row.done) ||
    row.done < 0 ||
    !int(row.total) ||
    row.total < row.done
  )
    throw unavailable();
  return { done: row.done, total: row.total };
}

function parseSetupModel(value: unknown): DictationSetupModel {
  const row = record(value);
  if (
    !row ||
    !exactKeys(row, ["model", "state", "error", "progress", "download_bytes"]) ||
    !str(row.model) ||
    !SETUP_STATES.includes(row.state) ||
    !(row.error === null || str(row.error)) ||
    !int(row.download_bytes)
  )
    throw unavailable();
  return {
    model: row.model,
    state: row.state as DictationSetupState,
    error: row.error as string | null,
    progress: parseSetupProgress(row.progress),
    downloadBytes: row.download_bytes,
  };
}

function parseSetup(answer: Record<string, unknown>): DictationSetup {
  const row = record(answer.setup);
  if (
    !exactKeys(answer, ["setup"]) ||
    !row ||
    !exactKeys(row, ["models", "free_bytes"]) ||
    !Array.isArray(row.models) ||
    !(row.free_bytes === null || int(row.free_bytes))
  )
    throw unavailable();
  return {
    models: row.models.map(parseSetupModel),
    freeBytes: row.free_bytes as number | null,
  };
}

export function createDictationApi(token: string, deps: DictationApiDeps): DictationApi {
  // This api's sockets that have not closed yet, and a promise that settles once each has closed.
  let unclosed = 0;
  let allClosed = Promise.resolve();
  async function call(
    method: "GET" | "POST",
    url: string,
    body: string | undefined,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    if (signal?.aborted) throw new Error("cancelled");
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, TIMEOUT);
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    if (body !== undefined) headers["content-type"] = "application/json";
    try {
      const response = await fetch(url, {
        method,
        signal: controller.signal,
        headers,
        ...(body !== undefined ? { body } : {}),
      });
      const answer = record(await boundedJson(response, STATUS_MAX).catch(() => null));
      if (response.ok && answer) return answer;
      // A refusal carries {error: {code, message}}; the code alone is acted on.
      const error = record(answer?.error);
      throw error && str(error.code) && error.code
        ? new DictationApiError(error.code)
        : unavailable();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }
  return {
    status: (signal) => call("GET", "/api/v2/voice", undefined, signal).then(parseStatus),
    clearFallback: (signal) =>
      call("POST", "/api/v2/voice/fallback/clear", "{}", signal).then(parseStatus),
    socket(handlers) {
      const where = deps.location ?? window.location;
      const scheme = where.protocol === "https:" ? "wss" : "ws";
      const after = unclosed > 0 ? allClosed : undefined;
      const { promise: closed, resolve: settle } = Promise.withResolvers<void>();
      const socket = openDictationSocket(
        // `heard=1`: this window understands `heard`, which the server keeps from older ones.
        `${scheme}://${where.host}/ws/voice?heard=1`,
        token,
        {
          ...handlers,
          closed(code) {
            unclosed -= 1;
            settle();
            handlers.closed(code);
          },
        },
        deps.createSocket,
        after,
      );
      unclosed += 1;
      allClosed = after ? after.then(() => closed) : closed;
      return socket;
    },
    startCapture: deps.startCapture,
    microphones: deps.microphones,
    workletUrl: deps.workletUrl,
    report(event: HandsFreeReportEvent, code: string) {
      fetch("/api/v2/voice/handsfree/report", {
        method: "POST",
        headers: {
          authorization: `Bearer ${token}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({ event, code }),
      }).catch(() => undefined);
    },
    setup: {
      status: (signal) => call("GET", "/api/v2/voice/setup", undefined, signal).then(parseSetup),
      install: (model) =>
        call("POST", "/api/v2/voice/setup/install", JSON.stringify({ model }), undefined).then(
          parseSetup,
        ),
      cancel: () => call("POST", "/api/v2/voice/setup/cancel", "{}", undefined).then(parseSetup),
    },
  };
}
