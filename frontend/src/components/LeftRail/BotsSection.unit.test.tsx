import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, expect, type Mock, test, vi } from "vitest";
import type { BotRow } from "../../clients/messaging/botsApi";
import type { BotTree, BotTreeBot, BotTreeChat } from "../../state/botTree";
import { narrowBlock, readCss } from "../../testing/css";
import type { BotStatus } from "../Bots/botStatus";
import { READINESS_TEXT } from "../Bots/teamReadiness";
import { BotsSection, type BotsSectionProps, type ThreadRow } from "./BotsSection";

afterEach(cleanup);

// jsdom applies no stylesheet, so layout that only CSS gives is checked against the source.
const css = readCss(import.meta.url, "BotsSection.css");

// Local time, serialised: timeLabel reads local hours.
const NOW = new Date(2026, 8, 12, 19, 30).getTime();
const TODAY = new Date(2026, 8, 12, 17, 20).toISOString();

function botRow(id: string, name: string): BotRow {
  return {
    bot_id: id,
    profile_id: `p-${id}`,
    workspace_id: "w1",
    chat_session_id: `main-${id}`,
    profile: {
      revision: 1,
      archived: false,
      identity: { name, purpose: "", avatar_asset_id: null, accent: "slate", shape: "rounded" },
    },
    workspace: { name: "Home", policy: "ordinary", active: true },
    chat: { profile_revision: 1, started: true, archived: false },
    routine_ids: [],
  } as unknown as BotRow;
}

const chat = (id: string, over: Partial<BotTreeChat> = {}): BotTreeChat => ({
  sessionId: id,
  main: false,
  title: over.main ? "Alpha" : `Chat ${id}`,
  modified: null,
  state: null,
  blocked: null,
  selected: false,
  ...over,
});

const STATUS: BotStatus = { state: "idle", text: "Idle" };

function node(id: string, name: string, over: Partial<BotTreeBot> = {}): BotTreeBot {
  return {
    bot: botRow(id, name),
    name,
    seat: null,
    status: STATUS,
    open: false,
    working: 0,
    newest: null,
    chats: [chat(`main-${id}`, { main: true, title: name })],
    older: [],
    olderOpen: false,
    ...over,
  };
}

function tree(bots: BotTreeBot[], over: Partial<BotTree> = {}): BotTree {
  return { open: true, count: bots.length, bots, ...over };
}

/** The rail as a drawer below 800 px: a modal dialog around the section (Shell's `RailDrawer`). */
const Drawer = ({ children }: { children: ReactNode }) => (
  <div className="rail-drawer" role="dialog" aria-modal="true" aria-label="Sessions and agents">
    {children}
  </div>
);

function setup(over: Partial<BotsSectionProps> = {}, { drawer = false } = {}) {
  const props: BotsSectionProps = {
    tree: tree([node("b1", "Alpha")]),
    read: "ready",
    nowMs: NOW,
    onFold: vi.fn(),
    onOpenBot: vi.fn(),
    onOpenChat: vi.fn(),
    onShowBot: vi.fn(),
    onNewBot: vi.fn(),
    onManage: vi.fn(),
    onRetry: vi.fn(),
    ...over,
  };
  const view = render(<BotsSection {...props} />, drawer ? { wrapper: Drawer } : undefined);
  return { props, ...view };
}
const lastCall = (callback: unknown) => (callback as Mock).mock.calls.at(-1);

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
const openMenu = () => {
  const trigger = screen.getByRole("button", { name: "Add or manage Bots" });
  trigger.focus();
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  return trigger;
};

test("the heading is a fold button with a chevron, the label, and the count when there is one", () => {
  const { props, container } = setup({ tree: tree([node("b1", "Alpha"), node("b2", "Beta")]) });
  const section = container.querySelector("section.rail-bots") as HTMLElement;
  expect(section.getAttribute("aria-label")).toBe("Bots and their chats");
  const head = section.querySelector(".rail-fold-head") as HTMLElement;
  const fold = head.querySelector("button.rail-fold") as HTMLElement;
  expect(fold.getAttribute("aria-expanded")).toBe("true");
  expect(fold.querySelector('svg[data-icon="chevron"]')?.getAttribute("width")).toBe("12");
  expect(fold.querySelector("span.rail-fold-label")?.textContent).toBe("Bots");
  expect(fold.querySelector("span.rail-fold-count")?.textContent).toBe("2");
  fireEvent.click(fold);
  expect(props.onFold).toHaveBeenCalledWith("bots");
});

test("the plus trigger and a Bot's chevron carry their accessible name as a hover title", () => {
  setup({ tree: tree([node("b1", "Alpha")]) });
  for (const name of ["Add or manage Bots", "Alpha chats"]) {
    expect(screen.getByRole("button", { name }).getAttribute("title")).toBe(name);
  }
});

