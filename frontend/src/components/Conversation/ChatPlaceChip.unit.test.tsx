/**
 * ChatPlaceChip: the chat header's place chip — a worktree (project › name · stage, with a menu),
 * a main checkout, a vault chat's shared projects (menu with Manage in Projects), a Bot worktree,
 * and nothing. Opens the real Radix dropdown at most twice in this file: many opens in one jsdom
 * document can flood vitest's worker RPC.
 */
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { type ChatPlace, ChatPlaceChip } from "./ChatPlaceChip";

afterEach(cleanup);

function worktree(over: Partial<Extract<ChatPlace, { kind: "worktree" }>> = {}): ChatPlace {
  return {
    kind: "worktree",
    project: "viki-agent",
    name: "fix-login",
    stage: "needs_you",
    branch: "viki/fix-login",
    base: "main",
    path: "C:/code/viki-agent-wt/fix-login",
    onShow: vi.fn(),
    onOpenTerminal: vi.fn(),
    ...over,
  };
}

test("no place: renders nothing", () => {
  const { container } = render(<ChatPlaceChip place={null} />);
  expect(container.firstChild).toBeNull();
});

test("a vault chat with no shared project renders nothing", () => {
  const { container } = render(
    <ChatPlaceChip place={{ kind: "vault", count: 0, onManage: vi.fn() }} />,
  );
  expect(container.firstChild).toBeNull();
});

test("a worktree chat reads project › name with its stage word and mark", () => {
  render(<ChatPlaceChip place={worktree()} />);
  const trigger = screen.getByRole("button");
  expect(trigger.textContent).toContain("viki-agent › fix-login");
  expect(within(trigger).getByText("Needs you")).toBeTruthy();
  expect(trigger.querySelector('[data-stage="needs_you"]')).not.toBeNull();
});

test("the worktree menu shows branch from base and the path, and its two actions run", () => {
  const onShow = vi.fn();
  const onOpenTerminal = vi.fn();
  render(<ChatPlaceChip place={worktree({ onShow, onOpenTerminal })} />);
  fireEvent.click(screen.getByRole("button"));
  const menu = screen.getByRole("menu");
  expect(within(menu).getByText("viki/fix-login from main")).toBeTruthy();
  expect(within(menu).getByText("C:/code/viki-agent-wt/fix-login")).toBeTruthy();
  expect(within(menu).getByRole("menuitem", { name: "Show worktree" })).toBeTruthy();
  fireEvent.click(within(menu).getByRole("menuitem", { name: "Open terminal here" }));
  expect(onOpenTerminal).toHaveBeenCalledTimes(1);
  expect(onShow).not.toHaveBeenCalled();
});

test("a main checkout chat reads project · main checkout, as plain text", () => {
  render(<ChatPlaceChip place={{ kind: "main", project: "viki-agent" }} />);
  expect(screen.getByText("viki-agent · main checkout")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});

test("a Bot chat reads project · Bot worktree, as plain text", () => {
  render(<ChatPlaceChip place={{ kind: "bot", project: "viki-agent" }} />);
  expect(screen.getByText("viki-agent · Bot worktree")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});

test("a vault chat with shared projects reads the count, and Manage in Projects runs", () => {
  const onManage = vi.fn();
  render(<ChatPlaceChip place={{ kind: "vault", count: 2, onManage }} />);
  const trigger = screen.getByRole("button", { name: "2 projects" });
  fireEvent.click(trigger);
  fireEvent.click(
    within(screen.getByRole("menu")).getByRole("menuitem", { name: "Manage in Projects" }),
  );
  expect(onManage).toHaveBeenCalledTimes(1);
});

test("every variant wears the place chip class; only the menu triggers wear the trigger class", () => {
  const classes = (place: ChatPlace): string => {
    const { container, unmount } = render(<ChatPlaceChip place={place} />);
    const value = (container.firstElementChild as HTMLElement).className;
    unmount();
    return value;
  };
  expect(classes({ kind: "main", project: "p" })).toBe("chip chat-place-chip");
  expect(classes({ kind: "bot", project: "p" })).toBe("chip chat-place-chip");
  expect(classes(worktree())).toBe("chip chat-place-chip chat-place-trigger");
  expect(classes({ kind: "vault", count: 2, onManage: vi.fn() })).toBe(
    "chip chat-place-chip chat-place-trigger",
  );
});

test("one shared project reads singular, and hostile names stay text", () => {
  const { unmount } = render(
    <ChatPlaceChip place={{ kind: "vault", count: 1, onManage: vi.fn() }} />,
  );
  expect(screen.getByRole("button", { name: "1 project" })).toBeTruthy();
  unmount();
  const { container } = render(<ChatPlaceChip place={{ kind: "bot", project: "<b>app</b>" }} />);
  expect(screen.getByText("<b>app</b> · Bot worktree")).toBeTruthy();
  expect(container.querySelector("b")).toBeNull();
});
