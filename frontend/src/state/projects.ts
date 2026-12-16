/**
 * What the Projects view reads: a store for the things only it keeps (creations still going or
 * refused, and each project's merge plan), and the pure `projectRows` that turns folders, the
 * session-roots snapshot, chat activity, pending creations and merge plans into sorted rows.
 *
 * Store rules:
 * - The first snapshot is {status: "idle", pending: [], decisions: empty}. `start(ids)` reads the
 *   roots and worktrees (`refreshRoots`) and each listed project's cleanup plan at once, then reads
 *   the roots again `intervalMs` after each read settles (the timer is re-armed, never an interval),
 *   until `stop()`. The plan is read only on `start` and `refresh`: it runs `gh` and a
 *   fetch per row, so the timer never asks for it.
 * - `status` is "loading" only for the first read; a failed roots read sets "error" and keeps the
 *   rows already held by `sessionRoots`; the next success clears it.
 * - One roots read in flight. `refresh()` asked while one runs is folded into a single read after
 *   it; asked while stopped it does nothing. The newest plan read of a project wins.
 * - A failed plan read marks that project "failed" and keeps the decisions it knew.
 * - `stop()` aborts the reads, drops a queued refresh and clears the timer. A creation belongs to
 *   no view: it runs to its end after `stop()`.
 *
 * Git health (only with a `sync` api):
 * - One read per project (`sync.health`), never per row. `start` and `refresh` read each listed
 *   project (both do nothing while stopped), `gitChanged` reads one right after an app git action
 *   (ignores the gap), and `nudge` reads the projects whose last read began more than `minGapMs`
 *   ago (window focus, a chat turn ending). `gitChanged` and `nudge` also read while stopped, so
 *   the Work tab and the chips do not go stale with Projects closed. No timer starts a read: the
 *   roots poll never asks git.
 * - One read in flight per project. A nudge while one runs is dropped; a forced read aborts the
 *   older one and its answer is ignored (the newest wins).
 * - A failed read marks the project "failed" and keeps the last good rows; `projectRows` then
 *   shows every row of it as unknown. The next success clears the mark. An `overloaded` answer
 *   (the server's health limiter) keeps the last good read untouched; with no good read yet the
 *   project is marked failed as for any other failure.
 *
 * Pull requests (only with a `pulls` api):
 * - One `pulls.project` read per project, never per row. `start` and `refresh` read each listed
 *   project (both do nothing while stopped) and `prChanged` reads one right after a window pull
 *   request action, push or sync (also while stopped). Nothing else asks: not `nudge` (window
 *   focus, a chat turn ending), not the roots poll, not a timer, because each read runs `gh`.
 * - One read runs at a time across projects, in the order asked. A project asked again while its
 *   read runs does not abort it: it is read once more when that read ends, however many times it
 *   was asked; asked while it waits, it is read once.
 * - A failed read marks the project "failed" and keeps the last good rows (an older server's
 *   `not_found` leaves the rows unread). `gh_missing`, `gh_signed_out` and `not_github` are the
 *   project's answer: they replace the rows and are kept as `refusal`. `stop()` aborts the read
 *   and drops the waiting ones. `readAt` is the store clock at each ok answer or refusal.
 *
 * New worktree with a `sync` api and no typed branch or starting branch (and not Also in) runs the
 * fetch route first: the pending row's `step` is "fetch", then "create" with `base: <oid>`. A
 * "local" answer, or a refusal with `detached_target`, `unsupported_branch`, `remote_unsupported` or
 * `no_remote`, creates from the current checkout; an "offline" one fails the row (`error`
 * "fetch_offline", `fetch` the base name and last oid) for `retry`, which fetches again or, with
 * `useLast` and an oid, creates from that oid; an older server's 404 or 405 skips the step.
 */

