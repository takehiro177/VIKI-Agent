import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import type { BotRow } from "../../clients/messaging/botsApi";
import { DEFAULT_IDENTITY, IdentityContext } from "../Avatar/identity";
import { BotChatBar } from "./BotChatBar";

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

function renderBar(props: { main: boolean; role?: string } = { main: true }) {
  return render(
    <IdentityContext.Provider value={identity}>
      <BotChatBar bot={bot} {...props} />
    </IdentityContext.Provider>,
  );
}

test("shows the main Bot name, kind and pinned revision", () => {
  const { container } = renderBar({ main: true });
  expect(screen.getByRole("navigation", { name: "Bot chat" })).toBeTruthy();
  expect(container.querySelector("strong")?.textContent).toBe("Main Bot");
  expect(screen.getByText("Main Bot chat", { exact: true })).toBeTruthy();
  expect(container.querySelector(".bot-chat-meta")?.textContent).toBe("Main Bot chat · r3");
});

test("shows the task-thread kind and pinned revision", () => {
  const { container } = renderBar({ main: false });
  expect(screen.getByText("Task thread", { exact: true })).toBeTruthy();
  expect(container.querySelector(".bot-chat-meta")?.textContent).toBe("Task thread · r3");
});

test("switches the task title and its PR together, keeping main chat clear", () => {
  const task = { title: "Repair <b>search</b>", pr: "PR #32" };
  const view = render(<BotChatBar bot={bot} main={false} task={task} />);
  expect(screen.getByText(task.title).querySelector("b")).toBeNull();
  expect(screen.getByText("PR #32")).toBeTruthy();
  view.rerender(<BotChatBar bot={bot} main={false} task={{ title: "Second task", pr: "" }} />);
  expect(screen.queryByText("PR #32")).toBeNull();
  expect(screen.queryByText(task.title)).toBeNull();
  expect(screen.getByText("Second task")).toBeTruthy();
  const embedded = { title: "Review PR #32 before merging", pr: "", inlinePr: "PR #32" };
  view.rerender(<BotChatBar bot={bot} main={false} task={embedded} />);
  expect(screen.getByText("PR #32").parentElement?.textContent).toContain(embedded.title);
  view.rerender(<BotChatBar bot={bot} main task={task} />);
  expect(screen.queryByText("PR #32")).toBeNull();
  expect(screen.queryByText(task.title)).toBeNull();
});

test("shows the seat role only when given", () => {
  const { container, rerender } = renderBar({ main: true, role: "Front door" });
  expect(container.querySelector(".bots-role")?.textContent).toBe("Front door");
  rerender(
    <IdentityContext.Provider value={identity}>
      <BotChatBar bot={bot} main />
    </IdentityContext.Provider>,
  );
  expect(container.querySelector(".bots-role")).toBeNull();
});

test("omits revision when identity is unresolved", () => {
  const { container } = render(
    <IdentityContext.Provider value={{ ...identity, unresolved: true }}>
      <BotChatBar bot={bot} main />
    </IdentityContext.Provider>,
  );
  expect(container.querySelector(".bot-chat-meta")?.textContent).toBe("Main Bot chat");
});

test("draws neither Chats & routines nor Memory: Bot Home has them", () => {
  renderBar({ main: true, role: "Front door" });
  expect(screen.queryByRole("button", { name: "Chats & routines" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Memory" })).toBeNull();
  expect(screen.queryAllByRole("button")).toHaveLength(0);
});
