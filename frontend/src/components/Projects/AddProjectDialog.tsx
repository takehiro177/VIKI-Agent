import { type ReactElement, useEffect, useId, useRef, useState } from "react";
import type { ShellApi, WorkspaceJson } from "../../clients/app/shellApi";
import type { CommandState } from "../../commands";
import { t } from "../../i18n/t";
import { useModalFocus } from "../Dialog/useModalFocus";
import { AddFolders } from "./AddFolders";
import { GitHubClone, running, useProjectClone } from "./GitHubClone";
import "./Projects.css";

// The finished clone each window client last showed. Leaving Projects unmounts the dialog.
const shownClones = new WeakMap<ShellApi, string>();

export interface AddProjectDialogProps {
  open?: boolean;
  /** Undefined until the first workspace listing arrives. */
  projects?: WorkspaceJson[] | undefined;
  api: ShellApi | null;
  state: CommandState;
  /** Awaited after each registration, for the caller's capabilities and projects refresh. */
  onAdded: () => Promise<void>;
  /** Called with the new project's id from its Trust… or Remove from list… button; the dialog then calls `onClose`. */
  onTrust: (workspaceId: string) => void;
  onClose: () => void;
}

export function AddProjectDialog({
  open = true,
  projects,
  api,
  state,
  onAdded,
  onTrust,
  onClose,
}: AddProjectDialogProps): ReactElement | null {
  const observed = useProjectClone(api, open, projects ?? [], onAdded);
  // A finished clone the dialog showed is not shown again once the dialog has closed.
  const [seen, setSeen] = useState(() => api && shownClones.get(api));
  const latest = observed.status?.clone;
  const clone =
    observed.status && latest && latest.clone_id === seen
      ? { ...observed, status: { ...observed.status, clone: null } }
      : observed;
  const [source, setSource] = useState<"local" | "github" | null>(null);
  const github = source ? source === "github" : !!clone.status?.clone;
  useEffect(() => {
    if (!open) {
      setSource(null);
      setSeen(api && shownClones.get(api));
    } else if (api && github && latest && !running(latest)) {
      shownClones.set(api, latest.clone_id);
    }
  }, [api, open, github, latest]);
  const dialogRef = useRef<HTMLDivElement>(null);
  const noInitialFocus = useRef<HTMLElement>(null);
  const headingId = useId();
  useModalFocus({
    active: open,
    dialogRef,
    initialFocusRef: noInitialFocus,
    onDismiss: onClose,
  });

  if (!open) return null;
  function trust(id: string) {
    onTrust(id);
    onClose();
  }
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
        <div className="project-sources">
          <button
            type="button"
            className={github ? "btn alt sm" : "btn go sm"}
            aria-pressed={!github}
            onClick={() => setSource("local")}
          >
            {t("projects.add.local")}
          </button>
          <button
            type="button"
            className={github ? "btn go sm" : "btn alt sm"}
            aria-pressed={github}
            onClick={() => setSource("github")}
          >
            {t("projects.add.github")}
          </button>
        </div>
        <div hidden={github}>
          <AddFolders
            heading={t("projects.add.heading")}
            api={api}
            state={state}
            onAdded={onAdded}
            onTrust={trust}
          />
        </div>
        <div hidden={!github}>
          <GitHubClone
            api={api}
            visible={github}
            controller={clone}
            state={state}
            projects={projects}
            onTrust={trust}
          />
        </div>
        <div className="projects-dialog-actions">
          <button type="button" className="btn txt sm" onClick={onClose}>
            {t("projects.add.close")}
          </button>
        </div>
      </div>
    </div>
  );
}
