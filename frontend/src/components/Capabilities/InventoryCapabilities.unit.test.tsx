import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  type InventoryApi,
  InventoryApiError,
  type McpServerRow,
  type ToolInventory,
} from "../../clients/conversations/inventoryApi";
import { CapabilitiesView } from "./CapabilitiesView";
import { InventoryCapabilities, type InventoryCapabilitiesProps } from "./InventoryCapabilities";
import { useChatInventory } from "./useChatInventory";

afterEach(cleanup);

function InventoryHarness({
  api,
  chats,
  category,
}: Omit<InventoryCapabilitiesProps, "observation"> & { api: InventoryApi }) {
  const observation = useChatInventory(api, chats);
  return <InventoryCapabilities observation={observation} chats={chats} category={category} />;
}

const chats = [
  { sessionId: "alpha", title: "Alpha" },
  { sessionId: "beta", title: "Beta" },
] as const;
const server = (overrides: Partial<McpServerRow> = {}): McpServerRow => ({
  name: "workspace-connection",
  status: "connected",
  scope: "dynamic",
  source: "dynamic",
  server_name: null,
  server_version: null,
  egress: null,
  tools: [],
  tools_omitted: false,
  ...overrides,
});
const inventory = (overrides: Partial<ToolInventory> = {}): ToolInventory => ({
  observed_at: "2026-10-12T01:00:00Z",
  mcp_servers: [],
  mcp_tools: [],
  system_tools: [],
  skills: [],
  memory_files: [],
  agents: [],
  reasons: {},
  ...overrides,
});
function selectChat(id = "alpha"): void {
  fireEvent.change(screen.getByRole("combobox", { name: "Running chat" }), {
    target: { value: id },
  });
}

const codex = [{ ...chats[0], agent: "codex" as const }];
function codexReport(overrides: Partial<ToolInventory> = {}) {
  return inventory({
    system_tools: null,
    mcp_tools: null,
    agents: null,
    memory_files: null,
    reasons: {
      system_tools: "unrecognized",
      mcp_tools: "unrecognized",
      agents: "unrecognized",
      memory_files: "unrecognized",
    },
    skills: ["review"],
    mcp_servers: [
      server({ name: "first", source: null, scope: null, tools: ["read", "write"] }),
      server({
        name: "second",
        source: null,
        scope: null,
        tools: ["read", "trace"],
        tools_omitted: true,
      }),
    ],
    ...overrides,
  });
}

it("groups Codex tool names by server without inferring load state or plugin membership", async () => {
  const get = vi
    .fn<InventoryApi["get"]>()
    .mockResolvedValueOnce(codexReport())
    .mockResolvedValueOnce(
      codexReport({
        mcp_servers: null,
        reasons: { ...codexReport().reasons, mcp_servers: "timeout" },
      }),
    )
    .mockResolvedValueOnce(codexReport({ mcp_servers: [] }));
  render(<CapabilitiesView chats={codex} inventoryApi={{ get }} />);
  fireEvent.click(screen.getByRole("tab", { name: "Tools" }));
  await act(async () => selectChat());
  expect(screen.getByText(/2 of 2 reported MCP servers.*Partial observation/)).toBeTruthy();
  expect(screen.getByText("write")).toBeTruthy();
  expect(screen.getByText("Tool availability").nextElementSibling?.textContent).toBe(
    "Not reported",
  );
  fireEvent.change(screen.getByRole("searchbox"), { target: { value: "Trace" } });
  const detail = screen.getByRole("article", { name: "second" });
  expect(within(detail).getByText("trace")).toBeTruthy();
  expect(within(detail).getByText("Some tool names were omitted.")).toBeTruthy();
  expect(screen.queryByText("write")).toBeNull();
  fireEvent.click(screen.getByRole("tab", { name: "Plugins" }));
  expect(screen.queryByRole("article")).toBeNull();
  expect(screen.getByText(/plugin membership is unknown/)).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "Tools" }));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Refresh inventory" }));
  });
  expect(screen.getByText(/The request timed out/)).toBeTruthy();
  expect(screen.queryByText("trace")).toBeNull();
  expect(screen.queryByText("No MCP servers reported.")).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Refresh inventory" }));
  });
  expect(screen.getByText("No MCP servers reported.")).toBeTruthy();
  expect(screen.queryByText(/The request timed out/)).toBeNull();
});

