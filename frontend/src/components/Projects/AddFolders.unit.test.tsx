import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ShellApiError } from "../../clients/app/shellApi";
import type { CommandState } from "../../commands";
import { t } from "../../i18n/t";
import { fakeShellApi, workspaceFixture } from "../../testShell";
import { FolderPickerProvider } from "../Onboarding/FolderPicker";
import { AddFolders } from "./AddFolders";

afterEach(cleanup);

const ENABLED: CommandState = { enabled: true, reason: null };

/** Settles the microtasks a picker call and its state updates need (PathForm.unit.test.tsx's
 * own helper, copied here for the same reason that file has it: a chain of plain awaits, not a
 * timer). */
async function flush(): Promise<void> {
  await act(async () => {
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
  });
}

function renderAdd(api: ReturnType<typeof fakeShellApi>, state: CommandState = ENABLED) {
  const onAdded = vi.fn(async () => {});
  const onTrust = vi.fn();
  render(
    <FolderPickerProvider api={api}>
      <AddFolders
        heading="Workspaces"
        api={api}
        state={state}
        onAdded={onAdded}
        onTrust={onTrust}
      />
    </FolderPickerProvider>,
  );
  return { onAdded, onTrust };
}

function codeFolder(overrides: Parameters<typeof workspaceFixture>[0] = {}) {
  return workspaceFixture({
    kind: "code",
    policy: "existing_readonly",
    name: "Project",
    ...overrides,
  });
}

test("each picked folder registers", async () => {
  const ALREADY = "D:\\Code\\already";
  const api = fakeShellApi({
    picker: { available: true, multiple: true, reason: null },
    picked: ["D:\\Code\\refused", "D:\\Code\\added", ALREADY],
    workspace: codeFolder(),
  });
  api.fail("openCodeFolder", new ShellApiError(409, "kind_mismatch"));
  const original = api.openCodeFolder;
  api.openCodeFolder = (id, path) =>
    original(id, path).then((result) =>
      path === ALREADY ? { ...result, created: false } : result,
    );
  const { onAdded } = renderAdd(api);

  fireEvent.click(await screen.findByRole("button", { name: "Add project…" }));
  await flush();

  const status = screen.getByRole("status");
  expect(within(status).getByText("Added 1 of 3 projects")).toBeTruthy();
  const rows = within(status).getAllByRole("listitem");
  expect(rows).toHaveLength(3);

  const refused = rows.find((row) => row.textContent?.includes("refused"));
  expect(refused?.textContent).toContain(
    "This folder is already registered as the other kind (vault or code).",
  );

  expect(refused?.querySelector("svg")?.getAttribute("data-icon")).toBe("close");

  const added = rows.find((row) => row.textContent?.includes("Added · Not trusted"));
  expect(added?.querySelector("svg")?.getAttribute("data-icon")).toBe("check");
  expect(added?.textContent).toContain("Project");
  within(added as HTMLElement).getByRole("button", { name: "Trust…" });

  const already = rows.find((row) => row.textContent?.includes("Already added"));
  expect(already?.textContent).toContain("Project");

  const calls = api.calls.filter((call) => call.method === "openCodeFolder");
  expect(calls.map((call) => call.args[1])).toEqual([
    "D:\\Code\\refused",
    "D:\\Code\\added",
    ALREADY,
  ]);
  expect(onAdded).toHaveBeenCalledTimes(1);
});

test("a folder protected by a match says why and offers Remove, never Trust", async () => {
  const workspace = codeFolder({
    policy: "protected",
    identity: { established: false, git_root_oids: 0, inherits_from: "vault-1", probed_at: "" },
  });
  const api = fakeShellApi({ picked: ["D:\\Code\\match"], workspace });
  const { onTrust } = renderAdd(api);
  fireEvent.click(await screen.findByRole("button", { name: "Add project…" }));
  await flush();

  const row = within(screen.getByRole("status")).getByRole("listitem");
  expect(row.textContent).toContain("Added · Protected");
  expect(row.textContent).toContain(t("projects.why.protected_match"));
  expect(within(row).queryByRole("button", { name: "Trust…" })).toBeNull();
  // The project's Settings tab holds the removal and its confirmation.
  fireEvent.click(within(row).getByRole("button", { name: "Remove from list…" }));
  expect(onTrust).toHaveBeenCalledWith(workspace.workspace_id);
});

