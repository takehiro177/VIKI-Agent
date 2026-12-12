import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { narrowBlock, readCss, ruleIn } from "../../testing/css";
import { LeftRail } from "./LeftRail";

afterEach(cleanup);

// jsdom applies no CSS from stylesheets (only inline styles), so the box-sizing metrics
// this component is graded on are checked here against the source instead.
const css = readCss(import.meta.url, "LeftRail.css");

test("the search box is 38px, matching the design (jsdom applies no CSS)", () => {
  const rule = css.match(/\.rail-search\s*\{[^}]*\}/)?.[0];
  expect(rule).toMatch(/height:\s*38px/);
});

test("the session list carries no extra top margin (it would stack with the Today label's 18px)", () => {
  const rule = css.match(/\.rail-sessions\s*\{[^}]*\}/)?.[0];
  expect(rule).not.toMatch(/margin-top/);
});

test("forced colors distinguish the selected destination from its keyboard focus", () => {
  const forced = narrowBlock(css, "@media (forced-colors: active)");
  expect(ruleIn(forced, '.rail-nav-button[aria-current="page"]')).toMatch(
    /border-color:\s*Highlight/,
  );
  expect(forced).toMatch(
    /\.rail-nav-button:focus-visible,\s*\.rail-workspace:focus-visible\s*\{[^}]*outline-color:\s*Highlight/,
  );
  expect(ruleIn(css, ".rail-nav-button:focus-visible,\n.rail-workspace:focus-visible")).toMatch(
    /outline:\s*2px solid/,
  );
});

test("the search box calls onSearch", () => {
  const onSearch = vi.fn();
  render(<LeftRail onSearch={onSearch} />);

  fireEvent.click(screen.getByText("Search sessions"));
  expect(onSearch).toHaveBeenCalledTimes(1);
});

test("optional navigation keeps the available destinations and current view explicit", () => {
  const onNewConversation = vi.fn();
  const onNavigate = vi.fn();
  const onWorkspace = vi.fn();
  render(
    <LeftRail
      onNewConversation={onNewConversation}
      onNavigate={onNavigate}
      destinations={["chat", "capabilities", "vault", "projects"]}
      currentView="capabilities"
      workspace={{ label: "Code lab", detail: "Ordinary workspace" }}
      onWorkspace={onWorkspace}
    >
      <span>Existing sessions</span>
    </LeftRail>,
  );
  expect(screen.queryByText("VIKI Agent")).toBeNull();
  expect(screen.getByRole("button", { name: "Capabilities" }).getAttribute("aria-current")).toBe(
    "page",
  );
  expect(screen.queryByRole("button", { name: "Agents" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "New session" }));
  fireEvent.click(screen.getByRole("button", { name: "Projects" }));
  fireEvent.click(screen.getByRole("button", { name: "Choose vault" }));
  expect(onNewConversation).toHaveBeenCalledTimes(1);
  expect(onNavigate).toHaveBeenCalledExactlyOnceWith("projects", undefined);
  expect(onWorkspace).toHaveBeenCalledTimes(1);
  expect(screen.getByText("Code lab")).toBeTruthy();
  expect(screen.getByText("Existing sessions")).toBeTruthy();
});

test("legacy callers keep only search and their children; workspace names remain text", () => {
  const { rerender, container } = render(<LeftRail>Sessions</LeftRail>);
  expect(screen.getAllByRole("button")).toHaveLength(1);
  expect(screen.queryByText("VIKI Agent")).toBeNull();
  rerender(<LeftRail workspace={{ label: "<img src=x>" }}>Sessions</LeftRail>);
  expect(screen.getByText("<img src=x>")).toBeTruthy();
  expect(container.querySelector("img")).toBeNull();
  expect(screen.getAllByRole("button")).toHaveLength(1);
});

