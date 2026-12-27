/** `en-US`, medium date / short time (e.g. "Oct 9, 2026, 12:00 PM"); the raw string stands in for
 * a value `Date` cannot parse. */
export function localTime(iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : date.toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}
