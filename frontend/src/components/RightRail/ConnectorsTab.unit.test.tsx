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
import { CHAT_CAPABILITIES } from "../../state/chatAgents";
import type { BotMcpOff } from "../Bots/botMcpOff";
import { type ConnectorsBot, ConnectorsTab } from "./ConnectorsTab";
import { type RailSubject, railSubject } from "./railSubject";

afterEach(cleanup);

const CHAT: RailSubject = { kind: "chat", sessionId: "s-1" };
const OTHER: RailSubject = { kind: "chat", sessionId: "s-2" };
const NONE: RailSubject = { kind: "none" };

function server(
  name: string,
  status: McpServerStatus = "connected",
  source: string | null = null,
): McpServerRow {
  return {
    name,
    status,
    scope: null,
    source,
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
  bot?: ConnectorsBot;
}) {
  return (
    <ConnectorsTab
      active={props.active ?? true}
      subject={props.subject ?? CHAT}
      inventoryApi={props.inventoryApi}
      skills={<p>skills-slot</p>}
      {...(props.refreshKey === undefined ? {} : { refreshKey: props.refreshKey })}
      {...(props.bot === undefined ? {} : { bot: props.bot })}
    />
  );
}

const NO_SWITCHES: BotMcpOff = { all: false, off: [] };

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
  test("a thread in front is the thread kind with its id, whatever the chat behind it", () => {
    expect(railSubject("s-1", "b1", "t-1")).toEqual({ kind: "thread", threadId: "t-1" });
    expect(railSubject(null, null, "t-1")).toEqual({ kind: "thread", threadId: "t-1" });
  });
  test("no thread id keeps the present results", () => {
    expect(railSubject("s-1", "b1", null)).toEqual({ kind: "bot", sessionId: "s-1", botId: "b1" });
    expect(railSubject("s-1", null, undefined)).toEqual({ kind: "chat", sessionId: "s-1" });
  });
});

