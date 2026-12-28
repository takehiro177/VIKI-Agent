/** A worktree's page: its name and stage, why, the one main button, the git facts,
 * its chats, a ⋯ More menu, and the tabs Changes, Checks, Pull request and Previews.
 *
 * The page owns nothing the app owns: opening or starting a chat, trust, retry, a terminal
 * and removal are callbacks. Git actions (Update from base, Pull, Sync, Push, Abort merge) run
 * through `runSyncAction` and wait while a chat's turn runs here (Changes is switched off, not
 * hidden); a Bot's copy shows its health and offers none. Facts come from the worktree's health
 * (`useHealth`) and are read again on Refresh, when a tab opens, when a running reply settles and
 * after every git action.
 *
 * It is also the Merge gate: Publish draft PR, Open draft PR and Merge ask first with a card that
 * keeps what it showed (the title, the base, the pull request and the commit) and sends exactly that; Mark
 * ready runs at once; Send failures and Send review put an unsent draft in a chat's box; the
 * waiting kinds are text. Each of them waits while a chat's turn runs here. */
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { type ReactElement, useEffect, useId, useRef, useState } from "react";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { ChecksApi } from "../../clients/code/checksApi";
import {
  type PrActionBase,
  type PrActionsApi,
  PrActionsApiError,
} from "../../clients/code/prActionsApi";
import type { PreviewsApi } from "../../clients/code/previewsApi";
import { type PullJson, PullsApiError } from "../../clients/code/pullsApi";
import type { ReviewApi } from "../../clients/code/reviewApi";
import { type DecisionJson, type RootsApi, RootsApiError } from "../../clients/code/rootsApi";
import type { SyncApi } from "../../clients/code/syncApi";
import { en } from "../../i18n";
import { t, tf } from "../../i18n/t";
import { draftFits } from "../../state/editors";
import { type PrimaryAction, primaryAction } from "../../state/primaryAction";
import { actionLabel, cleanUpBody, keptReasonText, type ProjectRow } from "../../state/projects";
import { refreshRoots, useRoots } from "../../state/sessionRoots";
import { type GitOperation, stage } from "../../state/stage";
import {
  runSyncAction,
  type SyncKind,
  type SyncResult,
  type SyncTarget,
} from "../../state/syncActions";
import { ConfirmDialog } from "../Dialog/ConfirmDialog";
import { Checks } from "../Workbench/Checks";
import { GH_INSTALL_URL } from "../Workbench/Issues";
import { Previews } from "../Workbench/Previews";
import {
  failuresDraft,
  type PullChatTarget,
  PullRequest,
  pullDraft,
  pullRefusal,
  type ReviewPulls,
  sendRefusal,
} from "../Workbench/PullRequest";
import { Review } from "../Workbench/Review";
import { StageMark } from "./StageMark";
import { baseBranch, keptWords, useHealth, WorktreeFacts, whyText } from "./WorktreeFacts";
import { doneRefusalText } from "./WorktreeTable";
import "./WorktreePage.css";

/** Refusal codes the sync routes answer that share another code's words. */
const SYNC_ALIASES: Readonly<Record<string, string>> = {
  workspace_changed: "folder_changed",
};

/** The words for a refused git action: the catalog's row for its code, else `other`. With no answer
 * the server may have carried the action out, or still be at it. */
function syncRefusalText(code: string, other = t("projects.sync.failed")): string {
  if (code === "unavailable") return t("projects.sync.no_answer");
  const name = code.startsWith("git_")
    ? "git"
    : Object.hasOwn(SYNC_ALIASES, code)
      ? (SYNC_ALIASES[code] as string)
      : code;
  const key = `projects.refusal.${name}`;
  if (name !== "other" && name !== "generic" && Object.hasOwn(en, key))
    return t(key as keyof typeof en);
  return other;
}

