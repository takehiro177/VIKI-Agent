/** The vault card: the user's one vault — its name, policy and path when a registered
 * row backs it — plus Change vault…/New vault…/Details. Name falls back from the registered row
 * matching the active id, to the capabilities summary when that id is active but not (yet) a row
 * (an unregistered override), to "Chat only" when the active summary is itself the shared
 * scratch (`kind === "scratch"`, `OtherVaults.tsx`'s own test for the same fact). Change vault…
 * uses the same native dialog and selection checks as the setup guide. */
import { type ReactElement, useEffect, useState } from "react";
import type { ActiveSummary, ShellApi, WorkspaceJson } from "../../clients/app/shellApi";
import { ShellApiError } from "../../clients/app/shellApi";
import type { CommandArg, CommandId } from "../../commands";
import { commandFor } from "../../commands";
import { errorText, t } from "../../i18n/t";
import type { ShellSnapshot, ShellStore } from "../../state/shell";
import { seenOf } from "../../state/vaultUpdates";
import { useFolderPicker } from "../Onboarding/FolderPicker";
import { UseAcknowledgement } from "../Onboarding/UseAcknowledgement";
import { unionAcknowledgements, useSelectAfterVaultAction } from "../Onboarding/useVaultAction";
import "./Pages.css";
import { PolicyPanel } from "./PolicyPanel";
import { describedBy, ReasonHint, reasonTitle } from "./ReasonHint";
import "./VaultCard.css";

export interface VaultCardProps {
  api: ShellApi | null;
  store: ShellStore;
  snapshot: ShellSnapshot;
  onCommand: (id: CommandId, arg?: CommandArg) => void;
}

type VaultSource = WorkspaceJson | ActiveSummary;

/** The former Workspaces page's own `policyChip`, generalised to the one shape it actually needs
 * (`WorkspaceJson` and `ActiveSummary` both carry `kind`/`policy`), since that function is not
 * exported and this card can show either a full row or just the capabilities summary. */
function policyChip(source: Pick<VaultSource, "kind" | "policy">): string {
  const { policy } = source;
  if (source.kind === "code" && policy !== "protected") {
    return t(
      policy === "ordinary" ? "workspaces.code.chip.trusted" : "workspaces.code.chip.untrusted",
    );
  }
  return t(`workspaces.policy.${policy}`);
}

