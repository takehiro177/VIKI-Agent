import { useState } from "react";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import { type RootsApi, RootsApiError } from "../../clients/code/rootsApi";
import { t } from "../../i18n/t";
import { noteRoot, noteWorktree } from "../../state/sessionRoots";
import { shareable } from "../../state/sharedProjects";
import "./DraftProject.css";

type Choice = { folder: WorkspaceJson; status: "chosen" | "pending" | "unknown" };

export function draftProjectMatches(projects: readonly WorkspaceJson[], selected: WorkspaceJson) {
  return projects.some(
    (item) =>
      shareable(item) &&
      item.workspace_id === selected.workspace_id &&
      item.policy_revision === selected.policy_revision &&
      item.root_physical_id === selected.root_physical_id,
  );
}

/** Keep the chosen registration with the draft. A changed folder must be chosen again. */
export function useDraftProjects() {
  const [choices, setChoices] = useState(new Map<string, Choice>());
  function choose(key: string, folder?: WorkspaceJson, status: Choice["status"] = "chosen") {
    setChoices((old) => {
      const next = new Map(old);
      if (folder) next.set(key, { folder, status });
      else next.delete(key);
      return next;
    });
  }

  async function prepare(
    key: string,
    api: RootsApi | undefined,
    projects: readonly WorkspaceJson[],
  ) {
    const choice = choices.get(key);
    if (!choice) return;
    const { folder } = choice;
    if (!api?.startTask || !folder.root_physical_id) throw new RootsApiError("unavailable");
    const matches = draftProjectMatches(projects, folder);
    // An unconfirmed send is settled first: until then the pick is locked and can't be changed.
    if (!matches && choice.status !== "unknown") throw new RootsApiError("untrusted");
    choose(key, folder, "pending");
    // Branch names appear in Git and can be published. Keep the prompt private.
    const name = `chat-${key.replaceAll("-", "").slice(0, 12)}`;
    let unsure = choice.status === "unknown";
    try {
      if (unsure) {
        // A lost POST response might already have committed this draft's immutable root.
        // Reconcile on explicit Send without creating another tree or changing the destination.
        const [listing, trees] = await Promise.all([api.roots(), api.worktrees()]);
        const root = listing.roots.find((row) => row.session_id === key);
        const tree = trees.worktrees.find((row) => row.worktree_id === root?.worktree_id);
        // Neither is listed: the request never arrived, so it is sent again below. Should it
        // still get there, the server refuses the second one.
        unsure =
          root !== undefined ||
          trees.worktrees.some(
            (row) => row.workspace_id === folder.workspace_id && row.name === name,
          );
        if (unsure) {
          if (
            !root ||
            !tree ||
            root.workspace_id !== folder.workspace_id ||
            root.additional_workspace_ids?.length ||
            tree.workspace_id !== folder.workspace_id ||
            tree.state !== "ready" ||
            tree.name !== name
          )
            throw new Error("Unconfirmed worktree");
          noteWorktree(tree);
          noteRoot(root);
          choose(key);
          return;
        }
        if (!matches) throw new RootsApiError("untrusted");
      }
      const { root, worktrees } = await api.startTask({
        session_id: key,
        name,
        folders: [
          {
            workspace_id: folder.workspace_id,
            policy_revision: folder.policy_revision,
            root_physical_id: folder.root_physical_id,
          },
        ],
      });
      for (const tree of worktrees) noteWorktree(tree);
      noteRoot(root);
      choose(key);
    } catch (error) {
      if (
        unsure ||
        !(error instanceof RootsApiError) ||
        error.code === "unavailable" ||
        error.code === "session_exists" ||
        // On a resend, the first request may have taken the name after the lists were read.
        (error.code === "name_taken" && choice.status === "unknown")
      ) {
        choose(key, folder, "unknown");
        throw new Error("Unconfirmed worktree");
      }
      choose(key, folder);
      throw error;
    }
  }
  return { choices, choose, prepare };
}

export function DraftProject({
  choice,
  projects,
  current,
  onChange,
}: {
  choice: Choice | undefined;
  projects: readonly WorkspaceJson[];
  current: string;
  onChange: (folder?: WorkspaceJson) => void;
}) {
  const options = projects.filter((folder) => shareable(folder) && folder.root_physical_id);
  if (!choice && !options.length) return null;
  const selected = choice?.folder;
  const changed = selected && !draftProjectMatches(options, selected);
  return (
    <label className="draft-project">
      <span>Work in</span>
      <select
        value={changed ? "unavailable" : (selected?.workspace_id ?? "")}
        disabled={!!choice && choice.status !== "chosen"}
        title="Create a separate worktree on the first send, or stay in the current folder."
        onChange={(event) => {
          const id = event.currentTarget.value;
          const folder = options.find((item) => item.workspace_id === id);
          if (folder || !id) onChange(folder);
        }}
      >
        <option value="">{current}</option>
        {changed && (
          <option value="unavailable" disabled>
            {t("projects.draft.changed")}
          </option>
        )}
        {options.map((folder) => (
          <option key={folder.workspace_id} value={folder.workspace_id} title={folder.root}>
            {folder.name} · New worktree
          </option>
        ))}
      </select>
      {choice?.status === "pending" && <span role="status">Creating worktree…</span>}
    </label>
  );
}
