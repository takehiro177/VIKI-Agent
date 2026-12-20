import { boundedJson } from "../boundedResponse";
import { type DecisionJson, parseDecision } from "./rootsApi";

// The wire format is the server's three pull request writes
// (`POST /api/v2/worktrees/{id}/pull-request/create|ready|merge`). They answer only the window's own
// token; each is the owner's click. Every field is checked before it is shown.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PULL_URL =
  /^https:\/\/github\.com\/[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}\/pull\/([1-9][0-9]*)$/;
const MAX_NUMBER = 2 ** 31 - 1;
const SMALL_MAX = 64 * 1024;
// `gh` is given 20 s per run on the server, and a write can wait up to 20 s for a free slot and
// then read the pull request before and after; merge runs `gh` the most.
const CREATE_TIMEOUT = 90_000;
const READY_TIMEOUT = 90_000;
const MERGE_TIMEOUT = 200_000;

/** The refusal codes the server names for these routes (`pr_actions_api.py`). A code not listed
 * here still arrives as that code. */
export const PR_ACTION_REFUSALS = [
  "bot_copy",
  "pr_busy",
  "stale_review",
  "not_pushed",
  "pr_exists",
  "no_base",
  "pr_changed",
  "create_refused",
  "ready_refused",
  "merge_refused",
  "gh_missing",
  "gh_signed_out",
  "not_github",
  "trust_required",
  "workspace_changed",
  "worktree_not_ready",
  "worktree_moved",
  "gh_timeout",
  "gh_failed",
  "merge_unconfirmed",
  "overloaded",
  "unknown_worktree",
  "invalid_body",
  "unauthorized",
  "forbidden_origin",
] as const;

/** What every write sends: the policy revision and root the window saw, and the commit it showed. */
export interface PrActionBase {
  policy_revision: number;
  root_physical_id: string;
  head_oid: string;
}
export interface PrCreateBody extends PrActionBase {
  /** The title the window showed on its confirm, sent as is. */
  title: string;
  /** The base branch the confirm showed; the server refuses `pr_changed` when its own differs. */
  base: string;
}
export interface PrActionBody extends PrActionBase {
  number: number;
}
export interface PrMergeBody extends PrActionBody {
  /** The base branch the confirm showed; the server refuses `pr_changed` when the pull request's differs. */
  base: string;
}
export type PrCreateJson =
  // `gh` printed no address for the new pull request: the number and link are null together.
  | { outcome: "created"; number: number; url: string }
  | { outcome: "created"; number: null; url: null };
export interface PrReadyJson {
  outcome: "ready";
  number: number;
}
export type PrMergeJson =
  | { outcome: "merged"; number: number; cleanup: DecisionJson | null }
  | { outcome: "queued"; number: number; cleanup: null };

/** The server's typed code, "not_found" for a 404 or 405 that carries none (an older server), or
 * "unavailable". */
export class PrActionsApiError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
export interface PrActionsApi {
  create(worktreeId: string, body: PrCreateBody, signal?: AbortSignal): Promise<PrCreateJson>;
  ready(worktreeId: string, body: PrActionBody, signal?: AbortSignal): Promise<PrReadyJson>;
  merge(worktreeId: string, body: PrMergeBody, signal?: AbortSignal): Promise<PrMergeJson>;
}

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const str = (value: unknown): value is string => typeof value === "string";
const unavailable = () => new PrActionsApiError("unavailable");
const wholeNumber = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0 && (value as number) <= MAX_NUMBER;

function parseCreate(answer: Record<string, unknown>): PrCreateJson {
  if (answer.outcome !== "created") throw unavailable();
  if (answer.number === null && answer.url === null)
    return { outcome: "created", number: null, url: null };
  // The link is the pull request's own page, so opening it never leads elsewhere.
  if (
    !wholeNumber(answer.number) ||
    !str(answer.url) ||
    PULL_URL.exec(answer.url)?.[1] !== String(answer.number)
  )
    throw unavailable();
  return { outcome: "created", number: answer.number, url: answer.url };
}

function parseReady(answer: Record<string, unknown>): PrReadyJson {
  if (answer.outcome !== "ready" || !wholeNumber(answer.number)) throw unavailable();
  return { outcome: "ready", number: answer.number };
}

function parseMerge(answer: Record<string, unknown>): PrMergeJson {
  if (!wholeNumber(answer.number)) throw unavailable();
  if (answer.outcome === "queued") {
    if (answer.cleanup !== null) throw unavailable();
    return { outcome: "queued", number: answer.number, cleanup: null };
  }
  if (answer.outcome !== "merged") throw unavailable();
  if (answer.cleanup === null) return { outcome: "merged", number: answer.number, cleanup: null };
  try {
    return { outcome: "merged", number: answer.number, cleanup: parseDecision(answer.cleanup) };
  } catch {
    throw unavailable();
  }
}

export function createPrActionsApi(token: string, fetchImpl: typeof fetch = fetch): PrActionsApi {
  async function post(
    worktreeId: string,
    action: "create" | "ready" | "merge",
    body: unknown,
    timeout: number,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    if (!UUID.test(worktreeId)) throw new PrActionsApiError("invalid_worktree");
    if (signal?.aborted) throw new Error("cancelled");
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, timeout);
    try {
      const response = await fetchImpl(`/api/v2/worktrees/${worktreeId}/pull-request/${action}`, {
        method: "POST",
        signal: controller.signal,
        headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const answer = record(await boundedJson(response, SMALL_MAX).catch(() => null));
      if (response.ok && answer) return answer;
      // A refusal carries {error: {code, message}}; the code alone is acted on.
      const error = record(answer?.error);
      if (error && str(error.code) && error.code) throw new PrActionsApiError(error.code);
      throw response.status === 404 || response.status === 405
        ? new PrActionsApiError("not_found")
        : unavailable();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }
  return {
    async create(worktreeId, body, signal) {
      if (!str(body.base) || !body.base) throw new PrActionsApiError("invalid_body");
      return parseCreate(await post(worktreeId, "create", body, CREATE_TIMEOUT, signal));
    },
    async ready(worktreeId, body, signal) {
      return parseReady(await post(worktreeId, "ready", body, READY_TIMEOUT, signal));
    },
    async merge(worktreeId, body, signal) {
      if (!str(body.base) || !body.base) throw new PrActionsApiError("invalid_body");
      return parseMerge(await post(worktreeId, "merge", body, MERGE_TIMEOUT, signal));
    },
  };
}
