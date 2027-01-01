import {
  act,
  cleanup,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, test, vi } from "vitest";
import { MAGPIE_BASE_URL } from "../../clients/app/magpieApi";
import {
  ModelConnectionError,
  type ModelConnectionsApi,
  ModelConnectionsContext,
  type ModelConnectionsListing,
} from "../../clients/app/modelConnectionsApi";
import { ShellApiError } from "../../clients/app/shellApi";
import { createShellStore } from "../../state/shell";
import { AppStore } from "../../state/store";
import { fakeShellApi, settingsFixture } from "../../testShell";
import { usePrestartChip } from "../Composer/prestartChip";
import { ModelConnectionsPanel } from "./ModelConnectionsPanel";
import { ModelDefaultField } from "./ModelDefaultField";

afterEach(cleanup);
const empty: ModelConnectionsListing = { revision: 0, connections: [], default_model: null };
const id = "11111111-1111-4111-8111-111111111111";
const saved = {
  ...empty,
  revision: 1,
  connections: [
    {
      id,
      name: "My local model",
      base_url: "http://127.0.0.1:11434/v1",
      model: "example/model",
      api_mode: "chat_completions" as const,
      has_api_key: true,
      model_ref: `viki-llm/${id}/example/model`,
      is_default: false,
    },
  ],
};

function fakeApi(): ModelConnectionsApi {
  return {
    list: vi.fn(async () => empty),
    save: vi.fn(async () => saved),
    remove: vi.fn(async () => empty),
    updateKey: vi.fn(async () => ({ ...saved, revision: 2 })),
    test: vi.fn(async () => ["example/model"]),
    discover: vi.fn(async () => ["example/model"]),
  };
}

function expandAddConnection() {
  const summary = screen.getByText("Add connection", { exact: true });
  const details = summary.closest("details");
  if (!details) throw new Error("missing Add connection disclosure");
  if (!details.open) fireEvent.click(summary);
}

function withMagpie() {
  const state = {
    available: true,
    running: false,
    version: "0.1.3357",
    desktop: false,
    base_url: MAGPIE_BASE_URL,
  };
  return {
    ...fakeApi(),
    magpie: {
      status: vi.fn(async () => state),
      open: vi.fn(async () => ({ ...state, running: true })),
      view: vi.fn(async () => state),
      close: vi.fn(async () => state),
    },
  };
}

function magpieListing(model = "group/main", hasKey = false): ModelConnectionsListing {
  return {
    ...empty,
    revision: 1,
    connections: [
      {
        id,
        name: [...`Magpie · ${model}`].slice(0, 80).join(""),
        base_url: MAGPIE_BASE_URL,
        api_mode: "anthropic",
        model,
        has_api_key: hasKey,
        model_ref: `viki-llm/${id}/${model}`,
        is_default: false,
      },
    ],
  };
}

async function showModels(api: ModelConnectionsApi, settings = settingsFixture()) {
  const shellApi = fakeShellApi({ settings });
  const store = createShellStore(shellApi, new AppStore());
  await store.refreshSettings();
  const result = render(
    <ModelConnectionsContext.Provider value={api}>
      <ModelConnectionsPanel store={store} snapshot={store.getSnapshot()} />
    </ModelConnectionsContext.Provider>,
  );
  await act(async () => {});
  return { ...result, store, shellApi };
}

function chooseMagpie() {
  fireEvent.click(screen.getByRole("button", { name: "Choose a model or group" }));
  return within(screen.getByRole("group", { name: "Choose a model or group" }));
}

test("sign-in, Magpie and direct connections each have a separate settings card", async () => {
  const api = { ...withMagpie(), list: vi.fn(async () => saved) };
  const { container } = await showModels(api);
  const native = screen.getByRole("region", { name: "Claude Code sign-in" });
  const magpie = screen.getByRole("region", { name: "Magpie routing and providers" });
  const direct = screen.getByRole("region", { name: "Direct connections" });
  for (const card of [native, magpie, direct]) {
    expect(card.parentElement).toBe(container);
    expect(card.matches(".settings-card")).toBe(true);
    expect(within(card).getByRole("heading", { level: 3 })).toBeTruthy();
  }
  expect(within(native).getByText("Default for new chats")).toBeTruthy();
  expect(screen.getByText(/Other agents use their own/).closest(".settings-card")).toBeNull();
  expect(screen.getByText("Current default").closest(".settings-card")).toBeNull();
  expect(within(magpie).getByRole("button", { name: "Open Magpie" })).toBeTruthy();
  expect(within(magpie).getByText(/provider keys/i)).toBeTruthy();
  expect(within(direct).getByRole("button", { name: "Connect a local model" })).toBeTruthy();
  expect(
    within(direct).getByRole("button", { name: "Update API key: My local model" }),
  ).toBeTruthy();
  expect(within(direct).getByText(/Claude Code runs tools/)).toBeTruthy();
  expect(api.magpie.open).not.toHaveBeenCalled();
  expect(api.discover).not.toHaveBeenCalled();
});

test("an older list cannot overwrite a successful settings retry", async () => {
  const shell = fakeShellApi();
  shell.fail("settings", new ShellApiError(503, "unavailable"));
  const store = createShellStore(shell, new AppStore());
  await store.refreshSettings();
  const pending = Promise.withResolvers<ModelConnectionsListing>();
  const api = fakeApi();
  vi.mocked(api.list).mockReturnValueOnce(pending.promise).mockResolvedValue(saved);
  render(
    <ModelConnectionsContext.Provider value={api}>
      <ModelConnectionsPanel store={store} snapshot={store.getSnapshot()} />
    </ModelConnectionsContext.Provider>,
  );
  fireEvent.click(screen.getByRole("button", { name: "Reload connections" }));
  await screen.findByText("My local model");
  await act(async () => pending.resolve(empty));
  expect(screen.getByText("My local model")).toBeTruthy();
});

