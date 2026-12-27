/**
 * CreateVaultForm and OpenVaultForm: the suggestion prefill's dirty-field
 * rule, every backend refusal landing on the right field or the form, the stalled-bootstrap and
 * open-existing hints, the select-after-success POST and its own failure path, and the CSP rule
 * that nothing here ever submits natively.
 */
import { act, cleanup, fireEvent, render as renderView, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  type CreateVaultInput,
  type CreateVaultResult,
  ShellApiError,
} from "../../clients/app/shellApi";
import { createShellStore, type ShellStore } from "../../state/shell";
import { AppStore } from "../../state/store";
import type { FakeShellApi } from "../../testShell";
import {
  FAKE_WORKSPACE_ID,
  fakeShellApi,
  inspectionFixture,
  listingFixture,
  workspaceFixture,
} from "../../testShell";
import { FolderPickerContext } from "../Onboarding/FolderPicker";
import { CreateVaultForm } from "./CreateVaultForm";
import { OpenVaultForm } from "./OpenVaultForm";
import { VaultSwitchBlocked } from "./useVaultAction";

let selectedFolder = "";
function render(view: ReactElement) {
  return renderView(view, {
    wrapper: ({ children }) => (
      <FolderPickerContext.Provider
        value={{
          status: { available: true, multiple: false, reason: null },
          pick: async () => [selectedFolder],
        }}
      >
        {children}
      </FolderPickerContext.Provider>
    ),
  });
}

async function chooseFolder(path: string) {
  selectedFolder = path;
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Browse…" }));
  });
}

async function flush(): Promise<void> {
  await act(async () => {
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
  });
}

function makeStore(api: FakeShellApi): ShellStore {
  return createShellStore(api, new AppStore());
}

/** jsdom exposes `navigator.platform` through a prototype getter, so this file's own property
 * is removed afterwards rather than restored — there is no own descriptor to put back. */
function setPlatform(value: string): () => void {
  Object.defineProperty(window.navigator, "platform", { value, configurable: true });
  return () => {
    delete (window.navigator as { platform?: string }).platform;
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("the suggestion fills only untouched fields", () => {
  it("prefills parent and folder from the name, but never a field the user edited themselves", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    render(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Trip notes" } });
    act(() => void vi.advanceTimersByTime(150));
    await flush();
    expect((screen.getByLabelText("Parent folder") as HTMLInputElement).value).toBe(
      "D:\\VIKI\\Vaults",
    );
    expect((screen.getByLabelText("Folder name") as HTMLInputElement).value).toBe("Trip notes");

    fireEvent.change(screen.getByLabelText("Folder name"), { target: { value: "custom" } });
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Trip notes 2" } });
    act(() => void vi.advanceTimersByTime(150));
    await flush();
    expect((screen.getByLabelText("Folder name") as HTMLInputElement).value).toBe("custom");
    expect((screen.getByLabelText("Parent folder") as HTMLInputElement).value).toBe(
      "D:\\VIKI\\Vaults",
    );
  });

  it("dirtying the parent after the suggestion request has been sent still wins over the answer", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    render(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Trip notes" } });
    // The debounce fires: vaultSuggestion is sent, but its promise has not resolved yet (fake
    // timers advance the setTimeout callback synchronously; the fetch's own microtask is still
    // pending). Dirtying the parent in this window must still beat the answer when it lands.
    act(() => void vi.advanceTimersByTime(150));
    expect(api.calls.some((call) => call.method === "vaultSuggestion")).toBe(true);
    await chooseFolder("E:\\Mine");
    await flush();
    expect((screen.getByLabelText("Parent folder") as HTMLInputElement).value).toBe("E:\\Mine");
  });

  it("Create right after more typing sends no folder guessed for the shorter name", async () => {
    const api = fakeShellApi();
    const create = vi.spyOn(api, "createVault");
    render(
      <CreateVaultForm
        api={api}
        store={makeStore(api)}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={vi.fn()}
      />,
    );
    const name = screen.getByLabelText("Name");
    fireEvent.change(name, { target: { value: "Trip" } });
    act(() => void vi.advanceTimersByTime(150));
    await flush();
    fireEvent.change(name, { target: { value: "Trip notes" } });
    fireEvent.click(screen.getByText("Create"));
    await flush();
    expect(create.mock.calls[0]?.[1]).toMatchObject({ name: "Trip notes" });
    expect(create.mock.calls[0]?.[1]).not.toHaveProperty("folder");
  });

  it.each(["left", "unsaved"] as const)(
    "Open does not switch the vault once the page is %s",
    async (change) => {
      const api = fakeShellApi();
      const answer = await api.openVault(crypto.randomUUID(), "D:\\Notes");
      let opened: (value: typeof answer) => void = () => {};
      api.openVault = () => new Promise((resolve) => (opened = resolve));
      const select = vi.spyOn(api, "selectWorkspace");
      const props = { api, store: makeStore(api), onBack: vi.fn(), onDone: vi.fn() };
      const page = (blocked: boolean) => (
        <VaultSwitchBlocked.Provider value={blocked}>
          <OpenVaultForm {...props} onGoToWorkspaces={vi.fn()} renderInspection={() => null} />
        </VaultSwitchBlocked.Provider>
      );
      const view = render(page(false));
      await chooseFolder("D:\\Notes");
      fireEvent.click(screen.getByText("Open"));
      if (change === "left") view.unmount();
      else view.rerender(page(true));
      opened(answer);
      await flush();
      expect(select).not.toHaveBeenCalled();
    },
  );

  it("a failed suggestion leaves the fields exactly as the user left them", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    api.fail("vaultSuggestion", new ShellApiError(0, "invalid_input"));
    render(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Trip notes" } });
    act(() => void vi.advanceTimersByTime(150));
    await flush();
    expect((screen.getByLabelText("Parent folder") as HTMLInputElement).value).toBe("");
    expect((screen.getByLabelText("Folder name") as HTMLInputElement).value).toBe("");
  });
});

describe("Enter pressed before the suggestion answers", () => {
  async function submitAtOnce(refusal: ShellApiError) {
    const api = fakeShellApi();
    api.fail("createVault", refusal);
    render(
      <CreateVaultForm
        api={api}
        store={makeStore(api)}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={vi.fn()}
      />,
    );
    const name = screen.getByLabelText("Name");
    fireEvent.change(name, { target: { value: "Trip notes" } });
    fireEvent.keyDown(name, { key: "Enter" });
    act(() => void vi.advanceTimersByTime(150));
    await flush();
    return api;
  }

  it("leaves Retry the same attempt to replay", async () => {
    const api = await submitAtOnce(new ShellApiError(0, "network_error"));
    fireEvent.click(screen.getByText("Retry"));
    await flush();
    const calls = api.calls.filter((call) => call.method === "createVault");
    expect(calls).toHaveLength(2);
    expect(calls[1]?.args[0]).toBe(calls[0]?.args[0]);
  });

  it("shows the folder a refusal is about", async () => {
    await submitAtOnce(new ShellApiError(409, "destination_not_empty"));
    expect((screen.getByLabelText("Folder name") as HTMLInputElement).value).toBe("Trip notes");
  });
});

describe("two in-flight suggestion answers cannot race", () => {
  it("an older answer landing after a newer one does not overwrite the newer prefill", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    // A hand-rolled vaultSuggestion that hands back a resolver instead of resolving on its own,
    // so the test controls the landing order of the two requests directly.
    const resolvers: Array<() => void> = [];
    api.vaultSuggestion = (name: string) =>
      new Promise((resolve) => {
        resolvers.push(() =>
          resolve({ parent: "D:\\VIKI\\Vaults", folder: name, path: `D:\\VIKI\\Vaults\\${name}` }),
        );
      });
    render(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "V" } });
    act(() => void vi.advanceTimersByTime(150));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "VIKI" } });
    fireEvent.blur(screen.getByLabelText("Name")); // blur fires a second, "VIKI" request
    expect(resolvers).toHaveLength(2);

    resolvers[1]?.(); // the newer ("VIKI") request answers first
    await flush();
    expect((screen.getByLabelText("Folder name") as HTMLInputElement).value).toBe("VIKI");

    resolvers[0]?.(); // the older ("V") request answers last
    await flush();
    expect((screen.getByLabelText("Folder name") as HTMLInputElement).value).toBe("VIKI");
  });

  it("a blur that repeats the name already requested fires no redundant request", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    render(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Trip notes" } });
    act(() => void vi.advanceTimersByTime(150));
    await flush();
    const afterDebounce = api.calls.filter((call) => call.method === "vaultSuggestion");
    expect(afterDebounce).toHaveLength(1);

    fireEvent.blur(screen.getByLabelText("Name"));
    await flush();
    const afterBlur = api.calls.filter((call) => call.method === "vaultSuggestion");
    expect(afterBlur).toHaveLength(1);
  });
});