import type { WorkspaceJson } from "../clients/app/shellApi";
import { type PullProjectRowJson, type PullsApi, PullsApiError } from "../clients/code/pullsApi";
import {
  type DecisionJson,
  type RootsApi,
  RootsApiError,
  type WorktreeJson,
  type WorktreeOrigin,
} from "../clients/code/rootsApi";
import { type StorageApi, StorageApiError, type StorageJson } from "../clients/code/storageApi";
import {
  type HealthBaseJson,
  type HealthErrorJson,
  type HealthMainJson,
  type HealthWorktreeJson,
  isOlderServer,
  type SyncApi,
  SyncApiError,
} from "../clients/code/syncApi";
import { en } from "../i18n";
import { t, tf } from "../i18n/t";
import type { ActionFacts, PrimaryAction } from "./primaryAction";
import { primaryAction } from "./primaryAction";
import { prFacts, prFactsOfRefusal } from "./pullFacts";
import {
  noteRoot,
  noteWorktree,
  type RootsSnapshot,
  refreshRoots,
  workTreeOf,
} from "./sessionRoots";
import { type GitFacts, isMerged, type ProjectFacts, type Stage, stage, stageRank } from "./stage";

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
  /** Where a creation is: reading the base ("fetch") or making the worktree ("create"). A row
   * that does not fetch is at "create"; absent reads as "create". */
  step?: "fetch" | "create";
  /** The refusal's code once failed, else null; "fetch_offline" when the fetch could not reach
   * the remote. */
  error: string | null;
  /** An offline fetch's base name and the last fetched oid (null before a first fetch). */
  fetch?: { base: string; oid: string | null };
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

/** One project's git health: `byWorktree` and the rest hold the last good read, `status` the newest. */
export interface HealthRead {
  status: "ok" | "failed";
  base: HealthBaseJson | null;
  main: HealthMainJson | null;
  byWorktree: ReadonlyMap<string, HealthWorktreeJson | HealthErrorJson>;
}

/** One project's pull requests: `byWorktree` and `refusal` hold the last good answer, `status` the
 * newest. `refusal` is `gh_missing`, `gh_signed_out` or `not_github` when the project's read said
 * so (then `byWorktree` is empty), else null. */
export interface PullRead {
  status: "ok" | "failed";
  refusal: string | null;
  byWorktree: ReadonlyMap<string, PullProjectRowJson>;
  /** The store clock (ms) at the last ok answer or refusal; a failed read keeps the known one.
   * Absent until the project has answered. */
  readAt?: number;
}

/** The work home's storage read: `data` holds the last good answer, `status` the newest read.
 * `unread` is the state before a read answers and after an older server's `not_found`. */
export interface StorageRead {
  status: "ok" | "failed" | "unread";
  data: StorageJson | null;
}

export interface ProjectsSnapshot {
  status: "idle" | "loading" | "ready" | "error";
  pending: readonly PendingCreation[];
  /** By project (code folder) id. */
  decisions: ReadonlyMap<string, DecisionRead>;
  /** By project id; the store always sets it, empty without a sync api. Optional so a snapshot
   * built by hand still types. */
  health?: ReadonlyMap<string, HealthRead>;
  /** By project id; the store always sets it, empty without a pulls api. */
  pulls?: ReadonlyMap<string, PullRead>;
  /** The store always sets it, unread without a storage api. */
  storage?: StorageRead;
}

export interface ProjectsTimers {
  set(callback: () => void, ms: number): number;
  clear(handle: number): void;
}

export interface ProjectsStoreOptions {
  intervalMs?: number;
  timers?: ProjectsTimers;
  /** Git health and the New worktree fetch; without it neither runs. */
  sync?: SyncApi;
  /** Pull requests of each project's worktrees (`project`); without it no row has any. */
  pulls?: Pick<PullsApi, "project">;
  /** The work home's storage (`read`), read on start, refresh and `storageChanged` only. */
  storage?: Pick<StorageApi, "read">;
  /** The least time between two unforced health reads of a project (default 10 s). */
  minGapMs?: number;
  /** The clock for that gap, in milliseconds. */
  now?: () => number;
}

