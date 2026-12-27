import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { type BotRow, BotsApiError } from "../../clients/messaging/botsApi";
import { BotConversationHelp, BotDeliverySummary, botErrorText } from "./BotChatActivity";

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
    revision: 1,
    archived: false,
    identity: {
      name: "Planner",
      purpose: "Review tasks",
      avatar_asset_id: null,
      accent: "blue",
      shape: "circle",
    },
  },
  workspace: { name: "Main", policy: "ordinary", active: true },
  chat: { profile_revision: 1, started: true, archived: false },
  routine_ids: [],
  delivery: { enabled: false, available: false, reason: "not_connected" },
  latest_delivery: null,
};
describe("BotDeliverySummary", () => {
  it("renders no study-era wording for an old stored show_all delivery reason", () => {
    const receipt = {
      attempt_id: "a1",
      routine_id: "r1",
      session_id: "s-run",
      outcome: "succeeded",
      attention: "silent",
      reason: "show_all",
      state: "held",
      delivery_reason: "held",
      created_at: bot.created_at,
      updated_at: bot.updated_at,
    } as const;
    render(
      <BotDeliverySummary bot={{ ...bot, latest_delivery: receipt }} onOpenSession={vi.fn()} />,
    );
    expect(screen.getByRole("region", { name: "Latest routine result" }).textContent).not.toMatch(
      /study|\bb0\b/i,
    );
    expect(screen.getByText("Shown because VIKI was showing every routine result.")).toBeTruthy();
  });
});

it("tells a full conversation store from a full Bot list", () => {
  const full = new BotsApiError(429, "capacity");
  expect(botErrorText(full)).toBe("VIKI Agent can't store another conversation.");
  expect(botErrorText(full, "bots")).toContain("The Bot limit was reached.");
});

it("describes per-Bot memory in the conversation help", () => {
  render(<BotConversationHelp />);
  expect(screen.getByText(/each Bot has its own memory folder/)).toBeTruthy();
  expect(screen.queryByText(/provider memory behavior/)).toBeNull();
  expect(
    screen.getByText(/go to the agent each time.*Claude Code also gets the memory rule/),
  ).toBeTruthy();
});
