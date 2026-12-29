/** A project's worktrees as one table, a row per `ProjectRow`: stage, name, branch from base commit,
 * Git facts and the row's one main button. Beside it: archived worktrees with Restore, Git settings
 * that changed under a Bot copy and the way to confirm them, and the list of trees Git holds
 * outside VIKI Agent. New worktree is the Projects view's dialog, not part of this table. */
import { type FormEvent, type ReactElement, useEffect, useRef, useState } from "react";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { OutsideApi } from "../../clients/code/outsideApi";
import {
  type ArchiveJson,
  type BotCopyJson,
  type RemovalJson,
  type RootsApi,
  RootsApiError,
  type WorktreeJson,
} from "../../clients/code/rootsApi";
import type { StorageJson } from "../../clients/code/storageApi";
import { en } from "../../i18n";
import type { Key } from "../../i18n/index";
import { t, tf, tn } from "../../i18n/t";
import {
  actionLabel,
  arrowWords,
  cleanUpBody,
  createRefusalText,
  mergeWords,
  type ProjectGroup,
  type ProjectRow,
  removeBody,
} from "../../state/projects";
import { noteWorktree, refreshRoots, useRoots } from "../../state/sessionRoots";
import { formatBytes } from "../Data/formatBytes";
import { ConfirmDialog } from "../Dialog/ConfirmDialog";
import { CheckGlyph, type CheckState } from "../RightRail/CheckGlyph";
import { OutsideList, refusalWords } from "../Workbench/OutsideList";
import { nameOk } from "./NewWorktreeDialog";
import { PendingSteps } from "./PendingSteps";
import { StageMark } from "./StageMark";
import { changedWords, keptWords, refusedKeepWords, stageWhy } from "./WorktreeFacts";
import "./WorktreeTable.css";

// The codes the worktree and session-root routes answer that no other catalog row words; anything
// else gets the generic refusal.
const REFUSALS: Record<string, Key> = {
  workspace_changed: "projects.refusal.folder_changed",
  root_unavailable: "projects.refusal.folder_changed",
  not_repository: "projects.refusal.top_folder",
  not_repository_root: "projects.refusal.top_folder",
  worktree_not_ready: "projects.refusal.not_ready",
  worktree_busy: "projects.refusal.not_ready",
  vault_locked: "projects.refusal.busy",
  git_unavailable: "projects.refusal.git",
  git_failed: "projects.refusal.git",
  git_common_unavailable: "projects.refusal.git",
  unsupported_filesystem: "projects.refusal.unsupported_drive",
  // A draft chat's project changed after the pick: the picker's own line says what to do.
  untrusted: "projects.draft.changed",
};

const WORKTREES_KEYS: Record<string, Key> = {
  no_archive: "worktrees.refusal.no_archive",
  home_changed: "worktrees.refusal.home_changed",
  branch_moved: "worktrees.refusal.branch_moved",
  branch_in_use: "worktrees.refusal.branch_in_use",
  denied_location: "worktrees.outside.refusal.denied_location",
  bot_copy_root: "worktrees.refusal.bot_copy_root",
  git_settings_changed: "worktrees.refusal.git_settings_changed",
  too_many_sessions: "worktrees.refusal.too_many_sessions",
};

/** Own keys only: a code like "toString" gets OTHER, not an inherited property. */
export function refusalText(code: string): string {
  if (Object.hasOwn(WORKTREES_KEYS, code)) return t(WORKTREES_KEYS[code] as Key);
  if (Object.hasOwn(REFUSALS, code)) return t(REFUSALS[code] as Key);
  const own = `projects.refusal.${code}`;
  if (code !== "other" && Object.hasOwn(en, own)) return t(own as Key);
  return t("projects.refusal.generic");
}

/** A Restore whose answer never came; no server code. */
const NO_ANSWER = "no_answer";

/** Restore's own words for the codes it shares with Create: a branch in the way is for the owner to
 * rename or delete with Git, not a name to choose again. */
function restoreWords(code: string): string {
  if (code === NO_ANSWER) return t("projects.table.no_answer");
  if (code === "worktree_limit") return t("worktrees.refusal.restore_limit");
  return code === "branch_exists"
    ? t("worktrees.refusal.restore_branch_exists")
    : refusalText(code);
}

/** The Git reasons a Remove keeps a tree for; each has its words in the cleanup list's catalog. */
const KEPT_BY_GIT = new Set(["hidden_changes", "worktree_refs", "in_progress", "unpushed"]);

