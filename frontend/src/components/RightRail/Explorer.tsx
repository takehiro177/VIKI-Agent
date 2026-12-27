/**
 * The right rail's Explorer: one switch over four views (this chat's folder, the project, the vault,
 * a Bot), Find, Changed only and the rows. App renders it on every streamed token and keeps it
 * mounted while the Files tab is hidden, so everything below is memoised on its real inputs: the
 * view bodies and the row list are `memo` components, App's callbacks reach them through one ref,
 * and `flattenRows` runs only when a tree, a mark, a folder or the filter really changed.
 */

import {
  type CSSProperties,
  memo,
  type ReactElement,
  useCallback,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import type { CodeApi } from "../../clients/code/codeApi";
import type { NativeAssetsApi } from "../../clients/profiles/nativeAssetsApi";
import { formatCount, t, tf, tn } from "../../i18n/t";
import { dirtyRefs, useCodeBuffers } from "../../state/codeBuffers";
import { useExplorerReads } from "../../state/explorerReads";
import {
  type ChatMarks,
  changedPaths,
  dirsFromPaths,
  type ExplorerRow,
  filteredTree,
  findPaths,
  flattenRows,
  type GitLetter,
  letterOf,
  listedIn,
  pathKey,
  untrackedFolders,
} from "../../state/explorerTree";
import type { ExplorerChoice, ExplorerView, ExplorerViewState } from "../../state/explorerViews";
import { NOTE_PATH } from "../../state/sources";
import type { VaultApi } from "../../state/vaultApi";
import type { VaultChangeState } from "../../state/vaultRows";
import { changedWords } from "../Projects/WorktreeFacts";
import {
  type BotMemoryInput,
  changedAmong,
  useBotSource,
  useCodeFind,
  useCodeSource,
  useVaultSource,
} from "./explorerSources";
import "./WorkRows.css";
import "./Explorer.css";

/** What App opens: a file of a workspace, and whether it should come with its git diff. */
export interface ExplorerTarget {
  workspaceId: string;
  ref: string;
  diff: boolean;
}
export type OpenIntent = "preview" | "keep";

/** A worktree or a Bot's held worktree: its row opens the worktree's page. */
export interface WorktreeLine {
  workspaceId: string;
  worktreeId: string;
  name: string;
  note: string;
  here: boolean;
}

export interface CodeViewData {
  workspaceId: string;
  name: string;
  trusted: boolean;
  /** Protected, so its user can't trust it. */
  guarded?: boolean;
  /** The registered folder is where it was registered. */
  available: boolean;
  /** Only where the view's root is the chat's own root; otherwise null. */
  marks: ChatMarks | null;
}
export interface ChatViewData extends CodeViewData {
  /** The chat works in a worktree, whose files no route serves. */
  worktree: { workspaceId: string; worktreeId: string; name: string } | null;
}
export interface ProjectViewData extends CodeViewData {
  main: { branch: string | null; changes: number; truncated: boolean } | null;
  worktrees: readonly WorktreeLine[];
}
export interface VaultViewData {
  workspaceId: string;
  name: string;
  api: Pick<VaultApi, "entries">;
  letters: ReadonlyMap<string, GitLetter>;
  /** Whether `letters` is all there is to know. */
  changes: VaultChangeState;
  marks: ChatMarks | null;
}
export interface BotViewData {
  name: string;
  memory: BotMemoryInput | null;
  skills: NativeAssetsApi | null;
  letters: ReadonlyMap<string, GitLetter>;
  changes: VaultChangeState;
  marks: ChatMarks | null;
  worktrees: readonly WorktreeLine[];
}

export interface ExplorerProps {
  /** The Files tab is in front of a visible sidebar: nothing is read otherwise. */
  shown: boolean;
  /** App's refresh cue for the chat in front (`replyLanded`). */
  cue: string;
  views: readonly ExplorerViewState[];
  choice: ExplorerChoice;
  onChoice: (patch: Partial<ExplorerChoice>) => void;
  chat: ChatViewData | null;
  project: ProjectViewData | null;
  vault: VaultViewData | null;
  bot: BotViewData | null;
  codeApi: CodeApi;
  /** The file open in front, to mark its row. */
  current: { workspaceId: string; ref: string } | null;
  /** The opener tells preview from keep. */
  hint: boolean;
  onOpen: (target: ExplorerTarget, intent: OpenIntent) => void;
  onOpenWorktree: (workspaceId: string, worktreeId: string) => void;
  /** Only with Projects on: the code views draw "Open in Projects" when it is given. */
  onOpenProject?: (workspaceId: string) => void;
  onOpenSkills: () => void;
  /** A Bot's note kept in the app, not in the vault. */
  onOpenMemory: (ref: string) => void;
  onVaultRead: () => void;
}

/** Folders that are not paths (a section, the main checkout) start with this, so no file name matches. */
const SECTION = "\u0001";
const MAIN = `${SECTION}main`;
const MEMORY = `${SECTION}memory`;
const SKILLS = `${SECTION}skills`;
const WORKTREES = `${SECTION}worktrees`;
const NO_OPEN: ReadonlySet<string> = new Set();
/** `code_search.py` MAX_QUERY_CHARS. */
const FIND_MAX_CHARS = 200;
/** A vault may hold thousands of notes, and one letter matches most of them. */
const VAULT_FIND_ROWS = 200;

/** "gone" is a deleted note: it has a row, and nothing to open. */
type Kind = "dir" | "file" | "memory" | "worktree" | "skill" | "status" | "gone";
interface Line extends ExplorerRow {
  workspaceId: string;
  kind: Kind;
  note: string;
  /** A worktree's id, or what a status row's Retry re-reads. */
  id: string;
  text: string;
  retry: boolean;
  /** The branch a note leads with; a narrow rail drops it and keeps the count. */
  branch: string;
}

function line(part: Partial<Line> & Pick<Line, "key" | "kind" | "name">): Line {
  return {
    ref: part.key,
    depth: 0,
    dir: part.kind === "dir",
    open: null,
    letter: null,
    mine: false,
    read: false,
    status: null,
    workspaceId: "",
    note: "",
    id: "",
    text: "",
    retry: false,
    branch: "",
    ...part,
  };
}

function message(id: string, text: string, retryId: string | null = null, depth = 0): Line {
  return line({
    key: `\u0002${id}`,
    kind: "status",
    name: "",
    text,
    depth,
    ...(retryId === null ? {} : { retry: true, id: retryId }),
  });
}

const STATUS_TEXT = {
  loading: "explorer.loading",
  error: "explorer.failed",
  gone: "explorer.gone",
  links: "explorer.links_only",
  empty: "explorer.empty",
} as const;

/** What a failed Find says, and whether trying again can help. */
function findFailure(code: string, depth: number): Line {
  if (code === "invalid_query") return message("find", t("explorer.find_too_long"), null, depth);
  if (code === "too_large") return message("find", t("explorer.find_too_large"), null, depth);
  if (code === "not_repository" || code === "not_repository_root")
    return message("find", t("explorer.find_no_git"), null, depth);
  return message("find", t("explorer.find_failed"), "find", depth);
}

/** What Changed only cannot know of a vault's changes, or null when its list is all there is. */
function vaultChangesLine(state: VaultChangeState, depth = 0): Line | null {
  if (state === "unknown") return message("changes", t("explorer.failed"), "changes", depth);
  if (state === "loading") return message("changes", t("explorer.loading"), null, depth);
  if (state === "no_git") return message("changes", t("explorer.vault.no_git"), null, depth);
  if (state === "outside") return message("changes", t("explorer.vault.outside"), null, depth);
  if (state === "cut") return message("changes", t("explorer.vault.changes_cut"), null, depth);
  return null;
}

function fromRows(rows: readonly ExplorerRow[], workspaceId: string, file: Kind = "file"): Line[] {
  return rows.map((row) =>
    row.status
      ? line({
          ...row,
          kind: "status",
          workspaceId,
          text: t(STATUS_TEXT[row.status]),
          retry: row.status === "error",
        })
      : line({ ...row, kind: row.dir ? "dir" : file, workspaceId }),
  );
}

const LETTER_WORD: Record<
  GitLetter,
  | "work_tab.change.added"
  | "work_tab.change.modified"
  | "work_tab.change.deleted"
  | "work_tab.change.untracked"
  | "work_tab.change.conflicted"
  | "explorer.letter.renamed"
> = {
  A: "work_tab.change.added",
  M: "work_tab.change.modified",
  D: "work_tab.change.deleted",
  R: "explorer.letter.renamed",
  U: "work_tab.change.untracked",
  "!": "work_tab.change.conflicted",
};
const letterClass = (letter: GitLetter): string =>
  letter === "A" ? "is-added" : letter === "D" || letter === "!" ? "is-deleted" : "is-modified";

/** The words a screen reader gets for a row's visual marks, so the row's name stays its own name. */
function describe(row: Line): string {
  const parts: string[] = [];
  if (row.note) parts.push(row.branch ? `${row.branch} · ${row.note}` : row.note);
  if (row.mine) parts.push(t("explorer.mine"));
  if (row.read) parts.push(t("explorer.read"));
  if (row.letter) parts.push(t(LETTER_WORD[row.letter]));
  return parts.join(", ");
}

interface RowActions {
  activate(row: Line, intent: OpenIntent): void;
  retry(id: string): void;
}

const FOLDER = "M2 3h5l2 2h5v9H2z";
const FOLDER_OPEN = "M2 7V3h5l2 2h5v2 M2 7h13l-2 7H2z";
const FILE = "M3 2h6l4 4v8H3z M9 2v4h4";

function Glyph({ d }: { d: string }): ReactElement {
  return (
    <svg
      className="explorer-ico"
      width="13"
      height="13"
      viewBox="0 0 16 16"
      aria-hidden="true"
      focusable="false"
    >
      <path d={d} />
    </svg>
  );
}

const RowList = memo(function RowList({
  rows,
  currentWorkspace,
  currentRef,
  actions,
}: {
  rows: readonly Line[];
  currentWorkspace: string;
  currentRef: string;
  actions: RowActions;
}): ReactElement | null {
  const uid = useId();
  if (rows.length === 0) return null;
  return (
    <ul className="explorer-rows">
      {rows.map((row, index) => {
        const indent = { "--explorer-depth": Math.min(row.depth, 5) } as CSSProperties;
        if (row.kind === "status")
          return (
            <li key={row.key}>
              <div
                className="explorer-status"
                style={indent}
                role={row.retry ? "alert" : undefined}
              >
                <span className="explorer-status-text">{row.text}</span>
                {row.retry && (
                  <button
                    type="button"
                    className="explorer-link"
                    onClick={() => actions.retry(row.id)}
                  >
                    {t("common.button.retry")}
                  </button>
                )}
              </div>
            </li>
          );
        const words = describe(row);
        const descId = `${uid}-${index}`;
        const openable = row.kind === "file" || row.kind === "memory";
        // `open === null` is a folder drawn open by Find or Changed only.
        const glyph = row.dir ? (row.open !== false ? FOLDER_OPEN : FOLDER) : FILE;
        const content = (
          <>
            <Glyph d={row.kind === "worktree" ? FOLDER : glyph} />
            <span className="explorer-name">{row.name}</span>
            {row.note && (
              <span className="explorer-note">
                {row.branch && <span className="explorer-branch">{`${row.branch} · `}</span>}
                {row.note}
              </span>
            )}
            {row.mine && <span className="work-row-dot explorer-mark" aria-hidden="true" />}
            {row.read && <span className="explorer-read explorer-mark" aria-hidden="true" />}
            {row.letter && (
              <span
                className={`work-row-letter explorer-letter ${letterClass(row.letter)}`}
                aria-hidden="true"
              >
                {row.letter}
              </span>
            )}
          </>
        );
        // A folder drawn open by Find or Changed only is not a toggle: it is a heading of its files.
        if (row.kind === "gone" || (row.dir && row.open === null))
          return (
            <li key={row.key}>
              <div className="explorer-row is-static" style={indent} title={row.name}>
                {content}
              </div>
              {words && <span className="sr-only">{words}</span>}
            </li>
          );
        return (
          <li key={row.key}>
            <button
              type="button"
              className="explorer-row"
              style={indent}
              title={row.name}
              aria-label={row.name}
              aria-describedby={words ? descId : undefined}
              aria-expanded={row.dir ? row.open === true : undefined}
              aria-current={
                openable && row.workspaceId === currentWorkspace && row.ref === currentRef
                  ? "true"
                  : undefined
              }
              onClick={(event) => {
                // The second click of a double click, which keeps the file.
                if (openable && event.detail > 1) return;
                actions.activate(row, "preview");
              }}
              onDoubleClick={openable ? () => actions.activate(row, "keep") : undefined}
              onKeyDown={
                openable
                  ? (event) => {
                      // Enter keeps the file; Space stays the button's click, a preview.
                      if (event.key !== "Enter") return;
                      event.preventDefault();
                      actions.activate(row, "keep");
                    }
                  : undefined
              }
            >
              {content}
            </button>
            {words && (
              <span id={descId} className="sr-only">
                {words}
              </span>
            )}
          </li>
        );
      })}
    </ul>
  );
});

/** What every view body gets; `stable` never changes identity, so a render of the shell moves nothing. */
interface Stable {
  toggle: (view: ExplorerView, ref: string) => void;
  open: ExplorerProps["onOpen"];
  openWorktree: ExplorerProps["onOpenWorktree"];
  openProject: (workspaceId: string) => void;
  openSkills: ExplorerProps["onOpenSkills"];
  openMemory: ExplorerProps["onOpenMemory"];
  vaultRead: ExplorerProps["onVaultRead"];
}
interface BodyBase {
  shown: boolean;
  readKey: number;
  open: ReadonlySet<string>;
  query: string;
  changedOnly: boolean;
  /** App hands over an opener only when Projects is on; without it the link is not drawn. */
  canOpenProject: boolean;
  currentWorkspace: string;
  currentRef: string;
  stable: Stable;
}

function useLatest<T>(value: T) {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

function worktreeLines(worktrees: readonly WorktreeLine[], depth: number): Line[] {
  return worktrees.map((wt) =>
    line({
      key: `\u0001wt:${wt.workspaceId}:${wt.worktreeId}`,
      kind: "worktree",
      name: wt.name,
      depth,
      workspaceId: wt.workspaceId,
      id: wt.worktreeId,
      note: wt.here ? [wt.note, t("explorer.here")].filter(Boolean).join(" · ") : wt.note,
    }),
  );
}

function mainNote(main: ProjectViewData["main"]): { branch: string; note: string } {
  if (!main || main.branch === null) return { branch: "", note: "" };
  return {
    branch: main.branch,
    note: changedWords(main.changes, main.truncated),
  };
}

const CodeBody = memo(function CodeBody({
  kind,
  data,
  worktree,
  project,
  codeApi,
  ...base
}: BodyBase & {
  kind: "chat" | "project";
  data: CodeViewData;
  worktree: ChatViewData["worktree"];
  project: ProjectViewData | null;
  codeApi: CodeApi;
}): ReactElement {
  const { shown, readKey, open, query, changedOnly, stable } = base;
  const uid = useId();
  const isProject = kind === "project";
  const workspaceId = data.workspaceId;
  // A project that is not trusted has no tree read (its page says why); a folder that is gone has none either.
  const blocked = !data.available || (isProject && !data.trusted);
  const folders = useMemo(() => [...open].filter((path) => !path.startsWith(SECTION)), [open]);
  const source = useCodeSource({
    api: codeApi,
    workspaceId,
    trusted: data.trusted,
    readKey: blocked ? 0 : readKey,
    open: folders,
  });
  const q = query.trim();
  const [findTry, setFindTry] = useState(0);
  const find = useCodeFind({
    api: codeApi,
    workspaceId,
    query,
    enabled: shown && data.trusted && !blocked,
    readKey,
    attempt: findTry,
  });
  const marks = worktree ? null : data.marks;
  // Subscribes this body to the buffer store; the list is read fresh, a body only re-renders for a real change.
  useCodeBuffers();
  const unsaved = dirtyRefs(workspaceId);

  const tree = useMemo((): Line[] => {
    if (blocked) return [];
    const depth = isProject ? 1 : 0;
    const { dirs, letters } = source;
    const changesFailed = source.changesError
      ? message("changes", t("explorer.failed"), "changes", depth)
      : null;
    // The files and new folders a filter left, then what the list cannot know: changes not read yet,
    // not readable or cut. "Nothing" is said only when nothing is missing.
    const filtered = (
      files: readonly string[],
      folders: readonly string[],
      none: string,
    ): Line[] => {
      const out = fromRows(
        flattenRows({
          ...filteredTree(files, folders, dirs, open),
          open: "all",
          depth,
          letters,
          marks,
        }),
        workspaceId,
      );
      if (changedOnly && changesFailed) out.push(changesFailed);
      else if (changedOnly && source.changesLoading)
        out.push(message("changes", t("explorer.loading"), null, depth));
      else if (files.length + folders.length === 0) out.push(message("none", none, null, depth));
      if (changedOnly && source.changesCut)
        out.push(message("changes-cut", t("explorer.changes_cut"), null, depth));
      if (changedOnly && [...source.truncated].some((ref) => letterOf(letters, `${ref}/`)))
        out.push(message("cut", t("explorer.truncated"), null, depth));
      return out;
    };
    if (q) {
      if (!data.trusted) return [message("find", t("explorer.find_untrusted"), null, depth)];
      if (find === null) return [message("find", t("explorer.loading"), null, depth)];
      if (find.error) return [findFailure(find.error, depth)];
      // The search route lists tracked files only: a new file is known by its letter or this chat's mark.
      const changed = changedAmong(dirs, letters, marks);
      const kept = new Set(changed.map(pathKey));
      const hits = changedOnly ? find.hits.filter((path) => kept.has(pathKey(path))) : find.hits;
      const found = new Set(hits.map(pathKey));
      const more = findPaths(changed, q).filter((path) => !found.has(pathKey(path)));
      const folders = untrackedFolders(dirs, letters, open);
      const rows = filtered([...hits, ...more], findPaths(folders, q), t("explorer.no_match"));
      if (folders.some((path) => !open.has(path.slice(0, -1))))
        rows.push(message("find-unopened", t("explorer.find_unopened"), null, depth));
      if (find.truncated) rows.push(message("find-cut", t("explorer.find_cut"), null, depth));
      return rows;
    }
    if (changedOnly && listedIn(dirs, ""))
      return filtered(
        changedAmong(dirs, letters, marks),
        untrackedFolders(dirs, letters, open),
        t("explorer.none_changed"),
      );
    const rows = fromRows(flattenRows({ dirs, open, depth, letters, marks }), workspaceId);
    if (source.truncated.size > 0) rows.push(message("cut", t("explorer.truncated"), null, depth));
    if (changesFailed) rows.push(changesFailed);
    return rows;
  }, [blocked, isProject, source, q, data.trusted, find, changedOnly, marks, open, workspaceId]);

  const rows = useMemo((): Line[] => {
    if (!isProject) {
      return !data.available ? [message("gone", t("explorer.gone"))] : tree;
    }
    const out: Line[] = [];
    if (!data.available) out.push(message("gone", t("projects.folder_gone")));
    else if (!data.trusted)
      out.push(
        message("trust", t(data.guarded ? "projects.why.protected" : "projects.why.untrusted")),
      );
    else {
      const filtered = q !== "" || changedOnly;
      const expanded = filtered || open.has(MAIN);
      out.push(
        line({
          key: MAIN,
          kind: "dir",
          name: t("explorer.project.main"),
          ...mainNote(project?.main ?? null),
          open: filtered ? null : expanded,
          workspaceId,
        }),
      );
      if (expanded) out.push(...tree);
    }
    // No worktree has a tree to filter, so Find and Changed only leave them out.
    if (q === "" && !changedOnly) out.push(...worktreeLines(project?.worktrees ?? [], 0));
    return out;
  }, [
    isProject,
    data.available,
    data.trusted,
    data.guarded,
    tree,
    q,
    changedOnly,
    open,
    project,
    workspaceId,
  ]);

  const live = useLatest({ open, source, workspaceId, stable, kind });
  const actions = useMemo<RowActions>(
    () => ({
      activate(row, intent) {
        const now = live.current;
        if (row.kind === "dir") {
          if (row.open === null) return;
          const was = now.open.has(row.ref);
          now.stable.toggle(now.kind, row.ref);
          if (!was && !row.ref.startsWith(SECTION)) now.source.expand(row.ref);
        } else if (row.kind === "file")
          now.stable.open(
            { workspaceId: row.workspaceId, ref: row.ref, diff: row.letter !== null },
            intent,
          );
        else if (row.kind === "worktree") now.stable.openWorktree(row.workspaceId, row.id);
      },
      retry(id) {
        if (id === "find") setFindTry((n) => n + 1);
        else live.current.source.retry();
      },
    }),
    [live],
  );

  return (
    <>
      {worktree && (
        <div className="explorer-worktree-line">
          <p className="explorer-line">
            {tf("explorer.worktree_chat", { worktree: worktree.name })}
          </p>
          <button
            type="button"
            className="explorer-link"
            onClick={() => stable.openWorktree(worktree.workspaceId, worktree.worktreeId)}
          >
            {t("explorer.open_worktree")}
          </button>
        </div>
      )}
      <RowList
        rows={rows}
        currentWorkspace={base.currentWorkspace}
        currentRef={base.currentRef}
        actions={actions}
      />
      {!isProject && data.available && !data.trusted && (
        <p className="explorer-line">{t("explorer.untrusted_chat")}</p>
      )}
      {unsaved.length > 0 && (
        // biome-ignore lint/a11y/useSemanticElements: a fieldset would bring its border and padding into the rail, and Explorer.css has no reset for this block
        <div className="explorer-unsaved" role="group" aria-labelledby={`${uid}-unsaved`}>
          <p className="explorer-sub" id={`${uid}-unsaved`}>
            {t("explorer.unsaved")}
          </p>
          <ul className="explorer-rows">
            {unsaved.map((ref) => (
              <li key={ref}>
                <button
                  type="button"
                  className="explorer-row"
                  style={{ "--explorer-depth": 0 } as CSSProperties}
                  title={ref}
                  disabled={!data.available}
                  onClick={() => stable.open({ workspaceId, ref, diff: false }, "keep")}
                >
                  <Glyph d={FILE} />
                  <span className="explorer-name">{ref}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {base.canOpenProject && (
        <button
          type="button"
          className="explorer-link"
          onClick={() => stable.openProject(workspaceId)}
        >
          {t("explorer.open_projects")}
        </button>
      )}
    </>
  );
});

const VaultBody = memo(function VaultBody({
  data,
  ...base
}: BodyBase & { data: VaultViewData }): ReactElement {
  const { readKey, open, query, changedOnly, stable } = base;
  const source = useVaultSource({
    api: data.api,
    workspaceId: data.workspaceId,
    readKey,
    onRead: stable.vaultRead,
  });
  const q = query.trim();
  const { letters, changes, marks, workspaceId } = data;
  const { paths, phase, partial, omitted } = source;

  const rows = useMemo((): Line[] => {
    if (phase === "error") return [message("vault", t("explorer.failed"), "vault")];
    // With no note left, Changed only still has the deleted ones to list.
    if (paths.length === 0 && !(changedOnly && phase === "ready"))
      return phase === "idle"
        ? []
        : [message("vault", t(phase === "loading" ? "explorer.loading" : "explorer.empty"))];
    let out: Line[];
    if (q || changedOnly) {
      let among: readonly string[] = paths;
      const deleted = new Set<string>();
      if (changedOnly) {
        const known = new Set(paths.map(pathKey));
        for (const [path, letter] of letters)
          if (letter === "D" && NOTE_PATH.test(path) && !known.has(pathKey(path)))
            deleted.add(path);
        among = changedPaths(letters, marks, [...paths, ...deleted]);
      }
      const hits = q ? findPaths(among, q) : among;
      const drawn = q ? hits.slice(0, VAULT_FIND_ROWS) : hits;
      out = fromRows(
        flattenRows({ dirs: dirsFromPaths(drawn), open: "all", letters, marks }),
        workspaceId,
      ).map((row) => (deleted.has(row.ref) ? { ...row, kind: "gone" } : row));
      const unlisted = changedOnly ? vaultChangesLine(changes) : null;
      const rest = hits.length - drawn.length;
      if (rest > 0)
        out.push(message("find-cut", tn("explorer.vault.find_cut", rest, { count: rest })));
      if (unlisted) out.push(unlisted);
      else if (hits.length === 0) {
        // The server's list holds every changed file, and this view shows notes only.
        const none = letters.size > 0 ? "explorer.vault.none_changed" : "explorer.none_changed";
        out.push(message("none", t(q ? "explorer.no_match" : none)));
      }
    } else
      out = fromRows(
        flattenRows({ dirs: dirsFromPaths(paths), open, letters, marks }),
        workspaceId,
      );
    if (partial)
      out.push(
        message(
          "partial",
          omitted > 0
            ? tn("explorer.vault.partial_more", paths.length, {
                count: formatCount(paths.length),
                omitted: formatCount(omitted),
              })
            : tn("explorer.vault.partial", paths.length, { count: formatCount(paths.length) }),
        ),
      );
    return out;
  }, [phase, paths, partial, omitted, q, changedOnly, letters, changes, marks, open, workspaceId]);

  const live = useLatest({ source, stable, open });
  const actions = useMemo<RowActions>(
    () => ({
      activate(row, intent) {
        const now = live.current;
        if (row.kind === "dir") {
          if (row.open !== null) now.stable.toggle("vault", row.ref);
        } else if (row.kind === "file")
          now.stable.open(
            { workspaceId: row.workspaceId, ref: row.ref, diff: row.letter !== null },
            intent,
          );
      },
      retry(id) {
        if (id === "changes") live.current.stable.vaultRead();
        else live.current.source.retry();
      },
    }),
    [live],
  );
  return (
    <RowList
      rows={rows}
      currentWorkspace={base.currentWorkspace}
      currentRef={base.currentRef}
      actions={actions}
    />
  );
});

const BotBody = memo(function BotBody({
  data,
  skillsKey,
  ...base
}: BodyBase & { data: BotViewData; skillsKey: number }): ReactElement {
  const { readKey, open, query, changedOnly, stable } = base;
  const source = useBotSource({
    memory: data.memory,
    skills: data.skills,
    readKey,
    skillsKey,
  });
  const q = query.trim().toLowerCase();
  const { letters, changes, marks } = data;
  const mem = source.memory;
  const skl = source.skills;

  const rows = useMemo((): Line[] => {
    const filtered = q !== "" || changedOnly;
    const memoryWorkspace = data.memory?.workspaceId ?? "";
    const memoryKind: Kind = data.memory?.kept === "app" ? "memory" : "file";
    const named = (name: string) => q === "" || name.toLowerCase().includes(q);
    const section = (id: string, name: string, note: string): Line =>
      line({ key: id, kind: "dir", name, note, open: filtered ? null : open.has(id) });
    const expanded = (id: string) => filtered || open.has(id);

    const memoryRows: Line[] = [];
    if (changedOnly && mem.phase === "ready" && memoryKind === "file") {
      // A deleted note is in Git's list only.
      const folder = pathKey(`bot-memory/${data.memory?.botId ?? ""}/`);
      const known = new Set(mem.rows.map((row) => pathKey(row.ref)));
      for (const [path, letter] of letters) {
        const key = pathKey(path);
        if (letter !== "D" || !NOTE_PATH.test(path) || !key.startsWith(folder) || known.has(key))
          continue;
        const name = path.slice(folder.length).replace(NOTE_PATH, "");
        if (named(name))
          memoryRows.push(line({ key: `${MEMORY}:${path}`, kind: "gone", name, depth: 1, letter }));
      }
    }
    for (const row of mem.rows) {
      const key = pathKey(row.ref);
      const letter = letterOf(letters, row.ref);
      const mine = marks?.changed.has(key) === true;
      if (!named(row.title)) continue;
      if (changedOnly && !mine && letter === null) continue;
      memoryRows.push(
        line({
          key: `${MEMORY}:${row.ref}`,
          ref: row.ref,
          kind: memoryKind,
          name: row.title,
          depth: 1,
          workspaceId: memoryWorkspace,
          letter,
          mine,
          read: !mine && marks?.read.has(key) === true,
        }),
      );
    }
    // Under a filter a section stays while it holds a match, or while its list is not known in full.
    const out: Line[] = [];
    const memoryPart: Line[] = [];
    if (mem.phase === "off") {
      if (!filtered) memoryPart.push(message("memory", t("explorer.bot.memory_off"), null, 1));
    } else if (mem.phase === "error")
      memoryPart.push(message("memory", t("explorer.failed"), "memory", 1));
    else if (memoryRows.length > 0) memoryPart.push(...memoryRows);
    else if (mem.phase !== "ready")
      memoryPart.push(message("memory", t("explorer.loading"), null, 1));
    else if (!filtered) memoryPart.push(message("memory", t("explorer.empty"), null, 1));
    const unlisted = changedOnly && mem.phase === "ready" ? vaultChangesLine(changes, 1) : null;
    if (unlisted) memoryPart.push(unlisted);
    if (mem.partial)
      memoryPart.push(
        message(
          "memory-partial",
          mem.omitted > 0
            ? tn("explorer.vault.partial_more", mem.rows.length, {
                count: formatCount(mem.rows.length),
                omitted: formatCount(mem.omitted),
              })
            : tn("explorer.vault.partial", mem.rows.length, {
                count: formatCount(mem.rows.length),
              }),
          null,
          1,
        ),
      );
    if (memoryPart.length > 0) {
      out.push(section(MEMORY, t("explorer.bot.memory"), ""));
      if (expanded(MEMORY)) out.push(...memoryPart);
    }
    if (!changedOnly && skl.phase !== "off") {
      const skillPart: Line[] =
        skl.phase === "error"
          ? [message("skills", t("explorer.failed"), "skills", 1)]
          : skl.phase !== "ready"
            ? [message("skills", t("explorer.loading"), null, 1)]
            : skl.names
                .filter(named)
                .map((name) => line({ key: `${SKILLS}:${name}`, kind: "skill", name, depth: 1 }));
      if (q === "" || skillPart.length > 0) {
        const count = skl.phase === "ready" ? `${skl.names.length}${skl.partial ? "+" : ""}` : "";
        out.push(section(SKILLS, t("explorer.bot.skills"), count));
        if (expanded(SKILLS)) out.push(...skillPart);
      }
    }
    if (!changedOnly) {
      const held = worktreeLines(
        data.worktrees.filter((wt) => named(wt.name)),
        1,
      );
      if (held.length > 0) {
        out.push(section(WORKTREES, t("explorer.bot.worktrees"), ""));
        if (expanded(WORKTREES)) out.push(...held);
      }
    }
    if (out.length === 0)
      return [message("none", t(q !== "" ? "explorer.no_match" : "explorer.none_changed"))];
    return out;
  }, [q, changedOnly, open, mem, skl, letters, changes, marks, data.memory, data.worktrees]);

  const live = useLatest({ source, stable, memory: data.memory });
  const actions = useMemo<RowActions>(
    () => ({
      activate(row, intent) {
        const now = live.current;
        if (row.kind === "dir") {
          if (row.open !== null) now.stable.toggle("bot", row.ref);
        } else if (row.kind === "file")
          now.stable.open(
            { workspaceId: row.workspaceId, ref: row.ref, diff: row.letter !== null },
            intent,
          );
        else if (row.kind === "memory") now.stable.openMemory(row.ref);
        else if (row.kind === "skill") now.stable.openSkills();
        else if (row.kind === "worktree") now.stable.openWorktree(row.workspaceId, row.id);
      },
      retry(id) {
        if (id === "changes") live.current.stable.vaultRead();
        else if (id === "memory" || id === "skills") live.current.source.retry(id);
      },
    }),
    [live],
  );
  return (
    <RowList
      rows={rows}
      currentWorkspace={base.currentWorkspace}
      currentRef={base.currentRef}
      actions={actions}
    />
  );
});

/** A read key that names the view it was raised for: a view switch bumps the key one render after
 * the view moves, and the view that just opened must wait for that bump instead of reading twice. */
function useViewReads(shown: boolean, view: ExplorerView | null, cue: string) {
  const key = useExplorerReads({ shown, view, cue });
  const [seen, setSeen] = useState<{ key: number; view: ExplorerView | null }>({
    key: 0,
    view: null,
  });
  if (seen.key !== key) setSeen({ key, view });
  return seen;
}

const VIEW_ORDER: readonly ExplorerView[] = ["chat", "project", "vault", "bot"];
const INITIAL_OPEN: Record<string, ReadonlySet<string>> = {
  project: new Set([MAIN]),
  bot: new Set([MEMORY, WORKTREES]),
};

export function Explorer(props: ExplorerProps): ReactElement {
  const { shown, cue, views, choice, onChoice, chat, project, vault, bot, codeApi } = props;
  const [query, setQuery] = useState("");
  const [openMap, setOpenMap] = useState<Record<string, ReadonlySet<string>>>(INITIAL_OPEN);
  const view = choice.view;
  // A folder or Bot can change without a new reply. Change the cue here so hidden views
  // still wait, and a simultaneous reply and folder switch start only one read.
  const memory = bot?.memory;
  const sources = {
    chat: chat?.workspaceId,
    project: project?.workspaceId,
    vault: vault?.workspaceId,
    bot: [memory?.workspaceId, memory?.botId, memory?.kept],
  };
  const source = view === null ? null : sources[view];
  const reads = useViewReads(shown, view, JSON.stringify([source, cue]));
  const skillReads = useViewReads(shown, view, JSON.stringify(source));
  const readKey = (id: ExplorerView) => (reads.view === id ? reads.key : 0);
  const skillsKey = view !== null && skillReads.view === view ? skillReads.key : 0;

  const latest = useLatest(props);
  const stable = useMemo<Stable>(
    () => ({
      toggle(id, ref) {
        setOpenMap((was) => {
          const next = new Set(was[id] ?? NO_OPEN);
          if (!next.delete(ref)) next.add(ref);
          return { ...was, [id]: next };
        });
      },
      open: (target, intent) => latest.current.onOpen(target, intent),
      openWorktree: (workspaceId, worktreeId) =>
        latest.current.onOpenWorktree(workspaceId, worktreeId),
      openProject: (workspaceId) => latest.current.onOpenProject?.(workspaceId),
      openSkills: () => latest.current.onOpenSkills(),
      openMemory: (ref) => latest.current.onOpenMemory(ref),
      vaultRead: () => latest.current.onVaultRead(),
    }),
    [latest],
  );
  const pick = useCallback(
    (id: ExplorerView) => {
      setQuery("");
      onChoice({ view: id });
    },
    [onChoice],
  );

  if (view === null)
    return (
      <section className="explorer" aria-label="Explorer">
        <p className="rail-empty">{t("explorer.no_view")}</p>
      </section>
    );

  const common = (id: ExplorerView) => ({
    shown,
    readKey: readKey(id),
    open: openMap[id] ?? NO_OPEN,
    query,
    changedOnly: choice.changedOnly,
    canOpenProject: props.onOpenProject !== undefined,
    currentWorkspace: props.current?.workspaceId ?? "",
    currentRef: props.current?.ref ?? "",
    stable,
  });
  const states = VIEW_ORDER.map((id) => views.find((state) => state.id === id)).filter(
    (state): state is ExplorerViewState => state !== undefined,
  );
  const available = states.filter((state) => state.enabled);
  const caption =
    view === "chat" && chat
      ? chat.worktree
        ? `${chat.name} · ${t("explorer.project.main")}`
        : chat.name
      : view === "project" && project
        ? tn("explorer.project.caption", project.worktrees.length, {
            project: project.name,
            count: project.worktrees.length,
          })
        : view === "vault" && vault
          ? vault.name
          : view === "bot" && bot
            ? tf("explorer.bot.caption", { bot: bot.name })
            : "";

  return (
    <section className="explorer" aria-label="Explorer">
      {available.length > 0 && (
        <fieldset className="explorer-switch" aria-label={t("explorer.group")}>
          {available.map((state) => (
            <button
              key={state.id}
              type="button"
              className="explorer-seg"
              aria-pressed={view === state.id}
              onClick={() => pick(state.id)}
            >
              {state.label}
            </button>
          ))}
        </fieldset>
      )}
      <div className="explorer-tools">
        <label className="explorer-find">
          <svg
            className="explorer-ico"
            width="12"
            height="12"
            viewBox="0 0 16 16"
            aria-hidden="true"
            focusable="false"
          >
            <path d="M11.5 7a4.5 4.5 0 1 1-9 0a4.5 4.5 0 1 1 9 0 M10.5 10.5 14 14" />
          </svg>
          <input
            type="text"
            aria-label={t("explorer.find")}
            placeholder={t("explorer.find")}
            maxLength={FIND_MAX_CHARS}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <button
          type="button"
          className="explorer-toggle"
          aria-pressed={choice.changedOnly}
          onClick={() => onChoice({ changedOnly: !choice.changedOnly })}
        >
          {t("explorer.changed_only")}
        </button>
      </div>
      {caption && (
        <div className="explorer-caption" title={caption}>
          {caption}
        </div>
      )}
      {view === "chat" && chat && (
        <CodeBody
          key="chat"
          kind="chat"
          data={chat}
          worktree={chat.worktree}
          project={null}
          codeApi={codeApi}
          {...common("chat")}
        />
      )}
      {view === "project" && project && (
        <CodeBody
          key="project"
          kind="project"
          data={project}
          worktree={null}
          project={project}
          codeApi={codeApi}
          {...common("project")}
        />
      )}
      {view === "vault" && vault && <VaultBody key="vault" data={vault} {...common("vault")} />}
      {view === "bot" && bot && (
        <BotBody key="bot" data={bot} skillsKey={skillsKey} {...common("bot")} />
      )}
      <div className="explorer-legend">
        <span className="explorer-legend-item">
          <span className="work-row-dot" aria-hidden="true" />
          {t("explorer.legend.mine")}
        </span>
        <span className="explorer-legend-item">
          <span className="explorer-read" aria-hidden="true" />
          {t("explorer.legend.read")}
        </span>
        <span className="explorer-legend-item">
          <span className="work-row-letter is-modified">M</span>Modified
        </span>
        <span className="explorer-legend-item">
          <span className="work-row-letter is-added">A</span>Added
        </span>
      </div>
      {props.hint && <p className="explorer-hint">{t("explorer.hint")}</p>}
    </section>
  );
}