describe("every backend code is a field error with a retry", () => {
  it("Open: invalid_path lands on the path field", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    api.fail("openVault", new ShellApiError(400, "invalid_path"));
    render(
      <OpenVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        renderInspection={() => null}
      />,
    );
    await chooseFolder("D:\\x");
    fireEvent.click(screen.getByText("Open"));
    await flush();
    expect(screen.getByRole("alert").textContent).toBe("Not a usable path.");
  });

  it("Open uses a new command when Retry follows a different folder selection", async () => {
    const api = fakeShellApi();
    api.fail("openVault", new ShellApiError(503, "unavailable"));
    render(
      <OpenVaultForm
        api={api}
        store={makeStore(api)}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        renderInspection={() => null}
      />,
    );
    await chooseFolder("D:\\first");
    fireEvent.click(screen.getByText("Open"));
    await flush();
    await chooseFolder("D:\\second");
    fireEvent.click(screen.getByText("Retry"));
    await flush();
    const attempts = api.calls.filter((call) => call.method === "openVault");
    expect(attempts).toHaveLength(2);
    expect(attempts[1]?.args[0]).not.toBe(attempts[0]?.args[0]);
    expect(attempts[1]?.args[1]).toBe("D:\\second");
  });

  it("Open: 503 unavailable is a form-level error with a same-id retry that succeeds", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    api.fail("openVault", new ShellApiError(503, "unavailable"));
    render(
      <OpenVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        renderInspection={() => null}
      />,
    );
    await chooseFolder("D:\\x");
    fireEvent.click(screen.getByText("Open"));
    await flush();
    expect(screen.getByRole("alert").textContent).toContain(
      "The operation could not be completed.",
    );
    const firstAttempt = api.calls.filter((call) => call.method === "openVault");
    expect(firstAttempt).toHaveLength(1);

    fireEvent.click(screen.getByText("Retry"));
    await flush();
    const afterRetry = api.calls.filter((call) => call.method === "openVault");
    expect(afterRetry).toHaveLength(2);
    // The same attempt replays: the id the retry sends is the id the first attempt sent.
    expect(afterRetry[1]?.args[0]).toBe(afterRetry[0]?.args[0]);
    // The retry succeeded (the fake's one scripted failure was already consumed): the result
    // panel, not the alert, is now on screen.
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it.each([
    ["mount_point", "The folder sits on a mounted volume; use a drive-letter path."],
    [
      "cloud_sync",
      "Cloud-synced folders cannot hold a vault: OneDrive, and on a Mac iCloud Drive and the other cloud folders under ~/Library.",
    ],
    ["drive_type", "This drive type (network, optical, …) cannot hold a vault."],
    ["no_identity", "This volume cannot identify folders (FAT32 and the like)."],
  ])("Open: an unsupported_location reason of %s picks its own sentence", async (reason, text) => {
    const api = fakeShellApi();
    const store = makeStore(api);
    api.fail("openVault", new ShellApiError(422, "unsupported_location", { extra: { reason } }));
    render(
      <OpenVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        renderInspection={() => null}
      />,
    );
    await chooseFolder("D:\\x");
    fireEvent.click(screen.getByText("Open"));
    await flush();
    expect(screen.getByRole("alert").textContent).toBe(text);
  });

  it("Open: mount_point on macOS shows the POSIX sentence, not the drive-letter one", async () => {
    const restore = setPlatform("MacIntel");
    try {
      const api = fakeShellApi();
      const store = makeStore(api);
      api.fail(
        "openVault",
        new ShellApiError(422, "unsupported_location", { extra: { reason: "mount_point" } }),
      );
      render(
        <OpenVaultForm
          api={api}
          store={store}
          onBack={vi.fn()}
          onDone={vi.fn()}
          onGoToWorkspaces={vi.fn()}
          renderInspection={() => null}
        />,
      );
      await chooseFolder("/x");
      fireEvent.click(screen.getByText("Open"));
      await flush();
      expect(screen.getByRole("alert").textContent).toBe(
        "VIKI cannot tell what kind of volume this folder is on; choose a folder on a local disk.",
      );
    } finally {
      restore();
    }
  });

  it("Open: mount_point on Linux shows the POSIX sentence too", async () => {
    const restore = setPlatform("Linux x86_64");
    try {
      const api = fakeShellApi();
      const store = makeStore(api);
      api.fail(
        "openVault",
        new ShellApiError(422, "unsupported_location", { extra: { reason: "mount_point" } }),
      );
      render(
        <OpenVaultForm
          api={api}
          store={store}
          onBack={vi.fn()}
          onDone={vi.fn()}
          onGoToWorkspaces={vi.fn()}
          renderInspection={() => null}
        />,
      );
      await chooseFolder("/x");
      fireEvent.click(screen.getByText("Open"));
      await flush();
      expect(screen.getByRole("alert").textContent).toBe(
        "VIKI cannot tell what kind of volume this folder is on; choose a folder on a local disk.",
      );
    } finally {
      restore();
    }
  });

  it("Open: an unsupported_location reason of network shows its own sentence on every OS", async () => {
    for (const platform of [undefined, "MacIntel", "Linux x86_64"]) {
      const restore = platform ? setPlatform(platform) : (): void => {};
      try {
        const api = fakeShellApi();
        const store = makeStore(api);
        api.fail(
          "openVault",
          new ShellApiError(422, "unsupported_location", { extra: { reason: "network" } }),
        );
        render(
          <OpenVaultForm
            api={api}
            store={store}
            onBack={vi.fn()}
            onDone={vi.fn()}
            onGoToWorkspaces={vi.fn()}
            renderInspection={() => null}
          />,
        );
        await chooseFolder("/x");
        fireEvent.click(screen.getByText("Open"));
        await flush();
        expect(screen.getByRole("alert").textContent).toBe("Network folders cannot hold a vault.");
      } finally {
        restore();
        cleanup();
      }
    }
  });

  it("Open: an unrecognized unsupported_location reason falls back to the generic sentence", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    api.fail(
      "openVault",
      new ShellApiError(422, "unsupported_location", { extra: { reason: "some_future_reason" } }),
    );
    render(
      <OpenVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        renderInspection={() => null}
      />,
    );
    await chooseFolder("D:\\x");
    fireEvent.click(screen.getByText("Open"));
    await flush();
    expect(screen.getByRole("alert").textContent).toBe("This volume cannot hold a vault.");
  });

  it("Create: invalid_name lands on the name field", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    api.fail("createVault", new ShellApiError(400, "invalid_name"));
    render(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "x" } });
    act(() => void vi.advanceTimersByTime(150));
    await flush();
    fireEvent.click(screen.getByText("Create"));
    await flush();
    screen.getByText("Not a usable name (1–256 characters).");
  });

  it("Create: a refused folder name lands on the folder field with the folder's own limits", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    api.fail("createVault", new ShellApiError(400, "invalid_name", { extra: { field: "folder" } }));
    render(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Notes" } });
    fireEvent.change(screen.getByLabelText("Folder name"), { target: { value: "aux" } });
    fireEvent.click(screen.getByText("Create"));
    await flush();
    expect(screen.getByRole("alert").textContent).toContain("Not a usable folder name: 1 to 64");
    expect(screen.getByLabelText("Folder name").getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByLabelText("Name").getAttribute("aria-invalid")).toBe("false");
  });
});

