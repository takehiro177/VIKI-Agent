import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { McpServerRow, McpServerStatus } from "../../clients/conversations/inventoryApi";
import {
  blankProfileDocument,
  type ProfileApi,
  ProfileApiError,
  type ProfileDefinition,
  type ProfileReceipt,
} from "../../clients/profiles/profileApi";
import { BotMcpOwn } from "./BotMcpOwn";
import type { BotMcpLive } from "./BotMcpServers";
import type { McpServerV1 } from "./mcpServersModel";

const PROFILE = "00000000-0000-4000-8000-000000000002";
const STAMP = "2026-11-12T00:00:00.000Z";

const stdio = (name: string, command = "npx", args: string[] = ["-y", "pkg"]): McpServerV1 => ({
  name,
  transport: "stdio",
  command,
  args,
  url: null,
  note: null,
});
const remote = (name: string, url: string): McpServerV1 => ({
  name,
  transport: "http",
  command: null,
  args: [],
  url,
  note: null,
});

function definition(servers: McpServerV1[], revision = 3): ProfileDefinition {
  const document = blankProfileDocument();
  document.instructions = "Saved instructions";
  document.tools.mcp_configuration = servers.length === 0 ? null : { servers };
  return {
    profile_id: PROFILE,
    revision,
    current_revision: revision,
    state_revision: 1,
    created_at: STAMP,
    updated_at: STAMP,
    archived: false,
    document,
  };
}

const live = (servers: McpServerRow[] | null = null): BotMcpLive => ({
  servers,
  checking: false,
});

