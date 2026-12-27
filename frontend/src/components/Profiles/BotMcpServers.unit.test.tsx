import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import {
  type InventoryApi,
  InventoryApiError,
  type McpServerRow,
  type McpServerStatus,
  type ToolInventory,
} from "../../clients/conversations/inventoryApi";
import type { McpServersApi } from "../../clients/conversations/mcpServersApi";
import type { BotRow, BotsApi } from "../../clients/messaging/botsApi";
import { useBotRows } from "../Bots/useBotRows";
import { type BotMcpLive, type BotMcpOffStore, BotMcpServers } from "./BotMcpServers";

const BOT = "00000000-0000-4000-8000-000000000001";
const OTHER_BOT = "00000000-0000-4000-8000-00000000000b";
const PROFILE = "00000000-0000-4000-8000-000000000002";
const OTHER_PROFILE = "00000000-0000-4000-8000-00000000000c";
const VAULT = "00000000-0000-4000-8000-000000000003";
const CHAT = "00000000-0000-4000-8000-000000000006";
const OTHER_CHAT = "00000000-0000-4000-8000-00000000000d";
const STAMP = "2026-11-12T00:00:00.000Z";

const bot = (overrides: Partial<BotRow> = {}): BotRow => ({
  bot_id: BOT,
  profile_id: PROFILE,
  workspace_id: VAULT,
  chat_session_id: CHAT,
  state_revision: 1,
  created_at: STAMP,
  updated_at: STAMP,
  profile: null,
  workspace: null,
  chat: { profile_revision: null, started: false, archived: false },
  routine_ids: [],
  delivery: { enabled: false, available: false, reason: "off" },
  latest_delivery: null,
  ...overrides,
});

const server = (name: string, status: McpServerStatus = "connected"): McpServerRow => ({
  name,
  status,
  scope: null,
  source: null,
  server_name: null,
  server_version: null,
  egress: null,
  tools: null,
  tools_omitted: false,
});

const inventory = (
  servers: McpServerRow[] | null,
  reason?: "not_observed" | "unavailable",
): ToolInventory => ({
  observed_at: null,
  mcp_servers: servers,
  mcp_tools: [],
  skills: [],
  memory_files: [],
  system_tools: [],
  agents: [],
  reasons: servers === null ? { mcp_servers: reason ?? "not_observed" } : {},
});

const vault = (): WorkspaceJson =>
  ({
    workspace_id: VAULT,
    kind: "vault",
    root: "/work/vault",
    name: "Vault",
  }) as WorkspaceJson;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((ok, fail) => {
    resolve = ok;
    reject = fail;
  });
  return { promise, resolve, reject };
}

async function settle(): Promise<void> {
  await act(async () => Promise.resolve());
  await act(async () => Promise.resolve());
  await act(async () => Promise.resolve());
}

const text = (map: Record<string, { all: boolean; off: string[] }>): string => JSON.stringify(map);

function fakeBots(rows: BotRow[] = [bot()]) {
  return {
    list: vi.fn(async () => ({
      bots: rows,
      scheduler: { state: "running" as const, attended: true, paused: false },
    })),
  } as unknown as BotsApi & { list: ReturnType<typeof vi.fn> };
}

function fakeInventory(servers: McpServerRow[] | null = [server("alpha"), server("beta")]) {
  return { get: vi.fn(async () => inventory(servers)) } as unknown as InventoryApi & {
    get: ReturnType<typeof vi.fn>;
  };
}

function fakeMcp() {
  return {
    setEnabled: vi.fn(async () => undefined),
    reconnect: vi.fn(async () => undefined),
  } as unknown as McpServersApi & { reconnect: ReturnType<typeof vi.fn> };
}

function store(overrides: Partial<BotMcpOffStore> = {}) {
  return {
    text: undefined,
    writable: true,
    save: vi.fn(async () => undefined),
    reload: vi.fn(async () => undefined),
    ...overrides,
  } as BotMcpOffStore & {
    save: ReturnType<typeof vi.fn>;
    reload: ReturnType<typeof vi.fn>;
  };
}

type Props = Omit<Parameters<typeof BotMcpServers>[0], "team" | "refresh">;

