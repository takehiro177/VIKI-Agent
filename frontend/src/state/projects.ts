/**
 * What the Projects view reads: a store for the things only it keeps (creations still going or
 * refused, and each project's merge plan), and the pure `projectRows` that turns folders, the
 * session-roots snapshot, chat activity, pending creations and merge plans into sorted rows.
 *
 * Store rules:
 * - The first snapshot is {status: "idle", pending: [], decisions: empty}. `start(ids)` reads the
 *   roots and worktrees (`refreshRoots`) and each listed project's cleanup plan at once, then reads
 *   the roots again `intervalMs` after each read settles (the timer is re-armed, never an interval),
 *   until `stop()`. The plan is read only on `start` and `refresh` (design D-3): it runs `gh` and a
 *   fetch per row, so the timer never asks for it.
 * - `status` is "loading" only for the first read; a failed roots read sets "error" and keeps the
 *   rows already held by `sessionRoots`; the next success clears it.
 * - One roots read in flight. `refresh()` asked while one runs is folded into a single read after
 *   it; asked while stopped it does nothing. The newest plan read of a project wins.
 * - A failed plan read marks that project "failed" and keeps the decisions it knew.
 * - `stop()` aborts the reads, drops a queued refresh and clears the timer. A creation belongs to
 *   no view: it runs to its end after `stop()`.
 */

import type { WorkspaceJson } from "../clients/app/shellApi";
import {
  type DecisionJson,
  type RootsApi,
  RootsApiError,
  type WorktreeJson,
  type WorktreeOrigin,
} from "../clients/code/rootsApi";
import { en } from "../i18n";
import { t, tf } from "../i18n/t";
import type { PrimaryAction } from "./primaryAction";
import { primaryAction } from "./primaryAction";
import { noteRoot, noteWorktree, type RootsSnapshot, refreshRoots } from "./sessionRoots";
import { type ProjectFacts, type Stage, stage, stageRank } from "./stage";

/** What one chat is doing, reduced from `chatState`: a card waits, a reply runs, or neither. */
export type ChatActivity = "needs" | "working" | "idle";

/** The admission a create is made under, from the project's folder. */
export interface CreateTarget {
  workspaceId: string;
  policyRevision: number;
  rootPhysicalId: string;
}

/** The New worktree form. The first message is an unsent draft: the server never gets it. */
export interface NewWorktreeForm {
  name: string;
  branch?: string;
  base?: string;
  purpose?: string;
  firstMessage?: string;
}

/** A creation that has not ended well or not ended yet; the form stays for Retry. */
export interface PendingCreation {
  id: string;
  workspaceId: string;
  target: CreateTarget;
  form: NewWorktreeForm;
  phase: "setting_up" | "failed";
  /** The refusal's code once failed, else null. */
  error: string | null;
  /** Set on every row of one Also in start, all made or refused together; absent on a single create. */
  group?: string;
}

/** The app's start of a chat in a new session: it hands `record` the session id and answers the
 * refusal, or null once the chat opened (or the user left, with the recorded root unused). */
export type StartSession = (
  record: (sessionId: string) => Promise<void>,
) => Promise<RootsApiError | null>;

/** One project's cleanup plan: `byWorktree` holds the last good read, `status` the newest. */
export interface DecisionRead {
  status: "ok" | "failed";
  byWorktree: ReadonlyMap<string, DecisionJson>;
}

export interface ProjectsSnapshot {
  status: "idle" | "loading" | "ready" | "error";
  pending: readonly PendingCreation[];
  /** By project (code folder) id. */
  decisions: ReadonlyMap<string, DecisionRead>;
}

export interface ProjectsTimers {
  set(callback: () => void, ms: number): number;
  clear(handle: number): void;
}

export interface ProjectsStoreOptions {
  intervalMs?: number;
  timers?: ProjectsTimers;
}