it.each(["Tools", "Plugins"])(
  "keeps the chat from %s in Skills, but Browse Skills opens the catalog",
  async (name) => {
    const get = vi.fn(async () => codexReport());
    const sources = vi.fn(async () => []);
    render(
      <CapabilitiesView
        chats={codex}
        inventoryApi={{ get }}
        nativeApi={{ sources, catalog: vi.fn() }}
        canManageNative
        native={<div>Manage</div>}
      />,
    );
    await act(async () => {});
    fireEvent.click(screen.getByRole("tab", { name }));
    await act(async () => selectChat());
    await act(async () => {
      fireEvent.click(screen.getByRole("tab", { name: "Skills" }));
    });
    expect(
      screen.getByRole("button", { name: "Running chat skills" }).getAttribute("aria-pressed"),
    ).toBe("true");
    expect(screen.getByRole("button", { name: /^\/review/ })).toBeTruthy();
    expect(get).toHaveBeenCalledOnce();
    expect(sources).toHaveBeenCalledOnce();
    screen.getByRole("tab", { name: "Skills" }).focus();
    for (const key of ["ArrowRight", "ArrowLeft"]) {
      fireEvent.keyDown(document.activeElement as HTMLElement, { key });
      expect(screen.queryByRole("combobox", { name: "Running chat" })).toBeNull();
      fireEvent.keyDown(document.activeElement as HTMLElement, { key });
      expect(screen.getByRole<HTMLSelectElement>("combobox", { name: "Running chat" }).value).toBe(
        "alpha",
      );
    }
    expect(get).toHaveBeenCalledOnce();
    fireEvent.click(screen.getByRole("tab", { name: "Subagents" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Browse Skills" }));
    });
    expect(
      screen.getByRole("button", { name: "Claude Code catalog" }).getAttribute("aria-pressed"),
    ).toBe("true");
  },
);
function deferred() {
  let resolve: (value: ToolInventory) => void = () => {};
  const promise = new Promise<ToolInventory>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

it("reads only the selected chat and shows its exact tool evidence with search counts", async () => {
  const get = vi.fn(() =>
    Promise.resolve(
      inventory({
        system_tools: ["Read"],
        mcp_tools: [{ name: "search-workspace", server: "workspace-connection", loaded: false }],
        mcp_servers: [server({ source: "project", scope: "local", status: "needs-auth" })],
      }),
    ),
  );
  render(<InventoryHarness api={{ get }} chats={chats} category="tools" />);
  expect(get).not.toHaveBeenCalled();
  selectChat();
  const row = await screen.findByRole("button", { name: /search-workspace/ });
  expect(get).toHaveBeenCalledWith("alpha", expect.any(AbortSignal));
  expect(screen.getByText(/2 of 2 reported tools/)).toBeTruthy();
  fireEvent.click(row);
  const detail = screen.getByRole("article", { name: "search-workspace" });
  expect(within(detail).getByText("project")).toBeTruthy();
  expect(within(detail).getByText("local")).toBeTruthy();
  expect(within(detail).getByText("needs-auth")).toBeTruthy();
  expect(within(detail).getByText("Not loaded")).toBeTruthy();
  fireEvent.change(screen.getByRole("searchbox", { name: "Search tools" }), {
    target: { value: "Read" },
  });
  expect(screen.queryByRole("button", { name: /search-workspace/ })).toBeNull();
  expect(screen.getByText(/1 of 2 reported tools/)).toBeTruthy();
  expect(screen.queryByRole("switch")).toBeNull();
});

it("requires explicit plugin source, not dynamic scope or a plugin-looking name", async () => {
  const get = vi.fn(() =>
    Promise.resolve(
      inventory({
        mcp_servers: [
          server(),
          server({ name: "plugin-looking", source: null }),
          server({ name: "actual-plugin", source: "plugin", scope: "project", status: "disabled" }),
        ],
      }),
    ),
  );
  render(<InventoryHarness api={{ get }} chats={chats} category="plugins" />);
  selectChat();
  fireEvent.click(await screen.findByRole("button", { name: /actual-plugin/ }));
  expect(screen.queryByRole("button", { name: /workspace-connection/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /plugin-looking/ })).toBeNull();
  expect(screen.getByText(/1 of 1 reported plugin sources/)).toBeTruthy();
  expect(screen.getByText(/Source not reported for 1 connection/)).toBeTruthy();
  const detail = screen.getByRole("article", { name: "actual-plugin" });
  expect(within(detail).getByText("plugin")).toBeTruthy();
  expect(within(detail).getByText("project")).toBeTruthy();
  expect(within(detail).getByText("disabled")).toBeTruthy();
});

it("retains unknown tool-part reasons alongside the known list", async () => {
  const get = vi.fn(() =>
    Promise.resolve(
      inventory({
        system_tools: ["Read"],
        mcp_tools: null,
        reasons: { mcp_tools: "unrecognized" },
      }),
    ),
  );
  render(<InventoryHarness api={{ get }} chats={chats} category="tools" />);
  selectChat();
  expect(await screen.findByRole("button", { name: /Read/ })).toBeTruthy();
  expect(screen.getByText("MCP tools: The reply had an unexpected shape.")).toBeTruthy();
  expect(screen.getByText(/Partial observation/)).toBeTruthy();
});

it("aborts old selections and rejects late responses even if the API ignores abort", async () => {
  const first = deferred();
  const second = deferred();
  const get = vi.fn<InventoryApi["get"]>((id) => (id === "alpha" ? first.promise : second.promise));
  render(<InventoryHarness api={{ get }} chats={chats} category="tools" />);
  selectChat();
  const firstSignal = get.mock.calls[0]?.[1] as AbortSignal | undefined;
  selectChat("beta");
  expect(firstSignal?.aborted).toBe(true);
  await act(async () => {
    second.resolve(inventory({ system_tools: ["BetaTool"] }));
  });
  await screen.findByRole("button", { name: /BetaTool/ });
  await act(async () => {
    first.resolve(inventory({ system_tools: ["AlphaTool"] }));
  });
  expect(screen.queryByRole("button", { name: /AlphaTool/ })).toBeNull();
  expect(screen.getByRole("button", { name: /BetaTool/ })).toBeTruthy();
});

it("clears selected-chat evidence on removal and aborts its request", async () => {
  const first = deferred();
  const get = vi.fn<InventoryApi["get"]>(() => first.promise);
  const api = { get };
  const { rerender } = render(<InventoryHarness api={api} chats={chats} category="tools" />);
  selectChat();
  const signal = get.mock.calls[0]?.[1];
  rerender(<InventoryHarness api={api} chats={[chats[1]]} category="tools" />);
  expect(signal?.aborted).toBe(true);
  await act(async () => {
    first.resolve(inventory({ system_tools: ["RemovedTool"] }));
  });
  expect(screen.queryByRole("button", { name: /RemovedTool/ })).toBeNull();
  expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("");
});

it("replaces API ownership without accepting the previous owner's late answer", async () => {
  const first = deferred();
  const second = deferred();
  const oldGet = vi.fn<InventoryApi["get"]>(() => first.promise);
  const newGet = vi.fn<InventoryApi["get"]>(() => second.promise);
  const { rerender } = render(
    <InventoryHarness api={{ get: oldGet }} chats={chats} category="tools" />,
  );
  selectChat();
  const signal = oldGet.mock.calls[0]?.[1];
  rerender(<InventoryHarness api={{ get: newGet }} chats={chats} category="tools" />);
  expect(signal?.aborted).toBe(true);
  expect(newGet).toHaveBeenCalledWith("alpha", expect.any(AbortSignal));
  await act(async () => {
    second.resolve(inventory({ system_tools: ["NewOwnerTool"] }));
  });
  await screen.findByRole("button", { name: /NewOwnerTool/ });
  await act(async () => {
    first.resolve(inventory({ system_tools: ["OldOwnerTool"] }));
  });
  expect(screen.queryByRole("button", { name: /OldOwnerTool/ })).toBeNull();
});

it("aborts unmount and distinguishes not-running refusal from other failures", async () => {
  const first = deferred();
  const get = vi.fn<InventoryApi["get"]>(() => first.promise);
  const { unmount } = render(<InventoryHarness api={{ get }} chats={chats} category="tools" />);
  selectChat();
  const signal = get.mock.calls[0]?.[1];
  unmount();
  expect(signal?.aborted).toBe(true);
  await act(async () => {
    first.resolve(inventory());
  });
  render(
    <InventoryHarness
      api={{ get: () => Promise.reject(new InventoryApiError(409, "not_running")) }}
      chats={chats}
      category="tools"
    />,
  );
  selectChat();
  expect(await screen.findByText("This chat is not running.")).toBeTruthy();
});

it("keeps a single chat report across skills, tools and plugins, with local filters", async () => {
  const get = vi.fn<InventoryApi["get"]>(async () =>
    inventory({
      skills: ["plan", "plan-more", "vendor:read"],
      skill_details: {
        partial: true,
        rows: [
          { name: "plan-more", description: "<b>Trace an issue</b>", scope: "repo" },
          { name: "other", description: "Never offered", scope: "user" },
        ],
      },
      system_tools: ["Read"],
      mcp_servers: [server({ source: "plugin" })],
    }),
  );
  const skills = vi.fn();
  const running = [{ ...chats[0], agent: "codex" as const }];
  const { container } = render(<CapabilitiesView chats={running} inventoryApi={{ get, skills }} />);
  expect(get).not.toHaveBeenCalled();
  expect(screen.getByRole("option", { name: /Codex.*Alpha/ })).toBeTruthy();
  await act(async () => selectChat());
  expect(get).toHaveBeenCalledWith("alpha", expect.any(AbortSignal));
  expect(skills).not.toHaveBeenCalled();
  expect(screen.getByText(/3 of 3 reported skills.*Partial observation/)).toBeTruthy();
  expect(screen.queryByText(/Claude manages|Manage provider capabilities with Claude/)).toBeNull();
  expect(screen.queryByText("Never offered")).toBeNull();
  expect(screen.getByRole("button", { name: /^vendor:read/ })).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^\/vendor:read/ })).toBeNull();
  const search = screen.getByRole("searchbox", { name: "Search skills" });
  for (const value of ["trace", "/plan-more", "repo"]) {
    fireEvent.change(search, { target: { value } });
    expect(screen.getByText(/1 of 3 reported skills/)).toBeTruthy();
    expect(screen.getByRole("button", { name: /^\/plan-more/ })).toBeTruthy();
    const detail = screen.getByRole("article", { name: "/plan-more" });
    expect(within(detail).getByText("<b>Trace an issue</b>")).toBeTruthy();
    expect(within(detail).getByText("repo")).toBeTruthy();
    expect(container.querySelector("b")).toBeNull();
  }
  fireEvent.click(screen.getByRole("tab", { name: "Tools" }));
  expect(screen.getByRole("button", { name: /^Read/ })).toBeTruthy();
  fireEvent.click(screen.getByRole("tab", { name: "Plugins" }));
  expect(screen.getByRole("button", { name: /^workspace-connection/ })).toBeTruthy();
  expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe("alpha");
  expect(get).toHaveBeenCalledTimes(1);
});

