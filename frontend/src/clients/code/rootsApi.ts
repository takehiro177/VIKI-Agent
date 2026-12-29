import { boundedJson } from "../boundedResponse";

// The wire format is the server's session-root and worktree routes (`/api/v2/session-roots`,
// `/api/v2/worktrees`, `/api/v2/code/{id}/worktrees`).
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const OID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const TIMEOUT = 15_000;
const CREATE_TIMEOUT = 150_000;
const REMOVE_TIMEOUT = 90_000;
const CLEANUP_TIMEOUT = 120_000;
// A task makes up to 8 worktrees one after another, each as long as one create may take.
const TASK_TIMEOUT = 8 * CREATE_TIMEOUT;
const MAX = 1024 * 1024;
const OVERLOAD_RETRY_MS = 1000;
const STATES = ["creating", "ready", "removing", "removed", "kept"] as const;
const OUTCOMES = ["removed", "kept"] as const;
const REASONS = [
  "dirty",
  "has_archive",
  "git_refused",
  "unknown_state",
  "hidden_changes",
  "worktree_refs",
  "in_progress",
  "unpushed",
  "trash_left",
  "protected_inside",
  "embedded_repo",
] as const;
const BOT_KINDS = ["session", "task", "thread"] as const;
const FINGERPRINT = /^[0-9a-f]{64}$/;
// The cleanup policy's own action and reason codes (`worktree_rules.py::REASONS`, same order),
// distinct from `REASONS` above (remove's own outcome reasons).
const ACTIONS = ["remove", "archive", "keep"] as const;
const DECISION_REASONS = [
  "unknown",
  "adopted",
  "pinned",
  "untrusted",
  "live",
  "bot_chat",
  "locked",
  "missing",
  "recent",
  "submodule",
  "embedded_repo",
  "worktree_refs",
  "hidden_changes",
  "in_progress",
  "branch_changed",
  "merged",
  "pr_open",
  "not_merged",
  "filtered",
  "large_untracked",
  "dirty",
  "unpushed",
  "busy",
  "changed",
  "in_use",
  "git_refused",
  "protected_inside",
] as const;

export type WorktreeState = (typeof STATES)[number];
const ORIGINS = ["ui", "cli", "bot", "adopted"] as const;
/** Who made a worktree; `adopted` ones were made outside VIKI Agent. */
export type WorktreeOrigin = (typeof ORIGINS)[number];
export interface SessionRootJson {
  session_id: string;
  workspace_id: string;
  worktree_id: string | null;
  readonly additional_workspace_ids?: readonly string[];
  /** An Also in start: each additional project's worktree, aligned with
   * `additional_workspace_ids`. Present only beside a `worktree_id`. */
  readonly additional_worktree_ids?: readonly string[];
}
/** One project of a task, with the admission its worktree is made under. */
export interface TaskFolderJson {
  workspace_id: string;
  policy_revision: number;
  root_physical_id: string;
}
/** A Bot's code copy as the worktree list describes it; a null name or title is unknown. */
export interface BotCopyJson {
  kind: (typeof BOT_KINDS)[number];
  bot_name: string | null;
  title: string | null;
  released: boolean;
  /** Absent once the Bot is gone. */
  bot_id?: string;
  /** Sessions that reach a bound task copy, scoped to its Bot's vault. */
  tasks?: { vault_id: string; session_ids: string[] };
}
export interface WorktreeJson {
  worktree_id: string;
  workspace_id: string;
  branch: string;
  base_oid: string;
  path: string;
  state: WorktreeState;
  created_at: string;
  updated_at: string;
  /** Absent in fixtures only: the parser always sets it, and an unknown value reads as `ui`. */
  origin?: WorktreeOrigin;
  /** Absent when no Bot uses the copy, or when the server describes none. */
  bot_copy?: BotCopyJson;
  /** Absent from an older server; the window's rows carry them. */
  name?: string;
  purpose?: string;
  pinned?: boolean;
  /** The Kanban card the worktree was made for; null without one, absent from an older server. */
  card?: { vault_id: string; ref: string } | null;
  /** The chat that made a `cli` tree with `viki-agent worktree new`; null for any other origin,
   * absent from an older server. */
  owner_session?: string | null;
  /** Only on a `kept` worktree whose restore or cleanup was cut short: its work is in its archive. */
  has_archive?: true;
}
export interface RemovalJson {
  worktree: WorktreeJson;
  outcome: (typeof OUTCOMES)[number];
  reason: (typeof REASONS)[number] | null;
  changes: number | null;
  /** With `embedded_repo` only: the folder that holds the repository, relative to the worktree. */
  repository?: string;
}
export interface ArchiveJson {
  branch?: string;
  worktree_id: string;
  oid: string;
  archived_at: string;
}
export interface DecisionJson {
  worktree_id: string;
  action: (typeof ACTIONS)[number];
  reason: (typeof DECISION_REASONS)[number];
  idle_since: string | null;
  eligible_at: string | null;
  bytes: number | null;
  /** True when proven merged with work of its own, false when checked and not merged (or no work
   * yet), null when it could not be checked. Independent of `action` and `reason`. */
  merged?: boolean | null;
  /** The merged pull request that proved or accompanies it. */
  merged_pr?: number | null;
}
/** The server's typed code, or "unavailable" when the answer carries none. `workspaceId` is the
 * project a refused task start names, else null. */
