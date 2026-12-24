import { boundedJson } from "../boundedResponse";
import { RootsApiError, type WorktreeJson } from "./rootsApi";

// The wire format is the server's outside-worktree routes
// (`/api/v2/code/{id}/outside-worktrees[/remove|/adopt]`, `/api/v2/worktrees/{id}/move`).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const TIMEOUT = 120_000;
const ACT_TIMEOUT = 150_000;
const MAX = 2 * 1024 * 1024;
const MAX_ROWS = 1000;
const LOCK_REASON_MAX = 200;
/** The server names at most this many ignored entries per row; more is a malformed answer. */
const IGNORED_SHOWN = 5;
const IGNORED_NAME_MAX = 200;

/** Where a tree sits; anything the server adds later reads as `unknown` and carries no action. */
export const OUTSIDE_CLASSES = ["outside", "missing", "unknown"] as const;
/** What a dry look found; an unknown code reads as `unknown`. */
export const OUTSIDE_VERDICTS = [
  "holds_base",
  "protected",
  "detached",
  "locked",
  "gone",
  "gone_unique",
  "has_changes",
  "only_here",
  "clean",
  "unreadable",
  "not_checked",
  "merged",
  "submodule",
  "unknown",
] as const;
export const OUTSIDE_OUTCOMES = ["removed", "archived", "forgotten", "kept"] as const;
export const OUTSIDE_REASONS = [
  "dirty",
  "git_refused",
  "unknown_state",
  "locked",
  "changed",
  "in_use",
  "pr_open",
  "protected_inside",
  "unknown",
] as const;
/** How a branch was proven merged: `pr` is a merged pull request, `git` is git alone. */
export const OUTSIDE_MERGES = ["pr", "git"] as const;

export type OutsideClass = (typeof OUTSIDE_CLASSES)[number];
export type OutsideVerdict = (typeof OUTSIDE_VERDICTS)[number];
export type OutsideOutcome = (typeof OUTSIDE_OUTCOMES)[number];
export type OutsideReason = (typeof OUTSIDE_REASONS)[number];
export type OutsideMerge = (typeof OUTSIDE_MERGES)[number];

export interface OutsideRowJson {
  path: string;
  branch: string | null;
  /** The HEAD the list saw; sent back with Remove so a moved tree is refused. */
  head: string;
  class: OutsideClass;
  verdict: OutsideVerdict;
  /** Changed files for `has_changes`, unpushed commits for `only_here`; else null. */
  count: number | null;
  /** Printable text from `git worktree lock --reason`; empty when none. */
  lockReason: string;
  /** Git-ignored entries in the folder (deleted with it, never archived); null when not read. */
  ignoredCount: number | null;
  /** Up to five of their relative names, untrusted text; a trailing `/` marks a folder. */
  ignored: string[];
  remove: boolean;
  adopt: boolean;
  forget: boolean;
  unlockNeeded: boolean;
  /** The merge proof; null when none, absent, or a kind this client does not know. */
  merge: OutsideMerge | null;
  /** The pull request number, a positive integer; null when none or unreadable. */
  prNumber: number | null;
  /** A pull request for the branch is still open. */
  prOpen: boolean;
}
export interface OutsideListingJson {
  rows: OutsideRowJson[];
  /** Trees under `.claude/worktrees/`, counted but not listed. */
  claudeCount: number;
  /** Branch names that count as the base for "holds main". */
  base: string[];
}
export interface OutsideRemovalJson {
  outcome: OutsideOutcome;
  reason: OutsideReason | null;
  /** Ignored entries that went with a removed or archived folder; null when not read. */
  ignoredCount: number | null;
}
export interface OutsideAdmission {
  policy_revision: number;
  root_physical_id: string;
}
export interface OutsideApi {
  list(workspaceId: string, signal?: AbortSignal): Promise<OutsideListingJson>;
  remove(
    workspaceId: string,
    body: OutsideAdmission & {
      path: string;
      head: string;
      unlock: boolean;
      /** The ignored count the row showed when it was chosen; the server keeps a tree with more now. */
      ignoredCount: number | null;
    },
    signal?: AbortSignal,
  ): Promise<OutsideRemovalJson>;
  adopt(
    workspaceId: string,
    body: OutsideAdmission & { path: string; name?: string | null },
    signal?: AbortSignal,
  ): Promise<WorktreeJson>;
  move(
    worktreeId: string,
    body: OutsideAdmission & { name: string },
    signal?: AbortSignal,
  ): Promise<WorktreeJson>;
}

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const str = (value: unknown): value is string => typeof value === "string";
const uuid = (value: unknown): value is string => str(value) && UUID.test(value);
const count = (value: unknown): value is number =>
  Number.isSafeInteger(value) && (value as number) >= 0;
/** A count, or null or absent for "not read". */
const optionalCount = (value: unknown): boolean =>
  value === undefined || value === null || count(value);
const oneOf = <T extends string>(set: readonly T[], value: unknown): value is T =>
  set.includes(value as T);
const unavailable = () => new RootsApiError("unavailable");
// biome-ignore lint/suspicious/noControlCharactersInRegex: strips control characters from Git text
const CONTROL = /[\u0000-\u001f\u007f-\u009f]/g;