export interface ProjectsStore {
  getSnapshot(): ProjectsSnapshot;
  subscribe(listener: () => void): () => void;
  /** Reads roots and the plans of `projectIds` now, then the roots every `intervalMs`. */
  start(projectIds: readonly string[]): void;
  stop(): void;
  /** Reads roots and the plans of `projectIds` again; does nothing while stopped. */
  refresh(projectIds: readonly string[]): void;
  /** Shows a pending row at once. Answers the made worktree, or null when the create was refused
   * (the row stays as failed). */
  create(target: CreateTarget, form: NewWorktreeForm): Promise<WorktreeJson | null>;
  /** Also in: one setting-up row per target at once, then one `startTask` for all of them through
   * `start` (the form's name and purpose only: the branch is `viki/<name>`, the base the current
   * checkout, the first message a draft). The rows resolve together: all gone and the worktrees
   * answered in target order, or null with the row of the project the refusal names failed (the
   * others dropped, nothing was made there) or, when it names none, every row failed. */
  createAcross(
    targets: readonly CreateTarget[],
    form: NewWorktreeForm,
    start: StartSession,
  ): Promise<WorktreeJson[] | null>;
  /** Sends a failed row's form again, a whole Also in start for one of its rows (null, the app
   * opens the chat); null for a row that is not failed. */
  retry(pendingId: string): Promise<WorktreeJson | null>;
  dismiss(pendingId: string): void;
}

const windowTimers: ProjectsTimers = {
  set: (callback, ms) => window.setTimeout(callback, ms),
  clear: (handle) => window.clearTimeout(handle),
};

