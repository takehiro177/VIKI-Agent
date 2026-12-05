/** A worktree's page (design 1.4): its name and stage, why, the one main button, the git facts,
 * its chats, a ⋯ More menu, and the tabs Changes, Checks, Pull request and Previews.
 *
 * The page owns nothing the app owns: opening or starting a chat, trust, retry, a terminal, VS Code
 * and removal are callbacks. Git actions (Update from base, Pull, Sync, Push, Abort merge) run
 * through `runSyncAction` and wait while a chat's turn runs here (Changes is switched off, not
 * hidden); a Bot's copy shows its health and offers none. Facts come from the worktree's health
 * (`useHealth`) and are read again on Refresh, when a tab opens, when a running reply settles and
 * after every git action. */
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { type ReactElement, useId, useState } from "react";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { ChecksApi } from "../../clients/code/checksApi";
import type { PreviewsApi } from "../../clients/code/previewsApi";
import type { ReviewApi } from "../../clients/code/reviewApi";
import { type DecisionJson, type RootsApi, RootsApiError } from "../../clients/code/rootsApi";
import type { SyncApi } from "../../clients/code/syncApi";
import { en } from "../../i18n";
import { t, tf } from "../../i18n/t";
import { type PrimaryAction, primaryAction } from "../../state/primaryAction";
import { actionLabel, keptReasonText, type ProjectRow } from "../../state/projects";
import { useRoots } from "../../state/sessionRoots";
import { type GitOperation, stage } from "../../state/stage";
import {
  runSyncAction,
  type SyncKind,
  type SyncResult,
  type SyncTarget,
} from "../../state/syncActions";
import { ConfirmDialog } from "../Dialog/ConfirmDialog";
import { Checks } from "../Workbench/Checks";
import { Previews } from "../Workbench/Previews";
import { PullRequest, type ReviewPulls } from "../Workbench/PullRequest";
import { Review } from "../Workbench/Review";
import { StageMark } from "./StageMark";
import { useHealth, WorktreeFacts, whyText } from "./WorktreeFacts";
import "./WorktreePage.css";

/** The server's refusal code for a keep reason, back to the reason the cleanup list words. */
const KEEP_REASON: Record<string, DecisionJson["reason"]> = {
  worktree_in_use: "live",
  trust_required: "untrusted",
};

/** The words for a `done` refusal: a keep reason's own words, else the generic failure. */
function doneRefusalText(error: unknown): string {
  const code = error instanceof RootsApiError ? error.code : "";
  const reason = KEEP_REASON[code] ?? code;
  if (reason !== "" && Object.hasOwn(en, `worktrees.reason.${reason}`))
    return keptReasonText({
      worktree_id: "",
      action: "keep",
      reason: reason as DecisionJson["reason"],
      idle_since: null,
      eligible_at: null,
      bytes: null,
    });
  return t("projects.done.failed");
}

/** Refusal codes the sync routes answer that share another code's words. */
const SYNC_ALIASES: Readonly<Record<string, string>> = {
  checkout_busy: "worktree_in_use",
  workspace_changed: "folder_changed",
};

/** The words for a refused git action: the catalog's row for its code, else the generic failure. */
function syncRefusalText(code: string): string {
  const name = code.startsWith("git_")
    ? "git"
    : Object.hasOwn(SYNC_ALIASES, code)
      ? (SYNC_ALIASES[code] as string)
      : code;
  const key = `projects.refusal.${name}`;
  if (name !== "other" && name !== "generic" && Object.hasOwn(en, key))
    return t(key as keyof typeof en);
  return t("projects.sync.failed");
}