const row = (name: string, status: McpServerStatus): McpServerRow => ({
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

const receipt: ProfileReceipt = { profile_id: PROFILE, revision: 4, state_revision: 2 };

function fakeApi(overrides: Partial<ProfileApi> = {}) {
  return {
    parseMcpServers: vi.fn(async () => ({ servers: [stdio("fresh")] })),
    revise: vi.fn(async () => receipt),
    ...overrides,
  } as unknown as ProfileApi & {
    parseMcpServers: ReturnType<typeof vi.fn>;
    revise: ReturnType<typeof vi.fn>;
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((ok) => {
    resolve = ok;
  });
  return { promise, resolve };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 4; i += 1) await act(async () => Promise.resolve());
}

function mount(
  api: ProfileApi,
  def: ProfileDefinition,
  extra: Partial<Parameters<typeof BotMcpOwn>[0]> = {},
) {
  const onRevised = vi.fn();
  render(
    <BotMcpOwn
      live={live()}
      api={api}
      definition={def}
      onRevised={onRevised}
      onStale={async () => true}
      {...extra}
    />,
  );
  return onRevised;
}

function paste(value: string): void {
  fireEvent.change(screen.getByRole("textbox", { name: "Add a server" }), {
    target: { value },
  });
}

async function press(name: string): Promise<void> {
  fireEvent.click(screen.getByRole("button", { name }));
  await settle();
}

function openMenu(server: string): void {
  fireEvent.keyDown(screen.getByRole("button", { name: `Actions for ${server}` }), {
    key: "Enter",
  });
}

afterEach(cleanup);

describe("Add", () => {
  it("parses once with the taken names, then revises once with the exact document", async () => {
    const api = fakeApi();
    const def = definition([stdio("alpha")]);
    const onRevised = mount(api, def);
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), { target: { value: "mine" } });
    paste("npx -y fresh");
    await press("Add");
    expect(api.parseMcpServers).toHaveBeenCalledTimes(1);
    expect(api.parseMcpServers).toHaveBeenCalledWith("npx -y fresh", ["alpha"], "mine");
    expect(api.revise).toHaveBeenCalledTimes(1);
    const [profileId, , revision, document] = api.revise.mock.calls[0] ?? [];
    expect(profileId).toBe(PROFILE);
    expect(revision).toBe(3);
    expect(document).toEqual({
      ...def.document,
      tools: {
        ...def.document.tools,
        mcp_configuration: { servers: [stdio("alpha"), stdio("fresh")] },
      },
    });
    expect(onRevised).toHaveBeenCalledTimes(1);
    expect(onRevised).toHaveBeenCalledWith(receipt);
  });

  it("sends no name when Details is left empty", async () => {
    const api = fakeApi();
    mount(api, definition([]));
    paste("https://example.com/mcp");
    await press("Add");
    expect(api.parseMcpServers).toHaveBeenCalledWith("https://example.com/mcp", [], null);
  });

  it("reads Adding… and disables the group while the call runs", async () => {
    const pending = deferred<Record<string, unknown>>();
    const api = fakeApi({ parseMcpServers: vi.fn(() => pending.promise) });
    mount(api, definition([stdio("alpha")]));
    paste("npx -y fresh");
    await press("Add");
    const button = screen.getByRole("button", { name: "Adding…" }) as HTMLButtonElement;
    expect(button.getAttribute("aria-disabled")).toBe("true");
    expect(
      screen.getByRole("textbox", { name: "Add a server" }).getAttribute("aria-disabled"),
    ).toBe("true");
    expect(
      (screen.getByRole("button", { name: "Actions for alpha" }) as HTMLButtonElement).disabled,
    ).toBe(true);
    pending.resolve({ servers: [stdio("fresh")] });
    await settle();
    expect(screen.getByRole("button", { name: "Add" })).toBeTruthy();
  });

  it.each([
    ["unrecognized", "That isn't a URL, a claude mcp add line, a command or an MCP JSON block."],
    ["invalid_url", "Use an https:// URL, or http:// for a server on this computer."],
    [
      "duplicate_name",
      "This Bot already has a server with that name. Give it another name under Details.",
    ],
  ])("shows its own sentence for %s and never the pasted text", async (code, sentence) => {
    const api = fakeApi({
      parseMcpServers: vi.fn(async () => {
        throw new ProfileApiError(422, "invalid_document", { field: null, reason: code });
      }),
    });
    const onRevised = mount(api, definition([]));
    paste("zzz-pasted-marker --flag");
    await press("Add");
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe(sentence);
    expect(alert.textContent).not.toContain("zzz-pasted-marker");
    expect(api.revise).not.toHaveBeenCalled();
    expect(onRevised).not.toHaveBeenCalled();
  });

  it("gives an unknown refusal code the general sentence", async () => {
    const api = fakeApi({
      parseMcpServers: vi.fn(async () => {
        throw new ProfileApiError(422, "invalid_document", { field: null, reason: "brand_new" });
      }),
    });
    mount(api, definition([]));
    paste("x");
    await press("Add");
    expect(screen.getByRole("alert").textContent).toBe(
      "Could not add this server. Check what you pasted and try again.",
    );
  });

  it.each(["needs_key", "secret_value"])("clears the input after a %s refusal", async (reason) => {
    const parseMcpServers = vi.fn(async () => {
      throw new ProfileApiError(422, "invalid_document", { field: null, reason });
    });
    mount(fakeApi({ parseMcpServers }), definition([]));
    paste("example --flag private-marker");
    await press("Add");
    expect(
      (screen.getByRole("textbox", { name: "Add a server" }) as HTMLTextAreaElement).value,
    ).toBe("");
    expect(screen.getByRole("alert").textContent).not.toContain("private-marker");
  });

  const needsKey = () =>
    vi.fn(async () => {
      throw new ProfileApiError(422, "invalid_document", { field: null, reason: "needs_key" });
    });

  it("offers to copy a pasted claude mcp add line unchanged on needs_key", async () => {
    const writeText = vi.fn(async () => undefined);
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
    const api = fakeApi({ parseMcpServers: needsKey() });
    mount(api, definition([]));
    const line = "claude mcp add --transport http thing https://x.test/mcp -H k:v";
    paste(line);
    await press("Add");
    expect(screen.getByRole("alert").textContent).toBe(
      "This server needs a key. Keys stay in Claude Code: add it there instead.",
    );
    expect(screen.queryByText("How to add a key in Claude Code")).toBeNull();
    await press("Copy the line");
    expect(writeText).toHaveBeenCalledWith(line);
    expect(screen.getByText("Line copied")).toBeTruthy();
  });

  it("shows three steps with both commands on needs_key for any other paste", async () => {
    const api = fakeApi({ parseMcpServers: needsKey() });
    mount(api, definition([]));
    paste("npx -y thing -e KEY=1");
    await press("Add");
    expect(screen.queryByRole("button", { name: "Copy the line" })).toBeNull();
    const disclosure = screen.getByText("How to add a key in Claude Code").closest("details");
    const steps = within(disclosure as HTMLElement)
      .getAllByRole("listitem")
      .map((item) => item.textContent);
    expect(steps).toEqual([
      "Open a terminal in your vault folder.",
      "Run claude mcp add with the key. A command takes --env, an address takes --header:" +
        "claude mcp add --env API_KEY=your-key --transport stdio my-server -- npx -y my-mcp-server" +
        'claude mcp add --transport http my-server https://example.com/mcp --header "Authorization: Bearer your-key"',
      "Start a new chat with this Bot. The server then shows under From your Claude Code.",
    ]);
    expect(disclosure?.textContent).not.toContain("Atlassian");
  });

  it("is disabled at eight servers with one line saying why", () => {
    const servers = Array.from({ length: 8 }, (_, i) => stdio(`s${i}`));
    mount(fakeApi(), definition(servers));
    paste("npx -y one-more");
    expect((screen.getByRole("button", { name: "Add" }) as HTMLButtonElement).disabled).toBe(true);
    expect(
      screen.getByText("This Bot has 8 servers, the most it can have. Remove one to add another."),
    ).toBeTruthy();
  });
});