export class RootsApiError extends Error {
  constructor(
    readonly code: string,
    readonly workspaceId: string | null = null,
  ) {
    super(code);
  }
}
export interface RootsApi {
  roots(signal?: AbortSignal): Promise<{ roots: SessionRootJson[]; truncated: boolean }>;
  record(root: SessionRootJson, signal?: AbortSignal): Promise<SessionRootJson>;
  copyForContinuation?(sessionId: string, sourceId: string): Promise<SessionRootJson>;
  /** A worktree named `name` on `viki/<name>` in each of 1 to 8 projects, all or none,
   * recorded as one session's root. The worktrees come back in folder order. Optional so older
   * fakes stay valid: without it New worktree offers no Also in. */
  startTask?(
    body: {
      session_id: string;
      name: string;
      purpose?: string;
      folders: readonly TaskFolderJson[];
    },
    signal?: AbortSignal,
  ): Promise<{ root: SessionRootJson; worktrees: WorktreeJson[] }>;
  worktrees(signal?: AbortSignal): Promise<{ worktrees: WorktreeJson[]; truncated: boolean }>;
  create(
    workspaceId: string,
    body:
      | { policy_revision: number; root_physical_id: string; branch: string }
      | {
          policy_revision: number;
          root_physical_id: string;
          name: string;
          branch?: string;
          base?: string;
          purpose?: string;
        },
    signal?: AbortSignal,
  ): Promise<WorktreeJson>;
  /** Finishes a worktree: removed when its work is merged, else archived with its branch kept.
   * Answers the verdict it acted on; a keep reason is refused with its code. Optional so older
   * fakes stay valid. */
  done?(worktreeId: string, signal?: AbortSignal): Promise<DecisionJson>;
  remove(
    worktreeId: string,
    body: { policy_revision: number; root_physical_id: string },
    signal?: AbortSignal,
  ): Promise<RemovalJson>;
  archives(
    workspaceId: string,
    signal?: AbortSignal,
  ): Promise<{ enabled: boolean; archives: ArchiveJson[] }>;
  cleanup(workspaceId: string, signal?: AbortSignal): Promise<DecisionJson[]>;
  restore(
    worktreeId: string,
    body: { policy_revision: number; root_physical_id: string },
    signal?: AbortSignal,
  ): Promise<WorktreeJson>;
  /** The folder's saved Git-settings fingerprint; null when none is saved. Optional so older
   * fakes stay valid: without it the Worktrees tab cannot offer to confirm settings. */
  gitSettings?(workspaceId: string, signal?: AbortSignal): Promise<string | null>;
  /** Replaces `expected_fingerprint` with the folder's current settings, if it is still saved. */
  confirmGitSettings?(
    workspaceId: string,
    body: { policy_revision: number; root_physical_id: string; expected_fingerprint: string },
    signal?: AbortSignal,
  ): Promise<string>;
}

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const str = (value: unknown): value is string => typeof value === "string";
const uuid = (value: unknown): value is string => str(value) && UUID.test(value);
const oneOf = <T extends string>(set: readonly T[], value: unknown): value is T =>
  set.includes(value as T);