/** The words for what a git action did. `count` is the commits a push carried. */
function syncOutcomeText(result: SyncResult, count: number): { text: string; refusal: boolean } {
  if (!result.ok && result.kind === "sync" && result.step === "push") {
    return {
      text: tf("projects.sync.pushed_failed_after_pull", {
        source: result.update?.source ?? "",
        reason: syncRefusalText(result.code),
      }),
      refusal: true,
    };
  }
  if (!result.ok) return { text: syncRefusalText(result.code), refusal: true };
  const { update } = result;
  if (update?.outcome === "conflict") {
    const n = update.conflicts ?? 0;
    return {
      text: n === 1 ? t("projects.sync.conflict_one") : tf("projects.sync.conflict", { n }),
      refusal: false,
    };
  }
  // The server could not tell whether the remote took the push; the page reads its health again.
  if (result.push?.outcome === "unknown")
    return { text: t("projects.sync.push_unknown"), refusal: true };
  const source = update?.source ?? "";
  const words = ((): string => {
    switch (result.kind) {
      case "abort":
        return t("projects.sync.aborted");
      case "push":
        return result.push?.outcome === "pushed"
          ? count === 1
            ? t("projects.sync.pushed_one")
            : tf("projects.sync.pushed", { count })
          : "";
      case "sync":
        return result.push?.outcome === "pushed" ? tf("projects.sync.synced", { source }) : "";
      case "pull":
        return update?.outcome === "up_to_date"
          ? t("projects.sync.up_to_date")
          : tf("projects.sync.pulled", { source });
      case "update":
        return update?.outcome === "up_to_date"
          ? t("projects.sync.up_to_date")
          : tf(
              update?.fetched === false ? "projects.sync.merged_offline" : "projects.sync.merged",
              {
                source,
              },
            );
    }
  })();
  return words === ""
    ? { text: t("projects.sync.failed"), refusal: true }
    : { text: words, refusal: false };
}

/** The main button's text; a push names its commits (the shared label leaves `{count}` open). */
function buttonLabel(action: PrimaryAction): string {
  if (action.kind === "push") {
    return action.count === 1
      ? t("projects.action.push_one")
      : tf("projects.action.push", { count: action.count });
  }
  return actionLabel(action);
}

/** The git actions that change the tree; Fix conflicts in chat only opens a chat. */
const GIT_KINDS: readonly PrimaryAction["kind"][] = ["update_from_base", "sync", "pull", "push"];

type TabId = "changes" | "checks" | "pull_request" | "previews";

export interface WorktreePageProps {
  /** The worktree's row; a pending creation shows the header only. */
  row: ProjectRow;
  folder: WorkspaceJson;
  /** `done` answers Clean up and Remove from list. */
  api: RootsApi;
  review: { api: ReviewApi; onOpenUrl(url: string): void };
  /** Absent: no health read and no git action. */
  sync?: Pick<SyncApi, "health" | "update" | "abort">;
  /** Absent: no Checks tab. */
  checks?: { api: ChecksApi; canRun: boolean };
  /** Absent: no Previews tab. */
  previews?: { api: PreviewsApi; canRun: boolean };
  /** Absent: no Pull request tab, and Review shows no pull request. */
  pulls?: ReviewPulls;
  /** The chats whose root is this worktree. */
  chats: readonly { id: string; title: string }[];
  onBack(): void;
  /** Opens a chat; null starts a new one in this worktree. */
  onOpenChat(sessionId: string | null): void;
  onTrust?(): void;
  onRetry?(): void;
  onOpenTerminal?(): void;
  onOpenInVsCode?(): void;
  onRemove?(): void;
  /** `done` removed or archived the worktree. */
  onFinished?(decision: DecisionJson): void;
  /** A git action ran (done or refused): the project's health is read again. */
  onGitChanged?(workspaceId: string): void;
  /** Fix conflicts in chat: open the worktree's chat (`sessionId`) or start one (null) with an
   * unsent draft about the stopped operation. Absent: the page opens the chat as Open chat does. */
  onFixConflicts?(request: {
    sessionId: string | null;
    conflicts: number;
    operation: GitOperation | null;
  }): void;
}

