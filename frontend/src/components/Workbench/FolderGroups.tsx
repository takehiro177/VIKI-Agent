import { type FormEvent, useId, useState } from "react";
import { ShellApiError, type WorkspaceJson } from "../../clients/app/shellApi";
import type { Key } from "../../i18n/index";
import { errorText, t, tf } from "../../i18n/t";
import {
  type FolderGroup,
  GROUPS_KEY,
  groupNameProblem,
  MAX_GROUPS,
  MIN_TASK_FOLDERS,
  type WorkbenchGroups,
} from "./groupSettings";

/** Why a group's folder can't be selected now, as a catalog key, or null when it can. A folder
 * that is no longer registered is missing. */
export function folderProblem(folder: WorkspaceJson | undefined): Key | null {
  if (folder?.kind !== "code") return "groups.missing";
  if (folder.policy !== "ordinary") return "groups.not_trusted";
  if (!folder.root_available) return "groups.unavailable";
  if (!folder.persistent) return "groups.not_registered";
  return null;
}

/** A settings refusal in words: the field's own code when the server named this key. */
function failureWords(error: unknown): string {
  const failure = error instanceof ShellApiError ? error : new ShellApiError(0, "unavailable");
  const field = failure.fields[GROUPS_KEY];
  return field ? t(`field.${field}` as Key) : errorText(failure);
}

/** The saved groups: use one to fill the folder selection, rename or delete it, or save the
 * current selection as a new one. One write at a time, each applied to the newest saved list. */
export function FolderGroups({
  groups,
  folders,
  selectedIds,
  disabled,
  onUse,
}: {
  groups: WorkbenchGroups;
  folders: readonly WorkspaceJson[];
  /** The current selection, the primary folder first. */
  selectedIds: readonly string[];
  disabled: boolean;
  onUse(group: FolderGroup): void;
}) {
  const ids = useId();
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [status, setStatus] = useState("");
  const blocked = disabled || busy || groups.disabled;
  const saveProblem: string | null =
    selectedIds.length < MIN_TASK_FOLDERS
      ? t("groups.need_folders")
      : groups.groups.length >= MAX_GROUPS
        ? t("groups.full")
        : null;

  async function write(
    update: (current: readonly FolderGroup[]) => readonly FolderGroup[],
  ): Promise<boolean> {
    setBusy(true);
    setFailure(null);
    setStatus("");
    try {
      await groups.change(update);
      return true;
    } catch (error) {
      setFailure(failureWords(error));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (blocked || saveProblem !== null) return;
    const trimmed = name.trim();
    const problem = groupNameProblem(trimmed);
    if (problem !== null) {
      setFailure(t(`field.${problem}`));
      return;
    }
    const group = { id: crypto.randomUUID(), name: trimmed, workspace_ids: [...selectedIds] };
    if (await write((current) => [...current, group])) setName("");
  }

  async function rename(event: FormEvent) {
    event.preventDefault();
    if (blocked || renaming === null) return;
    const trimmed = renaming.name.trim();
    const problem = groupNameProblem(trimmed);
    if (problem !== null) {
      setFailure(t(`field.${problem}`));
      return;
    }
    const { id } = renaming;
    if (
      await write((current) =>
        current.map((group) => (group.id === id ? { ...group, name: trimmed } : group)),
      )
    )
      setRenaming(null);
  }

  const failureId = `${ids}-failure`;
  const saveHintId = `${ids}-save-hint`;
  return (
    <fieldset className="workbench-session-folders workbench-groups">
      <legend>{t("groups.title")}</legend>
      {groups.groups.length === 0 ? (
        <p className="code-reason">{t("groups.none")}</p>
      ) : (
        <ul>
          {groups.groups.map((group) => {
            const members = group.workspace_ids.map((id) =>
              folders.find((folder) => folder.workspace_id === id),
            );
            const usable = members.some((folder) => folderProblem(folder) === null);
            return (
              <li key={group.id} className="workbench-group">
                {renaming?.id === group.id ? (
                  <form className="workbench-group-row" onSubmit={(event) => void rename(event)}>
                    <label>
                      {tf("groups.rename_field", { name: group.name })}
                      <input
                        value={renaming.name}
                        disabled={blocked}
                        aria-describedby={failure !== null ? failureId : undefined}
                        onChange={(event) =>
                          setRenaming({ id: group.id, name: event.target.value })
                        }
                      />
                    </label>
                    <button type="submit" className="btn alt sm" disabled={blocked}>
                      {t("groups.rename_save")}
                    </button>
                    <button
                      type="button"
                      className="btn txt sm"
                      disabled={busy}
                      onClick={() => setRenaming(null)}
                    >
                      {t("groups.cancel")}
                    </button>
                  </form>
                ) : (
                  <div className="workbench-group-row">
                    <strong>{group.name}</strong>
                    <button
                      type="button"
                      className="btn alt sm"
                      aria-label={tf("groups.use_label", { name: group.name })}
                      disabled={blocked || !usable}
                      onClick={() => {
                        onUse(group);
                        setStatus(tf("groups.applied", { name: group.name }));
                      }}
                    >
                      {t("groups.use")}
                    </button>
                    <button
                      type="button"
                      className="btn txt sm"
                      aria-label={tf("groups.rename_label", { name: group.name })}
                      disabled={blocked}
                      onClick={() => {
                        setFailure(null);
                        setRenaming({ id: group.id, name: group.name });
                      }}
                    >
                      {t("groups.rename")}
                    </button>
                    <button
                      type="button"
                      className="btn txt sm"
                      aria-label={tf("groups.delete_label", { name: group.name })}
                      disabled={blocked}
                      onClick={() =>
                        void write((current) => current.filter((item) => item.id !== group.id))
                      }
                    >
                      {t("groups.delete")}
                    </button>
                  </div>
                )}
                <ol className="workbench-group-folders">
                  {members.map((folder, index) => {
                    const problem = folderProblem(folder);
                    return (
                      // A group holds each id once, so the id is a stable key.
                      <li key={group.workspace_ids[index]}>
                        {folder ? folder.name : t("groups.missing")}
                        {folder && problem !== null && <span className="chip">{t(problem)}</span>}
                        {!folder && <span className="code-reason">{t("groups.missing_note")}</span>}
                      </li>
                    );
                  })}
                </ol>
              </li>
            );
          })}
        </ul>
      )}
      <form className="workbench-group-row" onSubmit={(event) => void save(event)}>
        <label>
          {t("groups.name")}
          <input
            value={name}
            disabled={blocked}
            aria-describedby={failure !== null ? failureId : undefined}
            onChange={(event) => setName(event.target.value)}
          />
        </label>
        <button
          type="submit"
          className="btn alt sm"
          disabled={blocked || saveProblem !== null}
          aria-describedby={saveProblem !== null ? saveHintId : undefined}
        >
          {busy ? t("groups.saving") : t("groups.save")}
        </button>
        {saveProblem !== null && (
          <span id={saveHintId} className="code-reason">
            {saveProblem}
          </span>
        )}
      </form>
      {failure !== null && (
        <p id={failureId} role="alert" className="worktrees-refusal">
          {failure}
        </p>
      )}
      <p role="status" className="code-reason">
        {status}
      </p>
    </fieldset>
  );
}
