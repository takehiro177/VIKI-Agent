/** Bot Home's usage line: the account's plan use and the next routine run, as pure data (the
 * clock comes in as `nowMs`). */
import type { PlanLimitReading } from "../../clients/conversations/limitsApi";
import { tf } from "../../i18n/t";
import { whenLabel } from "../../state/routines";
import { formatT, pct, weeklyPlanWindow } from "../StatusBar/PlanLimitMeter";

export interface UsageLine {
  bar: number | null;
  text: string;
  title: string | null;
  sub: string;
}

interface Plan {
  bar: number | null;
  text: string;
  title: string;
}

/** `formatT`'s time, with the weekday added for a reset that falls on another calendar day:
 * `formatT` names the day only past 24 hours, so a reset tomorrow morning would read as today's. */
function resetWord(ms: number, nowMs: number): string {
  const word = formatT(ms, nowMs);
  if (word.includes(" ") || new Date(ms).toDateString() === new Date(nowMs).toDateString()) {
    return word;
  }
  return `${new Date(ms).toLocaleDateString("en-US", { weekday: "short" })} ${word}`;
}

/** The plan part: weekly usage or the pause while the plan refuses. The reading is
 * the account's, so its title says whose limit it is. */
function planPart(reading: PlanLimitReading | null | undefined, nowMs: number): Plan | null {
  if (!reading) return null;
  const week = weeklyPlanWindow(reading);
  const observed = reading.observed_at !== null ? Date.parse(reading.observed_at) : Number.NaN;
  const title = tf("bots.home.usage.planTitle", {
    time: formatT(Number.isNaN(observed) ? nowMs : observed, nowMs),
  });
  if (reading.status === "rejected") {
    const resets =
      reading.resets_at ?? (reading.limiting === "seven_day" ? week?.resets_at : null) ?? null;
    if (resets === null || resets * 1000 <= nowMs) return null;
    return {
      bar: null,
      text: tf("bots.home.usage.paused", { time: resetWord(resets * 1000, nowMs) }),
      title,
    };
  }
  if (week === null || week.resets_at === null || week.resets_at * 1000 <= nowMs) return null;
  if (week.utilization === null) return null;
  const percent = pct(week.utilization);
  return { bar: percent, text: tf("bots.home.usage.plan", { percent }), title };
}

function earliest(stamps: readonly string[]): string | null {
  let best: string | null = null;
  let bestMs = Number.POSITIVE_INFINITY;
  for (const s of stamps) {
    const ms = Date.parse(s);
    if (!Number.isNaN(ms) && ms < bestMs) {
      best = s;
      bestMs = ms;
    }
  }
  return best;
}

export function usageLine(i: {
  reading: PlanLimitReading | null | undefined;
  nextRuns: readonly string[];
  nowMs: number;
}): UsageLine | null {
  const plan = planPart(i.reading, i.nowMs);
  const nextStamp = earliest(i.nextRuns);
  const nextTime = nextStamp === null ? "" : whenLabel(nextStamp, i.nowMs);
  const hasNext = nextTime !== "";
  // After another part the day word reads mid-sentence: "next run tomorrow 09:00". A date keeps
  // its own form, and the line's own start ("Next run Tomorrow 09:00") is left as it is.
  const next = (key: "bots.home.usage.next" | "bots.home.usage.nextFirst"): string =>
    tf(key, {
      time:
        key === "bots.home.usage.next"
          ? nextTime.replace(/^(Today|Tomorrow)/, (word) => word.toLowerCase())
          : nextTime,
    });

  if (plan === null) {
    if (!hasNext) return null;
    return { bar: null, text: next("bots.home.usage.nextFirst"), title: null, sub: "" };
  }
  return {
    bar: plan.bar,
    text: plan.text,
    title: plan.title,
    sub: hasNext ? next("bots.home.usage.next") : "",
  };
}