function WithRoster(props: Props) {
  const [reload, setReload] = useState(0);
  const team = useBotRows(props.bots, reload, `${props.profileId}:${props.workspaceId}`);
  return <BotMcpServers {...props} team={team} refresh={() => setReload((n) => n + 1)} />;
}

function props(overrides: Partial<Props> = {}): Props {
  return {
    bots: fakeBots(),
    profileId: PROFILE,
    workspaceId: VAULT,
    inventoryApi: fakeInventory(),
    mcpServersApi: fakeMcp(),
    folders: [vault()],
    own: [],
    mcpOff: store(),
    ...overrides,
  };
}

async function show(overrides: Partial<Props> = {}) {
  const all = props(overrides);
  const view = render(<WithRoster {...all} />);
  await settle();
  return {
    ...view,
    all,
    again: async (next: Partial<Props>) => {
      view.rerender(<WithRoster {...all} {...next} />);
      await settle();
    },
  };
}

const sw = (name: string): HTMLInputElement =>
  screen.getByRole("switch", { name }) as HTMLInputElement;
const GROUP = "Use servers from your Claude Code";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("BotMcpServers rows", () => {
  it("draws every state of a Claude Code row", async () => {
    await show({
      inventoryApi: fakeInventory([
        server("a-ok"),
        server("b-auth", "needs-auth"),
        server("c-fail", "failed"),
        server("d-wait", "pending"),
        server("e-vault", "disabled"),
        server("f-off"),
      ]),
      mcpOff: store({ text: text({ [BOT]: { all: false, off: ["f-off"] } }) }),
    });
    const state = (name: string) => within(sw(name).closest("li") as HTMLElement);
    expect(state("a-ok").getByText("Connected")).toBeTruthy();
    expect(state("b-auth").getByText("Needs sign-in")).toBeTruthy();
    expect(state("c-fail").getByText("Won't start")).toBeTruthy();
    expect(state("d-wait").getByText("Starting…")).toBeTruthy();
    expect(state("e-vault").getByText("Off in this vault")).toBeTruthy();
    expect(state("f-off").getByText("Off")).toBeTruthy();
    expect(sw("a-ok").checked).toBe(true);
    expect(sw("f-off").checked).toBe(false);
    expect(sw("f-off").disabled).toBe(false);
    expect(sw("e-vault").disabled).toBe(true);
    expect(screen.getByText("Turn it on in a chat's MCP servers.")).toBeTruthy();
    expect(screen.getByText(/As of when this chat started/)).toBeTruthy();
  });

  it("ends every row with its switch, after the state text and Retry", async () => {
    await show({
      inventoryApi: fakeInventory([server("a-ok"), server("c-fail", "failed")]),
    });
    for (const name of ["a-ok", "c-fail"]) {
      const controls = Array.from(
        (sw(name).closest("li") as HTMLElement).querySelectorAll("input, button"),
      );
      expect(controls.at(-1)).toBe(sw(name));
    }
    const failed = sw("c-fail").closest("li") as HTMLElement;
    expect(within(failed).getByRole("button", { name: "Retry" }).nextElementSibling).toBe(
      sw("c-fail"),
    );
  });

  it("puts a state word before the group switch: On, Off, then Saving… while it saves", async () => {
    const pending = deferred<undefined>();
    const mcpOff = store({ save: vi.fn(() => pending.promise) });
    const view = await show({ mcpOff });
    const head = () => within(sw(GROUP).closest(".bot-mcp-head") as HTMLElement);
    expect(head().getByText("On").nextElementSibling).toBe(sw(GROUP));
    fireEvent.click(sw(GROUP));
    await settle();
    expect(head().getByText("Saving…").nextElementSibling).toBe(sw(GROUP));
    expect(head().queryByText("On")).toBeNull();
    expect(head().queryByText("Off")).toBeNull();
    await act(async () => pending.resolve(undefined));
    await view.again({ mcpOff: store({ text: text({ [BOT]: { all: true, off: [] } }) }) });
    expect(head().getByText("Off").nextElementSibling).toBe(sw(GROUP));
  });

  it("reads every row Off and stops its switch while the group is off, then restores them", async () => {
    const off = text({ [BOT]: { all: true, off: ["beta"] } });
    const view = await show({ mcpOff: store({ text: off }) });
    expect(sw(GROUP).checked).toBe(false);
    for (const name of ["alpha", "beta"]) {
      expect(sw(name).checked).toBe(false);
      expect(sw(name).disabled).toBe(true);
    }
    await view.again({ mcpOff: store({ text: text({ [BOT]: { all: false, off: ["beta"] } }) }) });
    expect(sw("alpha").checked).toBe(true);
    expect(sw("beta").checked).toBe(false);
  });

  it("keeps a row for an off name the live chat does not list", async () => {
    await show({ mcpOff: store({ text: text({ [BOT]: { all: false, off: ["gone"] } }) }) });
    expect(sw("gone").checked).toBe(false);
    expect(sw("gone").disabled).toBe(false);
  });

  it("keeps the Bot's own viki_ server out of the group and shows any other viki_ server", async () => {
    await show({
      own: ["mine"],
      inventoryApi: fakeInventory([server("viki_mine"), server("viki_theirs")]),
    });
    expect(screen.queryByRole("switch", { name: "viki_mine" })).toBeNull();
    expect(sw("viki_theirs")).toBeTruthy();
  });

  it("uses this Bot's entry, never another Bot's", async () => {
    await show({ mcpOff: store({ text: text({ [OTHER_BOT]: { all: true, off: ["alpha"] } }) }) });
    expect(sw("alpha").checked).toBe(true);
    expect(sw(GROUP).checked).toBe(true);
  });
});

