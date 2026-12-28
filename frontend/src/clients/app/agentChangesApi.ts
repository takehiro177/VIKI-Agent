import { boundedJson } from "../boundedResponse";

// The wire format is the server's window-token-only Apply surface: `GET /api/v2/agent-changes`
// and `POST /api/v2/agent-changes/{change_id}`.
const BASE = "/api/v2/agent-changes";
// Held changes and notices carry their values whole. A routine or profile summary is at most
// 384 KiB serialized (the server refuses a longer one), and 24 MiB holds a full list of them. A
// smaller bound would fail the whole read and hide every card.
const MAX = 24 * 1024 * 1024;
const TIMEOUT = 15_000;
// An apply answers only when its work ends. The longest one archives or restores a worktree:
// several Git calls in a row, each allowed up to two minutes.
const APPLY_TIMEOUT = 600_000;

export interface SettingChangeSummary {
  key: string;
  /** The current value, whole; a reset discards it. */
  from: unknown;
  /** The value Apply stores, whole; null for a reset. */
  to: unknown;
  reset: boolean;
}
export interface ScheduleSummary {
  kind: "manual" | "daily" | "weekly" | "monthly";
  times: string[];
  days: number[];
  timezone: string | null;
  /** `YYYY-MM-DD`; absent when the routine has no such date, or the server is older. */
  start_date?: string;
  end_date?: string;
}
export interface ProfileRef {
  profile_id: string;
  name: string;
}
export interface WorkspaceRef {
  workspace_id: string;
  name: string;
}
export interface RoutineEnableSummary {
  routine_id: string;
  name: string;
  revision: number;
  /** Omitted by an older server, or dropped here if malformed — never thrown on. */
  schedule?: ScheduleSummary;
  profile?: ProfileRef;
  workspace?: WorkspaceRef;
  /** The seat whose waiting Kanban cards it starts; absent when it takes none. */
  cards_seat?: string;
  /** The routine's whole prompt. */
  prompt?: string;
}
export interface WorktreeDoneSummary {
  worktree_id: string;
  name: string;
  project: string;
  branch: string;
  path: string;
}
/** A held adopt, move or remove of a worktree the app did not make. `name` is the row's name
 * (for a move, the new one); `path` the tree's folder. */
export type WorktreeChangeAction = "adopt" | "move" | "remove" | "setup" | "update" | "abort";
export interface WorktreeChangeSummary {
  action: WorktreeChangeAction;
  name: string;
  project: string;
  branch: string;
  path: string;
  /** Remove only: git-ignored entries the tree held when the hold was made. `""` is none, digits a count
   * above zero, `"unknown"` not read (also any missing or odd text); always `""` for adopt and move. */
  ignored: string;
  /** Setup only: the saved check's name, the start commit and why the run waits (`chat_made`,
   * `restored`, or other text); absent for every other action. */
  check?: string;
  start?: string;
  reason?: string;
  /** Update only: where the merge comes from; absent for every other action. */
  source?: "base" | "remote";
}
const MANAGE_ACTIONS = [
  "routine_edit",
  "routine_pause",
  "routine_delete",
  "routine_test",
  "bot_create",
  "bot_delete",
  "profile_create",
  "profile_edit",
] as const;
export type ManageAction = (typeof MANAGE_ACTIONS)[number];
const FACT_LABELS = [
  "profile",
  "vault",
  "state",
  "bots",
  "routines",
  "mode",
  "model",
  "cards",
] as const;
export interface ManageFact {
  label: (typeof FACT_LABELS)[number];
  value: string;
}
export interface ManageFieldChange {
  field: string;
  /** null when there was no value before: only the new one is shown. */
  from: unknown;
  to: unknown;
}
/** A chat's change to a routine, Bot or profile, held (`manage`) or already made (`managed`). */
export interface ManageSummary {
  action: ManageAction;
  name: string;
  /** Routine actions only. */
  routine_id?: string;
  facts: ManageFact[];
  changes: ManageFieldChange[];
}
export type AgentChange = HeldChange & {
  /** Absent while it waits for Apply or Reject. A failed one stays listed until dismissed. */
  state?: "applying" | "failed";
  /** Failed only: why, or "". */
  error?: string;
};
type HeldChange =
  | {
      change_id: string;
      session_id: string;
      kind: "manage";
      summary: ManageSummary;
      expires_in_s: number;
    }
  | {
      change_id: string;
      session_id: string;
      kind: "worktree_change";
      summary: WorktreeChangeSummary;
      expires_in_s: number;
    }
  | {
      change_id: string;
      session_id: string;
      kind: "worktree_done";
      summary: WorktreeDoneSummary;
      expires_in_s: number;
    }
  | {
      change_id: string;
      session_id: string;
      kind: "setting";
      summary: SettingChangeSummary;
      expires_in_s: number;
    }
  | {
      change_id: string;
      session_id: string;
      kind: "routine_enable";
      summary: RoutineEnableSummary;
      expires_in_s: number;
    };