test("an unknown count draws no count, and the heading keeps its label", () => {
  const { container } = setup({ tree: tree([], { count: null }), read: "loading" });
  expect(container.querySelector(".rail-fold-count")).toBeNull();
  expect(container.querySelector(".rail-fold-label")?.textContent).toBe("Bots");
});

test("a Bot row is one line: chevron, a 24 px face, the name and the working count", () => {
  const { container } = setup({ tree: tree([node("b1", "Alpha", { working: 2 })]) });
  const row = container.querySelector("div.rail-bot-row") as HTMLElement;
  expect([...row.children].map((el) => el.tagName)).toEqual(["BUTTON", "BUTTON"]);
  const chevron = within(row).getByRole("button", { name: "Alpha chats" });
  expect(chevron.className).toBe("rail-bot-chevron");
  expect(chevron.getAttribute("aria-expanded")).toBe("false");
  expect(chevron.querySelector('svg[data-icon="chevron"]')?.getAttribute("width")).toBe("12");
  const open = within(row).getByRole("button", { name: "Open Alpha" });
  expect(open.className).toBe("rail-bot-open");
  expect(open.getAttribute("title")).toBe("Idle");
  const face = open.querySelector(".bot-face") as HTMLElement;
  expect(face.style.width).toBe("24px");
  expect(face.style.height).toBe("24px");
  expect(face.getAttribute("aria-hidden")).toBe("true");
  expect(face.getAttribute("data-state")).toBe("idle");
  expect(open.querySelector(".rail-bot-name")?.textContent).toBe("Alpha");
  expect(open.querySelector(".rail-bot-meta")?.textContent).toBe("2 working");
  // Nothing else on the line: the face, the name and the meta.
  expect(open.children).toHaveLength(3);
});

test("with nothing working the meta is the newest chat's age, and with neither it is absent", () => {
  const { container, rerender, props } = setup({
    tree: tree([node("b1", "Alpha", { newest: TODAY })]),
  });
  expect(container.querySelector(".rail-bot-meta")?.textContent).toBe("17:20");
  rerender(<BotsSection {...props} tree={tree([node("b1", "Alpha")])} />);
  expect(container.querySelector(".rail-bot-meta")).toBeNull();
  expect(container.querySelector(".rail-bot-open")?.children).toHaveLength(2);
});

test("the chief's face carries the front-door star", () => {
  const { container } = setup({ tree: tree([node("b1", "Chief", { seat: "chief" })]) });
  expect(container.querySelector(".rail-bot-open .bot-face-star")).not.toBeNull();
});

test("a click on the row opens the Bot and never folds; the chevron folds and never opens", () => {
  const { props } = setup();
  fireEvent.click(screen.getByRole("button", { name: "Open Alpha" }));
  expect(props.onOpenBot).toHaveBeenCalledTimes(1);
  expect(props.onOpenBot).toHaveBeenCalledWith(props.tree.bots[0]?.bot);
  expect(props.onFold).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Alpha chats" }));
  expect(props.onFold).toHaveBeenCalledTimes(1);
  expect(props.onFold).toHaveBeenCalledWith("bot:b1");
  expect(props.onOpenBot).toHaveBeenCalledTimes(1);
});

test("only an open Bot lists its chats, and its chevron says so", () => {
  const { container, rerender, props } = setup();
  expect(container.querySelector("ul.rail-bot-chats")).toBeNull();
  rerender(<BotsSection {...props} tree={tree([node("b1", "Alpha", { open: true })])} />);
  expect(screen.getByRole("button", { name: "Alpha chats" }).getAttribute("aria-expanded")).toBe(
    "true",
  );
  expect(container.querySelectorAll("ul.rail-bot-chats > li > button.rail-bot-chat")).toHaveLength(
    1,
  );
});

