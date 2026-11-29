import { boundedJson } from "../boundedResponse";

// The wire format is the server's issues route (`GET /api/v2/code/{id}/issues`, `issues_api.py`):
// a list of open issues, or one issue with `number`. Every field is checked before it is shown.
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const ISSUE_URL =
  /^https:\/\/github\.com\/[A-Za-z0-9._-]{1,100}\/[A-Za-z0-9._-]{1,100}\/issues\/([1-9][0-9]*)$/;
const MAX_NUMBER = 2 ** 31 - 1;
const MAX_ANSWER = 2 * 1024 * 1024;
// `gh` itself is given 20 s on the server.
const TIMEOUT = 30_000;

export interface IssueJson {
  number: number;
  title: string;
  labels: string[];
  author: string | null;
  updated_at: string | null;
  url: string;
}
export interface IssueDetailJson extends IssueJson {
  state: string | null;
  body: string;
  body_truncated: boolean;
}

/** The server's typed code, or "unavailable" when the answer carries none. */
export class IssuesApiError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}

export interface IssuesApi {
  /** At most 50 open issues of the folder or one of its worktrees; `query` is GitHub's search. */
  list(
    workspaceId: string,
    worktreeId: string | null,
    query: string | null,
    signal?: AbortSignal,
  ): Promise<IssueJson[]>;
  /** One issue, with its text. */
  view(
    workspaceId: string,
    worktreeId: string | null,
    number: number,
    signal?: AbortSignal,
  ): Promise<IssueDetailJson>;
}

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const str = (value: unknown): value is string => typeof value === "string";
const orNull = <T>(check: (value: unknown) => value is T, value: unknown): value is T | null =>
  value === null || check(value);
const unavailable = () => new IssuesApiError("unavailable");
const issueNumber = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) > 0 && (value as number) <= MAX_NUMBER;

function parseIssue(value: unknown): IssueJson {
  const row = record(value);
  if (
    !row ||
    !issueNumber(row.number) ||
    !str(row.title) ||
    !Array.isArray(row.labels) ||
    !row.labels.every(str) ||
    !orNull(str, row.author) ||
    !orNull(str, row.updated_at) ||
    !str(row.url)
  )
    throw unavailable();
  // The link is the issue's own page, so Open never leads elsewhere.
  if (ISSUE_URL.exec(row.url)?.[1] !== String(row.number)) throw unavailable();
  return {
    number: row.number,
    title: row.title,
    labels: [...row.labels],
    author: row.author,
    updated_at: row.updated_at,
    url: row.url,
  };
}

function parseDetail(value: unknown): IssueDetailJson {
  const row = record(value);
  if (!row || !orNull(str, row.state) || !str(row.body) || typeof row.body_truncated !== "boolean")
    throw unavailable();
  return {
    ...parseIssue(row),
    state: row.state,
    body: row.body,
    body_truncated: row.body_truncated,
  };
}

export function createIssuesApi(token: string, fetchImpl: typeof fetch = fetch): IssuesApi {
  async function get(
    workspaceId: string,
    query: URLSearchParams,
    signal?: AbortSignal,
  ): Promise<Record<string, unknown>> {
    if (!UUID.test(workspaceId)) throw new IssuesApiError("invalid_workspace");
    if (signal?.aborted) throw new Error("cancelled");
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, TIMEOUT);
    const suffix = query.size ? `?${query}` : "";
    try {
      const response = await fetchImpl(`/api/v2/code/${workspaceId}/issues${suffix}`, {
        method: "GET",
        signal: controller.signal,
        headers: { authorization: `Bearer ${token}` },
      });
      const answer = record(await boundedJson(response, MAX_ANSWER).catch(() => null));
      if (response.ok && answer) return answer;
      // A refusal carries {error: {code, message}}; the code alone is acted on.
      const error = record(answer?.error);
      throw error && str(error.code) && error.code ? new IssuesApiError(error.code) : unavailable();
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }
  function where(worktreeId: string | null): URLSearchParams {
    const query = new URLSearchParams();
    if (worktreeId !== null) {
      if (!UUID.test(worktreeId)) throw new IssuesApiError("invalid_workspace");
      query.set("worktree", worktreeId);
    }
    return query;
  }
  return {
    async list(workspaceId, worktreeId, search, signal) {
      const query = where(worktreeId);
      if (search !== null) query.set("q", search);
      const answer = await get(workspaceId, query, signal);
      if (!Array.isArray(answer.issues)) throw unavailable();
      return answer.issues.map(parseIssue);
    },
    async view(workspaceId, worktreeId, number, signal) {
      if (!issueNumber(number)) throw new IssuesApiError("invalid_query");
      const query = where(worktreeId);
      query.set("number", String(number));
      const answer = await get(workspaceId, query, signal);
      return parseDetail(answer.issue);
    },
  };
}
