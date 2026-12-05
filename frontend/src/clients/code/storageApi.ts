import { boundedJson } from "../boundedResponse";

// The wire format is the server's storage report and its two-step reclaim
// (`GET /api/v2/storage`, `POST /api/v2/storage/reclaim/preview`, `POST /api/v2/storage/reclaim`).
// They answer only the window's own token. The server sends no path, and none is read here: every
// field is checked, and only the named ones are kept.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ID = /^[A-Za-z0-9._-]{1,128}$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const REASON = /^[a-z_]+$/;
const BODY_MAX = 256 * 1024;
const READ_TIMEOUT = 15_000;
const PREVIEW_TIMEOUT = 150_000;
const RECLAIM_TIMEOUT = 600_000;

/** The refusal codes the server names for these routes (`storage_api.py`). A code not listed here
 * still arrives as that code. */
export const STORAGE_REFUSALS = [
  "reclaim_expired",
  "reclaim_busy",
  "invalid_body",
  "invalid_query",
  "unauthorized",
  "forbidden_origin",
  "overloaded",
  "unavailable",
] as const;

export type StorageRowState = "measured" | "incomplete" | "pending";
export interface StorageWorktreeJson {
  worktree_id: string;
  workspace_id: string;
  in_home: boolean;
  tree_bytes: number | null;
  scratch_bytes: number | null;
  measured_at: string | null;
  state: StorageRowState;
}
export interface StorageJson {
  measured_at: string | null;
  measuring: boolean;
  work_home: {
    bytes: number | null;
    complete: boolean;
    free_bytes: number | null;
    floor_bytes: number;
    budget_bytes: number | null;
    over_budget: boolean;
  };
  session_temp: { bytes: number | null; folders: number };
  worktrees: StorageWorktreeJson[];
}
export interface ReclaimEntryJson {
  name: string;
  bytes: number;
}
export interface ReclaimTreeJson {
  worktree_id: string;
  workspace_id: string;
  bytes: number;
  entries: ReclaimEntryJson[];
  more: number;
}
export interface ReclaimSkipJson {
  worktree_id: string;
  reason: string;
}
/** `token` and `expires_at` are null together: nothing is reclaimable. */
export interface ReclaimPreviewJson {
  token: string | null;
  expires_at: string | null;
  bytes: number;
  worktrees: ReclaimTreeJson[];
  skipped: ReclaimSkipJson[];
}
export type ReclaimOutcomeJson =
  | {
      worktree_id: string;
      outcome: "reclaimed" | "partial";
      bytes: number;
      deleted: number;
      left: number;
    }
  | {
      worktree_id: string;
      outcome: "skipped";
      reason: string;
      bytes: number;
      deleted: number;
      left: number;
    };
export interface ReclaimJson {
  bytes: number;
  worktrees: ReclaimOutcomeJson[];
}

/** The server's typed code, "not_found" for a 404 or 405 that carries none (an older server),
 * "unavailable", or "timed_out" when the client's own wait for an answer ran out. */
export class StorageApiError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
export interface StorageApi {
  read(signal?: AbortSignal): Promise<StorageJson>;
  preview(signal?: AbortSignal): Promise<ReclaimPreviewJson>;
  reclaim(token: string, signal?: AbortSignal): Promise<ReclaimJson>;
}

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const str = (value: unknown): value is string => typeof value === "string";
const unavailable = () => new StorageApiError("unavailable");
const count = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;
const countOrNull = (value: unknown): value is number | null => value === null || count(value);
const time = (value: unknown): value is string => str(value) && Number.isFinite(Date.parse(value));
const id = (value: unknown): value is string => str(value) && ID.test(value);
const uuid = (value: unknown): value is string => str(value) && UUID.test(value);
const list = (value: unknown): unknown[] => {
  if (!Array.isArray(value)) throw unavailable();
  return value;
};
const need = <T>(value: T | null): T => {
  if (value === null) throw unavailable();
  return value;
};

function parseRow(raw: unknown): StorageWorktreeJson {
  const r = need(record(raw));
  const { state } = r;
  if (
    !uuid(r.worktree_id) ||
    !id(r.workspace_id) ||
    typeof r.in_home !== "boolean" ||
    !(state === "measured" || state === "incomplete" || state === "pending") ||
    !countOrNull(r.tree_bytes) ||
    !countOrNull(r.scratch_bytes) ||
    !(r.measured_at === null || time(r.measured_at))
  )
    throw unavailable();
  // Sizes and the time arrive only with a measured row; its scratch may be unknown.
  if (state === "measured") {
    if (r.tree_bytes === null || r.measured_at === null) throw unavailable();
  } else if (r.tree_bytes !== null || r.scratch_bytes !== null || r.measured_at !== null) {
    throw unavailable();
  }
  return {
    worktree_id: r.worktree_id,
    workspace_id: r.workspace_id,
    in_home: r.in_home,
    tree_bytes: r.tree_bytes,
    scratch_bytes: r.scratch_bytes,
    measured_at: r.measured_at,
    state,
  };
}