test("a chat row's glyph shows its state and provider, preserving a useful main title", () => {
  const chats = [
    chat("main-b1", { main: true, title: "Fix search", state: null }),
    chat("m2", { main: false, title: "Plan", state: "working" }),
    chat("m3", { main: false, title: "Idle talk", state: null }),
  ];
  const { container, rerender, props } = setup({
    tree: tree([node("b1", "Alpha", { open: true, chats })]),
  });
  const rows = () => [...container.querySelectorAll<HTMLElement>("button.rail-bot-chat")];
  const glyph = (row: HTMLElement) => row.querySelector(".rail-bot-glyph") as HTMLElement;
  const [main, working, plain] = rows() as [HTMLElement, HTMLElement, HTMLElement];
  expect(main.querySelector(".rail-bot-chat-title")?.textContent).toBe("Fix search");
  expect(glyph(main).querySelector("img.agent-icon")).not.toBeNull();
  expect(glyph(main).querySelector(".state-mark")).toBeNull();
  expect(glyph(working).querySelector('.state-mark[data-state="working"]')).not.toBeNull();
  expect(glyph(working).querySelector("svg")).toBeNull();
  expect(plain.querySelector(".rail-bot-chat-title")?.textContent).toBe("Idle talk");
  expect(glyph(plain).querySelector("img.agent-icon")?.getAttribute("src")).toContain("claude.svg");
  // The main chat with a state shows the state, not the house.
  const withState = [chat("main-b1", { main: true, state: "needs" })];
  rerender(
    <BotsSection {...props} tree={tree([node("b1", "Alpha", { open: true, chats: withState })])} />,
  );
  const [only] = rows() as [HTMLElement];
  expect(glyph(only).querySelector('.state-mark[data-state="needs"]')).not.toBeNull();
  expect(glyph(only).querySelector('svg[data-icon="home"]')).toBeNull();
  expect(only.querySelector(".rail-bot-chat-title")?.textContent).toBe("Main chat");
});

test("a chat row shows its age, marks the selected one, and opens its chat", () => {
  const chats = [
    chat("main-b1", { main: true }),
    chat("c1", { title: "Plan <b>x</b>", modified: TODAY, selected: true }),
  ];
  const { props, container } = setup({ tree: tree([node("b1", "Alpha", { open: true, chats })]) });
  const row = screen.getByRole("button", { name: /Plan/ });
  expect(row.getAttribute("aria-current")).toBe("true");
  expect(row.querySelector(".rail-bot-chat-title")?.textContent).toBe("Plan <b>x</b>");
  expect(row.querySelector("b")).toBeNull();
  expect(row.querySelector(".rail-bot-chat-aside")?.textContent).toBe("17:20");
  expect(row.hasAttribute("data-blocked")).toBe(false);
  expect(
    container.querySelector("button.rail-bot-chat:not([aria-current])")?.getAttribute("title"),
  ).toBe("Main chat");
  fireEvent.click(row);
  expect(props.onOpenChat).toHaveBeenCalledWith("c1");
  expect(props.onShowBot).not.toHaveBeenCalled();
});

test("the Main chat row opens its Bot, another chat row opens its chat, a blocked main row shows its Bot", () => {
  const chats = [
    chat("main-b1", { main: true }),
    chat("c1", { title: "Plan" }),
    chat("main-b2", { main: true, blocked: "archived" }),
  ];
  const { props } = setup({ tree: tree([node("b1", "Alpha", { open: true, chats })]) });
  const bot = props.tree.bots[0]?.bot;
  const [main, plan, blockedMain] = screen.getAllByRole("button", {
    name: /Main chat|Plan/,
  }) as [HTMLElement, HTMLElement, HTMLElement];
  fireEvent.click(main);
  expect(props.onOpenBot).toHaveBeenCalledTimes(1);
  expect(props.onOpenBot).toHaveBeenCalledWith(bot);
  expect(props.onOpenChat).not.toHaveBeenCalled();
  fireEvent.click(plan);
  expect(props.onOpenChat).toHaveBeenCalledTimes(1);
  expect(props.onOpenChat).toHaveBeenCalledWith("c1");
  expect(props.onOpenBot).toHaveBeenCalledTimes(1);
  fireEvent.click(blockedMain);
  expect(props.onShowBot).toHaveBeenCalledTimes(1);
  expect(props.onShowBot).toHaveBeenCalledWith(bot);
  expect(props.onOpenBot).toHaveBeenCalledTimes(1);
  expect(props.onOpenChat).toHaveBeenCalledTimes(1);
});

test("a blocked chat row is dimmed, says why, and shows its Bot instead of opening the chat", () => {
  const chats = [
    chat("main-b1", { main: true, blocked: "transcript_missing" }),
    chat("c1", { title: "Old plan", blocked: "archived", modified: TODAY }),
  ];
  const { props, container } = setup({ tree: tree([node("b1", "Alpha", { open: true, chats })]) });
  const rows = [...container.querySelectorAll<HTMLElement>("button.rail-bot-chat")];
  const [main, old] = rows as [HTMLElement, HTMLElement];
  expect(main.hasAttribute("data-blocked")).toBe(true);
  expect(main.querySelector(".rail-bot-chat-aside")?.textContent).toBe("No transcript");
  expect(main.getAttribute("title")).toBe("The chat transcript is missing.");
  expect(old.hasAttribute("data-blocked")).toBe(true);
  expect(old.querySelector(".rail-bot-chat-aside")?.textContent).toBe("Archived");
  expect(old.getAttribute("title")).toBe("The Bot chat is archived.");
  fireEvent.click(old);
  expect(props.onShowBot).toHaveBeenCalledWith(props.tree.bots[0]?.bot);
  expect(props.onOpenChat).not.toHaveBeenCalled();
});