const unavailable = () => new RootsApiError("unavailable");
/** A relative path that stays inside its folder on every platform. */
const insideRef = (value: unknown): value is string =>
  str(value) &&
  !/^[A-Za-z]:/.test(value) &&
  !value.split(/[\\/]/).some((part) => part === "" || part === "." || part === "..");

/** A root row: one folder, a folder with up to 7 extra folders, a worktree, or an Also in start:
 * a worktree whose every extra folder names its own worktree in the aligned list. */
function parseRoot(value: unknown): SessionRootJson {
  const row = record(value);
  if (!row || !uuid(row.session_id) || !uuid(row.workspace_id)) throw unavailable();
  if (row.worktree_id !== null && !uuid(row.worktree_id)) throw unavailable();
  const additional = row.additional_workspace_ids;
  const worktrees = row.additional_worktree_ids;
  const ids = (list: unknown, own: unknown): list is string[] =>
    Array.isArray(list) &&
    list.length <= 7 &&
    [...list].every((id) => uuid(id) && id !== own) &&
    new Set(list).size === list.length;
  if (additional !== undefined && !ids(additional, row.workspace_id)) throw unavailable();
  if (worktrees !== undefined && !ids(worktrees, row.worktree_id)) throw unavailable();
  const extras = (additional as string[] | undefined) ?? [];
  const extraTrees = (worktrees as string[] | undefined) ?? [];
  // Extra folders beside a worktree only as a task, each with its worktree; none without extras.
  if (
    (row.worktree_id === null && extraTrees.length > 0) ||
    (row.worktree_id !== null && extraTrees.length !== extras.length)
  )
    throw unavailable();
  return {
    session_id: row.session_id,
    workspace_id: row.workspace_id,
    worktree_id: row.worktree_id,
    ...(extras.length ? { additional_workspace_ids: [...extras] } : {}),
    ...(extraTrees.length ? { additional_worktree_ids: [...extraTrees] } : {}),
  };
}

export function parseWorktree(value: unknown): WorktreeJson {
  const row = record(value);
  if (
    !row ||
    !uuid(row.worktree_id) ||
    !uuid(row.workspace_id) ||
    !str(row.branch) ||
    !str(row.base_oid) ||
    !OID.test(row.base_oid) ||
    !str(row.path) ||
    !oneOf(STATES, row.state) ||
    !str(row.created_at) ||
    !str(row.updated_at)
  )
    throw unavailable();
  if (
    (row.name !== undefined && !str(row.name)) ||
    (row.purpose !== undefined && !str(row.purpose)) ||
    (row.pinned !== undefined && typeof row.pinned !== "boolean") ||
    (row.owner_session !== undefined &&
      row.owner_session !== null &&
      typeof row.owner_session !== "string")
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
    origin: oneOf(ORIGINS, row.origin) ? row.origin : "ui",
    ...(row.bot_copy === undefined ? {} : { bot_copy: parseBotCopy(row.bot_copy) }),
    ...(row.name === undefined ? {} : { name: row.name as string }),
    ...(row.purpose === undefined ? {} : { purpose: row.purpose as string }),
    ...(row.pinned === undefined ? {} : { pinned: row.pinned as boolean }),
    ...(row.card === undefined ? {} : { card: parseCard(row.card) }),
    ...(row.owner_session === undefined
      ? {}
      : { owner_session: row.owner_session as string | null }),
    ...(row.has_archive === true ? { has_archive: true as const } : {}),
  };
}

