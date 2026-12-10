/** The Bots work on their own switch of Settings › Vault: on by default for the open vault; the
 * list `bots.manual_vaults` names the vaults switched off. The switch needs the open vault to be
 * registered, persistent, not mid-setup and ordinary or protected; any other vault shows it off
 * and disabled. It shows on only when `vaultAutoOn` says so, as App's card line and Settings ›
 * Bots do. */
import { type ReactElement, useId, useState } from "react";
import { ShellApiError, type WorkspaceJson } from "../../clients/app/shellApi";
import type { CommandState } from "../../commands";
import { errorText, t } from "../../i18n/t";
import type { ShellSnapshot, ShellStore } from "../../state/shell";
import { describedBy, ReasonHint, reasonTitle } from "./ReasonHint";
import "./Settings.css";

const MANUAL_KEY = "bots.manual_vaults";

type VaultAutoSnapshot = Pick<ShellSnapshot, "settings" | "workspaces">;

/** Whether `row` is a vault the switch applies to: registered, persistent, ordinary or protected
 * and not mid-setup, in a window that is not chat-only. */
function eligibleVault(snapshot: VaultAutoSnapshot, row: WorkspaceJson): boolean {
  return (
    snapshot.workspaces?.chat_only === false &&
    row.kind === "vault" &&
    row.persistent &&
    (row.policy === "ordinary" || row.policy === "protected") &&
    row.bootstrap !== "pending"
  );
}

/** The ids in the effective `bots.manual_vaults`, or null when it can't be read: the server's
 * `"!unreadable"` for a stored list it refused, or anything but a JSON array of strings. A value
 * not sent at all is the default, none. */
function manualIds(effective: unknown): string[] | null {
  if (effective === undefined) return [];
  if (typeof effective !== "string") return null;
  try {
    const parsed: unknown = JSON.parse(effective);
    return Array.isArray(parsed) && parsed.every((id) => typeof id === "string") ? parsed : null;
  } catch {
    return null;
  }
}

/** Whether vault `vaultId`'s Bots work on their own, as the server would answer: the vault is
 * eligible, the settings are loaded and writable, `bots.manual_vaults` reads as a list and doesn't
 * name it. Anything unknown is off. */
export function vaultAutoOn(snapshot: VaultAutoSnapshot, vaultId: string | undefined): boolean {
  const row = snapshot.workspaces?.workspaces.find((item) => item.workspace_id === vaultId);
  if (row === undefined || !eligibleVault(snapshot, row)) return false;
  if (snapshot.settings === null || snapshot.settings.read_only) return false;
  const listed = manualIds(snapshot.settings.effective[MANUAL_KEY]);
  return listed !== null && !listed.includes(row.workspace_id);
}

export function VaultAutoSwitch({
  store,
  snapshot,
}: {
  store: ShellStore;
  snapshot: ShellSnapshot;
}): ReactElement | null {
  const ids = useId();
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState<ShellApiError | null>(null);

  const activeId = snapshot.capabilities?.workspace.active?.id;
  const row = snapshot.workspaces?.workspaces.find(
    (workspace) => workspace.workspace_id === activeId && workspace.kind === "vault",
  );
  if (row === undefined) return null;

  const eligible = eligibleVault(snapshot, row);
  // An unreadable list shows the switch off; switching on replaces it with a readable one.
  const stored = manualIds(snapshot.settings?.effective[MANUAL_KEY]) ?? [];
  const checked = vaultAutoOn(snapshot, row.workspace_id);
  const reason =
    writing || snapshot.settings === null || snapshot.settings.read_only
      ? "error.read_only"
      : !eligible
        ? "settings.vault.auto_why"
        : null;
  const state: CommandState = { enabled: reason === null, reason };
  const reasonId = `${ids}-reason`;
  const titleId = `${ids}-title`;
  const descId = `${ids}-desc`;

  async function toggle(): Promise<void> {
    if (!state.enabled) return;
    const rest = stored.filter((other) => other !== row?.workspace_id);
    const next = checked ? [...rest, row?.workspace_id ?? ""] : rest;
    setWriting(true);
    setError(null);
    try {
      await store.patch({ [MANUAL_KEY]: JSON.stringify(next.sort()) });
    } catch (caught) {
      setError(caught instanceof ShellApiError ? caught : new ShellApiError(0, "unavailable"));
    } finally {
      setWriting(false);
    }
  }

  return (
    <section className="settings-card">
      <div className="settings-card-head">
        <h3 id={titleId}>{t("settings.vault.auto")}</h3>
        <input
          type="checkbox"
          role="switch"
          className="settings-switch"
          checked={checked}
          aria-checked={checked}
          aria-disabled={!state.enabled}
          aria-labelledby={titleId}
          aria-describedby={[descId, describedBy(reasonId, state)].filter(Boolean).join(" ")}
          title={reasonTitle(state)}
          onChange={() => void toggle()}
        />
      </div>
      <ReasonHint id={reasonId} state={state} />
      <p className="settings-row-desc" id={descId}>
        {t("settings.vault.auto_desc")}
      </p>
      {error !== null ? (
        <p className="settings-error" role="alert">
          {errorText(error)}
        </p>
      ) : null}
    </section>
  );
}
