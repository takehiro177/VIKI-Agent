/** New worktree (design 1.6): Project, Name, Start from (the current checkout or a branch), Purpose
 * and First message. Create hands the form to `onCreate` and closes at once; the pending row, the
 * refusal and the chat belong to the caller. The first message is only an unsent draft here and
 * after: nothing in this file sends it. */
import { type ReactElement, useId, useRef, useState } from "react";
import { t } from "../../i18n/t";
import type { NewWorktreeForm } from "../../state/projects";
import { isComposingKeydown } from "../Composer/ime";
import { useModalFocus } from "../Dialog/useModalFocus";
import "./Projects.css";

/** The server caps a name at 64 characters (the `invalid_name` refusal). */
const NAME_MAX = 64;

export interface NewWorktreeProject {
  workspaceId: string;
  name: string;
}

/** What to fill in when the dialog opens. A project that is not listed falls back to the first. */
export interface NewWorktreeStart {
  workspaceId?: string;
  name?: string;
  firstMessage?: string;
}

export interface NewWorktreeDialogProps {
  projects: readonly NewWorktreeProject[];
  start?: NewWorktreeStart | undefined;
  /** Called once on Create with the chosen project and the form; the dialog then calls `onClose`. */
  onCreate: (workspaceId: string, form: NewWorktreeForm) => void;
  onClose: () => void;
  restoreFocus?: () => HTMLElement | null;
}

export function NewWorktreeDialog({
  projects,
  start,
  onCreate,
  onClose,
  restoreFocus,
}: NewWorktreeDialogProps): ReactElement {
  const [workspaceId, setWorkspaceId] = useState(
    projects.some((project) => project.workspaceId === start?.workspaceId)
      ? (start?.workspaceId ?? "")
      : (projects[0]?.workspaceId ?? ""),
  );
  const [name, setName] = useState(start?.name ?? "");
  const [fromBranch, setFromBranch] = useState(false);
  const [branch, setBranch] = useState("");
  const [purpose, setPurpose] = useState("");
  const [firstMessage, setFirstMessage] = useState(start?.firstMessage ?? "");
  const dialogRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const headingId = useId();
  const ids = { project: useId(), name: useId(), purpose: useId(), message: useId() };
  useModalFocus({
    active: true,
    dialogRef,
    initialFocusRef: nameRef,
    onDismiss: onClose,
    restoreFocus,
  });

  const ready = workspaceId !== "" && name.trim() !== "" && (!fromBranch || branch.trim() !== "");

  function create(): void {
    if (!ready) return;
    const base = fromBranch ? branch.trim() : "";
    onCreate(workspaceId, {
      name: name.trim(),
      ...(base ? { base } : {}),
      ...(purpose.trim() ? { purpose: purpose.trim() } : {}),
      ...(firstMessage.trim() ? { firstMessage } : {}),
    });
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
        <h2 id={headingId}>{t("projects.new.title")}</h2>
        <label htmlFor={ids.project}>{t("projects.new.project")}</label>
        <select
          id={ids.project}
          value={workspaceId}
          onChange={(event) => setWorkspaceId(event.target.value)}
        >
          {projects.map((project) => (
            <option key={project.workspaceId} value={project.workspaceId}>
              {project.name}
            </option>
          ))}
        </select>
        <label htmlFor={ids.name}>{t("projects.new.name")}</label>
        <input
          id={ids.name}
          ref={nameRef}
          value={name}
          maxLength={NAME_MAX}
          placeholder={t("projects.new.name_hint")}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || isComposingKeydown(event.nativeEvent)) return;
            event.preventDefault();
            create();
          }}
        />
        <fieldset className="projects-dialog-start">
          <legend>{t("projects.new.start_from")}</legend>
          <label className="projects-dialog-choice">
            <input
              type="radio"
              name={`${ids.name}-start`}
              checked={!fromBranch}
              onChange={() => setFromBranch(false)}
            />
            {t("projects.new.start_head")}
          </label>
          <label className="projects-dialog-choice">
            <input
              type="radio"
              name={`${ids.name}-start`}
              checked={fromBranch}
              onChange={() => setFromBranch(true)}
            />
            {t("projects.new.start_branch")}
          </label>
          {fromBranch ? (
            <input
              aria-label={t("projects.new.start_branch")}
              value={branch}
              onChange={(event) => setBranch(event.target.value)}
            />
          ) : null}
        </fieldset>
        <label htmlFor={ids.purpose}>{t("projects.new.purpose")}</label>
        <input
          id={ids.purpose}
          value={purpose}
          onChange={(event) => setPurpose(event.target.value)}
        />
        <label htmlFor={ids.message}>{t("projects.new.first_message")}</label>
        <textarea
          id={ids.message}
          rows={3}
          value={firstMessage}
          onChange={(event) => setFirstMessage(event.target.value)}
        />
        <div className="projects-dialog-actions">
          <button type="button" className="btn txt sm" onClick={onClose}>
            {t("projects.new.cancel")}
          </button>
          <button type="button" className="btn go sm" disabled={!ready} onClick={create}>
            {t("projects.new.create")}
          </button>
        </div>
      </div>
    </div>
  );
}