describe("Remove and Edit details", () => {
  it("asks first, then sends one revise without that server", async () => {
    const api = fakeApi();
    const def = definition([stdio("alpha"), remote("beta", "https://b.test/mcp")]);
    const onRevised = mount(api, def);
    openMenu("alpha");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove" }));
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.getAttribute("aria-label")).toBe("Remove alpha?");
    expect(
      within(dialog).getByText(
        "Remove alpha? Chats that already use it will stop and need a new chat.",
      ),
    ).toBeTruthy();
    // Drawn inside the row it asks about, after that row's text.
    const item = dialog.closest("li") as HTMLElement;
    expect(within(item).getByText("alpha")).toBeTruthy();
    expect(within(item).getByText("npx -y pkg")).toBeTruthy();
    expect(api.revise).not.toHaveBeenCalled();
    fireEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await settle();
    expect(api.revise).toHaveBeenCalledTimes(1);
    const document = api.revise.mock.calls[0]?.[3];
    expect(document.tools.mcp_configuration).toEqual({
      servers: [remote("beta", "https://b.test/mcp")],
    });
    expect(onRevised).toHaveBeenCalledWith(receipt);
  });

  it("saves an empty list as no configuration", async () => {
    const api = fakeApi();
    mount(api, definition([stdio("alpha")]));
    openMenu("alpha");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove" }));
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove" }),
    );
    await settle();
    expect(api.revise.mock.calls[0]?.[3].tools.mcp_configuration).toBeNull();
  });

  it("sends nothing when the confirm is cancelled", async () => {
    const api = fakeApi();
    mount(api, definition([stdio("alpha")]));
    openMenu("alpha");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove" }));
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Cancel" }),
    );
    expect(api.revise).not.toHaveBeenCalled();
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("edits a name and arguments with one revise", async () => {
    const api = fakeApi();
    const onRevised = mount(
      api,
      definition([stdio("alpha"), remote("beta", "https://b.test/mcp")]),
    );
    openMenu("alpha");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit details" }));
    const form = screen.getByRole("textbox", { name: "Arguments, one per line" }).closest("form");
    expect(form).toBeTruthy();
    fireEvent.change(within(form as HTMLElement).getByRole("textbox", { name: "Name" }), {
      target: { value: "gamma" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "Arguments, one per line" }), {
      target: { value: "-y\nother" },
    });
    fireEvent.click(within(form as HTMLElement).getByRole("button", { name: "Save" }));
    await settle();
    expect(api.revise).toHaveBeenCalledTimes(1);
    expect(api.revise.mock.calls[0]?.[3].tools.mcp_configuration).toEqual({
      servers: [stdio("gamma", "npx", ["-y", "other"]), remote("beta", "https://b.test/mcp")],
    });
    expect(onRevised).toHaveBeenCalledWith(receipt);
  });

  it("edits a URL server by name and URL", async () => {
    const api = fakeApi();
    mount(api, definition([remote("beta", "https://b.test/mcp")]));
    openMenu("beta");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit details" }));
    fireEvent.change(screen.getByRole("textbox", { name: "URL" }), {
      target: { value: "https://c.test/mcp" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await settle();
    expect(api.revise.mock.calls[0]?.[3].tools.mcp_configuration).toEqual({
      servers: [remote("beta", "https://c.test/mcp")],
    });
  });
});

describe("a paste over several lines", () => {
  it.each([
    [
      "claude mcp add notes \\\n  -- npx \\\r\n  -y pkg",
      "claude mcp add notes    -- npx    -y pkg",
    ],
    // Only the browser joins these: nothing in them stands alone at a line's end.
    ["C:\\tools\\\nserver.exe", null],
    ["npx my\\ server", null],
    ["C:\\tools\\server.exe --dir C:\\notes\\", null],
  ])("drops the backslash alone at a line's end of %j", (text, value) => {
    mount(fakeApi(), definition([]));
    const field = screen.getByRole("textbox", { name: "Add a server" }) as HTMLInputElement;
    const untouched = fireEvent.paste(field, { clipboardData: { getData: () => text } });
    expect(untouched).toBe(value === null);
    expect(field.value).toBe(value ?? "");
  });
});

describe("failures", () => {
  it.each([
    [true, "This Bot changed elsewhere, so this was not saved. The list is the saved one now"],
    [false, "This Bot changed elsewhere, so this was not saved, and it could not be read again"],
  ])(
    "has a profile that changed elsewhere read again (read: %s) and keeps the text",
    async (read, words) => {
      const api = fakeApi({
        revise: vi.fn(async () => {
          throw new ProfileApiError(409, "conflict");
        }),
      });
      const onStale = vi.fn(async () => read);
      const onRevised = mount(api, definition([stdio("alpha")]), { onStale });
      paste("npx -y fresh");
      await press("Add");
      expect(screen.getByRole("alert").textContent).toContain(words);
      expect(onStale).toHaveBeenCalledTimes(1);
      expect(
        (screen.getByRole("textbox", { name: "Add a server" }) as HTMLInputElement).value,
      ).toBe("npx -y fresh");
      expect(screen.queryByRole("button", { name: /try again|retry/i })).toBeNull();
      expect(api.revise).toHaveBeenCalledTimes(1);
      expect(onRevised).not.toHaveBeenCalled();
      expect(screen.getByText("alpha")).toBeTruthy();
    },
  );

  it("shows a failed save's reason and keeps the list", async () => {
    const api = fakeApi({
      revise: vi.fn(async () => {
        throw new ProfileApiError(503, "unavailable");
      }),
    });
    const onRevised = mount(api, definition([stdio("alpha")]));
    openMenu("alpha");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove" }));
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove" }),
    );
    await settle();
    expect(screen.getByRole("alert").textContent).toBe("Could not save this change.");
    expect(onRevised).not.toHaveBeenCalled();
    expect(screen.getByText("alpha")).toBeTruthy();
  });

  it("sends the same command again after no answer, so the first save is not refused", async () => {
    const revise = vi
      .fn()
      .mockRejectedValueOnce(new ProfileApiError(408, "intake_timeout"))
      .mockResolvedValue(receipt);
    const api = fakeApi({ revise });
    const onRevised = mount(api, definition([stdio("alpha")]));
    paste("npx -y fresh");
    await press("Add");
    expect(screen.getByRole("alert").textContent).toBe(
      "No answer came. It may be saved: make the same change again to see.",
    );
    await press("Add");
    expect(revise).toHaveBeenCalledTimes(2);
    expect(revise.mock.calls[1]).toEqual(revise.mock.calls[0]);
    expect(onRevised).toHaveBeenCalledWith(receipt);
  });

  it.each([
    ["the check of the text", "parseMcpServers", "unavailable"],
    ["a save the window refused to send", "revise", "invalid_input"],
  ] as const)("says nothing of a save when %s gets no answer", async (_name, call, code) => {
    const failed = vi.fn(async () => {
      throw new ProfileApiError(0, code);
    });
    mount(fakeApi({ [call]: failed }), definition([stdio("alpha")]));
    paste("npx -y fresh");
    await press("Add");
    expect(failed).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("alert").textContent).toBe("Could not save this change.");
  });

  it("stops every action while disabled", () => {
    mount(fakeApi(), definition([stdio("alpha")]), { disabled: true });
    paste("npx -y fresh");
    expect((screen.getByRole("button", { name: "Add" }) as HTMLButtonElement).disabled).toBe(true);
    expect(
      (screen.getByRole("textbox", { name: "Add a server" }) as HTMLInputElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole("button", { name: "Actions for alpha" }) as HTMLButtonElement).disabled,
    ).toBe(true);
  });
});