/** What a Remove answer says: removed, or why the worktree was kept and what to do next. One
 * function, so every place that shows a Remove answer says the same thing. */
export function outcomeWords(wt: Pick<WorktreeJson, "branch">, removal: RemovalJson): string {
  if (removal.outcome === "removed") return tf("projects.remove.removed", { branch: wt.branch });
  const { reason } = removal;
  if (reason === "dirty" && removal.changes !== null)
    return tn("projects.remove.dirty", removal.changes, { count: removal.changes });
  if (reason !== null && KEPT_BY_GIT.has(reason))
    return tf("projects.remove.kept", { reason: t(`worktrees.reason.${reason}` as Key) });
  if (reason === "has_archive") return t("projects.remove.has_archive");
  if (reason === "trash_left") return t("projects.remove.trash_left");
  if (reason === "protected_inside") return t("projects.remove.protected_inside");
  if (reason === "embedded_repo")
    return tf("projects.remove.embedded_repo", { folder: removal.repository ?? "" });
  if (reason === "git_refused") return t("projects.remove.git_refused_path");
  return t("projects.remove.git_refused");
}

const codeOf = (error: unknown) => (error instanceof RootsApiError ? error.code : "unavailable");

/** A time limit or a lost connection, not a refusal: the server may still have done it. */
const unanswered = (error: unknown) => !(error instanceof RootsApiError);

const SETTINGS_CHANGED = "git_settings_changed";

/** The words for a Clean up or Remove from list that ended in `error`, where no button to confirm
 * changed Git settings is at hand: those words say where it is. */
export function doneRefusalText(error: unknown): string {
  if (unanswered(error)) return t("projects.done.no_answer");
  const code = codeOf(error);
  if (code === SETTINGS_CHANGED) return refusalText(code);
  return refusedKeepWords(code) ?? t("projects.done.failed");
}

/** A Move in refusal in words: the outside routes' codes first, then the roots routes'. */
function moveRefusal(code: string): string {
  if (code === "invalid_name") return t("worktrees.move.invalid_name");
  const words = refusalWords(code);
  return words === t("worktrees.outside.other") ? refusalText(code) : words;
}

/** Which Bot or chat uses a copy; null when a name it needs is unknown, since an id is no label.
 * A task copy has no chat title, so it names only its Bot. */
function botCopyLabel(bot: BotCopyJson): string | null {
  if (bot.kind === "thread")
    return bot.title === null ? null : tf("worktrees.bot.thread_copy", { thread: bot.title });
  if (bot.bot_name === null) return null;
  const label = tf("worktrees.bot.copy", { bot: bot.bot_name, chat: bot.title ?? "" });
  return bot.title === null ? label.replace(/\s*·\s*$/, "") : label;
}

/** A cleanup can archive several trees in one second. Number matching local timestamps
 * so even an older response without branch names gives each Restore a distinct label. */
function archiveRows(archives: ArchiveJson[], rows: readonly ProjectRow[]) {
  const visible = archives
    .filter((item) => !rows.some((row) => row.worktreeId === item.worktree_id))
    .sort((a, b) => (a.archived_at < b.archived_at ? 1 : a.archived_at > b.archived_at ? -1 : 0))
    .map((item) => ({ item, date: new Date(item.archived_at).toLocaleString("en-US") }));
  for (const [date, group] of Map.groupBy(visible, (row) => row.date)) {
    if (group.length < 2) continue;
    for (const [index, row] of group.entries()) {
      row.date = tf("worktrees.archive.same_time", {
        date,
        number: index + 1,
        total: group.length,
      });
    }
  }
  return visible;
}

const COLUMNS = 7;

export interface WorktreeTableProps {
  api: RootsApi;
  /** The project's folder: its identity goes with every change. */
  folder: WorkspaceJson;
  group: ProjectGroup;
  onOpenWorktree(worktreeId: string): void;
  /** Starts a chat in the worktree; answers a refusal code, or null once it started. */
  onStartSession(root: {
    workspace_id: string;
    worktree_id: string | null;
  }): Promise<string | null>;
  /** Opens a chat of the row: the waiting one, the running one, else one that is there. */
  onOpenChat(row: ProjectRow): void;
  onTrust(): void;
  onRetry(pendingId: string, options?: { useLast?: boolean }): void;
  onDismiss(pendingId: string): void;
  onRaiseLimit?: () => void;
  /** The list of trees Git holds outside VIKI Agent; shown only when given. */
  outsideApi?: OutsideApi;
  /** The work home's storage read; the Size column shows each row's `tree_bytes` from it. */
  storage?: StorageJson | null;
  /** A card copy's Open card: the Kanban card its row names. Absent: no Open card button. */
  onOpenCard?(card: { vault_id: string; ref: string }): void;
}

