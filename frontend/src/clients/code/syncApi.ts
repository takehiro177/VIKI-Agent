import { boundedJson } from "../boundedResponse";

// The wire format is the server's sync routes (`/api/v2/code/{id}/health`, `/fetch`,
// `/api/v2/worktrees/{id}/update`, `/abort`).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const REMOTE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const MIB = 1024 * 1024;
const HEALTH_MAX = 4 * MIB;
const SMALL_MAX = 64 * 1024;
const HEALTH_TIMEOUT = 45_000;
const HEALTH_SLOTS = 2;
const OVERLOAD_RETRY_MS = 1000;
// The server gives `git` and `gh` up to about 50 s (fetch) and 165 s (update); stay past that.
const FETCH_TIMEOUT = 60_000;
const UPDATE_TIMEOUT = 180_000;
const ABORT_TIMEOUT = 90_000;
const OPERATIONS = ["merge", "rebase", "cherry_pick", "revert"] as const;
const REMOTE_STATES = ["ready", "none", "unsupported"] as const;
const ROW_ERROR = /^[a-z_]+$/;
// A page on a hosting site, as `reviewApi.ts` accepts one before the app opens it.
const PAGE_URL = /^https:\/\/(github\.com|gitlab\.com)\/\S+$/;
const UPDATE_OUTCOMES = ["merged", "up_to_date", "conflict"] as const;
const FETCH_OUTCOMES = ["fetched", "offline", "local"] as const;

export type SyncOperation = (typeof OPERATIONS)[number];
/** The server's row codes (`worktree_not_ready`, `worktree_moved`, `git_failed`, `git_unavailable`,
 * `git_settings_changed`, `skipped`, and others such as `unsupported_branch`), `^[a-z_]+$`. */
export type HealthRowError = string;
export type UpdateSource = "base" | "remote";
export interface HealthBaseJson {
  name: string;
  oid: string | null;
  remote: string | null;
}
export interface HealthMainJson {
  branch: string | null;
  changes: number;
  truncated: boolean;
}
export interface HealthRemoteJson {
  name: string | null;
  state: (typeof REMOTE_STATES)[number];
  ahead: number | null;
  behind: number | null;
  /** The hosting site's page for opening a pull request from this branch; null when there is none
   * (an older server's row lacks the field and reads as null). */
  compare_url?: string | null;
}
export interface HealthWorktreeJson {
  worktree_id: string;
  branch: string | null;
  head_oid: string;
  changes: number;
  truncated: boolean;
  conflicts: number;
  operation: SyncOperation | null;
  base_ahead: number | null;
  base_behind: number | null;
  remote: HealthRemoteJson;
}
export interface HealthErrorJson {
  worktree_id: string;
  error: HealthRowError;
}
export interface HealthJson {
  workspace_id: string;
  base: HealthBaseJson | null;
  /** The main checkout; null when the read was for one worktree. */
  main: HealthMainJson | null;
  worktrees: (HealthWorktreeJson | HealthErrorJson)[];
}
export interface FetchBody {
  policy_revision: number;
  root_physical_id: string;
}
export type FetchJson =
  | { outcome: "fetched"; base: string; oid: string }
  | { outcome: "offline"; base: string; oid: string | null }
  | { outcome: "local"; base: string; oid: string };
export interface UpdateBody {
  policy_revision: number;
  root_physical_id: string;
  head_oid: string;
  source: UpdateSource;
}
export interface UpdateJson {
  outcome: (typeof UPDATE_OUTCOMES)[number];
  head_oid: string;
  fetched: boolean;
  source: string;
  /** Present exactly for `conflict`. */
  conflicts?: number;
}
export interface AbortBody {
  policy_revision: number;
  root_physical_id: string;
  head_oid: string;
}
export interface AbortJson {
  outcome: "aborted";
  head_oid: string;
}
/** The server's typed code, "not_found" for a 404 that carries none (an older server), or "unavailable". */
export class SyncApiError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
/** True for a 404 or 405 without a typed code: the server predates the sync routes (the packaged
 * server mounts static files at "/", so a POST route it lacks answers 405 text/plain). */
export const isOlderServer = (error: unknown): boolean =>
  error instanceof SyncApiError && error.code === "not_found";
export interface SyncApi {
  health(
    workspaceId: string,
    worktreeId?: string | null,
    signal?: AbortSignal,
  ): Promise<HealthJson>;
  fetch(workspaceId: string, body: FetchBody, signal?: AbortSignal): Promise<FetchJson>;
  update(worktreeId: string, body: UpdateBody, signal?: AbortSignal): Promise<UpdateJson>;
  abort(worktreeId: string, body: AbortBody, signal?: AbortSignal): Promise<AbortJson>;
}

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const str = (value: unknown): value is string => typeof value === "string";
const uuid = (value: unknown): value is string => str(value) && UUID.test(value);
const oid = (value: unknown): value is string => str(value) && OID.test(value);
const count = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;
const oneOf = <T extends string>(set: readonly T[], value: unknown): value is T =>
  set.includes(value as T);
