import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { StrictMode } from "react";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  type InventoryApi,
  InventoryApiError,
  type McpServerRow,
  type McpServerStatus,
  type ToolInventory,
} from "../../clients/conversations/inventoryApi";
import { ConnectorsTab } from "./ConnectorsTab";
import { type RailSubject, railSubject } from "./railSubject";

afterEach(cleanup);

const CHAT: RailSubject = { kind: "chat", sessionId: "s-1" };
const OTHER: RailSubject = { kind: "chat", sessionId: "s-2" };
const NONE: RailSubject = { kind: "none" };

function server(name: string, status: McpServerStatus = "connected"): McpServerRow {
  return {
    name,
    status,
    scope: null,
    source: null,
    server_name: null,
    server_version: null,
    egress: null,
    tools: null,
    tools_omitted: false,
  };
}

function inventory(
  servers: McpServerRow[] | null,
  reasons: ToolInventory["reasons"] = {},
): ToolInventory {
  return {
    observed_at: null,
    mcp_servers: servers,
    mcp_tools: null,
    skills: null,
    memory_files: null,
    system_tools: null,
    agents: null,
    reasons,
  };
}

interface Call {
  sessionId: string;
  signal: AbortSignal | undefined;
  resolve: (value: ToolInventory) => void;
  reject: (error: unknown) => void;
}

/** A fake whose every read stays pending until the test settles it, so a test decides the order. */
function pendingApi(): { api: InventoryApi; get: ReturnType<typeof vi.fn>; calls: Call[] } {
  const calls: Call[] = [];
  const get = vi.fn(
    (sessionId: string, signal?: AbortSignal) =>
      new Promise<ToolInventory>((resolve, reject) => {
        calls.push({ sessionId, signal, resolve, reject });
      }),
  );
  return { api: { get }, get, calls };
}

function answering(result: ToolInventory | Error): {
  api: InventoryApi;
  get: ReturnType<typeof vi.fn>;
} {
  const get = vi.fn(async () => {
    if (result instanceof Error) throw result;
    return result;
  });
  return { api: { get }, get };
}