/** A routine a chat added, tested and turned on by itself: shown after the fact, with no Apply. */
export interface RoutineAddedNotice {
  change_id: string;
  session_id: string;
  kind: "routine_added";
  summary: {
    routine_id: string;
    name: string;
    schedule: ScheduleSummary;
    profile: ProfileRef;
    workspace: WorkspaceRef;
    runs_as_bot: boolean;
    /** The seat whose waiting Kanban cards it starts; absent when it takes none. */
    cards_seat?: string;
    prompt: string;
  };
  /** The owner paused it: the chat can no longer run it or turn it on. An older server omits it. */
  stopped: boolean;
}

export type AgentNotice =
  | RoutineAddedNotice
  | {
      change_id: string;
      session_id: string;
      kind: "managed";
      summary: ManageSummary;
      stopped: boolean;
    }
  | {
      change_id: string;
      session_id: string;
      kind: "bot_added";
      summary: { bot_id: string; name: string; profile_id: string; workspace_id: string };
      stopped: boolean;
    };

/** The server's typed `{code, message}`; "unavailable" when the answer carries neither. */
export class AgentChangesApiError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export interface AgentChangesApi {
  list(
    signal?: AbortSignal,
  ): Promise<{ seq: number; changes: AgentChange[]; notices: AgentNotice[] }>;
  decide(id: string, decision: "apply" | "reject" | "dismiss" | "stop"): Promise<{ state: string }>;
}

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
const str = (value: unknown): value is string => typeof value === "string";
const finite = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);
const stringArray = (value: unknown): value is string[] => Array.isArray(value) && value.every(str);
const numberArray = (value: unknown): value is number[] =>
  Array.isArray(value) && value.every(finite);
const WORKTREE_ACTIONS = new Set(["adopt", "move", "remove", "setup", "update", "abort"]);
const IGNORED_COUNT = /^[1-9][0-9]{0,8}$/;

/** What a remove hold says of the tree's git-ignored files: `""`, a count above zero, or `"unknown"`. */
function ignoredOf(action: string, value: unknown): string {
  if (action !== "remove") return "";
  if (value === "" || value === "0") return "";
  return str(value) && IGNORED_COUNT.test(value) ? value : "unknown";
}
const SCHEDULE_KINDS = new Set(["manual", "daily", "weekly", "monthly"]);
const dateOrNone = (value: unknown): value is string | null | undefined =>
  value === undefined || value === null || str(value);

/** Dropped (undefined) rather than thrown on: an older server sends no `schedule` at all, and a
 * malformed one is no better than a missing one. */
function parseSchedule(value: unknown): ScheduleSummary | undefined {
  const row = record(value);
  if (
    !row ||
    !str(row.kind) ||
    !SCHEDULE_KINDS.has(row.kind) ||
    !stringArray(row.times) ||
    !numberArray(row.days) ||
    !(row.timezone === null || str(row.timezone)) ||
    !dateOrNone(row.start_date) ||
    !dateOrNone(row.end_date)
  )
    return undefined;
  return {
    kind: row.kind as ScheduleSummary["kind"],
    times: row.times,
    days: row.days,
    timezone: row.timezone,
    ...(row.start_date ? { start_date: row.start_date } : {}),
    ...(row.end_date ? { end_date: row.end_date } : {}),
  };
}

function parseProfile(value: unknown): ProfileRef | undefined {
  const row = record(value);
  if (!row || !str(row.profile_id) || !str(row.name)) return undefined;
  return { profile_id: row.profile_id, name: row.name };
}

function parseWorkspace(value: unknown): WorkspaceRef | undefined {
  const row = record(value);
  if (!row || !str(row.workspace_id) || !str(row.name)) return undefined;
  return { workspace_id: row.workspace_id, name: row.name };
}

/** All or nothing: an entry this build cannot read would leave part of the change unshown, and the
 * owner must not Apply what they cannot see. */