describe("a transport failure is form-level, not a false field refusal", () => {
  it("Create: a dropped connection (status 0) is form-level, and Retry replays the same id", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    api.fail("createVault", new ShellApiError(0, "network_error"));
    render(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Trip" } });
    act(() => void vi.advanceTimersByTime(150));
    await flush();
    fireEvent.click(screen.getByText("Create"));
    await flush();
    // Not pinned to the folder field: no aria-invalid, and the sentence is the transport one,
    // rendered as a form-level alert with a Retry button rather than a field error.
    expect(screen.getByLabelText("Folder name").getAttribute("aria-invalid")).toBe("false");
    expect(screen.getByRole("alert").textContent).toContain("The server could not be reached.");
    const firstAttempt = api.calls.filter((call) => call.method === "createVault");
    expect(firstAttempt).toHaveLength(1);

    fireEvent.click(screen.getByText("Retry"));
    await flush();
    const afterRetry = api.calls.filter((call) => call.method === "createVault");
    expect(afterRetry).toHaveLength(2);
    // The same attempt replays: the id the retry sends is the id the first attempt sent.
    expect(afterRetry[1]?.args[0]).toBe(afterRetry[0]?.args[0]);
    expect(screen.queryByRole("alert")).toBeNull(); // the fake's one scripted failure is consumed
  });

  it("Create: a 500 with an unreadable body is also form-level, not pinned to the folder field", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    api.fail("createVault", new ShellApiError(500, "http_error"));
    render(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Trip" } });
    act(() => void vi.advanceTimersByTime(150));
    await flush();
    fireEvent.click(screen.getByText("Create"));
    await flush();
    expect(screen.getByLabelText("Folder name").getAttribute("aria-invalid")).toBe("false");
    expect(screen.getByRole("alert").textContent).toContain("The server refused the request.");
  });

  it("Create: the client's own invalid_input refusal stays a field error (status 0 is not always ambiguous)", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    api.fail("createVault", new ShellApiError(0, "invalid_input"));
    render(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Trip" } });
    act(() => void vi.advanceTimersByTime(150));
    await flush();
    fireEvent.click(screen.getByText("Create"));
    await flush();
    expect(screen.getByLabelText("Folder name").getAttribute("aria-invalid")).toBe("true");
    expect(screen.queryByText("Retry")).toBeNull();
  });

  it("Create: pressing Create again with nothing edited also replays the same id, not just Retry", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    api.fail("createVault", new ShellApiError(0, "timeout"));
    render(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Trip" } });
    act(() => void vi.advanceTimersByTime(150));
    await flush();
    fireEvent.click(screen.getByText("Create"));
    await flush();
    const firstAttempt = api.calls.filter((call) => call.method === "createVault");
    expect(firstAttempt).toHaveLength(1);

    fireEvent.click(screen.getByText("Create"));
    await flush();
    const afterSecondCreate = api.calls.filter((call) => call.method === "createVault");
    expect(afterSecondCreate).toHaveLength(2);
    expect(afterSecondCreate[1]?.args[0]).toBe(afterSecondCreate[0]?.args[0]);
  });

  it("Create: editing the folder after a transport failure mints a fresh id instead of reusing the stale one", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    api.fail("createVault", new ShellApiError(0, "network_error"));
    render(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Trip" } });
    act(() => void vi.advanceTimersByTime(150));
    await flush();
    fireEvent.click(screen.getByText("Create"));
    await flush();
    const firstAttempt = api.calls.filter((call) => call.method === "createVault");
    expect(firstAttempt).toHaveLength(1);

    fireEvent.change(screen.getByLabelText("Folder name"), { target: { value: "Different" } });
    fireEvent.click(screen.getByText("Create"));
    await flush();
    const afterEdit = api.calls.filter((call) => call.method === "createVault");
    expect(afterEdit).toHaveLength(2);
    expect(afterEdit[1]?.args[0]).not.toBe(afterEdit[0]?.args[0]);
  });

  it.each([
    { field: "name", value: "Travel" },
    { field: "parent", value: "E:\\Mine" },
    { field: "folder", value: "Different" },
  ])("Create: Retry uses a new command after changing the $field", async ({ field, value }) => {
    const api = fakeShellApi();
    api.fail("createVault", new ShellApiError(0, "network_error"));
    render(
      <CreateVaultForm
        api={api}
        store={makeStore(api)}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Trip" } });
    fireEvent.blur(screen.getByLabelText("Name"));
    await flush();
    fireEvent.click(screen.getByText("Create"));
    await flush();

    if (field === "parent") await chooseFolder(value);
    else {
      const label = field === "name" ? "Name" : "Folder name";
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    }
    fireEvent.click(screen.getByText("Retry"));
    await flush();
    const calls = api.calls.filter((call) => call.method === "createVault");
    expect(calls).toHaveLength(2);
    expect(calls[1]?.args[0]).not.toBe(calls[0]?.args[0]);
    expect(calls[1]?.args[1]).toMatchObject({ [field]: value });
  });

  it("Open: a dropped connection (status 0) is form-level, and Retry replays the same id", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    api.fail("openVault", new ShellApiError(0, "network_error"));
    render(
      <OpenVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        renderInspection={() => null}
      />,
    );
    await chooseFolder("D:\\x");
    fireEvent.click(screen.getByText("Open"));
    await flush();
    expect(screen.getByLabelText("Vault folder").getAttribute("aria-invalid")).toBe("false");
    expect(screen.getByRole("alert").textContent).toContain("The server could not be reached.");

    fireEvent.click(screen.getByText("Retry"));
    await flush();
    const afterRetry = api.calls.filter((call) => call.method === "openVault");
    expect(afterRetry).toHaveLength(2);
    expect(afterRetry[1]?.args[0]).toBe(afterRetry[0]?.args[0]);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("Open: pressing Open again with nothing edited also replays the same id, not just Retry", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    api.fail("openVault", new ShellApiError(408, "intake_timeout"));
    render(
      <OpenVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        renderInspection={() => null}
      />,
    );
    await chooseFolder("D:\\x");
    fireEvent.click(screen.getByText("Open"));
    await flush();
    fireEvent.click(screen.getByText("Open"));
    await flush();
    const calls = api.calls.filter((call) => call.method === "openVault");
    expect(calls).toHaveLength(2);
    expect(calls[1]?.args[0]).toBe(calls[0]?.args[0]);
  });
});

describe("a stalled bootstrap can be cancelled from the form", () => {
  it.each(["Trip", "Different"])(
    "Retry after a stall with folder %s only replays an exact match",
    async (folder) => {
      const api = fakeShellApi();
      api.fail(
        "createVault",
        new ShellApiError(409, "destination_not_empty", {
          hint: "cancel_bootstrap",
          extra: { workspace_id: FAKE_WORKSPACE_ID },
        }),
      );
      render(
        <CreateVaultForm
          api={api}
          store={makeStore(api)}
          onBack={vi.fn()}
          onDone={vi.fn()}
          onGoToWorkspaces={vi.fn()}
          onOpenExisting={vi.fn()}
        />,
      );
      fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Trip" } });
      fireEvent.blur(screen.getByLabelText("Name"));
      await flush();
      fireEvent.click(screen.getByText("Create"));
      await flush();
      fireEvent.change(screen.getByLabelText("Folder name"), { target: { value: folder } });
      fireEvent.click(screen.getByText("Retry"));
      await flush();

      const calls = api.calls.filter((call) => call.method === "createVault");
      expect(calls).toHaveLength(2);
      expect(calls[1]?.args[0] === calls[0]?.args[0]).toBe(folder === "Trip");
      expect(calls[1]?.args[1]).toMatchObject({ folder });
      expect(api.calls.some((call) => call.method === "cancelBootstrap")).toBe(false);
    },
  );

  it("cancel_bootstrap offers cancel (asserting cancelled) and a retry", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    api.fail(
      "createVault",
      new ShellApiError(409, "destination_not_empty", {
        hint: "cancel_bootstrap",
        extra: { workspace_id: FAKE_WORKSPACE_ID },
      }),
    );
    render(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Trip" } });
    act(() => void vi.advanceTimersByTime(150));
    await flush();
    fireEvent.click(screen.getByText("Create"));
    await flush();
    screen.getByText("A previous creation is still in progress.");

    fireEvent.click(screen.getByText("Cancel"));
    await flush();
    const cancelCall = api.calls.find((call) => call.method === "cancelBootstrap");
    expect(cancelCall?.args[1]).toBe(FAKE_WORKSPACE_ID);
  });

  it("a failed cancel shows the refusal without clearing the stalled state", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    api.fail(
      "createVault",
      new ShellApiError(409, "destination_not_empty", {
        hint: "cancel_bootstrap",
        extra: { workspace_id: FAKE_WORKSPACE_ID },
      }),
    );
    api.fail("cancelBootstrap", new ShellApiError(409, "not_app_created"));
    render(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Trip" } });
    act(() => void vi.advanceTimersByTime(150));
    await flush();
    fireEvent.click(screen.getByText("Create"));
    await flush();
    fireEvent.click(screen.getByText("Cancel"));
    await flush();
    screen.getByText("The folder holds files this app did not create; nothing was removed.");
    screen.getByText("A previous creation is still in progress.");
  });
});

describe("open_existing only hands the Open form a full destination", () => {
  it("offers the switch, with the full parent\\folder path, when both fields are set", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    const onOpenExisting = vi.fn();
    api.fail(
      "createVault",
      new ShellApiError(409, "destination_not_empty", { hint: "open_existing" }),
    );
    render(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={onOpenExisting}
      />,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Trip" } });
    act(() => void vi.advanceTimersByTime(150));
    await flush();
    // The suggestion fills both parent and folder from the name; both are non-empty now.
    expect((screen.getByLabelText("Parent folder") as HTMLInputElement).value).toBe(
      "D:\\VIKI\\Vaults",
    );
    expect((screen.getByLabelText("Folder name") as HTMLInputElement).value).toBe("Trip");
    fireEvent.click(screen.getByText("Create"));
    await flush();
    fireEvent.click(screen.getByText("Open as an existing folder"));
    expect(onOpenExisting).toHaveBeenCalledWith("D:\\VIKI\\Vaults\\Trip");
  });

  it("falls through to the plain field error when the folder is blank (no full destination to hand off)", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    const onOpenExisting = vi.fn();
    api.fail(
      "createVault",
      new ShellApiError(409, "destination_not_empty", { hint: "open_existing" }),
    );
    render(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={onOpenExisting}
      />,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Trip" } });
    act(() => void vi.advanceTimersByTime(150));
    await flush();
    fireEvent.change(screen.getByLabelText("Folder name"), { target: { value: "" } });
    fireEvent.click(screen.getByText("Create"));
    await flush();
    expect(screen.queryByText("Open as an existing folder")).toBeNull();
    screen.getByText("The folder already has content.");
    expect(onOpenExisting).not.toHaveBeenCalled();
  });
});

describe("recovering an unfinished or moved vault from Open", () => {
  async function refusedOpen(error: ShellApiError, api = fakeShellApi()) {
    const open = vi.spyOn(api, "openVault");
    api.fail("openVault", error);
    render(
      <OpenVaultForm
        api={api}
        store={makeStore(api)}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        renderInspection={() => null}
      />,
    );
    await chooseFolder("/notes");
    fireEvent.click(screen.getByText("Open"));
    await flush();
    return { api, open };
  }

  const stalled = () =>
    new ShellApiError(409, "destination_not_empty", {
      hint: "cancel_bootstrap",
      extra: { workspace_id: FAKE_WORKSPACE_ID },
    });
  const recreated = () =>
    new ShellApiError(409, "protected_recreated", {
      extra: { name: "Old notes", path: "/notes", workspace_id: FAKE_WORKSPACE_ID },
    });

  it("releases a stalled creation only after a click and opens the same folder once", async () => {
    const { api, open } = await refusedOpen(stalled());
    expect(api.calls.map((call) => call.method)).not.toContain("cancelBootstrap");
    expect(screen.getByRole("alert").textContent).toContain("unfinished vault creation");
    fireEvent.click(screen.getByText("Cancel the unfinished creation"));
    await flush();
    const cancel = api.calls.filter((call) => call.method === "cancelBootstrap");
    expect(cancel).toHaveLength(1);
    expect(cancel[0]?.args[1]).toBe(FAKE_WORKSPACE_ID);
    expect(open).toHaveBeenCalledTimes(2);
    expect(open.mock.calls[1]?.[1]).toBe("/notes");
    expect(open.mock.calls[0]?.[0]).not.toBe(open.mock.calls[1]?.[0]);
    expect(screen.getByText("This folder is registered as read-only.")).toBeTruthy();
  });

  it("keeps the folder editable after a refused cancellation without retrying Open", async () => {
    const { api, open } = await refusedOpen(stalled());
    api.fail("cancelBootstrap", new ShellApiError(409, "not_app_created"));
    fireEvent.click(screen.getByText("Cancel the unfinished creation"));
    await flush();
    expect(open).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert").textContent).toBeTruthy();
    expect(api.calls.some((call) => call.method === "selectWorkspace")).toBe(false);
  });

  it("sends explicit replacement confirmation on the selected path only", async () => {
    const { open } = await refusedOpen(
      recreated(),
      fakeShellApi({ inspection: inspectionFixture({ policy: "protected" }) }),
    );
    expect(screen.getByRole("alert").textContent).toContain("Old notes");
    expect(open.mock.calls[0]?.[2]).toBeUndefined();
    fireEvent.click(screen.getByText("Use this folder instead"));
    await flush();
    expect(open.mock.calls[1]?.slice(1)).toEqual(["/notes", true]);
    expect(screen.getByText("This folder is protected.")).toBeTruthy();
  });

  it.each([stalled, recreated])("changing folders clears the previous decision", async (reason) => {
    const { open } = await refusedOpen(reason());
    expect(screen.getByRole("alert")).toBeTruthy();
    await chooseFolder("/elsewhere");
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByText("Open"));
    await flush();
    expect(open.mock.calls[1]?.[1]).toBe("/elsewhere");
    expect(open.mock.calls[1]?.[2]).toBeUndefined();
  });

  it("does not repeat a replacement if its response never arrived", async () => {
    const { api, open } = await refusedOpen(recreated());
    api.fail("openVault", new ShellApiError(0, "timeout"));
    fireEvent.click(screen.getByText("Use this folder instead"));
    await flush();
    fireEvent.click(screen.getByText("Retry"));
    await flush();
    expect(open).toHaveBeenCalledTimes(3);
    expect(open.mock.calls[1]?.[2]).toBe(true);
    expect(open.mock.calls[2]?.[2]).toBeUndefined();
    expect(open.mock.calls[2]?.[0]).not.toBe(open.mock.calls[1]?.[0]);
  });

  it.each([
    new ShellApiError(409, "destination_not_empty", {
      hint: "cancel_bootstrap",
      extra: { workspace_id: "unavailable" },
    }),
    new ShellApiError(403, "protected_unresolved", {
      hint: "cancel_bootstrap",
      extra: { workspace_id: FAKE_WORKSPACE_ID, name: "Notes", path: "/old" },
    }),
  ])("shows no cancel or replace action without an identified pending creation", async (error) => {
    const { api } = await refusedOpen(error);
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.queryByText("Cancel the unfinished creation")).toBeNull();
    expect(screen.queryByText("Use this folder instead")).toBeNull();
    expect(api.calls.some((call) => call.method === "cancelBootstrap")).toBe(false);
  });

  it("explains where the missing folder went without offering to replace it", async () => {
    await refusedOpen(
      new ShellApiError(403, "protected_moved", {
        extra: { name: "Saved", path: "/bin", in_bin: true },
      }),
    );
    expect(screen.getByRole("alert").textContent).toContain("Recycle Bin");
    expect(screen.queryByText("Use this folder instead")).toBeNull();
  });
});