function tab(props: {
  active?: boolean;
  subject?: RailSubject;
  inventoryApi?: InventoryApi;
  refreshKey?: string;
}) {
  return (
    <ConnectorsTab
      active={props.active ?? true}
      subject={props.subject ?? CHAT}
      inventoryApi={props.inventoryApi}
      skills={<p>skills-slot</p>}
      {...(props.refreshKey === undefined ? {} : { refreshKey: props.refreshKey })}
    />
  );
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

describe("railSubject", () => {
  test("no session id is none, whatever the bot", () => {
    expect(railSubject(null, null)).toEqual({ kind: "none" });
    expect(railSubject(null, "b1")).toEqual({ kind: "none" });
  });
  test("a session id alone is a chat", () => {
    expect(railSubject("s-1", null)).toEqual({ kind: "chat", sessionId: "s-1" });
  });
  test("a session id with a bot is a bot", () => {
    expect(railSubject("s-1", "b1")).toEqual({ kind: "bot", sessionId: "s-1", botId: "b1" });
  });
});

describe("ConnectorsTab reading", () => {
  test("an inactive tab never reads", () => {
    const { api, get } = pendingApi();
    render(tab({ active: false, inventoryApi: api }));
    expect(get).not.toHaveBeenCalled();
  });

  test("activating reads once with the id and an AbortSignal, then lists the rows", async () => {
    const { api, get, calls } = pendingApi();
    render(tab({ inventoryApi: api }));
    expect(get).toHaveBeenCalledTimes(1);
    expect(calls[0]?.sessionId).toBe("s-1");
    expect(calls[0]?.signal).toBeInstanceOf(AbortSignal);
    expect(screen.getByText("Reading MCP servers…")).toBeTruthy();
    await act(async () => {
      calls[0]?.resolve(
        inventory([
          server("alpha"),
          server("beta", "failed"),
          server("gamma", "needs-auth"),
          server("delta", "pending"),
          server("eps", "disabled"),
        ]),
      );
    });
    expect(screen.getByText("alpha")).toBeTruthy();
    expect(screen.getByText("Connected")).toBeTruthy();
    expect(screen.getByText("Failed").getAttribute("data-status")).toBe("failed");
    expect(screen.getByText("Needs authorization").getAttribute("data-status")).toBe("needs-auth");
    expect(screen.getByText("Pending")).toBeTruthy();
    expect(screen.getByText("Disabled")).toBeTruthy();
    expect(screen.getByText("5")).toBeTruthy();
    expect(screen.queryByText("Reading MCP servers…")).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  test("deactivate then activate reads again", async () => {
    const { api, get } = answering(inventory([server("alpha")]));
    const view = render(tab({ inventoryApi: api }));
    await settle();
    view.rerender(tab({ active: false, inventoryApi: api }));
    expect(get).toHaveBeenCalledTimes(1);
    view.rerender(tab({ active: true, inventoryApi: api }));
    await settle();
    expect(get).toHaveBeenCalledTimes(2);
  });

  test("deactivating keeps the last rows on screen", async () => {
    const { api } = answering(inventory([server("alpha")]));
    const view = render(tab({ inventoryApi: api }));
    await settle();
    view.rerender(tab({ active: false, inventoryApi: api }));
    expect(screen.getByText("alpha")).toBeTruthy();
  });

  test("a session change while active reads the new session and aborts the old read", () => {
    const { api, get, calls } = pendingApi();
    const view = render(tab({ subject: CHAT, inventoryApi: api }));
    view.rerender(tab({ subject: OTHER, inventoryApi: api }));
    expect(get).toHaveBeenCalledTimes(2);
    expect(calls[0]?.signal?.aborted).toBe(true);
    expect(calls[1]?.sessionId).toBe("s-2");
    expect(calls[1]?.signal?.aborted).toBe(false);
  });

  test("a late answer of the old session is not shown", async () => {
    const { api, calls } = pendingApi();
    const view = render(tab({ subject: CHAT, inventoryApi: api }));
    view.rerender(tab({ subject: OTHER, inventoryApi: api }));
    await act(async () => {
      calls[0]?.resolve(inventory([server("stale")]));
    });
    expect(screen.queryByText("stale")).toBeNull();
    expect(screen.getByText("Reading MCP servers…")).toBeTruthy();
  });

  test("deactivating while pending aborts the read and a late answer is not shown", async () => {
    const { api, calls } = pendingApi();
    const view = render(tab({ inventoryApi: api }));
    view.rerender(tab({ active: false, inventoryApi: api }));
    expect(calls[0]?.signal?.aborted).toBe(true);
    await act(async () => {
      calls[0]?.resolve(inventory([server("late")]));
    });
    expect(screen.queryByText("late")).toBeNull();
  });

  test("a late failure after deactivating is not shown", async () => {
    const { api, calls } = pendingApi();
    const view = render(tab({ inventoryApi: api }));
    view.rerender(tab({ active: false, inventoryApi: api }));
    await act(async () => {
      calls[0]?.reject(new InventoryApiError(500, "unavailable"));
    });
    expect(screen.queryByText("Could not read this chat's MCP servers.")).toBeNull();
  });

  test("unmounting aborts the read", () => {
    const { api, calls } = pendingApi();
    const view = render(tab({ inventoryApi: api }));
    view.unmount();
    expect(calls[0]?.signal?.aborted).toBe(true);
  });

  test("StrictMode's double effect run leaves exactly one live read", () => {
    const { api, calls } = pendingApi();
    render(<StrictMode>{tab({ inventoryApi: api })}</StrictMode>);
    const live = calls.filter((call) => call.signal?.aborted === false);
    expect(live).toHaveLength(1);
  });

  test("a cancelled answer on a live signal is ignored, not shown as a failure", async () => {
    const { api, calls } = pendingApi();
    render(tab({ inventoryApi: api }));
    await act(async () => {
      calls[0]?.reject(new InventoryApiError(0, "cancelled"));
    });
    expect(screen.queryByText("Could not read this chat's MCP servers.")).toBeNull();
  });

  test("no session is not-started and reads nothing", () => {
    const { api, get } = pendingApi();
    render(tab({ subject: NONE, inventoryApi: api }));
    expect(get).not.toHaveBeenCalled();
    expect(screen.getByText(/Claude Code is not running for this chat yet/)).toBeTruthy();
  });

  test("a 409 not_running is not-started", async () => {
    const { api } = answering(new InventoryApiError(409, "not_running"));
    render(tab({ inventoryApi: api }));
    await settle();
    expect(screen.getByText(/Claude Code is not running for this chat yet/)).toBeTruthy();
  });

  test("a 404 not_found is not-started", async () => {
    const { api } = answering(new InventoryApiError(404, "not_found"));
    render(tab({ inventoryApi: api }));
    await settle();
    expect(screen.getByText(/Claude Code is not running for this chat yet/)).toBeTruthy();
  });

  test("not_observed is not-started", async () => {
    const { api } = answering(inventory(null, { mcp_servers: "not_observed" }));
    render(tab({ inventoryApi: api }));
    await settle();
    expect(screen.getByText(/Claude Code is not running for this chat yet/)).toBeTruthy();
  });

  test("another null reason is a failure", async () => {
    const { api } = answering(inventory(null, { mcp_servers: "timeout" }));
    render(tab({ inventoryApi: api }));
    await settle();
    expect(screen.getByText("Could not read this chat's MCP servers.")).toBeTruthy();
  });

  test("a 500 fails and Retry reads once more", async () => {
    const { api, get } = answering(new InventoryApiError(500, "unavailable"));
    render(tab({ inventoryApi: api }));
    await settle();
    expect(screen.getByText("Could not read this chat's MCP servers.")).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await settle();
    expect(get).toHaveBeenCalledTimes(2);
  });

  test("an unknown thrown value is a failure", async () => {
    const { api } = answering(new Error("boom"));
    render(tab({ inventoryApi: api }));
    await settle();
    expect(screen.getByText("Could not read this chat's MCP servers.")).toBeTruthy();
  });

  test("an empty list says the chat uses no servers", async () => {
    const { api } = answering(inventory([]));
    render(tab({ inventoryApi: api }));
    await settle();
    expect(screen.getByText("This chat uses no MCP servers.")).toBeTruthy();
  });

  test("without an inventory api there is no MCP section, but the skills slot renders", () => {
    render(tab({}));
    expect(screen.queryByText("MCP servers")).toBeNull();
    expect(screen.getByText("skills-slot")).toBeTruthy();
  });

  test("with an inventory api the heading and the skills slot both render", () => {
    const { api } = pendingApi();
    render(tab({ inventoryApi: api }));
    expect(screen.getByText("MCP servers")).toBeTruthy();
    expect(screen.getByText("skills-slot")).toBeTruthy();
  });
});

describe("ConnectorsTab refreshKey", () => {
  test("not running, then a new refreshKey while active reads the same chat again and shows the rows", async () => {
    const { api, get, calls } = pendingApi();
    const view = render(tab({ inventoryApi: api, refreshKey: "0:" }));
    await act(async () => {
      calls[0]?.reject(new InventoryApiError(409, "not_running"));
    });
    expect(screen.getByText(/Claude Code is not running for this chat yet/)).toBeTruthy();
    view.rerender(tab({ inventoryApi: api, refreshKey: "1:running" }));
    expect(get).toHaveBeenCalledTimes(2);
    expect(calls[1]?.sessionId).toBe("s-1");
    await act(async () => {
      calls[1]?.resolve(inventory([server("alpha")]));
    });
    expect(screen.getByText("alpha")).toBeTruthy();
    expect(screen.queryByText(/Claude Code is not running for this chat yet/)).toBeNull();
  });

  test("a new refreshKey while inactive reads nothing", () => {
    const { api, get } = pendingApi();
    const view = render(tab({ active: false, inventoryApi: api, refreshKey: "0:" }));
    view.rerender(tab({ active: false, inventoryApi: api, refreshKey: "1:running" }));
    expect(get).not.toHaveBeenCalled();
  });

  test("rows stay on screen while a refresh of the same chat is pending, then the new rows replace them", async () => {
    const { api, get, calls } = pendingApi();
    const view = render(tab({ inventoryApi: api, refreshKey: "1:running" }));
    await act(async () => {
      calls[0]?.resolve(inventory([server("alpha")]));
    });
    view.rerender(tab({ inventoryApi: api, refreshKey: "1:done" }));
    expect(get).toHaveBeenCalledTimes(2);
    expect(screen.getByText("alpha")).toBeTruthy();
    expect(screen.queryByText("Reading MCP servers…")).toBeNull();
    await act(async () => {
      calls[1]?.resolve(inventory([server("beta")]));
    });
    expect(screen.getByText("beta")).toBeTruthy();
    expect(screen.queryByText("alpha")).toBeNull();
  });

  test("a session change shows the loading line, never the old chat's rows", async () => {
    const { api, calls } = pendingApi();
    const view = render(tab({ subject: CHAT, inventoryApi: api, refreshKey: "1:done" }));
    await act(async () => {
      calls[0]?.resolve(inventory([server("alpha")]));
    });
    view.rerender(tab({ subject: OTHER, inventoryApi: api, refreshKey: "1:done" }));
    expect(screen.queryByText("alpha")).toBeNull();
    expect(screen.getByText("Reading MCP servers…")).toBeTruthy();
  });

  test("a refresh that fails shows the failed state with Retry", async () => {
    const { api, calls } = pendingApi();
    const view = render(tab({ inventoryApi: api, refreshKey: "1:running" }));
    await act(async () => {
      calls[0]?.resolve(inventory([server("alpha")]));
    });
    view.rerender(tab({ inventoryApi: api, refreshKey: "1:done" }));
    await act(async () => {
      calls[1]?.reject(new InventoryApiError(429, "busy"));
    });
    expect(screen.getByText("Could not read this chat's MCP servers.")).toBeTruthy();
    expect(screen.queryByText("alpha")).toBeNull();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  test("a new refreshKey while a read is pending aborts it and reads once more", () => {
    const { api, get, calls } = pendingApi();
    const view = render(tab({ inventoryApi: api, refreshKey: "0:" }));
    view.rerender(tab({ inventoryApi: api, refreshKey: "1:running" }));
    expect(get).toHaveBeenCalledTimes(2);
    expect(calls[0]?.signal?.aborted).toBe(true);
    expect(calls[1]?.signal?.aborted).toBe(false);
  });
});