function parseCard(value: unknown): { vault_id: string; ref: string } | null {
  if (value === null) return null;
  const row = record(value);
  if (!row || !str(row.vault_id) || !str(row.ref)) throw unavailable();
  return { vault_id: row.vault_id, ref: row.ref };
}

function parseBotCopy(value: unknown): BotCopyJson {
  const row = record(value);
  const label = (text: unknown) => text === null || str(text);
  if (
    !row ||
    !oneOf(BOT_KINDS, row.kind) ||
    !label(row.bot_name) ||
    !label(row.title) ||
    typeof row.released !== "boolean" ||
    (row.bot_id !== undefined && !uuid(row.bot_id))
  )
    throw unavailable();
  let tasks: BotCopyJson["tasks"];
  if (row.tasks !== undefined) {
    const link = record(row.tasks);
    if (
      row.kind !== "task" ||
      row.released ||
      !link ||
      !uuid(link.vault_id) ||
      !Array.isArray(link.session_ids) ||
      link.session_ids.length > 4097 ||
      !link.session_ids.every(uuid) ||
      new Set(link.session_ids).size !== link.session_ids.length
    )
      throw unavailable();
    tasks = { vault_id: link.vault_id, session_ids: link.session_ids };
  }
  return {
    kind: row.kind,
    bot_name: row.bot_name as string | null,
    title: row.title as string | null,
    released: row.released,
    ...(row.bot_id === undefined ? {} : { bot_id: row.bot_id }),
    ...(tasks ? { tasks } : {}),
  };
}

function parseArchive(value: unknown): ArchiveJson {
  const row = record(value);
  if (
    !row ||
    !uuid(row.worktree_id) ||
    !str(row.oid) ||
    !OID.test(row.oid) ||
    !str(row.archived_at) ||
    (row.branch !== undefined && !str(row.branch))
  )
    throw unavailable();
  return {
    worktree_id: row.worktree_id,
    oid: row.oid,
    archived_at: row.archived_at,
    ...(row.branch === undefined ? {} : { branch: row.branch }),
  };
}

export function parseDecision(value: unknown): DecisionJson {
  const row = record(value);
  if (!row || !uuid(row.worktree_id)) throw unavailable();
  const { action, reason, idle_since, eligible_at, bytes, merged, merged_pr } = row;
  if (
    (merged !== undefined && merged !== null && typeof merged !== "boolean") ||
    (merged_pr !== undefined && merged_pr !== null && !Number.isSafeInteger(merged_pr)) ||
    !oneOf(ACTIONS, action) ||
    !oneOf(DECISION_REASONS, reason) ||
    (idle_since !== null && !str(idle_since)) ||
    (eligible_at !== null && !str(eligible_at)) ||
    (bytes !== null && !(Number.isSafeInteger(bytes) && (bytes as number) >= 0))
  )
    throw unavailable();
  return {
    worktree_id: row.worktree_id,
    action,
    reason,
    idle_since: idle_since as string | null,
    eligible_at: eligible_at as string | null,
    bytes: bytes as number | null,
    ...(merged === undefined ? {} : { merged: merged as boolean | null }),
    ...(merged_pr === undefined ? {} : { merged_pr: merged_pr as number | null }),
  };
}

function parseList<T>(
  body: Record<string, unknown>,
  key: string,
  parse: (value: unknown) => T,
): { items: T[]; truncated: boolean } {
  const rows = body[key];
  if (!Array.isArray(rows) || typeof body.truncated !== "boolean") throw unavailable();
  return { items: rows.map(parse), truncated: body.truncated };
}

