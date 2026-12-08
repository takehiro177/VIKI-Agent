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
import { t, tf } from "../../i18n/t";
import { dirtyRefs, useCodeBuffers } from "../../state/codeBuffers";
import { useExplorerReads } from "../../state/explorerReads";
import {
  type ChatMarks,
  changedPaths,
  dirsFromPaths,
  type ExplorerRow,
  findPaths,
  flattenRows,
  type GitLetter,
  pathKey,
} from "../../state/explorerTree";
import type { ExplorerChoice, ExplorerView, ExplorerViewState } from "../../state/explorerViews";
import type { VaultApi } from "../../state/vaultApi";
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

/** What App opens: a file of a workspace, and whether it should come with its git diff (Am-1). */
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
  /** What the row says beside the name, e.g. the stage. */
  note: string;
  here: boolean;
}

export interface CodeViewData {
  workspaceId: string;
  name: string;
  trusted: boolean;
  /** The registered folder is where it was registered. */
  available: boolean;
  /** Only where the view's root is the chat's own root (D-8); otherwise null. */
  marks: ChatMarks | null;
}
export interface ChatViewData extends CodeViewData {
  /** D-1: the chat works in a worktree, whose files no route serves. */
  worktree: { workspaceId: string; worktreeId: string; name: string } | null;
}
export interface ProjectViewData extends CodeViewData {
  main: { branch: string | null; changes: number } | null;
  worktrees: readonly WorktreeLine[];
}
export interface VaultViewData {
  workspaceId: string;
  name: string;
  api: Pick<VaultApi, "entries">;
  letters: ReadonlyMap<string, GitLetter>;
  marks: ChatMarks | null;
}
export interface BotViewData {
  name: string;
  memory: BotMemoryInput | null;
  skills: NativeAssetsApi | null;
  letters: ReadonlyMap<string, GitLetter>;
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
  /** The opener tells preview from keep (D-5). */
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

type Kind = "dir" | "file" | "memory" | "worktree" | "skill" | "status";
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
  truncated: "explorer.truncated",
  empty: "explorer.empty",
} as const;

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
        if (row.dir && row.open === null)
          return (
            <li key={row.key}>
              <div className="explorer-row is-static" style={indent}>
                {content}
              </div>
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
              onClick={() => actions.activate(row, "preview")}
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
    note:
      main.changes === 0
        ? t("projects.line.clean")
        : tf("projects.line.changed", { count: main.changes }),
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
  const find = useCodeFind({
    api: codeApi,
    workspaceId,
    query,
    enabled: shown && data.trusted && !blocked,
    readKey,
  });
  const findHits = find?.hits ?? null;
  const findError = find?.error ?? null;
  const marks = worktree ? null : data.marks;
  // Subscribes this body to the buffer store; the list is read fresh, a body only re-renders for a real change.
  useCodeBuffers();
  const unsaved = dirtyRefs(workspaceId);

  const tree = useMemo((): Line[] => {
    if (blocked) return [];
    const depth = isProject ? 1 : 0;
    const { dirs, letters } = source;
    const draw = (paths: readonly string[]): Line[] =>
      fromRows(
        flattenRows({ dirs: dirsFromPaths(paths), open: "all", depth, letters, marks }),
        workspaceId,
      );
    if (q) {
      if (!data.trusted) return [message("find", t("explorer.find_untrusted"), null, depth)];
      if (findError) return [message("find", t("explorer.failed"), null, depth)];
      if (findHits === null) return [message("find", t("explorer.loading"), null, depth)];
      let paths = findHits;
      if (changedOnly) {
        const keep = new Set(changedAmong(dirs, letters, marks).map(pathKey));
        paths = paths.filter((path) => keep.has(pathKey(path)));
      }
      return paths.length === 0
        ? [message("find", t("explorer.no_match"), null, depth)]
        : draw(paths);
    }
    const root = dirs.get("");
    if (changedOnly && root !== undefined && typeof root !== "string") {
      const paths = changedAmong(dirs, letters, marks);
      return paths.length === 0
        ? [message("changed", t("explorer.none_changed"), null, depth)]
        : draw(paths);
    }
    const rows = fromRows(flattenRows({ dirs, open, depth, letters, marks }), workspaceId);
    if (source.truncated.size > 0) rows.push(message("cut", t("explorer.truncated"), null, depth));
    if (source.changesError) rows.push(message("changes", t("explorer.failed"), "changes", depth));
    return rows;
  }, [
    blocked,
    isProject,
    source,
    q,
    data.trusted,
    findError,
    findHits,
    changedOnly,
    marks,
    open,
    workspaceId,
  ]);

  const rows = useMemo((): Line[] => {
    if (!isProject) {
      return !data.available ? [message("gone", t("explorer.gone"))] : tree;
    }
    const out: Line[] = [];
    if (!data.available) out.push(message("gone", t("projects.folder_gone")));
    else if (!data.trusted) out.push(message("trust", t("projects.why.untrusted")));
    else {
      const filtered = q !== "" || changedOnly;
      const expanded = filtered || open.has(MAIN);
      out.push(
        line({
          key: MAIN,
          kind: "dir",
          name: t("explorer.project.main"),
          ...mainNote(project?.main ?? null),
          open: expanded,
          workspaceId,
        }),
      );
      if (expanded) out.push(...tree);
    }
    // No worktree has a tree to filter, so Find and Changed only leave them out.
    if (q === "" && !changedOnly) out.push(...worktreeLines(project?.worktrees ?? [], 0));
    return out;
  }, [isProject, data.available, data.trusted, tree, q, changedOnly, open, project, workspaceId]);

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
      retry() {
        live.current.source.retry();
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
  const { letters, marks, workspaceId } = data;
  const { paths, phase, partial, omitted } = source;

  const rows = useMemo((): Line[] => {
    if (phase === "error") return [message("vault", t("explorer.failed"), "vault")];
    if (paths.length === 0)
      return phase === "idle"
        ? []
        : [message("vault", t(phase === "loading" ? "explorer.loading" : "explorer.empty"))];
    const draw = (list: readonly string[]): Line[] =>
      fromRows(
        flattenRows({ dirs: dirsFromPaths(list), open: "all", letters, marks }),
        workspaceId,
      );
    let out: Line[];
    if (q || changedOnly) {
      let hits = q ? findPaths(paths, q) : paths;
      if (changedOnly) {
        const keep = new Set(changedPaths(letters, marks, hits).map(pathKey));
        hits = hits.filter((path) => keep.has(pathKey(path)));
      }
      if (hits.length === 0)
        return [message("none", t(q ? "explorer.no_match" : "explorer.none_changed"))];
      out = draw(hits);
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
            ? tf("explorer.vault.partial_more", { count: paths.length, omitted })
            : tf("explorer.vault.partial", { count: paths.length }),
        ),
      );
    return out;
  }, [phase, paths, partial, omitted, q, changedOnly, letters, marks, open, workspaceId]);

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
      retry() {
        live.current.source.retry();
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
  const { letters, marks } = data;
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
    for (const row of mem.rows) {
      const key = pathKey(row.ref);
      const letter = letters.get(row.ref) ?? null;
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
    const out: Line[] = [];
    const memoryPart: Line[] = [];
    if (mem.phase === "off") {
      if (!filtered) memoryPart.push(message("memory", t("explorer.bot.memory_off"), null, 1));
    } else if (mem.phase === "error")
      memoryPart.push(message("memory", t("explorer.failed"), "memory", 1));
    else if (memoryRows.length === 0 && !filtered)
      memoryPart.push(
        message(
          "memory",
          t(mem.phase === "ready" ? "explorer.empty" : "explorer.loading"),
          null,
          1,
        ),
      );
    else memoryPart.push(...memoryRows);
    if (!filtered || memoryRows.length > 0) {
      out.push(section(MEMORY, t("explorer.bot.memory"), ""));
      if (expanded(MEMORY)) {
        out.push(...memoryPart);
        if (mem.partial && !filtered)
          out.push(
            message(
              "memory-partial",
              mem.omitted > 0
                ? tf("explorer.vault.partial_more", {
                    count: mem.rows.length,
                    omitted: mem.omitted,
                  })
                : tf("explorer.vault.partial", { count: mem.rows.length }),
              null,
              1,
            ),
          );
      }
    }
    if (!changedOnly && skl.phase !== "off") {
      const names = skl.names.filter(named);
      if (q === "" || names.length > 0) {
        out.push(
          section(
            SKILLS,
            t("explorer.bot.skills"),
            skl.phase === "ready" ? String(skl.names.length) : "",
          ),
        );
        if (expanded(SKILLS)) {
          if (skl.phase === "error") out.push(message("skills", t("explorer.failed"), "skills", 1));
          else if (skl.phase !== "ready" && !filtered)
            out.push(message("skills", t("explorer.loading"), null, 1));
          else
            for (const name of names)
              out.push(line({ key: `${SKILLS}:${name}`, kind: "skill", name, depth: 1 }));
        }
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
    if (out.length === 0 || (filtered && out.every((row) => row.kind === "status")))
      return [message("none", t(q !== "" ? "explorer.no_match" : "explorer.none_changed"))];
    return out;
  }, [q, changedOnly, open, mem, skl, letters, marks, data.memory, data.worktrees]);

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
        if (id === "memory" || id === "skills") live.current.source.retry(id);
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
  const uid = useId();
  const [query, setQuery] = useState("");
  // The dimmed view being hovered or focused: its reason shows in words, not only as a tooltip.
  const [asked, setAsked] = useState<ExplorerView | null>(null);
  const [openMap, setOpenMap] = useState<Record<string, ReadonlySet<string>>>(INITIAL_OPEN);
  const view = choice.view;
  const reads = useViewReads(shown, view, cue);
  const skillReads = useViewReads(shown, view, "");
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
  const askedReason = states.find((state) => state.id === asked && !state.enabled)?.reason ?? null;
  const caption =
    view === "chat" && chat
      ? chat.worktree
        ? `${chat.name} · ${t("explorer.project.main")}`
        : chat.name
      : view === "project" && project
        ? tf("explorer.project.caption", {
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
      <fieldset className="explorer-switch" aria-label={t("explorer.group")}>
        {states.map((state) => (
          <span key={state.id} className="explorer-seg-cell">
            <button
              type="button"
              className="explorer-seg"
              aria-pressed={view === state.id}
              // Not `disabled`: a disabled button takes no hover or focus, so its reason would not show.
              aria-disabled={state.enabled ? undefined : true}
              aria-describedby={state.reason ? `${uid}-${state.id}` : undefined}
              title={state.reason ?? undefined}
              onMouseEnter={() => setAsked(state.id)}
              onMouseLeave={() => setAsked(null)}
              onFocus={() => setAsked(state.id)}
              onBlur={() => setAsked(null)}
              onClick={() => {
                if (state.enabled) pick(state.id);
              }}
            >
              {state.label}
            </button>
            {state.reason && (
              <span id={`${uid}-${state.id}`} className="sr-only">
                {state.reason}
              </span>
            )}
          </span>
        ))}
      </fieldset>
      {askedReason && (
        // aria-hidden: the sr-only description on the button already gives a screen reader this text.
        <p className="explorer-line explorer-reason" aria-hidden="true">
          {askedReason}
        </p>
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
        <span>{t("explorer.legend.git")}</span>
      </div>
      {props.hint && <p className="explorer-hint">{t("explorer.hint")}</p>}
    </section>
  );
}