describe("ConnectorsTab for a shared thread", () => {
  const THREAD_LINE =
    "A shared thread has no connectors of its own: each Bot's turn runs in a chat of that Bot.";

  test("a shared thread in front reads no MCP list and says so", async () => {
    const { api, get } = pendingApi();
    const view = render(
      <ConnectorsTab
        active
        subject={CHAT}
        thread
        inventoryApi={api}
        skills={<p>skills-slot</p>}
        refreshKey="0:"
        bot={{ off: NO_SWITCHES, onOpenSettings: vi.fn() }}
      />,
    );
    view.rerender(
      <ConnectorsTab
        active
        subject={OTHER}
        thread
        inventoryApi={api}
        skills={<p>skills-slot</p>}
        refreshKey="1:running"
      />,
    );
    await settle();
    expect(get).not.toHaveBeenCalled();
    expect(screen.getByText(THREAD_LINE).className).toBe("rail-empty");
    expect(screen.queryByText("Reading MCP servers…")).toBeNull();
    expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Change in Bot settings" })).toBeNull();
    expect(screen.getByText("skills-slot")).toBeTruthy();
  });

  test("a thread subject kind alone does the same", () => {
    const { api, get } = pendingApi();
    render(
      <ConnectorsTab
        active
        subject={{ kind: "thread", threadId: "t-1" }}
        inventoryApi={api}
        skills={<p>skills-slot</p>}
      />,
    );
    expect(get).not.toHaveBeenCalled();
    expect(screen.getByText(THREAD_LINE)).toBeTruthy();
  });

  test("leaving the thread for a chat reads that chat and drops the line", async () => {
    const { api, get } = answering(inventory([server("alpha")]));
    const view = render(
      <ConnectorsTab active subject={CHAT} thread inventoryApi={api} skills={null} />,
    );
    expect(get).not.toHaveBeenCalled();
    view.rerender(<ConnectorsTab active subject={CHAT} inventoryApi={api} skills={null} />);
    await settle();
    expect(get).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(THREAD_LINE)).toBeNull();
    expect(screen.getByText("alpha")).toBeTruthy();
  });

  test("without the prop the thread line never shows", async () => {
    const { api } = answering(inventory([server("alpha")]));
    render(tab({ inventoryApi: api }));
    await settle();
    expect(screen.queryByText(THREAD_LINE)).toBeNull();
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
    // The Composer dialog's words, with a disabled server read as Off.
    expect(screen.getByText("Won't start").getAttribute("data-status")).toBe("failed");
    expect(screen.getByText("Needs sign-in").getAttribute("data-status")).toBe("needs-auth");
    expect(screen.getByText("Starting…")).toBeTruthy();
    expect(screen.getByText("Off")).toBeTruthy();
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

  test("an unavailable inventory is distinct from no MCP servers and does not hide skills", () => {
    render(tab({}));
    expect(screen.getByText("MCP servers")).toBeTruthy();
    expect(screen.getByText(/Server information is unavailable/)).toBeTruthy();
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

describe("ConnectorsTab for a Bot's chat", () => {
  const rowOf = (name: string) => screen.getByText(name).closest("li") as HTMLElement;
  const statusOf = (name: string) => rowOf(name).querySelector(".rail-mcp-status") as HTMLElement;
  const botWith = (off: BotMcpOff, onOpenSettings?: () => void): ConnectorsBot => ({
    off,
    ...(onOpenSettings ? { onOpenSettings } : {}),
  });

  test("a Bot chat whose switch turns a connected server off shows Off", async () => {
    const { api } = answering(inventory([server("alpha"), server("beta")]));
    render(tab({ inventoryApi: api, bot: botWith({ all: false, off: ["alpha"] }) }));
    await settle();
    expect(statusOf("alpha").textContent).toBe("Off");
    expect(statusOf("alpha").getAttribute("data-status")).toBe("off");
    expect(statusOf("beta").textContent).toBe("Connected");
  });

  test("with the whole group off every Claude Code server reads Off and an own server stays connected after them", async () => {
    const { api } = answering(
      inventory([server("viki_notes", "connected", "dynamic"), server("alpha"), server("beta")]),
    );
    const { container } = render(tab({ inventoryApi: api, bot: botWith({ all: true, off: [] }) }));
    await settle();
    expect(statusOf("alpha").textContent).toBe("Off");
    expect(statusOf("beta").textContent).toBe("Off");
    expect(statusOf("viki_notes").textContent).toBe("Connected");
    const names = [...container.querySelectorAll(".rail-mcp-name")].map((node) => node.textContent);
    expect(names).toEqual(["alpha", "beta", "viki_notes"]);
  });

  test("a disabled server reads Off in this vault in a Bot chat and Off in a plain chat", async () => {
    const { api } = answering(inventory([server("eps", "disabled")]));
    const view = render(tab({ inventoryApi: api, bot: botWith(NO_SWITCHES) }));
    await settle();
    expect(statusOf("eps").textContent).toBe("Off in this vault");
    view.unmount();
    render(tab({ inventoryApi: api }));
    await settle();
    expect(statusOf("eps").textContent).toBe("Off");
  });

  test("a name the Bot switched off that the live chat does not list shows Off and is counted", async () => {
    const { api } = answering(inventory([server("alpha")]));
    render(tab({ inventoryApi: api, bot: botWith({ all: false, off: ["gone"] }) }));
    await settle();
    expect(statusOf("gone").textContent).toBe("Off");
    expect(statusOf("alpha").textContent).toBe("Connected");
    expect(screen.getByText("2")).toBeTruthy();
  });

  test("a stored name that is the Bot's own live server draws one row, the own server's", async () => {
    // The server's gate never refuses a Bot's own server, whatever the stored switches name
    // (`mcp_gate_reason` in src/viki_agent/messaging/bot_fence.py).
    const { api } = answering(
      inventory([server("viki_notes", "connected", "dynamic"), server("alpha")]),
    );
    const { container } = render(
      tab({ inventoryApi: api, bot: botWith({ all: false, off: ["viki_notes"] }) }),
    );
    await settle();
    const names = [...container.querySelectorAll(".rail-mcp-name")].map((node) => node.textContent);
    expect(names).toEqual(["alpha", "viki_notes"]);
    expect(statusOf("viki_notes").textContent).toBe("Connected");
    expect(screen.getByText("2")).toBeTruthy();
  });

  test("the settings link is not drawn before the tab has been selected", () => {
    const { api, get } = pendingApi();
    render(tab({ active: false, inventoryApi: api, bot: botWith(NO_SWITCHES, vi.fn()) }));
    expect(get).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Change in Bot settings" })).toBeNull();
  });

  test("the settings link is not drawn for a plain chat or for a Bot chat without a handler", async () => {
    const { api } = answering(inventory([server("alpha")]));
    const view = render(tab({ inventoryApi: api }));
    await settle();
    expect(screen.queryByRole("button", { name: "Change in Bot settings" })).toBeNull();
    view.unmount();
    render(tab({ inventoryApi: api, bot: botWith(NO_SWITCHES) }));
    await settle();
    expect(screen.queryByRole("button", { name: "Change in Bot settings" })).toBeNull();
  });

  test("the settings link shows while loading, when ready, when not started and when failed, and a click calls the handler once", async () => {
    const link = () => screen.queryByRole("button", { name: "Change in Bot settings" });
    const onOpenSettings = vi.fn();
    const bot = botWith(NO_SWITCHES, onOpenSettings);

    const pending = pendingApi();
    const loading = render(tab({ inventoryApi: pending.api, bot }));
    expect(screen.getByText("Reading MCP servers…")).toBeTruthy();
    expect(link()).not.toBeNull();
    loading.unmount();

    const ready = render(tab({ inventoryApi: answering(inventory([server("alpha")])).api, bot }));
    await settle();
    expect(link()).not.toBeNull();
    ready.unmount();

    const notStarted = render(
      tab({ inventoryApi: answering(new InventoryApiError(409, "not_running")).api, bot }),
    );
    await settle();
    expect(link()).not.toBeNull();
    notStarted.unmount();

    render(tab({ inventoryApi: answering(new InventoryApiError(500, "unavailable")).api, bot }));
    await settle();
    expect(screen.getByText("Could not read this chat's MCP servers.")).toBeTruthy();
    fireEvent.click(link() as HTMLElement);
    expect(onOpenSettings).toHaveBeenCalledTimes(1);
  });

  test("a new bot.off redraws the words from the same rows with no new read", async () => {
    const { api, get } = answering(inventory([server("alpha")]));
    const view = render(tab({ inventoryApi: api, bot: botWith(NO_SWITCHES) }));
    await settle();
    expect(statusOf("alpha").textContent).toBe("Connected");
    view.rerender(tab({ inventoryApi: api, bot: botWith({ all: false, off: ["alpha"] }) }));
    expect(statusOf("alpha").textContent).toBe("Off");
    expect(get).toHaveBeenCalledTimes(1);
  });
});

test("Codex explains when servers and skills appear", () => {
  const { api } = pendingApi();
  render(<ConnectorsTab active agent="codex" inventoryApi={api} subject={NONE} skills={null} />);
  expect(screen.getByText("Send a message to see this Codex chat’s servers.")).toBeTruthy();
  expect(screen.getByText("Skills appear when Codex starts.")).toBeTruthy();
});

test("Codex shows this thread's enabled skills and expandable MCP tools independently", async () => {
  const get = vi.fn(async () => ({
    ...inventory([{ ...server("Notes"), tools: ["edit_note"] }]),
    skills: ["daily", "inbox"],
    skill_details: {
      partial: false,
      rows: [{ name: "inbox", scope: "repo", description: "Sort captures" }],
    },
  }));
  render(
    <ConnectorsTab
      active
      agent="codex"
      inventoryApi={{ get }}
      subject={CHAT}
      skills={<span>Claude catalog</span>}
    />,
  );
  expect(await screen.findByText("daily")).toBeTruthy();
  expect(screen.getByText("Enabled skills reported by Codex for this chat’s folder.")).toBeTruthy();
  expect(screen.queryByText("Claude catalog")).toBeNull();
  expect(screen.queryByText("$")).toBeNull();
  expect(screen.getByText("Skills returned: 2")).toBeTruthy();
  fireEvent.click(screen.getByText("Browse Skills (2)"));
  const search = screen.getByRole("searchbox", { name: "Search Skills" });
  fireEvent.change(search, { target: { value: "CAPTURES" } });
  expect(screen.queryByText("daily")).toBeNull();
  expect(screen.getByText("Sort captures")).toBeTruthy();
  expect(screen.getByText("Source: Codex · repo")).toBeTruthy();
  expect(get).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByText("Notes"));
  expect(screen.getByText("edit_note").closest("details")?.open).toBe(true);
});
test("a failed MCP read does not hide a reported skill list", async () => {
  const get = vi.fn(async () => ({
    ...inventory(null, { mcp_servers: "timeout" }),
    skills: ["daily"],
  }));
  render(
    <ConnectorsTab active agent="codex" inventoryApi={{ get }} subject={CHAT} skills={null} />,
  );
  expect(await screen.findByText("daily")).toBeTruthy();
  expect(screen.getByText(/Could not read/)).toBeTruthy();
});

test("only a current Codex chat can insert a single skill token from its enabled list", async () => {
  const { api, calls } = pendingApi();
  const onInsertSkill = vi.fn();
  const renderChat = (subject: RailSubject, active = true) => (
    <ConnectorsTab
      active={active}
      agent="codex"
      subject={subject}
      inventoryApi={api}
      skills={null}
      onInsertSkill={onInsertSkill}
    />
  );
  const view = render(renderChat(CHAT));
  await act(async () => {
    calls[0]?.resolve({
      ...inventory(null, { mcp_servers: "timeout" }),
      skills: ["review-notes", "two words", "$double", "inbox\nappend text", "a".repeat(65)],
    });
  });
  fireEvent.click(screen.getByText("Browse Skills (5)"));
  const buttons = () => screen.queryAllByRole("button", { name: /^Insert \// });
  expect(buttons()).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Insert /review-notes into draft" }));
  expect(onInsertSkill).toHaveBeenCalledWith("s-1", "/review-notes");
  view.rerender(renderChat(CHAT, false));
  expect(buttons()).toHaveLength(0);
  view.rerender(renderChat(CHAT));
  expect(buttons()).toHaveLength(0);
  view.rerender(renderChat(OTHER));
  await act(async () => {
    calls[1]?.resolve({ ...inventory([]), skills: ["wrong-chat"] });
    calls[2]?.resolve({ ...inventory([]), skills: ["daily"] });
  });
  expect(screen.queryByText("wrong-chat")).toBeNull();
  fireEvent.click(screen.getByText("Browse Skills (1)"));
  fireEvent.click(screen.getByRole("button", { name: "Insert /daily into draft" }));
  expect(onInsertSkill.mock.calls).toEqual([
    ["s-1", "/review-notes"],
    ["s-2", "/daily"],
  ]);
});

test("another agent's chat that has not started names that agent", () => {
  // Codex with the switches a folder chat has, as a third agent might.
  const row = CHAT_CAPABILITIES.codex as { mcp: string };
  const { mcp } = row;
  row.mcp = "folder";
  try {
    render(
      <ConnectorsTab
        agent="codex"
        active
        subject={NONE}
        inventoryApi={pendingApi().api}
        skills={null}
      />,
    );
    expect(
      screen.getByText(
        "Codex is not running for this chat yet. Its MCP servers show here after you send a message.",
      ),
    ).toBeTruthy();
  } finally {
    row.mcp = mcp;
  }
});

test.each([
  ["a running chat", CHAT],
  ["a chat not yet started", NONE],
])("Copilot in %s: its servers are not listed and nothing is read", async (_name, subject) => {
  const get = vi.fn();
  render(
    <ConnectorsTab
      active
      agent="copilot"
      subject={subject}
      inventoryApi={{ get }}
      skills={<p>skills-slot</p>}
    />,
  );
  await settle();
  expect(
    screen.getByText(
      "GitHub Copilot's MCP servers are not listed here. Select MCP settings to see where to add them.",
    ),
  ).toBeTruthy();
  expect(screen.queryByText(/Send a message|Could not read/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
  expect(get).not.toHaveBeenCalled();
});
