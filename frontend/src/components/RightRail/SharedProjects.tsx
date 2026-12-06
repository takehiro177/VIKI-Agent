import type { ReactElement } from "react";
import type { HealthMainJson } from "../../clients/code/syncApi";
import { t, tf } from "../../i18n/t";
import { NeedsMark } from "./NeedsMark";
import { ShowAll, WorkFold } from "./WorkFold";
import "./WorkRows.css";

export const SHARED_FOLD = "work.shared";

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
  // Main's parts appear only when its state is known.
  if (row.main?.branch) {
    parts.push(row.main.branch);
    parts.push(
      row.main.changes > 0
        ? tf("projects.line.changed", { count: row.main.changes })
        : t("projects.line.clean"),
    );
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

/** The vault chat's "Shared projects" section: one line per project, opening it in Projects. */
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
            {rows.slice(0, count).map((row) => {
              const text = line(row);
              return (
                <li key={row.workspaceId}>
                  <button
                    type="button"
                    className="work-row"
                    title={t("work_tab.shared.open")}
                    onClick={() => onOpen(row.workspaceId)}
                  >
                    <span className="work-row-name">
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