test("older chats hide behind a toggle that counts them and shows them after the rest", () => {
  const older = [chat("o1", { title: "Old one" }), chat("o2", { title: "Old two" })];
  const chats = [chat("main-b1", { main: true }), chat("c1", { title: "Fresh" })];
  const { props, container, rerender } = setup({
    tree: tree([node("b1", "Alpha", { open: true, chats, older })]),
  });
  const titles = () =>
    [...container.querySelectorAll(".rail-bot-chat-title")].map((el) => el.textContent);
  expect(titles()).toEqual(["Main chat", "Fresh"]);
  const toggle = container.querySelector("button.rail-bot-older") as HTMLElement;
  expect(toggle.textContent).toBe("Show 2 older");
  expect(toggle.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(toggle);
  expect(props.onFold).toHaveBeenCalledWith("older:b1");
  rerender(
    <BotsSection
      {...props}
      tree={tree([node("b1", "Alpha", { open: true, chats, older, olderOpen: true })])}
    />,
  );
  expect(titles()).toEqual(["Main chat", "Fresh", "Old one", "Old two"]);
  const hide = container.querySelector("button.rail-bot-older") as HTMLElement;
  expect(hide.textContent).toBe("Hide older");
  expect(hide.getAttribute("aria-expanded")).toBe("true");
  // No older chats, no toggle.
  rerender(<BotsSection {...props} tree={tree([node("b1", "Alpha", { open: true, chats })])} />);
  expect(container.querySelector("button.rail-bot-older")).toBeNull();
});

test("loading with no Bots draws a busy list and no empty note", () => {
  const { container } = setup({ tree: tree([], { count: null }), read: "loading" });
  expect(container.querySelector('ul[aria-busy="true"]')).not.toBeNull();
  expect(screen.queryByText("No Bots yet.")).toBeNull();
  expect(screen.queryByRole("status")).toBeNull();
});

test("a ready read with no Bots says so and offers to add the team", () => {
  const { props, container } = setup({ tree: tree([]), read: "ready" });
  expect(container.querySelector('[aria-busy="true"]')).toBeNull();
  expect(screen.getByText("No Bots yet.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Add your team" }));
  expect(props.onManage).toHaveBeenCalledTimes(1);
});

test("a failed read keeps the rows, says so in a status, and retries on request", () => {
  const { props } = setup({ tree: tree([node("b1", "Alpha")]), read: "failed" });
  expect(screen.getByRole("button", { name: "Open Alpha" })).toBeTruthy();
  const status = screen.getByRole("status");
  expect(status.tagName).toBe("P");
  expect(status.textContent).toBe("Bots could not be read.");
  expect(screen.queryByText("No Bots yet.")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(props.onRetry).toHaveBeenCalledTimes(1);
});

test("a failed read with no rows says so without claiming the list is empty", () => {
  setup({ tree: tree([], { count: null }), read: "failed" });
  expect(screen.getByRole("status").textContent).toBe("Bots could not be read.");
  expect(screen.queryByText("No Bots yet.")).toBeNull();
});

test("a workspace that is not a vault shows one sentence and no button, list or rows", () => {
  const { container } = setup({
    tree: tree([node("b1", "Alpha", { open: true })], { count: null }),
    read: "no_vault",
  });
  const note = container.querySelector(".rail-bots-note") as HTMLElement;
  expect(note.textContent).toBe(READINESS_TEXT.no_vault);
  expect(note.querySelector("button")).toBeNull();
  expect(container.querySelector(".rail-bot-list")).toBeNull();
  expect(container.querySelector(".rail-bot-row")).toBeNull();
  expect(container.querySelector("[aria-busy]")).toBeNull();
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.queryByRole("button", { name: "Add your team" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Retry" })).toBeNull();
  expect(container.querySelector(".rail-fold-count")).toBeNull();
  // The heading and the menu stay.
  expect(screen.getByRole("button", { name: "Add or manage Bots" })).toBeTruthy();
});

test("a folded section in a workspace that is not a vault draws no note", () => {
  const { container } = setup({ tree: tree([], { open: false, count: null }), read: "no_vault" });
  expect(container.querySelector(".rail-bots-note")).toBeNull();
  expect(container.querySelector(".rail-fold-head")).not.toBeNull();
});

test("the plus menu holds New Bot then Manage Bots, and nothing else", async () => {
  const { props } = setup();
  openMenu();
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "New Bot",
    "Manage Bots",
  ]);
  fireEvent.click(screen.getByRole("menuitem", { name: "New Bot" }));
  expect(props.onNewBot).toHaveBeenCalledTimes(1);
  expect(props.onManage).not.toHaveBeenCalled();
  await settle();
  expect(screen.queryByRole("menu")).toBeNull();
  openMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "Manage Bots" }));
  expect(props.onManage).toHaveBeenCalledTimes(1);
  expect(props.onNewBot).toHaveBeenCalledTimes(1);
});