export function WorktreePage({
  row,
  folder,
  api,
  review,
  sync,
  checks,
  previews,
  pulls,
  chats,
  onBack,
  onOpenChat,
  onTrust,
  onRetry,
  onOpenTerminal,
  onOpenInVsCode,
  onRemove,
  onFinished,
  onGitChanged,
  onFixConflicts,
}: WorktreePageProps): ReactElement {
  const ids = useId();
  const [tab, setTab] = useState<TabId>("changes");
  const [refresh, setRefresh] = useState(0);
  // Counts finished git actions: Changes reads the checkout again after each one.
  const [gitRuns, setGitRuns] = useState(0);
  const [moreOpen, setMoreOpen] = useState(false);
  const [busy, setBusy] = useState<"done" | "git" | null>(null);
  const [aborting, setAborting] = useState(false);
  const [outcome, setOutcome] = useState<{ text: string; refusal: boolean } | null>(null);
  const path = useRoots().worktrees.find((wt) => wt.worktree_id === row.worktreeId)?.path ?? null;

  const { facts } = row;
  const whole = row.kind === "worktree" && row.worktreeId !== null;
  const readable = whole && facts.phase === "made" && !facts.missing && facts.trusted;
  const running = facts.chats.runningId !== null;
  const git = useHealth(
    sync,
    row.workspaceId,
    row.worktreeId ?? "",
    readable,
    `${refresh}:${running}`,
  );
  const withGit = { ...facts, git: git.facts };
  const shownStage = stage(withGit);
  const action = primaryAction(withGit);
  const chatToOpen = facts.chats.runningId ?? facts.chats.waitingId ?? chats[0]?.id ?? null;
  // A Bot's copy changes only through its Bot: it shows its health and offers no git action.
  const label = row.bot && GIT_KINDS.includes(action.kind) ? "" : buttonLabel(action);
  const operation = git.health?.operation ?? null;
  const target: SyncTarget | null =
    sync !== undefined &&
    git.health !== null &&
    git.health.branch !== null &&
    row.worktreeId !== null &&
    folder.root_physical_id !== undefined
      ? {
          workspaceId: row.workspaceId,
          worktreeId: row.worktreeId,
          policyRevision: folder.policy_revision,
          rootPhysicalId: folder.root_physical_id,
          headOid: git.health.head_oid,
          remote: git.health.remote.name ?? "",
          branch: git.health.branch,
        }
      : null;
  const canGit = target !== null && !running && busy === null && !row.bot;

  async function runGit(kind: SyncKind, count = 0): Promise<void> {
    if (sync === undefined || target === null || !canGit) return;
    setBusy("git");
    setOutcome(null);
    const result = await runSyncAction({ sync, review: review.api }, target, kind);
    setOutcome(syncOutcomeText(result, count));
    setBusy(null);
    setRefresh((n) => n + 1);
    setGitRuns((n) => n + 1);
    onGitChanged?.(row.workspaceId);
  }

  async function finish(): Promise<void> {
    if (busy !== null || row.worktreeId === null || api.done === undefined) return;
    setBusy("done");
    setOutcome(null);
    try {
      const decision = await api.done(row.worktreeId);
      if (decision.action === "keep") {
        setOutcome({ text: keptReasonText(decision), refusal: true });
      } else {
        setOutcome({
          text: t(
            decision.action === "remove" ? "projects.done.removed" : "projects.done.archived",
          ),
          refusal: false,
        });
        onFinished?.(decision);
      }
    } catch (error) {
      setOutcome({ text: doneRefusalText(error), refusal: true });
    }
    setBusy(null);
  }

  function press(): void {
    switch (action.kind) {
      case "trust":
        onTrust?.();
        break;
      case "retry":
        onRetry?.();
        break;
      case "remove_from_list":
      case "clean_up":
        void finish();
        break;
      case "answer_in_chat":
        onOpenChat(facts.chats.waitingId);
        break;
      case "open_chat":
      case "commit_in_chat":
        onOpenChat(chatToOpen);
        break;
      case "start_chat":
        onOpenChat(null);
        break;
      case "fix_conflicts": {
        const request = {
          sessionId: chatToOpen,
          conflicts: git.health?.conflicts ?? 0,
          operation,
        };
        if (onFixConflicts) onFixConflicts(request);
        else onOpenChat(chatToOpen);
        break;
      }
      case "update_from_base":
        void runGit("update");
        break;
      case "sync":
      case "pull":
        void runGit(action.kind);
        break;
      case "push":
        void runGit("push", action.count);
        break;
      case "commit":
      case "integrate":
        selectTab("changes");
        break;
      case "none":
        break;
    }
  }

  function selectTab(next: TabId): void {
    setTab(next);
    if (next !== tab) setRefresh((n) => n + 1);
  }

  const tabs: { id: TabId; word: string }[] = [
    { id: "changes", word: t("projects.tab.changes") },
    ...(checks ? [{ id: "checks" as const, word: t("projects.tab.checks") }] : []),
    ...(pulls ? [{ id: "pull_request" as const, word: t("projects.tab.pull_request") }] : []),
    ...(previews ? [{ id: "previews" as const, word: t("projects.tab.previews") }] : []),
  ];
  const panel = (id: TabId) => `${ids}-panel-${id}`;
  const tabButton = (id: TabId) => `${ids}-tab-${id}`;

  return (
    <section className="worktree-page" aria-label={row.name}>
      <button type="button" className="btn txt sm worktree-back" onClick={onBack}>
        {tf("projects.back_to", { project: folder.name })}
      </button>
      <header className="worktree-head">
        <h2>{row.name}</h2>
        <StageMark stage={shownStage} />
      </header>
      <div className="worktree-why">
        <p>{whyText(withGit, shownStage)}</p>
        {label !== "" ? (
          <button
            type="button"
            className="btn go sm"
            disabled={busy !== null || (GIT_KINDS.includes(action.kind) && !canGit)}
            onClick={press}
          >
            {busy === "done"
              ? t("projects.done.working")
              : busy === "git"
                ? t("projects.sync.working")
                : label}
          </button>
        ) : null}
      </div>
      {outcome !== null ? (
        <p role={outcome.refusal ? "alert" : "status"} className="worktree-outcome">
          {outcome.text}
        </p>
      ) : null}
      {running && readable ? (
        <p role="status" className="worktree-waits">
          {t("projects.git_waits")}
        </p>
      ) : null}
      <WorktreeFacts branch={row.branch} git={git} onRefresh={() => setRefresh((n) => n + 1)} />
      {aborting ? (
        <ConfirmDialog
          label={t("projects.more.abort_merge")}
          body={t("projects.abort.confirm")}
          confirmLabel={t("projects.abort.confirm_label")}
          destructive
          onConfirm={() => {
            setAborting(false);
            void runGit("abort");
          }}
          onCancel={() => setAborting(false)}
        />
      ) : null}
      <div className="worktree-chatline">
        <div className="worktree-chats">
          <span>{t("projects.chats")}</span>
          {chats.map((chat) => {
            const state =
              chat.id === facts.chats.waitingId
                ? ` (${t("projects.chats.waiting")})`
                : chat.id === facts.chats.runningId
                  ? ` (${t("projects.chats.working")})`
                  : "";
            return (
              <button
                key={chat.id}
                type="button"
                className="btn txt sm"
                onClick={() => onOpenChat(chat.id)}
              >
                {`${chat.title}${state}`}
              </button>
            );
          })}
          <button type="button" className="btn txt sm" onClick={() => onOpenChat(null)}>
            {t("projects.chats.new")}
          </button>
        </div>
        {/* Radix opens its trigger on pointerdown; a plain click (jsdom) never synthesizes one, the
            same bridge ModelChip and the former project row menu use. */}
        <Dropdown.Root open={moreOpen} onOpenChange={setMoreOpen}>
          <Dropdown.Trigger
            className="btn txt sm"
            aria-label={t("projects.more")}
            onClick={() => {
              if (!moreOpen) setMoreOpen(true);
            }}
          >
            {`⋯ ${t("projects.more")}`}
          </Dropdown.Trigger>
          <Dropdown.Portal>
            <Dropdown.Content className="worktree-more menu-panel" align="end" sideOffset={6}>
              {onOpenTerminal ? (
                <Dropdown.Item className="mi" onSelect={() => onOpenTerminal()}>
                  {t("projects.more.open_terminal")}
                </Dropdown.Item>
              ) : null}
              {onOpenInVsCode ? (
                <Dropdown.Item className="mi" onSelect={() => onOpenInVsCode()}>
                  {t("projects.more.open_in_vs_code")}
                </Dropdown.Item>
              ) : null}
              {path !== null ? (
                <Dropdown.Item
                  className="mi"
                  onSelect={() => void navigator.clipboard?.writeText(path)?.catch(() => {})}
                >
                  {t("projects.more.copy_path")}
                </Dropdown.Item>
              ) : null}
              {sync !== undefined && !row.bot && git.health !== null ? (
                <Dropdown.Item
                  className="mi"
                  disabled={!canGit || operation !== null}
                  onSelect={() => void runGit("update")}
                >
                  {t("projects.more.update_from_base")}
                </Dropdown.Item>
              ) : null}
              {sync !== undefined && !row.bot && operation === "merge" ? (
                <Dropdown.Item className="mi" disabled={!canGit} onSelect={() => setAborting(true)}>
                  {t("projects.more.abort_merge")}
                </Dropdown.Item>
              ) : null}
              {onRemove ? (
                <Dropdown.Item className="mi" onSelect={() => onRemove()}>
                  {t("projects.more.remove")}
                </Dropdown.Item>
              ) : null}
            </Dropdown.Content>
          </Dropdown.Portal>
        </Dropdown.Root>
      </div>
      {readable && row.worktreeId !== null ? (
        <>
          <div role="tablist" className="worktree-tabs">
            {tabs.map(({ id, word }) => (
              <button
                key={id}
                id={tabButton(id)}
                type="button"
                role="tab"
                className="btn txt sm"
                aria-selected={tab === id}
                aria-controls={panel(id)}
                onClick={() => selectTab(id)}
              >
                {word}
              </button>
            ))}
          </div>
          {/* Review keeps its drafts while another tab shows, so it is hidden, not unmounted. */}
          <div
            role="tabpanel"
            id={panel("changes")}
            aria-labelledby={tabButton("changes")}
            hidden={tab !== "changes"}
          >
            <fieldset className="worktree-git" disabled={running}>
              <Review
                api={review.api}
                folder={folder}
                initialWorktree={row.worktreeId}
                shown={tab === "changes"}
                reloadKey={gitRuns}
                onOpenUrl={review.onOpenUrl}
                {...(checks ? { checks: checks.api } : {})}
                {...(pulls ? { pulls } : {})}
              />
            </fieldset>
          </div>
          {tab === "checks" && checks ? (
            <div role="tabpanel" id={panel("checks")} aria-labelledby={tabButton("checks")}>
              <Checks
                api={checks.api}
                folder={folder}
                canRun={checks.canRun}
                initialWorktree={row.worktreeId}
              />
            </div>
          ) : null}
          {tab === "pull_request" && pulls ? (
            <div
              role="tabpanel"
              id={panel("pull_request")}
              aria-labelledby={tabButton("pull_request")}
            >
              <PullRequest
                pulls={pulls}
                workspaceId={row.workspaceId}
                worktreeId={row.worktreeId}
                shown
                reloadKey={refresh}
                onOpenUrl={review.onOpenUrl}
              />
            </div>
          ) : null}
          {tab === "previews" && previews ? (
            <div role="tabpanel" id={panel("previews")} aria-labelledby={tabButton("previews")}>
              <Previews
                api={previews.api}
                folder={folder}
                canRun={previews.canRun}
                initialWorktree={row.worktreeId}
              />
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}