it("separates the Claude catalog from live skills and routes management locally", async () => {
  const sources = vi.fn(async () => []);
  const get = vi.fn(async () => inventory({ skills: ["sample"] }));
  render(
    <CapabilitiesView
      chats={chats}
      nativeApi={{ sources, catalog: vi.fn() }}
      inventoryApi={{ get }}
      native={<div>Manage</div>}
      canManageNative
    />,
  );
  await act(async () => {});
  const catalog = screen.getByRole("button", { name: "Claude Code catalog" });
  expect(catalog.getAttribute("aria-pressed")).toBe("true");
  fireEvent.click(screen.getByRole("button", { name: "Running chat skills" }));
  expect(screen.queryByRole("button", { name: "Manage native capabilities" })).toBeNull();
  expect(get).not.toHaveBeenCalled();
  await act(async () => selectChat());
  expect(screen.getByRole("button", { name: /^\/sample/ })).toBeTruthy();
  expect(sources).toHaveBeenCalledOnce();
  await act(async () => {
    fireEvent.click(catalog);
  });
  expect(screen.queryByRole("button", { name: /^\/sample/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Manage native capabilities" }));
  expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Subagents" }));
});

it("distinguishes unknown, incomplete, empty and failed skill reports on refresh", async () => {
  const get = vi
    .fn<InventoryApi["get"]>()
    .mockResolvedValueOnce(inventory({ skills: null, reasons: { skills: "timeout" } }))
    .mockResolvedValueOnce(inventory({ skills: [], skill_details: { partial: true, rows: [] } }))
    .mockResolvedValueOnce(inventory({ skills: [] }))
    .mockRejectedValueOnce(new InventoryApiError(409, "not_running"));
  render(<InventoryHarness api={{ get }} chats={chats} category="skills" />);
  await act(async () => selectChat());
  expect(screen.getByText(/Skill count unavailable/)).toBeTruthy();
  expect(screen.getByText(/The request timed out/)).toBeTruthy();
  const refresh = () =>
    act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Refresh inventory" }));
    });
  await refresh();
  expect(screen.getByText(/Partial observation/)).toBeTruthy();
  expect(screen.queryByText("No skills reported in this session.")).toBeNull();
  await refresh();
  expect(screen.getByText("No skills reported in this session.")).toBeTruthy();
  await refresh();
  expect(screen.getByText("This chat is not running.")).toBeTruthy();
  expect(screen.queryByText("No skills reported in this session.")).toBeNull();
});

it("rejects an older agent's answer after handoff in the same chat", async () => {
  const first = deferred();
  const get = vi
    .fn<InventoryApi["get"]>()
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce(inventory({ skills: ["new"] }));
  const api = { get };
  const { rerender } = render(
    <InventoryHarness api={api} chats={[{ ...chats[0], agent: "claude" }]} category="skills" />,
  );
  selectChat();
  await act(async () =>
    rerender(
      <InventoryHarness api={api} chats={[{ ...chats[0], agent: "codex" }]} category="skills" />,
    ),
  );
  expect(get.mock.calls[0]?.[1]?.aborted).toBe(true);
  await act(async () => first.resolve(inventory({ skills: ["old"] })));
  expect(screen.queryByRole("button", { name: /^\/old/ })).toBeNull();
  expect(screen.getByRole("button", { name: /^\/new/ })).toBeTruthy();
});
