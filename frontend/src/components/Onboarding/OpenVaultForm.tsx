/**
 * The "Open a folder" form: one path field, new folders registered `existing_readonly`. On success the
 * inspection is rendered through the `renderInspection` render prop the Settings PolicyPanel
 * supplies — this form never imports a Settings file — then the folder is selected through the
 * same guarded switch as Create.
 */
import { type ReactElement, type ReactNode, useRef, useState, useSyncExternalStore } from "react";
import {
  type PolicyInspection,
  pendingVaultId,
  type ShellApi,
  ShellApiError,
} from "../../clients/app/shellApi";
import { errorText, t } from "../../i18n/t";
import type { ShellStore } from "../../state/shell";
import { PathForm } from "./PathForm";
import { UseAcknowledgement } from "./UseAcknowledgement";
import {
  ambiguousFailure,
  fieldMessage,
  unionAcknowledgements,
  useEscapeBack,
  useSelectAfterVaultAction,
} from "./useVaultAction";

export interface OpenVaultFormProps {
  api: ShellApi;
  store: ShellStore;
  initialPath?: string | undefined;
  onBack: () => void;
  onDone: () => void;
  onGoToWorkspaces: () => void;
  renderInspection: (inspection: PolicyInspection, workspaceId: string) => ReactNode;
}

type Refusal =
  | { kind: "field"; message: string }
  | { kind: "stalled"; workspaceId: string }
  | { kind: "recreated"; message: string }
  | { kind: "form"; message: string; retryId: string | null };

function classify(error: ShellApiError, commandId: string | null): Refusal {
  const pending = pendingVaultId(error);
  if (pending !== null) return { kind: "stalled", workspaceId: pending };
  if (error.status === 409 && error.code === "protected_recreated")
    return { kind: "recreated", message: fieldMessage(error) };
  // 429 is the backend saying try again later; ambiguousFailure (status 0 apart from the
  // client's own invalid_input, any 5xx, or 408) is the client not knowing whether the write
  // landed at all — a dropped connection or a timed-out POST may have completed on the server.
  // Both get the same form-level, same-command-id retry rather than a false accusation against
  // the one path field.
  if (error.status === 429 || ambiguousFailure(error))
    return { kind: "form", message: fieldMessage(error), retryId: commandId };
  return { kind: "field", message: fieldMessage(error) };
}

