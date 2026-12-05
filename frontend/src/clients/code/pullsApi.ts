import { boundedJson } from "../boundedResponse";

// The wire format is the server's pull route (`GET /api/v2/code/{id}/pull`, `pulls_api.py`): the
// branch's pull request with its checks, and with `comments=1` its review comments. Every field is
// checked before it is shown.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PULL_URL =
  /^https:\/\/github\.com\/[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}\/pull\/([1-9][0-9]*)$/;
const OID = /^[0-9a-f]{40}$/;
const MAX_NUMBER = 2 ** 31 - 1;
const MAX_LINK = 2048;
// At most 64 Ki characters of comment text, each escaped at worst six times, and 100 checks.
const MAX_ANSWER = 4 * 1024 * 1024;
// A project read carries up to MAX_ROWS rows, each with its pull request and checks.
const MAX_PROJECT_ANSWER = 8 * 1024 * 1024;
const ROW_ERROR = /^[a-z_]+$/;
// `gh` itself is given 20 s per run on the server, and a read with comments runs it three times.
const TIMEOUT = 75_000;

const STATES = ["OPEN", "CLOSED", "MERGED"] as const;
const DECISIONS = ["APPROVED", "CHANGES_REQUESTED", "REVIEW_REQUIRED"] as const;
const REVIEW_STATES = [
  "APPROVED",
  "CHANGES_REQUESTED",
  "COMMENTED",
  "DISMISSED",
  "PENDING",
] as const;
const MERGEABLE = ["MERGEABLE", "CONFLICTING", "UNKNOWN"] as const;
const MERGE_STATES = [
  "BEHIND",
  "BLOCKED",
  "CLEAN",
  "DIRTY",
  "DRAFT",
  "HAS_HOOKS",
  "UNKNOWN",
  "UNSTABLE",
] as const;
const KINDS = ["check_run", "status"] as const;
const CHECK_STATUSES = [
  "QUEUED",
  "IN_PROGRESS",
  "COMPLETED",
  "WAITING",
  "PENDING",
  "REQUESTED",
] as const;
const CONCLUSIONS = [
  "SUCCESS",
  "FAILURE",
  "NEUTRAL",
  "CANCELLED",
  "SKIPPED",
  "TIMED_OUT",
  "ACTION_REQUIRED",
  "STALE",
  "STARTUP_FAILURE",
  "PENDING",
  "ERROR",
  "EXPECTED",
] as const;

export type PullState = (typeof STATES)[number];
export type ReviewDecision = (typeof DECISIONS)[number];
export type PullMergeable = (typeof MERGEABLE)[number];
export type PullMergeState = (typeof MERGE_STATES)[number];
export type PullReviewState = (typeof REVIEW_STATES)[number];
export type CheckConclusion = (typeof CONCLUSIONS)[number];
export type CheckStatus = (typeof CHECK_STATUSES)[number];

export interface PullCheckJson {
  name: string;
  kind: (typeof KINDS)[number] | null;
  status: CheckStatus | null;
  conclusion: CheckConclusion | null;
  /** An https link on github.com, else null. */
  link: string | null;
}
export interface PullJson {
  number: number;
  title: string;
  url: string;
  state: PullState;
  is_draft: boolean;
  review_decision: ReviewDecision | null;
  head_ref_name: string;
  head_ref_oid: string;
  updated_at: string | null;
  checks: PullCheckJson[];
  /** The three below are absent from an older server's answer. */
  mergeable?: PullMergeable | null;
  merge_state?: PullMergeState | null;
  base_ref_name?: string | null;
}
export interface PullReviewJson {
  author: string | null;
  state: PullReviewState | null;
  body: string;
  submitted_at: string | null;
}
export interface PullCommentJson {
  author: string | null;
  body: string;
  created_at: string | null;
  url: string;
}
export interface PullLineCommentJson extends PullCommentJson {
  path: string;
  line: number | null;
}
export interface PullCommentsJson {
  reviews: PullReviewJson[];
  comments: PullCommentJson[];
  line_comments: PullLineCommentJson[];
  cut: boolean;
}
export interface PullStatusJson {
  pull: PullJson | null;
  /** The branch's other candidate pull requests, by number. */
  others: number[];
  head_matches: boolean;
}
/** One worktree of a project read: its pull request, or why it could not be read
 * (`not_listed`, `branch_missing`, `not_github`, `git_failed`, and any other `^[a-z_]+$` code). */
export type PullProjectRowJson =
  | ({ worktree_id: string } & PullStatusJson)
  | { worktree_id: string; error: string };
export interface PullProjectJson {
  workspace_id: string;
  worktrees: PullProjectRowJson[];
}

/** The server's typed code, or "unavailable" when the answer carries none. */
export class PullsApiError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

