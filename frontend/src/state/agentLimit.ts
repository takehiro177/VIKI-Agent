/** Whether an agent's last plan reading says it is at its usage limit. Answers the reset time
 * in seconds, 0 when the limit has no known reset, and null when there is no limit. */
import type { PlanLimitReading } from "../clients/app/accountApi";

const ahead = (resets_at: number | null, nowMs: number) =>
  resets_at === null || resets_at * 1000 > nowMs;

export function limitedUntil(reading: PlanLimitReading | null, nowMs: number): number | null {
  if (reading?.status === null) {
    let until: number | null = null;
    for (const window of [reading.windows.five_hour, reading.windows.seven_day]) {
      if (window && (window.utilization ?? 0) >= 1 && ahead(window.resets_at, nowMs)) {
        if (window.resets_at === null) return 0;
        until = Math.max(until ?? 0, window.resets_at);
      }
    }
    return until;
  }
  if (reading?.status !== "rejected" || !ahead(reading.resets_at, nowMs)) return null;
  // A limit of one model leaves the others running.
  if (reading.limiting === "seven_day_opus" || reading.limiting === "seven_day_sonnet") return null;
  return reading.resets_at ?? 0;
}