test("creation actions remain focusable with a readiness reason and refuse clicks until enabled", () => {
  const onNewConversation = vi.fn();
  const { rerender } = render(
    <LeftRail
      onNewConversation={onNewConversation}
      newSession={{ disabled: true, describedBy: "readiness-reason" }}
    />,
  );
  const button = screen.getByRole("button", { name: "New session" }) as HTMLButtonElement;
  expect(button.disabled).toBe(false);
  expect(button.getAttribute("aria-disabled")).toBe("true");
  expect(button.getAttribute("aria-describedby")).toBe("readiness-reason");
  button.focus();
  expect(document.activeElement).toBe(button);
  fireEvent.click(button);
  expect(onNewConversation).not.toHaveBeenCalled();

  rerender(
    <LeftRail
      onNewConversation={onNewConversation}
      newSession={{ disabled: false, describedBy: "readiness-reason" }}
    />,
  );
  const enabled = screen.getByRole("button", { name: "New session" });
  expect(enabled.hasAttribute("aria-disabled")).toBe(false);
  expect(enabled.hasAttribute("aria-describedby")).toBe(false);
  fireEvent.click(enabled);
  expect(onNewConversation).toHaveBeenCalledOnce();
});

test("navigation, session creation and workspace management forward their exact drawer origin", () => {
  const onNavigate = vi.fn();
  const onNewConversation = vi.fn();
  const onWorkspace = vi.fn();
  render(
    <div role="dialog" aria-modal="true" aria-label="Sidebar drawer">
      <LeftRail
        onNavigate={onNavigate}
        onNewConversation={onNewConversation}
        onWorkspace={onWorkspace}
      />
    </div>,
  );
  const drawer = screen.getByRole("dialog", { name: "Sidebar drawer" });
  fireEvent.click(screen.getByRole("button", { name: "Capabilities" }));
  fireEvent.click(screen.getByRole("button", { name: "New session" }));
  fireEvent.click(screen.getByRole("button", { name: "Choose vault" }));
  expect(onNavigate).toHaveBeenCalledExactlyOnceWith("capabilities", drawer);
  expect(onNewConversation).toHaveBeenCalledExactlyOnceWith(drawer);
  expect(onWorkspace).toHaveBeenCalledExactlyOnceWith(drawer);
});

test("the Decision destination renders its label and reports aria-current when selected", () => {
  const onNavigate = vi.fn();
  render(
    <LeftRail onNavigate={onNavigate} destinations={["chat", "decision"]} currentView="decision" />,
  );
  const decision = screen.getByRole("button", { name: "Decision" });
  expect(decision.getAttribute("aria-current")).toBe("page");
  fireEvent.click(decision);
  expect(onNavigate).toHaveBeenCalledExactlyOnceWith("decision", undefined);
});

test("a waiting destination keeps its place but stays disabled until it can be used", () => {
  const onNavigate = vi.fn();
  const { container } = render(
    <LeftRail
      onNavigate={onNavigate}
      destinations={["chat", "bots", "vault"]}
      waiting={["bots"]}
    />,
  );
  const names = [...container.querySelectorAll(".rail-icons button")].map((button) =>
    button.getAttribute("aria-label"),
  );
  expect(names).toEqual(["Chat", "Bots", "Vault"]);
  const bots = screen.getByRole("button", { name: "Bots" }) as HTMLButtonElement;
  expect(bots.disabled).toBe(true);
  fireEvent.click(bots);
  expect(onNavigate).not.toHaveBeenCalled();
  const vault = screen.getByRole("button", { name: "Vault" }) as HTMLButtonElement;
  expect(vault.disabled).toBe(false);
  fireEvent.click(vault);
  expect(onNavigate).toHaveBeenCalledExactlyOnceWith("vault", undefined);
});

test("a disabled destination looks like a refused creation action", () => {
  expect(ruleIn(css, '.rail-nav-button[aria-disabled="true"],\n.rail-nav-button:disabled')).toMatch(
    /opacity:\s*0\.5/,
  );
});