describe("opening a folder shows it registered read-only", () => {
  it("renders the inspection through renderInspection and says read-only", async () => {
    const api = fakeShellApi({ inspection: inspectionFixture() });
    const store = makeStore(api);
    const renderInspection = vi.fn(() => <div data-testid="inspection">shown</div>);
    render(
      <OpenVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        renderInspection={renderInspection}
      />,
    );
    await chooseFolder("D:\\x");
    fireEvent.click(screen.getByText("Open"));
    await flush();
    screen.getByText("This folder is registered as read-only.");
    screen.getByTestId("inspection");
    expect(renderInspection).toHaveBeenCalledWith(inspectionFixture(), FAKE_WORKSPACE_ID);
  });
});

describe("a new vault starts switching immediately", () => {
  it("POSTs select with the new id after create, then shows switch progress", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    render(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Trip" } });
    act(() => void vi.advanceTimersByTime(150));
    await flush();
    fireEvent.click(screen.getByText("Create"));
    await flush();

    const methods = api.calls.map((call) => call.method);
    const createIndex = methods.indexOf("createVault");
    const selectIndex = methods.indexOf("selectWorkspace");
    expect(createIndex).toBeGreaterThanOrEqual(0);
    expect(selectIndex).toBeGreaterThan(createIndex);
    const selectCall = api.calls[selectIndex];
    expect(selectCall?.args[1]).toBe(FAKE_WORKSPACE_ID);
    screen.getByText("Selection saved. The change takes effect when VIKI Agent restarts.");
    screen.getByText("Back to chat");
  });
});