test("failed settings leave the default unavailable until a reload succeeds", async () => {
  const shell = fakeShellApi();
  shell.fail("settings", new ShellApiError(503, "unavailable"));
  const store = createShellStore(shell, new AppStore());
  await store.refreshSettings();
  const api = { ...withMagpie(), list: vi.fn(async () => saved) };
  const panel = () => (
    <ModelConnectionsContext.Provider value={api}>
      <ModelConnectionsPanel store={store} snapshot={store.getSnapshot()} />
    </ModelConnectionsContext.Provider>
  );
  const { rerender } = render(panel());
  await screen.findByText("My local model");
  const summary = within(screen.getByRole("region", { name: "Current default" }));
  expect(summary.queryByText(/Loading model connections/)).toBeNull();
  expect(summary.getByText("Settings unavailable")).toBeTruthy();
  const use = screen.getByRole("button", { name: "Use for new chats" });
  expect(use.matches(":disabled")).toBe(true);
  fireEvent.click(summary.getByRole("button", { name: "Reload connections" }));
  await waitFor(() => expect(store.getSnapshot().settingsStatus).toBe("ready"));
  rerender(panel());
  expect(summary.getByText("Claude Code sign-in")).toBeTruthy();
  expect(use.matches(":disabled")).toBe(false);
});

test("failed direct discovery keeps the unsaved Magpie gateway key", async () => {
  const api = {
    ...withMagpie(),
    discover: vi.fn(async () => {
      throw new ModelConnectionError("endpoint_unreachable");
    }),
  };
  await showModels(api);
  const picker = chooseMagpie();
  fireEvent.click(picker.getByText("Gateway access key", { selector: "summary" }));
  const gateway = picker.getByLabelText("Gateway access key") as HTMLInputElement;
  fireEvent.change(gateway, { target: { value: "synthetic-gateway-key" } });
  const direct = within(screen.getByRole("region", { name: "Direct connections" }));
  fireEvent.click(direct.getByRole("button", { name: "Connect a local model" }));
  fireEvent.click(direct.getByRole("button", { name: "Local server" }));
  fireEvent.click(direct.getByRole("button", { name: "List models" }));
  await direct.findByRole("alert");
  expect(gateway.value).toBe("synthetic-gateway-key");
  expect(api.discover).toHaveBeenCalledWith(
    expect.objectContaining({ api_key: "" }),
    expect.any(AbortSignal),
  );
});

test("unreadable saved connections explain how to reset without a reload or add form", async () => {
  const api = fakeApi();
  vi.mocked(api.list).mockRejectedValue(new ModelConnectionError("connections_unavailable"));
  await showModels(api);
  expect(screen.getByRole("alert").textContent).toBe(
    "Saved model connections can't be opened on this computer, for example because they were made on another computer or account. To start again, reset Settings in Data › Reset: that removes the saved connections and their keys.",
  );
  expect(screen.queryByText("Add connection")).toBeNull();
  expect(screen.queryByLabelText("Connection name")).toBeNull();
  expect(screen.queryByRole("button", { name: "Reload connections" })).toBeNull();
  expect(api.list).toHaveBeenCalledOnce();
});

