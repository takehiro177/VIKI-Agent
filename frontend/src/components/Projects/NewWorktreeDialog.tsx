/** New worktree: Project, Name, Start from (the current checkout or a branch), Also in,
 * Purpose and First message. Create hands the form to `onCreate`, or to `onCreateAcross` when other
 * projects are ticked under Also in, and closes at once; the pending rows, the refusal and the chat
 * belong to the caller. Also in makes the same branch, `viki/<name>`, from each project's current
 * checkout, so it is offered only with `onCreateAcross` and only while Start from is the current
 * checkout. The first message is only an unsent draft here and after: nothing in this file sends
 * it. */
import { type ReactElement, useId, useRef, useState } from "react";
import { t, tf } from "../../i18n/t";
import type { NewWorktreeForm } from "../../state/projects";
import { useReportUnsavedWork } from "../../state/unsavedWork";
import { isComposingKeydown } from "../Composer/ime";
import { useModalFocus } from "../Dialog/useModalFocus";
import "./Projects.css";

/** The server caps a name at 64 characters (the `invalid_name` refusal). */
const NAME_MAX = 64;

/** The server's rule for a worktree name (`worktrees.valid_name`): it starts with a lowercase
 * letter or digit, does not end in a dot, has no `..` and no `.lock` end, and its part before the
 * first dot is not a Windows device name (`con`, `com1`; any letter case). A name outside it is
 * stopped here, where the typed text is still on screen. */
const NAME_RULE = /^[a-z0-9](?:[a-z0-9._-]{0,62}[a-z0-9_-])?$/;
const DEVICE_NAMES = new Set([
  "CON",
  "PRN",
  "AUX",
  "NUL",
  ...Array.from({ length: 9 }, (_, i) => `COM${i + 1}`),
  ...Array.from({ length: 9 }, (_, i) => `LPT${i + 1}`),
]);

export function nameOk(name: string): boolean {
  return (
    NAME_RULE.test(name) &&
    !name.includes("..") &&
    !name.endsWith(".lock") &&
    !DEVICE_NAMES.has((name.split(".")[0] ?? "").toUpperCase())
  );
}

/** The nearest name the rule takes ("Fix Login Bug" is "fix-login-bug"), or null when none is left. */
function suggestion(name: string): string | null {
  const fixed = name
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/^[^a-z0-9]+/, "")
    .slice(0, NAME_MAX)
    .replace(/\.+$/, "");
  return fixed !== name && nameOk(fixed) ? fixed : null;
}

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
  /** Start from: a branch; without one, the current checkout. */
  base?: string | undefined;
  /** The projects ticked under Also in. */
  alsoIn?: readonly string[] | undefined;
  purpose?: string | undefined;
  firstMessage?: string | undefined;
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
}

export function NewWorktreeDialog({
  projects,
  start,
  onCreate,
  onCreateAcross,
  onClose,
}: NewWorktreeDialogProps): ReactElement {
  const [workspaceId, setWorkspaceId] = useState(
    projects.some((project) => project.workspaceId === start?.workspaceId)
      ? (start?.workspaceId ?? "")
      : (projects[0]?.workspaceId ?? ""),
  );
  const [name, setName] = useState(start?.name ?? "");
  const [fromBranch, setFromBranch] = useState(start?.base !== undefined);
  const [branch, setBranch] = useState(start?.base ?? "");
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set(start?.alsoIn));
  const [purpose, setPurpose] = useState(start?.purpose ?? "");
  const [firstMessage, setFirstMessage] = useState(start?.firstMessage ?? "");
  const dialogRef = useRef<HTMLDivElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const headingId = useId();
  const ids = {
    project: useId(),
    name: useId(),
    rule: useId(),
    purpose: useId(),
    message: useId(),
  };
  // The name is quick to type again; a purpose or a first message may not be.
  const written =
    purpose.trim() !== (start?.purpose ?? "").trim() ||
    firstMessage.trim() !== (start?.firstMessage ?? "").trim();
  useReportUnsavedWork("worktree", written);
  const dismiss = (): void => {
    if (!written || window.confirm(t("projects.new.discard"))) onClose();
  };
  useModalFocus({
    active: true,
    dialogRef,
    initialFocusRef: nameRef,
    onDismiss: dismiss,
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

  // The chosen project can be removed while the dialog is open: nothing is made until another is chosen.
  const removed = workspaceId !== "" && chosenProject === undefined;
  const typed = name.trim();
  const nameRefused = typed !== "" && !nameOk(typed);
  const fixed = nameRefused ? suggestion(typed) : null;
  const ready =
    chosenProject !== undefined &&
    typed !== "" &&
    !nameRefused &&
    (!fromBranch || branch.trim() !== "");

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
          value={removed ? "" : workspaceId}
          onChange={(event) => chooseProject(event.target.value)}
        >
          {removed ? (
            <option value="" disabled>
              {t("projects.new.choose_project")}
            </option>
          ) : null}
          {projects.map((project) => (
            <option key={project.workspaceId} value={project.workspaceId}>
              {project.name}
            </option>
          ))}
        </select>
        {removed ? (
          <p role="alert" className="projects-dialog-choice">
            {t("projects.new.project_removed")}
          </p>
        ) : null}
        <label htmlFor={ids.name}>{t("projects.new.name")}</label>
        <input
          id={ids.name}
          ref={nameRef}
          value={name}
          maxLength={NAME_MAX}
          placeholder={t("projects.new.name_hint")}
          aria-invalid={nameRefused}
          aria-describedby={nameRefused ? ids.rule : undefined}
          onChange={(event) => setName(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || isComposingKeydown(event.nativeEvent)) return;
            event.preventDefault();
            create();
          }}
        />
        {nameRefused ? (
          <>
            <p id={ids.rule} className="projects-dialog-choice">
              {t("projects.new.name_rule")}
            </p>
            {fixed !== null ? (
              <div>
                <button type="button" className="btn txt sm" onClick={() => setName(fixed)}>
                  {tf("projects.new.name_use", { name: fixed })}
                </button>
              </div>
            ) : null}
          </>
        ) : null}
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
          <button type="button" className="btn txt sm" onClick={dismiss}>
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
