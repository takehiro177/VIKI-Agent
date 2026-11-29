import { type FormEvent, useId, useState } from "react";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import { t, tf } from "../../i18n/t";
import { ConfirmDialog } from "../Dialog/ConfirmDialog";
import { folderProblem } from "./FolderGroups";
import { branchLengthOk, defaultBranch, rootRefusal } from "./Worktrees";

/** A refused task across folders: the code, and the folder it names when it names one. */
export interface TaskRefusal {
  code: string;
  workspaceId: string | null;
}

// Refused before the server made any worktree: nothing was removed, no branch was left behind.
const BEFORE_WORKTREES = new Set([
  "invalid_body",
  "invalid_branch",
  "invalid_workspace",
  "session_exists",
  "too_many_sessions",
  "worktree_limit",
  "unknown_workspace",
  "trust_required",
  "root_unavailable",
  "unavailable",
]);
// Codes a worktree create answers even when the refusal names no folder.
const CREATE_TIME = new Set([
  "branch_exists",
  "no_commits",
  "not_repository",
  "not_repository_root",
  "workspace_changed",
  "vault_locked",
  "git_failed",
  "git_unavailable",
  "git_common_unavailable",
  "unsupported_filesystem",
]);

/** Whether the server may have made and removed worktrees before refusing, so the branch now
 * exists in some folders and a retry needs another name. */
export function needsNewBranch(refusal: TaskRefusal): boolean {
  return refusal.workspaceId !== null
    ? !BEFORE_WORKTREES.has(refusal.code)
    : CREATE_TIME.has(refusal.code);
}

/** The branch name and New task across folders for the selected folders. `leftOut` names what
 * a used group holds that the selection does not; starting without them asks first. */
export function TaskStart({
  folders,
  blocked,
  leftOut,
  starting,
  refusal,
  onStart,
  onRaiseLimit,
}: {
  /** Every listed folder, to name the one a refusal names. */
  folders: readonly WorkspaceJson[];
  /** Why the selection can't start a task now, or null. */
  blocked: string | null;
  leftOut: { group: string; ids: readonly string[] } | null;
  starting: boolean;
  refusal: TaskRefusal | null;
  onStart(branch: string): void;
  onRaiseLimit?: (() => void) | undefined;
}) {
  const ids = useId();
  const [branch, setBranch] = useState(defaultBranch);
  const [branchRefused, setBranchRefused] = useState(false);
  const [asking, setAsking] = useState(false);
  const labelOf = (id: string) =>
    folders.find((folder) => folder.workspace_id === id)?.name ?? t("task.unknown_folder");

  /** A left-out folder: missing, or its name and why it can't be used now. */
  function leftOutLabel(id: string): string {
    const folder = folders.find((item) => item.workspace_id === id);
    const problem = folderProblem(folder);
    if (!folder) return t("groups.missing");
    return problem === null ? folder.name : `${folder.name} (${t(problem)})`;
  }

  function submit(event: FormEvent) {
    event.preventDefault();
    if (starting || blocked !== null) return;
    if (!branchLengthOk(branch)) {
      setBranchRefused(true);
      return;
    }
    setBranchRefused(false);
    if (leftOut !== null && leftOut.ids.length > 0) setAsking(true);
    else onStart(branch);
  }

  function refusalWords(shown: TaskRefusal): string {
    const reason =
      shown.code === "unknown_workspace" ? t("groups.missing_note") : rootRefusal(shown.code);
    return shown.workspaceId === null
      ? reason
      : tf("task.refused_in", { folder: labelOf(shown.workspaceId), reason });
  }

  const hintId = `${ids}-hint`;
  return (
    <fieldset className="workbench-session-folders workbench-task">
      <legend>{t("task.title")}</legend>
      <p className="code-reason">{t("task.note")}</p>
      <form className="workbench-group-row" onSubmit={submit}>
        <label>
          {t("task.branch")}
          <input
            value={branch}
            maxLength={100}
            spellCheck={false}
            disabled={starting}
            onChange={(event) => {
              setBranch(event.target.value);
              setBranchRefused(false);
            }}
          />
        </label>
        <button
          type="submit"
          className="btn go sm"
          disabled={starting}
          aria-disabled={starting || blocked !== null}
          aria-describedby={blocked !== null ? hintId : undefined}
        >
          {starting ? t("task.starting") : t("task.start")}
        </button>
        {blocked !== null && (
          <span id={hintId} className="code-reason">
            {blocked}
          </span>
        )}
      </form>
      {branchRefused && (
        <p role="alert" className="worktrees-refusal">
          {rootRefusal("invalid_branch")}
        </p>
      )}
      {refusal !== null && (
        <div role="alert">
          <p className="worktrees-refusal">{refusalWords(refusal)}</p>
          {needsNewBranch(refusal) && <p className="code-reason">{t("task.retry_note")}</p>}
          {refusal.code === "too_many_sessions" && onRaiseLimit && (
            <button type="button" className="btn txt sm" onClick={onRaiseLimit}>
              {t("shell.limit.change")}
            </button>
          )}
        </div>
      )}
      {asking && leftOut !== null && (
        <ConfirmDialog
          label={t("task.left_out_title")}
          body={tf("task.left_out_body", { name: leftOut.group })}
          sections={[{ heading: t("task.left_out_heading"), items: leftOut.ids.map(leftOutLabel) }]}
          confirmLabel={t("task.left_out_confirm")}
          onConfirm={() => {
            setAsking(false);
            onStart(branch);
          }}
          onCancel={() => setAsking(false)}
        />
      )}
    </fieldset>
  );
}
