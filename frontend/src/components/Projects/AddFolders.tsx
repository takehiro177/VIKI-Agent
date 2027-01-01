/** The native picker registers each selected folder as a
 * code-kind registration through `ShellApi.openCodeFolder`; its `created` flag tells a fresh
 * registration (201) from one already on file (200) — the backend doubles as the contract
 * (`tests/workspace_code/test_workspace_api_code.py`'s `test_open_code_folder_returns_201_then_200`).
 */
import { type ReactNode, useState } from "react";
import type { OpenVaultResult, PolicyKind, ShellApi } from "../../clients/app/shellApi";
import { ShellApiError } from "../../clients/app/shellApi";
import type { CommandState } from "../../commands";
import { errorText, t, tf } from "../../i18n/t";
import { Icon } from "../Icon/Icon";
import { pickerReasonText, useFolderPicker } from "../Onboarding/FolderPicker";
import "./AddFolders.css";
import { fieldMessage } from "../Onboarding/useVaultAction";
import { describedBy, ReasonHint, reasonTitle } from "../Settings/ReasonHint";

export interface AddFoldersProps {
  heading: string;
  api: ShellApi | null;
  state: CommandState;
  /** Awaited once processing finishes: a capabilities+workspaces refresh, same as every other
   * registration action on this page. Documented as never rejecting (its own refreshes do not). */
  onAdded: () => Promise<void>;
  /** An added row's next step on the project's Settings tab: Trust…, or Remove from list… for a
   * project that matched a protected folder. */
  onTrust: (workspaceId: string) => void;
}

type ResultRow =
  | { kind: "added"; workspaceId: string; name: string; chip: string; policy: PolicyKind }
  | { kind: "already"; name: string }
  | { kind: "refused"; path: string; reason: string };

/** The last "/" or "\\"-separated segment, or all of a drive's `D:\\`, for a refused row's own name — there is no
 * `WorkspaceJson` to read one from when the path was never registered. */
function lastSegment(path: string): string {
  const cut = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return path.slice(cut + 1) || path;
}

function toShellError(caught: unknown): ShellApiError {
  return caught instanceof ShellApiError ? caught : new ShellApiError(0, "unavailable");
}

/** `result.created` is the 201/200 split. The chip text mirrors the former Workspaces page's own
 * `policyChip` for a code row. The server protects a folder that matches a protected vault or
 * project, and nothing can trust it then. */
export function successRow(result: Pick<OpenVaultResult, "workspace" | "created">): ResultRow {
  const { workspace } = result;
  if (!result.created) return { kind: "already", name: workspace.name };
  const { policy } = workspace;
  return {
    kind: "added",
    workspaceId: workspace.workspace_id,
    name: workspace.name,
    chip: t(
      policy === "protected"
        ? "workspaces.policy.protected"
        : policy === "ordinary"
          ? "workspaces.code.chip.trusted"
          : "workspaces.code.chip.untrusted",
    ),
    policy,
  };
}

function resultSummary(rows: readonly ResultRow[]): string {
  const added = rows.filter((row) => row.kind === "added").length;
  return rows.length === 1
    ? tf("workspaces.add.result_one", { added })
    : tf("workspaces.add.result", { added, total: rows.length });
}

export function resultRow(
  row: ResultRow,
  index: number,
  onTrust: (workspaceId: string) => void,
): ReactNode {
  if (row.kind === "already") {
    return (
      <li key={index}>
        <span aria-hidden="true">–</span>
        <span className="ws-add-row-text">
          {row.name} {t("workspaces.add.already")}
        </span>
      </li>
    );
  }
  if (row.kind === "refused") {
    return (
      <li key={index}>
        <span aria-hidden="true">
          <Icon name="close" size={14} />
        </span>
        <span className="ws-add-row-text">
          {lastSegment(row.path)} {tf("workspaces.add.refused", { reason: row.reason })}
        </span>
      </li>
    );
  }
  return (
    <li key={index}>
      <span aria-hidden="true">
        <Icon name="check" size={12} />
      </span>
      <span className="ws-add-row-text">
        {row.name} {tf("workspaces.add.added", { state: row.chip })}
        {row.policy === "protected" ? <> · {t("projects.why.protected_match")}</> : null}
      </span>
      {row.policy !== "ordinary" ? (
        <button type="button" className="btn alt sm" onClick={() => onTrust(row.workspaceId)}>
          {t(
            row.policy === "protected"
              ? "workspaces.add.remove_open"
              : "workspaces.code.trust_open",
          )}
        </button>
      ) : null}
    </li>
  );
}

export function AddFolders({ heading, api, state, onAdded, onTrust }: AddFoldersProps) {
  const picker = useFolderPicker();
  const [picking, setPicking] = useState(false);
  const [pickError, setPickError] = useState<ShellApiError | null>(null);
  const [results, setResults] = useState<ResultRow[] | null>(null);

  const available = picker?.status.available === true;
  const disabled = !state.enabled;

  async function openPaths(paths: string[]): Promise<void> {
    if (api === null) return;
    const rows: ResultRow[] = [];
    for (const path of paths) {
      try {
        rows.push(successRow(await api.openCodeFolder(crypto.randomUUID(), path)));
      } catch (caught) {
        rows.push({ kind: "refused", path, reason: fieldMessage(toShellError(caught)) });
      }
    }
    setResults(rows);
    await onAdded();
  }

  async function pickFolders(): Promise<void> {
    if (api === null || picker === null || picking) return;
    setPicking(true);
    setPickError(null);
    try {
      const paths = await picker.pick(t("workspaces.add.pick_title"), picker.status.multiple);
      if (paths.length > 0) await openPaths(paths);
    } catch (caught) {
      setPickError(toShellError(caught));
    } finally {
      setPicking(false);
    }
  }

  return (
    <div className="ws-add">
      <h3 className="lbl">{heading}</h3>
      {picker !== null ? (
        <div className="settings-actions">
          <button
            type="button"
            className="btn go sm"
            aria-disabled={disabled || picking}
            aria-describedby={describedBy("ws-add-reason", state)}
            title={reasonTitle(state)}
            onClick={() => {
              if (state.enabled && !picking) void pickFolders();
            }}
          >
            {t("workspaces.add.button")}
          </button>
        </div>
      ) : null}
      {!available && picker?.status.reason ? (
        <p className="settings-note">{pickerReasonText(picker.status.reason)}</p>
      ) : null}
      <ReasonHint id="ws-add-reason" state={state} />
      {pickError !== null ? (
        <p className="settings-error" role="alert">
          {errorText(pickError)}
        </p>
      ) : null}
      {results !== null ? (
        <div role="status" className="ws-add-results">
          <p>{resultSummary(results)}</p>
          <ul className="ws-add-rows">
            {results.map((row, index) => resultRow(row, index, onTrust))}
          </ul>
          <button type="button" className="btn alt sm" onClick={() => setResults(null)}>
            {t("workspaces.add.done")}
          </button>
        </div>
      ) : null}
    </div>
  );
}
