/** The Projects tree: the first line, then one group per project with its worktrees
 * sorted by stage. It draws what `projectRows` made and holds no state of its own: every button
 * reports to its caller. Names, purposes and refusals render as text nodes only. */
import type { ReactElement } from "react";
import { t, tf } from "../../i18n/t";
import type { PrimaryAction } from "../../state/primaryAction";
import { primaryAction } from "../../state/primaryAction";
import {
  actionLabel,
  createRefusalText,
  mergeWords,
  nextLine,
  type ProjectGroup,
  type ProjectRow,
  type ProjectsSummary,
  summaryLine,
} from "../../state/projects";
import { PendingSteps } from "./PendingSteps";
import { StageMark } from "./StageMark";
import { changedWords, stageWhy } from "./WorktreeFacts";
import { gitWords, PrWords, prWords, showsSteps } from "./WorktreeTable";
import "./Projects.css";

export type ProjectsSelection =
  | { kind: "project"; workspaceId: string }
  | { kind: "worktree"; workspaceId: string; worktreeId: string };

/** What a main button acts on: a worktree row, or the project itself when `row` is null. */
export interface ProjectActionTarget {
  workspaceId: string;
  row: ProjectRow | null;
}

export interface ProjectTreeProps {
  groups: readonly ProjectGroup[];
  summary: ProjectsSummary;
  /** The first roots read has answered. Before it, no worktree list is true yet. */
  loaded: boolean;
  /** The newest roots read failed; the rows already held stay. */
  failed: boolean;
  selection: ProjectsSelection | null;
  onSelect: (selection: ProjectsSelection) => void;
  /** Every main button but a failed creation's Retry. */
  onAction: (action: PrimaryAction, target: ProjectActionTarget) => void;
  onRetry: (pendingId: string, options?: { useLast?: boolean }) => void;
  onDismiss: (pendingId: string) => void;
  onRefresh: () => void;
  onNewWorktree: (workspaceId: string) => void;
  onAddProject: () => void;
}

/** One line of why: the stage's own words, or a failed creation's refusal. */
function whyText(row: ProjectRow): string | null {
  if (row.facts.protected) return t("projects.why.protected");
  if (row.action.kind === "trust") return t("projects.why.untrusted");
  if (row.stage === "needs_you" && row.kind === "pending") return createRefusalText(row.error);
  return stageWhy(row.facts, row.stage);
}

function RowLine({
  row,
  selected,
  base,
  props,
}: {
  row: ProjectRow;
  selected: boolean;
  base: string;
  props: ProjectTreeProps;
}): ReactElement {
  const { action } = row;
  // Under an untrusted project the project line carries the one Trust button; a row keeps its stage.
  const label = action.kind === "trust" ? "" : actionLabel(action);
  const worktreeId = row.worktreeId;
  const steps = showsSteps(row) && row.pendingId !== null ? row.pendingId : null;
  const git = gitWords(row);
  const why = whyText(row);
  const pr = prWords(row).words;
  const merge = mergeWords(row);
  // Nothing to press while GitHub is the one to act: the words stand in for the button.
  const waiting = action.kind === "waiting_checks" || action.kind === "waiting_review";
  return (
    <li className="projects-row" data-kind={row.kind} data-stage={row.stage} data-key={row.key}>
      <StageMark stage={row.stage} />
      <div className="projects-row-body">
        <div className="projects-row-title">
          {worktreeId ? (
            <button
              type="button"
              className="projects-row-name"
              aria-current={selected ? "page" : undefined}
              onClick={() =>
                props.onSelect({ kind: "worktree", workspaceId: row.workspaceId, worktreeId })
              }
            >
              {row.name}
            </button>
          ) : (
            <span className="projects-row-name">{row.name}</span>
          )}
          {merge ? <span className="projects-chip">{merge}</span> : null}
          {row.purpose ? <span className="projects-row-purpose">{row.purpose}</span> : null}
        </div>
        {steps !== null ? (
          <PendingSteps
            pendingId={steps}
            step={row.step}
            error={row.error}
            fetch={row.fetch}
            base={base}
            onRetry={props.onRetry}
          />
        ) : why !== null ? (
          <p className="projects-row-why">{why}</p>
        ) : null}
        {git ? <p className="projects-row-git">{git}</p> : null}
        {pr ? (
          <p className="projects-row-git">
            <PrWords row={row} />
          </p>
        ) : null}
      </div>
      <div className="projects-row-actions">
        {waiting ? <span className="projects-row-wait">{label}</span> : null}
        {label && !waiting && !(row.error === "fetch_offline" && action.kind === "retry") ? (
          <button
            type="button"
            className="btn alt sm"
            onClick={() =>
              action.kind === "retry" && row.pendingId
                ? props.onRetry(row.pendingId)
                : props.onAction(action, { workspaceId: row.workspaceId, row })
            }
          >
            {label}
          </button>
        ) : null}
        {row.kind === "pending" && row.stage === "needs_you" && row.pendingId ? (
          <button
            type="button"
            className="btn txt sm"
            onClick={() => row.pendingId && props.onDismiss(row.pendingId)}
          >
            {t("projects.dismiss")}
          </button>
        ) : null}
      </div>
    </li>
  );
}