const orNull = <T>(check: (value: unknown) => value is T, value: unknown): value is T | null =>
  value === null || check(value);
const remoteName = (value: unknown): value is string => str(value) && REMOTE.test(value);
const unavailable = () => new SyncApiError("unavailable");

function parseBase(value: unknown): HealthBaseJson | null {
  if (value === null) return null;
  const row = record(value);
  if (!row || !str(row.name) || !orNull(oid, row.oid) || !orNull(remoteName, row.remote))
    throw unavailable();
  return { name: row.name, oid: row.oid, remote: row.remote };
}

function parseMain(value: unknown): HealthMainJson | null {
  if (value === null || value === undefined) return null;
  const row = record(value);
  if (!row || !orNull(str, row.branch) || !count(row.changes) || typeof row.truncated !== "boolean")
    throw unavailable();
  return { branch: row.branch, changes: row.changes, truncated: row.truncated };
}

function parseRemote(value: unknown): HealthRemoteJson {
  const row = record(value);
  if (
    !row ||
    !oneOf(REMOTE_STATES, row.state) ||
    !orNull(remoteName, row.name) ||
    !orNull(count, row.ahead) ||
    !orNull(count, row.behind) ||
    (row.ahead === null) !== (row.behind === null)
  )
    throw unavailable();
  const name = row.name as string | null;
  // `none` has no name, `ready` always has one; `unsupported` may lack one when git refuses the
  // remote's name. `none` and `unsupported` have no counts.
  if (row.state === "none" && name !== null) throw unavailable();
  if (row.state === "ready" && name === null) throw unavailable();
  if (row.state !== "ready" && row.ahead !== null) throw unavailable();
  const link = str(row.compare_url) && PAGE_URL.test(row.compare_url) ? row.compare_url : null;
  return { name, state: row.state, ahead: row.ahead, behind: row.behind, compare_url: link };
}

function parseWorktree(value: unknown): HealthWorktreeJson | HealthErrorJson {
  const row = record(value);
  if (!row || !uuid(row.worktree_id)) throw unavailable();
  if ("error" in row) {
    // A code the client does not know is still that row's error.
    if (!str(row.error) || !ROW_ERROR.test(row.error)) throw unavailable();
    return { worktree_id: row.worktree_id, error: row.error };
  }
  if (
    !orNull(str, row.branch) ||
    !oid(row.head_oid) ||
    !count(row.changes) ||
    typeof row.truncated !== "boolean" ||
    !count(row.conflicts) ||
    (row.operation !== null && !oneOf(OPERATIONS, row.operation)) ||
    !orNull(count, row.base_ahead) ||
    !orNull(count, row.base_behind) ||
    (row.base_ahead === null) !== (row.base_behind === null)
  )
    throw unavailable();
  return {
    worktree_id: row.worktree_id,
    branch: row.branch,
    head_oid: row.head_oid,
    changes: row.changes,
    truncated: row.truncated,
    conflicts: row.conflicts,
    operation: row.operation as SyncOperation | null,
    base_ahead: row.base_ahead,
    base_behind: row.base_behind,
    remote: parseRemote(row.remote),
  };
}

function parseHealth(row: Record<string, unknown>): HealthJson {
  if (!uuid(row.workspace_id) || !Array.isArray(row.worktrees)) throw unavailable();
  return {
    workspace_id: row.workspace_id,
    base: parseBase(row.base),
    main: parseMain(row.main),
    worktrees: row.worktrees.map(parseWorktree),
  };
}

function parseFetch(row: Record<string, unknown>): FetchJson {
  if (!oneOf(FETCH_OUTCOMES, row.outcome) || !str(row.base)) throw unavailable();
  if (row.outcome === "offline") {
    if (!orNull(oid, row.oid)) throw unavailable();
    return { outcome: "offline", base: row.base, oid: row.oid };
  }
  if (!oid(row.oid)) throw unavailable();
  return { outcome: row.outcome, base: row.base, oid: row.oid };
}

function parseUpdate(row: Record<string, unknown>): UpdateJson {
  if (
    !oneOf(UPDATE_OUTCOMES, row.outcome) ||
    !oid(row.head_oid) ||
    typeof row.fetched !== "boolean" ||
    !str(row.source)
  )
    throw unavailable();
  const base = { head_oid: row.head_oid, fetched: row.fetched, source: row.source };
  if (row.outcome === "conflict") {
    if (!count(row.conflicts)) throw unavailable();
    return { outcome: "conflict", conflicts: row.conflicts, ...base };
  }
  if (row.conflicts !== undefined) throw unavailable();
  return { outcome: row.outcome, ...base };
}