function parseRow(value: unknown): OutsideRowJson {
  const row = record(value);
  if (
    !row ||
    !str(row.path) ||
    !row.path ||
    (row.branch !== null && !str(row.branch)) ||
    !str(row.head) ||
    !OID.test(row.head) ||
    (row.count !== null && !count(row.count)) ||
    (row.lock_reason !== undefined && !str(row.lock_reason)) ||
    !optionalCount(row.ignored_count) ||
    !(
      row.ignored === undefined ||
      (Array.isArray(row.ignored) && row.ignored.length <= IGNORED_SHOWN && row.ignored.every(str))
    ) ||
    typeof row.remove !== "boolean" ||
    typeof row.adopt !== "boolean" ||
    typeof row.forget !== "boolean" ||
    typeof row.unlock_needed !== "boolean" ||
    !(row.merge === undefined || row.merge === null || str(row.merge)) ||
    !(row.pr_open === undefined || typeof row.pr_open === "boolean")
  )
    throw unavailable();
  // A row the window cannot read, or one that holds a submodule, offers no action.
  const known =
    oneOf(OUTSIDE_CLASSES, row.class) &&
    oneOf(OUTSIDE_VERDICTS, row.verdict) &&
    row.verdict !== "submodule";
  const reason = ((row.lock_reason as string | undefined) ?? "")
    .replace(CONTROL, "")
    .slice(0, LOCK_REASON_MAX);
  return {
    path: row.path,
    branch: row.branch as string | null,
    head: row.head,
    class: oneOf(OUTSIDE_CLASSES, row.class) ? row.class : "unknown",
    verdict: oneOf(OUTSIDE_VERDICTS, row.verdict) ? row.verdict : "unknown",
    count: row.count as number | null,
    lockReason: reason,
    ignoredCount: (row.ignored_count as number | null | undefined) ?? null,
    ignored: ((row.ignored as string[] | undefined) ?? []).map((name) =>
      name.replace(CONTROL, "").slice(0, IGNORED_NAME_MAX),
    ),
    remove: known && row.remove,
    adopt: known && row.adopt,
    forget: known && row.forget,
    unlockNeeded: known && row.unlock_needed,
    merge: oneOf(OUTSIDE_MERGES, row.merge) ? row.merge : null,
    prNumber:
      Number.isSafeInteger(row.pr_number) && (row.pr_number as number) > 0
        ? (row.pr_number as number)
        : null,
    prOpen: row.pr_open === true,
  };
}

function parseWorktree(value: unknown): WorktreeJson {
  const row = record(value);
  if (
    !row ||
    !uuid(row.worktree_id) ||
    !uuid(row.workspace_id) ||
    !str(row.branch) ||
    !str(row.base_oid) ||
    !OID.test(row.base_oid) ||
    !str(row.path) ||
    !oneOf(["creating", "ready", "removing", "removed", "kept"] as const, row.state) ||
    !str(row.created_at) ||
    !str(row.updated_at)
  )
    throw unavailable();
  return {
    worktree_id: row.worktree_id,
    workspace_id: row.workspace_id,
    branch: row.branch,
    base_oid: row.base_oid,
    path: row.path,
    state: row.state,
    created_at: row.created_at,
    updated_at: row.updated_at,
  };
}

export function createOutsideApi(token: string, fetchImpl: typeof fetch = fetch): OutsideApi {
  async function call(
    method: "GET" | "POST",
    url: string,
    body: unknown,
    timeout: number,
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
      const answer = record(await boundedJson(response, MAX).catch(() => null));
      if (response.ok && answer) return answer;
      const error = record(answer?.error);
      if (!error || !str(error.code) || !error.code) throw unavailable();
      throw new RootsApiError(error.code);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }
  const needId = (id: string) => {
    if (!uuid(id)) throw new RootsApiError("invalid_workspace");
  };
  const admission = (body: OutsideAdmission) => ({
    policy_revision: body.policy_revision,
    root_physical_id: body.root_physical_id,
  });
  return {
    async list(workspaceId, signal) {
      needId(workspaceId);
      const answer = await call(
        "GET",
        `/api/v2/code/${workspaceId}/outside-worktrees`,
        null,
        TIMEOUT,
        signal,
      );
      const { rows, claude_count: claudeCount, base } = answer;
      if (
        !Array.isArray(rows) ||
        rows.length > MAX_ROWS ||
        !count(claudeCount) ||
        !Array.isArray(base) ||
        !base.every(str)
      )
        throw unavailable();
      return { rows: rows.map(parseRow), claudeCount, base: [...base] };
    },
    async remove(workspaceId, body, signal) {
      needId(workspaceId);
      const answer = await call(
        "POST",
        `/api/v2/code/${workspaceId}/outside-worktrees/remove`,
        {
          ...admission(body),
          path: body.path,
          head: body.head,
          unlock: body.unlock,
          ignored_count: body.ignoredCount ?? null,
        },
        ACT_TIMEOUT,
        signal,
      );
      const { outcome, reason, ignored_count: ignoredCount } = answer;
      if (
        !oneOf(OUTSIDE_OUTCOMES, outcome) ||
        (reason !== null && !str(reason)) ||
        !optionalCount(ignoredCount)
      )
        throw unavailable();
      return {
        outcome,
        reason: reason === null ? null : oneOf(OUTSIDE_REASONS, reason) ? reason : "unknown",
        ignoredCount: (ignoredCount as number | null | undefined) ?? null,
      };
    },
    async adopt(workspaceId, body, signal) {
      needId(workspaceId);
      const answer = await call(
        "POST",
        `/api/v2/code/${workspaceId}/outside-worktrees/adopt`,
        { ...admission(body), path: body.path, name: body.name ?? null },
        ACT_TIMEOUT,
        signal,
      );
      return parseWorktree(answer.worktree);
    },
    async move(worktreeId, body, signal) {
      needId(worktreeId);
      const answer = await call(
        "POST",
        `/api/v2/worktrees/${worktreeId}/move`,
        { ...admission(body), name: body.name },
        ACT_TIMEOUT,
        signal,
      );
      return parseWorktree(answer.worktree);
    },
  };
}
