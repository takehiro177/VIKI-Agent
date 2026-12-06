import { describe, expect, it } from "vitest";
import type { PlanLimitReading } from "../../clients/conversations/limitsApi";
import type { UsageSummary } from "../../clients/messaging/botUsageApi";
import { t, tf } from "../../i18n/t";
import { whenLabel } from "../../state/routines";
import { formatT } from "../StatusBar/PlanLimitMeter";
import { usageLine } from "./botHomeUsage";

const NOW = new Date(2026, 11, 7, 10, 0, 0).getTime();
const at = (h: number, m = 0): number => new Date(2026, 11, 7, h, m, 0).getTime();
const stamp = (h: number, m = 0): string => new Date(2026, 11, 7, h, m, 0).toISOString();

function reading(over: Partial<PlanLimitReading> = {}): PlanLimitReading {
  return {
    observed_at: stamp(9, 30),
    status: "allowed",
    limiting: null,
    utilization: null,
    resets_at: null,
    windows: { five_hour: { utilization: 0.38, resets_at: at(14) / 1000 }, seven_day: null },
    ...over,
  };
}

function summary(rows: { bot_id: string | null; tokens: number }[], omitted = 0): UsageSummary {
  return {
    dates: ["2026-12-06", "2026-12-07"],
    daily: rows.map((r) => ({ date: "2026-12-07", calls: 1, ...r })),
    bots_omitted: omitted,
  } as unknown as UsageSummary;
}

const base = {
  reading: null,
  summary: null,
  summaryFailed: false,
  botId: "bot-1",
  nextRuns: [] as string[],
  nowMs: NOW,
};

describe("usageLine plan part", () => {
  it("shows an allowed reading as a bar and a percent, with the plan's title", () => {
    const line = usageLine({ ...base, reading: reading() });
    expect(line?.bar).toBe(38);
    expect(line?.text).toBe(tf("bots.home.usage.plan", { percent: 38 }));
    expect(line?.title).toBe(tf("bots.home.usage.planTitle", { time: formatT(at(9, 30), NOW) }));
  });

  it("shows a warning the same way", () => {
    expect(usageLine({ ...base, reading: reading({ status: "allowed_warning" }) })?.bar).toBe(38);
  });

  it("falls back to the limiting five-hour reading like the status bar", () => {
    const r = reading({
      limiting: "five_hour",
      utilization: 0.5,
      resets_at: at(13) / 1000,
      windows: { five_hour: null, seven_day: null },
    });
    expect(usageLine({ ...base, reading: r })?.bar).toBe(50);
  });

  it("says paused for a rejected reading with a future reset, with no bar", () => {
    const r = reading({
      status: "rejected",
      windows: { five_hour: { utilization: 1, resets_at: at(14) / 1000 }, seven_day: null },
    });
    const line = usageLine({ ...base, reading: r });
    expect(line?.bar).toBeNull();
    expect(line?.text).toBe(tf("bots.home.usage.paused", { time: formatT(at(14), NOW) }));
  });

  const day = (d: number, h: number): number => new Date(2026, 11, d, h, 0, 0).getTime() / 1000;

  it("pauses until the limiting weekly window's reset, not today's five-hour reset", () => {
    const r = reading({
      status: "rejected",
      limiting: "seven_day",
      utilization: 1,
      resets_at: day(11, 9),
      windows: { five_hour: { utilization: 0.2, resets_at: at(14) / 1000 }, seven_day: null },
    });
    const line = usageLine({ ...base, reading: r });
    expect(line?.bar).toBeNull();
    expect(line?.text).toBe(tf("bots.home.usage.paused", { time: "Fri 09:00" }));
  });

  it("pauses on a weekly rejection even with no five-hour window", () => {
    const r = reading({
      status: "rejected",
      limiting: "seven_day",
      utilization: 1,
      resets_at: day(11, 9),
      windows: { five_hour: null, seven_day: null },
    });
    const line = usageLine({ ...base, reading: r });
    expect(line?.bar).toBeNull();
    expect(line?.text).toBe(tf("bots.home.usage.paused", { time: "Fri 09:00" }));
    expect(line?.title).not.toBeNull();
  });

  it("names the day of a reset that is tomorrow, though it is under 24 hours away", () => {
    const r = reading({
      status: "rejected",
      limiting: "seven_day",
      utilization: 1,
      resets_at: day(8, 8),
      windows: { five_hour: null, seven_day: null },
    });
    expect(usageLine({ ...base, reading: r })?.text).toBe(
      tf("bots.home.usage.paused", { time: "Tue 08:00" }),
    );
  });

  it("says no pause words when the top-level reset is past and no window follows", () => {
    const r = reading({
      status: "rejected",
      limiting: "seven_day",
      utilization: 1,
      resets_at: at(8) / 1000,
      windows: { five_hour: null, seven_day: null },
    });
    expect(usageLine({ ...base, reading: r })).toBeNull();
  });

  it("leaves out the plan part when the reset is in the past", () => {
    const r = reading({
      status: "rejected",
      windows: { five_hour: { utilization: 1, resets_at: at(8) / 1000 }, seven_day: null },
    });
    expect(usageLine({ ...base, reading: r })).toBeNull();
  });

  it("leaves out the plan part without a five-hour window", () => {
    const r = reading({ windows: { five_hour: null, seven_day: null } });
    expect(usageLine({ ...base, reading: r })).toBeNull();
  });
});

