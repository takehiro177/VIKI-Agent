/** BotHomeUsage: the usage line in a Bot's Home. It reads the plan's limits only while shown, and
 * takes no usage client: today's use lives on Bots > Usage. */
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { AccountApi, PlanLimitReading } from "../../clients/app/accountApi";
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
    windows: { five_hour: null, seven_day: { utilization: 0.38, resets_at: at(14) / 1000 } },
    ...over,
  };
}

function apis(over: { limits?: AccountApi["limits"] } = {}) {
  const get = vi.fn(over.limits ?? (async () => reading()));
  return { get, accountApi: { limits: get, startLogin: async () => {} } satisfies AccountApi };
}

function setup(a: ReturnType<typeof apis>, over: Partial<BotHomeUsageProps> = {}) {
  const props: BotHomeUsageProps = {
    accountApi: a.accountApi,
    botId: "bot-1",
    nextRuns: [],
    shown: true,
    cue: "c0",
    nowMs: NOW,
    ...over,
  };
  const view = render(<BotHomeUsage {...props} />);
  const rerender = (next: Partial<BotHomeUsageProps>) =>
    view.rerender(<BotHomeUsage {...props} {...next} />);
  return { ...view, rerender };
}

const flush = () => act(async () => {});

test("draws the plan bar, the text with its title and the next run", async () => {
  const a = apis();
  const { container } = setup(a, { nextRuns: [new Date(2026, 11, 7, 11, 0, 0).toISOString()] });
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
    tf("bots.home.usage.next", { time: "11:00" }),
  );
});

test("draws no bar when the plan refuses", async () => {
  const a = apis({ limits: async () => reading({ status: "rejected", limiting: "seven_day" }) });
  const { container } = setup(a);
  await flush();
  expect(container.querySelector(".bot-home-usage-bar")).toBeNull();
  expect(container.querySelector(".bot-home-usage-text")?.textContent).toContain("Paused until");
});

test("draws nothing when there is nothing to say", async () => {
  const a = apis({ limits: async () => null });
  const { container } = setup(a);
  await flush();
  expect(container.querySelector("section")).toBeNull();
});

test("reads nothing while not shown, and reads the limits on turning shown", async () => {
  const a = apis();
  const { rerender, container } = setup(a, { shown: false });
  await flush();
  expect(a.get).not.toHaveBeenCalled();
  expect(container.querySelector("section")).toBeNull();
  rerender({ shown: true });
  await flush();
  expect(a.get).toHaveBeenCalledTimes(1);
});

test("a cue reads the limits again", async () => {
  const a = apis();
  const { rerender } = setup(a);
  await flush();
  rerender({ cue: "c1" });
  await flush();
  expect(a.get).toHaveBeenCalledTimes(2);
});

test("a shown line has the plan part and no tokens without any usage client", async () => {
  // Today's use needs a full server capture under the store's write lock, which Bots > Usage asks
  // for when opened. BotHomeUsageProps has no usage client; the App-level test spies on App's own.
  const a = apis();
  const { container } = setup(a);
  await flush();
  expect(container.querySelector(".bot-home-usage-text")?.textContent).toBe(
    tf("bots.home.usage.plan", { percent: 38 }),
  );
  expect(container.textContent).not.toContain("tokens");
  expect(container.querySelector(".bot-home-usage-sub")).toBeNull();
});

test("a stale answer is ignored after a cue or an unmount", async () => {
  const waiting: Array<(r: PlanLimitReading | null) => void> = [];
  const a = apis({ limits: () => new Promise((res) => waiting.push(res)) });
  const { rerender, container, unmount } = setup(a);
  rerender({ cue: "c1" });
  await flush();
  expect(waiting.length).toBe(2);
  await act(async () => waiting[0]?.(reading({ status: "rejected" })));
  // The first read's answer is stale: nothing is known yet, so nothing is drawn.
  expect(container.querySelector("section")).toBeNull();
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

test("reads the limits of the Bot's own account", async () => {
  const a = apis();
  setup(a);
  await flush();
  expect(a.get).toHaveBeenCalledExactlyOnceWith(expect.any(AbortSignal), { botId: "bot-1" });
});
