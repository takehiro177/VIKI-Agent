import type { ReactElement } from "react";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { SessionRootJson, WorktreeJson } from "../../clients/code/rootsApi";
import type { HealthMainJson } from "../../clients/code/syncApi";
import { t, tf } from "../../i18n/t";
import { shareable } from "../../state/sharedProjects";
import { changedWords } from "../Projects/WorktreeFacts";
import { NeedsMark } from "./NeedsMark";
import { ShowAll, WorkFold } from "./WorkFold";
import "./WorkRows.css";

export const SHARED_FOLD = "work.shared";

/** Project and checkout choices are for inspection only. No path or chat permission
 * is derived from the selector value. Resolve it against the current listing every render. */
export function sharedCheckouts(
  ids: readonly string[],
  folders: readonly WorkspaceJson[],
  worktrees: readonly WorktreeJson[],
  owner: { workspaceId: string; worktreeId: string } | null,
) {
  // A vault chat may own one checkout in an unshared project. Ownership does
  // not put that project's main checkout or sibling trees into the picker.
  const projects = owner && !ids.includes(owner.workspaceId) ? [owner.workspaceId, ...ids] : ids;
  return projects.flatMap((id) => {
    const folder = folders.find((item) => item.workspace_id === id && shareable(item));
    if (!folder) return [];
    const shared = ids.includes(id);
    return [
      ...(shared
        ? [
            {
              key: id,
              folder,
              worktreeId: null,
              label: tf("projects.work.main_checkout", { project: folder.name }),
            },
          ]
        : []),
      ...worktrees
        .filter(
          (row) =>
            row.workspace_id === id &&
            row.state === "ready" &&
            (shared || row.worktree_id === owner?.worktreeId),
        )
        .map((row) => ({
          key: `${id}/${row.worktree_id}`,
          folder,
          worktreeId: row.worktree_id,
          label: `${folder.name} · ${row.branch}`,
        })),
    ];
  });
}

/** Only exact, recorded workspace/worktree pairs belong in a chat's Work tab.
 * A project being shared does not link any of its other checkouts to the chat. */
export function chatCheckouts(
  tree: { workspaceId: string; worktreeId: string } | null,
  root: SessionRootJson | undefined,
  folders: readonly WorkspaceJson[],
  worktrees: readonly WorktreeJson[],
) {
  if (!tree) return [];
  const primary = sharedCheckouts([], folders, worktrees, tree);
  if (!primary.length || !root?.additional_worktree_ids) return primary;
  return primary.concat(
    root.additional_worktree_ids.flatMap((worktreeId, index) => {
      const workspaceId = root.additional_workspace_ids?.[index];
      return workspaceId
        ? sharedCheckouts([], folders, worktrees, { workspaceId, worktreeId })
        : [];
    }),
  );
}

export function WorkCheckoutPicker({
  choices,
  value,
  onChange,
}: {
  choices: ReturnType<typeof sharedCheckouts>;
  value: string;
  onChange: (key: string) => void;
}) {
  return (
    <label className="work-checkout">
      <span className="lbl">{t("work_tab.checkout")}</span>
      <select value={value} onChange={(event) => onChange(event.currentTarget.value)}>
        {choices.map((item) => (
          <option key={item.key} value={item.key}>
            {item.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export interface SharedProject {
  workspaceId: string;
  name: string;
  main: HealthMainJson | null;
  worktrees: number;
  needYou: number;
}

/** The count in words, for the cue's title and a screen reader. */
function needWords(count: number): string {
  return count === 1
    ? t("work_tab.shared.need_you_one")
    : tf("work_tab.shared.need_you", { count });
}

function line(row: SharedProject): string {
  const parts: string[] = [];
  if (row.main?.branch) {
    parts.push(row.main.branch);
    parts.push(changedWords(row.main.changes, row.main.truncated));
  }
  const tail: string[] = [];
  if (row.worktrees > 0) {
    tail.push(
      row.worktrees === 1
        ? t("projects.worktrees.one")
        : tf("projects.worktrees.other", { count: row.worktrees }),
    );
  }
  if (tail.length > 0) parts.push(tail.join(", "));
  return parts.join(" · ");
}

export function SharedProjects({
  rows,
  onOpen,
  open,
  onToggle,
}: {
  rows: readonly SharedProject[];
  onOpen: (workspaceId: string) => void;
  open?: boolean | undefined;
  onToggle?: (() => void) | undefined;
}): ReactElement | null {
  if (rows.length === 0) return null;
  // Those that need the owner come first, so "Show all" hides them last.
  const ordered = rows.toSorted((a, b) => Number(b.needYou > 0) - Number(a.needYou > 0));
  return (
    <WorkFold
      title={t("work_tab.shared.title")}
      total={String(rows.length)}
      open={open}
      onToggle={onToggle}
    >
      <ShowAll total={rows.length}>
        {(count) => (
          <ul className="work-rows">
            {ordered.slice(0, count).map((row) => {
              const text = line(row);
              return (
                <li key={row.workspaceId}>
                  <button
                    type="button"
                    className="work-row"
                    title={t("work_tab.shared.open")}
                    onClick={() => onOpen(row.workspaceId)}
                  >
                    <span className="work-row-name" title={text ? `${row.name} ${text}` : row.name}>
                      {row.name}
                      {text ? (
                        <>
                          {" "}
                          <span className="work-row-dir">{text}</span>
                        </>
                      ) : null}
                    </span>
                    {row.needYou > 0 ? (
                      // Outside the truncating name, so the cue is never the part that is cut.
                      <span className="work-row-needs" title={needWords(row.needYou)}>
                        <span aria-hidden="true">{row.needYou}</span>
                        <NeedsMark />
                        <span className="sr-only">{needWords(row.needYou)}</span>
                      </span>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </ShowAll>
    </WorkFold>
  );
}