/** The words for what a git action did. `count` is the commits a push carried. */
function syncOutcomeText(result: SyncResult, count: number): { text: string; refusal: boolean } {
  if (!result.ok && result.kind === "sync" && result.step === "push") {
    const source = result.update?.source ?? "";
    // The pull changed the worktree, so the reason must not say that nothing changed.
    const reason = syncRefusalText(result.code, t("projects.refusal.generic"));
    return {
      text:
        result.code === "unavailable"
          ? tf("projects.sync.pulled_then", { source, result: reason })
          : tf("projects.sync.pushed_failed_after_pull", { source, reason }),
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
  // The fetch failed (offline, or a refused sign-in): the answer rests on the last fetched copy.
  const stale = update?.fetched === false;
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
      case "update":
        if (update?.outcome === "up_to_date") {
          return stale
            ? tf("projects.sync.up_to_date_unfetched", { source })
            : t("projects.sync.up_to_date");
        }
        if (result.kind === "pull") {
          return tf(stale ? "projects.sync.pulled_unfetched" : "projects.sync.pulled", { source });
        }
        return tf(stale ? "projects.sync.merged_unfetched" : "projects.sync.merged", { source });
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

/** Going back and forth between two programs reads Git once in this time, as the project list does. */
const RETURN_GAP_MS = 10_000;

/** The git actions that change the tree; Fix conflicts in chat only opens a chat. */
const GIT_KINDS: readonly PrimaryAction["kind"][] = ["update_from_base", "sync", "pull", "push"];

/** The pull request buttons. Waiting for checks and for review are text, not buttons. */
const PR_KINDS: readonly PrimaryAction["kind"][] = [
  "publish",
  "open_draft",
  "mark_ready",
  "merge",
  "send_failures",
  "send_review",
  "remove_worktree",
];

/** The pull request buttons a card's Bot copy keeps: Publish is the Kanban card's (Open card). */
const CARD_PR_KINDS: readonly PrimaryAction["kind"][] = ["mark_ready", "merge"];

/** Pull request refusals that share another code's words, as the table's `REFUSALS` does. A write
 * GitHub may already have taken (`gh_invalid_output`, `merge_unconfirmed`) says so. */
const PR_ALIASES: Readonly<Record<string, string>> = {
  root_unavailable: "folder_changed",
  unknown_workspace: "folder_changed",
  vault_locked: "folder_changed",
  git_failed: "git",
  git_unavailable: "git",
  gh_invalid_output: "may_have_finished",
  merge_unconfirmed: "may_have_finished",
};

/** The words for a refused or failed pull request write: the catalog's row for its code, else the
 * generic line. */
function prRefusalText(error: unknown): string {
  // Only the client's own error carries a server code: a browser's timeout error also has a numeric
  // `code` (20), which is no code of ours.
  const code = error instanceof PrActionsApiError ? error.code : "";
  // No answer from the server (a network error or the client's timeout) or one that could not be
  // read: the write may have reached GitHub.
  if (code === "" || code === "unavailable") return t("projects.refusal.may_have_finished");
  if (code === "git_settings_changed") return t("worktrees.refusal.git_settings_changed");
  // Card-line codes: the card line words them as `kanban.refusal.*`, so these live under `projects.pr.*`.
  if (code === "not_repository") return t("projects.pr.not_repository");
  if (code === "unsupported_branch") return t("projects.pr.unsupported_branch");
  const key = `projects.refusal.${Object.hasOwn(PR_ALIASES, code) ? PR_ALIASES[code] : code}`;
  if (code !== "other" && Object.hasOwn(en, key)) return t(key as keyof typeof en);
  return t("projects.refusal.generic");
}

/** What a card asks and what it will send: kept from the click that opened it, so the card shows
 * what goes out even when the row changes under it. */
type PrConfirm =
  | { kind: "publish" | "open_draft"; branch: string; base: string; title: string }
  | { kind: "merge"; number: number; headOid: string; title: string; base: string };

function confirmLabel(c: PrConfirm): string {
  return c.kind === "merge"
    ? tf("projects.action.merge", { number: c.number })
    : t(`projects.action.${c.kind}`);
}

function confirmBody(c: PrConfirm): string {
  if (c.kind === "merge") {
    return tf("projects.pr.merge_confirm", {
      number: c.number,
      title: c.title,
      base: c.base,
      commit: c.headOid.slice(0, 12),
    });
  }
  return tf(
    c.kind === "publish" ? "projects.pr.publish_confirm" : "projects.pr.open_draft_confirm",
    {
      branch: c.branch,
      base: c.base,
      title: c.title,
    },
  );
}

type PrResult = { text: string; refusal: boolean } | null;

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
  onRemove?(): void;
  /** `done` removed or archived the worktree, or a merge removed it. `sentence` is the card's
   * words after a card copy's merge (see `onCardMerged`), for the place that stays on screen once
   * this page is gone; absent when the worktree is no card's or the card was not in review. */
  onFinished?(decision: DecisionJson, sentence?: string): void;
  /** A git action ran (done or refused): the project's health is read again. */
  onGitChanged?(workspaceId: string): void;
  /** The pull request may have changed: a pull request action ran (done or refused), or a push or
   * sync did. The project's pull requests are read again. */
  onPrChanged?(workspaceId: string): void;
  /** Absent: Publish, Open draft PR, Mark ready and Merge have no button. */
  prActions?: PrActionsApi;
  /** Fix conflicts in chat: open the worktree's chat (`sessionId`) or start one (null) with an
   * unsent draft about the stopped operation. Absent: the page opens the chat as Open chat does. */
  onFixConflicts?(request: {
    sessionId: string | null;
    conflicts: number;
    operation: GitOperation | null;
  }): void;
  /** A card copy's Open card: the Kanban card its row names. Absent: no Open card button. */
  onOpenCard?(card: { vault_id: string; ref: string }): void;
  /** A card's Bot copy (`worktreeId`) had its Merge go through (never a queued one, never a
   * worktree a chat linked to the card): the app finishes the card and answers `true` when it wrote
   * it done, `false` when it did not, `null` when the card was not in review (nothing to finish, so
   * no sentence). Absent: the card is left as it was. */
  onCardMerged?(
    card: { vault_id: string; ref: string },
    number: number,
    worktreeId: string,
  ): Promise<boolean | null>;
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
  onRemove,
  onFinished,
  onGitChanged,
  onPrChanged,
  prActions,
  onFixConflicts,
  onOpenCard,
  onCardMerged,
}: WorktreePageProps): ReactElement {
  const ids = useId();
  const [tab, setTab] = useState<TabId>("changes");
  const [refresh, setRefresh] = useState(0);
  // Counts finished git actions: Changes reads the checkout again after each one.
  const [gitRuns, setGitRuns] = useState(0);
  const [moreOpen, setMoreOpen] = useState(false);
  const [busy, setBusy] = useState<"done" | "git" | "pr" | null>(null);
  const [confirm, setConfirm] = useState<PrConfirm | null>(null);
  /** Clean up's card is open: nothing is deleted until it is confirmed. */
  const [cleaning, setCleaning] = useState(false);
  // A write that ends after the page is gone must not move the user back to a page they left.
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  // Send to chat with several chats asks which one; the draft waits here, unsent.
  const [choosing, setChoosing] = useState<{
    chats: readonly { session_id: string; title: string }[];
    text: string;
  } | null>(null);
  const [aborting, setAborting] = useState(false);
  const [outcome, setOutcome] = useState<{ text: string; refusal: boolean } | null>(null);
  const path = useRoots().worktrees.find((wt) => wt.worktree_id === row.worktreeId)?.path ?? null;

  const { facts } = row;
  const whole = row.kind === "worktree" && row.worktreeId !== null;
  const readable = whole && facts.phase === "made" && !facts.missing && facts.trusted;
  const running = facts.chats.runningId !== null;
  // Git may have moved while the user was in another program.
  const [returns, setReturns] = useState(0);
  useEffect(() => {
    let last = Date.now();
    const onFocus = () => {
      if (Date.now() - last < RETURN_GAP_MS) return;
      last = Date.now();
      setReturns((n) => n + 1);
    };
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);
  const git = useHealth(
    sync,
    row.workspaceId,
    row.worktreeId ?? "",
    readable,
    `${refresh}:${running}:${returns}`,
  );
  // Changes reads its files again only when Git really moved meanwhile: a read clears the ticks.
  const gitSeen = useRef<{ returns: number; now: string | null }>({ returns, now: null });
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per answer, a same one too.
  useEffect(() => {
    if (!git.health) return;
    const seen = gitSeen.current;
    const now = `${git.health.head_oid}:${git.health.changes}`;
    gitSeen.current = { returns, now };
    if (seen.now !== null && seen.now !== now && seen.returns !== returns) setGitRuns((n) => n + 1);
  }, [git.health]);
  const withGit = { ...facts, git: git.facts };
  const shownStage = stage(withGit);
  const why = whyText(withGit, shownStage);
  const action = primaryAction(withGit);
  const chatToOpen = facts.chats.runningId ?? facts.chats.waitingId ?? chats[0]?.id ?? null;
  // A Bot's copy changes only through its Bot: it shows its health and offers no git action. A
  // card's copy also takes Mark ready and Merge, which the server admits for it.
  const cardCopy = row.bot && facts.card === true;
  const bots =
    GIT_KINDS.includes(action.kind) ||
    (PR_KINDS.includes(action.kind) && !(cardCopy && CARD_PR_KINDS.includes(action.kind)));
  const waiting = action.kind === "waiting_checks" || action.kind === "waiting_review";
  const label = row.bot && bots ? "" : buttonLabel(action);
  const rootId = folder.root_physical_id;
  const localHead = git.health?.head_oid ?? null;
  const pull = facts.pr?.read === "ok" ? facts.pr.pull : null;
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
  const canPr = !running && busy === null && (!row.bot || cardCopy) && rootId !== undefined;

  /** The one reason a git or pull request control is off. */
  function offReason(): string {
    if (busy !== null) return t("projects.off.busy");
    if (running) return t("projects.git_waits");
    if (git.health?.branch === null) return t("projects.refusal.detached_head");
    return t("projects.table.no_root");
  }

  // Leaving the page drops a draft that is still being read, so it never opens a chat later.
  const sendCall = useRef<AbortController | null>(null);
  useEffect(() => () => sendCall.current?.abort(), []);

  // The project's pull requests are read when the page opens, on Refresh, on a tab change and after
  // every git or pull request action (each of them counts `refresh`), so a review that arrived on
  // GitHub takes Merge away. The store reads each project once at a time; the newest read wins.
  const prChanged = useRef(onPrChanged);
  prChanged.current = onPrChanged;
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new count or worktree asks again.
  useEffect(() => {
    prChanged.current?.(row.workspaceId);
  }, [refresh, row.workspaceId, row.worktreeId]);

  // A reply that starts closes the card: nothing it asked is sent while a chat's turn runs.
  useEffect(() => {
    if (running) {
      setConfirm(null);
      setCleaning(false);
      setChoosing(null);
      setAborting(false);
    }
  }, [running]);

  /** Runs a git action; null when it did not start. */
  async function runGit(kind: SyncKind, count = 0): Promise<SyncResult | null> {
    if (sync === undefined || target === null || !canGit) return null;
    setBusy("git");
    setOutcome(null);
    const result = await runSyncAction({ sync, review: review.api }, target, kind);
    setOutcome(syncOutcomeText(result, count));
    setBusy(null);
    setRefresh((n) => n + 1);
    setGitRuns((n) => n + 1);
    onGitChanged?.(row.workspaceId);
    return result;
  }

  const prBody = (headOid: string): PrActionBase | null =>
    rootId === undefined
      ? null
      : { policy_revision: folder.policy_revision, root_physical_id: rootId, head_oid: headOid };

  /** Runs one pull request step while the buttons are off, shows its words, then reads again:
   * the page's health when the branch was pushed, and the project's pull requests always. */
  async function runPr(work: () => Promise<PrResult>, pushed = false): Promise<void> {
    setBusy("pr");
    setOutcome(null);
    let result: PrResult;
    try {
      result = await work();
    } catch (error) {
      result = { text: prRefusalText(error), refusal: true };
    }
    setOutcome(result);
    setBusy(null);
    setRefresh((n) => n + 1);
    if (pushed) {
      setGitRuns((n) => n + 1);
      onGitChanged?.(row.workspaceId);
    }
    // Asked here as well as by the effect: a merged worktree's page is gone before the effect runs.
    onPrChanged?.(row.workspaceId);
  }

  const created = (number: number | null): PrResult =>
    number === null
      ? { text: t("projects.pr.created_plain"), refusal: false }
      : { text: tf("projects.pr.created", { number }), refusal: false };

  /** Publish pushes the branch first, then both create the draft pull request with the title and
   * base the card showed. */
  async function createDraft(card: PrConfirm & { kind: "publish" | "open_draft" }): Promise<void> {
    if (prActions === undefined || row.worktreeId === null || !canPr) return;
    const publishing = card.kind === "publish";
    if (publishing && sync === undefined) return;
    // The push goes out from the branch checked out now: refuse when it is not the one the card
    // named, or when that is unknown, before anything leaves the machine.
    if (publishing && (target === null || target.branch !== card.branch)) {
      setConfirm(null);
      setOutcome({ text: t("projects.refusal.branch_changed"), refusal: true });
      setRefresh((n) => n + 1);
      return;
    }
    if (publishing && !canGit) return;
    const worktreeId = row.worktreeId;
    let head = localHead;
    setConfirm(null);
    await runPr(async () => {
      if (publishing && sync !== undefined && target !== null) {
        const result = await runSyncAction(
          { sync, review: review.api },
          { ...target, branch: card.branch },
          "push",
        );
        if (!result.ok || result.push?.outcome !== "pushed") return syncOutcomeText(result, 0);
        head = result.headOid;
      }
      const body = head === null ? null : prBody(head);
      if (body === null) return null;
      const made = await prActions.create(worktreeId, {
        ...body,
        title: card.title,
        base: card.base,
      });
      return created(made.number);
    }, publishing);
  }

  async function markReady(number: number): Promise<void> {
    const body = localHead === null ? null : prBody(localHead);
    if (prActions === undefined || row.worktreeId === null || !canPr || body === null) return;
    const worktreeId = row.worktreeId;
    await runPr(async () => {
      await prActions.ready(worktreeId, { ...body, number });
      return { text: tf("projects.pr.ready", { number }), refusal: false };
    });
  }

  /** Sends exactly the pull request and commit the card named. */
  async function mergePr(card: PrConfirm & { kind: "merge" }): Promise<void> {
    const body = prBody(card.headOid);
    if (prActions === undefined || row.worktreeId === null || !canPr || body === null) return;
    const worktreeId = row.worktreeId;
    setConfirm(null);
    await runPr(async () => {
      const merged = await prActions.merge(worktreeId, {
        ...body,
        number: card.number,
        base: card.base,
      });
      if (merged.outcome === "queued") {
        return { text: tf("projects.pr.queued", { number: merged.number }), refusal: false };
      }
      const { cleanup } = merged;
      const sentence = await finishCard(merged.number);
      if (cleanup?.action === "remove") {
        // This page is gone once the app handles it: the sentence goes to where the owner stays.
        // A user who already left for another page stays where they are.
        if (mounted.current) {
          if (sentence === "") onFinished?.(cleanup);
          else onFinished?.(cleanup, sentence);
        }
        return {
          text: `${tf("projects.pr.merged_cleaned", { number: merged.number })}${sentence === "" ? "" : ` ${sentence}`}`,
          refusal: false,
        };
      }
      const reason = cleanup === null ? t("projects.why.merged") : keptReasonText(cleanup);
      return {
        text: `${tf("projects.pr.merged_kept", { number: merged.number, reason })}${sentence === "" ? "" : ` ${sentence}`}`,
        refusal: false,
      };
    });
  }

  /** A card copy's merge finishes its card: the sentence to show, or "" for a worktree that is no
   * card's or a card that was not in review. A write that fails or says no leaves the owner's cue. */
  async function finishCard(number: number): Promise<string> {
    if (!cardCopy || row.card === null || row.worktreeId === null || onCardMerged === undefined)
      return "";
    let done: boolean | null;
    try {
      done = await onCardMerged(row.card, number, row.worktreeId);
    } catch {
      done = false;
    }
    if (done === null) return "";
    return t(done ? "projects.pr.card_done" : "projects.pr.card_not_done");
  }

  /** Puts the draft in a chat's message box and says so. Nothing is sent. */
  async function place(target: PullChatTarget, text: string): Promise<void> {
    setChoosing(null);
    if (pulls === undefined) return;
    let code: string | null;
    try {
      code = await pulls.onSendToChat(target, text);
    } catch {
      code = "unavailable";
    }
    setOutcome(
      code === null
        ? { text: t("pulls.sent"), refusal: false }
        : { text: sendRefusal(code), refusal: true },
    );
  }

  /** Send failures and Send review: read GitHub again, build the draft, and put it in a chat. */
  async function sendDraft(kind: "send_failures" | "send_review", number: number): Promise<void> {
    if (pulls === undefined || row.worktreeId === null || running || busy !== null) return;
    const worktreeId = row.worktreeId;
    const controller = new AbortController();
    sendCall.current = controller;
    setBusy("pr");
    setOutcome(null);
    try {
      let read: PullJson | null;
      let text: string | null = null;
      if (kind === "send_failures") {
        read = (await pulls.api.status(row.workspaceId, worktreeId, controller.signal)).pull;
        text = read === null ? null : failuresDraft(read);
      } else {
        const answer = await pulls.api.comments(row.workspaceId, worktreeId, controller.signal);
        read = answer.pull;
        text = read === null ? null : pullDraft(read, answer);
      }
      if (controller.signal.aborted) return;
      if (read === null || read.number !== number) {
        setOutcome({ text: t("projects.refusal.pr_changed"), refusal: true });
      } else if (text === null) {
        setOutcome({ text: t("pulls.nothing"), refusal: false });
      } else if (!draftFits(text)) {
        setOutcome({ text: t("pulls.too_long"), refusal: true });
      } else {
        const here = pulls.chatsIn(worktreeId);
        const only = here.length === 1 ? here[0] : undefined;
        if (here.length > 1) setChoosing({ chats: here, text });
        else
          await place(
            only
              ? { session_id: only.session_id }
              : { workspace_id: row.workspaceId, worktree_id: worktreeId },
            text,
          );
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      setOutcome({
        text: pullRefusal(error instanceof PullsApiError ? error.code : "unavailable"),
        refusal: true,
      });
    }
    setBusy(null);
  }

  /** The compare page on GitHub, for a machine whose `gh` cannot open the pull request. */
  async function openCompare(compareUrl: string, push: boolean): Promise<void> {
    if (!push) {
      review.onOpenUrl(compareUrl);
      return;
    }
    const result = await runGit("push", git.facts?.ahead ?? 0);
    if (result?.ok && result.push?.outcome === "pushed") review.onOpenUrl(compareUrl);
  }

  /** Whether the main button has anything to run with what the app gave the page. */
  function offered(a: PrimaryAction): boolean {
    switch (a.kind) {
      case "publish":
      case "open_draft":
        return a.via === "page" || prActions !== undefined;
      case "mark_ready":
      case "merge":
        return prActions !== undefined;
      case "send_failures":
      case "send_review":
        return pulls !== undefined;
      case "remove_worktree":
        return onRemove !== undefined;
      case "open_card":
        return onOpenCard !== undefined && row.card !== null;
      default:
        return true;
    }
  }

  /** Whether it can run now: nothing else is running, no chat's turn runs, and the page has the
   * facts the server needs. */
  function enabled(a: PrimaryAction): boolean {
    if (GIT_KINDS.includes(a.kind)) return canGit;
    switch (a.kind) {
      case "publish":
        return canGit && (a.via === "page" || canPr);
      case "open_draft":
        return a.via === "page" ? !running : canPr && localHead !== null;
      case "mark_ready":
        return canPr && localHead !== null;
      case "merge":
        return canPr;
      case "send_failures":
      case "send_review":
      case "remove_worktree":
        return !running && !row.bot;
      default:
        return true;
    }
  }

  /** The base the card names: the pull request's own base branch name, not the remote's. */
  const prBase = (name: string): string =>
    git.base !== null && git.base.name === name ? baseBranch(git.base) : name;

  async function finish(): Promise<void> {
    if (busy !== null || row.worktreeId === null || api.done === undefined) return;
    setBusy("done");
    setOutcome(null);
    try {
      const decision = await api.done(row.worktreeId);
      if (decision.action === "keep") {
        setOutcome({ text: keptWords(decision), refusal: true });
      } else {
        setOutcome({
          text: t(
            decision.action === "remove" ? "projects.done.removed" : "projects.done.archived",
          ),
          refusal: false,
        });
        if (mounted.current) onFinished?.(decision);
      }
    } catch (error) {
      setOutcome({ text: doneRefusalText(error), refusal: true });
      // No answer: it may be gone by now, and then the view shows its project instead.
      if (!(error instanceof RootsApiError)) void refreshRoots(api).catch(() => {});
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
      // A folder that is gone has nothing to delete; Clean up asks first.
      case "remove_from_list":
        void finish();
        break;
      case "clean_up":
        setCleaning(true);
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
      case "publish":
      case "open_draft":
        if (action.via === "page") {
          void openCompare(action.compareUrl, action.kind === "publish");
        } else {
          setConfirm({
            kind: action.kind,
            branch: action.branch,
            base: prBase(action.base),
            title: action.title,
          });
        }
        break;
      case "mark_ready":
        void markReady(action.number);
        break;
      case "merge":
        setConfirm({
          kind: "merge",
          number: action.number,
          headOid: action.headOid,
          title: pull?.title ?? "",
          base: pull?.base ?? (git.base === null ? "" : baseBranch(git.base)),
        });
        break;
      case "send_failures":
      case "send_review":
        void sendDraft(action.kind, action.number);
        break;
      case "remove_worktree":
        onRemove?.();
        break;
      case "open_card":
        if (row.card !== null) onOpenCard?.(row.card);
        break;
      case "commit":
      case "integrate":
        selectTab("changes");
        break;
      case "none":
      case "waiting_checks":
      case "waiting_review":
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
        {why !== null ? <p>{why}</p> : null}
        {waiting ? <span className="worktree-wait">{label}</span> : null}
        {label !== "" && !waiting && offered(action) ? (
          <button
            type="button"
            className="btn go sm"
            disabled={busy !== null || !enabled(action)}
            title={busy !== null || !enabled(action) ? offReason() : undefined}
            onClick={press}
          >
            {busy === "done"
              ? t("projects.done.working")
              : busy !== null
                ? t("projects.sync.working")
                : label}
          </button>
        ) : null}
        {action.kind === "publish" || action.kind === "open_draft" ? (
          action.via === "page" && action.reason === "gh_missing" ? (
            <button
              type="button"
              className="btn txt sm"
              onClick={() => review.onOpenUrl(GH_INSTALL_URL)}
            >
              {t("projects.action.install_gh")}
            </button>
          ) : null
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
      {choosing !== null ? (
        <fieldset className="worktree-choose">
          <legend>{t("pulls.choose")}</legend>
          {choosing.chats.map((chat) => (
            <button
              key={chat.session_id}
              type="button"
              className="btn alt sm"
              onClick={() => void place({ session_id: chat.session_id }, choosing.text)}
            >
              {chat.title}
            </button>
          ))}
          <button type="button" className="btn txt sm" onClick={() => setChoosing(null)}>
            {t("pulls.cancel")}
          </button>
        </fieldset>
      ) : null}
      <WorktreeFacts branch={row.branch} git={git} onRefresh={() => setRefresh((n) => n + 1)} />
      {confirm !== null && !running ? (
        <ConfirmDialog
          label={confirmLabel(confirm)}
          body={confirmBody(confirm)}
          confirmLabel={confirmLabel(confirm)}
          onConfirm={() =>
            void (confirm.kind === "merge" ? mergePr(confirm) : createDraft(confirm))
          }
          onCancel={() => setConfirm(null)}
        />
      ) : null}
      {cleaning ? (
        <ConfirmDialog
          label={tf("projects.cleanup.title", { name: row.name })}
          body={cleanUpBody(row.merge, row.branch ?? "")}
          confirmLabel={t("projects.cleanup.confirm")}
          destructive
          irreversible
          onConfirm={() => {
            setCleaning(false);
            void finish();
          }}
          onCancel={() => setCleaning(false)}
        />
      ) : null}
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
                  title={
                    !canGit
                      ? offReason()
                      : operation !== null
                        ? t("projects.refusal.in_progress")
                        : undefined
                  }
                  onSelect={() => void runGit("update")}
                >
                  {t("projects.more.update_from_base")}
                </Dropdown.Item>
              ) : null}
              {sync !== undefined && !row.bot && operation === "merge" ? (
                <Dropdown.Item
                  className="mi"
                  disabled={!canGit}
                  title={canGit ? undefined : offReason()}
                  onSelect={() => setAborting(true)}
                >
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
          <div role="tablist" className="worktree-tabs" aria-label={t("projects.tab.list")}>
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
            <fieldset
              className="worktree-git"
              disabled={running}
              title={running ? t("projects.git_waits") : undefined}
            >
              <Review
                api={review.api}
                folder={folder}
                initialWorktree={row.worktreeId}
                shown={tab === "changes"}
                reloadKey={gitRuns}
                paused={running}
                // Review reads itself again, so only the facts around it are asked for.
                onChanged={() => {
                  setRefresh((n) => n + 1);
                  onGitChanged?.(row.workspaceId);
                }}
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