/** A row's git words: "2 changed ↑3 ↓1", "clean", "clean ↑? ↓?" with no base to count against, or "Git status unknown." when the read failed. */
export function gitWords(row: ProjectRow): string {
  const git = row.facts.git;
  if (git === null) return row.gitUnknown ? t("projects.git_unknown") : "";
  return `${changedWords(git.changes, git.truncated ?? false)} ${arrowWords(git)}`.trimEnd();
}

/** A row's pull request: the words ("PR #41", "PR #41 draft") and, for an open pull request with
 * checks, their state for `CheckGlyph`. The words are "" when no open pull request is known; a
 * closed or merged one is just its number. */
export function prWords(row: ProjectRow): { words: string; check: CheckState | null } {
  const pr = row.facts.pr;
  if (pr?.read !== "ok" || pr.pull === null) return { words: "", check: null };
  const { number, state, draft, checks, noChecks } = pr.pull;
  if (state !== "open") return { words: tf("projects.pr.row_plain", { number }), check: null };
  if (draft) return { words: tf("projects.pr.row_draft", { number }), check: null };
  if (noChecks) return { words: tf("projects.pr.row_plain", { number }), check: null };
  const check = checks === "failed" ? "failed" : checks === "pending" ? "running" : "passed";
  return { words: tf("projects.pr.row_plain", { number }), check };
}

const CHECK_WORD = {
  failed: "work_tab.tree.checks_failed",
  passed: "work_tab.tree.checks_passed",
  running: "work_tab.tree.checks_running",
} as const;

/** The pull request words with their check mark; null when there is no open pull request. */
export function PrWords({ row }: { row: ProjectRow }): ReactElement | null {
  const { words, check } = prWords(row);
  if (!words) return null;
  return (
    <>
      {words}
      {check ? (
        <>
          {" "}
          <CheckGlyph state={check} label={t(CHECK_WORD[check])} />
        </>
      ) : null}
    </>
  );
}

/** A pending row that shows its steps: reading the base or a fetched base while the worktree is
 * made, or the fetch could not reach the remote. A create refused after a good fetch shows its
 * refusal instead. */
export function showsSteps(row: ProjectRow): boolean {
  return (
    row.kind === "pending" &&
    ((row.facts.phase === "setting_up" && (row.step === "fetch" || row.fetch !== undefined)) ||
      row.error === "fetch_offline")
  );
}

