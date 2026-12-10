/** The Bots work on their own switch of Settings › Vault: on by default for the open vault; the
 * list `bots.manual_vaults` names the vaults switched off. The switch needs the open vault to be
 * registered, persistent, not mid-setup and ordinary or protected; any other vault shows it off
 * and disabled. */
import { type ReactElement, useId, useState } from "react";
import { ShellApiError } from "../../clients/app/shellApi";
import type { CommandState } from "../../commands";
import { errorText, t } from "../../i18n/t";
import { sharedIds } from "../../state/sharedProjects";
import type { ShellSnapshot, ShellStore } from "../../state/shell";
import { describedBy, ReasonHint, reasonTitle } from "./ReasonHint";
import "./Settings.css";

const MANUAL_KEY = "bots.manual_vaults";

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

  const eligible =
    snapshot.workspaces?.chat_only === false &&
    row.persistent &&
    (row.policy === "ordinary" || row.policy === "protected") &&
    row.bootstrap !== "pending";
  const stored = sharedIds(snapshot.settings?.effective[MANUAL_KEY]);
  const checked = eligible && !stored.includes(row.workspace_id);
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