describe("rows", () => {
  const servers = [stdio("up"), stdio("bad"), stdio("later"), remote("web", "https://w.test/mcp")];

  it("shows each server without its prefix, what it runs and its state", () => {
    mount(fakeApi(), definition(servers), {
      live: live([
        row("viki_up", "connected"),
        row("viki_bad", "failed"),
        row("viki_web", "pending"),
      ]),
    });
    const item = (name: string) => screen.getByText(name).closest("li") as HTMLElement;
    expect(within(item("up")).getByText("Connected")).toBeTruthy();
    expect(within(item("up")).getByText("npx -y pkg")).toBeTruthy();
    expect(within(item("bad")).getByText("Won't start")).toBeTruthy();
    expect(within(item("later")).getByText("Starts in a new chat")).toBeTruthy();
    expect(within(item("web")).getByText("Starting…")).toBeTruthy();
    expect(within(item("web")).getByText("https://w.test/mcp")).toBeTruthy();
    expect(item("bad").getAttribute("data-state")).toBe("failed");
  });

  it("reads Not checked yet when there is no live chat", () => {
    mount(fakeApi(), definition(servers), { live: live(null) });
    expect(screen.getAllByText("Not checked yet")).toHaveLength(4);
  });
});

describe("busy report", () => {
  it("is on from the click until the parent's re-read is over, and the row keeps Adding…", async () => {
    const reread = deferred<undefined>();
    const onBusy = vi.fn();
    const api = fakeApi();
    mount(api, definition([]), { onBusy, onRevised: vi.fn(() => reread.promise) });
    paste("https://example.com/mcp");
    await press("Add");
    expect(onBusy.mock.calls).toEqual([[true]]);
    expect(api.revise).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "Adding…" }).getAttribute("aria-busy")).toBe("true");
    reread.resolve(undefined);
    await settle();
    expect(onBusy.mock.calls).toEqual([[true], [false]]);
    expect(screen.getByRole("button", { name: "Add" })).toBeTruthy();
  });

  it("is released when the parse, the save or the count refuses", async () => {
    const onBusy = vi.fn();
    const parseFails = fakeApi({
      parseMcpServers: vi.fn(async () => {
        throw new ProfileApiError(422, "invalid_document", { field: null, reason: "unrecognized" });
      }),
    });
    mount(parseFails, definition([]), { onBusy });
    paste("x");
    await press("Add");
    expect(onBusy.mock.calls).toEqual([[true], [false]]);
    cleanup();
    onBusy.mockClear();
    const saveFails = fakeApi({
      revise: vi.fn().mockRejectedValue(new ProfileApiError(409, "conflict")),
    });
    mount(saveFails, definition([]), { onBusy });
    paste("https://example.com/mcp");
    await press("Add");
    expect(onBusy.mock.calls).toEqual([[true], [false]]);
  });

  it("is released when the row unmounts while its save is in flight", async () => {
    const onBusy = vi.fn();
    const pending = deferred<ProfileReceipt>();
    const api = fakeApi({ revise: vi.fn(() => pending.promise) });
    mount(api, definition([]), { onBusy });
    paste("https://example.com/mcp");
    await press("Add");
    expect(onBusy.mock.calls).toEqual([[true]]);
    cleanup();
    expect(onBusy.mock.calls).toEqual([[true], [false]]);
  });
});