test("only the available Routines destination exposes its positive attention count", () => {
  const { rerender } = render(
    <LeftRail onNavigate={vi.fn()} destinations={["chat", "routines"]} routinesAttention={2} />,
  );
  const routines = screen.getByRole("button", { name: "Routines, 2 need you" });
  expect(routines.querySelector('[aria-hidden="true"].rail-count')?.textContent).toBe("2");
  rerender(
    <LeftRail onNavigate={vi.fn()} destinations={["chat", "routines"]} routinesAttention={0} />,
  );
  expect(screen.getByRole("button", { name: "Routines" }).querySelector(".rail-count")).toBeNull();
  rerender(<LeftRail onNavigate={vi.fn()} destinations={["chat"]} routinesAttention={2} />);
  expect(screen.queryByRole("button", { name: /Routines/ })).toBeNull();
});

test("the Kanban destination exposes its positive needs-you count and Routines is unchanged", () => {
  const { rerender } = render(
    <LeftRail
      onNavigate={vi.fn()}
      destinations={["chat", "kanban", "routines"]}
      kanbanNeeds={2}
      routinesAttention={3}
    />,
  );
  const kanban = screen.getByRole("button", { name: "Kanban, 2 need you" });
  expect(kanban.querySelector('[aria-hidden="true"].rail-count')?.textContent).toBe("2");
  const routines = screen.getByRole("button", { name: "Routines, 3 need you" });
  expect(routines.querySelector(".rail-count")?.textContent).toBe("3");
  rerender(
    <LeftRail onNavigate={vi.fn()} destinations={["chat", "kanban", "routines"]} kanbanNeeds={0} />,
  );
  expect(screen.getByRole("button", { name: "Kanban" }).querySelector(".rail-count")).toBeNull();
  rerender(<LeftRail onNavigate={vi.fn()} destinations={["chat", "kanban", "routines"]} />);
  expect(screen.getByRole("button", { name: "Kanban" }).querySelector(".rail-count")).toBeNull();
});

test("the live slot sits between Search and the session list and does not scroll with it", () => {
  const { container } = render(
    <LeftRail live={<div data-testid="live">live</div>}>
      <div>list</div>
    </LeftRail>,
  );
  const live = container.querySelector(".rail-live") as HTMLElement;
  expect(live.querySelector('[data-testid="live"]')).not.toBeNull();
  // The two lists share one box, right under Search.
  const lists = live.parentElement as HTMLElement;
  expect(lists.classList.contains("rail-lists")).toBe(true);
  expect(lists.previousElementSibling?.classList.contains("rail-search")).toBe(true);
  expect(live.nextElementSibling?.classList.contains("rail-sessions")).toBe(true);
  expect(ruleIn(css, ".rail-live")).toMatch(/overflow-y:\s*auto/);
});

test("Live now takes at most half of what the two lists share, so the dated list keeps rows (jsdom applies no CSS)", () => {
  // The share is of the box the two lists have, never of the whole rail: the navigation and
  // the footer take most of a short rail, and a share of all of it left the list its heading.
  expect(ruleIn(css, ".rail-lists")).toMatch(/flex:\s*1;/);
  expect(ruleIn(css, ".rail-lists")).toMatch(/flex-direction:\s*column/);
  expect(ruleIn(css, ".rail-lists")).toMatch(/min-height:\s*80px/);
  expect(ruleIn(css, ".rail-live")).toMatch(/max-height:\s*50%/);
  // It gives way before the rail itself overflows.
  expect(ruleIn(css, ".rail-live")).toMatch(/flex:\s*0 1 auto/);
  expect(ruleIn(css, ".rail-lists > .rail-sessions")).toMatch(/min-height:\s*0/);
});

test("without a live slot the session list sits in the rail as before", () => {
  const { container } = render(
    <LeftRail>
      <div>list</div>
    </LeftRail>,
  );
  expect(container.querySelector(".rail-lists")).toBeNull();
  const sessions = container.querySelector(".rail-sessions") as HTMLElement;
  expect(sessions.previousElementSibling?.classList.contains("rail-search")).toBe(true);
});