describe("a failed select leaves the vault registered and says how to select it", () => {
  it("shows the registered sentence, the error, and a Workspaces button", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    api.fail("selectWorkspace", new ShellApiError(503, "unavailable"));
    const onGoToWorkspaces = vi.fn();
    render(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={onGoToWorkspaces}
        onOpenExisting={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Trip" } });
    act(() => void vi.advanceTimersByTime(150));
    await flush();
    fireEvent.click(screen.getByText("Create"));
    await flush();

    screen.getByText("The vault is registered. Select it in Settings › Vault to try again.");
    screen.getByText("The operation could not be completed.");
    fireEvent.click(screen.getByText("Go to the Vault page"));
    expect(onGoToWorkspaces).toHaveBeenCalledTimes(1);
  });

  it("Open: shows the same registered sentence and the select's own error", async () => {
    const api = fakeShellApi({ inspection: inspectionFixture() });
    const store = makeStore(api);
    api.fail("selectWorkspace", new ShellApiError(503, "unavailable"));
    render(
      <OpenVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        renderInspection={() => null}
      />,
    );
    await chooseFolder("D:\\x");
    fireEvent.click(screen.getByText("Open"));
    await flush();
    screen.getByText("This folder is registered as read-only.");
    screen.getByText("The operation could not be completed.");
  });
});

describe("Open: a vault select's 409 acknowledgement_required shows the checklist", () => {
  it("names the policy the panel below has just set", async () => {
    const api = fakeShellApi({ inspection: inspectionFixture() });
    const store = makeStore(api);
    api.fail(
      "selectWorkspace",
      new ShellApiError(409, "acknowledgement_required", { extra: { required: ["git_present"] } }),
    );
    render(
      <OpenVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        renderInspection={() => null}
      />,
    );
    await chooseFolder("D:\\x");
    fireEvent.click(screen.getByText("Open"));
    await flush();
    screen.getByText("This folder is registered as read-only."); // throws if absent
    api.workspaces = async () => listingFixture([workspaceFixture({ policy: "protected" })]);
    await act(async () => {
      await store.refreshWorkspaces();
    });
    expect(screen.queryByText("This folder is registered as read-only.")).toBeNull();
  });

  it("gates Use this folder until every item is ticked, retries with exactly the required items, and reaches done", async () => {
    const api = fakeShellApi({ inspection: inspectionFixture() });
    const store = makeStore(api);
    api.fail(
      "selectWorkspace",
      new ShellApiError(409, "acknowledgement_required", {
        extra: { required: ["hooks_present", "git_present"] },
      }),
    );
    // The fake's own `record` only forwards (commandId, workspaceId) to `calls`, dropping a
    // third argument entirely, so the acknowledged list a retry sends is captured here instead,
    // the same way this file's own suggestion tests override one method to see what it was
    // called with.
    const originalSelect = api.selectWorkspace;
    const selectCalls: Array<[string, string | null, string[] | undefined]> = [];
    api.selectWorkspace = (id, workspaceId, acknowledged) => {
      selectCalls.push([id, workspaceId, acknowledged]);
      return originalSelect(id, workspaceId, acknowledged);
    };
    render(
      <OpenVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        renderInspection={() => null}
      />,
    );
    await chooseFolder("D:\\x");
    fireEvent.click(screen.getByText("Open"));
    await flush();

    const use = screen.getByRole("button", { name: "Use this folder" });
    expect(use.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByLabelText(/Claude Code hooks/));
    expect(use.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByLabelText(/Git repository/));
    expect(use.getAttribute("aria-disabled")).toBe("false");

    fireEvent.click(use);
    await flush();

    expect(selectCalls).toHaveLength(2);
    expect(selectCalls[1]?.[2]).toEqual(["hooks_present", "git_present"]);
    screen.getByText("Selection saved. The change takes effect when VIKI Agent restarts.");
    screen.getByText("Back to chat");
  });

  it("carries the union across two rounds, so a newly-missing item never drops one already ticked (R3)", async () => {
    const api = fakeShellApi({ inspection: inspectionFixture() });
    const store = makeStore(api);
    // The server re-inspects on every select and its 409 names only the items still missing
    // from what was sent — the reviewer's own failure scenario is a folder that gains a new
    // marker between one 409 and the retry, so the server's next 409 names a *different* single
    // item than the one it just named. A retry that sent only the latest 409's `required` would
    // alternate between the two forever; this scripts exactly that alternation and asserts the
    // third call carries both. The fake's own `record` drops the third argument, so each call is
    // captured by overriding the method directly, the same way the test above does.
    const originalSelect = api.selectWorkspace;
    const selectCalls: Array<[string, string | null, string[] | undefined]> = [];
    let attempt = 0;
    api.selectWorkspace = async (id, workspaceId, acknowledged) => {
      selectCalls.push([id, workspaceId, acknowledged]);
      attempt += 1;
      if (attempt === 1)
        throw new ShellApiError(409, "acknowledgement_required", {
          extra: { required: ["instructions_present"] },
        });
      if (attempt === 2)
        throw new ShellApiError(409, "acknowledgement_required", {
          extra: { required: ["claude_config_present"] },
        });
      return originalSelect(id, workspaceId, acknowledged);
    };
    render(
      <OpenVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        renderInspection={() => null}
      />,
    );
    await chooseFolder("D:\\x");
    fireEvent.click(screen.getByText("Open"));
    await flush();

    const firstUse = screen.getByRole("button", { name: "Use this folder" });
    expect(firstUse.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByLabelText(/CLAUDE\.local\.md or AGENTS\.md/));
    expect(firstUse.getAttribute("aria-disabled")).toBe("false");
    fireEvent.click(firstUse);
    await flush();

    // The second round's checklist starts over (only the newly-missing item is required here),
    // but the retry it gates must still carry the first round's item too.
    const secondUse = screen.getByRole("button", { name: "Use this folder" });
    expect(secondUse.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(screen.getByLabelText(/Claude Code settings/));
    expect(secondUse.getAttribute("aria-disabled")).toBe("false");
    fireEvent.click(secondUse);
    await flush();

    expect(selectCalls).toHaveLength(3);
    expect(selectCalls[1]?.[2]).toEqual(["instructions_present"]);
    expect(selectCalls[2]?.[2]).toEqual(["instructions_present", "claude_config_present"]);
    screen.getByText("Selection saved. The change takes effect when VIKI Agent restarts.");
    screen.getByText("Back to chat");
  });
});

describe("onCreated fires exactly once per successful create", () => {
  it("calls onCreated once with the create answer, and a rerender does not call it again", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    const onCreated = vi.fn();
    const { rerender } = render(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={vi.fn()}
        onCreated={onCreated}
      />,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Trip" } });
    act(() => void vi.advanceTimersByTime(150));
    await flush();
    fireEvent.click(screen.getByText("Create"));
    await flush();

    expect(onCreated).toHaveBeenCalledTimes(1);
    const result = onCreated.mock.calls[0]?.[0] as CreateVaultResult;
    expect(result.created_files).toEqual(["Welcome.md"]);
    expect(result.workspace.workspace_id).toBe(FAKE_WORKSPACE_ID);

    rerender(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={vi.fn()}
        onCreated={onCreated}
      />,
    );
    await flush();
    expect(onCreated).toHaveBeenCalledTimes(1);
  });

  it("never calls onCreated when the create itself is refused", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    api.fail("createVault", new ShellApiError(409, "destination_not_empty"));
    const onCreated = vi.fn();
    render(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={vi.fn()}
        onCreated={onCreated}
      />,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Trip" } });
    act(() => void vi.advanceTimersByTime(150));
    await flush();
    fireEvent.click(screen.getByText("Create"));
    await flush();

    expect(onCreated).not.toHaveBeenCalled();
  });

  it("still fires exactly once when the follow-up select fails, alongside the registered sentence", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    api.fail("selectWorkspace", new ShellApiError(503, "unavailable"));
    const onCreated = vi.fn();
    render(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={vi.fn()}
        onCreated={onCreated}
      />,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Trip" } });
    act(() => void vi.advanceTimersByTime(150));
    await flush();
    fireEvent.click(screen.getByText("Create"));
    await flush();

    expect(onCreated).toHaveBeenCalledTimes(1);
    screen.getByText("The vault is registered. Select it in Settings › Vault to try again.");
  });
});

describe("the vault opens after its team is made", () => {
  const selects = (api: FakeShellApi) =>
    api.calls.filter((call) => call.method === "selectWorkspace").length;

  async function createWith(onCreated: () => Promise<void>) {
    const api = fakeShellApi();
    const store = makeStore(api);
    const view = render(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={vi.fn()}
        onCreated={onCreated}
      />,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Trip" } });
    fireEvent.click(screen.getByText("Create"));
    await flush();
    return { api, view };
  }

  it("waits for the team, says so, and then selects the vault", async () => {
    let made: () => void = () => {};
    const { api } = await createWith(() => new Promise((resolve) => (made = resolve)));
    expect(selects(api)).toBe(0);
    screen.getByText("Making your team's Bots. Your vault opens when they are ready."); // throws if absent
    made();
    await flush();
    expect(selects(api)).toBe(1);
  });

  it("opens the vault although the team failed", async () => {
    const { api } = await createWith(() => Promise.reject(new Error("refused")));
    expect(selects(api)).toBe(1);
  });

  it("opens the vault once when the team takes longer than 20 seconds", async () => {
    let made: () => void = () => {};
    const { api } = await createWith(() => new Promise((resolve) => (made = resolve)));
    act(() => void vi.advanceTimersByTime(19_999));
    await flush();
    expect(selects(api)).toBe(0);
    act(() => void vi.advanceTimersByTime(1));
    await flush();
    expect(selects(api)).toBe(1);
    made();
    await flush();
    expect(selects(api)).toBe(1);
  });

  it("does not open the vault over another page the user went to meanwhile", async () => {
    let made: () => void = () => {};
    const { api, view } = await createWith(() => new Promise((resolve) => (made = resolve)));
    view.unmount();
    made();
    await flush();
    expect(selects(api)).toBe(0);
  });
});

describe("the example path and open_existing join follow the platform", () => {
  it("Create: a /home/you parent joins open_existing's path with /", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    const onOpenExisting = vi.fn();
    api.fail(
      "createVault",
      new ShellApiError(409, "destination_not_empty", { hint: "open_existing" }),
    );
    render(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={onOpenExisting}
      />,
    );
    await chooseFolder("/home/you/VIKI/Vaults");
    fireEvent.change(screen.getByLabelText("Folder name"), { target: { value: "Trip" } });
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Trip" } });
    fireEvent.click(screen.getByText("Create"));
    await flush();
    fireEvent.click(screen.getByText("Open as an existing folder"));
    expect(onOpenExisting).toHaveBeenCalledWith("/home/you/VIKI/Vaults/Trip");
  });

  it("Create: a Windows parent still joins open_existing's path with \\", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    const onOpenExisting = vi.fn();
    api.fail(
      "createVault",
      new ShellApiError(409, "destination_not_empty", { hint: "open_existing" }),
    );
    render(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={onOpenExisting}
      />,
    );
    await chooseFolder("D:\\VIKI\\Vaults");
    fireEvent.change(screen.getByLabelText("Folder name"), { target: { value: "Trip" } });
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Trip" } });
    fireEvent.click(screen.getByText("Create"));
    await flush();
    fireEvent.click(screen.getByText("Open as an existing folder"));
    expect(onOpenExisting).toHaveBeenCalledWith("D:\\VIKI\\Vaults\\Trip");
  });

  it("omits the mac example path on macOS", async () => {
    const restore = setPlatform("MacIntel");
    try {
      const api = fakeShellApi();
      const store = makeStore(api);
      render(
        <CreateVaultForm
          api={api}
          store={store}
          onBack={vi.fn()}
          onDone={vi.fn()}
          onGoToWorkspaces={vi.fn()}
          onOpenExisting={vi.fn()}
        />,
      );
      expect(screen.queryByText("/Users/you/VIKI/Vaults/My notes")).toBeNull();
    } finally {
      restore();
    }
  });

  it("omits the linux example path on Linux, in the Open form too", async () => {
    const restore = setPlatform("Linux x86_64");
    try {
      const api = fakeShellApi();
      const store = makeStore(api);
      render(
        <OpenVaultForm
          api={api}
          store={store}
          onBack={vi.fn()}
          onDone={vi.fn()}
          onGoToWorkspaces={vi.fn()}
          renderInspection={() => null}
        />,
      );
      expect(screen.queryByText("/home/you/VIKI/Vaults/My notes")).toBeNull();
    } finally {
      restore();
    }
  });

  it("omits the Windows example path on the default jsdom platform", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    render(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={vi.fn()}
      />,
    );
    expect(screen.queryByText("D:\\VIKI\\Vaults\\My notes")).toBeNull();
  });
});