export function OpenVaultForm({
  api,
  store,
  initialPath,
  onBack,
  onDone,
  onGoToWorkspaces,
  renderInspection,
}: OpenVaultFormProps): ReactElement {
  const [path, setPath] = useState(initialPath ?? "");
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [opened, setOpened] = useState<{
    workspaceId: string;
    inspection: PolicyInspection;
  } | null>(null);
  const [released, setReleased] = useState(false);
  const busy = useRef(false);
  const select = useSelectAfterVaultAction(api, store);
  const listed = useSyncExternalStore(store.subscribe, store.getSnapshot).workspaces?.workspaces;
  useEscapeBack(onBack, submitting || select.outcome?.kind === "pending");

  // An ordinary retry (including Enter) replays only the same request. Neither confirmation
  // nor cancellation carries over to a retry, even if we lost the reply.
  async function submit(action: "open" | "cancel" | "replace" = "open"): Promise<void> {
    if (path === "" || busy.current) return;
    if (action === "replace" && refusal?.kind !== "recreated") return;
    const cancelId =
      action === "cancel" && refusal?.kind === "stalled" ? refusal.workspaceId : null;
    if (action === "cancel" && cancelId === null) return;
    const commandId = (refusal?.kind === "form" ? refusal.retryId : null) ?? crypto.randomUUID();
    busy.current = true;
    setSubmitting(true);
    setRefusal(null);
    try {
      if (cancelId !== null) {
        try {
          await api.cancelBootstrap(crypto.randomUUID(), cancelId);
        } catch (error) {
          const failure =
            error instanceof ShellApiError ? error : new ShellApiError(0, "unavailable");
          setRefusal({ kind: "field", message: fieldMessage(failure) });
          return;
        }
        setReleased(true);
      }
      const result =
        action === "replace"
          ? await api.openVault(commandId, path, true)
          : await api.openVault(commandId, path);
      setOpened({ workspaceId: result.workspace.workspace_id, inspection: result.inspection });
      select.run(result.workspace.workspace_id);
    } catch (error) {
      const shellError =
        error instanceof ShellApiError ? error : new ShellApiError(0, "unavailable");
      setRefusal(classify(shellError, action === "replace" ? null : commandId));
    } finally {
      busy.current = false;
      setReleased(false);
      setSubmitting(false);
    }
  }

  if (opened !== null) {
    // Bound to a local const so the narrowing below (`outcome.kind === "needs_ack"`) still holds
    // inside the onUse closure: a property access through `select.outcome` would not.
    const outcome = select.outcome;
    // The panel below can change the policy, which the list then shows.
    const policy =
      listed?.find((row) => row.workspace_id === opened.workspaceId)?.policy ??
      opened.inspection.policy;
    return (
      <div className="onboarding-form" data-region="open-vault-result">
        <p>
          {policy === "protected"
            ? t("onboarding.open.protected")
            : policy === "ordinary"
              ? t("onboarding.open.ordinary")
              : t("onboarding.open.registered_readonly")}
        </p>
        {renderInspection(opened.inspection, opened.workspaceId)}
        {outcome === null || outcome.kind === "pending" ? (
          <p role="status" aria-live="polite">
            {t("onboarding.select.selecting")}
          </p>
        ) : outcome.kind === "done" ? (
          <div role="status" aria-live="polite">
            {outcome.restartRequired ? <p>{t("onboarding.select.restart_required")}</p> : null}
            <button type="button" className="btn go" onClick={onDone}>
              {t("shell.nav.back_to_chat")}
            </button>
          </div>
        ) : outcome.kind === "needs_ack" ? (
          <UseAcknowledgement
            required={outcome.required}
            busy={false}
            onUse={() =>
              select.run(
                outcome.workspaceId,
                unionAcknowledgements(outcome.acknowledged, outcome.required),
              )
            }
          />
        ) : (
          <div role="alert">
            <p>{t("onboarding.select.failed_registered")}</p>
            <p>{errorText(outcome.error)}</p>
            <button type="button" className="btn alt" onClick={onGoToWorkspaces}>
              {t("onboarding.select.go_to_workspaces")}
            </button>
          </div>
        )}
      </div>
    );
  }

  return (
    <form
      className="onboarding-form"
      aria-label={t("cmd.workspace.open")}
      aria-busy={submitting}
      onSubmit={(event) => event.preventDefault()}
    >
      <button
        type="button"
        className="btn txt"
        aria-disabled={submitting}
        onClick={() => {
          if (submitting) return;
          onBack();
        }}
      >
        {t("onboarding.back")}
      </button>
      <h2>{t("cmd.workspace.open")}</h2>

      <PathForm
        id="open-path"
        label={t("onboarding.open.path_label")}
        value={path}
        onChange={(value) => {
          if (busy.current || value === path) return;
          // Keep Retry available for a transport error. A different path needs a fresh command.
          setRefusal((previous) =>
            previous?.kind === "form" ? { ...previous, retryId: null } : null,
          );
          setPath(value);
        }}
        onEnter={() => void submit()}
        browse
        error={refusal?.kind === "field" ? refusal.message : undefined}
        disabled={submitting}
      />

      {released ? <p role="status">{t("onboarding.open.released")}</p> : null}
      {refusal?.kind === "stalled" || refusal?.kind === "recreated" ? (
        <div role="alert" className="onboarding-stalled">
          <p>{refusal.kind === "stalled" ? t("onboarding.open.stalled") : refusal.message}</p>
          <button
            type="button"
            className="btn alt"
            disabled={submitting}
            onClick={() => void submit(refusal.kind === "stalled" ? "cancel" : "replace")}
          >
            {refusal.kind === "stalled"
              ? t("onboarding.open.cancel_stalled")
              : t("onboarding.open.confirm_recreated")}
          </button>
        </div>
      ) : null}
      {refusal?.kind === "form" ? (
        <div role="alert" className="onboarding-form-error">
          <p>{refusal.message}</p>
          <button
            type="button"
            className="btn go"
            aria-disabled={submitting}
            onClick={() => {
              if (submitting) return;
              void submit();
            }}
          >
            {t("common.button.retry")}
          </button>
        </div>
      ) : null}

      <button
        type="button"
        className="btn go"
        aria-disabled={submitting || path === ""}
        onClick={() => {
          if (submitting || path === "") return;
          void submit();
        }}
      >
        {t("onboarding.open.submit")}
      </button>
    </form>
  );
}
