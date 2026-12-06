/** Bot Home's usage line: the account's plan use, this Bot's tokens today and its next run, as
 * pure data (the clock comes in as `nowMs`). */
import type { PlanLimitReading } from "../../clients/conversations/limitsApi";
import type { UsageSummary } from "../../clients/messaging/botUsageApi";
import { t, tf } from "../../i18n/t";
import { whenLabel } from "../../state/routines";
import { compactCount } from "../Bots/usage/usageFormat";
import { formatT, pct, planWindows } from "../StatusBar/PlanLimitMeter";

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

/** The plan part: the five-hour window's use, or the pause while the plan refuses. The reading is
 * the account's, so its title says whose limit it is. */
function planPart(reading: PlanLimitReading | null | undefined, nowMs: number): Plan | null {
  if (!reading) return null;
  const five = planWindows(reading).five;
  const observed = reading.observed_at !== null ? Date.parse(reading.observed_at) : Number.NaN;
  const title = tf("bots.home.usage.planTitle", {
    time: formatT(Number.isNaN(observed) ? nowMs : observed, nowMs),
  });
  if (reading.status === "rejected") {
    // The reading's own reset belongs to the limiting window (a weekly refusal outlasts today's
    // five-hour reset); the five-hour reset is only the fallback.
    const resets = reading.resets_at ?? five?.resets_at ?? null;
    if (resets === null || resets * 1000 <= nowMs) return null;
    return {
      bar: null,
      text: tf("bots.home.usage.paused", { time: resetWord(resets * 1000, nowMs) }),
      title,
    };
  }
  if (five === null || five.resets_at === null || five.resets_at * 1000 <= nowMs) return null;
  if (five.utilization === null) return null;
  const percent = pct(five.utilization);
  return { bar: percent, text: tf("bots.home.usage.plan", { percent }), title };
}

/** Today's words for this Bot; null when unknown (its row may sit in the folded-away Bots). */
function todayPart(summary: UsageSummary | null, botId: string): string | null {
  if (summary === null) return null;
  const today = summary.dates[summary.dates.length - 1];
  if (today === undefined) return null;
  const row = summary.daily.find((r) => r.date === today && r.bot_id === botId);
  if (row === undefined) return summary.bots_omitted === 0 ? t("bots.home.usage.none") : null;
  return row.tokens > 0
    ? tf("bots.home.usage.today", { tokens: compactCount(row.tokens) })
    : t("bots.home.usage.none");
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
  summary: UsageSummary | null;
  summaryFailed: boolean;
  botId: string;
  nextRuns: readonly string[];
  nowMs: number;
}): UsageLine | null {
  const plan = planPart(i.reading, i.nowMs);
  const today = todayPart(i.summary, i.botId);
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

  const lead = plan?.text ?? today ?? (i.summaryFailed ? t("bots.home.usage.failed") : null);
  if (lead === null) {
    if (!hasNext) return null;
    return { bar: null, text: next("bots.home.usage.nextFirst"), title: null, sub: "" };
  }
  const rest: string[] = [];
  if (plan !== null && today !== null) rest.push(today);
  if (hasNext) rest.push(next("bots.home.usage.next"));
  return {
    bar: plan?.bar ?? null,
    text: lead,
    title: plan?.title ?? null,
    sub: rest.join(" · "),
  };
}