export interface PullsApi {
  /** The pull request of the worktree's (or the folder's) branch, with its checks. */
  status(
    workspaceId: string,
    worktreeId: string | null,
    signal?: AbortSignal,
  ): Promise<PullStatusJson>;
  /** The same, with its reviews, line comments and conversation comments. */
  comments(
    workspaceId: string,
    worktreeId: string | null,
    signal?: AbortSignal,
  ): Promise<PullStatusJson & PullCommentsJson>;
  /** Every worktree's pull request in one read (`GET /api/v2/code/{id}/pulls`). A server without
   * the route answers with the code `not_found`. */
  project(workspaceId: string, signal?: AbortSignal): Promise<PullProjectJson>;
}

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const str = (value: unknown): value is string => typeof value === "string";
const orNull = <T>(check: (value: unknown) => value is T, value: unknown): value is T | null =>
  value === null || check(value);
const oneOf =
  <T extends string>(allowed: readonly T[]) =>
  (value: unknown): value is T =>
    str(value) && (allowed as readonly string[]).includes(value);
const unavailable = () => new PullsApiError("unavailable");
const wholeNumber = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0 && (value as number) <= MAX_NUMBER;

/** `value` when it is an https link on github.com with no user, password or port, else null. */
export function githubLink(value: unknown): string | null {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: control characters are what it refuses.
  if (!str(value) || value.length > MAX_LINK || /[\s\u0000-\u001f\u007f-￿]/.test(value))
    return null;
  let parsed: URL;
  try {
    parsed = new URL(value);
  } catch {
    return null;
  }
  const plain = !parsed.username && !parsed.password && !parsed.port;
  return parsed.protocol === "https:" && parsed.host === "github.com" && plain ? value : null;
}

function parseCheck(value: unknown): PullCheckJson {
  const row = record(value);
  if (
    !row ||
    !str(row.name) ||
    !orNull(oneOf(KINDS), row.kind) ||
    !orNull(oneOf(CHECK_STATUSES), row.status) ||
    !orNull(oneOf(CONCLUSIONS), row.conclusion) ||
    !orNull(str, row.link)
  )
    throw unavailable();
  return {
    name: row.name,
    kind: row.kind,
    status: row.status,
    conclusion: row.conclusion,
    link: githubLink(row.link),
  };
}

function parsePull(value: unknown): PullJson {
  const row = record(value);
  if (
    !row ||
    !wholeNumber(row.number) ||
    !str(row.title) ||
    !str(row.url) ||
    !oneOf(STATES)(row.state) ||
    typeof row.is_draft !== "boolean" ||
    !orNull(oneOf(DECISIONS), row.review_decision) ||
    !str(row.head_ref_name) ||
    !str(row.head_ref_oid) ||
    !OID.test(row.head_ref_oid) ||
    !orNull(str, row.updated_at) ||
    !Array.isArray(row.checks)
  )
    throw unavailable();
  // The link is the pull request's own page, so opening it never leads elsewhere.
  if (PULL_URL.exec(row.url)?.[1] !== String(row.number)) throw unavailable();
  // Added later: absent from an older server's answer, null when GitHub has not said.
  if (
    (row.mergeable !== undefined && !orNull(oneOf(MERGEABLE), row.mergeable)) ||
    (row.merge_state !== undefined && !orNull(oneOf(MERGE_STATES), row.merge_state)) ||
    (row.base_ref_name !== undefined && !orNull(str, row.base_ref_name))
  )
    throw unavailable();
  const facts: Pick<PullJson, "mergeable" | "merge_state" | "base_ref_name"> = {};
  if (row.mergeable !== undefined) facts.mergeable = row.mergeable as PullMergeable | null;
  if (row.merge_state !== undefined) facts.merge_state = row.merge_state as PullMergeState | null;
  if (row.base_ref_name !== undefined) facts.base_ref_name = row.base_ref_name as string | null;
  return {
    number: row.number,
    title: row.title,
    url: row.url,
    state: row.state,
    is_draft: row.is_draft,
    review_decision: row.review_decision,
    head_ref_name: row.head_ref_name,
    head_ref_oid: row.head_ref_oid,
    updated_at: row.updated_at,
    checks: row.checks.map(parseCheck),
    ...facts,
  };
}

function parseStatus(answer: Record<string, unknown>): PullStatusJson {
  const { others, head_matches: headMatches } = answer;
  if (!Array.isArray(others) || !others.every(wholeNumber) || typeof headMatches !== "boolean")
    throw unavailable();
  return {
    pull: answer.pull === null ? null : parsePull(answer.pull),
    others: [...others],
    head_matches: headMatches,
  };
}