export function WorktreeTable({
  api,
  folder,
  group,
  onOpenWorktree,
  onStartSession,
  onOpenChat,
  onTrust,
  onRetry,
  onDismiss,
  onRaiseLimit,
  outsideApi,
  storage,
  onOpenCard,
}: WorktreeTableProps): ReactElement {
  const alive = useRef<AbortController | null>(null);
  /** The row or archive a remove, start, finish or restore is running for; one at a time. */
  const [acting, setActing] = useState<string | null>(null);
  const [startRefusal, setStartRefusal] = useState<{ id: string; code: string } | null>(null);
  const [doneRefusal, setDoneRefusal] = useState<{ id: string; code: string } | null>(null);
  const [restoreRefusal, setRestoreRefusal] = useState<{ id: string; code: string } | null>(null);
  const [message, setMessage] = useState("");
  const [moveFor, setMoveFor] = useState<string | null>(null);
  const [moveName, setMoveName] = useState("");
  const [moveError, setMoveError] = useState<string | null>(null);
  const [movingId, setMovingId] = useState<string | null>(null);
  const moveBox = useRef<HTMLInputElement>(null);
  const [archiveData, setArchiveData] = useState<{
    enabled: boolean;
    archives: ArchiveJson[];
  } | null>(null);
  const [confirming, setConfirming] = useState<WorktreeJson | null>(null);
  /** The row whose Clean up card is open: nothing is deleted until it is confirmed. */
  const [cleaning, setCleaning] = useState<string | null>(null);
  /** Set by any action the project's changed Git settings refused; shown once, with the way out. */
  const [settingsRefused, setSettingsRefused] = useState(false);
  const [settingsPending, setSettingsPending] = useState<"reading" | "confirming" | null>(null);
  const [settingsFailure, setSettingsFailure] = useState<string | null>(null);
  /** What the open dialog confirms: the API, folder identity and saved hash as they were read. */
  const [settingsReview, setSettingsReview] = useState<{
    api: RootsApi;
    workspaceId: string;
    policyRevision: number;
    rootId: string;
    fingerprint: string;
  } | null>(null);
  const latest = useRef({ api, workspaceId: folder.workspace_id });
  latest.current = { api, workspaceId: folder.workspace_id };
  const archiveRead = useRef(0);
  const roots = useRoots();
  const sizes = new Map(
    (storage?.worktrees ?? []).map((item) => [item.worktree_id, item.tree_bytes]),
  );
  const details = new Map(roots.worktrees.map((row) => [row.worktree_id, row]));
  const rows = group.rows;
  const rootId = folder.root_physical_id;
  // An archive a listed row already shows is not listed twice.
  const archiveOnly = archiveRows(archiveData?.archives ?? [], rows);

  // A failed read keeps the rows already held; the Projects view's store polls them.
  const refresh = () => refreshRoots(api, alive.current?.signal).catch(() => {});
  /** The settings refusal belongs to the project, so it shows once, beside its way out. */
  const settingsChanged = (code: string) => {
    if (code !== SETTINGS_CHANGED) return false;
    setSettingsRefused(true);
    setSettingsFailure(null);
    return true;
  };
  // A failed read leaves the archive state as it was: no sentence beats a wrong one, and only the
  // latest read publishes. Only the settings refusal shows, so the way out is there on open; a
  // read that was aborted says nothing.
  const loadArchives = () => {
    const read = ++archiveRead.current;
    const signal = alive.current?.signal;
    return api.archives(folder.workspace_id, signal).then(
      (data) => {
        if (read === archiveRead.current) setArchiveData(data);
      },
      (error: unknown) => {
        if (!signal?.aborted) settingsChanged(codeOf(error));
      },
    );
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: one read per mount.
  useEffect(() => {
    const controller = new AbortController();
    alive.current = controller;
    void loadArchives();
    return () => controller.abort();
  }, []);

  // A worktree that is gone, from here or from the tree beside it, may have been archived. One still
  // being removed has no row but no archive to list yet either, so it counts as here.
  const listed = roots.worktrees
    .filter((wt) => wt.workspace_id === folder.workspace_id && wt.state !== "removed")
    .map((wt) => wt.worktree_id)
    .join(" ");
  const wasListed = useRef(listed);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the listed ids decide.
  useEffect(() => {
    const before = wasListed.current.split(" ").filter(Boolean);
    wasListed.current = listed;
    if (before.some((id) => !listed.includes(id))) void loadArchives();
  }, [listed]);

  async function remove(wt: WorktreeJson) {
    if (!rootId) return;
    setActing(wt.worktree_id);
    setMessage("");
    setSettingsRefused(false);
    try {
      const removal = await api.remove(wt.worktree_id, {
        policy_revision: folder.policy_revision,
        root_physical_id: rootId,
      });
      noteWorktree(removal.worktree);
      setMessage(outcomeWords(wt, removal));
    } catch (error) {
      const code = codeOf(error);
      if (unanswered(error)) setMessage(t("projects.done.no_answer"));
      else if (!settingsChanged(code)) setMessage(refusalText(code));
    }
    setActing(null);
    void refresh();
  }

  /** Clean up and Remove from list: `done` removes a merged worktree, else archives it. */
  async function finish(row: ProjectRow) {
    if (!api.done || row.worktreeId === null) return;
    setActing(row.key);
    setDoneRefusal(null);
    setMessage("");
    setSettingsRefused(false);
    try {
      const decision = await api.done(row.worktreeId, alive.current?.signal);
      setMessage(
        decision.action === "remove"
          ? t("projects.done.removed")
          : decision.action === "archive"
            ? t("projects.done.archived")
            : keptWords(decision),
      );
    } catch (error) {
      const code = codeOf(error);
      if (unanswered(error)) setMessage(t("projects.done.no_answer"));
      else if (!settingsChanged(code)) setDoneRefusal({ id: row.key, code });
    }
    setActing(null);
    void refresh();
    void loadArchives();
  }

  async function moveIn(wt: WorktreeJson, event: FormEvent) {
    event.preventDefault();
    if (!outsideApi || !rootId || movingId !== null) return;
    if (!nameOk(moveName)) {
      setMoveError(t("worktrees.move.invalid_name"));
      return;
    }
    setMovingId(wt.worktree_id);
    setMoveError(null);
    setSettingsRefused(false);
    try {
      await outsideApi.move(
        wt.worktree_id,
        { policy_revision: folder.policy_revision, root_physical_id: rootId, name: moveName },
        alive.current?.signal,
      );
      setMoveFor(null);
      setMoveName("");
    } catch (error) {
      const code = codeOf(error);
      if (settingsChanged(code)) setMoveFor(null);
      else setMoveError(unanswered(error) ? t("projects.table.no_answer") : moveRefusal(code));
    }
    setMovingId(null);
    void refresh();
  }

  async function start(row: ProjectRow) {
    if (row.worktreeId === null) return;
    setActing(row.key);
    setStartRefusal(null);
    setSettingsRefused(false);
    const code = await onStartSession({
      workspace_id: row.workspaceId,
      worktree_id: row.worktreeId,
    });
    setActing(null);
    if (code !== null && !settingsChanged(code)) setStartRefusal({ id: row.key, code });
  }

  /** Restores by the archive's opaque worktree id, so it needs no listed row. The restored row
   * comes from the answer, then the archives and the roots are read again. */
  async function restore(worktreeId: string) {
    if (!rootId) return;
    setActing(worktreeId);
    setRestoreRefusal(null);
    setMessage("");
    setSettingsRefused(false);
    try {
      const restored = await api.restore(worktreeId, {
        policy_revision: folder.policy_revision,
        root_physical_id: rootId,
      });
      noteWorktree(restored);
      setMessage(t("worktrees.restored"));
    } catch (error) {
      const code = codeOf(error);
      if (!settingsChanged(code))
        setRestoreRefusal({ id: worktreeId, code: unanswered(error) ? NO_ANSWER : code });
    }
    setActing(null);
    void refresh();
    void loadArchives();
  }

  /** Whether an answer still belongs to what is on screen: same API, same project, mounted. */
  const stillShown = (shown: { api: RootsApi; workspaceId: string }, signal?: AbortSignal) =>
    !signal?.aborted &&
    latest.current.api === shown.api &&
    latest.current.workspaceId === shown.workspaceId;

  /** Reads the saved hash and opens the dialog for exactly that hash; nothing is sent yet. */
  async function reviewSettings() {
    if (!api.gitSettings || !rootId || settingsPending !== null) return;
    const shown = { api, workspaceId: folder.workspace_id };
    const identity = { policyRevision: folder.policy_revision, rootId };
    const signal = alive.current?.signal;
    setSettingsPending("reading");
    setSettingsFailure(null);
    try {
      const fingerprint = await api.gitSettings(shown.workspaceId, signal);
      if (stillShown(shown, signal)) {
        // With no saved baseline nothing is confirmable, and the server would refuse it too.
        if (fingerprint === null) setSettingsFailure("baseline_changed");
        else setSettingsReview({ ...shown, ...identity, fingerprint });
      }
    } catch (error) {
      if (stillShown(shown, signal)) setSettingsFailure(codeOf(error));
    }
    setSettingsPending(null);
  }

  /** One attempt, never repeated: a failure closes the dialog and the next try reads the hash again. */
  async function confirmSettings(review: NonNullable<typeof settingsReview>) {
    if (!review.api.confirmGitSettings || settingsPending !== null) return;
    const signal = alive.current?.signal;
    setSettingsPending("confirming");
    try {
      await review.api.confirmGitSettings(
        review.workspaceId,
        {
          policy_revision: review.policyRevision,
          root_physical_id: review.rootId,
          expected_fingerprint: review.fingerprint,
        },
        signal,
      );
      if (stillShown(review, signal)) {
        setSettingsRefused(false);
        setSettingsFailure(null);
        setMessage(t("worktrees.git_settings.confirmed"));
        void refresh();
        void loadArchives();
      }
    } catch (error) {
      if (stillShown(review, signal))
        setSettingsFailure(unanswered(error) ? NO_ANSWER : codeOf(error));
    }
    setSettingsReview(null);
    setSettingsPending(null);
  }

  useEffect(() => {
    if (moveFor !== null) moveBox.current?.focus();
  }, [moveFor]);

  /** The row's main button: what `primaryAction` chose, when this table can do it. */
  function mainButton(row: ProjectRow, wt: WorktreeJson | undefined, nameId: string) {
    const action = row.action;
    let run: (() => void) | null = null;
    switch (action.kind) {
      case "none":
        break;
      case "trust":
        run = onTrust;
        break;
      case "retry":
        // An offline fetch has its own Retry in the steps.
        if (row.pendingId !== null && row.error !== "fetch_offline") {
          const pendingId = row.pendingId;
          run = () => onRetry(pendingId);
        }
        break;
      // A folder that is gone has nothing to delete; Clean up asks first.
      case "remove_from_list":
        if (api.done && row.worktreeId !== null) run = () => void finish(row);
        break;
      case "clean_up":
        if (api.done && row.worktreeId !== null) run = () => setCleaning(row.key);
        break;
      case "answer_in_chat":
      case "open_chat":
        run = () => onOpenChat(row);
        break;
      // The git actions run on the worktree page, which holds their confirms and their words.
      case "commit":
      case "commit_in_chat":
      case "integrate":
      case "fix_conflicts":
      case "update_from_base":
      case "sync":
      case "pull":
      case "push":
      case "publish":
      case "open_draft":
      case "mark_ready":
      case "merge":
      case "send_failures":
      case "send_review":
      case "remove_worktree":
        if (row.worktreeId !== null) {
          const worktreeId = row.worktreeId;
          run = () => onOpenWorktree(worktreeId);
        }
        break;
      case "start_chat":
        if (wt?.state === "ready" && !wt.bot_copy) run = () => void start(row);
        break;
      // A card copy publishes from its Kanban card.
      case "open_card":
        if (row.card !== null && onOpenCard) {
          const card = row.card;
          run = () => onOpenCard(card);
        }
        break;
      // Nothing to press: GitHub is the one to act.
      case "waiting_checks":
      case "waiting_review":
        return <span className="wtable-reason">{actionLabel(action)}</span>;
    }
    if (run === null) return null;
    return (
      <button
        type="button"
        className="btn alt sm"
        aria-describedby={nameId}
        disabled={acting !== null}
        onClick={run}
      >
        {actionLabel(action)}
      </button>
    );
  }

  function renderRow(row: ProjectRow) {
    const nameId = `worktree-${row.key}`;
    const wt = row.worktreeId === null ? undefined : details.get(row.worktreeId);
    const bot = wt?.bot_copy;
    const adopted = wt?.origin === "adopted" && wt.state !== "removed";
    const botLabel = bot ? botCopyLabel(bot) : null;
    const why = row.facts.protected
      ? t("projects.why.protected")
      : !row.facts.trusted
        ? t("projects.why.untrusted")
        : row.facts.phase === "failed"
          ? t("projects.why.failed")
          : stageWhy(row.facts, row.stage);
    const removable = wt !== undefined && (wt.state === "ready" || wt.state === "kept");
    const failedCreation = row.kind === "pending" && row.facts.phase === "failed";
    const steps = showsSteps(row) && row.pendingId !== null ? row.pendingId : null;
    const showStart = startRefusal?.id === row.key;
    const showDone = doneRefusal?.id === row.key;
    const showMove = wt !== undefined && moveFor === wt.worktree_id;
    const showConfirm = wt !== undefined && confirming?.worktree_id === wt.worktree_id;
    const showCleanup = cleaning === row.key;
    const merge = mergeWords(row);
    return (
      <tbody key={row.key} className="wtable-row" data-stage={row.stage}>
        <tr>
          <td>
            <StageMark stage={row.stage} />
          </td>
          <td>
            <div className="wtable-main">
              <div className="wtable-head">
                {row.worktreeId !== null ? (
                  <button
                    type="button"
                    id={nameId}
                    className="btn txt sm wtable-name"
                    onClick={() => row.worktreeId !== null && onOpenWorktree(row.worktreeId)}
                  >
                    {row.name}
                  </button>
                ) : (
                  <strong id={nameId} className="wtable-name">
                    {row.name}
                  </strong>
                )}
                {wt?.state === "kept" && (
                  <span className="chip">
                    {t(wt.has_archive ? "projects.table.kept_archive" : "projects.table.kept")}
                  </span>
                )}
                {merge !== "" && <span className="chip">{merge}</span>}
                {bot?.released && <span className="chip">{t("worktrees.bot.released")}</span>}
                {adopted && <span className="chip">{t("worktrees.adopted_chip")}</span>}
              </div>
              {botLabel !== null && <span className="wtable-reason">{botLabel}</span>}
              {adopted && <span className="wtable-reason">{t("worktrees.adopted_note")}</span>}
              {wt?.state === "kept" && wt.has_archive && (
                <span className="wtable-reason">{t("projects.remove.has_archive")}</span>
              )}
              {row.purpose !== "" && <span className="wtable-reason">{row.purpose}</span>}
              {steps !== null ? (
                <PendingSteps
                  pendingId={steps}
                  step={row.step}
                  error={row.error}
                  fetch={row.fetch}
                  base={group.base ?? ""}
                  onRetry={onRetry}
                />
              ) : why !== null ? (
                <span className="wtable-reason">{why}</span>
              ) : null}
              {wt && <span className="wtable-path">{wt.path}</span>}
            </div>
          </td>
          <td>
            {wt
              ? group.base
                ? `${wt.branch} → ${group.base}`
                : tf("projects.line.from", { branch: wt.branch, base: wt.base_oid.slice(0, 12) })
              : ""}
          </td>
          <td>{gitWords(row)}</td>
          <td>{prWords(row).words ? <PrWords row={row} /> : t("projects.table.no_pr")}</td>
          <td className="wtable-size">
            {(row.worktreeId === null ? null : sizes.get(row.worktreeId)) == null
              ? "—"
              : formatBytes(sizes.get(row.worktreeId ?? "") as number)}
          </td>
          <td>
            <div className="wtable-actions">
              {mainButton(row, wt, nameId)}
              {wt && adopted && wt.state === "ready" && outsideApi && (
                <button
                  type="button"
                  className="btn txt sm"
                  aria-describedby={nameId}
                  disabled={acting !== null || movingId !== null || !rootId}
                  onClick={() => {
                    setMoveFor(wt.worktree_id);
                    setMoveName("");
                    setMoveError(null);
                  }}
                >
                  {t("worktrees.outside.move")}
                </button>
              )}
              {wt && removable && (
                <button
                  type="button"
                  className="btn txt sm"
                  aria-describedby={nameId}
                  disabled={acting !== null || !rootId}
                  onClick={() => setConfirming(wt)}
                >
                  {t("projects.more.remove")}
                </button>
              )}
              {failedCreation && row.pendingId !== null && (
                <button
                  type="button"
                  className="btn txt sm"
                  aria-describedby={nameId}
                  onClick={() => row.pendingId !== null && onDismiss(row.pendingId)}
                >
                  {t("projects.dismiss")}
                </button>
              )}
            </div>
          </td>
        </tr>
        {((failedCreation && row.error !== "fetch_offline") ||
          showStart ||
          showDone ||
          showMove ||
          showConfirm ||
          showCleanup) && (
          <tr>
            <td colSpan={COLUMNS}>
              <div className="wtable-detail">
                {failedCreation && row.error !== "fetch_offline" && (
                  <p role="alert" className="wtable-refusal">
                    {createRefusalText(row.error)}
                  </p>
                )}
                {showStart && startRefusal && (
                  <>
                    <p role="alert" className="wtable-refusal">
                      {refusalText(startRefusal.code)}
                    </p>
                    {startRefusal.code === "too_many_sessions" && onRaiseLimit && (
                      <button type="button" className="btn txt sm" onClick={onRaiseLimit}>
                        {t("shell.limit.change")}
                      </button>
                    )}
                  </>
                )}
                {showDone && doneRefusal && (
                  <p role="alert" className="wtable-refusal">
                    {refusedKeepWords(doneRefusal.code) ?? refusalText(doneRefusal.code)}
                  </p>
                )}
                {showMove && wt && (
                  <form className="wtable-form" onSubmit={(event) => void moveIn(wt, event)}>
                    <label>
                      {t("worktrees.move.name")}
                      <input
                        ref={moveBox}
                        value={moveName}
                        maxLength={64}
                        spellCheck={false}
                        disabled={movingId !== null}
                        onChange={(event) => setMoveName(event.target.value)}
                      />
                    </label>
                    <span className="wtable-reason">{t("worktrees.move.hint")}</span>
                    <button type="submit" className="btn go sm" disabled={movingId !== null}>
                      {movingId === wt.worktree_id
                        ? t("worktrees.move.moving")
                        : t("worktrees.move.submit")}
                    </button>
                    <button
                      type="button"
                      className="btn txt sm"
                      disabled={movingId !== null}
                      onClick={() => setMoveFor(null)}
                    >
                      {t("worktrees.move.cancel")}
                    </button>
                    {moveError !== null && (
                      <p role="alert" className="wtable-refusal">
                        {moveError}
                      </p>
                    )}
                  </form>
                )}
                {showCleanup && (
                  <ConfirmDialog
                    label={tf("projects.cleanup.title", { name: row.name })}
                    confirmLabel={t("projects.cleanup.confirm")}
                    body={cleanUpBody(row.merge, row.branch ?? "")}
                    destructive
                    irreversible
                    onConfirm={() => {
                      setCleaning(null);
                      void finish(row);
                    }}
                    onCancel={() => setCleaning(null)}
                  />
                )}
                {showConfirm && wt && (
                  <ConfirmDialog
                    label={t("projects.more.remove")}
                    confirmLabel={t("projects.remove.confirm_label")}
                    body={
                      bot
                        ? `${removeBody(row.merge, wt.branch)} ${t("worktrees.bot.remove_warning")}`
                        : removeBody(row.merge, wt.branch)
                    }
                    destructive
                    irreversible
                    onConfirm={() => {
                      setConfirming(null);
                      void remove(wt);
                    }}
                    onCancel={() => setConfirming(null)}
                  />
                )}
              </div>
            </td>
          </tr>
        )}
      </tbody>
    );
  }

  return (
    <div className="wtable">
      {!rootId && <p className="wtable-reason">{t("projects.table.no_root")}</p>}
      <p role="status" aria-live="polite">
        {message}
      </p>
      {settingsRefused && (
        <div className="wtable-box">
          <p role="alert" className="wtable-refusal">
            {refusalText(SETTINGS_CHANGED)}
          </p>
          {api.gitSettings && api.confirmGitSettings && (
            <div className="wtable-actions">
              <button
                type="button"
                className="btn alt sm"
                disabled={settingsPending !== null || !rootId}
                onClick={() => void reviewSettings()}
              >
                {settingsPending === "reading"
                  ? t("worktrees.git_settings.confirming")
                  : t("worktrees.git_settings.confirm")}
              </button>
            </div>
          )}
          {settingsFailure !== null && (
            <p role="alert" className="wtable-refusal">
              {settingsFailure === NO_ANSWER
                ? t("projects.table.no_answer")
                : refusalText(settingsFailure)}
            </p>
          )}
        </div>
      )}
      {settingsReview && (
        <ConfirmDialog
          label={t("worktrees.git_settings.confirm")}
          confirmLabel={
            settingsPending === "confirming"
              ? t("worktrees.git_settings.confirming")
              : t("worktrees.git_settings.confirm")
          }
          body={t("worktrees.git_settings.confirm_body")}
          busy={settingsPending === "confirming"}
          onConfirm={() => void confirmSettings(settingsReview)}
          onCancel={() => {
            if (settingsPending !== "confirming") setSettingsReview(null);
          }}
        />
      )}
      {archiveData && (
        <p>{archiveData.enabled ? t("worktrees.cleanup.on") : t("worktrees.cleanup.off")}</p>
      )}
      {rows.length === 0 ? (
        <p className="wtable-reason">{t("projects.state.no_worktrees")}</p>
      ) : (
        <div className="wtable-scroll">
          <table className="wtable-table">
            <thead>
              <tr>
                <th scope="col">{t("projects.table.stage")}</th>
                <th scope="col">{t("projects.table.worktree")}</th>
                <th scope="col">{t("projects.table.branch")}</th>
                <th scope="col">{t("projects.table.git")}</th>
                <th scope="col">{t("projects.table.pr")}</th>
                <th scope="col">{t("projects.table.size")}</th>
                <th scope="col">
                  <span className="sr-only">{t("projects.table.action")}</span>
                </th>
              </tr>
            </thead>
            {rows.map(renderRow)}
          </table>
        </div>
      )}
      {archiveOnly.length > 0 && (
        <section className="wtable-history" aria-label={t("worktrees.archive.title")}>
          <h3>{t("worktrees.archive.title")}</h3>
          <p className="wtable-reason">{t("worktrees.archive.description")}</p>
          <ul className="wtable-archives">
            {archiveOnly.map(({ item, date }) => (
              <li key={item.worktree_id} className="wtable-archive">
                <div className="wtable-head">
                  {item.branch && <bdi className="wtable-branch">{item.branch}</bdi>}
                  <span className="chip">{tf("worktrees.archived_chip", { date })}</span>
                  <button
                    type="button"
                    className="btn txt sm"
                    aria-label={
                      item.branch
                        ? tf("worktrees.archive.restore_branch", { branch: item.branch, date })
                        : tf("worktrees.archive.restore_label", { date })
                    }
                    disabled={acting !== null || !rootId}
                    onClick={() => void restore(item.worktree_id)}
                  >
                    {acting === item.worktree_id
                      ? t("worktrees.restoring")
                      : t("worktrees.restore")}
                  </button>
                </div>
                {restoreRefusal?.id === item.worktree_id && (
                  <p role="alert" className="wtable-refusal">
                    {restoreWords(restoreRefusal.code)}
                  </p>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}
      {outsideApi && <OutsideList api={outsideApi} folder={folder} onArchived={loadArchives} />}
    </div>
  );
}
