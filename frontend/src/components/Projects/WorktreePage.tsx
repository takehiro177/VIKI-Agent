/** A worktree's page (design 1.4): its name and stage, why, the one main button, the git facts,
 * its chats, a ⋯ More menu, and the tabs Changes, Checks, Pull request and Previews.
 *
 * The page owns nothing the app owns: opening or starting a chat, trust, retry, a terminal, VS Code
 * and removal are callbacks. Git actions wait while a chat's turn runs here (Changes is switched
 * off, not hidden). Facts come from the worktree's own Review read (`useGitFacts`) and are read
 * again on Refresh, when a tab opens and when a running reply settles. */
import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { type ReactElement, useId, useState } from "react";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { ChecksApi } from "../../clients/code/checksApi";
import type { PreviewsApi } from "../../clients/code/previewsApi";
import type { ReviewApi } from "../../clients/code/reviewApi";
import { type DecisionJson, type RootsApi, RootsApiError } from "../../clients/code/rootsApi";
import { en } from "../../i18n";
import { t, tf } from "../../i18n/t";
import { primaryAction } from "../../state/primaryAction";
import { actionLabel, keptReasonText, type ProjectRow } from "../../state/projects";
import { useRoots } from "../../state/sessionRoots";
import { stage } from "../../state/stage";
import { Checks } from "../Workbench/Checks";
import { Previews } from "../Workbench/Previews";
import { PullRequest, type ReviewPulls } from "../Workbench/PullRequest";
import { Review } from "../Workbench/Review";
import { StageMark } from "./StageMark";
import { useGitFacts, WorktreeFacts, whyText } from "./WorktreeFacts";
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

type TabId = "changes" | "checks" | "pull_request" | "previews";

export interface WorktreePageProps {
  /** The worktree's row; a pending creation shows the header only. */
  row: ProjectRow;
  folder: WorkspaceJson;
  /** `done` answers Clean up and Remove from list. */
  api: RootsApi;
  review: { api: ReviewApi; onOpenUrl(url: string): void };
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
}

export function WorktreePage({
  row,
  folder,
  api,
  review,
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
}: WorktreePageProps): ReactElement {
  const ids = useId();
  const [tab, setTab] = useState<TabId>("changes");
  const [refresh, setRefresh] = useState(0);
  const [moreOpen, setMoreOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [outcome, setOutcome] = useState<{ text: string; refusal: boolean } | null>(null);
  const path = useRoots().worktrees.find((wt) => wt.worktree_id === row.worktreeId)?.path ?? null;

  const { facts } = row;
  const whole = row.kind === "worktree" && row.worktreeId !== null;
  const readable = whole && facts.phase === "made" && !facts.missing && facts.trusted;
  const running = facts.chats.runningId !== null;
  const git = useGitFacts(
    review.api,
    row.workspaceId,
    row.worktreeId ?? "",
    readable,
    `${refresh}:${running}`,
  );
  const withGit = { ...facts, git: git.facts };
  const shownStage = stage(withGit);
  const action = primaryAction(withGit);
  const label = actionLabel(action);
  const chatToOpen = facts.chats.runningId ?? facts.chats.waitingId ?? chats[0]?.id ?? null;

  async function finish(): Promise<void> {
    if (busy || row.worktreeId === null || api.done === undefined) return;
    setBusy(true);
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
    setBusy(false);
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
          <button type="button" className="btn go sm" disabled={busy} onClick={press}>
            {busy ? t("projects.done.working") : label}
          </button>
        ) : null}
      </div>
      {outcome !== null ? (
        <p role={outcome.refusal ? "alert" : "status"} className="worktree-outcome">
          {outcome.text}
        </p>
      ) : null}
      <WorktreeFacts branch={row.branch} git={git} onRefresh={() => setRefresh((n) => n + 1)} />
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
            {running ? (
              <p role="status" className="worktree-waits">
                {t("projects.git_waits")}
              </p>
            ) : null}
            <fieldset className="worktree-git" disabled={running}>
              <Review
                api={review.api}
                folder={folder}
                initialWorktree={row.worktreeId}
                shown={tab === "changes"}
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
