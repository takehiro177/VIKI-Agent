import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { BotRow } from "../../clients/messaging/botsApi";
import type { VaultApi } from "../../state/vaultApi";
import { DEFAULT_IDENTITY, IdentityContext } from "../Avatar/identity";
import type { BotStatus } from "../Bots/botStatus";
import { BotHomeHeader, type BotMemoryAccess } from "./BotHomeHeader";

afterEach(cleanup);

const bot: BotRow = {
  bot_id: "b1",
  profile_id: "p1",
  workspace_id: "w1",
  chat_session_id: "s1",
  state_revision: 1,
  created_at: "2026-10-14T00:00:00.000Z",
  updated_at: "2026-10-14T00:00:00.000Z",
  profile: {
    revision: 3,
    archived: false,
    identity: {
      name: "Main Bot",
      purpose: "Review tasks",
      avatar_asset_id: null,
      accent: "blue",
      shape: "circle",
    },
  },
  workspace: { name: "Main", policy: "ordinary", active: true },
  chat: { profile_revision: 3, started: true, archived: false },
  routine_ids: [],
  delivery: { enabled: false, available: false, reason: "not_connected" },
  latest_delivery: null,
};

const identity = {
  ...DEFAULT_IDENTITY,
  profile: {
    name: "Main Bot",
    avatarId: null,
    accent: "blue" as const,
    shape: "circle" as const,
    revision: 3,
    botProfileId: "p1",
  },
};

// A spread, because the a11y lint reads a JSX `role` prop as an ARIA role.
const seat = { role: "Front door" };
type ShowBotFn = (section: "team" | "usage", origin?: HTMLElement) => void;
type ShowBot = ReturnType<typeof vi.fn<ShowBotFn>>;
const status: BotStatus = { state: "working", text: "Working on 2 cards" };
const vaultApi = {
  entries: vi
    .fn()
    .mockResolvedValue({ entries: [], partial: false, partial_reasons: [], omitted: 0 }),
  note: vi.fn(),
  metadata: vi.fn(),
} as unknown as VaultApi;
const memory: BotMemoryAccess = {
  api: vaultApi,
  sessionId: "s1",
  botId: "b1",
  workspaceId: "w1",
  activeWorkspaceId: "w1",
  workspacePolicy: "ordinary",
  onOpenInVault: vi.fn(),
  onOpenUrl: vi.fn(),
};

function header(over: { memory?: BotMemoryAccess; usage?: boolean; onShowBot?: ShowBot } = {}) {
  const onShowBot = over.onShowBot ?? vi.fn<ShowBotFn>();
  const ui = (
    <IdentityContext.Provider value={identity}>
      <BotHomeHeader
        bot={bot}
        {...seat}
        status={status}
        {...(over.memory ? { memory: over.memory } : {})}
        usage={over.usage ?? true}
        onShowBot={onShowBot}
      />
    </IdentityContext.Provider>
  );
  return { ...render(ui), onShowBot, ui };
}

function openMenu() {
  const trigger = screen.getByRole("button", { name: "More for Main Bot" });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  return trigger;
}

test("shows the face, name, role and status text", () => {
  const { container } = header();
  expect(container.querySelector(".bot-face")).toBeTruthy();
  expect(container.querySelector(".bot-home-header-name")?.textContent).toBe("Main Bot");
  expect(container.querySelector(".bot-home-header-role")?.textContent).toBe("Front door");
  expect(container.querySelector(".bot-home-header-status")?.textContent).toBe(
    "Working on 2 cards",
  );
});

test("Settings for the Bot opens the team page on it", () => {
  const { onShowBot } = header();
  fireEvent.click(screen.getByRole("button", { name: "Settings for Main Bot" }));
  expect(onShowBot).toHaveBeenCalledExactlyOnceWith("team", undefined);
});