export function createProjectsStore(
  api: RootsApi,
  { intervalMs = 60_000, timers = windowTimers }: ProjectsStoreOptions = {},
): ProjectsStore {
  let snapshot: ProjectsSnapshot = { status: "idle", pending: [], decisions: new Map() };
  const listeners = new Set<() => void>();
  let started = false;
  let session: AbortController | null = null;
  let request: AbortController | null = null;
  let handle: number | null = null;
  let again = false;
  let counter = 0;
  let acrossCounter = 0;
  const generations = new Map<string, number>();
  const across = new Map<
    string,
    { targets: readonly CreateTarget[]; form: NewWorktreeForm; start: StartSession }
  >();

  function commit(patch: Partial<ProjectsSnapshot>): void {
    snapshot = { ...snapshot, ...patch };
    for (const listener of [...listeners]) listener();
  }

  function disarm(): void {
    if (handle !== null) timers.clear(handle);
    handle = null;
  }

  async function poll(): Promise<void> {
    disarm();
    const mine = new AbortController();
    request = mine;
    if (snapshot.status === "idle") commit({ status: "loading" });
    try {
      await refreshRoots(api, mine.signal);
      if (mine.signal.aborted) return;
      commit({ status: "ready" });
    } catch {
      if (mine.signal.aborted) return;
      commit({ status: "error" });
    }
    request = null;
    if (again) {
      again = false;
      void poll();
      return;
    }
    handle = timers.set(() => {
      handle = null;
      void poll();
    }, intervalMs);
  }

  function setDecisions(projectId: string, read: DecisionRead): void {
    commit({ decisions: new Map(snapshot.decisions).set(projectId, read) });
  }

  function readPlans(projectIds: readonly string[]): void {
    const signal = session?.signal;
    for (const projectId of projectIds) {
      const generation = (generations.get(projectId) ?? 0) + 1;
      generations.set(projectId, generation);
      const current = () => generations.get(projectId) === generation && !signal?.aborted;
      api.cleanup(projectId, signal).then(
        (rows) => {
          if (current())
            setDecisions(projectId, {
              status: "ok",
              byWorktree: new Map(rows.map((row) => [row.worktree_id, row])),
            });
        },
        () => {
          if (current())
            setDecisions(projectId, {
              status: "failed",
              byWorktree: snapshot.decisions.get(projectId)?.byWorktree ?? new Map(),
            });
        },
      );
    }
  }

  function patchPending(id: string, patch: Partial<PendingCreation>): void {
    commit({
      pending: snapshot.pending.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)),
    });
  }

  async function run(entry: PendingCreation): Promise<WorktreeJson | null> {
    const { target, form } = entry;
    const body = {
      policy_revision: target.policyRevision,
      root_physical_id: target.rootPhysicalId,
      name: form.name,
      ...(form.branch ? { branch: form.branch } : {}),
      ...(form.base ? { base: form.base } : {}),
      ...(form.purpose ? { purpose: form.purpose } : {}),
    };
    try {
      const made = await api.create(target.workspaceId, body);
      noteWorktree(made);
      commit({ pending: snapshot.pending.filter((row) => row.id !== entry.id) });
      return made;
    } catch (error) {
      patchPending(entry.id, {
        phase: "failed",
        error: error instanceof RootsApiError ? error.code : "unavailable",
      });
      return null;
    }
  }

  function setUpAcross(group: string): void {
    const spec = across.get(group);
    if (!spec) return;
    const rows = spec.targets.map((target): PendingCreation => {
      counter += 1;
      return {
        id: `pending-${counter}`,
        workspaceId: target.workspaceId,
        target,
        form: spec.form,
        phase: "setting_up",
        error: null,
        group,
      };
    });
    commit({ pending: [...snapshot.pending.filter((row) => row.group !== group), ...rows] });
  }

  async function runAcross(group: string): Promise<WorktreeJson[] | null> {
    const spec = across.get(group);
    if (!spec) return null;
    const { targets, form, start } = spec;
    const held: { made: WorktreeJson[] | null } = { made: null };
    let refusal: RootsApiError | null;
    try {
      refusal = await start(async (sessionId) => {
        if (!api.startTask) throw new RootsApiError("unavailable");
        const answer = await api.startTask({
          session_id: sessionId,
          name: form.name,
          ...(form.purpose ? { purpose: form.purpose } : {}),
          folders: targets.map((target) => ({
            workspace_id: target.workspaceId,
            policy_revision: target.policyRevision,
            root_physical_id: target.rootPhysicalId,
          })),
        });
        noteRoot(answer.root);
        for (const worktree of answer.worktrees) noteWorktree(worktree);
        held.made = answer.worktrees;
      });
    } catch {
      refusal = new RootsApiError("unavailable");
    }
    if (!refusal && held.made) {
      commit({ pending: snapshot.pending.filter((row) => row.group !== group) });
      across.delete(group);
      return held.made;
    }
    const code = refusal?.code ?? "unavailable";
    const named = refusal?.workspaceId ?? null;
    const only = named !== null && targets.some((target) => target.workspaceId === named);
    commit({
      pending: snapshot.pending
        .filter((row) => row.group !== group || !only || row.workspaceId === named)
        .map((row) => (row.group === group ? { ...row, phase: "failed", error: code } : row)),
    });
    return null;
  }

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start(projectIds) {
      if (started) return;
      started = true;
      session = new AbortController();
      readPlans(projectIds);
      void poll();
    },
    stop() {
      if (!started) return;
      started = false;
      again = false;
      request?.abort();
      request = null;
      session?.abort();
      session = null;
      disarm();
      if (snapshot.status === "loading") commit({ status: "idle" });
    },
    refresh(projectIds) {
      if (!started) return;
      readPlans(projectIds);
      if (request) again = true;
      else void poll();
    },
    create(target, form) {
      counter += 1;
      const entry: PendingCreation = {
        id: `pending-${counter}`,
        workspaceId: target.workspaceId,
        target,
        form,
        phase: "setting_up",
        error: null,
      };
      commit({ pending: [...snapshot.pending, entry] });
      return run(entry);
    },
    async createAcross(targets, form, start) {
      acrossCounter += 1;
      const group = `across-${acrossCounter}`;
      across.set(group, { targets, form, start });
      setUpAcross(group);
      return runAcross(group);
    },
    async retry(pendingId) {
      const entry = snapshot.pending.find((row) => row.id === pendingId);
      if (entry?.phase !== "failed") return null;
      if (entry.group) {
        setUpAcross(entry.group);
        await runAcross(entry.group);
        return null;
      }
      const next: PendingCreation = { ...entry, phase: "setting_up", error: null };
      patchPending(pendingId, { phase: "setting_up", error: null });
      return run(next);
    },
    dismiss(pendingId) {
      const group = snapshot.pending.find((row) => row.id === pendingId)?.group;
      commit({ pending: snapshot.pending.filter((row) => row.id !== pendingId) });
      if (group && !snapshot.pending.some((row) => row.group === group)) across.delete(group);
    },
  };
}

type ChatFacts = ProjectFacts["chats"];