function parseProject(answer: Record<string, unknown>): PullProjectJson {
  const { workspace_id: workspaceId, worktrees } = answer;
  if (!str(workspaceId) || !UUID.test(workspaceId) || !Array.isArray(worktrees))
    throw unavailable();
  return {
    workspace_id: workspaceId,
    worktrees: worktrees.map((value): PullProjectRowJson => {
      const row = record(value);
      if (!row || !str(row.worktree_id) || !UUID.test(row.worktree_id)) throw unavailable();
      if ("error" in row) {
        if (!str(row.error) || !ROW_ERROR.test(row.error)) throw unavailable();
        return { worktree_id: row.worktree_id, error: row.error };
      }
      return { worktree_id: row.worktree_id, ...parseStatus(row) };
    }),
  };
}

/** A comment's link must be a place on its pull request's own page. */
function onPull(value: unknown, pull: PullJson | null): value is string {
  return str(value) && pull !== null && value.startsWith(`${pull.url}#`);
}

function parseComments(answer: Record<string, unknown>, pull: PullJson | null): PullCommentsJson {
  const { reviews, comments, line_comments: lines, cut } = answer;
  if (
    !Array.isArray(reviews) ||
    !Array.isArray(comments) ||
    !Array.isArray(lines) ||
    typeof cut !== "boolean"
  )
    throw unavailable();
  const said = (row: Record<string, unknown> | null) =>
    row !== null && orNull(str, row.author) && str(row.body);
  return {
    reviews: reviews.map((value): PullReviewJson => {
      const row = record(value);
      if (
        !row ||
        !said(row) ||
        !orNull(oneOf(REVIEW_STATES), row.state) ||
        !orNull(str, row.submitted_at)
      )
        throw unavailable();
      return {
        author: row.author as string | null,
        state: row.state,
        body: row.body as string,
        submitted_at: row.submitted_at,
      };
    }),
    comments: comments.map((value): PullCommentJson => {
      const row = record(value);
      if (!row || !said(row) || !orNull(str, row.created_at) || !onPull(row.url, pull))
        throw unavailable();
      return {
        author: row.author as string | null,
        body: row.body as string,
        created_at: row.created_at,
        url: row.url,
      };
    }),
    line_comments: lines.map((value): PullLineCommentJson => {
      const row = record(value);
      if (
        !row ||
        !said(row) ||
        !str(row.path) ||
        !orNull(wholeNumber, row.line) ||
        !orNull(str, row.created_at) ||
        !onPull(row.url, pull)
      )
        throw unavailable();
      return {
        path: row.path,
        line: row.line,
        author: row.author as string | null,
        body: row.body as string,
        created_at: row.created_at,
        url: row.url,
      };
    }),
    cut,
  };
}

export function createPullsApi(token: string, fetchImpl: typeof fetch = fetch): PullsApi {
  async function send(
    path: string,
    max: number,
    olderServer: boolean,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    if (signal?.aborted) throw new Error("cancelled");
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, TIMEOUT);
    try {
      const response = await fetchImpl(path, {
        method: "GET",
        signal: controller.signal,
        headers: { authorization: `Bearer ${token}` },
      });
      const answer = record(await boundedJson(response, max).catch(() => null));
      if (response.ok && answer) return answer;
      // A refusal carries {error: {code, message}}; the code alone is acted on.
      const error = record(answer?.error);
      if (error && str(error.code) && error.code) throw new PullsApiError(error.code);
      // A 404 or 405 without a typed code: the server predates the route.
      throw olderServer && (response.status === 404 || response.status === 405)
        ? new PullsApiError("not_found")
        : unavailable();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }
  function get(
    workspaceId: string,
    worktreeId: string | null,
    comments: boolean,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    if (!UUID.test(workspaceId)) throw new PullsApiError("invalid_workspace");
    const query = new URLSearchParams();
    if (worktreeId !== null) {
      if (!UUID.test(worktreeId)) throw new PullsApiError("invalid_workspace");
      query.set("worktree", worktreeId);
    }
    if (comments) query.set("comments", "1");
    const suffix = query.size ? `?${query}` : "";
    return send(`/api/v2/code/${workspaceId}/pull${suffix}`, MAX_ANSWER, false, signal);
  }
  return {
    async status(workspaceId, worktreeId, signal) {
      return parseStatus(await get(workspaceId, worktreeId, false, signal));
    },
    async comments(workspaceId, worktreeId, signal) {
      const answer = await get(workspaceId, worktreeId, true, signal);
      const status = parseStatus(answer);
      return { ...status, ...parseComments(answer, status.pull) };
    },
    async project(workspaceId, signal) {
      if (!UUID.test(workspaceId)) throw new PullsApiError("invalid_workspace");
      const path = `/api/v2/code/${workspaceId}/pulls`;
      return parseProject(await send(path, MAX_PROJECT_ANSWER, true, signal));
    },
  };
}
