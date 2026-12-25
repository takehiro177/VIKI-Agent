/** Whether an agent's last plan reading says it is at its usage limit. Answers the reset time
 * in seconds, 0 when the limit has no known reset, and null when there is no limit. */
import type { CodexLimits } from "../clients/app/codexProviderApi";
import type { PlanLimitReading } from "../clients/conversations/limitsApi";

const ahead = (resets_at: number | null, nowMs: number) =>
  resets_at === null || resets_at * 1000 > nowMs;

export function codexLimitedUntil(reading: CodexLimits, nowMs: number): number | null {
  const spent = [reading.five_hour_limit, reading.weekly_limit].flatMap((window) =>
    window && window.used_percent >= 100 && ahead(window.resets_at, nowMs)
      ? [window.resets_at]
      : [],
  );
  if (!spent.length) return null;
  return spent.includes(null) ? 0 : Math.max(...(spent as number[]));
}

export function claudeLimitedUntil(reading: PlanLimitReading | null, nowMs: number): number | null {
  if (reading?.status !== "rejected" || !ahead(reading.resets_at, nowMs)) return null;
  // A limit of one model leaves the others running.
  if (reading.limiting === "seven_day_opus" || reading.limiting === "seven_day_sonnet") return null;
  return reading.resets_at ?? 0;
}