test("no live slot leaves no empty box", () => {
  const { container } = render(<LeftRail />);
  expect(container.querySelector(".rail-live")).toBeNull();
});

test("the New menu sits right after New session in one row, and the button keeps its name", () => {
  const { container } = render(
    <LeftRail
      onNewConversation={vi.fn()}
      onNavigate={vi.fn()}
      newMenu={<button type="button">menu</button>}
    />,
  );
  const split = container.querySelector(".rail-navigation > .rail-new-split") as HTMLElement;
  expect(split).not.toBeNull();
  const [first, second] = [...split.children];
  expect(first?.classList.contains("rail-new")).toBe(true);
  expect(second?.textContent).toBe("menu");
  expect(screen.getAllByRole("button")[0]?.textContent).toBe("New session");
  expect(screen.getByRole("button", { name: "New session" })).toBe(first);
  // The row is all the navigation box holds: the destinations are the icon row after Search.
  expect(split.nextElementSibling).toBeNull();
  const search = container.querySelector(".rail-navigation")?.nextElementSibling;
  expect(search?.classList.contains("rail-search")).toBe(true);
  expect(search?.nextElementSibling?.classList.contains("rail-icons")).toBe(true);
});

test("without a New menu the New session button sits in the navigation as before", () => {
  const { container } = render(<LeftRail onNewConversation={vi.fn()} onNavigate={vi.fn()} />);
  expect(container.querySelector(".rail-new-split")).toBeNull();
  expect(container.querySelector(".rail-navigation > .rail-new")).not.toBeNull();
});

test("New session takes the room its menu's trigger leaves (jsdom applies no CSS)", () => {
  expect(ruleIn(css, ".rail-new-split")).toMatch(/display:\s*flex/);
  expect(ruleIn(css, ".rail-new-split > .rail-new")).toMatch(/flex:\s*1/);
  expect(ruleIn(css, ".rail-new-split > .rail-new")).toMatch(/min-width:\s*0/);
});

test("a destination is an icon: its name is the accessible name and the tooltip, and no label is drawn", () => {
  render(
    <LeftRail
      onNavigate={vi.fn()}
      destinations={["chat", "kanban", "routines"]}
      routinesAttention={2}
    />,
  );
  const row = screen.getByRole("navigation", { name: "Destinations" });
  expect(row.classList.contains("rail-icons")).toBe(true);
  const kanban = within(row).getByRole("button", { name: "Kanban" });
  expect(kanban.getAttribute("title")).toBe("Kanban");
  expect(kanban.textContent).toBe("");
  expect(kanban.querySelector("svg")).not.toBeNull();
  expect(kanban.classList.contains("rail-nav-button")).toBe(true);
  expect(kanban.classList.contains("rail-icon")).toBe(true);
  // A count is the only text on an icon, and the tooltip says what it counts.
  const routines = within(row).getByRole("button", { name: "Routines, 2 need you" });
  expect(routines.getAttribute("title")).toBe("Routines, 2 need you");
  expect(routines.textContent).toBe("2");
});

test("the icon row sits under Search, with New session above it and the lists below", () => {
  const { container } = render(
    <LeftRail onNavigate={vi.fn()} onNewConversation={vi.fn()} live={<div>live</div>}>
      <div>list</div>
    </LeftRail>,
  );
  const rail = container.querySelector(".left-rail") as HTMLElement;
  expect([...rail.children].map((child) => child.className)).toEqual([
    "rail-navigation",
    "rail-search",
    "rail-icons",
    "rail-lists",
  ]);
  // New session keeps its own row; the destinations are no longer stacked under it.
  expect(rail.querySelectorAll(".rail-navigation button")).toHaveLength(1);
});

test("without navigation there is no icon row, and without New session no empty box above Search", () => {
  const first = render(<LeftRail onNewConversation={vi.fn()} />);
  expect(first.container.querySelector(".rail-icons")).toBeNull();
  first.unmount();
  const { container } = render(<LeftRail onNavigate={vi.fn()} />);
  expect(container.querySelector(".rail-navigation")).toBeNull();
  expect(container.querySelector(".left-rail")?.firstElementChild?.className).toBe("rail-search");
});