function GroupBlock({
  group,
  props,
}: {
  group: ProjectGroup;
  props: ProjectTreeProps;
}): ReactElement {
  const { selection } = props;
  const selected = selection?.kind === "project" && selection.workspaceId === group.workspaceId;
  const own: PrimaryAction =
    group.protection === "matched"
      ? { kind: "remove_from_list" }
      : primaryAction({
          trusted: group.trusted,
          protected: group.protection !== undefined,
          phase: "made",
          missing: group.gone,
          merged: false,
          chats: group.mainChats,
          git: null,
        });
  const ownLabel = own.kind === "trust" || own.kind === "remove_from_list" ? actionLabel(own) : "";
  const usable = group.trusted && !group.gone;
  const count = group.rows.length;
  return (
    <li className="projects-group" data-workspace-id={group.workspaceId}>
      <div className="projects-group-head">
        <button
          type="button"
          className="projects-group-name"
          aria-current={selected ? "page" : undefined}
          onClick={() => props.onSelect({ kind: "project", workspaceId: group.workspaceId })}
        >
          {group.name}
        </button>
        {group.gone ? <span className="projects-chip">{t("projects.folder_gone")}</span> : null}
        {group.trusted ? null : (
          <span className="projects-chip">
            {t(group.protection ? "workspaces.policy.protected" : "projects.not_trusted")}
          </span>
        )}
        {count > 0 ? (
          <span className="projects-group-count">
            {count === 1 ? t("projects.worktrees.one") : tf("projects.worktrees.other", { count })}
          </span>
        ) : null}
        {ownLabel ? (
          <button
            type="button"
            className="btn alt sm"
            onClick={() => props.onAction(own, { workspaceId: group.workspaceId, row: null })}
          >
            {ownLabel}
          </button>
        ) : null}
      </div>
      {usable && group.main ? (
        <p className="projects-note projects-main-line">
          {[
            t("projects.main_checkout"),
            group.main.branch,
            changedWords(group.main.changes, group.main.truncated),
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      ) : null}
      {usable && group.mergedCheck === "failed" ? (
        <p className="projects-note" role="status">
          {t("projects.state.merged_unchecked")}{" "}
          <button type="button" className="btn txt sm" onClick={props.onRefresh}>
            {t("projects.refresh")}
          </button>
        </p>
      ) : null}
      {usable && props.loaded && count === 0 ? (
        <p className="projects-note">
          {t("projects.state.no_worktrees")}{" "}
          <button
            type="button"
            className="btn alt sm"
            onClick={() => props.onNewWorktree(group.workspaceId)}
          >
            {t("projects.new_worktree")}
          </button>
        </p>
      ) : null}
      {count > 0 ? (
        <ul className="projects-rows">
          {group.rows.map((row) => (
            <RowLine
              key={row.key}
              row={row}
              base={group.base ?? ""}
              props={props}
              selected={
                selection?.kind === "worktree" &&
                row.worktreeId !== null &&
                selection.worktreeId === row.worktreeId
              }
            />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

export function ProjectTree(props: ProjectTreeProps): ReactElement {
  const { groups, summary, loaded, failed } = props;
  if (groups.length === 0)
    return (
      <div className="projects-tree">
        <p className="projects-empty">{t("projects.state.empty")}</p>
        <button type="button" className="btn alt sm" onClick={props.onAddProject}>
          {t("projects.add")}
        </button>
      </div>
    );
  const next = nextLine(summary);
  const nextRow = summary.next
    ? groups.flatMap((group) => group.rows).find((row) => row.key === summary.next?.key)
    : undefined;
  return (
    <nav className="projects-tree" aria-label={t("projects.title")}>
      {failed ? (
        <p className="projects-note" role="status">
          {t("projects.state.read_failed")}{" "}
          <button type="button" className="btn txt sm" onClick={props.onRefresh}>
            {t("projects.refresh")}
          </button>
        </p>
      ) : null}
      {!loaded && !failed ? (
        <p className="projects-note" role="status">
          {t("projects.state.loading")}
        </p>
      ) : null}
      {loaded ? (
        <div className="projects-summary">
          <p>{summaryLine(summary)}</p>
          {next && summary.next && nextRow ? (
            <button
              type="button"
              className="projects-next"
              onClick={() =>
                summary.next &&
                props.onAction(summary.next.action, {
                  workspaceId: summary.next.workspaceId,
                  row: nextRow,
                })
              }
            >
              {next}
            </button>
          ) : null}
        </div>
      ) : null}
      {loaded || failed ? (
        <ul className="projects-groups">
          {groups.map((group) => (
            <GroupBlock key={group.workspaceId} group={group} props={props} />
          ))}
        </ul>
      ) : null}
    </nav>
  );
}