export function VaultCard({ api, store, snapshot, onCommand }: VaultCardProps): ReactElement {
  const picker = useFolderPicker();
  // The hook requires a non-null client; `changeVault` below never calls `select.run` while
  // `api` is null, so the cast is safe even though this card (like VaultPage) can render
  // before the shell API exists.
  const select = useSelectAfterVaultAction(api as ShellApi, store);
  const [picking, setPicking] = useState(false);
  const [openFailure, setOpenFailure] = useState<{ error: ShellApiError; path: string } | null>(
    null,
  );
  const [detailsOpen, setDetailsOpen] = useState(false);
  const [starterNotify, setStarterNotify] = useState(false);

  const capabilities = snapshot.capabilities;
  const listing = snapshot.workspaces;
  const workspaces = listing?.workspaces ?? [];
  const activeSummary = capabilities?.workspace.active ?? null;
  const activeId = activeSummary?.id ?? null;
  const activeRow =
    activeId !== null
      ? workspaces.find((workspace) => workspace.workspace_id === activeId)
      : undefined;
  // The scratch placeholder is never a presentable "name" (OtherVaults.tsx's own `showChatOnly`
  // reads the same `kind !== "scratch"` fact for the same reason).
  const realActive =
    activeSummary !== null && activeSummary.kind !== "scratch" ? activeSummary : null;
  const source: VaultSource | null = activeRow ?? realActive;
  const name = source !== null ? source.name : t("workspaces.other.chat_only");

  // The vault to ask a starter plan for. The effect depends on this id, so a listing that arrives
  // late is picked up and a refresh that leaves it the same does not read the plan again.
  const starterId =
    activeRow !== undefined && activeRow.kind === "vault" && activeRow.bootstrap !== "pending"
      ? activeRow.workspace_id
      : null;
  // A hand-built vault is compared from the version saved for it. Dismiss does not clear the line.
  const base =
    starterId === null ? undefined : seenOf(snapshot.settings?.effective, starterId).base;
  useEffect(() => {
    setStarterNotify(false);
    const starter = api?.starterPlan;
    if (starter === undefined || starterId === null) return;
    let cancelled = false;
    (base === undefined ? starter(starterId) : starter(starterId, base)).then(
      (plan) => {
        if (!cancelled) setStarterNotify(plan.notify);
      },
      () => {
        // Errors render nothing: the badge just stays hidden.
      },
    );
    return () => {
      cancelled = true;
    };
  }, [api, starterId, base]);

  const selectedId = listing?.selected_id ?? null;
  const inspectedId = source === null ? selectedId : activeId;

  const openState = commandFor("workspace.open", snapshot);
  const createState = commandFor("workspace.create", snapshot);
  const busy = picking || select.outcome?.kind === "pending";
  // Bound to a local const so the narrowing holds inside the onUse closure below: a property
  // access through `select.outcome` would not (the same reason OpenVaultForm does this).
  const ackOutcome = select.outcome?.kind === "needs_ack" ? select.outcome : null;

  /** Open the picked folder, or `recreated`: one the user confirmed takes a deleted protected
   * vault's place. */
  async function changeVault(recreated?: string): Promise<void> {
    if (api === null) return;
    if (picker === null) return;
    setOpenFailure(null);
    setPicking(true);
    let path = recreated;
    try {
      path ??= (await picker.pick(t("workspaces.vault.pick_title"), false))[0];
      if (path === undefined) return;
      const result = await (recreated === undefined
        ? api.openVault(crypto.randomUUID(), path)
        : api.openVault(crypto.randomUUID(), path, true));
      select.run(result.workspace.workspace_id);
    } catch (error) {
      setOpenFailure({
        error: error instanceof ShellApiError ? error : new ShellApiError(0, "unavailable"),
        path: path ?? "",
      });
    } finally {
      setPicking(false);
    }
  }

  return (
    <div className="ws-vault">
      <h3 className="lbl">{t("workspaces.vault.heading")}</h3>
      <div className="settings-card">
        <div className="settings-card-head">
          <svg
            className="ico ws-vault-icon"
            width="16"
            height="16"
            viewBox="0 0 16 16"
            aria-hidden="true"
          >
            <path d="M2 5.3C2 4.6 2.6 4 3.3 4h2.8c.4 0 .7.1 1 .4l.7.7h4.9c.7 0 1.3.6 1.3 1.3v4.9c0 .7-.6 1.3-1.3 1.3H3.3C2.6 12.6 2 12 2 11.3V5.3Z" />
          </svg>
          <span className="settings-card-title">{name}</span>
          {source !== null ? <span className="chip dim">{policyChip(source)}</span> : null}
          {source !== null ? (
            <span className="settings-pill" data-tone="ready">
              {t("workspaces.active")}
            </span>
          ) : null}
        </div>
        {starterNotify ? <p className="settings-note">{t("settings.starter.badge")}</p> : null}
        {activeRow !== undefined ? (
          <div className="mono workspace-root">{activeRow.root}</div>
        ) : null}

        <div className="settings-actions">
          <button
            type="button"
            className="btn alt sm"
            aria-disabled={!openState.enabled || busy}
            aria-describedby={describedBy("vault-change-reason", openState)}
            title={reasonTitle(openState)}
            onClick={() => {
              if (openState.enabled && !busy) void changeVault();
            }}
          >
            {t("workspaces.vault.change")}
          </button>
          <ReasonHint id="vault-change-reason" state={openState} />
          <button
            type="button"
            className="btn alt sm"
            aria-disabled={!createState.enabled}
            aria-describedby={describedBy("vault-new-reason", createState)}
            title={reasonTitle(createState)}
            onClick={() => {
              if (createState.enabled) onCommand("workspace.create");
            }}
          >
            {t("workspaces.vault.new")}
          </button>
          <ReasonHint id="vault-new-reason" state={createState} />
          {inspectedId !== null ? (
            <button
              type="button"
              className="btn alt sm"
              aria-expanded={detailsOpen}
              onClick={() => setDetailsOpen((open) => !open)}
            >
              {t("workspaces.vault.details")}
            </button>
          ) : null}
        </div>

        {select.outcome?.kind === "pending" ? (
          <p role="status">{t("onboarding.select.selecting")}</p>
        ) : null}
        {select.outcome?.kind === "done" ? (
          <p role="status">
            {select.outcome.restartRequired
              ? t("common.workspace.restart_required")
              : t("workspaces.select.already_active")}
          </p>
        ) : null}
        {select.outcome?.kind === "failed" ? (
          <p className="settings-error" role="alert">
            {errorText(select.outcome.error)}
          </p>
        ) : null}
        {/* A folder refused since then has the card: the button below would use the earlier one. */}
        {ackOutcome !== null && openFailure === null ? (
          <UseAcknowledgement
            required={ackOutcome.required}
            busy={busy}
            onUse={() =>
              select.run(
                ackOutcome.workspaceId,
                unionAcknowledgements(ackOutcome.acknowledged, ackOutcome.required),
              )
            }
          />
        ) : null}
        {openFailure !== null ? (
          <div role="alert">
            <p className="settings-error">{errorText(openFailure.error)}</p>
            {openFailure.error.code === "protected_recreated" ? (
              <button
                type="button"
                className="btn alt sm"
                disabled={busy}
                onClick={() => void changeVault(openFailure.path)}
              >
                {t("onboarding.open.confirm_recreated")}
              </button>
            ) : null}
          </div>
        ) : null}

        {detailsOpen && inspectedId !== null ? (
          <PolicyPanel
            workspaceId={inspectedId}
            api={api}
            workspaces={workspaces}
            onChanged={() => void store.refreshWorkspaces()}
          />
        ) : null}
      </div>
    </div>
  );
}
