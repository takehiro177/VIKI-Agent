/** Settings › Vault: the user's vault card, the other registered vaults and the Claude account
 * each vault's new chats run on, each its own part. A project's trust, sharing, account and
 * removal live on its page in Projects (`ProjectSettings`), not here. The page keeps the id
 * `workspaces` in the settings navigation. Backend refusal codes for these screens render
 * through `errors.workspaces.ts`, not from here. */
import type { ShellApi } from "../../clients/app/shellApi";
import { ShellApiError } from "../../clients/app/shellApi";
import type { CommandArg, CommandId } from "../../commands";
import { errorText, t } from "../../i18n/t";
import type { ShellSnapshot, ShellStore } from "../../state/shell";
import { ClaudeAccountPicks } from "./ClaudeAccountPicks";
import { accountPicking } from "./claudeAccounts";
import { OtherVaults } from "./OtherVaults";
import "./Pages.css";
import { VaultAutoSwitch } from "./VaultAutoSwitch";
import { VaultCard } from "./VaultCard";

export interface VaultPageProps {
  api: ShellApi | null;
  store: ShellStore;
  snapshot: ShellSnapshot;
  onCommand: (id: CommandId, arg?: CommandArg) => void;
}

export function VaultPage({ api, store, snapshot, onCommand }: VaultPageProps) {
  const listing = snapshot.workspaces;
  const vaults = (listing?.workspaces ?? []).filter((row) => row.kind === "vault");
  // Gated on the store's own status, never on `errors.workspaces` being non-empty: that code
  // stays populated through an in-flight retry (see state/shell.ts), which must not re-show a
  // banner the retry might be about to clear.
  const readFailed = snapshot.workspacesStatus === "error";
  // A quiet Refresh at the foot of the page, available whenever there is a listing to
  // re-read and the last read did not fail outright: the failure line below already offers its
  // own Refresh then, and the two must never both show at once.
  const canRefresh = listing !== null && !readFailed;

  function refresh(): void {
    void store.afterMutation(["capabilities", "workspaces"]);
  }

  // Offered only while this launch runs at least one account besides the default.
  const picking = accountPicking(store, snapshot);

  return (
    <section className="settings-page" aria-labelledby="workspaces-page-title">
      <h2 className="settings-page-title" id="workspaces-page-title">
        {t("settings.tab.workspaces")}
      </h2>
      <p className="settings-page-intro">{t("settings.vault.lead")}</p>

      {/* A failed first read must never render as if zero vaults were registered; a failed
          refresh or re-read keeps the stale parts on screen, with the line below saying the
          latest read did not land. */}
      {readFailed && listing === null ? null : (
        <>
          <section className="ws-page-section">
            <VaultCard api={api} store={store} snapshot={snapshot} onCommand={onCommand} />
            <VaultAutoSwitch store={store} snapshot={snapshot} />
            <OtherVaults api={api} store={store} snapshot={snapshot} />
            {canRefresh ? (
              <button type="button" className="btn txt sm ws-page-refresh" onClick={refresh}>
                {t("common.button.refresh")}
              </button>
            ) : null}
          </section>
          {picking !== null && vaults.length > 0 ? (
            <section className="ws-page-section" aria-labelledby="workspaces-accounts-title">
              <h3 id="workspaces-accounts-title">{t("settings.vault.account_heading")}</h3>
              <ClaudeAccountPicks
                picking={picking}
                rows={vaults.map((row) => ({
                  target: `workspace:${row.workspace_id}`,
                  label: row.name,
                }))}
                hint={t("settings.vault.account_hint")}
              />
            </section>
          ) : null}
        </>
      )}

      {readFailed ? (
        <p className="settings-state" role="status">
          {errorText(new ShellApiError(0, snapshot.errors.workspaces))}{" "}
          <button type="button" className="btn alt sm" onClick={refresh}>
            {t("common.button.refresh")}
          </button>
        </p>
      ) : null}
    </section>
  );
}