function parseManage(summary: Record<string, unknown>): ManageSummary | null {
  const action = MANAGE_ACTIONS.find((known) => known === summary.action);
  const { name, routine_id } = summary;
  if (!action || !str(name) || !(routine_id === undefined || str(routine_id))) return null;
  if (!Array.isArray(summary.facts) || !Array.isArray(summary.changes)) return null;
  const facts: ManageFact[] = [];
  for (const raw of summary.facts) {
    const row = record(raw);
    const label = FACT_LABELS.find((known) => known === row?.label);
    if (!row || !label || !str(row.value)) return null;
    facts.push({ label, value: row.value });
  }
  const changes: ManageFieldChange[] = [];
  for (const raw of summary.changes) {
    const row = record(raw);
    if (!row || !str(row.field) || !("from" in row) || !("to" in row)) return null;
    changes.push({ field: row.field, from: row.from, to: row.to });
  }
  return { action, name, ...(routine_id === undefined ? {} : { routine_id }), facts, changes };
}

/** A change with an unknown `state` is dropped: a card must not offer Apply for what may have run. */
function parseChange(value: unknown): AgentChange | null {
  const held = parseHeld(value);
  const row = record(value);
  if (!held || !row || row.state === undefined) return held;
  if (row.state === "applying") return { ...held, state: "applying" };
  if (row.state !== "failed") return null;
  return { ...held, state: "failed", error: str(row.error) ? row.error : "" };
}

/** An unrecognized `kind`, or a summary missing that kind's own fields, is dropped rather than
 * failing the whole list: a server ahead of this build may add a kind. */
function parseHeld(value: unknown): HeldChange | null {
  const row = record(value);
  if (!row || !str(row.change_id) || !str(row.session_id) || !finite(row.expires_in_s)) return null;
  const summary = record(row.summary);
  if (!summary) return null;
  if (row.kind === "manage") {
    const managed = parseManage(summary);
    return (
      managed && {
        change_id: row.change_id,
        session_id: row.session_id,
        kind: "manage",
        summary: managed,
        expires_in_s: row.expires_in_s,
      }
    );
  }
  if (row.kind === "setting" && str(summary.key) && typeof summary.reset === "boolean") {
    return {
      change_id: row.change_id,
      session_id: row.session_id,
      kind: "setting",
      summary: { key: summary.key, from: summary.from, to: summary.to, reset: summary.reset },
      expires_in_s: row.expires_in_s,
    };
  }
  if (
    row.kind === "routine_enable" &&
    str(summary.routine_id) &&
    str(summary.name) &&
    finite(summary.revision)
  ) {
    const routineSummary: RoutineEnableSummary = {
      routine_id: summary.routine_id,
      name: summary.name,
      revision: summary.revision,
    };
    const schedule = parseSchedule(summary.schedule);
    const profile = parseProfile(summary.profile);
    const workspace = parseWorkspace(summary.workspace);
    const prompt = str(summary.prompt) ? summary.prompt : undefined;
    // exactOptionalPropertyTypes: an absent optional field is fine, an explicit `undefined`
    // value is not, so a malformed or missing one is left off rather than set to undefined.
    if (schedule !== undefined) routineSummary.schedule = schedule;
    if (profile !== undefined) routineSummary.profile = profile;
    if (workspace !== undefined) routineSummary.workspace = workspace;
    if (str(summary.cards_seat)) routineSummary.cards_seat = summary.cards_seat;
    if (prompt !== undefined) routineSummary.prompt = prompt;
    return {
      change_id: row.change_id,
      session_id: row.session_id,
      kind: "routine_enable",
      summary: routineSummary,
      expires_in_s: row.expires_in_s,
    };
  }
  if (
    row.kind === "worktree_done" &&
    str(summary.worktree_id) &&
    str(summary.name) &&
    str(summary.project) &&
    str(summary.branch) &&
    str(summary.path)
  ) {
    return {
      change_id: row.change_id,
      session_id: row.session_id,
      kind: "worktree_done",
      summary: {
        worktree_id: summary.worktree_id,
        name: summary.name,
        project: summary.project,
        branch: summary.branch,
        path: summary.path,
      },
      expires_in_s: row.expires_in_s,
    };
  }
  if (
    row.kind === "worktree_change" &&
    str(summary.action) &&
    WORKTREE_ACTIONS.has(summary.action) &&
    str(summary.name) &&
    str(summary.project) &&
    str(summary.branch) &&
    str(summary.path) &&
    (summary.action !== "setup" ||
      (str(summary.check) && str(summary.start) && str(summary.reason))) &&
    (summary.action !== "update" || summary.source === "base" || summary.source === "remote")
  ) {
    return {
      change_id: row.change_id,
      session_id: row.session_id,
      kind: "worktree_change",
      summary: {
        action: summary.action as WorktreeChangeAction,
        name: summary.name,
        project: summary.project,
        branch: summary.branch,
        path: summary.path,
        ignored: ignoredOf(summary.action, summary.ignored),
        ...(summary.action === "setup"
          ? {
              check: summary.check as string,
              start: summary.start as string,
              reason: summary.reason as string,
            }
          : {}),
        ...(summary.action === "update" ? { source: summary.source as "base" | "remote" } : {}),
      },
      expires_in_s: row.expires_in_s,
    };
  }
  return null;
}