describe("usageLine today part", () => {
  it("counts tokens from this Bot's row of the last date", () => {
    const s = summary([
      { bot_id: "bot-2", tokens: 5 },
      { bot_id: "bot-1", tokens: 1_200_000 },
    ]);
    const line = usageLine({ ...base, summary: s });
    expect(line).toEqual({ bar: null, text: "1.2M tokens today", title: null, sub: "" });
  });

  it("ignores rows of other dates", () => {
    const s = summary([]);
    s.daily.push({ date: "2026-12-06", bot_id: "bot-1", tokens: 9, calls: 1 });
    expect(usageLine({ ...base, summary: s })?.text).toBe(t("bots.home.usage.none"));
  });

  it("says no use for 0 tokens", () => {
    const line = usageLine({ ...base, summary: summary([{ bot_id: "bot-1", tokens: 0 }], 3) });
    expect(line?.text).toBe(t("bots.home.usage.none"));
  });

  it("says no use for an absent row when no Bot was folded away", () => {
    expect(usageLine({ ...base, summary: summary([]) })?.text).toBe(t("bots.home.usage.none"));
  });

  it("says nothing for an absent row while Bots were folded away", () => {
    expect(usageLine({ ...base, summary: summary([], 2) })).toBeNull();
  });

  it("says it could not read when nothing else leads", () => {
    expect(usageLine({ ...base, summaryFailed: true })?.text).toBe(t("bots.home.usage.failed"));
  });

  it("does not show the failure after the plan or today", () => {
    const line = usageLine({ ...base, reading: reading(), summaryFailed: true });
    expect(line?.sub).toBe("");
    const today = usageLine({ ...base, summary: summary([{ bot_id: "bot-1", tokens: 3 }]) });
    expect(today?.text).toBe("3 tokens today");
  });
});

describe("usageLine next run and order", () => {
  it("takes the earliest next run", () => {
    const line = usageLine({ ...base, nextRuns: [stamp(15), stamp(11, 30), stamp(12)] });
    expect(line?.text).toBe(tf("bots.home.usage.nextFirst", { time: "11:30" }));
    expect(line?.sub).toBe("");
  });

  it("returns null for no next run and nothing else", () => {
    expect(usageLine({ ...base })).toBeNull();
  });

  it("puts today then next run in the sub-line after the plan", () => {
    const line = usageLine({
      ...base,
      reading: reading(),
      summary: summary([{ bot_id: "bot-1", tokens: 2000 }]),
      nextRuns: [stamp(11)],
    });
    expect(line?.sub).toBe(`2K tokens today · ${tf("bots.home.usage.next", { time: "11:00" })}`);
  });

  it("puts next run in the sub-line after today", () => {
    const line = usageLine({
      ...base,
      summary: summary([]),
      nextRuns: [stamp(11)],
    });
    expect(line?.text).toBe(t("bots.home.usage.none"));
    expect(line?.sub).toBe(tf("bots.home.usage.next", { time: "11:00" }));
  });

  it("lowercases a day word after another part and keeps it when the next run leads", () => {
    const tomorrow = new Date(2026, 11, 8, 9, 0, 0).toISOString();
    const later = new Date(2026, 11, 11, 9, 0, 0).toISOString();
    const after = usageLine({ ...base, summary: summary([]), nextRuns: [tomorrow] });
    expect(after?.sub).toBe("next run tomorrow 09:00");
    const lead = usageLine({ ...base, nextRuns: [tomorrow] });
    expect(lead?.text).toBe("Next run Tomorrow 09:00");
    // A date or weekday keeps its own capital: only Today and Tomorrow are lowercased.
    const far = usageLine({ ...base, summary: summary([]), nextRuns: [later] });
    expect(far?.sub).toBe(`next run ${whenLabel(later, NOW)}`);
    expect(far?.sub).not.toMatch(/^next run [a-z]/);
  });

  it("puts next run after the failure line", () => {
    const line = usageLine({ ...base, summaryFailed: true, nextRuns: [stamp(11)] });
    expect(line?.text).toBe(t("bots.home.usage.failed"));
    expect(line?.sub).toBe(tf("bots.home.usage.next", { time: "11:00" }));
  });
});