describe("Escape is a second way to press Back", () => {
  it("waits while the opened vault is being chosen", async () => {
    const api = fakeShellApi();
    api.selectWorkspace = vi.fn(() => new Promise<never>(() => {}));
    const props = { api, store: makeStore(api), onBack: vi.fn(), onDone: vi.fn() };
    render(<OpenVaultForm {...props} onGoToWorkspaces={vi.fn()} renderInspection={() => null} />);
    await chooseFolder("D:\\Notes");
    fireEvent.click(screen.getByText("Open"));
    await flush();
    expect(api.selectWorkspace).toHaveBeenCalledOnce();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(props.onBack).not.toHaveBeenCalled();
  });

  it.each(["createVault", "openVault"] as const)("waits for a running %s", async (method) => {
    const api = fakeShellApi();
    let refuse: (error: ShellApiError) => void = () => undefined;
    api[method] = () => new Promise<never>((_resolve, reject) => (refuse = reject));
    const props = { api, store: makeStore(api), onBack: vi.fn(), onDone: vi.fn() };
    const { unmount } = render(
      method === "createVault" ? (
        <CreateVaultForm {...props} onGoToWorkspaces={vi.fn()} onOpenExisting={vi.fn()} />
      ) : (
        <OpenVaultForm {...props} onGoToWorkspaces={vi.fn()} renderInspection={() => null} />
      ),
    );
    if (method === "openVault") await chooseFolder("D:\\Notes");
    else fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Trip notes" } });
    fireEvent.click(screen.getByText(method === "createVault" ? "Create" : "Open"));
    fireEvent.keyDown(window, { key: "Escape" });
    expect(props.onBack).not.toHaveBeenCalled();

    refuse(new ShellApiError(409, "destination_not_empty"));
    await flush();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(props.onBack).toHaveBeenCalledTimes(1);
    unmount();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(props.onBack).toHaveBeenCalledTimes(1);
  });
});