export function createRootsApi(token: string, fetchImpl: typeof fetch = fetch): RootsApi {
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
  // The server refuses a 429 before doing anything, so a POST is safe to send once more; a GET is
  // not sent again: the store polls the lists, and Refresh reads a cleanup plan anew.
  async function call(
    method: "GET" | "POST",
    url: string,
    body: unknown,
    timeout: number,
    signal?: AbortSignal,
    maximum = MAX,
  ): Promise<Record<string, unknown>> {
    try {
      return await send(method, url, body, timeout, signal, maximum);
    } catch (error) {
      if (method !== "POST" || !(error instanceof RootsApiError) || error.code !== "overloaded")
        throw error;
      await pause(OVERLOAD_RETRY_MS, signal);
      return send(method, url, body, timeout, signal, maximum);
    }
  }
  async function send(
    method: "GET" | "POST",
    url: string,
    body: unknown,
    timeout: number,
    signal?: AbortSignal,
    maximum = MAX,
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
      const answer = record(await boundedJson(response, maximum).catch(() => null));
      if (response.ok && answer) return answer;
      // A refusal carries {error: {code, message}}; the code alone is acted on.
      const error = record(answer?.error);
      if (!error || !str(error.code) || !error.code) throw unavailable();
      throw new RootsApiError(error.code, uuid(error.workspace_id) ? error.workspace_id : null);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }
  const needId = (id: string) => {
    if (!uuid(id)) throw new RootsApiError("invalid_workspace");
  };
  return {
    async roots(signal) {
      const { items, truncated } = parseList(
        await call("GET", "/api/v2/session-roots", null, TIMEOUT, signal, 2 * MAX),
        "roots",
        parseRoot,
      );
      return { roots: items, truncated };
    },
    async copyForContinuation(sessionId, sourceId) {
      if (!UUID.test(sessionId) || !UUID.test(sourceId) || sessionId === sourceId)
        throw new RootsApiError("invalid_workspace");
      const result = await call(
        "POST",
        "/api/v2/session-roots",
        { session_id: sessionId, copy_from: sourceId },
        TIMEOUT,
      );
      return parseRoot(result.root);
    },
    async record(root, signal) {
      let body: SessionRootJson;
      try {
        body = parseRoot(root);
      } catch {
        throw new RootsApiError("invalid_workspace");
      }
      // A task's worktrees are made by `startTask`; a recorded root never names them.
      // The server's root POST takes one folder and its worktree; extra folders are not recorded.
      if (body.additional_workspace_ids || body.additional_worktree_ids)
        throw new RootsApiError("invalid_workspace");
      return parseRoot((await call("POST", "/api/v2/session-roots", body, TIMEOUT, signal)).root);
    },
    async startTask(body, signal) {
      const folders = body.folders.map((folder) => ({
        workspace_id: folder.workspace_id,
        policy_revision: folder.policy_revision,
        root_physical_id: folder.root_physical_id,
      }));
      if (
        !uuid(body.session_id) ||
        folders.length < 1 ||
        folders.length > 8 ||
        folders.some((folder) => !uuid(folder.workspace_id)) ||
        new Set(folders.map((folder) => folder.workspace_id)).size !== folders.length
      )
        throw new RootsApiError("invalid_workspace");
      const answer = await call(
        "POST",
        "/api/v2/session-roots",
        {
          session_id: body.session_id,
          name: body.name,
          ...(body.purpose ? { purpose: body.purpose } : {}),
          folders,
        },
        TASK_TIMEOUT,
        signal,
      );
      const root = parseRoot(answer.root);
      if (
        root.session_id !== body.session_id ||
        root.worktree_id === null ||
        !Array.isArray(answer.worktrees) ||
        answer.worktrees.length !== folders.length
      )
        throw unavailable();
      const worktrees = answer.worktrees.map(parseWorktree);
      // The answer is the task asked for: the same session, folders and worktrees, in order.
      const trees = [root.worktree_id, ...(root.additional_worktree_ids ?? [])];
      const projects = [root.workspace_id, ...(root.additional_workspace_ids ?? [])];
      if (
        projects.length !== folders.length ||
        worktrees.some(
          (row, index) =>
            row.state !== "ready" ||
            row.worktree_id !== trees[index] ||
            row.workspace_id !== projects[index] ||
            row.workspace_id !== folders[index]?.workspace_id,
        )
      )
        throw unavailable();
      return { root, worktrees };
    },
    async worktrees(signal) {
      const { items, truncated } = parseList(
        await call("GET", "/api/v2/worktrees", null, TIMEOUT, signal),
        "worktrees",
        parseWorktree,
      );
      return { worktrees: items, truncated };
    },
    async create(workspaceId, body, signal) {
      needId(workspaceId);
      const answer = await call(
        "POST",
        `/api/v2/code/${workspaceId}/worktrees`,
        body,
        CREATE_TIMEOUT,
        signal,
      );
      return parseWorktree(answer.worktree);
    },
    async done(worktreeId, signal) {
      needId(worktreeId);
      const answer = await call(
        "POST",
        `/api/v2/worktrees/${worktreeId}/done`,
        {},
        REMOVE_TIMEOUT,
        signal,
      );
      return parseDecision(answer.decision);
    },
    async remove(worktreeId, body, signal) {
      needId(worktreeId);
      const answer = await call(
        "POST",
        `/api/v2/worktrees/${worktreeId}/remove`,
        body,
        REMOVE_TIMEOUT,
        signal,
      );
      const { outcome, reason, changes, repository } = answer;
      if (
        !oneOf(OUTCOMES, outcome) ||
        (reason !== null && !oneOf(REASONS, reason)) ||
        (changes !== null && !(Number.isSafeInteger(changes) && (changes as number) >= 0)) ||
        (reason === "embedded_repo" ? !insideRef(repository) : repository !== undefined)
      )
        throw unavailable();
      return {
        worktree: parseWorktree(answer.worktree),
        outcome,
        reason: reason as RemovalJson["reason"],
        changes: changes as number | null,
        ...(repository === undefined ? {} : { repository: repository as string }),
      };
    },
    async archives(workspaceId, signal) {
      needId(workspaceId);
      const answer = await call(
        "GET",
        `/api/v2/code/${workspaceId}/worktree-archives`,
        null,
        TIMEOUT,
        signal,
      );
      if (typeof answer.enabled !== "boolean" || !Array.isArray(answer.archives))
        throw unavailable();
      return { enabled: answer.enabled, archives: answer.archives.map(parseArchive) };
    },
    async cleanup(workspaceId, signal) {
      needId(workspaceId);
      const answer = await call(
        "GET",
        `/api/v2/code/${workspaceId}/worktree-cleanup`,
        null,
        CLEANUP_TIMEOUT,
        signal,
      );
      if (!Array.isArray(answer.decisions)) throw unavailable();
      return answer.decisions.map(parseDecision);
    },
    async restore(worktreeId, body, signal) {
      needId(worktreeId);
      const answer = await call(
        "POST",
        `/api/v2/worktrees/${worktreeId}/restore`,
        body,
        CREATE_TIMEOUT,
        signal,
      );
      return parseWorktree(answer.worktree);
    },
    async gitSettings(workspaceId, signal) {
      needId(workspaceId);
      const { fingerprint } = await call(
        "GET",
        `/api/v2/code/${workspaceId}/git-settings`,
        null,
        TIMEOUT,
        signal,
      );
      if (fingerprint === null) return null;
      if (!str(fingerprint) || !FINGERPRINT.test(fingerprint)) throw unavailable();
      return fingerprint;
    },
    async confirmGitSettings(workspaceId, body, signal) {
      needId(workspaceId);
      if (!FINGERPRINT.test(body.expected_fingerprint)) throw new RootsApiError("invalid_body");
      const { fingerprint } = await call(
        "POST",
        `/api/v2/code/${workspaceId}/git-settings`,
        {
          policy_revision: body.policy_revision,
          root_physical_id: body.root_physical_id,
          expected_fingerprint: body.expected_fingerprint,
        },
        CREATE_TIMEOUT,
        signal,
      );
      if (!str(fingerprint) || !FINGERPRINT.test(fingerprint)) throw unavailable();
      return fingerprint;
    },
  };
}
