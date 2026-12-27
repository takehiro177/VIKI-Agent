import { t } from "../i18n/t";

/** A compact age for the right rail's narrow rows: seconds, minutes, hours, then days. */
export function shortAge(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

/** How long ago the ISO time `since` was: "now" under a minute, null when it is not a time. */
export function howLong(since: string | undefined, nowMs: number): string | null {
  const ms = nowMs - Date.parse(since ?? "");
  if (Number.isNaN(ms)) return null;
  return ms < 60_000 ? t("live_now.now") : shortAge(ms);
}
