/** Bot settings' Claude account select: keyed by the Bot's own id (never its profile id), Default
 * removing the pick, and nothing shown until that Bot's row is read. */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { BotRow } from "../../clients/messaging/botsApi";
import type { AccountPicking } from "../Settings/claudeAccounts";
import { BotClaudeAccount } from "./BotClaudeAccount";

afterEach(cleanup);

const BOT = "00000000-0000-4000-8000-000000000001";
const PROFILE = "00000000-0000-4000-8000-000000000002";
const VAULT = "00000000-0000-4000-8000-000000000003";
const WORK = "11111111-1111-4111-8111-111111111111";
const STAMP = "2026-11-28T00:00:00.000Z";

const row: BotRow = {
  bot_id: BOT,
  profile_id: PROFILE,
  workspace_id: VAULT,
  chat_session_id: "00000000-0000-4000-8000-000000000006",
  state_revision: 1,
  created_at: STAMP,
  updated_at: STAMP,
  profile: null,
  workspace: null,
  chat: { profile_revision: null, started: false, archived: false },
  routine_ids: [],
  delivery: { enabled: false, available: false, reason: "off" },
  latest_delivery: null,
};

function picking(picks: Record<string, string> = {}) {
  const choose = vi.fn<AccountPicking["choose"]>(async () => {});
  const value: AccountPicking = {
    accounts: [{ id: WORK, label: "Work", folder_exists: true }],
    picks,
    disabled: false,
    choose,
  };
  return { value, choose };
}

test("writes the pick under the Bot's own id, and Default removes it", async () => {
  const { value, choose } = picking({ [`bot:${BOT}`]: WORK });
  render(<BotClaudeAccount bot={row} picking={value} />);
  const select = screen.getByRole("combobox", { name: "Claude account" }) as HTMLSelectElement;
  expect(select.value).toBe(WORK);
  expect(select.options[0]?.text).toBe("Default: the folder's choice");
  await act(async () => {
    fireEvent.change(select, { target: { value: "default" } });
  });
  expect(choose).toHaveBeenLastCalledWith(`bot:${BOT}`, "default");
  await act(async () => {
    fireEvent.change(select, { target: { value: WORK } });
  });
  expect(choose).toHaveBeenLastCalledWith(`bot:${BOT}`, WORK);
  expect(choose.mock.calls.every(([target]) => target !== `bot:${PROFILE}`)).toBe(true);
});

test("no extra account runs: only the Bot whose pick is gone keeps its select", () => {
  const { value } = picking();
  const gone = { ...value, accounts: [], picks: { [`bot:${BOT}`]: WORK } };
  const { container, rerender } = render(<BotClaudeAccount bot={row} picking={gone} />);
  expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe(WORK);
  rerender(<BotClaudeAccount bot={row} picking={{ ...gone, picks: { "bot:x": WORK } }} />);
  expect(container.textContent).toBe("");
});

test("no Bot for this profile and workspace: nothing to pick for", () => {
  const { value } = picking();
  const { container } = render(<BotClaudeAccount bot={undefined} picking={value} />);
  expect(container.textContent).toBe("");
});