export interface ProjectsStore {
  getSnapshot(): ProjectsSnapshot;
  subscribe(listener: () => void): () => void;
  /** Reads roots and the plans of `projectIds` now, then the roots every `intervalMs`. */
  start(projectIds: readonly string[]): void;
  stop(): void;
  /** Reads roots, the plans and the git health of `projectIds` again; does nothing while stopped. */
  refresh(projectIds: readonly string[]): void;
  /** An app git action changed a project: reads its health now, whatever the gap, also while
   * stopped. Does nothing without a sync api. */
  gitChanged(workspaceId: string): void;
  /** A window pull request action, push or sync changed a project: reads its pull requests now,
   * also while stopped. Does nothing without a pulls api. */
  prChanged(workspaceId: string): void;
  /** Something changed the work home's storage (a cleanup, a reclaim): reads it again, also while
   * stopped. Does nothing without a storage api. */
  storageChanged(): void;
  /** Window focus or a chat turn ending: reads the health of each project whose last read began
   * more than `minGapMs` ago and that has none running, also while stopped. */
  nudge(workspaceIds: readonly string[]): void;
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
   * opens the chat); null for a row that is not failed. `useLast` after an offline fetch creates
   * from the last fetched oid and fetches nothing; without that oid it is a plain retry. */
  retry(pendingId: string, options?: { useLast?: boolean }): Promise<WorktreeJson | null>;
  dismiss(pendingId: string): void;
}

/** Fetch refusals after which a create still starts from the current checkout. */
const FETCH_SKIPPED: ReadonlySet<string> = new Set([
  "detached_target",
  "unsupported_branch",
  "remote_unsupported",
  "no_remote",
]);

/** Codes a project's pull request read answers with that describe the project, not a failed read. */
const PULL_ANSWERS: ReadonlySet<string> = new Set(["gh_missing", "gh_signed_out", "not_github"]);

export const windowTimers: ProjectsTimers = {
  set: (callback, ms) => window.setTimeout(callback, ms),
  clear: (handle) => window.clearTimeout(handle),
};