describe("focus and announcements", () => {
  const field = () => screen.getByRole("textbox", { name: "Add a server" }) as HTMLInputElement;
  const form = () => field().closest("form") as HTMLFormElement;
  const statusText = () => screen.getByRole("status").textContent ?? "";
  const confirmRemove = async (name: string) => {
    openMenu(name);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove" }));
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove" }),
    );
    await settle();
  };

  it("keeps the Add field focusable and focused through a save, ignores a second Enter, then keeps focus there", async () => {
    const pending = deferred<ProfileReceipt>();
    const api = fakeApi({ revise: vi.fn(() => pending.promise) });
    mount(api, definition([]));
    paste("https://example.com/mcp");
    field().focus();
    fireEvent.submit(form());
    await settle();
    expect(field().hasAttribute("disabled")).toBe(false);
    expect(field().getAttribute("aria-disabled")).toBe("true");
    expect(document.activeElement).toBe(field());
    expect(statusText()).toBe("Adding…");
    fireEvent.submit(form());
    await settle();
    expect(api.parseMcpServers).toHaveBeenCalledTimes(1);
    expect(api.revise).toHaveBeenCalledTimes(1);
    pending.resolve(receipt);
    await settle();
    expect(field().value).toBe("");
    expect(document.activeElement).toBe(field());
    expect(statusText()).toBe("Saved.");
  });

  it("moves focus to the field after an Add that was started from the Add button", async () => {
    mount(fakeApi(), definition([]));
    paste("https://example.com/mcp");
    const add = screen.getByRole("button", { name: "Add" });
    add.focus();
    fireEvent.click(add);
    await settle();
    expect(document.activeElement).toBe(field());
  });

  it("leaves focus alone when the user moved it during the save", async () => {
    const pending = deferred<ProfileReceipt>();
    mount(fakeApi({ revise: vi.fn(() => pending.promise) }), definition([]));
    const elsewhere = window.document.createElement("button");
    window.document.body.append(elsewhere);
    paste("https://example.com/mcp");
    field().focus();
    fireEvent.submit(form());
    await settle();
    elsewhere.focus();
    pending.resolve(receipt);
    await settle();
    expect(document.activeElement).toBe(elsewhere);
    elsewhere.remove();
  });

  it("keeps focus where it was after a failed save and empties the live region", async () => {
    const api = fakeApi({
      revise: vi.fn().mockRejectedValue(new ProfileApiError(409, "conflict")),
    });
    mount(api, definition([]));
    paste("https://example.com/mcp");
    field().focus();
    fireEvent.submit(form());
    await settle();
    expect(document.activeElement).toBe(field());
    expect(statusText()).toBe("");
    expect(screen.getByRole("alert")).toBeTruthy();
  });

  it("says Removing… on the row and in the live region, then focuses the Add field", async () => {
    const pending = deferred<ProfileReceipt>();
    mount(fakeApi({ revise: vi.fn(() => pending.promise) }), definition([stdio("alpha")]));
    await confirmRemove("alpha");
    const item = screen.getByText("alpha").closest("li") as HTMLElement;
    expect(within(item).getByText("Removing…")).toBeTruthy();
    expect(within(item).queryByText("Not checked yet")).toBeNull();
    expect(statusText()).toBe("Removing…");
    pending.resolve(receipt);
    await settle();
    expect(document.activeElement).toBe(field());
    expect(within(item).queryByText("Removing…")).toBeNull();
    expect(statusText()).toBe("Saved.");
  });

  it("returns focus to the row's menu button after Edit's Save and after Cancel", async () => {
    const pending = deferred<ProfileReceipt>();
    mount(fakeApi({ revise: vi.fn(() => pending.promise) }), definition([stdio("alpha")]));
    openMenu("alpha");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit details" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Arguments, one per line" }), {
      target: { value: "-y\nother" },
    });
    const save = screen.getByRole("button", { name: "Save" });
    save.focus();
    fireEvent.click(save);
    await settle();
    expect(screen.getByRole("button", { name: "Saving…" }).hasAttribute("disabled")).toBe(false);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Saving…" }));
    pending.resolve(receipt);
    await settle();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Actions for alpha" }));
    openMenu("alpha");
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit details" }));
    const cancel = screen.getByRole("button", { name: "Cancel" });
    cancel.focus();
    fireEvent.click(cancel);
    await settle();
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Actions for alpha" }));
  });
});