describe("nothing submits natively", () => {
  // The record allows a `<form onSubmit={e => e.preventDefault()}>` whose buttons stay
  // `type="button"` (never `type="submit"`); the actual submit action always runs through an
  // explicit handler (a button's onClick, or PathForm's own Enter handling), never through the
  // form's own submit event. What is pinned here: every button is `type="button"`, and the
  // form's own submit event (Enter in a field the app did not itself intercept, a stray
  // `requestSubmit()`) is cancelled rather than left to navigate the page.
  it("CreateVaultForm and OpenVaultForm's <form> never actually submits", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    const { container: createContainer } = render(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={vi.fn()}
      />,
    );
    const createForm = createContainer.querySelector("form");
    expect(createForm).not.toBeNull();
    for (const button of createContainer.querySelectorAll("button"))
      expect(button.getAttribute("type")).toBe("button");
    expect(fireEvent.submit(createForm as HTMLFormElement)).toBe(false);

    const { container: openContainer } = render(
      <OpenVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        renderInspection={() => null}
      />,
    );
    const openForm = openContainer.querySelector("form");
    expect(openForm).not.toBeNull();
    for (const button of openContainer.querySelectorAll("button"))
      expect(button.getAttribute("type")).toBe("button");
    expect(fireEvent.submit(openForm as HTMLFormElement)).toBe(false);
  });
});