function fullListing(): ModelConnectionsListing {
  const direct = saved.connections[0];
  if (!direct) throw new Error("missing direct connection");
  return {
    ...empty,
    connections: Array.from({ length: 8 }, (_, index) => {
      const connectionId = `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
      return {
        ...direct,
        id: connectionId,
        name: `Direct ${index}`,
        model_ref: `viki-llm/${connectionId}/example/model`,
      };
    }),
  };
}

function addDirect() {
  expandAddConnection();
  fireEvent.change(screen.getByLabelText("Connection name"), { target: { value: "Second" } });
  fireEvent.click(screen.getByRole("button", { name: "Local server" }));
  fireEvent.change(screen.getByLabelText("Model ID"), { target: { value: "m" } });
  fireEvent.click(screen.getByRole("button", { name: "Save connection" }));
}

function renewKey() {
  fireEvent.click(screen.getByRole("button", { name: "Update API key: My local model" }));
  fireEvent.change(screen.getByLabelText("New API key: My local model"), {
    target: { value: "synthetic-key" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save API key" }));
}

test.each(["remove", "save", "updateKey"] as const)(
  "%s refreshes the listing once after a layout save",
  async (method) => {
    const api = fakeApi();
    vi.mocked(api.list).mockResolvedValueOnce(saved);
    const { store } = await showModels(api, settingsFixture({}, { revision: saved.revision }));
    const current = store.getSnapshot().settings;
    if (!current) throw new Error("missing settings");
    act(() =>
      store.adoptSettings({
        ...current,
        revision: current.revision + 1,
        values: { ...current.values, "layout.panes": "x" },
      }),
    );
    vi.mocked(api.list).mockResolvedValue({
      ...saved,
      revision: current.revision + 1,
      connections: saved.connections.map((row) => ({ ...row })),
    });
    vi.mocked(api[method]).mockRejectedValueOnce(new ModelConnectionError("stale_revision"));
    if (method === "save") addDirect();
    else if (method === "remove")
      fireEvent.click(screen.getByRole("button", { name: "Remove connection: My local model" }));
    else renewKey();
    await act(async () => {});
    expect(api.list).toHaveBeenCalledTimes(2);
    const calls = vi.mocked(api[method]).mock.calls;
    expect(calls.map((args) => args[method === "updateKey" ? 1 : 0])).toEqual([1, 2]);
    if (method === "updateKey")
      expect(api.updateKey).toHaveBeenLastCalledWith(
        id,
        2,
        "synthetic-key",
        expect.any(AbortSignal),
      );
    expect(screen.queryByRole("alert")).toBeNull();
  },
);

test.each(["missing", "changed", "full", "second conflict"])(
  "a stale connection write stops at a %s listing",
  async (reason) => {
    const api = fakeApi();
    const connections =
      reason === "missing"
        ? []
        : reason === "full"
          ? fullListing().connections
          : saved.connections.map((row) => ({ ...row, is_default: reason === "changed" }));
    vi.mocked(api.list)
      .mockResolvedValueOnce(saved)
      .mockResolvedValue({ ...saved, revision: 2, connections });
    const method = reason === "full" ? "save" : reason === "missing" ? "updateKey" : "remove";
    vi.mocked(api[method]).mockRejectedValue(new ModelConnectionError("stale_revision"));
    await showModels(api);
    if (method === "save") addDirect();
    else if (method === "updateKey") renewKey();
    else fireEvent.click(screen.getByRole("button", { name: "Remove connection: My local model" }));
    await act(async () => {});
    expect(screen.getByRole("alert").textContent).toContain("Settings changed");
    expect(api.list).toHaveBeenCalledTimes(2);
    expect(api[method]).toHaveBeenCalledTimes(reason === "second conflict" ? 2 : 1);
  },
);

test("key renewal does not retry after the endpoint changed", async () => {
  const api = fakeApi();
  vi.mocked(api.list)
    .mockResolvedValueOnce(saved)
    .mockResolvedValue({
      ...saved,
      revision: 2,
      connections: saved.connections.map((row) => ({
        ...row,
        base_url: "https://models.example/v1",
      })),
    });
  vi.mocked(api.updateKey).mockRejectedValueOnce(new ModelConnectionError("stale_revision"));
  await showModels(api);
  renewKey();
  await act(async () => {});
  expect(screen.getByRole("alert").textContent).toContain("Settings changed");
  expect(api.updateKey).toHaveBeenCalledOnce();
  expect((screen.getByLabelText("New API key: My local model") as HTMLInputElement).value).toBe("");
});

test("a failed listing explains the unavailable default and can be reloaded there", async () => {
  const api = { ...withMagpie(), list: vi.fn(async () => saved) };
  api.list.mockRejectedValueOnce(new ModelConnectionError("unavailable"));
  await showModels(api, settingsFixture({ "chat.default_model": saved.connections[0]?.model_ref }));
  const summary = within(screen.getByRole("region", { name: "Current default" }));
  expect(summary.getByRole("alert")).toBeTruthy();
  expect(summary.getByText("Unavailable saved connection")).toBeTruthy();
  fireEvent.click(summary.getByRole("button", { name: "Reload connections" }));
  await summary.findByText("My local model");
  expect(summary.queryByRole("alert")).toBeNull();
  expect(api.save).not.toHaveBeenCalled();
});

test("a direct connection error stays visible in its card after the form closes", async () => {
  const api = {
    ...withMagpie(),
    discover: vi.fn(async () => {
      throw new ModelConnectionError("endpoint_unreachable");
    }),
  };
  await showModels(api);
  fireEvent.click(screen.getByRole("button", { name: "Connect a local model" }));
  fireEvent.click(screen.getByRole("button", { name: "Local server" }));
  fireEvent.click(screen.getByRole("button", { name: "List models" }));
  const alert = await screen.findByRole("alert");
  const direct = screen.getByRole("region", { name: "Direct connections" });
  fireEvent.click(within(direct).getByText("Add connection"));
  expect(alert.closest("details")).toBeNull();
  expect(within(direct).getByRole("alert")).toBe(alert);
  fireEvent.click(within(direct).getByRole("button", { name: "Reload connections" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
});

test("a saved direct default remains visible with Add connection collapsed", async () => {
  const api = { ...withMagpie(), list: vi.fn(async () => saved) };
  const result = await showModels(
    api,
    settingsFixture({ "chat.default_model": saved.connections[0]?.model_ref }),
  );
  const heading = screen.getByRole("heading", { name: "Claude Code sign-in" });
  expect(heading.querySelector('img[src$="/claude.svg"]')).toBeTruthy();
  expect(result.container.querySelector('img[src*="/brand/mark.png"]')).toBeNull();
  const advanced = screen.getByText("Add connection").closest("details");
  expect(advanced?.open).toBe(false);
  const current = result.container.querySelector(".llm-current");
  expect(current?.textContent).toContain("My local model");
  expect(current?.textContent).toContain("Direct connection");
  expect(current?.textContent).not.toContain("Claude Code sign-in");
  expect(result.shellApi.calls.some((call) => call.method === "patchSettings")).toBe(false);
  expect(api.save).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Use Claude Code sign-in for new chats" }));
  await waitFor(() =>
    expect(result.shellApi.calls.find((call) => call.method === "patchSettings")?.args[2]).toEqual({
      "chat.default_agent": "claude",
      "chat.default_model": null,
    }),
  );
});

test("a missing qualified default remains visibly unavailable without a fallback or mutation", async () => {
  const reference = `viki-llm/${id}/missing-model`;
  const api = withMagpie();
  const result = await showModels(api, settingsFixture({ "chat.default_model": reference }));
  const current = result.container.querySelector(".llm-current");
  expect(current?.textContent).toContain("Unavailable saved connection");
  expect(current?.textContent).toContain(reference);
  expect(current?.textContent).not.toContain("Claude Code sign-in");
  expect(result.shellApi.calls.some((call) => call.method === "patchSettings")).toBe(false);
  expect(api.save).not.toHaveBeenCalled();
});

test.each(["native", "__proto__", "<group>/Model:V1", `group/${"🧪".repeat(180)}`])(
  "Magpie discovers and saves the exact opaque model %s without provider fields or a default change",
  async (model) => {
    const api = {
      ...withMagpie(),
      discover: vi.fn(async () => [model]),
      save: vi.fn<ModelConnectionsApi["save"]>(async () => magpieListing(model)),
    };
    const result = await showModels(api);
    const picker = chooseMagpie();
    expect(api.discover).not.toHaveBeenCalled();
    expect(api.test).not.toHaveBeenCalled();
    expect(picker.queryByLabelText("API base URL")).toBeNull();
    expect(picker.queryByLabelText("API format")).toBeNull();
    expect(picker.queryByLabelText("Connection name")).toBeNull();
    expect(picker.queryByLabelText("API key (optional for local servers)")).toBeNull();
    expect(
      picker.getByText("Gateway access key", { selector: "summary" }).closest("details")?.open,
    ).toBe(false);
    fireEvent.click(picker.getByRole("button", { name: "List models" }));
    const selection = await picker.findByLabelText("Magpie model or routing group", {});
    expect((selection as HTMLSelectElement).value).toBe(model);
    expect((selection as HTMLSelectElement).labels?.[0]?.textContent).toBe(
      "Magpie model or routing group",
    );
    expect(api.discover).toHaveBeenCalledWith(
      {
        name: "Magpie",
        base_url: MAGPIE_BASE_URL,
        api_mode: "anthropic",
        model: "",
        api_key: "",
      },
      expect.any(AbortSignal),
    );
    expect(picker.getByRole("option", { name: model }).textContent).toBe(model);
    expect(result.container.querySelector("group")).toBeNull();
    fireEvent.click(picker.getByRole("button", { name: "Add model to VIKI" }));
    await waitFor(() => expect(api.save).toHaveBeenCalledOnce());
    const connection = api.save.mock.calls[0]?.[1];
    expect(connection).toEqual({
      name: [...`Magpie · ${model}`].slice(0, 80).join(""),
      base_url: MAGPIE_BASE_URL,
      api_mode: "anthropic",
      model,
      api_key: "",
    });
    expect([...(connection?.name ?? "")].length).toBeLessThanOrEqual(80);
    expect(api.test).not.toHaveBeenCalled();
    expect(result.shellApi.calls.some((call) => call.method === "patchSettings")).toBe(false);
    expect(screen.queryByLabelText("Gateway access key")).toBeNull();
    await screen.findByRole("button", { name: "Use for new chats" });
    fireEvent.click(screen.getByRole("button", { name: "Use for new chats" }));
    await waitFor(() =>
      expect(
        result.shellApi.calls.find((call) => call.method === "patchSettings")?.args[2],
      ).toEqual({
        "chat.default_agent": "claude",
        "chat.default_model": magpieListing(model).connections[0]?.model_ref,
      }),
    );
  },
);

test("an optional gateway key belongs only to Magpie discovery/save and clears after saving", async () => {
  const api = { ...withMagpie(), save: vi.fn(async () => magpieListing("example/model", true)) };
  await showModels(api);
  expandAddConnection();
  fireEvent.change(screen.getByLabelText("API key (optional for local servers)"), {
    target: { value: "other-key" },
  });
  const picker = chooseMagpie();
  fireEvent.click(picker.getByText("Gateway access key", { selector: "summary" }));
  fireEvent.change(picker.getByLabelText("Gateway access key"), {
    target: { value: "gateway-key" },
  });
  fireEvent.click(picker.getByRole("button", { name: "List models" }));
  await picker.findByLabelText("Magpie model or routing group");
  expect(api.discover).toHaveBeenCalledWith(
    expect.objectContaining({ api_key: "gateway-key" }),
    expect.any(AbortSignal),
  );
  fireEvent.click(picker.getByRole("button", { name: "Add model to VIKI" }));
  await waitFor(() =>
    expect(api.save).toHaveBeenCalledWith(0, expect.objectContaining({ api_key: "gateway-key" })),
  );
  expect(
    (screen.getByLabelText("API key (optional for local servers)") as HTMLInputElement).value,
  ).toBe("other-key");
  expect(screen.queryByLabelText("Gateway access key")).toBeNull();
  const reopened = chooseMagpie();
  expect((reopened.getByLabelText("Gateway access key") as HTMLInputElement).value).toBe("");
});

test("a retry after a failed Magpie add sends the typed gateway key again", async () => {
  const save = vi
    .fn<ModelConnectionsApi["save"]>()
    .mockRejectedValueOnce(new ModelConnectionError("busy"))
    .mockResolvedValue(magpieListing("example/model", true));
  await showModels({ ...withMagpie(), save });
  const picker = chooseMagpie();
  fireEvent.change(picker.getByLabelText("Gateway access key"), {
    target: { value: "gateway-key" },
  });
  fireEvent.click(picker.getByRole("button", { name: "List models" }));
  await picker.findByLabelText("Magpie model or routing group");
  fireEvent.click(picker.getByRole("button", { name: "Add model to VIKI" }));
  await within(screen.getByRole("region", { name: "Magpie routing and providers" })).findByRole(
    "alert",
  );
  fireEvent.click(picker.getByRole("button", { name: "Add model to VIKI" }));
  await waitFor(() => expect(save).toHaveBeenCalledTimes(2));
  expect(save.mock.calls.map((call) => call[1].api_key)).toEqual(["gateway-key", "gateway-key"]);
});

test("an existing managed Responses route is kept as Magpie and duplicate selection never recreates it", async () => {
  const listing = magpieListing("example/model", true);
  const existing = listing.connections[0];
  if (!existing) throw new Error("missing managed connection");
  existing.api_mode = "responses";
  const api = { ...withMagpie(), list: vi.fn(async () => listing) };
  const result = await showModels(api);
  const magpie = screen.getByRole("region", { name: "Magpie routing and providers" });
  expect(magpie.querySelector(".llm-connection")).toBeTruthy();
  expect(
    screen.getByRole("button", { name: "Update gateway key: Magpie · example/model" }),
  ).toBeTruthy();
  const picker = chooseMagpie();
  fireEvent.click(picker.getByRole("button", { name: "List models" }));
  await picker.findByText("This model or group is already added to VIKI.");
  expect(picker.getByRole("button", { name: "Add model to VIKI" }).matches(":disabled")).toBe(true);
  fireEvent.submit(
    picker.getByRole("button", { name: "Add model to VIKI" }).closest("form") as HTMLFormElement,
  );
  expect(api.save).not.toHaveBeenCalled();
  expect(api.updateKey).not.toHaveBeenCalled();
  expect(listing.connections[0]?.api_mode).toBe("responses");
  expect(listing.connections[0]?.has_api_key).toBe(true);
  expect(result.shellApi.calls.some((call) => call.method === "patchSettings")).toBe(false);
});

test.each(["read-only", "capacity", "loading"])(
  "Magpie selection respects %s fences",
  async (kind) => {
    const api = {
      ...withMagpie(),
      list: vi.fn<ModelConnectionsApi["list"]>(async () =>
        kind === "capacity" ? fullListing() : empty,
      ),
    };
    if (kind === "loading") api.list.mockImplementation(() => new Promise(() => {}));
    await showModels(api, settingsFixture({}, { read_only: kind === "read-only" }));
    expect(
      screen.getByRole("button", { name: "Choose a model or group" }).matches(":disabled"),
    ).toBe(true);
    expect(screen.getByRole("button", { name: "Open Magpie" }).matches(":disabled")).toBe(false);
    expect(screen.getByRole("button", { name: "Connect a local model" }).matches(":disabled")).toBe(
      true,
    );
    expandAddConnection();
    expect(screen.getByRole("button", { name: "Save connection" }).matches(":disabled")).toBe(true);
    if (kind === "capacity") {
      for (const name of ["Magpie routing and providers", "Direct connections"]) {
        expect(within(screen.getByRole("region", { name })).getByText(/up to 8/)).toBeTruthy();
      }
    }
    expect(api.discover).not.toHaveBeenCalled();
    expect(api.save).not.toHaveBeenCalled();
  },
);

test.each(["empty", "unavailable", "stale_revision"])(
  "Magpie reports %s without inventing a saved model",
  async (outcome) => {
    const api = {
      ...withMagpie(),
      discover: vi.fn(async () => (outcome === "empty" ? [] : ["example/model"])),
      save: vi.fn(async () => {
        throw new ModelConnectionError("stale_revision");
      }),
    };
    if (outcome === "unavailable")
      api.discover.mockRejectedValue(new ModelConnectionError("endpoint_unreachable"));
    await showModels(api);
    const picker = chooseMagpie();
    fireEvent.change(picker.getByLabelText("Gateway access key"), {
      target: { value: "gateway-key" },
    });
    fireEvent.click(picker.getByRole("button", { name: "List models" }));
    if (outcome === "empty") {
      await picker.findByText(/Magpie returned no models/);
      expect(picker.queryByRole("button", { name: "Add model to VIKI" })).toBeNull();
      fireEvent.click(picker.getByRole("button", { name: "Cancel" }));
      expect(screen.queryByLabelText("Gateway access key")).toBeNull();
    } else {
      if (outcome === "stale_revision") {
        await picker.findByLabelText("Magpie model or routing group");
        fireEvent.click(picker.getByRole("button", { name: "Add model to VIKI" }));
      }
      const magpie = within(screen.getByRole("region", { name: "Magpie routing and providers" }));
      await magpie.findByRole("alert");
      expect(magpie.getByRole("button", { name: "Reload connections" })).toBeTruthy();
      // A refused save keeps the key for the retry; a failed listing drops it.
      expect((picker.getByLabelText("Gateway access key") as HTMLInputElement).value).toBe(
        outcome === "stale_revision" ? "gateway-key" : "",
      );
      expect(screen.getByRole("alert").textContent).toContain(
        outcome === "stale_revision" ? "Settings changed" : "Couldn't complete",
      );
    }
    expect(api.test).not.toHaveBeenCalled();
  },
);

test("Magpie opens on request and its model picker does not reuse the direct connection key", async () => {
  const state = {
    available: true,
    running: false,
    version: "0.1.3357",
    desktop: false,
    base_url: "http://127.0.0.1:3426/v1",
  };
  const magpie = {
    status: vi.fn(async () => state),
    open: vi.fn(async () => ({ ...state, running: true })),
    view: vi.fn(async () => state),
    close: vi.fn(async () => state),
  };
  const api = { ...fakeApi(), magpie };
  const store = createShellStore(fakeShellApi(), new AppStore());
  await store.refreshSettings();
  render(
    <ModelConnectionsContext.Provider value={api}>
      <ModelConnectionsPanel store={store} snapshot={store.getSnapshot()} />
    </ModelConnectionsContext.Provider>,
  );
  const open = await screen.findByRole("button", { name: "Open Magpie" });
  await waitFor(() => expect(open.matches(":disabled")).toBe(false));
  expect(magpie.open).not.toHaveBeenCalled();
  expandAddConnection();
  fireEvent.change(screen.getByLabelText("API key (optional for local servers)"), {
    target: { value: "synthetic-other-provider-key" },
  });
  fireEvent.change(screen.getByLabelText("Model ID"), { target: { value: "another-model" } });
  fireEvent.click(screen.getByRole("button", { name: "Choose a model or group" }));
  const picker = within(screen.getByRole("group", { name: "Choose a model or group" }));
  expect(picker.queryByLabelText("Connection name")).toBeNull();
  expect(picker.queryByLabelText("API base URL")).toBeNull();
  expect(picker.queryByLabelText("API format")).toBeNull();
  expect(picker.queryByLabelText("API key (optional for local servers)")).toBeNull();
  expect((picker.getByLabelText("Gateway access key") as HTMLInputElement).value).toBe("");
  expect((screen.getByLabelText("Model ID") as HTMLInputElement).value).toBe("another-model");
  expect(
    (screen.getByLabelText("API key (optional for local servers)") as HTMLInputElement).value,
  ).toBe("synthetic-other-provider-key");
  fireEvent.click(open);
  await waitFor(() => expect(magpie.open).toHaveBeenCalledOnce());
  expect(magpie.open).toHaveBeenCalledWith(null, expect.any(AbortSignal));
  expect(api.save).not.toHaveBeenCalled();
  expect(api.test).not.toHaveBeenCalled();
  expect(api.discover).not.toHaveBeenCalled();
});

test("a build without Magpie shows its setup instruction and disables its controls", async () => {
  const magpie = {
    status: vi.fn(async () => ({
      available: false,
      running: false,
      version: "0.1.3357",
      desktop: false,
      base_url: "http://127.0.0.1:3426/v1",
    })),
    open: vi.fn(),
    view: vi.fn(),
    close: vi.fn(),
  };
  const store = createShellStore(fakeShellApi(), new AppStore());
  await store.refreshSettings();
  render(
    <ModelConnectionsContext.Provider value={{ ...fakeApi(), magpie }}>
      <ModelConnectionsPanel store={store} snapshot={store.getSnapshot()} />
    </ModelConnectionsContext.Provider>,
  );
  await screen.findByText(/Magpie is missing from this build/);
  expect(screen.getByRole("button", { name: "Open Magpie" }).matches(":disabled")).toBe(true);
  expect(screen.getByRole("button", { name: "Choose a model or group" }).matches(":disabled")).toBe(
    true,
  );
  expect(magpie.open).not.toHaveBeenCalled();
});

test("Magpie cannot replace the draft while another endpoint's model discovery is pending", async () => {
  let complete!: (models: string[]) => void;
  const api = {
    ...fakeApi(),
    magpie: {
      status: vi.fn(async () => ({
        available: true,
        running: false,
        version: "0.1.3357",
        desktop: true,
        base_url: "http://127.0.0.1:3426/v1",
      })),
      open: vi.fn(),
      view: vi.fn(),
      close: vi.fn(),
    },
    discover: vi.fn<ModelConnectionsApi["discover"]>(
      () =>
        new Promise((resolve) => {
          complete = resolve;
        }),
    ),
  };
  const store = createShellStore(fakeShellApi(), new AppStore());
  await store.refreshSettings();
  render(
    <ModelConnectionsContext.Provider value={api}>
      <ModelConnectionsPanel store={store} snapshot={store.getSnapshot()} />
    </ModelConnectionsContext.Provider>,
  );
  const connect = await screen.findByRole("button", { name: "Choose a model or group" });
  await waitFor(() => expect(connect.matches(":disabled")).toBe(false));
  expandAddConnection();
  fireEvent.click(screen.getByRole("button", { name: "Local server" }));
  fireEvent.click(screen.getByRole("button", { name: "List models" }));
  expect(connect.matches(":disabled")).toBe(true);
  fireEvent.click(connect);
  expect((screen.getByLabelText("API base URL") as HTMLInputElement).value).toBe(
    "http://127.0.0.1:11434/v1",
  );
  await act(async () => complete(["local-model"]));
  await waitFor(() => expect(connect.matches(":disabled")).toBe(false));
  fireEvent.click(connect);
  expect((screen.getByLabelText("API base URL") as HTMLInputElement).value).toBe(
    "http://127.0.0.1:11434/v1",
  );
  expect(screen.getByRole("group", { name: "Choose a model or group" })).toBeTruthy();
  expect((screen.getByLabelText("Model ID") as HTMLInputElement).value).toBe("local-model");
});

test("opening setup makes no provider test; saving clears the key and choosing a default is separate", async () => {
  const api = fakeApi();
  const shellApi = fakeShellApi();
  const store = createShellStore(shellApi, new AppStore());
  await store.refreshSettings();
  render(
    <ModelConnectionsContext.Provider value={api}>
      <ModelConnectionsPanel store={store} snapshot={store.getSnapshot()} />
    </ModelConnectionsContext.Provider>,
  );
  await screen.findByText("Add connection");
  expandAddConnection();
  await waitFor(() =>
    expect(screen.getByLabelText("Connection name").matches(":disabled")).toBe(false),
  );
  expect(api.test).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText("Connection name"), {
    target: { value: "My local model" },
  });
  fireEvent.click(screen.getByText("Local server"));
  fireEvent.change(screen.getByLabelText("Model ID"), { target: { value: "example/model" } });
  fireEvent.change(screen.getByLabelText("API key (optional for local servers)"), {
    target: { value: "synthetic-api-key" },
  });
  fireEvent.click(screen.getByText("Test connection"));
  await screen.findByText("The endpoint returned a complete response.");
  expect(api.test).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText("Save connection"));
  await screen.findByText("My local model");
  expect(
    (screen.getByLabelText("API key (optional for local servers)") as HTMLInputElement).value,
  ).toBe("");
  expect(shellApi.calls.some((call) => call.method === "patchSettings")).toBe(false);
  fireEvent.click(screen.getByText("Use for new chats"));
  await waitFor(() =>
    expect(shellApi.calls.some((call) => call.method === "patchSettings")).toBe(true),
  );
});

test("the default model field shows the connection name, with an opaque route kept out of its label", async () => {
  const api = { ...fakeApi(), list: vi.fn(async () => saved) };
  const onChange = vi.fn();
  render(
    <ModelConnectionsContext.Provider value={api}>
      <span id="model-label">Default model</span>
      <ModelDefaultField
        value={`viki-llm/${id}/example/model`}
        labelId="model-label"
        disabled={false}
        onChange={onChange}
      />
    </ModelConnectionsContext.Provider>,
  );
  await screen.findByText("My local model · example/model");
  expect(screen.queryByText(`viki-llm/${id}/example/model`)).toBeNull();
  fireEvent.change(screen.getByLabelText("Default model"), { target: { value: "native" } });
  expect(onChange).toHaveBeenCalledWith(null);
});

test("a new chat can pick a connection without changing the global default", async () => {
  const api = { ...fakeApi(), list: vi.fn(async () => saved) };
  const prefs = {
    get: vi.fn(async () => ({ model: null, effort: "high" })),
    save: vi.fn(async (_key: string, changes: { model?: string; effort?: string }) => ({
      model: changes.model ?? null,
      effort: "high",
    })),
  };
  const wrapper = ({ children }: { children: ReactNode }) => (
    <ModelConnectionsContext.Provider value={api}>{children}</ModelConnectionsContext.Provider>
  );
  const { result } = renderHook(
    () =>
      usePrestartChip({ api: prefs, models: undefined, chatKey: id, enabled: true, refreshKey: 0 }),
    { wrapper },
  );
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(result.current.chip?.models[0]?.label).toBe("My local model · example/model");
  act(() => result.current.hold("model", `viki-llm/${id}/example/model`));
  expect(prefs.save).not.toHaveBeenCalled();
  await act(async () => {
    expect(await result.current.commit(id)).toBe(true);
  });
  expect(prefs.save).toHaveBeenCalledWith(id, { model: `viki-llm/${id}/example/model` });
  expect(api.save).not.toHaveBeenCalled();
});

test("a late default-model save preserves a newer draft, and an external choice switches fields", async () => {
  let reply!: () => void;
  const pending = new Promise<void>((resolve) => {
    reply = resolve;
  });
  const onChange = vi.fn((value: string | null) => {
    void pending.then(() => rerender(field(value ?? "")));
  });
  const field = (value: string) => (
    <ModelDefaultField value={value} labelId="label" disabled={false} onChange={onChange} />
  );
  const { rerender } = render(field("first"));
  fireEvent.change(screen.getByLabelText("Model ID"), { target: { value: "second" } });
  fireEvent.blur(screen.getByLabelText("Model ID"));
  expect(onChange).toHaveBeenLastCalledWith("second");
  fireEvent.change(screen.getByLabelText("Model ID"), { target: { value: "third" } });
  await act(async () => reply()); // the first save's delayed response
  expect((screen.getByLabelText("Model ID") as HTMLInputElement).value).toBe("third");
  fireEvent.blur(screen.getByLabelText("Model ID"));
  expect(onChange).toHaveBeenLastCalledWith("third");
  rerender(field(`viki-llm/${id}/example/model`));
  expect(screen.queryByLabelText("Model ID")).toBeNull();
  rerender(field("other-native"));
  expect((screen.getByLabelText("Model ID") as HTMLInputElement).value).toBe("other-native");
});

test.each([null, "stale_revision", "authentication_failed"])(
  "renewal keeps the saved identity and reports only a completed save (%s)",
  async (failure) => {
    const api = { ...fakeApi(), list: vi.fn(async () => saved) };
    if (failure)
      api.updateKey = vi.fn(async () => {
        throw new ModelConnectionError(failure);
      });
    const store = createShellStore(fakeShellApi(), new AppStore());
    await store.refreshSettings();
    render(
      <ModelConnectionsContext.Provider value={api}>
        <ModelConnectionsPanel store={store} snapshot={store.getSnapshot()} />
      </ModelConnectionsContext.Provider>,
    );
    await screen.findByText("My local model");
    fireEvent.click(screen.getByRole("button", { name: "Update API key: My local model" }));
    const input = screen.getByLabelText("New API key: My local model") as HTMLInputElement;
    expect(input.type).toBe("password");
    expect(input.value).toBe("");
    fireEvent.change(input, { target: { value: "synthetic-replacement-key" } });
    fireEvent.click(screen.getByRole("button", { name: "Save API key" }));
    await waitFor(() =>
      expect(api.updateKey).toHaveBeenCalledWith(
        id,
        1,
        "synthetic-replacement-key",
        expect.any(AbortSignal),
      ),
    );
    await act(async () => Promise.resolve());
    expect(screen.getByText("My local model")).toBeTruthy();
    expect(screen.queryByText("synthetic-replacement-key")).toBeNull();
    if (failure) {
      expect(screen.queryByText("API key updated.")).toBeNull();
      expect(screen.getByRole("alert").textContent).toBe(
        failure === "stale_revision"
          ? "Settings changed in another window. Reload the connections before saving again."
          : "The server rejected authentication. Check the API key for this endpoint.",
      );
    } else {
      expect(screen.getByText("API key updated.")).toBeTruthy();
      expect(screen.queryByLabelText("New API key: My local model")).toBeNull();
      expect(api.save).not.toHaveBeenCalled();
      expect(api.remove).not.toHaveBeenCalled();
    }
  },
);

test("leaving an unfinished key renewal aborts it and does not report a completed save", async () => {
  let resolve!: (value: ModelConnectionsListing) => void;
  const api = {
    ...fakeApi(),
    list: vi.fn(async () => saved),
    updateKey: vi.fn<ModelConnectionsApi["updateKey"]>(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    ),
  };
  const store = createShellStore(fakeShellApi(), new AppStore());
  await store.refreshSettings();
  const panel = () => (
    <ModelConnectionsContext.Provider value={api}>
      <ModelConnectionsPanel store={store} snapshot={store.getSnapshot()} />
    </ModelConnectionsContext.Provider>
  );
  const first = render(panel());
  await screen.findByText("My local model");
  fireEvent.click(screen.getByRole("button", { name: "Update API key: My local model" }));
  fireEvent.change(screen.getByLabelText("New API key: My local model"), {
    target: { value: "synthetic-replacement-key" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Save API key" }));
  const signal = api.updateKey.mock.calls[0]?.[3];
  expect(signal?.aborted).toBe(false);
  first.unmount();
  expect(signal?.aborted).toBe(true);
  render(panel());
  await act(async () => resolve(saved));
  expect(screen.queryByText("API key updated.")).toBeNull();
  expect(screen.queryByLabelText("New API key: My local model")).toBeNull();
});

test("a direct connection activates its agent and model in the same save", async () => {
  const api = { ...fakeApi(), list: vi.fn(async () => saved) };
  const settings = settingsFixture({ "chat.default_model": saved.connections[0]?.model_ref });
  const { container, shellApi } = await showModels(api, {
    ...settings,
    effective: { ...settings.effective, "chat.default_agent": "codex" },
  });
  expect(container.querySelector(".llm-current")?.textContent).toContain("Codex");
  expect(container.querySelector(".llm-current")?.textContent).toContain(
    "Choosing a default here switches new chats to Claude Code.",
  );
  expect(container.querySelector(".llm-current")?.textContent).not.toContain("My local model");
  fireEvent.click(screen.getByRole("button", { name: "Use for new chats" }));
  await waitFor(() =>
    expect(
      shellApi.calls.filter((call) => call.method === "patchSettings").map((call) => call.args[2]),
    ).toEqual([
      { "chat.default_agent": "claude", "chat.default_model": saved.connections[0]?.model_ref },
    ]),
  );
});

test("local setup is discoverable and only checks tool calling on request", async () => {
  const api = { ...fakeApi(), testTools: vi.fn(async () => {}) };
  await showModels(api);
  fireEvent.click(screen.getByRole("button", { name: "Connect a local model" }));
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Local server" }));
  fireEvent.click(screen.getByRole("button", { name: "LM Studio" }));
  expect((screen.getByLabelText("API base URL") as HTMLInputElement).value).toBe(
    "http://127.0.0.1:1234/v1",
  );
  fireEvent.change(screen.getByLabelText("Connection name"), { target: { value: "Local" } });
  fireEvent.change(screen.getByLabelText("Model ID"), { target: { value: "model-1" } });
  expect(api.testTools).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Test tool calling" }));
  await screen.findByText(/The model called the test tool/);
  expect(api.testTools).toHaveBeenCalledWith(
    expect.objectContaining({
      base_url: "http://127.0.0.1:1234/v1",
      model: "model-1",
      api_key: "",
      api_mode: "chat_completions",
    }),
    expect.any(AbortSignal),
  );
  expect(api.test).not.toHaveBeenCalled();
  expect(api.save).not.toHaveBeenCalled();
  api.testTools.mockRejectedValueOnce(new ModelConnectionError("tool_check_failed"));
  fireEvent.click(screen.getByRole("button", { name: "Test tool calling" }));
  expect((await screen.findByRole("alert")).textContent).toContain(
    "did not complete the simulated tool call",
  );
  expect(screen.queryByText(/The model called the test tool/)).toBeNull();
});

test.each(["manual", "preset"])(
  "changing endpoint via %s isolates keys, model IDs and test results",
  async (method) => {
    const api = fakeApi();
    await showModels(api);
    expandAddConnection();
    fireEvent.click(screen.getByRole("button", { name: "Cloud or custom API" }));
    const key = screen.getByLabelText("API key (optional for local servers)") as HTMLInputElement;
    const model = screen.getByLabelText("Model ID") as HTMLInputElement;
    fireEvent.change(screen.getByLabelText("Connection name"), { target: { value: "Direct" } });
    fireEvent.change(key, { target: { value: "synthetic-key" } });
    fireEvent.change(model, { target: { value: "example/model" } });
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
    await screen.findByText("The endpoint returned a complete response.");
    if (method === "manual")
      fireEvent.change(screen.getByLabelText("API base URL"), {
        target: { value: "https://models.example/v1" },
      });
    else fireEvent.click(screen.getByRole("button", { name: "Local server" }));
    expect(key.value).toBe("");
    expect(model.value).toBe("");
    expect(screen.queryByText("The endpoint returned a complete response.")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "List models" }));
    await waitFor(() =>
      expect(api.discover).toHaveBeenCalledWith(
        expect.objectContaining({ api_key: "", model: "" }),
        expect.any(AbortSignal),
      ),
    );
  },
);

test("pasted spaces are not sent, when adding a connection or updating its key", async () => {
  const api = { ...fakeApi(), list: vi.fn(async () => saved) };
  await showModels(api);
  expandAddConnection();
  const type = (label: string, value: string) =>
    fireEvent.change(screen.getByLabelText(label), { target: { value } });
  type("Connection name", " Work ");
  type("API base URL", " https://api.example.invalid/v1 ");
  type("Model ID", " example/model ");
  type("API key (optional for local servers)", "sk-1 ");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Test connection" }));
  });
  expect(vi.mocked(api.test).mock.calls[0]?.[0]).toMatchObject({
    name: "Work",
    base_url: "https://api.example.invalid/v1",
    model: "example/model",
    api_key: "sk-1",
  });

  fireEvent.click(screen.getByRole("button", { name: "Update API key: My local model" }));
  type("New API key: My local model", " sk-2 ");
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Save API key" }));
  });
  expect(vi.mocked(api.updateKey).mock.calls[0]?.[2]).toBe("sk-2");
});

test.each([
  [
    "invalid_connection",
    "Check the name, URL, model ID and key. The URL, model ID and key can't contain spaces.",
  ],
  ["busy", "Two connection checks are already running. Try again when one finishes."],
  ["connection_limit", "The connection list is full. Remove a connection before adding another."],
])("a %s refusal says what to change, for a check and for a new key", async (code, sentence) => {
  const refuse = async () => {
    throw new ModelConnectionError(code);
  };
  const api = {
    ...fakeApi(),
    list: vi.fn(async () => saved),
    discover: vi.fn(refuse),
    updateKey: vi.fn(refuse),
  };
  await showModels(api);
  fireEvent.click(screen.getByRole("button", { name: "Connect a local model" }));
  fireEvent.click(screen.getByRole("button", { name: "Local server" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "List models" }));
  });
  expect(screen.getByRole("alert").textContent).toBe(sentence);

  fireEvent.click(screen.getByRole("button", { name: "Update API key: My local model" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Save API key" }));
  });
  expect(screen.getAllByText(sentence)).toHaveLength(2);
});

test("the fields stop where the server stops", async () => {
  await showModels(fakeApi());
  expandAddConnection();
  expect((screen.getByLabelText("Connection name") as HTMLInputElement).maxLength).toBe(80);
  expect((screen.getByLabelText("Model ID") as HTMLInputElement).maxLength).toBe(512);
});

test.each(["at once", "on the next press"])(
  "a removal whose answer was lost is found %s",
  async (when) => {
    const api = fakeApi();
    vi.mocked(api.list).mockResolvedValue(saved);
    vi.mocked(api.remove).mockRejectedValueOnce(new ModelConnectionError("unavailable"));
    await showModels(api);
    if (when === "on the next press")
      vi.mocked(api.list).mockRejectedValueOnce(new ModelConnectionError("unavailable"));
    vi.mocked(api.list).mockResolvedValue({ ...empty, revision: 2 });
    const press = async () => {
      fireEvent.click(screen.getByRole("button", { name: "Remove connection: My local model" }));
      await act(async () => {});
    };
    await press();
    if (when === "on the next press") {
      vi.mocked(api.remove).mockRejectedValueOnce(new ModelConnectionError("stale_revision"));
      await press();
    }
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("My local model")).toBeNull();
  },
);

test("a Magpie model whose saved answer was lost is not added again", async () => {
  const api = withMagpie();
  vi.mocked(api.save).mockRejectedValueOnce(new ModelConnectionError("unavailable"));
  await showModels(api);
  vi.mocked(api.list).mockResolvedValue(magpieListing("example/model"));
  const picker = chooseMagpie();
  fireEvent.click(picker.getByRole("button", { name: "List models" }));
  await picker.findByLabelText("Magpie model or routing group");
  fireEvent.click(picker.getByRole("button", { name: "Add model to VIKI" }));
  await act(async () => {});
  expect(api.save).toHaveBeenCalledOnce();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("group", { name: "Choose a model or group" })).toBeNull();
});

test.each(["at once", "on the next press"])(
  "a save whose answer was lost is found %s and not stored twice",
  async (when) => {
    const api = fakeApi();
    const stored = {
      ...saved,
      connections: saved.connections.map((row) => ({ ...row, name: "Second", model: "m" })),
    };
    vi.mocked(api.save).mockRejectedValueOnce(new ModelConnectionError("unavailable"));
    await showModels(api);
    if (when === "at once") vi.mocked(api.list).mockResolvedValue(stored);
    else
      vi.mocked(api.list)
        .mockRejectedValueOnce(new ModelConnectionError("unavailable"))
        .mockResolvedValue(stored);
    expandAddConnection();
    fireEvent.change(screen.getByLabelText("Connection name"), { target: { value: "Second" } });
    fireEvent.click(screen.getByRole("button", { name: "Local server" }));
    fireEvent.change(screen.getByLabelText("Model ID"), { target: { value: "m" } });
    fireEvent.change(screen.getByLabelText("API key (optional for local servers)"), {
      target: { value: "synthetic-key" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save connection" }));
    await act(async () => {});
    if (when === "on the next press") {
      vi.mocked(api.save).mockRejectedValueOnce(new ModelConnectionError("stale_revision"));
      fireEvent.click(screen.getByRole("button", { name: "Save connection" }));
      await act(async () => {});
    }
    expect(api.save).toHaveBeenCalledTimes(when === "at once" ? 1 : 2);
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>("Connection name").value).toBe("");
  },
);
