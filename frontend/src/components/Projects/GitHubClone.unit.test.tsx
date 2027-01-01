import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ShellApiError, type WorkspaceJson } from "../../clients/app/shellApi";
import { FAKE_WORKSPACE_ID, fakeShellApi, workspaceFixture } from "../../testShell";
import { FolderPickerProvider } from "../Onboarding/FolderPicker";
import { AddProjectDialog } from "./AddProjectDialog";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const sshAddress = `git${"@"}github.com:team/repo.git`;
const job = {
  clone_id: FAKE_WORKSPACE_ID,
  repository: "team/repo",
  destination: "/code/repo",
  notes: [],
  phase: "downloading",
  elapsed_seconds: 42,
} as const;
const done = {
  ...job,
  phase: "done",
  created: true,
  workspace: workspaceFixture({ name: "repo", kind: "code", policy: "existing_readonly" }),
  notes: ["submodules", "lfs"],
} as const;
const button = (name: string) => screen.getByRole("button", { name }) as HTMLButtonElement;
const click = async (name: string) =>
  act(async () => {
    fireEvent.click(button(name));
  });
const tick = async () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });

async function setup(
  clone: unknown = null,
  available = true,
  projects: WorkspaceJson[] | null = null,
) {
  const api = fakeShellApi({
    picker: { available, multiple: true, reason: null },
    picked: ["D:\\Code"],
  });
  const status = { default_parent: "/code", clone };
  const read = vi.fn(async () => ({ ...status }));
  const start = vi.fn(async () => ({ ...status, clone: job }));
  const cancel = vi.fn(async () => ({
    ...status,
    clone: { ...job, phase: "cancelled", code: "cancelled", kept: false },
  }));
  Object.assign(api, { cloneStatus: read, startClone: start, cancelClone: cancel });
  const onAdded = vi.fn(async () => {});
  const onTrust = vi.fn();
  const onClose = vi.fn();
  const dialog = (open: boolean, list = projects) => (
    <FolderPickerProvider api={api}>
      <AddProjectDialog
        open={open}
        projects={list ?? undefined}
        api={api}
        state={{ enabled: true, reason: null }}
        onAdded={onAdded}
        onTrust={onTrust}
        onClose={onClose}
      />
    </FolderPickerProvider>
  );
  const view = render(dialog(true));
  await act(async () => {});
  return {
    status,
    read,
    start,
    cancel,
    onAdded,
    onTrust,
    onClose,
    open: (value: boolean, list = projects) =>
      act(async () => {
        view.rerender(dialog(value, list));
      }),
  };
}

test("focus starts on the selected local source and switching back keeps the folder action", async () => {
  await setup();
  const local = button("Folder on this computer");
  expect(document.activeElement).toBe(local);
  expect(local.getAttribute("aria-pressed")).toBe("true");
  fireEvent.keyDown(document, { key: "Tab" });
  expect(document.activeElement).toBe(button("From GitHub"));
  await click("From GitHub");
  expect(button("From GitHub").getAttribute("aria-pressed")).toBe("true");
  await click("Folder on this computer");
  expect(button("Add project…")).toBeTruthy();
});

test("prefills the parent, explains missing fields, previews the picked folder and starts one clone", async () => {
  const { start } = await setup();
  await click("From GitHub");
  const parent = screen.getByLabelText("Clone into") as HTMLInputElement;
  expect(parent.value).toBe("/code");
  expect(button("Clone").disabled).toBe(true);
  expect(screen.getByText(/Enter a repository/)).toBeTruthy();
  fireEvent.change(screen.getByLabelText("Repository"), {
    target: { value: sshAddress },
  });
  expect(screen.getByText("/code/repo")).toBeTruthy();
  fireEvent.change(parent, { target: { value: " " } });
  expect(button("Clone").disabled).toBe(true);
  expect(screen.getByText(/Choose a folder/)).toBeTruthy();
  await click("Browse…");
  expect(screen.getByText("D:\\Code\\repo")).toBeTruthy();
  await click("Clone");
  expect(start).toHaveBeenCalledWith(expect.any(String), sshAddress, "D:\\Code");
  expect(button("Clone").disabled).toBe(true);
  expect(screen.getByText(/clone to finish/)).toBeTruthy();
});

test("manual paths work without a picker and start refusals stay actionable", async () => {
  const { start } = await setup(null, false);
  start.mockRejectedValueOnce(new ShellApiError(400, "not_github"));
  await click("From GitHub");
  fireEvent.change(screen.getByLabelText("Repository"), { target: { value: "team/repo" } });
  fireEvent.change(screen.getByLabelText("Clone into"), { target: { value: "/new" } });
  await click("Clone");
  expect(start).toHaveBeenCalledWith(expect.any(String), "team/repo", "/new");
  expect(screen.getByRole("alert").textContent).toMatch(/owner\/name/);
});

test("resumes server time on load, polls phases and locks Cancel during registration", async () => {
  const { status, cancel } = await setup(job);
  expect(screen.getByText(/Downloading/)).toBeTruthy();
  expect(screen.getByText(/00:42/)).toBeTruthy();
  status.clone = { ...job, phase: "writing", elapsed_seconds: 43 };
  await tick();
  expect(screen.getByText(/Writing files/)).toBeTruthy();
  expect(screen.getByText(/00:43/)).toBeTruthy();
  expect(button("Cancel").disabled).toBe(false);
  status.clone = { ...job, phase: "adding" };
  await tick();
  expect(screen.getByText(/Adding project/)).toBeTruthy();
  await click("Cancel");
  expect(button("Cancel").disabled).toBe(true);
  expect(cancel).not.toHaveBeenCalled();
});

