/** New worktree (design 1.6): Project, Name, Start from (the current checkout or a branch), Also in,
 * Purpose and First message. Create hands the form to `onCreate`, or to `onCreateAcross` when other
 * projects are ticked under Also in, and closes at once; the pending rows, the refusal and the chat
 * belong to the caller. Also in makes the same branch, `viki/<name>`, from each project's current
 * checkout, so it is offered only with `onCreateAcross` and only while Start from is the current
 * checkout. The first message is only an unsent draft here and after: nothing in this file sends
 * it. */
import { type ReactElement, useId, useRef, useState } from "react";
import { t, tf } from "../../i18n/t";
import type { NewWorktreeForm } from "../../state/projects";
import { isComposingKeydown } from "../Composer/ime";
import { useModalFocus } from "../Dialog/useModalFocus";
import "./Projects.css";

/** The server caps a name at 64 characters (the `invalid_name` refusal). */
const NAME_MAX = 64;

/** One task makes trees in at most 8 projects: the chosen one and 7 others (`rootsApi.startTask`). */
const MAX_OTHERS = 7;

export interface NewWorktreeProject {
  workspaceId: string;
  name: string;
  /** The base's name from the project's last git read ("origin/main"). */
  base?: string | null | undefined;
  /** The base's remote from the same read; the default Start from reads "{base}, fetched now"
   * only when both are set (a local base is not fetched). */
  baseRemote?: string | null | undefined;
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
  /** Called once on Create instead of `onCreate` when other projects are ticked: the chosen
   * project first, then the ticked ones in list order. Without it the dialog has no Also in. */
  onCreateAcross?: ((workspaceIds: readonly string[], form: NewWorktreeForm) => void) | undefined;
  onClose: () => void;
  restoreFocus?: () => HTMLElement | null;
}

export function NewWorktreeDialog({
  projects,
  start,
  onCreate,
  onCreateAcross,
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
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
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

  const chosenProject = projects.find((project) => project.workspaceId === workspaceId);
  const baseName = chosenProject?.baseRemote ? chosenProject.base : null;
  const others = projects.filter((project) => project.workspaceId !== workspaceId);
  const alsoIn = onCreateAcross && !fromBranch;
  const chosen = alsoIn ? others.filter((project) => ticked.has(project.workspaceId)) : [];
  // Past the cap the unticked boxes are off; with no box left to turn off there is no reason to say it.
  const atCap = chosen.length >= MAX_OTHERS && others.length > chosen.length;

  function chooseProject(id: string): void {
    setWorkspaceId(id);
    setTicked((current) => new Set([...current].filter((tick) => tick !== id)));
  }

  function toggle(id: string, on: boolean): void {
    setTicked((current) => {
      const next = new Set(current);
      if (on) next.add(id);
      else next.delete(id);
      return next;
    });
  }

  const ready = workspaceId !== "" && name.trim() !== "" && (!fromBranch || branch.trim() !== "");

  function create(): void {
    if (!ready) return;
    const base = fromBranch ? branch.trim() : "";
    const form: NewWorktreeForm = {
      name: name.trim(),
      ...(base ? { base } : {}),
      ...(purpose.trim() ? { purpose: purpose.trim() } : {}),
      ...(firstMessage.trim() ? { firstMessage } : {}),
    };
    if (onCreateAcross && chosen.length > 0)
      onCreateAcross([workspaceId, ...chosen.map((project) => project.workspaceId)], form);
    else onCreate(workspaceId, form);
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
          onChange={(event) => chooseProject(event.target.value)}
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
            {baseName
              ? tf("projects.new.start_fetched", { base: baseName })
              : t("projects.new.start_head")}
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
        {alsoIn ? (
          <fieldset className="projects-dialog-start">
            <legend>{t("projects.also_in")}</legend>
            {others.length === 0 ? (
              <p className="projects-dialog-choice">{t("projects.also_in.none")}</p>
            ) : (
              others.map((project) => (
                <label key={project.workspaceId} className="projects-dialog-choice">
                  <input
                    type="checkbox"
                    checked={ticked.has(project.workspaceId)}
                    disabled={atCap && !ticked.has(project.workspaceId)}
                    onChange={(event) => toggle(project.workspaceId, event.target.checked)}
                  />
                  {project.name}
                </label>
              ))
            )}
            {atCap ? <p className="projects-dialog-choice">{t("projects.also_in.cap")}</p> : null}
            {chosen.length > 0 ? (
              <p className="projects-dialog-choice">
                {tf("projects.also_in.branch", { branch: `viki/${name.trim()}` })}
              </p>
            ) : null}
          </fieldset>
        ) : null}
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
