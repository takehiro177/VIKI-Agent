/** A project's page: its header (name, trust, whether vault chats share it, folder, main
 * checkout), then four tabs: Worktrees (the table), Files (the folder's tree and quick open),
 * Issues (each one starts a New worktree) and Settings (the `settings` section the app passes).
 * The app owns every action; this page only asks. */
import { type ReactElement, type ReactNode, useId, useState } from "react";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { CodeApi } from "../../clients/code/codeApi";
import type { IssuesApi } from "../../clients/code/issuesApi";
import type { OutsideApi } from "../../clients/code/outsideApi";
import type { RootsApi } from "../../clients/code/rootsApi";
import type { StorageJson } from "../../clients/code/storageApi";
import { t, tf } from "../../i18n/t";
import type { ProjectGroup, ProjectRow } from "../../state/projects";
import { type CodeOpenRequest, CodeSidebar, codeFolderKey } from "../Workbench/CodeSidebar";
import { Issues } from "../Workbench/Issues";
import { QuickOpen } from "../Workbench/QuickOpen";
import type { ProjectsPageTools } from "./ProjectsView";
import { WorktreeTable } from "./WorktreeTable";
import "./WorktreePage.css";

export type ProjectTabId = "worktrees" | "files" | "issues" | "settings";
const TABS: readonly { id: ProjectTabId; word: string }[] = [
  { id: "worktrees", word: t("projects.page.worktrees") },
  { id: "files", word: t("projects.page.files") },
  { id: "issues", word: t("projects.page.issues") },
  { id: "settings", word: t("projects.page.settings") },
];

export interface ProjectPageProps {
  /** The project's folder. */
  folder: WorkspaceJson;
  group: ProjectGroup;
  tools: ProjectsPageTools;
  rootsApi: RootsApi;
  codeApi: CodeApi;
  /** A project's GitHub issues; without it there is no Issues tab. */
  issuesApi?: IssuesApi;
  /** The list of trees Git holds outside VIKI Agent; shown in the table only when given. */
  outsideApi?: OutsideApi;
  /** The branch the main checkout is on, when known. */
  mainBranch?: string | null;
  /** The file open in the app's viewer, if it belongs to this folder. */
  selected: CodeOpenRequest | null;
  /** Opens a file (or closes the viewer on null). */
  onOpenFile(request: CodeOpenRequest | null): void;
  onOpenUrl(url: string): void;
  /** Starts a chat in a worktree; answers a refusal code, or null once it started. */
  onStartSession(root: {
    workspace_id: string;
    worktree_id: string | null;
  }): Promise<string | null>;
  onOpenChat(row: ProjectRow): void;
  /** The Trust button of the worktree table. */
  onOpenTrust(workspaceId: string): void;
  /** The Settings tab's content (a `ProjectSettings`). */
  settings: ReactNode;
  /** Vault chats also work in this project (Share with vault chats is on): a header chip says so. */
  shared?: boolean;
  /** The tab the page opens on; the page keeps its own choice afterwards, so remount it (a `key`)
   * to land on a tab again. Worktrees when absent or when the page does not offer it. */
  initialTab?: ProjectTabId;
  onRetry(pendingId: string): void;
  onDismiss(pendingId: string): void;
  onRaiseLimit?: () => void;
  /** The work home's storage read, for the table's Size column. */
  storage?: StorageJson | null;
  /** A card copy row's Open card, for the table. */
  onOpenCard?(card: { vault_id: string; ref: string }): void;
}

export function ProjectPage({
  folder,
  group,
  tools,
  rootsApi,
  codeApi,
  issuesApi,
  outsideApi,
  mainBranch,
  selected,
  onOpenFile,
  onOpenUrl,
  onStartSession,
  onOpenChat,
  onOpenTrust,
  settings,
  shared = false,
  initialTab,
  onRetry,
  onDismiss,
  onRaiseLimit,
  storage,
  onOpenCard,
}: ProjectPageProps): ReactElement {
  const ids = useId();
  const workspaceId = folder.workspace_id;
  const trusted = folder.policy === "ordinary";
  const tabs = issuesApi ? TABS : TABS.filter((entry) => entry.id !== "issues");
  const [tab, setTab] = useState<ProjectTabId>(
    tabs.some((entry) => entry.id === initialTab) ? (initialTab ?? "worktrees") : "worktrees",
  );

  /** An issue's start: New worktree named for it, with its text as the unsent first message. */
  async function startFromIssue(
    _root: unknown,
    draft: string,
    number: number,
  ): Promise<string | null> {
    tools.openNewWorktree({ workspaceId, name: `issue-${number}`, firstMessage: draft });
    return null;
  }

  const panel = (id: ProjectTabId) => `${ids}-panel-${id}`;
  const button = (id: ProjectTabId) => `${ids}-tab-${id}`;

  return (
    <section className="worktree-page" aria-label={folder.name}>
      <button type="button" className="btn txt sm worktree-back" onClick={tools.close}>
        {t("projects.back")}
      </button>
      <header className="worktree-head">
        <h2>{folder.name}</h2>
        <span className="chip">
          {trusted ? t("projects.page.trusted") : t("projects.not_trusted")}
        </span>
        {shared ? <span className="chip">{t("projects.page.shared")}</span> : null}
        <button
          type="button"
          className="btn go sm"
          onClick={() => tools.openNewWorktree({ workspaceId })}
        >
          {t("projects.new_worktree")}
        </button>
      </header>
      <div className="worktree-facts">
        <span>{folder.root}</span>
        {mainBranch ? (
          <span>{tf("projects.page.main_checkout_on", { branch: mainBranch })}</span>
        ) : null}
      </div>
      <div role="tablist" className="worktree-tabs">
        {tabs.map(({ id, word }) => (
          <button
            key={id}
            id={button(id)}
            type="button"
            role="tab"
            className="btn txt sm"
            aria-selected={tab === id}
            aria-controls={panel(id)}
            onClick={() => setTab(id)}
          >
            {word}
          </button>
        ))}
      </div>
      <div role="tabpanel" id={panel(tab)} aria-labelledby={button(tab)}>
        {tab === "worktrees" && (
          <WorktreeTable
            api={rootsApi}
            folder={folder}
            group={group}
            onOpenWorktree={(worktreeId) =>
              tools.select({ kind: "worktree", workspaceId, worktreeId })
            }
            onStartSession={onStartSession}
            onOpenChat={onOpenChat}
            onTrust={() => onOpenTrust(workspaceId)}
            onRetry={onRetry}
            onDismiss={onDismiss}
            {...(onRaiseLimit ? { onRaiseLimit } : {})}
            {...(outsideApi ? { outsideApi } : {})}
            storage={storage ?? null}
            {...(onOpenCard ? { onOpenCard } : {})}
          />
        )}
        {tab === "files" && (
          <>
            <QuickOpen
              api={codeApi}
              workspaceId={workspaceId}
              enabled={trusted && folder.root_available}
              onSelectFile={(path) =>
                onOpenFile({
                  api: codeApi,
                  folder,
                  folderKey: codeFolderKey(folder),
                  path,
                  withDiff: false,
                })
              }
            />
            <CodeSidebar
              api={codeApi}
              folders={[folder]}
              activeId={workspaceId}
              selected={selected}
              onOpen={onOpenFile}
              onOpenProjects={tools.close}
            />
          </>
        )}
        {tab === "issues" && issuesApi && (
          <Issues
            api={issuesApi}
            folder={folder}
            onOpenUrl={onOpenUrl}
            onStartSession={startFromIssue}
          />
        )}
        {tab === "settings" && settings}
      </div>
    </section>
  );
}