test("each menu item opens the team page, and Usage opens Usage", () => {
  for (const [item, section] of [
    ["New conversation", "team"],
    ["New task thread", "team"],
    ["Mattermost delivery", "team"],
    ["Remove Bot", "team"],
    ["Usage", "usage"],
  ] as const) {
    const { onShowBot } = header();
    openMenu();
    fireEvent.click(screen.getByRole("menuitem", { name: item }));
    expect(onShowBot).toHaveBeenCalledExactlyOnceWith(section, undefined);
    cleanup();
  }
});

test("a trigger inside a drawer passes the drawer as the origin", () => {
  const onShowBot = vi.fn<ShowBotFn>();
  const drawer = document.createElement("div");
  drawer.className = "rail-drawer";
  document.body.append(drawer);
  const { ui } = header({ onShowBot });
  cleanup();
  render(ui, { container: drawer.appendChild(document.createElement("div")) });
  fireEvent.click(screen.getByRole("button", { name: "Settings for Main Bot" }));
  expect(onShowBot).toHaveBeenCalledExactlyOnceWith("team", drawer);
  drawer.remove();
});

test("Usage is not drawn when usage is off", () => {
  header({ usage: false });
  openMenu();
  expect(screen.getByRole("menuitem", { name: "Remove Bot" })).toBeTruthy();
  expect(screen.queryByRole("menuitem", { name: "Usage" })).toBeNull();
});

test("Memory opens the memory dialog for this Bot", async () => {
  header({ memory });
  fireEvent.click(screen.getByRole("button", { name: "Memory" }));
  expect(await screen.findByRole("dialog", { name: "Bot memory" })).toBeTruthy();
});

test("Memory is absent without memory access, for another Bot, or off the active ordinary vault", () => {
  header();
  expect(screen.queryByRole("button", { name: "Memory" })).toBeNull();
  cleanup();
  for (const over of [
    { botId: "other" },
    { activeWorkspaceId: "w2" },
    { workspacePolicy: "protected" },
  ]) {
    header({ memory: { ...memory, ...over } });
    expect(screen.queryByRole("button", { name: "Memory" })).toBeNull();
    cleanup();
  }
});

test("an open Memory dialog closes when the chat it was opened for changes", async () => {
  const view = header({ memory });
  fireEvent.click(screen.getByRole("button", { name: "Memory" }));
  expect(await screen.findByRole("dialog", { name: "Bot memory" })).toBeTruthy();
  view.rerender(
    <IdentityContext.Provider value={identity}>
      <BotHomeHeader
        bot={bot}
        {...seat}
        status={status}
        memory={{ ...memory, sessionId: "s2" }}
        usage
        onShowBot={vi.fn()}
      />
    </IdentityContext.Provider>,
  );
  expect(screen.queryByRole("dialog", { name: "Bot memory" })).toBeNull();
});

// The dialog's state outlives the context it was opened for, so coming back to that context
// must not reopen it: each case changes one part of the context, then restores it.
const otherApi = {
  entries: vi.fn(),
  note: vi.fn(),
  metadata: vi.fn(),
} as unknown as VaultApi;
test.each([
  ["the chat", { ...memory, sessionId: "s2" }],
  ["the workspace", { ...memory, workspaceId: "w2", activeWorkspaceId: "w2" }],
  ["the api", { ...memory, api: otherApi }],
] as const)(
  "a closed-off Memory dialog does not come back when %s returns",
  async (_what, away) => {
    const at = (access: BotMemoryAccess) => (
      <IdentityContext.Provider value={identity}>
        <BotHomeHeader
          bot={bot}
          {...seat}
          status={status}
          memory={access}
          usage
          onShowBot={vi.fn()}
        />
      </IdentityContext.Provider>
    );
    const view = render(at(memory));
    fireEvent.click(screen.getByRole("button", { name: "Memory" }));
    expect(await screen.findByRole("dialog", { name: "Bot memory" })).toBeTruthy();

    view.rerender(at(away));
    expect(screen.queryByRole("dialog", { name: "Bot memory" })).toBeNull();
    view.rerender(at(memory));
    expect(screen.queryByRole("dialog", { name: "Bot memory" })).toBeNull();
    expect(screen.getByRole("button", { name: "Memory" })).toBeTruthy();
  },
);