describe("BotMcpServers changes", () => {
  it("sends one save with the exact text for a server", async () => {
    const mcpOff = store();
    await show({ mcpOff });
    fireEvent.click(sw("alpha"));
    await settle();
    expect(mcpOff.save).toHaveBeenCalledTimes(1);
    expect(mcpOff.save).toHaveBeenCalledWith(`{"${BOT}":{"all":false,"off":["alpha"]}}`);
  });

  it("turns a server back on by dropping its name", async () => {
    const mcpOff = store({ text: text({ [BOT]: { all: false, off: ["alpha"] } }) });
    await show({ mcpOff });
    fireEvent.click(sw("alpha"));
    await settle();
    expect(mcpOff.save).toHaveBeenCalledWith("{}");
  });

  it("sends the group switch as all, keeping the stored names", async () => {
    const mcpOff = store({ text: text({ [BOT]: { all: false, off: ["beta"] } }) });
    await show({ mcpOff });
    fireEvent.click(sw(GROUP));
    await settle();
    expect(mcpOff.save).toHaveBeenCalledWith(`{"${BOT}":{"all":true,"off":["beta"]}}`);
  });

  it("disables every switch while a save runs, then shows the new text", async () => {
    const pending = deferred<undefined>();
    const mcpOff = store({ save: vi.fn(() => pending.promise) });
    const view = await show({ mcpOff });
    fireEvent.click(sw("alpha"));
    await settle();
    expect(within(sw("alpha").closest("li") as HTMLElement).getByText("Saving…")).toBeTruthy();
    for (const name of [GROUP, "alpha", "beta"]) {
      expect(sw(name).getAttribute("aria-disabled")).toBe("true");
    }
    fireEvent.click(sw("beta"));
    expect(mcpOff.save).toHaveBeenCalledTimes(1);
    // The switch does not move until the store says so.
    expect(sw("alpha").checked).toBe(true);
    await act(async () => pending.resolve(undefined));
    await view.again({
      mcpOff: { ...mcpOff, text: text({ [BOT]: { all: false, off: ["alpha"] } }) },
    });
    expect(sw("alpha").checked).toBe(false);
    expect(sw("alpha").disabled).toBe(false);
    expect(screen.queryByText("Saving…")).toBeNull();
  });

  it("shows the group switch as saving", async () => {
    const mcpOff = store({ save: vi.fn(() => new Promise<undefined>(() => undefined)) });
    await show({ mcpOff });
    fireEvent.click(sw(GROUP));
    await settle();
    expect(screen.getAllByText("Saving…")).toHaveLength(2);
  });

  it("shows a failure in an alert and sends the same change again on Try again", async () => {
    const mcpOff = store({
      save: vi
        .fn()
        .mockRejectedValueOnce(Object.assign(new Error("x"), { code: "boom" }))
        .mockResolvedValue(undefined),
    });
    await show({ mcpOff });
    fireEvent.click(sw("alpha"));
    await settle();
    expect(screen.getByRole("alert").textContent).toContain("Could not save this change.");
    expect(sw("alpha").disabled).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await settle();
    expect(mcpOff.save).toHaveBeenCalledTimes(2);
    expect(mcpOff.save).toHaveBeenLastCalledWith(`{"${BOT}":{"all":false,"off":["alpha"]}}`);
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("reloads settings first on stale_revision and says so once, beside its Try again", async () => {
    const order: string[] = [];
    const mcpOff = store({
      save: vi.fn(async () => {
        order.push("save");
        throw Object.assign(new Error("x"), { code: "stale_revision" });
      }),
      reload: vi.fn(async () => {
        order.push("reload");
      }),
    });
    await show({ mcpOff });
    fireEvent.click(sw("alpha"));
    await settle();
    expect(order).toEqual(["save", "reload"]);
    expect(screen.getByRole("alert").textContent).toBe(
      "These switches changed in another window. Try again",
    );
  });

  it("says which limit a change passes, without sending it", async () => {
    const names = Array.from({ length: 64 }, (_, index) => `n${String(index).padStart(2, "0")}`);
    const mcpOff = store({ text: text({ [BOT]: { all: false, off: names } }) });
    await show({ mcpOff });
    fireEvent.click(sw("alpha"));
    await settle();
    expect(mcpOff.save).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain("already has 64 servers turned off");
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it.each([
    [
      "settings_too_large",
      "The app's settings are full, so this change was not saved. Turning another server back on makes room.",
      false,
    ],
    ["read_only", "Settings are read only right now, so this change can't be saved.", true],
    ["invalid_settings", "Settings refused this change, so it was not saved.", false],
  ])(
    "says its own words for %s and offers Try again only where it can help",
    async (code, words, again) => {
      const mcpOff = store({
        save: vi.fn().mockRejectedValue(Object.assign(new Error("x"), { code })),
      });
      await show({ mcpOff });
      fireEvent.click(sw("alpha"));
      await settle();
      expect(screen.getByRole("alert").textContent).toContain(words);
      expect(screen.getByRole("alert").textContent).not.toContain("Could not save this change.");
      expect(screen.queryByRole("button", { name: "Try again" }) !== null).toBe(again);
    },
  );

  it("keeps the general sentence for a code with no words of its own", async () => {
    const mcpOff = store({
      save: vi.fn().mockRejectedValue(Object.assign(new Error("x"), { code: "command_conflict" })),
    });
    await show({ mcpOff });
    fireEvent.click(sw("alpha"));
    await settle();
    expect(screen.getByRole("alert").textContent).toContain("Could not save this change.");
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  });

  it("stops every switch and says why when settings are not writable", async () => {
    await show({ mcpOff: store({ writable: false }) });
    for (const name of [GROUP, "alpha", "beta"]) expect(sw(name).disabled).toBe(true);
    expect(screen.getByText("These switches can't be changed right now.")).toBeTruthy();
  });

  it("stops the switches when disabled", async () => {
    await show({ disabled: true });
    expect(sw("alpha").disabled).toBe(true);
  });
});

const statusText = (): string => screen.getByRole("status").textContent ?? "";

describe("BotMcpServers keyboard and announcements", () => {
  it("keeps a pending switch focusable and focused, and a second Space sends nothing", async () => {
    const pending = deferred<undefined>();
    const mcpOff = store({ save: vi.fn(() => pending.promise) });
    await show({ mcpOff });
    sw("alpha").focus();
    fireEvent.click(sw("alpha"));
    await settle();
    for (const name of [GROUP, "alpha", "beta"]) {
      expect(sw(name).hasAttribute("disabled")).toBe(false);
      expect(sw(name).getAttribute("aria-disabled")).toBe("true");
    }
    expect(document.activeElement).toBe(sw("alpha"));
    fireEvent.click(sw("alpha"));
    fireEvent.click(sw(GROUP));
    expect(mcpOff.save).toHaveBeenCalledTimes(1);
    await act(async () => pending.resolve(undefined));
    await settle();
    expect(document.activeElement).toBe(sw("alpha"));
    expect(sw("alpha").hasAttribute("aria-disabled")).toBe(false);
  });

  it("keeps a lasting stop as a real disabled", async () => {
    await show({ mcpOff: store({ writable: false }) });
    expect(sw("alpha").hasAttribute("disabled")).toBe(true);
    expect(sw("alpha").hasAttribute("aria-disabled")).toBe(false);
  });

  it("says Saving… while a save runs, then Saved.", async () => {
    const pending = deferred<undefined>();
    await show({ mcpOff: store({ save: vi.fn(() => pending.promise) }) });
    expect(statusText()).toBe("");
    fireEvent.click(sw("alpha"));
    await settle();
    expect(statusText()).toBe("Saving…");
    await act(async () => pending.resolve(undefined));
    await settle();
    expect(statusText()).toBe("Saved.");
  });

  it("empties the live region when a failure shows its alert", async () => {
    const mcpOff = store({
      save: vi.fn().mockRejectedValue(Object.assign(new Error("x"), { code: "boom" })),
    });
    await show({ mcpOff });
    fireEvent.click(sw("alpha"));
    await settle();
    expect(statusText()).toBe("");
    expect(screen.getByRole("alert")).toBeTruthy();
  });

  it("ties each row switch to the group note only while the group is off", async () => {
    const view = await show({ mcpOff: store() });
    expect(sw("alpha").hasAttribute("aria-describedby")).toBe(false);
    await view.again({ mcpOff: store({ text: text({ [BOT]: { all: true, off: [] } }) }) });
    const note = screen.getByText(/Every server from your Claude Code is off/);
    expect(note.id).not.toBe("");
    expect(sw("alpha").getAttribute("aria-describedby")).toBe(note.id);
    expect(sw("beta").getAttribute("aria-describedby")).toBe(note.id);
  });
});

describe("BotMcpServers when the Bots cannot be read", () => {
  const SENTENCE = "This Bot's details could not be read, so its MCP servers can't be shown.";

  it("says so with Try again, and draws no switch", async () => {
    const bots = fakeBots();
    bots.list.mockRejectedValue(new Error("down"));
    const { container } = await show({ bots });
    expect(screen.getByRole("heading", { name: "MCP servers" })).toBeTruthy();
    expect(screen.getByRole("alert").textContent).toContain(SENTENCE);
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByRole("switch")).toBeNull();
    expect(container.textContent).not.toContain("Only this Bot");
  });

  it("reads again on Try again and then draws the section", async () => {
    const bots = fakeBots();
    bots.list.mockRejectedValueOnce(new Error("down"));
    await show({ bots });
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    await settle();
    expect(bots.list).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(SENTENCE)).toBeNull();
    expect(sw("alpha")).toBeTruthy();
  });

  it("draws nothing for a list without this Bot", async () => {
    const { container } = await show({ bots: fakeBots([bot({ profile_id: OTHER_PROFILE })]) });
    expect(container.textContent).toBe("");
  });

  it("draws nothing while the read is not back", async () => {
    const bots = fakeBots();
    bots.list.mockReturnValue(new Promise(() => undefined));
    const { container } = await show({ bots });
    expect(container.textContent).toBe("");
  });

  it("drops the error when the Bot changes", async () => {
    const bots = fakeBots();
    bots.list.mockRejectedValueOnce(new Error("down"));
    const view = await show({ bots });
    expect(screen.queryByText(SENTENCE)).not.toBeNull();
    await view.again({ profileId: OTHER_PROFILE });
    expect(screen.queryByText(SENTENCE)).toBeNull();
  });
});

describe("BotMcpServers full list of Bots", () => {
  const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
  const dead = (count: number, from = 0x100) =>
    Object.fromEntries(
      Array.from({ length: count }, (_, index) => [
        uuid(from + index),
        { all: false, off: ["gone"] },
      ]),
    );

  it("reads the Bots again only when the 64-Bot limit is hit, and sends the living Bot's entry without the dead ones", async () => {
    const mcpOff = store({ text: text(dead(64)) });
    const bots = fakeBots();
    await show({ mcpOff, bots });
    expect(bots.list).toHaveBeenCalledTimes(1);
    fireEvent.click(sw("alpha"));
    await settle();
    expect(bots.list).toHaveBeenCalledTimes(2);
    expect(mcpOff.save).toHaveBeenCalledTimes(1);
    expect(mcpOff.save).toHaveBeenCalledWith(`{"${BOT}":{"all":false,"off":["alpha"]}}`);
  });

  it("keeps the entries of Bots the fresh list still has", async () => {
    const keep = uuid(0x107);
    const mcpOff = store({ text: text(dead(64)) });
    const bots = fakeBots([bot(), bot({ bot_id: keep, profile_id: OTHER_PROFILE })]);
    await show({ mcpOff, bots });
    fireEvent.click(sw("alpha"));
    await settle();
    expect(JSON.parse(mcpOff.save.mock.calls[0]?.[0] as string)).toEqual({
      [keep]: { all: false, off: ["gone"] },
      [BOT]: { all: false, off: ["alpha"] },
    });
  });

  it("shows the limit sentence and sends nothing when the Bots cannot be read again", async () => {
    const mcpOff = store({ text: text(dead(64)) });
    const bots = fakeBots();
    await show({ mcpOff, bots });
    bots.list.mockRejectedValueOnce(new Error("down"));
    fireEvent.click(sw("alpha"));
    await settle();
    expect(mcpOff.save).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain(
      "Switches are already saved for 64 Bots",
    );
    expect(sw("alpha").disabled).toBe(false);
  });

  it("shows the limit sentence when the fresh list still leaves no room", async () => {
    const live = Array.from({ length: 64 }, (_, index) =>
      bot({ bot_id: uuid(0x100 + index), profile_id: OTHER_PROFILE }),
    );
    const mcpOff = store({ text: text(dead(64)) });
    const bots = fakeBots();
    await show({ mcpOff, bots });
    bots.list.mockResolvedValueOnce({
      bots: [bot(), ...live],
      scheduler: { state: "running", attended: true, paused: false },
    });
    fireEvent.click(sw("alpha"));
    await settle();
    expect(mcpOff.save).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain(
      "Switches are already saved for 64 Bots",
    );
  });
});

describe("BotMcpServers reading", () => {
  const notRunning = () => new InventoryApiError(409, "not_running");

  it("offers Open chat when the Bot's chat is not live", async () => {
    const onOpenChat = vi.fn();
    const inventoryApi = {
      get: vi.fn().mockRejectedValue(notRunning()),
    } as unknown as InventoryApi;
    await show({ inventoryApi, onOpenChat });
    expect(
      screen.getByText("Open this Bot's chat to see the servers from your Claude Code."),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open chat" }));
    // The caller learns which Bot: Bot settings itself only knows the profile.
    expect(onOpenChat.mock.calls).toEqual([[BOT]]);
    expect(screen.queryByText(/As of when this chat started/)).toBeNull();
  });

  it("shows the empty state without a button when there is no way to open the chat", async () => {
    const inventoryApi = {
      get: vi.fn().mockRejectedValue(notRunning()),
    } as unknown as InventoryApi;
    await show({ inventoryApi });
    expect(screen.getByText(/Open this Bot's chat/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Open chat" })).toBeNull();
  });

  it("treats a chat that has not reported servers yet as the empty state", async () => {
    const inventoryApi = {
      get: vi.fn(async () => inventory(null, "not_observed")),
    } as unknown as InventoryApi;
    await show({ inventoryApi });
    expect(screen.getByText(/Open this Bot's chat/)).toBeTruthy();
  });

  it("says Not checked yet when the read fails, and still shows the stored Off names", async () => {
    const inventoryApi = {
      get: vi.fn().mockRejectedValue(new InventoryApiError(0, "timeout")),
    } as unknown as InventoryApi;
    await show({
      inventoryApi,
      mcpOff: store({ text: text({ [BOT]: { all: false, off: ["gone"] } }) }),
    });
    expect(screen.getByText("Not checked yet")).toBeTruthy();
    expect(screen.queryByText(/Open this Bot's chat/)).toBeNull();
    expect(sw("gone").checked).toBe(false);
  });

  it("reads the Bot's main chat on mount", async () => {
    const inventoryApi = fakeInventory();
    await show({ inventoryApi });
    expect(inventoryApi.get).toHaveBeenCalledTimes(1);
    expect(inventoryApi.get.mock.calls[0]?.[0]).toBe(CHAT);
  });

  it("calls reconnect only for failed and needs-sign-in rows, then reads again", async () => {
    const order: string[] = [];
    const inventoryApi = fakeInventory([
      server("a-ok"),
      server("b-auth", "needs-auth"),
      server("c-fail", "failed"),
      server("d-wait", "pending"),
      server("e-vault", "disabled"),
      server("viki_mine", "failed"),
    ]);
    inventoryApi.get.mockImplementation(async () => {
      order.push("read");
      return inventory([
        server("a-ok"),
        server("b-auth", "needs-auth"),
        server("c-fail", "failed"),
        server("d-wait", "pending"),
        server("e-vault", "disabled"),
        server("viki_mine", "failed"),
      ]);
    });
    const mcpServersApi = fakeMcp();
    mcpServersApi.reconnect.mockImplementation(async (_session: string, name: string) => {
      order.push(`reconnect ${name}`);
    });
    await show({ inventoryApi, mcpServersApi, own: ["mine"] });
    order.length = 0;
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await settle();
    expect(mcpServersApi.reconnect).toHaveBeenCalledTimes(2);
    expect(order).toEqual(["reconnect b-auth", "reconnect c-fail", "read"]);
    expect(mcpServersApi.reconnect).toHaveBeenCalledWith(CHAT, "b-auth");
  });

  it("reconnects one server at a time, a failed one included", async () => {
    const names = ["a-auth", "b-auth", "c-auth", "d-auth"];
    let open = 0;
    let most = 0;
    const mcpServersApi = fakeMcp();
    mcpServersApi.reconnect.mockImplementation(async (_session: string, name: string) => {
      most = Math.max(most, ++open);
      await Promise.resolve();
      open -= 1;
      if (name === "b-auth") throw new Error("still signed out");
    });
    await show({
      inventoryApi: fakeInventory(names.map((name) => server(name, "needs-auth"))),
      mcpServersApi,
    });
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await settle();
    expect(mcpServersApi.reconnect.mock.calls.map((call) => call[1])).toEqual(names);
    expect(most).toBe(1);
  });

  it("checks the Bot's new main chat after another window replaced it", async () => {
    const bots = fakeBots();
    const inventoryApi = fakeInventory();
    await show({ bots, inventoryApi, renderOwn: () => <input aria-label="Half typed" /> });
    const typed = screen.getByRole("textbox", { name: "Half typed" });
    fireEvent.change(typed, { target: { value: "npx -y half" } });
    bots.list.mockResolvedValue({
      bots: [bot({ chat_session_id: OTHER_CHAT })],
      scheduler: { state: "running", attended: true, paused: false },
    });
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await settle();
    expect(inventoryApi.get.mock.calls.map((call) => call[0])).toEqual([CHAT, OTHER_CHAT]);
    expect(screen.getByRole("textbox", { name: "Half typed" })).toBe(typed); // never unmounted
    expect(screen.getByRole("button", { name: "Check again" }).hasAttribute("disabled")).toBe(
      false,
    );
  });

  it("asks the chat it knows when the Bot cannot be read again", async () => {
    const bots = fakeBots();
    const inventoryApi = fakeInventory();
    await show({ bots, inventoryApi });
    bots.list.mockRejectedValue(new Error("unavailable"));
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await settle();
    expect(inventoryApi.get.mock.calls.map((call) => call[0])).toEqual([CHAT, CHAT]);
  });

  it("retries one failed row with its own reconnect", async () => {
    const inventoryApi = fakeInventory([server("a-ok"), server("c-fail", "failed")]);
    const mcpServersApi = fakeMcp();
    await show({ inventoryApi, mcpServersApi });
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await settle();
    expect(mcpServersApi.reconnect).toHaveBeenCalledTimes(1);
    expect(mcpServersApi.reconnect).toHaveBeenCalledWith(CHAT, "c-fail");
    expect(inventoryApi.get).toHaveBeenCalledTimes(2);
  });

  it("reads again without reconnect when no client is given", async () => {
    const inventoryApi = fakeInventory([server("c-fail", "failed")]);
    const { mcpServersApi: _client, ...rest } = props({ inventoryApi });
    render(<WithRoster {...rest} />);
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Check again" }));
    await settle();
    expect(inventoryApi.get).toHaveBeenCalledTimes(2);
  });

  it("drops the old answer when the Bot changes", async () => {
    const other = bot({
      bot_id: OTHER_BOT,
      profile_id: OTHER_PROFILE,
      chat_session_id: OTHER_CHAT,
    });
    const bots = fakeBots([bot(), other]);
    const later = deferred<ToolInventory>();
    const inventoryApi = {
      get: vi.fn((session: string) =>
        session === CHAT ? Promise.resolve(inventory([server("alpha")])) : later.promise,
      ),
    } as unknown as InventoryApi;
    const view = await show({ bots, inventoryApi });
    expect(sw("alpha")).toBeTruthy();
    await view.again({ profileId: OTHER_PROFILE });
    expect(screen.queryByRole("switch", { name: "alpha" })).toBeNull();
    await act(async () => later.resolve(inventory([server("omega")])));
    await settle();
    expect(sw("omega")).toBeTruthy();
    expect(screen.queryByRole("switch", { name: "alpha" })).toBeNull();
  });

  it("draws nothing when the profile and workspace have no Bot", async () => {
    const view = await show({ bots: fakeBots([]) });
    expect(view.container.textContent).toBe("");
  });
});

describe("BotMcpServers sign-in steps", () => {
  it("shows the three steps once a row needs sign-in, and copies the vault folder path", async () => {
    const writeText = vi.fn(async () => undefined);
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await show({ inventoryApi: fakeInventory([server("b-auth", "needs-auth")]) });
    expect(screen.getByText("How to sign in")).toBeTruthy();
    expect(screen.getByText("Run claude, type /mcp, pick the server and sign in.")).toBeTruthy();
    expect(screen.getByText("Come back here and press Check again.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Copy folder path" }));
    await settle();
    expect(writeText).toHaveBeenCalledWith("/work/vault");
    expect(screen.getByText("Folder path copied")).toBeTruthy();
    vi.unstubAllGlobals();
  });

  it("says when the copy failed", async () => {
    vi.stubGlobal("navigator", {});
    await show({ inventoryApi: fakeInventory([server("b-auth", "needs-auth")]) });
    fireEvent.click(screen.getByRole("button", { name: "Copy folder path" }));
    await settle();
    expect(screen.getByText("Copy failed")).toBeTruthy();
    vi.unstubAllGlobals();
  });

  it("leaves the steps out when no row needs sign-in", async () => {
    await show();
    expect(screen.queryByText("How to sign in")).toBeNull();
  });
});

describe("BotMcpServers renderOwn", () => {
  it("hands the live servers to the own-server list", async () => {
    let seen: BotMcpLive | null = null;
    const inventoryApi = fakeInventory([server("alpha"), server("viki_mine")]);
    await show({
      inventoryApi,
      own: ["mine"],
      renderOwn: (live) => {
        seen = live;
        return <p>own list</p>;
      },
    });
    expect(screen.getByText("own list")).toBeTruthy();
    const live = seen as BotMcpLive | null;
    expect(live?.servers?.map((row) => row.name)).toEqual(["alpha", "viki_mine"]);
    expect(live?.checking).toBe(false);
  });

  it("hands over null servers when no chat was read", async () => {
    let seen: BotMcpLive | null = null;
    const inventoryApi = {
      get: vi.fn().mockRejectedValue(new InventoryApiError(409, "not_running")),
    };
    await show({
      inventoryApi: inventoryApi as unknown as InventoryApi,
      renderOwn: (live) => {
        seen = live;
        return null;
      },
    });
    expect((seen as BotMcpLive | null)?.servers).toBeNull();
  });
});
