import { stampLabel } from "../../state/routines";

function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

/** Local "HH:MM" for a stamp, after the date for a day other than today; "--:--" for none. */
export function localClock(stamp: string | null): string {
  const at = new Date(stamp ?? "");
  if (stamp === null || Number.isNaN(at.getTime())) return "--:--";
  if (at.toDateString() !== new Date().toDateString()) return stampLabel(stamp);
  return `${pad2(at.getHours())}:${pad2(at.getMinutes())}`;
}