// Below 800 px the rail is a modal drawer. A view that refuses to be left under an open modal
// (the Vault) lets a navigation through only when it names that modal as its origin, so every
// control that navigates hands the drawer to its callback, as the rail's own destinations do.
const withChats = () =>
  node("b1", "Alpha", {
    open: true,
    chats: [
      chat("main-b1", { main: true, title: "Alpha" }),
      chat("c1"),
      chat("c2", { blocked: "archived" }),
    ],
  });

test("in a modal drawer every control that navigates hands the drawer over as the modal origin", async () => {
  const bot = withChats();
  const { props } = setup({ tree: tree([bot]) }, { drawer: true });
  const drawer = screen.getByRole("dialog");
  fireEvent.click(screen.getByRole("button", { name: "Open Alpha" }));
  expect(lastCall(props.onOpenBot)).toEqual([bot.bot, drawer]);
  fireEvent.click(screen.getByRole("button", { name: /^Main chat/ }));
  expect(props.onOpenBot).toHaveBeenCalledTimes(2);
  expect(lastCall(props.onOpenBot)).toEqual([bot.bot, drawer]);
  fireEvent.click(screen.getByRole("button", { name: /^Chat c1/ }));
  expect(lastCall(props.onOpenChat)).toEqual(["c1", drawer]);
  fireEvent.click(screen.getByRole("button", { name: /^Chat c2/ }));
  expect(lastCall(props.onShowBot)).toEqual([bot.bot, drawer]);
  openMenu();
  expect(drawer.contains(screen.getByRole("menu"))).toBe(true);
  fireEvent.click(screen.getByRole("menuitem", { name: "New Bot" }));
  expect(lastCall(props.onNewBot)).toEqual([drawer]);
  await settle();
  openMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "Manage Bots" }));
  expect(lastCall(props.onManage)).toEqual([drawer]);
});

test("in a modal drawer Add your team hands the drawer over, and Retry and the folds navigate nowhere", () => {
  const { props, unmount } = setup({ tree: tree([]) }, { drawer: true });
  fireEvent.click(screen.getByRole("button", { name: "Add your team" }));
  expect(lastCall(props.onManage)).toEqual([screen.getByRole("dialog")]);
  unmount();
  const failed = setup({ tree: tree([withChats()]), read: "failed" }, { drawer: true });
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  fireEvent.click(screen.getByRole("button", { name: "Alpha chats" }));
  expect(failed.props.onRetry).toHaveBeenCalledTimes(1);
  expect(failed.props.onFold).toHaveBeenCalledTimes(1);
  expect(failed.props.onOpenBot).not.toHaveBeenCalled();
  expect(failed.props.onManage).not.toHaveBeenCalled();
});

test("docked, no control passes a modal origin", async () => {
  const bot = withChats();
  const { props } = setup({ tree: tree([bot]) });
  fireEvent.click(screen.getByRole("button", { name: "Open Alpha" }));
  expect(lastCall(props.onOpenBot)).toEqual([bot.bot]);
  fireEvent.click(screen.getByRole("button", { name: /^Chat c1/ }));
  expect(lastCall(props.onOpenChat)).toEqual(["c1"]);
  fireEvent.click(screen.getByRole("button", { name: /^Chat c2/ }));
  expect(lastCall(props.onShowBot)).toEqual([bot.bot]);
  openMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "New Bot" }));
  expect(lastCall(props.onNewBot)).toEqual([]);
  await settle();
  openMenu();
  fireEvent.click(screen.getByRole("menuitem", { name: "Manage Bots" }));
  expect(lastCall(props.onManage)).toEqual([]);
});

test("the plus button sits beside the fold button, not inside it", () => {
  const { container } = setup();
  const head = container.querySelector(".rail-fold-head") as HTMLElement;
  expect([...head.children].map((el) => el.className.split(" ")[0])).toEqual([
    "rail-fold",
    "rail-bots-add",
  ]);
  expect(
    head.querySelector(".rail-bots-add")?.querySelector('svg[data-icon="plus"]'),
  ).not.toBeNull();
});

