/**
 * Pure helpers for terminal tabs: a row's activity and folder caption, which tabs to prune after a
 * `terminal.list`, where "New terminal" runs by default, the remembered last place and program,
 * the rows Live now will show, and the words for a refused start. Plain data and functions apart
 * from the two sessionStorage helpers, which swallow every storage failure.
 */
import type { WorkspaceJson } from "../clients/app/shellApi";
import type { SessionRootJson, WorktreeJson } from "../clients/code/rootsApi";
import type { RunInPlace } from "../components/Terminals/RunInMenu";
import { en, type Key } from "../i18n/index";
import { t, tf } from "../i18n/t";
import { shareable } from "./sharedProjects";
import type { TerminalRow } from "./terminalProtocol";

export type Activity = "working" | "waiting" | "idle" | "ended";

/** A row's dot state: `ended` wins over whatever activity it last reported; a row that has not
 * reported one yet (a plain shell has no probe) reads as calm, not as any busier state. */
export function activityOf(row: TerminalRow): Activity {
  return row.ended ? "ended" : (row.activity ?? "idle");
}

/** "Folder" or "Folder · branch", the same join `sessionRoots.ts`'s `folderLabel` uses; App's
 * terminal notices use it for their `{where}` placeholder too. */
export function folderCaption(
  row: Pick<TerminalRow, "workspace_id" | "worktree_id">,
  folders: readonly WorkspaceJson[],
  worktrees: readonly WorktreeJson[],
): string {
  const name =
    folders.find((folder) => folder.workspace_id === row.workspace_id)?.name ?? "Unknown folder";
  if (row.worktree_id === null) return name;
  const worktree = worktrees.find(
    (item) => item.workspace_id === row.workspace_id && item.worktree_id === row.worktree_id,
  );
  return worktree ? `${name} · ${worktree.branch}` : name;
}

export interface StaleTerminalTabsResult {
  /** Tab ids (`t1..t16`) whose terminal is gone. */
  drop: string[];
  /** Pass this back as `seen` with the next list. */
  seen: ReadonlySet<string>;
}

/** Which terminal tabs to drop after a `terminal.list`. The first list since mount drops every
 * tab whose terminal is not listed; later, a tab goes only when its terminal was listed before
 * and is gone now, so a start whose reply beat the list keeps its tab. */
export function staleTerminalTabs(
  terminals: Readonly<Record<string, string>>,
  listed: ReadonlySet<string>,
  seen: ReadonlySet<string>,
  first: boolean,
): StaleTerminalTabsResult {
  const drop = Object.entries(terminals)
    .filter(([, id]) => !listed.has(id) && (first || seen.has(id)))
    .map(([tab]) => tab);
  return { drop, seen: new Set([...seen, ...listed]) };
}

export function terminalFolder(folder: WorkspaceJson, vaultId: string | null): boolean {
  if (folder.kind !== "vault") return shareable(folder);
  return (
    folder.persistent &&
    folder.root_available &&
    folder.workspace_id === vaultId &&
    folder.bootstrap !== "pending" &&
    (folder.policy === "ordinary" || folder.policy === "protected")
  );
}

/** `place` when its folder is listed and trusted; its worktree is kept only when it is a ready
 * worktree of that folder, else the folder alone. `null` when the folder is not usable. */
function validPlace(
  place: RunInPlace,
  folders: readonly WorkspaceJson[],
  worktrees: readonly WorktreeJson[],
): RunInPlace | null {
  const target = folders.find((folder) => folder.workspace_id === place.workspaceId);
  if (!target) return null;
  if (target.kind === "vault") return place.worktreeId === null ? place : null;
  const ready =
    place.worktreeId !== null &&
    worktrees.some(
      (row) =>
        row.worktree_id === place.worktreeId &&
        row.workspace_id === place.workspaceId &&
        row.state === "ready",
    );
  return { workspaceId: place.workspaceId, worktreeId: ready ? place.worktreeId : null };
}

/** Where "New terminal" runs unless the owner chooses: the selected chat's trusted root, else the
 * last place used while it is still valid, else the active vault or first project by name. */
