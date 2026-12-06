/** BotHomeUsage: the usage line in a Bot's Home. It reads only while shown, and the usage summary
 * at most once a minute. */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { LimitsApi, PlanLimitReading } from "../../clients/conversations/limitsApi";
import type { BotUsageApi, UsageSummary } from "../../clients/messaging/botUsageApi";
import { t, tf } from "../../i18n/t";
import { BotHomeUsage, type BotHomeUsageProps } from "./BotHomeUsageLine";

afterEach(cleanup);

const NOW = new Date(2026, 11, 7, 10, 0, 0).getTime();
const at = (h: number): number => new Date(2026, 11, 7, h, 0, 0).getTime();

function reading(over: Partial<PlanLimitReading> = {}): PlanLimitReading {
  return {
    observed_at: new Date(2026, 11, 7, 9, 30, 0).toISOString(),
    status: "allowed",
    limiting: null,
    utilization: null,
    resets_at: null,
    windows: { five_hour: { utilization: 0.38, resets_at: at(14) / 1000 }, seven_day: null },
    ...over,
  };
}

function summary(tokens: number): UsageSummary {
  return {
    dates: ["2026-12-06", "2026-12-07"],
    daily: [{ date: "2026-12-07", bot_id: "bot-1", calls: 1, tokens }],
    bots_omitted: 0,
  } as unknown as UsageSummary;
}

function apis(over: { limits?: LimitsApi["get"]; usage?: BotUsageApi["summary"] } = {}) {
  const get = vi.fn(over.limits ?? (async () => reading()));
  const sum = vi.fn(over.usage ?? (async () => summary(1_200_000)));
  return {
    get,
    sum,
    limitsApi: { get } as LimitsApi,
    usageApi: { summary: sum } as unknown as BotUsageApi,
  };
}

function setup(a: ReturnType<typeof apis>, over: Partial<BotHomeUsageProps> = {}) {
  const clock = { ms: NOW };
  const props: BotHomeUsageProps = {
    botId: "bot-1",
    usageApi: a.usageApi,
    limitsApi: a.limitsApi,
    nextRuns: [],
    shown: true,
    cue: "c0",
    nowMs: NOW,
    now: () => clock.ms,
    ...over,
  };
  const view = render(<BotHomeUsage {...props} />);
  const rerender = (next: Partial<BotHomeUsageProps>) =>
    view.rerender(<BotHomeUsage {...props} {...next} />);
  return { ...view, rerender, clock };
}

const flush = () => act(async () => {});

test("draws the plan bar, the text with its title and the sub-line", async () => {
  const a = apis();
  const { container } = setup(a);
  await flush();
  const section = container.querySelector("section.bot-home-usage");
  expect(section?.getAttribute("aria-label")).toBe("Usage");
  expect(section?.querySelector(".lbl")?.textContent).toBe(t("bots.home.usage.label"));
  const bar = section?.querySelector<HTMLElement>("span.bot-home-usage-bar");
  expect(bar?.getAttribute("aria-hidden")).toBe("true");
  expect(bar?.firstElementChild?.getAttribute("style")).toContain("width: 38%");
  const text = section?.querySelector(".bot-home-usage-text");
  expect(text?.textContent).toBe(tf("bots.home.usage.plan", { percent: 38 }));
  expect(text?.getAttribute("title")).toContain("shared by every chat");
  expect(section?.querySelector(".bot-home-usage-sub")?.textContent).toBe(
    tf("bots.home.usage.today", { tokens: "1.2M" }),
  );
});

test("draws no bar when the plan refuses", async () => {
  const a = apis({ limits: async () => reading({ status: "rejected" }) });
  const { container } = setup(a);
  await flush();
  expect(container.querySelector(".bot-home-usage-bar")).toBeNull();
  expect(container.querySelector(".bot-home-usage-text")?.textContent).toContain("Paused until");
});

test("draws nothing when there is nothing to say", async () => {
  const a = apis({
    limits: async () => null,
    usage: async () => ({ dates: [], daily: [], bots_omitted: 1 }) as unknown as UsageSummary,
  });
  const { container } = setup(a);
  await flush();
  expect(container.querySelector("section")).toBeNull();
});

test("reads nothing while not shown, and reads on turning shown", async () => {
  const a = apis();
  const { rerender, container } = setup(a, { shown: false });
  await flush();
  expect(a.get).not.toHaveBeenCalled();
  expect(a.sum).not.toHaveBeenCalled();
  expect(container.querySelector("section")).toBeNull();
  rerender({ shown: true });
  await flush();
  expect(a.get).toHaveBeenCalledTimes(1);
  expect(a.sum).toHaveBeenCalledTimes(1);
  expect(a.sum).toHaveBeenCalledWith(7, expect.any(AbortSignal));
});

test("a cue reads the limits again; the summary waits out its minute (Am-1)", async () => {
  const a = apis();
  const { rerender, clock } = setup(a);
  await flush();
  clock.ms += 30_000;
  rerender({ cue: "c1" });
  await flush();
  expect(a.get).toHaveBeenCalledTimes(2);
  expect(a.sum).toHaveBeenCalledTimes(1);
  clock.ms += 31_000; // 61 s after the settled read
  rerender({ cue: "c2" });
  await flush();
  expect(a.sum).toHaveBeenCalledTimes(2);
});

test("a remount reuses the summary for a minute, across Bot Homes (Am-1)", async () => {
  const a = apis();
  const first = setup(a);
  await flush();
  expect(a.sum).toHaveBeenCalledTimes(1);
  first.unmount();
  // Home to Work to Home, another chat, another Bot's chat: each mounts a new component.
  const second = setup(a, { botId: "bot-2", now: () => first.clock.ms + 30_000 });
  await flush();
  expect(a.sum).toHaveBeenCalledTimes(1);
  // The summary has rows for bot-1 only: bot-2 reads "No use today" from the shared summary.
  expect(second.container.querySelector(".bot-home-usage-sub")?.textContent).toBe(
    t("bots.home.usage.none"),
  );
  second.unmount();
  setup(a, { now: () => first.clock.ms + 61_000 });
  await flush();
  expect(a.sum).toHaveBeenCalledTimes(2);
});

test("a stale answer is ignored after a cue or an unmount", async () => {
  const waiting: Array<(r: PlanLimitReading | null) => void> = [];
  const a = apis({ limits: () => new Promise((res) => waiting.push(res)) });
  const { rerender, container, unmount } = setup(a);
  rerender({ cue: "c1" });
  await flush();
  expect(waiting.length).toBe(2);
  await act(async () => waiting[0]?.(reading({ status: "rejected" })));
  expect(container.querySelector(".bot-home-usage-text")?.textContent).not.toContain("Paused");
  unmount();
  await act(async () => waiting[1]?.(reading()));
  expect(container.querySelector("section")).toBeNull();
});

test("a failed limits read keeps the last reading", async () => {
  let n = 0;
  const a = apis({
    limits: async () => {
      if (n++ === 0) return reading();
      throw new Error("down");
    },
  });
  const { rerender, container } = setup(a);
  await flush();
  rerender({ cue: "c1" });
  await flush();
  expect(container.querySelector(".bot-home-usage-text")?.textContent).toBe(
    tf("bots.home.usage.plan", { percent: 38 }),
  );
});

test("a failed summary read says so when the plan has nothing", async () => {
  const a = apis({
    limits: async () => null,
    usage: async () => {
      throw new Error("down");
    },
  });
  const { container } = setup(a);
  await flush();
  expect(container.querySelector(".bot-home-usage-text")?.textContent).toBe(
    t("bots.home.usage.failed"),
  );
});