export interface ProjectRow {
  /** The worktree id, or the pending id of a creation not made yet. */
  key: string;
  kind: "worktree" | "pending";
  worktreeId: string | null;
  pendingId: string | null;
  workspaceId: string;
  /** The worktree's name, else its branch. */
  name: string;
  branch: string | null;
  purpose: string;
  pinned: boolean;
  card: { vault_id: string; ref: string } | null;
  origin: WorktreeOrigin;
  /** A Bot's worktree. */
  bot: boolean;
  facts: ProjectFacts;
  stage: Stage;
  action: PrimaryAction;
  /** A failed creation's refusal code. */
  error: string | null;
}

export interface ProjectGroup {
  workspaceId: string;
  name: string;
  root: string;
  /** The project's folder is gone. */
  gone: boolean;
  trusted: boolean;
  /** Whether Merged and Missing were read: "unread" before the first plan answer. */
  mergedCheck: "ok" | "failed" | "unread";
  mainChats: ChatFacts;
  rows: ProjectRow[];
}

export interface ProjectRowsInput {
  folders: readonly WorkspaceJson[];
  roots: RootsSnapshot;
  /** By session id; a chat missing here counts as idle. */
  activity: ReadonlyMap<string, ChatActivity>;
  pending: readonly PendingCreation[];
  /** By project id. */
  decisions: ReadonlyMap<string, DecisionRead>;
}

function chatFacts(
  sessions: readonly string[],
  activity: ReadonlyMap<string, ChatActivity>,
): ChatFacts {
  return {
    count: sessions.length,
    waitingId: sessions.find((id) => activity.get(id) === "needs") ?? null,
    runningId: sessions.find((id) => activity.get(id) === "working") ?? null,
  };
}