export function runInDefault(
  root: Pick<SessionRootJson, "workspace_id" | "worktree_id"> | null,
  last: RunInPlace | null,
  folders: readonly WorkspaceJson[],
  worktrees: readonly WorktreeJson[],
  vaultId: string | null = null,
): RunInPlace | null {
  const available = folders.filter((folder) => terminalFolder(folder, vaultId));
  for (const place of [
    root && { workspaceId: root.workspace_id, worktreeId: root.worktree_id },
    last,
  ]) {
    const valid = place && validPlace(place, available, worktrees);
    if (valid) return valid;
  }
  const first =
    available.find((folder) => folder.kind === "vault") ??
    available.sort(
      (a, b) => a.name.localeCompare(b.name) || a.workspace_id.localeCompare(b.workspace_id),
    )[0];
  return first ? { workspaceId: first.workspace_id, worktreeId: null } : null;
}

const LAST_KEY = "viki.terminal.last";

export interface LastTerminal extends RunInPlace {
  program: string;
}

/** The remembered place and program, or null when nothing usable is stored. */
export function readLast(): LastTerminal | null {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(LAST_KEY) ?? "null");
    if (typeof value !== "object" || value === null) return null;
    const { workspaceId, worktreeId, program } = value as Record<string, unknown>;
    if (
      typeof workspaceId !== "string" ||
      typeof program !== "string" ||
      (worktreeId !== null && typeof worktreeId !== "string")
    )
      return null;
    return { workspaceId, worktreeId, program };
  } catch {
    return null;
  }
}

/** Remembers the last place and program for this tab of the app; a failed write is ignored. */
export function rememberLast(last: LastTerminal): void {
  try {
    sessionStorage.setItem(
      LAST_KEY,
      JSON.stringify({
        workspaceId: last.workspaceId,
        worktreeId: last.worktreeId,
        program: last.program,
      }),
    );
  } catch {
    // Storage can be blocked or full; the next start just falls back to the defaults.
  }
}

export type TerminalLiveState = "needs" | "working" | "failed" | "done" | "ready";

export interface TerminalLiveRow {
  key: string;
  terminalId: string;
  /** The roster id and label of the program, for the row's agent mark. */
  agent: string;
  label: string;
  state: TerminalLiveState;
  title: string;
  /** "folder · branch". */
  caption: string;
  line: string;
}

function liveState(row: TerminalRow): TerminalLiveState {
  if (row.ended) return row.exit_code === 0 ? "done" : "failed";
  if (row.activity === "working") return "working";
  if (row.activity === "waiting") return "needs";
  return "ready";
}

/** A terminal's state in words, as its Live now row and its tab's mark say it. */
function liveLine(row: TerminalRow, state: TerminalLiveState): string {
  const code = row.exit_code;
  if (state === "done") return tf("terminals.line.done", { code });
  if (state === "failed")
    return code === null ? t("terminals.state.ended") : tf("terminals.line.failed", { code });
  return t(`terminals.line.${state}` as Key);
}

/** The mark on a terminal's tab: the state its Live now row shows, in the same shape and words.
 * A ready terminal has no mark, unless it printed something the user has not seen: then it gets
 * the finished mark, as a chat that finished since the user last looked does. */
export function terminalTabMark(
  row: TerminalRow,
  unread: boolean,
): { state: TerminalLiveState; word: string } | null {
  const state = liveState(row);
  const word = liveLine(row, state);
  if (!unread) return state === "ready" ? null : { state, word };
  return {
    state: state === "ready" ? "done" : state,
    word: `${word}, ${t("terminals.unread")}`,
  };
}

export function terminalLiveRows(
  rows: readonly TerminalRow[],
  folders: readonly WorkspaceJson[],
  worktrees: readonly WorktreeJson[],
): TerminalLiveRow[] {
  return rows.map((row) => {
    const state = liveState(row);
    const line = liveLine(row, state);
    return {
      key: `terminal:${row.terminal_id}`,
      terminalId: row.terminal_id,
      agent: row.agent,
      label: row.label,
      state,
      title: row.title,
      caption: folderCaption(row, folders, worktrees),
      line,
    };
  });
}

/** `terminals.refusal.<code>`, or the `unavailable` row for a code with none. */
export function refusalWords(code: string): string {
  const key = `terminals.refusal.${code}` as Key;
  return key in en ? t(key) : t("terminals.refusal.unavailable");
}
