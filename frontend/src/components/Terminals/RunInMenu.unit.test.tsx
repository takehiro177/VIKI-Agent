import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import type { WorktreeJson } from "../../clients/code/rootsApi";
import { RunInMenu, type RunInPlace } from "./RunInMenu";

afterEach(cleanup);

const folder = (id: string, name: string) => ({ workspace_id: id, name }) as WorkspaceJson;
const tree = (id: string, ws: string, branch: string, state = "ready", name?: string) =>
  ({
    worktree_id: id,
    workspace_id: ws,
    branch,
    state,
    ...(name === undefined ? {} : { name }),
  }) as WorktreeJson;

const folders = [folder("w1", "alpha"), folder("w2", "<b>beta</b>")];
const worktrees = [
  tree("t1", "w1", "feat-x", "ready", "Login fix"),
  tree("t2", "w1", "busy-one", "creating"),
  tree("t3", "w2", "fix-y"),
];

function open(place: RunInPlace) {
  const onChange = vi.fn();
  render(
    <Dropdown.Root defaultOpen={true} modal={false}>
      <Dropdown.Trigger>New</Dropdown.Trigger>
      <Dropdown.Content>
        <RunInMenu folders={folders} worktrees={worktrees} place={place} onChange={onChange} />
      </Dropdown.Content>
    </Dropdown.Root>,
  );
  return onChange;
}

test("trigger names the place and the submenu groups ready worktrees by folder", () => {
  open({ workspaceId: "w1", worktreeId: "t1" });
  const trigger = screen.getByRole("menuitem", { name: "Run in: alpha · feat-x" });
  fireEvent.click(trigger);
  const radios = screen.getAllByRole("menuitemradio");
  expect(radios.map((el) => el.querySelector(".run-in-name")?.textContent)).toEqual([
    "Main checkout",
    "Login fix",
    "Main checkout",
    "fix-y",
  ]);
  // Only the chosen place wears the menu's check mark; the slot stays so the names line up.
  expect(radios.map((el) => el.querySelector(".chip-check")?.textContent)).toEqual([
    "",
    "✓",
    "",
    "",
  ]);
  expect(screen.getByText("alpha").className).toContain("lbl");
  expect(screen.getByText("<b>beta</b>").tagName).not.toBe("B");
  expect(screen.queryByText(/busy-one/)).toBeNull();
  expect(
    screen.getByRole("menuitemradio", { name: "Login fix" }).getAttribute("aria-checked"),
  ).toBe("true");
});

test("choosing a worktree or a folder reports that place", () => {
  const onChange = open({ workspaceId: "w1", worktreeId: null });
  fireEvent.click(screen.getByRole("menuitem", { name: "Run in: alpha" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "fix-y" }));
  expect(onChange).toHaveBeenCalledExactlyOnceWith({ workspaceId: "w2", worktreeId: "t3" });
});