test("a folded section draws its heading and nothing under it", () => {
  const { container } = setup({
    tree: tree([node("b1", "Alpha", { open: true })], { open: false }),
    read: "failed",
  });
  expect(container.querySelector("button.rail-fold")?.getAttribute("aria-expanded")).toBe("false");
  expect(screen.getByRole("button", { name: "Add or manage Bots" })).toBeTruthy();
  expect(container.querySelector(".rail-bot-row")).toBeNull();
  expect(screen.queryByRole("status")).toBeNull();
  expect(screen.queryByText("No Bots yet.")).toBeNull();
});

test("the section never uses the day-label class, and renders names as text", () => {
  const { container } = setup({
    tree: tree([node("b1", "<i>Alpha</i>", { open: true, older: [chat("o1")] })]),
  });
  expect(container.querySelector(".lbl")).toBeNull();
  expect(container.querySelector("i")).toBeNull();
  expect(container.querySelector(".rail-bot-name")?.textContent).toBe("<i>Alpha</i>");
});

// ---- CSS pins (the stylesheet is not applied in jsdom) ----

/** Every `selector { body }` block of `source`, one per selector of a comma list. */
function blocks(source: string): Map<string, string> {
  const found = new Map<string, string>();
  const clean = source.replace(/\/\*[\s\S]*?\*\//g, "");
  for (const match of clean.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    for (const selector of (match[1] ?? "").split(",")) {
      found.set(selector.trim(), `${found.get(selector.trim()) ?? ""}${match[2] ?? ""}`);
    }
  }
  return found;
}
const base = blocks(css.replace(narrowBlock(css, "@media (forced-colors: active)"), ""));
const forced = blocks(narrowBlock(css, "@media (forced-colors: active)"));
const rule = (selector: string): string => {
  const body = base.get(selector);
  if (body === undefined) throw new Error(`no ${selector} rule in BotsSection.css`);
  return body;
};

test("CSS: a Bot row is one 28 px line that never wraps, and the name takes the cut", () => {
  expect(rule(".rail-bot-row")).toMatch(/display:\s*flex/);
  expect(rule(".rail-bot-row")).toMatch(/min-height:\s*28px/);
  expect(rule(".rail-bot-row")).toMatch(/white-space:\s*nowrap/);
  expect(rule(".rail-bot-open")).toMatch(/flex:\s*1/);
  expect(rule(".rail-bot-open")).toMatch(/min-width:\s*0/);
  expect(rule(".rail-bot-name")).toMatch(/flex:\s*1/);
  expect(rule(".rail-bot-name")).toMatch(/min-width:\s*0/);
  expect(rule(".rail-bot-name")).toMatch(/text-overflow:\s*ellipsis/);
  expect(rule(".rail-bot-name")).toMatch(/white-space:\s*nowrap/);
  expect(rule(".rail-bot-meta")).toMatch(/flex:\s*none/);
  expect(rule(".rail-bot-chevron")).toMatch(/width:\s*20px/);
  expect(rule(".rail-bots-add")).toMatch(/width:\s*24px/);
  expect(rule(".rail-bots-add")).toMatch(/height:\s*24px/);
});

test("CSS: a chat row keeps its glyph under the face, and a blocked row is dimmed", () => {
  expect(rule(".rail-bot-chat")).toMatch(/padding:\s*4px 8px 4px 32px/);
  expect(rule(".rail-bot-glyph")).toMatch(/width:\s*14px/);
  expect(rule(".rail-bot-glyph")).toMatch(/height:\s*14px/);
  // The dimming sits on the children, so a focused blocked row keeps a full-strength ring.
  expect(base.get(".rail-bot-chat[data-blocked]") ?? "").not.toMatch(/opacity/);
  expect(rule(".rail-bot-chat[data-blocked] > *")).toMatch(/opacity:\s*0\.5/);
  expect(rule(".rail-bot-older")).toMatch(/padding:\s*4px 8px 4px 52px/);
  // The age or the short reason never shrinks and is never cut: only the title takes the ellipsis.
  expect(rule(".rail-bot-chat-aside")).toMatch(/flex:\s*none/);
  expect(base.get(".rail-bot-chat[data-blocked] .rail-bot-chat-aside")).toBeUndefined();
  // Nothing else in the sheet caps a width, but for the thread title (its test below) and the menu.
  expect(
    css
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\.(rail-thread-title|rail-bots-menu)\s*\{[^}]*\}/g, ""),
  ).not.toMatch(/max-width/);
});

test("CSS: the chevrons turn when open", () => {
  expect(rule('.rail-bot-chevron[aria-expanded="true"] .ico')).toMatch(/rotate\(90deg\)/);
});

test("CSS: every control has a visible focus ring, and the forced-colours ring is Highlight", () => {
  const controls = [
    ".rail-bots-add",
    ".rail-bot-chevron",
    ".rail-bot-open",
    ".rail-bot-chat",
    ".rail-bot-older",
  ];
  for (const control of controls) {
    expect(rule(`${control}:focus-visible`)).toMatch(/outline:\s*2px solid var\(--or\)/);
    const body = forced.get(`${control}:focus-visible`);
    expect(body, control).toMatch(/outline:\s*2px solid Highlight/);
  }
});

