import { useEffect, useState } from "react";
import type {
  LimitsApi,
  PlanLimitReading,
  PlanWindow,
} from "../../clients/conversations/limitsApi";
import { agentLabel, type ChatAgent } from "../../state/chatAgents";
import { AgentIcon } from "../AgentMark/AgentMark";

export interface PlanLimitMeterProps {
  api: LimitsApi;
  refreshKey?: unknown;
  nowMs?: number;
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const DAY_MS = 24 * 60 * 60 * 1000;

function pad2(n: number): string {
  return n < 10 ? `0${n}` : `${n}`;
}

export function pct(u: number): number {
  return Math.min(100, Math.round(u * 100));
}

/** Local zero-padded HH:MM, or "Ddd HH:MM" when more than 24h from `nowMs`; also
 * words the Decision page's hold line (`DoRow`). */
export function formatT(ms: number, nowMs: number): string {
  const d = new Date(ms);
  const hhmm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return Math.abs(ms - nowMs) > DAY_MS ? `${DAYS[d.getDay()]} ${hhmm}` : hhmm;
}

/** The five-hour and weekly windows of a reading, each falling back to the reading's own
 * numbers when that window is the limiting one; Bot Home's usage line shares this choice. */
export function planWindows(reading: PlanLimitReading): {
  five: PlanWindow | null;
  week: PlanWindow | null;
} {
  const five: PlanWindow | null =
    reading.windows.five_hour ??
    (reading.limiting === "five_hour"
      ? { utilization: reading.utilization, resets_at: reading.resets_at }
      : null);
  const week: PlanWindow | null =
    reading.windows.seven_day ??
    (reading.limiting === "seven_day"
      ? { utilization: reading.utilization, resets_at: reading.resets_at }
      : null);
  return { five, week };
}

function resetTime(seconds: number | null | undefined): number | null {
  if (!seconds) return null;
  const ms = seconds * 1000;
  // Claude accepts safe-integer seconds beyond the representable Date range.
  return Number.isFinite(new Date(ms).getTime()) ? ms : null;
}

function UsageWindow({
  label,
  window: reading,
  nowMs,
}: {
  label: string;
  window: PlanWindow | null;
  nowMs: number;
}) {
  const reset = resetTime(reading?.resets_at);
  const expired = reset !== null && reset <= nowMs;
  const used = expired || reading?.utilization == null ? null : pct(reading.utilization);
  return (
    <span className="statusbar-window">
      {label}
      {used === null ? (
        <span title="Usage unavailable">
          <span aria-hidden="true">—</span>
          <span className="sr-only">Usage unavailable</span>
        </span>
      ) : (
        <>
          <span className="statusbar-track" aria-hidden="true">
            <span style={{ width: `${used}%` }} />
          </span>
          <span className="statusbar-used">{used}% used</span>
        </>
      )}
      {reset !== null && (
        <time
          dateTime={new Date(reset).toISOString()}
          title={new Date(reset).toLocaleString("en-US")}
        >
          {expired ? "reset at" : "resets"} {formatT(reset, nowMs)}
        </time>
      )}
    </span>
  );
}

/** Each provider reports these windows independently. Never infer one from the other. */
export function UsageWindows({
  agent,
  five,
  week,
  reading,
  nowMs = Date.now(),
}: {
  agent: ChatAgent;
  five?: PlanWindow | null;
  week: PlanWindow | null;
  reading?: PlanLimitReading;
  nowMs?: number;
}) {
  // Expire the previous percentage even when the window is idle and no new reply arrives.
  const [, refresh] = useState(0);
  const limiting =
    reading?.limiting === "five_hour" ? five : reading?.limiting === "seven_day" ? week : null;
  const statusReset = resetTime(reading?.resets_at ?? limiting?.resets_at);
  const nextReset = Math.min(
    ...[resetTime(five?.resets_at), resetTime(week?.resets_at), statusReset].filter(
      (reset): reset is number => reset !== null && reset > nowMs,
    ),
  );
  useEffect(() => {
    if (!Number.isFinite(nextReset)) return;
    const timer = window.setTimeout(
      () => refresh((n) => n + 1),
      Math.min(nextReset - nowMs, DAY_MS),
    );
    return () => window.clearTimeout(timer);
  }, [nextReset, nowMs]);
  const provider = agentLabel(agent);
  const observed = reading?.observed_at ? Date.parse(reading.observed_at) : Number.NaN;
  const stamp = Number.isFinite(observed) ? ` at ${formatT(observed, nowMs)}` : "";
  const status = statusReset !== null && statusReset <= nowMs ? undefined : reading?.status;
  const warning =
    status === "rejected"
      ? ". The limit is reached."
      : status === "allowed_warning"
        ? ". Close to the limit."
        : "";
  if (!five && !week && statusReset === null) return null;
  return (
    <span
      className="statusbar-limit"
      data-status={status}
      title={`Reported by ${provider}${stamp}${warning}`}
    >
      <span role="img" aria-label={provider}>
        <AgentIcon agent={agent} size={14} />
      </span>
      {!five && !week && reading?.resets_at ? (
        <UsageWindow
          label="Plan limit"
          window={{ utilization: null, resets_at: reading.resets_at }}
          nowMs={nowMs}
        />
      ) : (
        <>
          {five !== undefined && <UsageWindow label="5h" window={five} nowMs={nowMs} />}
          <UsageWindow label="Weekly" window={week} nowMs={nowMs} />
        </>
      )}
    </span>
  );
}

/** Fetches on mount and on every `refreshKey` change, aborting the fetch in flight. A failed
 * (or aborted) fetch keeps whatever reading is already shown. */
export function PlanLimitMeter({ api, refreshKey, nowMs }: PlanLimitMeterProps) {
  const [reading, setReading] = useState<PlanLimitReading | null | undefined>(undefined);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey is the caller's reload signal, not a value this effect's body reads.
  useEffect(() => {
    const controller = new AbortController();
    let live = true;
    api.get(controller.signal).then(
      (value) => {
        if (live) setReading(value);
      },
      () => {
        /* A failed (or aborted) fetch keeps the last reading. */
      },
    );
    return () => {
      live = false;
      controller.abort();
    };
  }, [api, refreshKey]);

  if (reading === undefined || reading === null) return null;
  return (
    <UsageWindows
      agent="claude"
      {...planWindows(reading)}
      reading={reading}
      {...(nowMs === undefined ? {} : { nowMs })}
    />
  );
}
