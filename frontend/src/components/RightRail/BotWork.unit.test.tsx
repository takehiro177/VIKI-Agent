import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { BotRow } from "../../clients/messaging/botsApi";
import type { BotUsageApi, WorkUsage } from "../../clients/messaging/botUsageApi";
import type { TeamThread } from "../../state/botThreads";
import { BotWork } from "./BotWork";

afterEach(cleanup);

const report: WorkUsage = {
  workspace_id: "vault",
  dates: Array.from({ length: 7 }, (_, index) => `2026-01-0${index + 1}`),
  sessions: [
    { session_id: "task", bot_id: "writer", days: [2, 0, 0, 0, 0, 0, 5] },
    { session_id: "main", bot_id: "writer", days: [1, 0, 0, 0, 0, 0, 12] },
    { session_id: "peer", bot_id: "guest", days: [0, 0, 0, 0, 0, 0, 35] },
  ],
  omitted: 0,
};

function bot(id: string, session: string, workspace = "vault"): BotRow {
  return {
    bot_id: id,
    workspace_id: workspace,
    chat_session_id: "main",
    profile: { identity: { name: id } },
    card_runs: [
      {
        session_id: session,
        ref: "kanban/launch.md",
        kind: "task",
        state: "live",
        started_at: "2026-01-07T00:00:00.000Z",
      },
    ],
  } as unknown as BotRow;
}

function setup(thread: TeamThread | null = null, data = report) {
  const work = vi.fn(async (_signal?: AbortSignal) => data);
  const openChat = vi.fn();
  const writer = bot("writer", "task");
  const view = render(
    <BotWork
      workspaceId="vault"
      bot={thread ? null : writer}
      bots={[writer, bot("guest", "peer"), bot("outside", "other", "another")]}
      thread={thread}
      sessionId="task"
      status="Working"
      titleOf={() => "Plan a launch"}
      worktrees={new Map()}
      projects={null}
      usage={{ work } as unknown as BotUsageApi}
      cue="a"
      changes={0}
      openChat={openChat}
      openWorktree={vi.fn()}
    />,
  );
  return { work, openChat, ...view };
}

test("a single Bot shows specific tasks, matching history, and only that Bot's totals", async () => {
  const { openChat, unmount, work } = setup();
  expect(await screen.findByText("7 tokens")).toBeTruthy();
  expect(screen.getByText("13 tokens")).toBeTruthy();
  expect(screen.getByText("20")).toBeTruthy();
  expect(screen.getByText("17", { selector: "strong" })).toBeTruthy();
  expect(screen.getByText("guest · Task")).toBeTruthy();
  expect(screen.queryByText(/outside/)).toBeNull();
  expect(screen.queryByText("35 tokens")).toBeNull();
  fireEvent.click(screen.getByText("kanban/launch.md"));
  expect(openChat).toHaveBeenCalledWith("task");
  unmount();
  expect(work.mock.calls[0]?.[0]?.aborted).toBe(true);
});

test("thread usage is limited to its member sessions, excluding other work by that Bot", async () => {
  setup({
    title: "Launch",
    members: [{ key: "writer", name: "Writer", botId: "writer", enabled: true, sessionId: "task" }],
    messages: [
      {
        id: "start",
        memberKey: null,
        text: "Build the launch calendar",
        at: "2026-01-07T00:00:00.000Z",
      },
    ],
  } as unknown as TeamThread);
  expect(await screen.findByText("7 tokens")).toBeTruthy();
  expect(screen.getByText("# Launch")).toBeTruthy();
  expect(screen.getByText("Build the launch calendar")).toBeTruthy();
  expect(screen.queryByText("13 tokens")).toBeNull();
  expect(screen.queryByText("35 tokens")).toBeNull();
});

test("a long handoff is cut with a sign that it goes on", async () => {
  setup({
    title: "Launch",
    members: [],
    messages: [
      { id: "long", memberKey: null, text: "x".repeat(200), at: "2026-01-07T00:00:00.000Z" },
    ],
  } as unknown as TeamThread);
  expect(await screen.findByText(/^x+…$/)).toBeTruthy();
});

test("another vault's report is never displayed", async () => {
  setup(null, { ...report, workspace_id: "old" });
  expect(await screen.findByRole("status")).toBeTruthy();
  expect(screen.queryByText("7 tokens")).toBeNull();
});