function compareRows(a: ProjectRow, b: ProjectRow): number {
  const byStage = stageRank(a.stage) - stageRank(b.stage);
  if (byStage !== 0) return byStage;
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

function makeRow(
  base: Pick<ProjectRow, "key" | "kind" | "worktreeId" | "pendingId" | "workspaceId" | "name"> &
    Partial<ProjectRow>,
  facts: ProjectFacts,
): ProjectRow {
  const row = {
    branch: null,
    purpose: "",
    pinned: false,
    card: null,
    origin: "ui" as WorktreeOrigin,
    bot: false,
    error: null,
    ...base,
    facts,
  };
  return { ...row, stage: stage(facts), action: primaryAction(facts) };
}

/** One group per code folder, its rows sorted by stage then name. Tree rows pass no git facts. */
export function projectRows(input: ProjectRowsInput): ProjectGroup[] {
  const { folders, roots, activity, pending, decisions } = input;
  const chats = [...roots.roots.values()];
  return folders
    .filter((folder) => folder.kind === "code")
    .map((folder): ProjectGroup => {
      const id = folder.workspace_id;
      const trusted = folder.policy === "ordinary";
      const plan = decisions.get(id);
      const rows: ProjectRow[] = [];
      for (const wt of roots.worktrees) {
        if (wt.workspace_id !== id || wt.state === "removed" || wt.state === "removing") continue;
        const verdict = plan?.byWorktree.get(wt.worktree_id)?.reason;
        const mine = chats
          .filter(
            (root) =>
              root.worktree_id === wt.worktree_id ||
              root.additional_worktree_ids?.includes(wt.worktree_id),
          )
          .map((root) => root.session_id);
        rows.push(
          makeRow(
            {
              key: wt.worktree_id,
              kind: "worktree",
              worktreeId: wt.worktree_id,
              pendingId: null,
              workspaceId: id,
              name: wt.name ?? wt.branch,
              branch: wt.branch,
              purpose: wt.purpose ?? "",
              pinned: wt.pinned ?? false,
              card: wt.card ?? null,
              origin: wt.origin ?? "ui",
              bot: wt.bot_copy !== undefined,
            },
            {
              trusted,
              phase: wt.state === "creating" ? "setting_up" : "made",
              missing: verdict === "missing",
              merged: verdict === "merged",
              chats: chatFacts(mine, activity),
              git: null,
            },
          ),
        );
      }
      for (const entry of pending) {
        if (entry.workspaceId !== id) continue;
        rows.push(
          makeRow(
            {
              key: entry.id,
              kind: "pending",
              worktreeId: null,
              pendingId: entry.id,
              workspaceId: id,
              name: entry.form.name,
              purpose: entry.form.purpose ?? "",
              error: entry.error,
            },
            {
              trusted,
              phase: entry.phase,
              missing: false,
              merged: false,
              chats: { count: 0, waitingId: null, runningId: null },
              git: null,
            },
          ),
        );
      }
      rows.sort(compareRows);
      const main = chats
        .filter(
          (root) =>
            root.worktree_id === null &&
            (root.workspace_id === id || root.additional_workspace_ids?.includes(id)),
        )
        .map((root) => root.session_id);
      return {
        workspaceId: id,
        name: folder.name,
        root: folder.root,
        gone: !folder.root_available,
        trusted,
        mergedCheck: plan ? (plan.status === "ok" ? "ok" : "failed") : "unread",
        mainChats: chatFacts(main, activity),
        rows,
      };
    });
}

export interface ProjectsSummary {
  needsYou: number;
  merged: number;
  working: number;
  /** The first row that needs you or is merged, with its main button; null when none does. */
  next: { key: string; workspaceId: string; name: string; action: PrimaryAction } | null;
}

export function projectsSummary(groups: readonly ProjectGroup[]): ProjectsSummary {
  const rows = groups.flatMap((group) => group.rows);
  const count = (s: Stage) => rows.filter((row) => row.stage === s).length;
  const next = [...rows]
    .sort((a, b) => stageRank(a.stage) - stageRank(b.stage))
    .find(
      (row) => (row.stage === "needs_you" || row.stage === "merged") && row.action.kind !== "none",
    );
  return {
    needsYou: count("needs_you"),
    merged: count("merged"),
    working: count("working"),
    next: next
      ? { key: next.key, workspaceId: next.workspaceId, name: next.name, action: next.action }
      : null,
  };
}

/** "2 need you · 1 merged · 1 working", or the quiet sentence when all three are zero. */
export function summaryLine(summary: ProjectsSummary): string {
  const parts = [
    summary.needsYou === 1
      ? t("projects.summary.needs_you_one")
      : summary.needsYou > 0
        ? tf("projects.summary.needs_you", { count: summary.needsYou })
        : "",
    summary.merged > 0 ? tf("projects.summary.merged", { count: summary.merged }) : "",
    summary.working > 0 ? tf("projects.summary.working", { count: summary.working }) : "",
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : t("projects.summary.quiet");
}

/** "Next: Answer in chat — fix-login", or null when nothing is next. */
export function nextLine(summary: ProjectsSummary): string | null {
  return summary.next
    ? tf("projects.summary.next", {
        action: actionLabel(summary.next.action),
        name: summary.next.name,
      })
    : null;
}

export function stageLabel(s: Stage): string {
  return t(`projects.stage.${s}`);
}

/** The main button's text; "" for a row with no button (setting up). */
export function actionLabel(action: PrimaryAction): string {
  if (action.kind === "none") return "";
  if (action.kind === "integrate") return tf("projects.action.integrate", { base: action.base });
  return t(`projects.action.${action.kind}`);
}

/** Codes the named create answers that share another code's words; every `git_*` code reads as Git. */
const CREATE_ALIASES: Readonly<Record<string, string>> = {
  root_unavailable: "folder_changed",
  workspace_changed: "folder_changed",
  not_repository: "top_folder",
  not_repository_root: "top_folder",
};

/** The catalog's words for a refused create; a code it does not know reads the generic line. */
export function createRefusalText(code: string | null): string {
  // Also in's start is stopped by the chat limit before any tree is made: the limit's own words.
  if (code === "too_many_sessions") return t("worktrees.refusal.too_many_sessions");
  const name = code?.startsWith("git_")
    ? "git"
    : code !== null && Object.hasOwn(CREATE_ALIASES, code)
      ? CREATE_ALIASES[code]
      : code;
  const key = `projects.refusal.${name}`;
  if (name && name !== "other" && Object.hasOwn(en, key)) return t(key as keyof typeof en);
  return t("projects.refusal.other");
}

/** Why cleanup kept a worktree, in the cleanup list's words. */
export function keptReasonText(decision: DecisionJson): string {
  return tf(`worktrees.reason.${decision.reason}`, {
    date: decision.eligible_at?.slice(0, 10) ?? "",
  });
}
