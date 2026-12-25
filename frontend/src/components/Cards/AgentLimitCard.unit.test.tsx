/** The stopped-reply card that reads the other agent's own limit. */
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { AgentLimitCard } from "./AgentLimitCard";

const NOW = new Date(2026, 8, 12, 20, 0).getTime();
const later = new Date(2026, 8, 12, 21, 0).getTime() / 1000;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW });
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

async function card(read: () => Promise<number | null>, blocked?: string) {
  const view = render(
    <AgentLimitCard
      data={{ status: "rejected", kind: "five_hour", resets_at: 0 }}
      agent="codex"
      other="claude"
      blocked={blocked}
      read={read}
      onContinue={() => {}}
    />,
  );
  await act(async () => {});
  return view;
}

const button = () => screen.getByRole("button", { name: "Continue with Claude Code" });
const reason = () =>
  document.getElementById(button().getAttribute("aria-describedby") ?? "")?.textContent;
const after = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));

test("the button is off until the other agent's limit resets, then on again", async () => {
  await card(async () => later);
  expect(button().getAttribute("aria-disabled")).toBe("true");
  expect(reason()).toBe("Claude Code is at its usage limit too, until 21:00.");
  await after(3_599_999);
  expect(button().getAttribute("aria-disabled")).toBe("true");
  await after(1);
  expect(button().getAttribute("aria-disabled")).toBeNull();
});

test("a limit with no known reset stays", async () => {
  await card(async () => 0);
  await after(2 ** 31);
  expect(reason()).toBe("Claude Code is at its usage limit too.");
});

test("a reading that fails leaves the button on", async () => {
  await card(() => Promise.reject(new Error("no reading")));
  expect(button().getAttribute("aria-disabled")).toBeNull();
});

test("the chat's own reason wins over the other agent's limit", async () => {
  await card(async () => later, "Sign in first.");
  expect(reason()).toBe("Sign in first.");
});

test("leaving the card drops its timer", async () => {
  const view = await card(async () => later);
  view.unmount();
  expect(vi.getTimerCount()).toBe(0);
});