it("keeps the edit form with its server, and closes it when that server is removed", async () => {
  const api = fakeApi();
  const servers = [stdio("alpha"), stdio("bravo"), stdio("charlie")];
  mount(api, definition(servers));
  const remove = async (name: string) => {
    openMenu(name);
    fireEvent.click(await screen.findByRole("menuitem", { name: "Remove" }));
    fireEvent.click(
      within(screen.getByRole("alertdialog")).getByRole("button", { name: "Remove" }),
    );
    await settle();
  };
  openMenu("bravo");
  fireEvent.click(await screen.findByRole("menuitem", { name: "Edit details" }));
  await settle(); // the menu is closed
  await remove("bravo");
  // The list on screen is still the one passed in; only the form is gone, under every row.
  expect(screen.queryByRole("button", { name: "Save" })).toBeNull();
});

it("keeps the edit form on its server when one above it leaves the list", async () => {
  const props = {
    live: live(),
    api: fakeApi(),
    onRevised: vi.fn(),
    onStale: async () => true,
  };
  const view = render(
    <BotMcpOwn
      {...props}
      definition={definition([stdio("alpha"), stdio("bravo"), stdio("charlie")])}
    />,
  );
  openMenu("bravo");
  fireEvent.click(await screen.findByRole("menuitem", { name: "Edit details" }));
  view.rerender(
    <BotMcpOwn {...props} definition={definition([stdio("bravo"), stdio("charlie")], 4)} />,
  );
  const form = screen.getByRole("button", { name: "Save" }).closest("li") as HTMLElement;
  expect(within(form).getByText("bravo")).toBeTruthy();
});
