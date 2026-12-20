import { act, cleanup, fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { BotRow } from "../../clients/messaging/botsApi";
import { BOT, prepared, railBots, SECOND, SESSION, settled, setup } from "../messaging/botsHarness";

beforeEach(() => {
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

async function openBot(name: string) {
  await act(async () => {
    fireEvent.click(railBots().getByRole("button", { name: `Open ${name}` }));
  });
  await settled();
}

test("choosing a second Bot cancels the first request and repeated clicks share the pending one", async () => {
  const app = setup();
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  app.bots.chat.mockImplementation(async (bot: BotRow) => {
    await (bot.bot_id === BOT ? first : second).promise;
    return {
      bot_id: bot.bot_id,
      state_revision: 1,
      preview: { ...prepared, session_id: bot.chat_session_id },
    };
  });
  await settled();
  await openBot("Planner");
  await openBot("Planner");
  expect(app.bots.chat).toHaveBeenCalledTimes(1);
  await openBot("Researcher");
  expect(app.bots.chat).toHaveBeenCalledTimes(2);
  expect(app.bots.chat.mock.calls[0]?.[1].aborted).toBe(true);

  await act(async () => first.resolve());
  await openBot("Researcher");
  expect(app.bots.chat).toHaveBeenCalledTimes(2);
  expect(app.bots.chat.mock.calls[1]?.[1].aborted).toBe(false);
  await act(async () => second.resolve());
  await settled();
  expect(sessionStorage.getItem("viki.selected")).toBe(SECOND);
  expect(app.socket.sent).not.toContainEqual(
    expect.objectContaining({ type: "session.open", session_id: SESSION }),
  );
});