test("closing keeps polling, refreshes once and reopening restores the result and Trust", async () => {
  const { status, cancel, onAdded, onTrust, onClose, open } = await setup(job);
  await click("Close");
  expect(onClose).toHaveBeenCalledOnce();
  await open(false);
  expect(screen.queryByRole("dialog")).toBeNull();
  status.clone = done;
  await tick();
  expect(cancel).not.toHaveBeenCalled();
  expect(onAdded).toHaveBeenCalledOnce();
  await open(true);
  await tick();
  expect(onAdded).toHaveBeenCalledOnce();
  expect(screen.getByText(/repo Added · Not trusted/)).toBeTruthy();
  expect(screen.getByText(/git submodule update --init --recursive/)).toBeTruthy();
  expect(screen.getByText(/git lfs pull/)).toBeTruthy();
  await click("Trust…");
  expect(onTrust).toHaveBeenCalledWith(done.workspace.workspace_id);
  expect(onClose).toHaveBeenCalledTimes(2);
});

test("returning to Projects uses the current trust state without refreshing a listed clone again", async () => {
  const { onAdded } = await setup(done, true, [{ ...done.workspace, policy: "ordinary" }]);
  expect(screen.queryByRole("button", { name: "Trust…" })).toBeNull();
  expect(onAdded).not.toHaveBeenCalled();
});

test("a page load restores a protected result without Trust", async () => {
  await setup({ ...done, workspace: { ...done.workspace, policy: "protected" } });
  expect(screen.getByText(/repo Added · Protected/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Trust…" })).toBeNull();
});

test.each([
  ["git_missing", /Install Git/],
  ["not_github", /owner\/name/],
  ["denied_location", /another folder/],
  ["low_disk", /5 GiB/],
  ["clone_busy", /finish/],
  ["command_conflict", /again/],
  ["unknown_clone", /latest/],
  ["too_late", /finish/],
  ["timed_out", /30 minutes/],
  ["clone_failed", /connection/],
  ["not_found_or_no_access", /access/],
  ["destination_exists", /Folder on this computer/],
  ["sign_in_needed", /gh auth setup-git.*ssh -T git[@]github\.com/],
  ["forbidden_origin", /window/],
  ["invalid_query", /request format/],
  ["intake_timeout", /in time/],
  ["disconnected", /disconnected/],
  ["future_code", /try again/i],
] as const)("explains %s and identifies retained files", async (code, pattern) => {
  await setup({ ...job, phase: "failed", code, kept: true });
  expect(screen.getByRole("alert").textContent).toMatch(pattern);
  expect(screen.getByText(/Files remain in \/code\/repo/)).toBeTruthy();
});

test.each([
  ["existing_readonly", "Trust…"],
  ["protected", "Remove from list…"],
] as const)(
  "a loaded list drops stale %s actions without losing the clone result",
  async (policy, action) => {
    const workspace = { ...done.workspace, policy };
    const { open } = await setup({ ...done, workspace });
    expect(screen.getByText(/repo Added/)).toBeTruthy();
    await open(true, [workspace]);
    expect(button(action)).toBeTruthy();
    await open(false, []);
    await open(true, []);
    expect(screen.getByText(job.destination)).toBeTruthy();
    expect(screen.queryByRole("button", { name: action })).toBeNull();
    expect(screen.queryByText(/repo Added/)).toBeNull();
  },
);

test("a late Cancel warning disappears when adding finishes", async () => {
  const { status, cancel } = await setup(job);
  cancel.mockRejectedValueOnce(new ShellApiError(409, "too_late"));
  status.clone = { ...job, phase: "adding" };
  await click("Cancel");
  expect(screen.getByRole("alert").textContent).toMatch(/too late to cancel/);
  status.clone = done;
  await tick();
  expect(screen.getByText(/repo Added/)).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
});

test.each(["network_error", "timeout"])(
  "polling explains %s and retries the status read",
  async (code) => {
    const { read, status } = await setup(job);
    read.mockRejectedValueOnce(new ShellApiError(0, code));
    await tick();
    expect(screen.getByRole("alert").textContent).toMatch(/reach VIKI Agent.*try again/);
    status.clone = { ...job, phase: "writing" };
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3000);
    });
    expect(screen.getByText(/Writing files/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  },
);

test("a Cancel timeout leaves the outcome to polling while cleanup finishes", async () => {
  const { status, cancel } = await setup(job);
  cancel.mockRejectedValueOnce(new ShellApiError(0, "timeout"));
  await click("Cancel");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByText(/Downloading/)).toBeTruthy();
  status.clone = { ...job, phase: "cancelled", kept: false };
  await tick();
  expect(screen.getByText(/Cancelled.*partial download was removed/)).toBeTruthy();
  expect(cancel).toHaveBeenCalledOnce();
  expect(screen.queryByRole("alert")).toBeNull();
});

test("Cancel targets this clone and confirms cleanup", async () => {
  const { cancel } = await setup(job);
  await click("Cancel");
  expect(cancel).toHaveBeenCalledWith(job.clone_id);
  expect(screen.getByText(/Cancelled.*partial download was removed/)).toBeTruthy();
});
test("a cancelled clone with files left names them instead of promising cleanup", async () => {
  await setup({ ...job, phase: "cancelled", kept: true, destination: "/code/.viki-clone-123" });
  expect(screen.getByText(/Cancelled/)).toBeTruthy();
  expect(screen.getByText(/Files remain in \/code\/.viki-clone-123/)).toBeTruthy();
  expect(screen.queryByText(/removed/)).toBeNull();
});