/** Dropped (null) like an unknown change: a malformed notice must not hide the others. */
function parseNotice(value: unknown): AgentNotice | null {
  const row = record(value);
  if (!row || !str(row.change_id) || !str(row.session_id)) return null;
  const summary = record(row.summary);
  if (!summary) return null;
  const head = {
    change_id: row.change_id,
    session_id: row.session_id,
    stopped: row.stopped === true,
  };
  if (row.kind === "managed") {
    const managed = parseManage(summary);
    return managed && { ...head, kind: "managed", summary: managed };
  }
  if (row.kind === "bot_added") {
    const { bot_id, name, profile_id, workspace_id } = summary;
    if (!str(bot_id) || !str(name) || !str(profile_id) || !str(workspace_id)) return null;
    return { ...head, kind: "bot_added", summary: { bot_id, name, profile_id, workspace_id } };
  }
  if (row.kind !== "routine_added") return null;
  if (!str(summary.routine_id) || !str(summary.name) || !str(summary.prompt)) return null;
  const schedule = parseSchedule(summary.schedule);
  const profile = parseProfile(summary.profile);
  const workspace = parseWorkspace(summary.workspace);
  if (!schedule || !profile || !workspace || typeof summary.runs_as_bot !== "boolean") return null;
  return {
    ...head,
    kind: "routine_added",
    summary: {
      routine_id: summary.routine_id,
      name: summary.name,
      schedule,
      profile,
      workspace,
      runs_as_bot: summary.runs_as_bot,
      ...(str(summary.cards_seat) ? { cards_seat: summary.cards_seat } : {}),
      prompt: summary.prompt,
    },
  };
}

export function createAgentChangesApi(
  token: string,
  fetchImpl: typeof fetch = fetch,
): AgentChangesApi {
  async function call(
    method: "GET" | "POST",
    url: string,
    body: unknown,
    signal?: AbortSignal,
    timeout = TIMEOUT,
  ): Promise<Record<string, unknown>> {
    if (signal?.aborted) throw new Error("cancelled");
    const controller = new AbortController();
    const abort = () => controller.abort();
    signal?.addEventListener("abort", abort, { once: true });
    const timer = setTimeout(abort, timeout);
    try {
      const response = await fetchImpl(url, {
        method,
        signal: controller.signal,
        headers: {
          authorization: `Bearer ${token}`,
          ...(body === undefined ? {} : { "content-type": "application/json" }),
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
      const answer = record(await boundedJson(response, MAX).catch(() => null));
      if (response.ok && answer) return answer;
      // A refusal carries {error: {code, message}}; both reach the caller. A plain-text 404 (the
      // surface itself is gone: an e2e or recovery server, or no CLI file) carries neither, but
      // is still a surface that will never come back, same as an explicit `not_found` code.
      const error = record(answer?.error);
      const code =
        error && str(error.code) && error.code
          ? error.code
          : response.status === 404
            ? "not_found"
            : "unavailable";
      const message = error && str(error.message) && error.message ? error.message : code;
      throw new AgentChangesApiError(code, message);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", abort);
    }
  }

  return {
    async list(signal) {
      const answer = await call("GET", BASE, undefined, signal);
      if (!finite(answer.seq) || !Array.isArray(answer.changes))
        throw new AgentChangesApiError("unavailable", "unavailable");
      const changes: AgentChange[] = [];
      for (const raw of answer.changes) {
        const parsed = parseChange(raw);
        if (parsed) changes.push(parsed);
      }
      // An older server sends no `notices`.
      const notices: AgentNotice[] = [];
      for (const raw of Array.isArray(answer.notices) ? answer.notices : []) {
        const parsed = parseNotice(raw);
        if (parsed) notices.push(parsed);
      }
      return { seq: answer.seq, changes, notices };
    },
    async decide(id, decision) {
      const answer = await call(
        "POST",
        `${BASE}/${encodeURIComponent(id)}`,
        { decision },
        undefined,
        decision === "apply" ? APPLY_TIMEOUT : TIMEOUT,
      );
      if (!str(answer.state)) throw new AgentChangesApiError("unavailable", "unavailable");
      return { state: answer.state };
    },
  };
}