test("an unavailable dialog shows the reason and allows another native attempt", async () => {
  // fakeShellApi()'s own default picker is unavailable with reason "unsupported".
  const api = fakeShellApi();
  renderAdd(api);
  await flush();
  expect(screen.getByText("This computer can't show a folder picker.")).toBeTruthy();
  expect(screen.queryByLabelText("Project folder path")).toBeNull();
  expect(screen.getByRole("button", { name: "Add project…" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Type a path instead" })).toBeNull();
});

test.each([
  [
    409,
    "kind_mismatch",
    {},
    "This folder is already registered as the other kind (vault or code).",
  ],
  [
    403,
    "denied_location",
    { extra: { denied: "install" } },
    "This is VIKI Agent's own folder, so it can't be opened here. To work on VIKI Agent itself, open a Git worktree or a second checkout of it instead.",
  ],
  [
    403,
    "denied_location",
    { extra: { denied: "temp" } },
    "Not allowed here (a whole drive, your home folder, or a temporary, system, cloud-synced or app folder). A folder inside a drive or your home folder is fine.",
  ],
  [409, "unfinished_save", {}, "Resolve it under Recovery in that vault's Vault view"],
] as const)(
  "a refused selection (%s) gives the reason for that folder",
  async (status, code, detail, expected) => {
    const api = fakeShellApi({ picked: ["D:/x"] });
    api.fail("openCodeFolder", new ShellApiError(status, code, detail));
    renderAdd(api);
    fireEvent.click(await screen.findByRole("button", { name: "Add project…" }));
    await flush();
    expect(screen.getByRole("status").textContent).toContain(expected);
  },
);

test("a single selection shows one result row and calls onAdded", async () => {
  const api = fakeShellApi({ workspace: codeFolder(), picked: ["D:/Code/one"] });
  const { onAdded } = renderAdd(api);
  fireEvent.click(await screen.findByRole("button", { name: "Add project…" }));
  await flush();
  const status = screen.getByRole("status");
  expect(within(status).getAllByRole("listitem")).toHaveLength(1);
  expect(status.textContent).toContain("Project");
  expect(onAdded).toHaveBeenCalledTimes(1);
});

test("a failed pick shows the generic refusal, not a per-row result", async () => {
  const api = fakeShellApi({ picker: { available: true, multiple: true, reason: null } });
  api.fail("pickFolders", new ShellApiError(503, "picker_failed"));
  renderAdd(api);
  fireEvent.click(await screen.findByRole("button", { name: "Add project…" }));
  await flush();
  expect(screen.getByRole("alert").textContent).toBe("The folder picker couldn't open. Try again.");
  expect(screen.queryByRole("status")).toBeNull();
});

test("cancel makes no registration and does not reveal a typed field", async () => {
  const api = fakeShellApi({
    picker: { available: true, multiple: true, reason: null },
    picked: [],
  });
  const { onAdded } = renderAdd(api);
  fireEvent.click(await screen.findByRole("button", { name: "Add project…" }));
  await flush();
  expect(onAdded).not.toHaveBeenCalled();
  expect(screen.queryByRole("textbox")).toBeNull();
});

test("Done closes the results panel", async () => {
  const api = fakeShellApi({
    picker: { available: true, multiple: false, reason: null },
    picked: ["D:\\Code\\one"],
    workspace: codeFolder({ policy: "ordinary" }),
  });
  renderAdd(api);
  fireEvent.click(await screen.findByRole("button", { name: "Add project…" }));
  await flush();
  expect(screen.getByRole("status")).toBeTruthy();
  // An ordinary (already-trusted) added row shows no Trust… button.
  expect(screen.queryByRole("button", { name: "Trust…" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Done" }));
  expect(screen.queryByRole("status")).toBeNull();
});

test("the head actions carry the disabled reason when the command is refused", async () => {
  const api = fakeShellApi({ picker: { available: true, multiple: true, reason: null } });
  const disabled: CommandState = { enabled: false, reason: "reason.storage_not_ready" };
  renderAdd(api, disabled);
  const addButton = await screen.findByRole("button", { name: "Add project…" });
  expect(addButton.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(addButton);
  expect(screen.queryByLabelText("Project folder path")).toBeNull();
  expect(api.calls.some((call) => call.method === "openCodeFolder")).toBe(false);
});

test("a refused whole drive is named in full", async () => {
  const api = fakeShellApi({ picked: ["D:\\"] });
  api.fail("openCodeFolder", new ShellApiError(403, "denied_location", { extra: {} }));
  renderAdd(api);
  fireEvent.click(await screen.findByRole("button", { name: "Add project…" }));
  await flush();
  expect(screen.getByRole("status").textContent).toContain("D:\\ Not added: Not allowed here");
});
