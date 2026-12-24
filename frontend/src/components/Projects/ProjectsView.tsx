/** The Projects view: the tree of every project and worktree with the page the user
 * chose beside it, or in its place below 800 px ("← Projects" brings the tree back). The pages
 * come from the app as render props, so this file imports none of them. The view starts the
 * store's reads while it is mounted and stops them when it goes. */
import {
  type ReactElement,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { RootsApiError, WorktreeJson } from "../../clients/code/rootsApi";
import { t } from "../../i18n/t";
import type { PrimaryAction } from "../../state/primaryAction";
import {
  type ChatActivity,
  type CreateTarget,
  type NewWorktreeForm,
  type ProjectsStore,
  projectRows,
  projectsSummary,
} from "../../state/projects";
import { useRoots } from "../../state/sessionRoots";
import { useLayoutMode } from "../Shell/useLayoutMode";
import { NewWorktreeDialog, type NewWorktreeStart } from "./NewWorktreeDialog";
import { type ProjectActionTarget, type ProjectsSelection, ProjectTree } from "./ProjectTree";
import "./Projects.css";

export type { ProjectActionTarget, ProjectsSelection } from "./ProjectTree";

/** What a page may ask of the view that shows it. */
export interface ProjectsPageTools {
  /** Opens New worktree, with the project and, when given, a name and a first message filled in. */
  openNewWorktree(start?: NewWorktreeStart): void;
  select(selection: ProjectsSelection): void;
  /** Closes the page: back to the tree. */
  close(): void;
  /** Sends a failed creation's form again; the chat opens once it is made, as for the tree's Retry.
   * `useLast` creates from the last fetched base after an offline fetch. */
  retry(pendingId: string, options?: { useLast?: boolean }): void;
  /** A pull request of the project was changed from the window: read its pull requests again. */
  prChanged?(workspaceId: string): void;
  /** The work home's storage changed (a cleanup, a reclaim): read it again. */
  storageChanged?(): void;
}

export interface ProjectsViewProps {
  store: ProjectsStore;
  /** Every folder the window knows; the view keeps the code folders. */
  folders: readonly WorkspaceJson[];
  /** What each chat is doing, by session id; a chat missing here counts as idle. */
  activity: ReadonlyMap<string, ChatActivity>;
  /** The window's active workspace, for `projectRows`' tie of a chat to the tree it made; absent
   * reads as null. */
  activeWorkspaceId?: string | null;
  /** The page in front, held by the app so a chip elsewhere can open one. */
  selection: ProjectsSelection | null;
  onSelect: (selection: ProjectsSelection | null) => void;
  renderProject: (workspaceId: string, tools: ProjectsPageTools) => ReactNode;
  renderWorktree: (worktreeId: string, tools: ProjectsPageTools) => ReactNode;
  /** The storage page the header's Storage button opens in the page pane; without it the button
   * is not shown. `tools.close` closes it. */
  renderStorage?: (tools: ProjectsPageTools) => ReactNode;
  /** A main button the view does not answer itself (everything but a failed creation's Retry). */
  onAction: (action: PrimaryAction, target: ProjectActionTarget) => void;
  onAddProject: () => void;
  /** A worktree made from New worktree, called only while the user is still on the page they
   * started from. `firstMessage` is the unsent draft for the chat the app opens. */
  onCreated: (worktree: WorktreeJson, firstMessage: string | undefined) => void;
  /** Also in's start: `record` makes the trees and the chat's root under a fresh session id, then
   * the chat opens with `draft` unsent. Answers the refusal, or null once started. Without it New
   * worktree has no Also in. */
  startSession?: (
    record: (sessionId: string) => Promise<void>,
    draft: string | undefined,
  ) => Promise<RootsApiError | null>;
}

const selectionKey = (selection: ProjectsSelection | null): string =>
  selection === null
    ? ""
    : selection.kind === "worktree"
      ? `worktree:${selection.worktreeId}`
      : `project:${selection.workspaceId}`;

const isCode = (folder: WorkspaceJson): boolean => folder.kind === "code";
const isUsable = (folder: WorkspaceJson): boolean =>
  isCode(folder) && folder.policy === "ordinary" && folder.root_available;

export function ProjectsView({
  store,
  folders,
  activity,
  activeWorkspaceId = null,
  selection,
  onSelect,
  renderProject,
  renderWorktree,
  renderStorage,
  onAction,
  onAddProject,
  onCreated,
  startSession,
}: ProjectsViewProps): ReactElement {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const roots = useRoots();
  const narrow = !useLayoutMode().leftDocked;
  const [dialog, setDialog] = useState<NewWorktreeStart | null>(null);
  // Why a Create made nothing: the project it named can no longer take a worktree.
  const [notice, setNotice] = useState("");
  // View state: the storage page, which a page chosen from the tree or elsewhere replaces.
  const [storageOpen, setStorageOpen] = useState(false);

  // Merged work is read for the projects a worktree can be cleaned up in, on open and on Refresh.
  const planIds = useMemo(
    () => folders.filter(isUsable).map((folder) => folder.workspace_id),
    [folders],
  );
  const planKey = planIds.join(",");
  const planRef = useRef(planIds);
  planRef.current = planIds;
  useEffect(() => {
    store.start(planRef.current);
    return () => store.stop();
  }, [store]);
  // Coming back to the window reads the projects' git health again (the store keeps its own gap).
  useEffect(() => {
    const onFocus = () => store.nudge(planRef.current);
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, [store]);
  const startedKey = useRef(planKey);
  useEffect(() => {
    if (startedKey.current === planKey) return;
    startedKey.current = planKey;
    store.refresh(planRef.current);
  }, [planKey, store]);

  const groups = useMemo(
    () =>
      projectRows({
        folders,
        roots,
        activity,
        pending: snapshot.pending,
        decisions: snapshot.decisions,
        ...(snapshot.health ? { health: snapshot.health } : {}),
        ...(snapshot.pulls ? { pulls: snapshot.pulls } : {}),
        activeWorkspaceId,
      }),
    [
      folders,
      roots,
      activity,
      activeWorkspaceId,
      snapshot.pending,
      snapshot.decisions,
      snapshot.health,
      snapshot.pulls,
    ],
  );
  const summary = useMemo(() => projectsSummary(groups), [groups]);

  // A project takes a worktree when it is trusted, present, and names its folder's identity.
  const creatable = useMemo(
    () =>
      folders
        .filter((folder) => isUsable(folder) && folder.root_physical_id !== undefined)
        .map((folder) => {
          const group = groups.find((entry) => entry.workspaceId === folder.workspace_id);
          return {
            workspaceId: folder.workspace_id,
            name: folder.name,
            base: group?.base ?? null,
            baseRemote: group?.baseRemote ?? null,
          };
        }),
    [folders, groups],
  );

  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const here = useRef(selectionKey(selection));
  here.current = selectionKey(selection);
  const key = selectionKey(selection);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a changed page closes the storage page
  useEffect(() => setStorageOpen(false), [key]);
  const showStorage = storageOpen && renderStorage !== undefined;
  function choose(next: ProjectsSelection | null): void {
    setStorageOpen(false);
    onSelect(next);
  }

  function targetOf(workspaceId: string): CreateTarget | null {
    const folder = folders.find((row) => row.workspace_id === workspaceId);
    if (!folder?.root_physical_id) return null;
    return {
      workspaceId,
      policyRevision: folder.policy_revision,
      rootPhysicalId: folder.root_physical_id,
    };
  }

  /** The chat opens only for a user who is still where they started. */
  function finish(
    started: string,
    made: WorktreeJson | null,
    firstMessage: string | undefined,
  ): void {
    if (made && mounted.current && here.current === started) onCreated(made, firstMessage);
  }

  function create(workspaceId: string, form: NewWorktreeForm): void {
    const target = targetOf(workspaceId);
    if (!target) {
      setNotice(t("projects.new.project_removed"));
      return;
    }
    setNotice("");
    const started = here.current;
    void store.create(target, form).then((made) => finish(started, made, form.firstMessage));
  }

  /** Also in: the same name in every chosen project, one chat in the first project's tree. */
  function createAcross(workspaceIds: readonly string[], form: NewWorktreeForm): void {
    if (!startSession) return;
    const targets = workspaceIds
      .map(targetOf)
      .filter((target): target is CreateTarget => target !== null);
    if (targets.length !== workspaceIds.length) {
      setNotice(t("projects.new.project_removed"));
      return;
    }
    setNotice("");
    void store.createAcross(targets, form, (record) => startSession(record, form.firstMessage));
  }

  function retry(pendingId: string, options?: { useLast?: boolean }): void {
    const form = snapshot.pending.find((entry) => entry.id === pendingId)?.form;
    const started = here.current;
    void store.retry(pendingId, options).then((made) => finish(started, made, form?.firstMessage));
  }

  /** A failed creation's Retry comes back here, from the tree's button and from its summary. */
  function act(action: PrimaryAction, target: ProjectActionTarget): void {
    if (action.kind === "retry" && target.row?.pendingId) retry(target.row.pendingId);
    else onAction(action, target);
  }

  const tools: ProjectsPageTools = {
    openNewWorktree: (start) => setDialog(start ?? {}),
    select: onSelect,
    close: () => onSelect(null),
    retry,
    prChanged: store.prChanged,
    storageChanged: () => store.storageChanged(),
  };
  const page = showStorage
    ? renderStorage({ ...tools, close: () => setStorageOpen(false) })
    : selection === null
      ? null
      : selection.kind === "project"
        ? renderProject(selection.workspaceId, tools)
        : renderWorktree(selection.worktreeId, tools);

  return (
    <section className="projects-view" data-page={selection || showStorage ? "open" : "none"}>
      {narrow && (selection || showStorage) ? null : (
        <div className="projects-tree-pane">
          <header className="page-head">
            <h1 className="page-title">{t("projects.title")}</h1>
            <div className="page-actions">
              {renderStorage ? (
                <button
                  type="button"
                  className="btn alt sm"
                  aria-pressed={showStorage}
                  onClick={() => {
                    setStorageOpen(true);
                    // The panel shows the last read, which may be old: ask for a fresh one.
                    store.storageChanged();
                  }}
                >
                  {t("projects.header.storage")}
                </button>
              ) : null}
              <button type="button" className="btn alt sm" onClick={onAddProject}>
                {t("projects.add")}
              </button>
              <button
                type="button"
                className="btn go sm"
                disabled={creatable.length === 0}
                onClick={() => setDialog(selection ? { workspaceId: selection.workspaceId } : {})}
              >
                {t("projects.new_worktree")}
              </button>
            </div>
          </header>
          {notice !== "" ? (
            <p role="alert" className="projects-note">
              {notice}
            </p>
          ) : null}
          <ProjectTree
            groups={groups}
            summary={summary}
            loaded={roots.loaded}
            failed={snapshot.status === "error"}
            selection={selection}
            onSelect={choose}
            onAction={act}
            onRetry={retry}
            onDismiss={store.dismiss}
            onRefresh={() => store.refresh(planIds)}
            onNewWorktree={(workspaceId) => setDialog({ workspaceId })}
            onAddProject={onAddProject}
          />
        </div>
      )}
      {selection || showStorage ? (
        <div className="projects-page-pane">
          {narrow ? (
            <button type="button" className="btn txt sm projects-back" onClick={() => choose(null)}>
              {t("projects.back")}
            </button>
          ) : null}
          {page}
        </div>
      ) : null}
      {dialog ? (
        <NewWorktreeDialog
          projects={creatable}
          start={dialog}
          onCreate={create}
          onCreateAcross={startSession ? createAcross : undefined}
          onClose={() => setDialog(null)}
        />
      ) : null}
    </section>
  );
}