test("CSS: under forced colours a selected chat row's outline never applies to a focused row", () => {
  const selected = [...forced].filter(
    ([selector, body]) =>
      selector.includes('.rail-bot-chat[aria-current="true"]') && /outline/.test(body),
  );
  expect(selected.length).toBeGreaterThan(0);
  for (const [selector] of selected) expect(selector).toContain(":not(:focus-visible)");
  // The base look has no outline of its own for a selected row, so it cannot hide the ring.
  expect(base.get('.rail-bot-chat[aria-current="true"]') ?? "").not.toMatch(/outline/);
});

test("CSS: no colour literal, and the day-label class is never selected", () => {
  const code = css.replace(/\/\*[\s\S]*?\*\//g, "");
  expect(code).not.toMatch(/#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/);
  expect(code).not.toMatch(/\.lbl\b/);
});

const thread = (id: string, over: Partial<ThreadRow> = {}): ThreadRow => ({
  id,
  title: `Thread ${id}`,
  state: null,
  modified: TODAY,
  selected: false,
  ...over,
});

test("a thread row opens its thread", () => {
  const { props } = setup({ threads: [thread("b1")], onOpenThread: vi.fn(), onNewThread: vi.fn() });
  const row = screen.getByRole("button", { name: /# Thread b1/ });
  expect(row.querySelector('svg[data-icon="threads"]')).not.toBeNull();
  expect(row.textContent).toContain("#");
  expect(row.textContent).toContain("17:20");
  fireEvent.click(row);
  expect(lastCall(props.onOpenThread)).toEqual(["b1"]);
});

test("a thread row in a modal drawer hands the drawer over, and an untitled one says so", () => {
  const { props } = setup(
    { threads: [thread("b2", { title: "" })], onOpenThread: vi.fn(), onNewThread: vi.fn() },
    { drawer: true },
  );
  fireEvent.click(screen.getByRole("button", { name: /# New thread/ }));
  expect(lastCall(props.onOpenThread)).toEqual(["b2", screen.getByRole("dialog")]);
});

test("without the threads prop the section draws no thread row", () => {
  const { container } = setup();
  expect(container.querySelector(".rail-thread")).toBeNull();
  const none = setup({ threads: [], onOpenThread: vi.fn(), onNewThread: vi.fn() });
  expect(none.container.querySelector(".rail-thread")).toBeNull();
});

test("the plus menu puts New shared thread between New Bot and Manage Bots", async () => {
  const { props } = setup({ onNewThread: vi.fn() }, { drawer: true });
  openMenu();
  expect(screen.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "New Bot",
    "New shared thread",
    "Manage Bots",
  ]);
  fireEvent.click(screen.getByRole("menuitem", { name: "New shared thread" }));
  expect(lastCall(props.onNewThread)).toEqual([screen.getByRole("dialog")]);
});

test("a blocked New shared thread is disabled and its reason describes it", () => {
  const { props } = setup({ onNewThread: vi.fn(), newThreadBlocked: "Twenty threads are open." });
  openMenu();
  const item = screen.getByRole("menuitem", { name: /^New shared thread/ });
  expect(item.getAttribute("aria-disabled")).toBe("true");
  const reason = document.getElementById(item.getAttribute("aria-describedby") ?? "");
  expect(reason?.textContent).toBe("Twenty threads are open.");
  fireEvent.click(item);
  expect(props.onNewThread).not.toHaveBeenCalled();
});

test("the thread row in front carries aria-current, the others do not", () => {
  setup({
    threads: [thread("b1", { selected: true }), thread("b2")],
    onOpenThread: vi.fn(),
    onNewThread: vi.fn(),
  });
  expect(screen.getByRole("button", { name: /# Thread b1/ }).getAttribute("aria-current")).toBe(
    "true",
  );
  expect(
    screen.getByRole("button", { name: /# Thread b2/ }).getAttribute("aria-current"),
  ).toBeNull();
});

test("a working thread row shows the working mark", () => {
  setup({
    threads: [thread("b1", { state: "working" })],
    onOpenThread: vi.fn(),
    onNewThread: vi.fn(),
  });
  const row = screen.getByRole("button", { name: /# Thread b1/ });
  expect(row.querySelector('.state-mark[data-state="working"]')).not.toBeNull();
});

test("a thread row without a state draws no mark", () => {
  setup({ threads: [thread("b1")], onOpenThread: vi.fn(), onNewThread: vi.fn() });
  const row = screen.getByRole("button", { name: /# Thread b1/ });
  expect(row.querySelector(".state-mark")).toBeNull();
  expect(row.querySelector(".rail-bot-glyph")).toBeNull();
});

test("a thread row's name carries its state word, its title, the thread tag and its age", () => {
  setup({
    threads: [thread("b1", { state: "needs" })],
    onOpenThread: vi.fn(),
    onNewThread: vi.fn(),
  });
  const row = screen.getByRole("button", { name: /# Thread b1/ });
  expect(row.hasAttribute("aria-label")).toBe(false);
  expect(screen.getByRole("button", { name: /Needs you/ })).toBe(row);
  expect(screen.getByRole("button", { name: /17:20/ })).toBe(row);
});

test("a thread row keeps the tag whole as its own element beside the title, whatever the title's length", () => {
  const long = "Compare the two versions of the onboarding flow and decide which one ships";
  setup({ threads: [thread("b1", { title: long })], onOpenThread: vi.fn(), onNewThread: vi.fn() });
  const row = screen.getByRole("button", { name: new RegExp(`# ${long}`) });
  const name = row.querySelector(".rail-bot-name");
  const title = name?.querySelector(".rail-thread-title");
  const tag = name?.querySelector(".rail-thread-tag");
  expect(title?.textContent).toBe(long);
  expect(tag?.textContent).toBe("#");
  // Two siblings inside the name, each one text node, so the ellipsis can take the title alone.
  expect(title?.parentElement).toBe(name);
  expect(tag?.parentElement).toBe(name);
  expect(tag?.nextSibling?.textContent).toBe(" ");
});

test("CSS: a thread prefix stays visible when its title truncates", () => {
  const name = rule(".rail-thread-name");
  expect(name).toMatch(/display:\s*flex/);
  expect(name).not.toMatch(/flex-wrap:\s*wrap/);
  expect(name).toMatch(/column-gap:\s*4px/);
  expect(name).toMatch(/height:\s*20px/);
  expect(name).toMatch(/overflow:\s*hidden/);
  expect(rule(".rail-bot-name")).toMatch(/line-height:\s*20px/);
  expect(rule(".rail-thread-title")).toMatch(/flex:\s*0 1 auto/);
  expect(rule(".rail-thread-title")).toMatch(/min-width:\s*0/);
  expect(rule(".rail-thread-title")).toMatch(/max-width:\s*100%/);
  expect(rule(".rail-thread-title")).toMatch(/white-space:\s*nowrap/);
  expect(rule(".rail-thread-title")).toMatch(/overflow:\s*hidden/);
  expect(rule(".rail-thread-title")).toMatch(/text-overflow:\s*ellipsis/);
  expect(rule(".rail-thread-tag")).toMatch(/flex:\s*none/);
});

test("a session with a generic Bot name shows its own card, worktree and verified PR", () => {
  const bot = botRow("a", "Chief");
  bot.card_runs = [
    {
      ref: "kanban/repair-search.md",
      session_id: "task-chat",
      kind: "task",
      state: "live",
      fixes: 0,
      review_key: null,
      started_at: TODAY,
      ended_at: null,
    },
  ];
  const tasks = [
    chat("task-chat", { title: "Chief" }),
    chat("another", { title: "Another change" }),
  ];
  const { container } = setup({
    tree: tree([node("a", "Chief", { bot, open: true, chats: tasks })]),
    worktrees: new Map([
      [
        "kanban/repair-search.md",
        {
          workspaceId: "project",
          worktreeId: "wt",
          name: "feat/search",
          stage: "working" as const,
          row: {
            worktreeId: "wt",
            name: "feat/search",
            stage: "working" as const,
            depth: 0 as const,
            here: false,
            arrows: "",
            pull: { kind: "open" as const, number: 249, checks: null },
            who: null,
            openChat: null,
          },
        },
      ],
    ]),
  });
  const [own, other] = container.querySelectorAll("button.rail-bot-chat");
  expect(own?.textContent).toContain("repair-search");
  expect(own?.textContent).toContain("feat/search");
  expect(own?.textContent).toContain("#249");
  expect(own?.querySelector('[data-state="working"]')).not.toBeNull();
  expect(other?.textContent).not.toContain("#249");
});

test("CSS: the plus menu's reason wraps under its item and the menu keeps a width limit", () => {
  expect(rule(".rail-bots-menu")).toMatch(/max-width:\s*min\(\s*280px/);
  expect(rule(".rail-bots-menu .mi")).toMatch(/flex-wrap:\s*wrap/);
  expect(rule(".rail-bots-menu .mi")).toMatch(/height:\s*auto/);
  expect(rule(".rail-bots-menu-reason")).toMatch(/flex-basis:\s*100%/);
});