test("the icon row is a wrapping grid of 24px buttons, eight to a row at the rail's width (jsdom applies no CSS)", () => {
  const track = Number(
    /grid-template-columns:\s*repeat\(auto-fill, minmax\((\d+)px, 1fr\)\)/.exec(
      ruleIn(css, ".rail-icons"),
    )?.[1],
  );
  // The rail's inner width is 247px (272 less 12px padding each side and the 1px border). Eight
  // icons fill a row there and a ninth wraps, and the same holds while the rail itself scrolls:
  // its scrollbar takes 10px, or up to 17px where the app's own scrollbar styles are off.
  for (const inner of [247, 237, 230]) expect(Math.floor(inner / track)).toBe(8);
  // Neighbours stay at least 4px apart, so a focus ring (2px, offset 2px) never reaches the next icon.
  expect(track - 24).toBeGreaterThanOrEqual(4);
  expect(ruleIn(css, ".rail-icons")).toMatch(/justify-items:\s*center/);
  const icon = ruleIn(css, ".rail-nav-button.rail-icon");
  expect(icon).toMatch(/width:\s*24px/);
  expect(icon).toMatch(/height:\s*24px/);
  expect(icon).toMatch(/padding:\s*0;/);
  // The selected icon carries the accent under it, where a text row carried it at its left.
  expect(ruleIn(css, '.rail-nav-button.rail-icon[aria-current="page"]')).toMatch(
    /box-shadow:\s*inset 0 -2px var\(--or\)/,
  );
  // The count sits on the icon's corner and takes no room in the row. The icon is its anchor:
  // without one, an absolute count lands in the corner of the rail instead.
  expect(ruleIn(css, ".rail-icon > .rail-count")).toMatch(/position:\s*absolute/);
  expect(icon).toMatch(/position:\s*relative/);
});

test("the Bots slot is the first thing in the session list, above the Chats heading and the children", () => {
  const { container } = render(
    <LeftRail
      bots={<section data-testid="bots">bots</section>}
      chatsFold={{ open: true, onToggle: vi.fn() }}
    >
      <div data-testid="list">list</div>
    </LeftRail>,
  );
  const sessions = container.querySelector(".rail-sessions") as HTMLElement;
  expect(
    [...sessions.children].map((child) => child.getAttribute("data-testid") ?? child.className),
  ).toEqual(["bots", "rail-fold-head", "list"]);
  // Beside Live now the slot stays inside the scrolling list, not in the pinned box above it.
  const withLive = render(
    <LeftRail live={<div>live</div>} bots={<section data-testid="bots2">bots</section>}>
      <div>list</div>
    </LeftRail>,
  );
  const live = withLive.container.querySelector(".rail-live") as HTMLElement;
  expect(live.querySelector('[data-testid="bots2"]')).toBeNull();
  expect(withLive.container.querySelector('.rail-sessions > [data-testid="bots2"]')).not.toBeNull();
});

test("the Chats heading is drawn only with a Bots slot and a fold, as a labelled toggle that is not a day label", () => {
  const onToggle = vi.fn();
  const first = render(
    <LeftRail chatsFold={{ open: true, onToggle }}>
      <div>list</div>
    </LeftRail>,
  );
  expect(first.container.querySelector(".rail-fold-head")).toBeNull();
  first.unmount();
  const second = render(
    <LeftRail bots={<div>bots</div>}>
      <div>list</div>
    </LeftRail>,
  );
  expect(second.container.querySelector(".rail-fold-head")).toBeNull();
  second.unmount();
  const { container } = render(
    <LeftRail bots={<div>bots</div>} chatsFold={{ open: true, onToggle }}>
      <div>list</div>
    </LeftRail>,
  );
  const button = screen.getByRole("button", { name: "Chats" });
  expect(button.classList.contains("rail-fold")).toBe(true);
  expect(button.getAttribute("type")).toBe("button");
  expect(button.getAttribute("aria-expanded")).toBe("true");
  expect(button.parentElement?.className).toBe("rail-fold-head");
  // The frozen rail test counts `.lbl` inside the list as day labels only.
  expect(container.querySelector(".rail-sessions .lbl")).toBeNull();
});

