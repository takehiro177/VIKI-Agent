import * as Dropdown from "@radix-ui/react-dropdown-menu";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { WorktreeJson } from "../../clients/code/rootsApi";
import { t, tf } from "../../i18n/t";

/** Where a terminal starts: a folder, or one of its worktrees (the `start` arguments' shape). */
export type RunInPlace = { workspaceId: string; worktreeId: string | null };

export type RunInMenuProps = {
  folders: readonly WorkspaceJson[];
  /** Any worktrees; only the ready ones of a listed folder are offered. */
  worktrees: readonly WorktreeJson[];
  place: RunInPlace | null;
  onChange: (place: RunInPlace) => void;
  /** Where the submenu mounts; a modal drawer passes itself so its focus trap does not hide it. */
  portalContainer?: HTMLElement | null;
};

/** A Run in change is a setting, not a launch: the menu stays open for the program choice. */
const keepOpen = (event: Event) => event.preventDefault();

const keyOf = (place: RunInPlace) => `${place.workspaceId}\n${place.worktreeId ?? ""}`;

/** The app's menu check mark (ModelChip.css `.chip-check`): its slot is always there, so the
 * names line up, and Radix draws the mark only on the chosen radio item. */
function RunInCheck() {
  return (
    <span className="chip-check" aria-hidden="true">
      <Dropdown.ItemIndicator>✓</Dropdown.ItemIndicator>
    </span>
  );
}

/** The "Run in: folder · branch" submenu of the New terminal menu: one radio group, a label per
 * folder, "Main checkout" plus that folder's ready worktrees under it. */
export function RunInMenu({
  folders,
  worktrees,
  place,
  onChange,
  portalContainer,
}: RunInMenuProps) {
  const places = new Map<string, RunInPlace>();
  const groups = folders.map((folder) => {
    const here = { workspaceId: folder.workspace_id, worktreeId: null };
    places.set(keyOf(here), here);
    const ready = worktrees.filter(
      (row) =>
        folder.kind !== "vault" &&
        row.workspace_id === folder.workspace_id &&
        row.state === "ready",
    );
    for (const row of ready) {
      places.set(keyOf({ ...here, worktreeId: row.worktree_id }), {
        ...here,
        worktreeId: row.worktree_id,
      });
    }
    return { folder, ready };
  });

  const selected = groups.find(({ folder }) => folder.workspace_id === place?.workspaceId);
  const branch = selected?.ready.find((row) => row.worktree_id === place?.worktreeId)?.branch;
  const name = selected?.folder.name ?? "";
  const where = branch ? `${name} · ${branch}` : name;

  return (
    <Dropdown.Sub>
      <Dropdown.SubTrigger className="mi">
        <span className="run-in-name">
          {place ? tf("terminals.run_in", { place: where }) : t("terminals.choose_folder")}
        </span>
      </Dropdown.SubTrigger>
      <Dropdown.Portal container={portalContainer}>
        <Dropdown.SubContent
          className="new-terminal-menu menu-panel"
          sideOffset={6}
          collisionPadding={8}
        >
          <Dropdown.RadioGroup
            value={place ? keyOf(place) : ""}
            onValueChange={(value) => {
              const next = places.get(value);
              if (next) onChange(next);
            }}
          >
            {groups.map(({ folder: group, ready }) => (
              <Dropdown.Group key={group.workspace_id}>
                <Dropdown.Label className="lbl run-in-folder">{group.name}</Dropdown.Label>
                <Dropdown.RadioItem
                  className="mi"
                  value={keyOf({ workspaceId: group.workspace_id, worktreeId: null })}
                  onSelect={keepOpen}
                >
                  <RunInCheck />
                  <span className="run-in-name">
                    {group.kind === "vault"
                      ? tf("terminals.vault", { name: group.name })
                      : t("terminals.main_checkout")}
                  </span>
                </Dropdown.RadioItem>
                {ready.map((row) => (
                  <Dropdown.RadioItem
                    key={row.worktree_id}
                    className="mi"
                    value={keyOf({ workspaceId: group.workspace_id, worktreeId: row.worktree_id })}
                    onSelect={keepOpen}
                  >
                    <RunInCheck />
                    <span className="run-in-name">{row.name || row.branch}</span>
                  </Dropdown.RadioItem>
                ))}
              </Dropdown.Group>
            ))}
          </Dropdown.RadioGroup>
        </Dropdown.SubContent>
      </Dropdown.Portal>
    </Dropdown.Sub>
  );
}