export function createProjectsStore(
  api: RootsApi,
  {
    intervalMs = 60_000,
    timers = windowTimers,
    sync,
    pulls,
    storage,
    minGapMs = 10_000,
    now = Date.now,
  }: ProjectsStoreOptions = {},
): ProjectsStore {
  let snapshot: ProjectsSnapshot = {
    status: "idle",
    pending: [],
    decisions: new Map(),
    health: new Map(),
    pulls: new Map(),
    storage: { status: "unread", data: null },
  };
  const listeners = new Set<() => void>();
  let started = false;
  let session: AbortController | null = null;
  let request: AbortController | null = null;
  let handle: number | null = null;
  let again = false;
  let counter = 0;
  let acrossCounter = 0;
  const generations = new Map<string, number>();
  const healthReads = new Map<string, AbortController>();
  const healthStarted = new Map<string, number>();
  const pullQueue: string[] = [];
  let pullRunning: { id: string; read: AbortController } | null = null;
  let pulling = false;
  let storageRunning: AbortController | null = null;
  let storageQueued = false;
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

  function setHealth(projectId: string, read: HealthRead): void {
    commit({ health: new Map(snapshot.health).set(projectId, read) });
  }

  function readHealth(projectIds: readonly string[], force: boolean): void {
    if (!sync) return;
    for (const projectId of projectIds) {
      const running = healthReads.get(projectId);
      const at = now();
      if (!force) {
        const last = healthStarted.get(projectId);
        if (running || (last !== undefined && at - last < minGapMs)) continue;
      }
      running?.abort();
      const mine = new AbortController();
      healthReads.set(projectId, mine);
      healthStarted.set(projectId, at);
      const current = () => healthReads.get(projectId) === mine && !mine.signal.aborted;
      sync.health(projectId, null, mine.signal).then(
        (answer) => {
          if (!current()) return;
          healthReads.delete(projectId);
          setHealth(projectId, {
            status: "ok",
            base: answer.base,
            main: answer.main,
            byWorktree: new Map(answer.worktrees.map((row) => [row.worktree_id, row])),
          });
        },
        (error: unknown) => {
          if (!current()) return;
          healthReads.delete(projectId);
          const known = snapshot.health?.get(projectId);
          // A busy server says nothing about git: the last good read stays.
          if (
            error instanceof SyncApiError &&
            error.code === "overloaded" &&
            known?.status === "ok"
          )
            return;
          setHealth(projectId, {
            base: known?.base ?? null,
            main: known?.main ?? null,
            byWorktree: known?.byWorktree ?? new Map(),
            status: "failed",
          });
        },
      );
    }
  }

  function setPulls(projectId: string, read: PullRead): void {
    commit({ pulls: new Map(snapshot.pulls).set(projectId, read) });
  }

  /** Reads one project's pull requests; null when `mine` was aborted, answered or not. */
  function readPull(projectId: string, mine: AbortController): Promise<PullRead | null> {
    return new Promise<PullRead | null>((resolve) => {
      mine.signal.addEventListener("abort", () => resolve(null), { once: true });
      pulls?.project(projectId, mine.signal).then(
        (answer) =>
          resolve({
            status: "ok",
            refusal: null,
            byWorktree: new Map(answer.worktrees.map((row) => [row.worktree_id, row])),
            readAt: now(),
          }),
        (error: unknown) => {
          const code = error instanceof PullsApiError ? error.code : "unavailable";
          const known = snapshot.pulls?.get(projectId);
          resolve(
            PULL_ANSWERS.has(code)
              ? { status: "ok", refusal: code, byWorktree: new Map(), readAt: now() }
              : { refusal: null, byWorktree: new Map(), ...known, status: "failed" },
          );
        },
      );
    });
  }

  async function pumpPulls(): Promise<void> {
    if (pulling) return;
    pulling = true;
    try {
      for (let id = pullQueue.shift(); id !== undefined; id = pullQueue.shift()) {
        const mine = new AbortController();
        pullRunning = { id, read: mine };
        const read = await readPull(id, mine);
        pullRunning = null;
        if (read !== null && !mine.signal.aborted) setPulls(id, read);
      }
    } finally {
      pulling = false;
    }
  }

  function readPulls(projectIds: readonly string[]): void {
    if (!pulls) return;
    for (const projectId of projectIds) {
      // A running read of this project is not aborted (the server keeps its gh slot until it ends):
      // the project waits in the queue once and is read again when that read ends.
      if (!pullQueue.includes(projectId)) pullQueue.push(projectId);
    }
    void pumpPulls();
  }

  /** Reads storage; null when `mine` was aborted, answered or not. */
  function readStorageOnce(mine: AbortController): Promise<StorageRead | null> {
    return new Promise<StorageRead | null>((resolve) => {
      mine.signal.addEventListener("abort", () => resolve(null), { once: true });
      storage?.read(mine.signal).then(
        (data) => resolve({ status: "ok", data }),
        (error: unknown) =>
          resolve(
            error instanceof StorageApiError && error.code === "not_found"
              ? { status: "unread", data: null }
              : { data: null, ...snapshot.storage, status: "failed" },
          ),
      );
    });
  }

  async function pumpStorage(): Promise<void> {
    if (storageRunning) return;
    try {
      while (storageQueued) {
        storageQueued = false;
        const mine = new AbortController();
        storageRunning = mine;
        const read = await readStorageOnce(mine);
        if (read !== null && !mine.signal.aborted) commit({ storage: read });
      }
    } finally {
      storageRunning = null;
    }
  }

  function readStorage(): void {
    if (!storage) return;
    // A running read is not aborted: one more read waits and runs when it ends.
    storageQueued = true;
    void pumpStorage();
  }

  function patchPending(id: string, patch: Partial<PendingCreation>): void {
    commit({
      pending: snapshot.pending.map((entry) => (entry.id === id ? { ...entry, ...patch } : entry)),
    });
  }

  /** A creation reads the base first only when the form names neither branch nor starting branch. */
  function fetchesFirst(form: NewWorktreeForm, group?: string): boolean {
    return sync !== undefined && group === undefined && !form.base && !form.branch;
  }

  /** The fetched oid to start from, null to start from the current checkout; false once the row
   * failed at the fetch step. */
  async function fetchBase(entry: PendingCreation): Promise<string | null | false> {
    const { target } = entry;
    try {
      const got = await sync?.fetch(target.workspaceId, {
        policy_revision: target.policyRevision,
        root_physical_id: target.rootPhysicalId,
      });
      if (got?.outcome === "offline") {
        patchPending(entry.id, {
          phase: "failed",
          error: "fetch_offline",
          fetch: { base: got.base, oid: got.oid },
        });
        return false;
      }
      if (got?.outcome !== "fetched") return null;
      patchPending(entry.id, { fetch: { base: got.base, oid: got.oid } });
      return got.oid;
    } catch (error) {
      // These refusals mean the base cannot be fetched here, not that the create must stop: it
      // starts from the current checkout, as a local base does.
      if (isOlderServer(error) || (error instanceof SyncApiError && FETCH_SKIPPED.has(error.code)))
        return null;
      patchPending(entry.id, {
        phase: "failed",
        error: error instanceof SyncApiError ? error.code : "unavailable",
      });
      return false;
    }
  }

  /** `startOid` (Use last fetched) is the base to create from, with no fetch. */
  async function run(
    entry: PendingCreation,
    startOid: string | null = null,
  ): Promise<WorktreeJson | null> {
    const { target, form } = entry;
    let base = form.base ?? null;
    if (startOid !== null) base = startOid;
    else if (fetchesFirst(form, entry.group)) {
      const fetched = await fetchBase(entry);
      if (fetched === false) return null;
      base = fetched;
      patchPending(entry.id, { step: "create" });
    }
    const body = {
      policy_revision: target.policyRevision,
      root_physical_id: target.rootPhysicalId,
      name: form.name,
      ...(form.branch ? { branch: form.branch } : {}),
      ...(base ? { base } : {}),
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
        step: "create",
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
      readHealth(projectIds, true);
      readPulls(projectIds);
      readStorage();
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
      for (const read of healthReads.values()) read.abort();
      pullRunning?.read.abort();
      pullQueue.length = 0;
      storageRunning?.abort();
      storageQueued = false;
      healthReads.clear();
      healthStarted.clear();
      disarm();
      if (snapshot.status === "loading") commit({ status: "idle" });
    },
    refresh(projectIds) {
      if (!started) return;
      readPlans(projectIds);
      readHealth(projectIds, true);
      readPulls(projectIds);
      readStorage();
      if (request) again = true;
      else void poll();
    },
    gitChanged(workspaceId) {
      readHealth([workspaceId], true);
    },
    prChanged(workspaceId) {
      readPulls([workspaceId]);
    },
    storageChanged() {
      readStorage();
    },
    nudge(workspaceIds) {
      readHealth(workspaceIds, false);
    },
    create(target, form) {
      counter += 1;
      const entry: PendingCreation = {
        id: `pending-${counter}`,
        workspaceId: target.workspaceId,
        target,
        form,
        phase: "setting_up",
        step: fetchesFirst(form) ? "fetch" : "create",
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
    async retry(pendingId, options) {
      const entry = snapshot.pending.find((row) => row.id === pendingId);
      if (entry?.phase !== "failed") return null;
      if (entry.group) {
        setUpAcross(entry.group);
        await runAcross(entry.group);
        return null;
      }
      const { fetch: lastFetch, ...rest } = entry;
      const startOid = options?.useLast ? (lastFetch?.oid ?? null) : null;
      const next: PendingCreation = {
        ...rest,
        phase: "setting_up",
        step: startOid === null && fetchesFirst(entry.form) ? "fetch" : "create",
        error: null,
      };
      commit({ pending: snapshot.pending.map((row) => (row.id === pendingId ? next : row)) });
      return run(next, startOid);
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
  bot: boolean;
  facts: ActionFacts;
  stage: Stage;
  action: PrimaryAction;
  /** A failed creation's refusal code. */
  error: string | null;
  /** The project's git health could not be read for this row (a failed read or a row error):
   * the words are "Git status unknown". False when no health was asked for or the row is new;
   * `projectRows` always sets it, absent reads as false. */
  gitUnknown?: boolean;
  /** A pending row's step and, once its fetch was offline, the base's name and last oid. */
  step?: PendingCreation["step"];
  fetch?: PendingCreation["fetch"];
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
  /** The base's name ("origin/main", "main") from the last health read; null before one. */
  base?: string | null;
  /** The base's remote ("origin") from the same read; null for a local base and before a read. */
  baseRemote?: string | null;
  /** The main checkout's branch and change count; null before a good read and after a failed one.
   * `projectRows` always sets both; absent reads as null. */
  main?: HealthMainJson | null;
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
  /** By project id; absent or empty, no row has git facts. */
  health?: ReadonlyMap<string, HealthRead>;
  /** By project id; absent or empty, no row has pull request facts. */
  pulls?: ReadonlyMap<string, PullRead>;
  /** The window's active workspace, for `workTreeOf`; absent reads as null. */
  activeWorkspaceId?: string | null;
}

function gitFactsOf(row: HealthWorktreeJson, base: HealthBaseJson | null): GitFacts {
  const behind = row.base_behind ?? 0;
  const { remote } = row;
  return {
    changes: row.changes,
    committable: row.operation === null && !row.truncated,
    truncated: row.truncated,
    ahead: row.base_ahead ?? 0,
    behind,
    conflicts: row.conflicts,
    operation: row.operation,
    upstream:
      remote.state === "ready" && remote.ahead !== null && remote.behind !== null
        ? { ahead: remote.ahead, behind: remote.behind }
        : null,
    remote: remote.state === "ready",
    fastForward: base !== null && base.remote === null && behind === 0,
    base: base?.name ?? "",
  };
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

/** A worktree's pull request facts from its project's read: the project's refusal, else its row. */
function prFactsOfRow(
  read: PullRead,
  worktreeId: string,
  compareUrl: string | null,
): NonNullable<ProjectFacts["pr"]> {
  if (read.refusal !== null) return prFactsOfRefusal(read.refusal, compareUrl);
  const row = read.byWorktree.get(worktreeId);
  if (row === undefined) return { read: "unread" };
  return "error" in row ? prFactsOfRefusal(row.error, compareUrl) : prFacts(row);
}

/** `merged` is also true when the pull request is MERGED at the worktree's head. */
function withMerged(facts: ActionFacts): ActionFacts {
  return facts.merged ? facts : { ...facts, merged: isMerged(facts) };
}

function compareRows(a: ProjectRow, b: ProjectRow): number {
  const byStage = stageRank(a.stage) - stageRank(b.stage);
  if (byStage !== 0) return byStage;
  return a.name < b.name ? -1 : a.name > b.name ? 1 : 0;
}

function makeRow(
  base: Pick<ProjectRow, "key" | "kind" | "worktreeId" | "pendingId" | "workspaceId" | "name"> &
    Partial<ProjectRow>,
  facts: ActionFacts,
): ProjectRow {
  const row = {
    branch: null,
    purpose: "",
    pinned: false,
    card: null,
    origin: "ui" as WorktreeOrigin,
    bot: false,
    error: null,
    gitUnknown: false,
    ...base,
    facts,
  };
  return { ...row, stage: stage(facts), action: primaryAction(facts) };
}

/** Git and pull request facts describe the whole checkout. Only the focused chat
 * can supply waiting/running state and chat actions on its own Work tab. */
export function chatProjectRow(
  row: ProjectRow,
  id: string,
  activity: ReadonlyMap<string, ChatActivity>,
) {
  return makeRow(row, { ...row.facts, chats: chatFacts([id], activity) });
}

/** One group per code folder, its rows sorted by stage then name. A row has git facts only from a
 * good health read that lists it. */
export function projectRows(input: ProjectRowsInput): ProjectGroup[] {
  const { folders, roots, activity, pending, decisions, health, pulls } = input;
  const chats = [...roots.roots.values()];
  return folders
    .filter((folder) => folder.kind === "code")
    .map((folder): ProjectGroup => {
      const id = folder.workspace_id;
      const trusted = folder.policy === "ordinary";
      const plan = decisions.get(id);
      const read = health?.get(id);
      const pullRead = pulls?.get(id);
      const rows: ProjectRow[] = [];
      for (const wt of roots.worktrees) {
        if (wt.workspace_id !== id || wt.state === "removed" || wt.state === "removing") continue;
        const verdict = plan?.byWorktree.get(wt.worktree_id)?.reason;
        const listed = read?.byWorktree.get(wt.worktree_id);
        const good = read?.status === "ok" && listed && !("error" in listed) ? listed : null;
        const unknown =
          wt.state !== "creating" &&
          read !== undefined &&
          (read.status === "failed" || (listed !== undefined && "error" in listed));
        const compareUrl = good?.remote.compare_url ?? null;
        const pr = pullRead ? prFactsOfRow(pullRead, wt.worktree_id, compareUrl) : undefined;
        const mine = chats
          .filter(
            (root) =>
              root.worktree_id === wt.worktree_id ||
              root.additional_worktree_ids?.includes(wt.worktree_id),
          )
          .map((root) => root.session_id);
        // A chat with no root that made this tree with the CLI is tied to it (`workTreeOf`).
        const owner = wt.origin === "cli" ? (wt.owner_session ?? null) : null;
        if (
          owner !== null &&
          !mine.includes(owner) &&
          workTreeOf(owner, roots, true, folders, input.activeWorkspaceId ?? null)?.worktreeId ===
            wt.worktree_id
        )
          mine.push(owner);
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
              gitUnknown: unknown,
            },
            withMerged({
              trusted,
              phase: wt.state === "creating" ? "setting_up" : "made",
              missing: verdict === "missing",
              merged: verdict === "merged",
              chats: chatFacts(mine, activity),
              git: good ? gitFactsOf(good, read?.base ?? null) : null,
              bot: wt.bot_copy !== undefined,
              // A Bot copy made for a Kanban card: it carries the card link too.
              card: wt.bot_copy !== undefined && wt.card != null,
              pr,
              branch: wt.branch,
              title: wt.purpose || (wt.name ?? wt.branch),
            }),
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
              ...(entry.step ? { step: entry.step } : {}),
              ...(entry.fetch ? { fetch: entry.fetch } : {}),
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
        base: read?.base?.name ?? null,
        baseRemote: read?.base?.remote ?? null,
        main: read?.status === "ok" ? read.main : null,
        rows,
      };
    });
}

export interface ProjectsSummary {
  needsYou: number;
  merged: number;
  readyToMerge: number;
  working: number;
  /** The first row that needs you, is merged or is ready to merge, with its main button; null when
   * none is. */
  next: { key: string; workspaceId: string; name: string; action: PrimaryAction } | null;
}

/** The stages whose main button is the next thing to do, in the tree's order. */
const NEXT_STAGES: ReadonlySet<Stage> = new Set(["needs_you", "merged", "ready_to_merge"]);

export function projectsSummary(groups: readonly ProjectGroup[]): ProjectsSummary {
  const rows = groups.flatMap((group) => group.rows);
  const count = (s: Stage) => rows.filter((row) => row.stage === s).length;
  const next = [...rows]
    .sort((a, b) => stageRank(a.stage) - stageRank(b.stage))
    .find((row) => NEXT_STAGES.has(row.stage) && row.action.kind !== "none");
  return {
    needsYou: count("needs_you"),
    merged: count("merged"),
    readyToMerge: count("ready_to_merge"),
    working: count("working"),
    next: next
      ? { key: next.key, workspaceId: next.workspaceId, name: next.name, action: next.action }
      : null,
  };
}

/** "2 need you · 1 ready to merge · 1 merged · 1 working", or the quiet sentence when all are zero. */
export function summaryLine(summary: ProjectsSummary): string {
  const parts = [
    summary.needsYou === 1
      ? t("projects.summary.needs_you_one")
      : summary.needsYou > 0
        ? tf("projects.summary.needs_you", { count: summary.needsYou })
        : "",
    summary.readyToMerge > 0
      ? tf("projects.summary.ready_to_merge", { count: summary.readyToMerge })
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
  if ((action.kind === "publish" || action.kind === "open_draft") && action.via === "page") {
    return t(
      action.kind === "publish" ? "projects.action.publish_page" : "projects.action.open_page",
    );
  }
  if (action.kind === "merge") return tf("projects.action.merge", { number: action.number });
  if (action.kind === "push") {
    return action.count === 1
      ? t("projects.action.push_one")
      : tf("projects.action.push", { count: action.count });
  }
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