describe("the starter template choice reaches createVault", () => {
  it("viki is the default: hides the portable checkbox, shows the preview, and sends template viki with portable_metadata true", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    render(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={vi.fn()}
      />,
    );
    expect(screen.queryByLabelText("Write portable metadata")).toBeNull();
    screen.getByText(
      "AGENTS.md and CLAUDE.md: the persona and the vault's rules. The assistant is called VIKI and replies in English, or in the language you write in.",
    ); // throws if absent — the preview already shows the (default) names

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Trip" } });
    act(() => void vi.advanceTimersByTime(150));
    await flush();
    fireEvent.click(screen.getByText("Create"));
    await flush();

    const call = api.calls.find((item) => item.method === "createVault");
    const input = call?.args[1] as CreateVaultInput;
    expect(input.template).toBe("viki");
    expect(input.portable_metadata).toBe(true);
    // A vault has no language of its own: no field asks for one and none is sent.
    expect(screen.queryByLabelText("Vault language")).toBeNull();
    expect("language" in input).toBe(false);
  });

  it("Blank folder shows the checkbox again and sends template blank, with portable_metadata following it", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    render(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByLabelText("Blank folder"));
    fireEvent.click(screen.getByLabelText("Write portable metadata"));

    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Trip" } });
    act(() => void vi.advanceTimersByTime(150));
    await flush();
    fireEvent.click(screen.getByText("Create"));
    await flush();

    const call = api.calls.find((item) => item.method === "createVault");
    const input = call?.args[1] as CreateVaultInput;
    expect(input.template).toBe("blank");
    expect(input.portable_metadata).toBe(true);
  });

  // There is no "changing the template after a failed attempt mints a fresh command id" case:
  // it could only pass because jsdom lets a click change a disabled radio; no browser does. A
  // network_error locks the template radios (see retryLocked below), so that click can never
  // happen for real. The id-minting mechanism itself is already covered by "editing the folder
  // after a transport failure mints a fresh id..." above (a field that really does stay
  // editable), and what Retry actually resends while locked is covered by the lock describe
  // block below.
});

describe("a Retry locks the template and portable choices to what it reserved", () => {
  it("disables the radios and checkbox, shows why, and Retry resends the first attempt's template", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    api.fail("createVault", new ShellApiError(0, "network_error"));
    render(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByLabelText("Blank folder"));
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Trip" } });
    act(() => void vi.advanceTimersByTime(150));
    await flush();
    fireEvent.click(screen.getByText("Create"));
    await flush();

    const viki = screen.getByLabelText("Start with VIKI (recommended)") as HTMLInputElement;
    const blank = screen.getByLabelText("Blank folder") as HTMLInputElement;
    const checkbox = screen.getByLabelText("Write portable metadata") as HTMLInputElement;
    expect(viki.disabled).toBe(true);
    expect(blank.disabled).toBe(true);
    expect(checkbox.disabled).toBe(true);
    // A form-level retryable refusal: no real Cancel button sits on this screen, and
    // Back is no way to choose again either (a same-folder retry would just get open_existing),
    // so the lock line names only the control that is actually there.
    const reason = screen.getByText(
      "Retry continues this setup when its starter files and setup details still match.",
    );
    expect(checkbox.getAttribute("aria-describedby")).toBe(reason.id);
    expect(screen.queryByText(/Cancel to choose again/)).toBeNull();

    fireEvent.click(screen.getByText("Retry"));
    await flush();
    const calls = api.calls.filter((call) => call.method === "createVault");
    expect(calls).toHaveLength(2);
    const secondInput = calls[1]?.args[1] as CreateVaultInput;
    expect(secondInput.template).toBe("blank");
  });

  it("a stalled_cancel refusal keeps the Cancel sentence too, and its Cancel button really cancels", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    api.fail(
      "createVault",
      new ShellApiError(409, "destination_not_empty", {
        hint: "cancel_bootstrap",
        extra: { workspace_id: FAKE_WORKSPACE_ID },
      }),
    );
    render(
      <CreateVaultForm
        api={api}
        store={store}
        onBack={vi.fn()}
        onDone={vi.fn()}
        onGoToWorkspaces={vi.fn()}
        onOpenExisting={vi.fn()}
      />,
    );
    fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Trip" } });
    act(() => void vi.advanceTimersByTime(150));
    await flush();
    fireEvent.click(screen.getByText("Create"));
    await flush();

    const viki = screen.getByLabelText("Start with VIKI (recommended)") as HTMLInputElement;
    expect(viki.disabled).toBe(true);
    screen.getByText(
      "Cancel this setup to choose again. If the starter files or setup details changed, start a new setup.",
    );

    fireEvent.click(screen.getByText("Cancel"));
    await flush();
    const cancelCall = api.calls.find((call) => call.method === "cancelBootstrap");
    expect(cancelCall?.args[1]).toBe(FAKE_WORKSPACE_ID);
  });
});
