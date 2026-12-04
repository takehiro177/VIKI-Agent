/** Add project (design 1.2): a dialog over Projects that wraps AddFolders, the folder picker with
 * its typed-path fallback. A folder that was added but is not trusted keeps AddFolders' own
 * Trust… row; it hands the new id to `onTrust`, and the dialog then closes so the caller can open
 * the project's trust step. */
import { type ReactElement, useId, useRef } from "react";
import type { ShellApi } from "../../clients/app/shellApi";
import type { CommandState } from "../../commands";
import { t } from "../../i18n/t";
import { useModalFocus } from "../Dialog/useModalFocus";
import { AddFolders } from "./AddFolders";
import "./Projects.css";

export interface AddProjectDialogProps {
  api: ShellApi | null;
  state: CommandState;
  /** Awaited after each registration, for the caller's capabilities and projects refresh. */
  onAdded: () => Promise<void>;
  /** Called with the new project's id from its Trust… button; the dialog then calls `onClose`. */
  onTrust: (workspaceId: string) => void;
  onClose: () => void;
  restoreFocus?: () => HTMLElement | null;
}

export function AddProjectDialog({
  api,
  state,
  onAdded,
  onTrust,
  onClose,
  restoreFocus,
}: AddProjectDialogProps): ReactElement {
  const dialogRef = useRef<HTMLDivElement>(null);
  const noInitialFocus = useRef<HTMLElement>(null);
  const headingId = useId();
  useModalFocus({
    active: true,
    dialogRef,
    initialFocusRef: noInitialFocus,
    onDismiss: onClose,
    restoreFocus,
  });

  return (
    <div className="projects-dialog-backdrop">
      <div
        ref={dialogRef}
        className="projects-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={headingId}
      >
        <h2 id={headingId}>{t("projects.add")}</h2>
        <AddFolders
          heading={t("projects.add.heading")}
          api={api}
          state={state}
          onAdded={onAdded}
          onTrust={(workspaceId) => {
            onTrust(workspaceId);
            onClose();
          }}
        />
        <div className="projects-dialog-actions">
          <button type="button" className="btn txt sm" onClick={onClose}>
            {t("projects.add.close")}
          </button>
        </div>
      </div>
    </div>
  );
}