function parseStorage(answer: Record<string, unknown>): StorageJson {
  const home = need(record(answer.work_home));
  const temp = need(record(answer.session_temp));
  if (
    !(answer.measured_at === null || time(answer.measured_at)) ||
    typeof answer.measuring !== "boolean" ||
    !countOrNull(home.bytes) ||
    typeof home.complete !== "boolean" ||
    !countOrNull(home.free_bytes) ||
    !count(home.floor_bytes) ||
    !countOrNull(home.budget_bytes) ||
    typeof home.over_budget !== "boolean" ||
    !countOrNull(temp.bytes) ||
    !count(temp.folders)
  )
    throw unavailable();
  return {
    measured_at: answer.measured_at,
    measuring: answer.measuring,
    work_home: {
      bytes: home.bytes,
      complete: home.complete,
      free_bytes: home.free_bytes,
      floor_bytes: home.floor_bytes,
      budget_bytes: home.budget_bytes,
      over_budget: home.over_budget,
    },
    session_temp: { bytes: temp.bytes, folders: temp.folders },
    worktrees: list(answer.worktrees).map(parseRow),
  };
}

function parseEntry(raw: unknown): ReclaimEntryJson {
  const r = need(record(raw));
  if (!str(r.name) || !r.name || !count(r.bytes)) throw unavailable();
  return { name: r.name, bytes: r.bytes };
}

function parseTree(raw: unknown): ReclaimTreeJson {
  const r = need(record(raw));
  if (!uuid(r.worktree_id) || !id(r.workspace_id) || !count(r.bytes) || !count(r.more))
    throw unavailable();
  return {
    worktree_id: r.worktree_id,
    workspace_id: r.workspace_id,
    bytes: r.bytes,
    entries: list(r.entries).map(parseEntry),
    more: r.more,
  };
}

function parseSkip(raw: unknown): ReclaimSkipJson {
  const r = need(record(raw));
  if (!uuid(r.worktree_id) || !str(r.reason) || !REASON.test(r.reason)) throw unavailable();
  return { worktree_id: r.worktree_id, reason: r.reason };
}

function parsePreview(answer: Record<string, unknown>): ReclaimPreviewJson {
  const { token, expires_at: expires } = answer;
  const withToken = str(token) && TOKEN.test(token) && time(expires);
  if (!withToken && !(token === null && expires === null)) throw unavailable();
  if (!count(answer.bytes)) throw unavailable();
  return {
    token: withToken ? token : null,
    expires_at: withToken ? expires : null,
    bytes: answer.bytes,
    worktrees: list(answer.worktrees).map(parseTree),
    skipped: list(answer.skipped).map(parseSkip),
  };
}

function parseOutcome(raw: unknown): ReclaimOutcomeJson {
  const r = need(record(raw));
  if (!uuid(r.worktree_id) || !count(r.bytes) || !count(r.deleted) || !count(r.left))
    throw unavailable();
  const same = { worktree_id: r.worktree_id, bytes: r.bytes, deleted: r.deleted, left: r.left };
  if (r.outcome === "reclaimed" || r.outcome === "partial") return { ...same, outcome: r.outcome };
  if (r.outcome === "skipped" && str(r.reason) && REASON.test(r.reason))
    return { ...same, outcome: "skipped", reason: r.reason };
  throw unavailable();
}

function parseReclaim(answer: Record<string, unknown>): ReclaimJson {
  if (!count(answer.bytes)) throw unavailable();
  return { bytes: answer.bytes, worktrees: list(answer.worktrees).map(parseOutcome) };
}

export function createStorageApi(token: string, fetchImpl: typeof fetch = fetch): StorageApi {
  async function send(
    path: string,
    body: unknown,
    timeout: number,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    if (signal?.aborted) throw new Error("cancelled");
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      abort();
    }, timeout);
    try {
      const response = await fetchImpl(path, {
        method: body === undefined ? "GET" : "POST",
        signal: controller.signal,
        headers:
          body === undefined
            ? { authorization: `Bearer ${token}` }
            : { authorization: `Bearer ${token}`, "content-type": "application/json" },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const answer = record(await boundedJson(response, BODY_MAX).catch(() => null));
      if (response.ok && answer) return answer;
      // A refusal carries {error: {code, message}}; the code alone is acted on.
      const error = record(answer?.error);
      if (error && str(error.code) && error.code) throw new StorageApiError(error.code);
      throw response.status === 404 || response.status === 405
        ? new StorageApiError("not_found")
        : unavailable();
    } catch (error) {
      // The client's own wait ran out, not the caller's abort: a reclaim may still be running.
      if (timedOut && !signal?.aborted) throw new StorageApiError("timed_out");
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }
  return {
    async read(signal) {
      return parseStorage(await send("/api/v2/storage", undefined, READ_TIMEOUT, signal));
    },
    async preview(signal) {
      return parsePreview(
        await send("/api/v2/storage/reclaim/preview", {}, PREVIEW_TIMEOUT, signal),
      );
    },
    async reclaim(planToken, signal) {
      if (!str(planToken) || !TOKEN.test(planToken)) throw new StorageApiError("invalid_body");
      return parseReclaim(
        await send("/api/v2/storage/reclaim", { token: planToken }, RECLAIM_TIMEOUT, signal),
      );
    },
  };
}
