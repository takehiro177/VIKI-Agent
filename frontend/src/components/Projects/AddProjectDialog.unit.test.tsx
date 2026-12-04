import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { CommandState } from "../../commands";
import { fakeShellApi, workspaceFixture } from "../../testShell";
import { FolderPickerProvider } from "../Onboarding/FolderPicker";
import { AddProjectDialog } from "./AddProjectDialog";

afterEach(cleanup);

const ENABLED: CommandState = { enabled: true, reason: null };

async function flush(): Promise<void> {
  await act(async () => {
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
  });
}

function renderDialog(policy: "ordinary" | "existing_readonly") {
  const api = fakeShellApi({
    picker: { available: true, multiple: true, reason: null },
    picked: ["D:Code\repo"],
    workspace: workspaceFixture({
      kind: "code",
      policy,
      name: "repo",
      workspace_id: "ws-repo",
    }),
  });
  const onAdded = vi.fn(async () => {});
  const onTrust = vi.fn();
  const onClose = vi.fn();
  render(
    <FolderPickerProvider api={api}>
      <AddProjectDialog
        api={api}
        state={ENABLED}
        onAdded={onAdded}
        onTrust={onTrust}
        onClose={onClose}
      />
    </FolderPickerProvider>,
  );
  return { onAdded, onTrust, onClose };
}

test("the dialog is named Add project and registers a picked folder", async () => {
  const { onAdded } = renderDialog("existing_readonly");
  const dialog = screen.getByRole("dialog", { name: "Add project…" });
  expect(dialog).toBeTruthy();

  fireEvent.click(await screen.findByRole("button", { name: "Add project…" }));
  await flush();

  expect(onAdded).toHaveBeenCalledTimes(1);
  expect(screen.getByText(/repo Added · Not trusted/)).toBeTruthy();
});

test("Trust… after adding hands the new id to onTrust and closes", async () => {
  const { onTrust, onClose } = renderDialog("existing_readonly");
  fireEvent.click(await screen.findByRole("button", { name: "Add project…" }));
  await flush();

  fireEvent.click(screen.getByRole("button", { name: "Trust…" }));

  expect(onTrust).toHaveBeenCalledWith("ws-repo");
  expect(onClose).toHaveBeenCalledTimes(1);
});

test("an already trusted folder offers no Trust…", async () => {
  renderDialog("ordinary");
  fireEvent.click(await screen.findByRole("button", { name: "Add project…" }));
  await flush();
  expect(screen.queryByRole("button", { name: "Trust…" })).toBeNull();
});

test("Close and Escape both close the dialog", () => {
  const { onClose } = renderDialog("ordinary");
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(onClose).toHaveBeenCalledTimes(1);
  fireEvent.keyDown(document, { key: "Escape" });
  expect(onClose).toHaveBeenCalledTimes(2);
});