test("the Chats heading holds a 12 px chevron, then its text in a label span", () => {
  render(
    <LeftRail bots={<div>bots</div>} chatsFold={{ open: true, onToggle: vi.fn() }}>
      <div>list</div>
    </LeftRail>,
  );
  const button = screen.getByRole("button", { name: "Chats" });
  expect([...button.children].map((child) => child.tagName.toLowerCase())).toEqual(["svg", "span"]);
  expect(button.querySelector('svg[data-icon="chevron"]')?.getAttribute("width")).toBe("12");
  const label = button.querySelector("span.rail-fold-label");
  expect(label?.textContent).toBe("Chats");
  expect(label?.classList.contains("lbl")).toBe(false);
  expect(ruleIn(css, '.rail-fold[aria-expanded="true"] .ico')).toMatch(/rotate\(90deg\)/);
  const labelRule = ruleIn(css, ".rail-fold-label");
  expect(labelRule).toMatch(/font-family:\s*var\(--font-mono\)/);
  expect(labelRule).toMatch(/font-size:\s*12px/);
  expect(labelRule).toMatch(/font-weight:\s*400/);
  expect(labelRule).toMatch(/letter-spacing:\s*0;/);
  expect(labelRule).not.toMatch(/text-transform/);
});

test("the Chats fold hides the children, keeps the Bots slot, and reports each click", () => {
  const onToggle = vi.fn();
  const { rerender } = render(
    <LeftRail bots={<div>bots</div>} chatsFold={{ open: false, onToggle }}>
      <div>list</div>
    </LeftRail>,
  );
  expect(screen.queryByText("list")).toBeNull();
  expect(screen.getByText("bots")).toBeTruthy();
  const button = screen.getByRole("button", { name: "Chats" });
  expect(button.getAttribute("aria-expanded")).toBe("false");
  fireEvent.click(button);
  expect(onToggle).toHaveBeenCalledTimes(1);
  rerender(
    <LeftRail bots={<div>bots</div>} chatsFold={{ open: true, onToggle }}>
      <div>list</div>
    </LeftRail>,
  );
  expect(screen.getByText("list")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Chats" }).getAttribute("aria-expanded")).toBe("true");
});

test("without a Bots slot the session list is exactly today's: only the children", () => {
  const { container } = render(
    <LeftRail chatsFold={{ open: false, onToggle: vi.fn() }}>
      <div data-testid="list">list</div>
    </LeftRail>,
  );
  const sessions = container.querySelector(".rail-sessions") as HTMLElement;
  expect(sessions.innerHTML).toBe('<div data-testid="list">list</div>');
});

test("the fold heading is a plain dim text button with a visible focus ring, also under forced colours (jsdom applies no CSS)", () => {
  expect(ruleIn(css, ".rail-fold")).toMatch(/color:\s*var\(--t3\)/);
  expect(ruleIn(css, ".rail-fold")).toMatch(/text-align:\s*left/);
  expect(ruleIn(css, ".rail-fold:focus-visible")).toMatch(/outline:\s*2px solid var\(--or\)/);
  expect(
    ruleIn(narrowBlock(css, "@media (forced-colors: active)"), ".rail-fold:focus-visible"),
  ).toMatch(/outline:\s*2px solid Highlight/);
  // The class `lbl` belongs to the day labels alone.
  const selectors = [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{/g)].map(
    (match) => match[1] ?? "",
  );
  expect(
    selectors.filter((selector) => /\.rail-fold/.test(selector) && /\.lbl\b/.test(selector)),
  ).toEqual([]);
});