export function createSyncApi(token: string, fetchImpl: typeof fetch = fetch): SyncApi {
  async function call(
    method: "GET" | "POST",
    url: string,
    body: unknown,
    timeout: number,
    max: number,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    if (signal?.aborted) throw new Error("cancelled");
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, timeout);
    const headers: Record<string, string> = { authorization: `Bearer ${token}` };
    if (method === "POST") headers["content-type"] = "application/json";
    try {
      const response = await fetchImpl(url, {
        method,
        signal: controller.signal,
        headers,
        ...(method === "POST" ? { body: JSON.stringify(body) } : {}),
      });
      const answer = record(await boundedJson(response, max).catch(() => null));
      if (response.ok && answer) return answer;
      // A refusal carries {error: {code, message}}; the code alone is acted on.
      const error = record(answer?.error);
      if (error && str(error.code) && error.code) throw new SyncApiError(error.code);
      throw response.status === 404 || response.status === 405
        ? new SyncApiError("not_found")
        : unavailable();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }
  // Health reads share one queue of HEALTH_SLOTS in flight (the server's own health limiter is 2
  // wide and answers a third read 429 `overloaded`). A finished read hands its slot straight to
  // the next one waiting.
  let running = 0;
  const waiting: (() => void)[] = [];
  const release = () => {
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
  };
  async function queued<T>(signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
    if (signal?.aborted) throw new Error("cancelled");
    if (running < HEALTH_SLOTS) running += 1;
    else
      await new Promise<void>((resolve, reject) => {
        const go = () => {
          signal?.removeEventListener("abort", leave);
          resolve();
        };
        const leave = () => {
          const at = waiting.indexOf(go);
          if (at >= 0) waiting.splice(at, 1);
          reject(new Error("cancelled"));
        };
        signal?.addEventListener("abort", leave, { once: true });
        waiting.push(go);
      });
    try {
      return await work();
    } finally {
      release();
    }
  }
  const pause = (ms: number, signal?: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
      const done = () => {
        clearTimeout(timer);
        signal?.removeEventListener("abort", stop);
        resolve();
      };
      const stop = () => {
        clearTimeout(timer);
        reject(new Error("cancelled"));
      };
      const timer = setTimeout(done, ms);
      signal?.addEventListener("abort", stop, { once: true });
    });
  const needId = (id: string) => {
    if (!uuid(id)) throw new SyncApiError("invalid_workspace");
  };
  const code = (workspaceId: string) => `/api/v2/code/${workspaceId}`;
  return {
    async health(workspaceId, worktreeId = null, signal) {
      needId(workspaceId);
      const query = new URLSearchParams();
      if (worktreeId !== null) {
        needId(worktreeId);
        query.set("worktree", worktreeId);
      }
      const suffix = query.size ? `?${query}` : "";
      const read = () =>
        call(
          "GET",
          `${code(workspaceId)}/health${suffix}`,
          null,
          HEALTH_TIMEOUT,
          HEALTH_MAX,
          signal,
        );
      const answer = await queued(signal, async () => {
        try {
          return await read();
        } catch (error) {
          // One retry, still inside the slot: a busy server is not asked again at once.
          if (!(error instanceof SyncApiError) || error.code !== "overloaded") throw error;
          await pause(OVERLOAD_RETRY_MS, signal);
          return read();
        }
      });
      return parseHealth(answer);
    },
    async fetch(workspaceId, body, signal) {
      needId(workspaceId);
      const answer = await call(
        "POST",
        `${code(workspaceId)}/fetch`,
        body,
        FETCH_TIMEOUT,
        SMALL_MAX,
        signal,
      );
      return parseFetch(answer);
    },
    async update(worktreeId, body, signal) {
      needId(worktreeId);
      const answer = await call(
        "POST",
        `/api/v2/worktrees/${worktreeId}/update`,
        body,
        UPDATE_TIMEOUT,
        SMALL_MAX,
        signal,
      );
      return parseUpdate(answer);
    },
    async abort(worktreeId, body, signal) {
      needId(worktreeId);
      const answer = await call(
        "POST",
        `/api/v2/worktrees/${worktreeId}/abort`,
        body,
        ABORT_TIMEOUT,
        SMALL_MAX,
        signal,
      );
      if (answer.outcome !== "aborted" || !oid(answer.head_oid)) throw unavailable();
      return { outcome: "aborted", head_oid: answer.head_oid };
    },
  };
}
