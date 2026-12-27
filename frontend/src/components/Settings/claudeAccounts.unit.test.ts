import { describe, expect, it, vi } from "vitest";
import type { SettingsView } from "../../clients/app/shellApi";
import type { ShellSnapshot, ShellStore } from "../../state/shell";
import { capabilitiesFixture, settingsFixture } from "../../testShell";
import {
  accountPicking,
  accountPicks,
  extraAccounts,
  looksAbsolute,
  offersPick,
  PICKS_KEY,
  savedAccounts,
  withPick,
} from "./claudeAccounts";

const WORK = "11111111-1111-4111-8111-111111111111";
const FOLDER = "workspace:22222222-2222-4222-8222-222222222222";

function snapshot(settings: SettingsView | null, accounts = true): ShellSnapshot {
  return {
    capabilities: capabilitiesFixture({
      provider: accounts
        ? {
            accounts: [
              { id: "default", label: null, folder_exists: true },
              { id: WORK, label: "Work", folder_exists: false },
            ],
          }
        : {},
    }),
    capabilitiesStatus: "ready",
    settings,
    settingsStatus: settings === null ? "unavailable" : "ready",
    workspaces: null,
    workspacesStatus: "unavailable",
    errors: { capabilities: "", settings: "", workspaces: "" },
    recovery: false,
    checkRunning: null,
  };
}

describe("reading the two settings", () => {
  it("keeps the saved accounts in order and drops what is unreadable", () => {
    const value = JSON.stringify([
      { id: WORK, label: "Work", folder: "C:\\Claude\\work" },
      { id: 3, label: "Bad" },
    ]);
    expect(savedAccounts(value)).toEqual([{ id: WORK, label: "Work", folder: "C:\\Claude\\work" }]);
    expect(savedAccounts("not json")).toEqual([]);
    expect(savedAccounts(null)).toEqual([]);
  });

  it("reads the picks map, and nothing from a non-object", () => {
    expect(accountPicks(JSON.stringify({ [FOLDER]: WORK }))).toEqual({ [FOLDER]: WORK });
    expect(accountPicks("[]")).toEqual({});
    expect(accountPicks(undefined)).toEqual({});
  });
});

describe("withPick", () => {
  it("sets a pick, and Default removes its key", () => {
    const set = withPick({}, FOLDER, WORK);
    expect(JSON.parse(set)).toEqual({ [FOLDER]: WORK });
    expect(JSON.parse(withPick(JSON.parse(set), FOLDER, "default"))).toEqual({});
  });
});

describe("looksAbsolute", () => {
  it("reads a path as the running OS does", () => {
    expect(looksAbsolute("C:\\Claude\\work", "windows")).toBe(true);
    expect(looksAbsolute("D:/claude", "windows")).toBe(true);
    expect(looksAbsolute("\\\\server\\share\\claude", "windows")).toBe(true);
    expect(looksAbsolute("\\claude", "windows")).toBe(false);
    expect(looksAbsolute("claude\\work", "windows")).toBe(false);
    expect(looksAbsolute("/home/me/.claude-work", "windows")).toBe(false);
    expect(looksAbsolute("/home/me/.claude-work", "linux")).toBe(true);
    expect(looksAbsolute("~/.claude-work", "mac")).toBe(false);
  });
});

describe("accountPicking", () => {
  it("is null while this launch runs only the default account", () => {
    const store = { getSnapshot: () => snapshot(settingsFixture(), false) } as ShellStore;
    expect(accountPicking(store, snapshot(settingsFixture(), false))).toBeNull();
    expect(extraAccounts(null)).toEqual([]);
  });

  it("keeps a pick whose account is gone changeable once no extra account runs", async () => {
    const base = settingsFixture();
    const stored = (picks: Record<string, string>): SettingsView => ({
      ...base,
      effective: { ...base.effective, [PICKS_KEY]: JSON.stringify(picks) },
    });
    const shown = snapshot(stored({ [FOLDER]: WORK }), false);
    const patch = vi.fn(async () => ({ ...base, command_id: "c", replayed: false }));
    const store = { getSnapshot: () => shown, patch } as unknown as ShellStore;
    const picking = accountPicking(store, shown);
    if (picking === null) throw new Error("nothing on screen can change the pick");
    expect(picking.accounts).toEqual([]);
    expect(offersPick(picking, FOLDER)).toBe(true);
    expect(offersPick(picking, "bot:x")).toBe(false);
    await picking.choose(FOLDER, "default");
    expect(patch).toHaveBeenCalledWith({ [PICKS_KEY]: "{}" });

    expect(accountPicking(store, snapshot(stored({ [FOLDER]: "default" }), false))).toBeNull();
  });

  it("rebuilds the map from the newest document when it writes", async () => {
    const shown = settingsFixture();
    const newest: SettingsView = {
      ...shown,
      effective: { ...shown.effective, [PICKS_KEY]: JSON.stringify({ "bot:x": WORK }) },
    };
    const patch = vi.fn(async () => ({ ...newest, command_id: "c", replayed: false }));
    const store = { getSnapshot: () => snapshot(newest), patch } as unknown as ShellStore;
    const picking = accountPicking(store, snapshot(shown));
    expect(picking?.accounts.map((account) => account.id)).toEqual([WORK]);
    await picking?.choose(FOLDER, WORK);
    expect(patch).toHaveBeenCalledWith({
      [PICKS_KEY]: JSON.stringify({ "bot:x": WORK, [FOLDER]: WORK }),
    });
  });

  it("is disabled while the document is read-only or unread", () => {
    const store = { getSnapshot: () => snapshot(null) } as ShellStore;
    expect(accountPicking(store, snapshot(null))?.disabled).toBe(true);
    const readOnly = settingsFixture({}, { read_only: true });
    expect(accountPicking(store, snapshot(readOnly))?.disabled).toBe(true);
  });
});
