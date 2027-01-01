// @vitest-environment node
/** Whether the other agent's plan reading says it is at its own limit, and until when. */
import { expect, test } from "vitest";
import type { PlanLimitReading } from "../clients/app/accountApi";
import { limitedUntil } from "./agentLimit";

const NOW = 1_800_000_000_000;
const later = NOW / 1000 + 600;
const earlier = NOW / 1000 - 600;
const window = (used_percent: number, resets_at: number | null) => ({
  utilization: used_percent / 100,
  resets_at,
});
const codex = (
  five: ReturnType<typeof window> | null,
  week: ReturnType<typeof window> | null = null,
) =>
  limitedUntil(
    {
      observed_at: null,
      status: null,
      limiting: null,
      utilization: null,
      resets_at: null,
      windows: [
        ...(five ? [{ id: "five_hour", ...five }] : []),
        ...(week ? [{ id: "seven_day", ...week }] : []),
      ],
    },
    NOW,
  );
const claude = (
  status: PlanLimitReading["status"],
  resets_at: number | null,
  limiting: PlanLimitReading["limiting"] = null,
) =>
  limitedUntil(
    {
      observed_at: null,
      status,
      limiting,
      utilization: null,
      resets_at,
      windows: [],
    },
    NOW,
  );

test("a Codex window that is full now is a limit until its reset", () => {
  expect(codex(window(100, later))).toBe(later);
});

test("a Codex window that is full with no known reset is a limit", () => {
  expect(codex(window(100, null))).toBe(0);
});

test("a Codex window whose reset has passed or that has room is not a limit", () => {
  expect(codex(window(100, earlier))).toBeNull();
  expect(codex(window(99, later))).toBeNull();
});

test("with two full Codex windows the later reset counts", () => {
  expect(codex(window(100, later), window(100, later + 100))).toBe(later + 100);
  expect(codex(window(100, later + 100), window(100, later))).toBe(later + 100);
  expect(codex(window(100, later), window(100, null))).toBe(0);
  expect(codex(window(100, earlier), window(100, later))).toBe(later);
});

test("an empty Codex reading is not a limit", () => {
  expect(codex(null)).toBeNull();
});

test("Claude Code is at its limit while a rejected reading has not reset", () => {
  expect(claude("rejected", later)).toBe(later);
  expect(claude("rejected", null)).toBe(0);
  expect(claude("rejected", earlier)).toBeNull();
});

test("a Claude Code warning or an empty reading is not a limit", () => {
  expect(claude("allowed_warning", later)).toBeNull();
  expect(limitedUntil(null, NOW)).toBeNull();
});

test("a limit of one model is not Claude Code's limit", () => {
  expect(claude("rejected", later, "seven_day_opus")).toBeNull();
  expect(claude("rejected", null, "seven_day_sonnet")).toBeNull();
  expect(claude("rejected", later, "seven_day")).toBe(later);
});
