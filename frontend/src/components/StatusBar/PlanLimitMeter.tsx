import { useEffect, useState } from "react";
import type { AccountApi, PlanLimitReading, PlanWindow } from "../../clients/app/accountApi";
import { agentLabel, type ChatAgent, hasOwnAccount } from "../../state/chatAgents";
import { AgentIcon } from "../AgentMark/AgentMark";

export interface PlanLimitMeterProps {
  agent: ChatAgent;
  api: AccountApi;
  /** The chat shown, and its Bot: the reading is that chat's account's. */
  sessionId?: string | null;
  botId?: string | null | undefined;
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

/** Use the top-level reading as weekly usage only when it describes the weekly window. */
export function weeklyPlanWindow(reading: PlanLimitReading): PlanWindow | null {
  return (
    reading.windows.find((bar) => bar.id === "seven_day") ??
    (reading.limiting === "seven_day"
      ? {
          id: "seven_day",
          utilization: reading.utilization,
          resets_at: reading.resets_at,
        }
      : null)
  );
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
  window: Pick<PlanWindow, "utilization" | "resets_at">;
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
function UsageWindows({
  agent,
  reading,
  nowMs = Date.now(),
}: {
  agent: ChatAgent;
  reading: PlanLimitReading;
  nowMs?: number;
}) {
  const week = weeklyPlanWindow(reading);
  const bars = reading.windows.filter((bar) => bar.id !== "five_hour");
  if (week && !bars.includes(week)) bars.push(week);
  // Expire the previous percentage even when the window is idle and no new reply arrives.
  const [, refresh] = useState(0);
  const planStatus = reading?.limiting === "five_hour" ? undefined : reading;
  const statusReset = resetTime(
    planStatus?.resets_at ?? (planStatus?.limiting === "seven_day" ? week?.resets_at : null),
  );
  const nextReset = Math.min(
    ...[...bars.map((bar) => resetTime(bar.resets_at)), statusReset].filter(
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
  const status = statusReset !== null && statusReset <= nowMs ? undefined : planStatus?.status;
  const warning =
    status === "rejected"
      ? ". The limit is reached."
      : status === "allowed_warning"
        ? ". Close to the limit."
        : "";
  if (!bars.length && statusReset === null) return null;
  return (
    <span
      className="statusbar-limit"
      data-status={status}
      title={`Reported by ${provider}${stamp}${warning}`}
    >
      <span role="img" aria-label={provider}>
        <AgentIcon agent={agent} size={14} />
      </span>
      {!bars.length && planStatus?.resets_at ? (
        <UsageWindow
          label="Plan limit"
          window={{ utilization: null, resets_at: planStatus.resets_at }}
          nowMs={nowMs}
        />
      ) : (
        bars.map((bar) => (
          <UsageWindow
            key={bar.id}
            label={
              bar.id === "seven_day"
                ? "Weekly"
                : bar.id.charAt(0).toUpperCase() + bar.id.slice(1).replaceAll(/[_-]/g, " ")
            }
            window={bar}
            nowMs={nowMs}
          />
        ))
      )}
    </span>
  );
}

const REFRESH_MS = 60_000;

/** Fetches on mount and on every `refreshKey` change, aborting the fetch in flight. A failed
 * (or aborted) fetch keeps whatever reading is already shown. */
export function PlanLimitMeter({
  agent,
  api,
  sessionId,
  botId,
  refreshKey,
  nowMs,
}: PlanLimitMeterProps) {
  const [result, setResult] = useState<{
    api: AccountApi;
    reading: PlanLimitReading | null;
  } | null>(null);
  const own = hasOwnAccount(agent);
  // A visible chat with its own account refreshes each minute and on focus.
  // The last reading stays until a new one answers.
  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey is the caller's reload signal, not a value this effect's body reads.
  useEffect(() => {
    let request: AbortController | null = null;
    function check() {
      if (request || (own && document.hidden)) return;
      const controller = new AbortController();
      request = controller;
      const answer = own
        ? api.limits(controller.signal)
        : api.limits(controller.signal, { sessionId, botId });
      void answer.then(
        (value) => {
          request = null;
          if (!controller.signal.aborted) setResult({ api, reading: value });
        },
        () => {
          /* A failed (or aborted) fetch keeps the last reading. */
          request = null;
        },
      );
    }
    check();
    if (!own) return () => request?.abort();
    const poll = window.setInterval(check, REFRESH_MS);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      request?.abort();
      window.clearInterval(poll);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [api, own, sessionId, botId, refreshKey]);

  // Another account's client: its predecessor's reading is not this account's.
  const reading = result?.api === api ? result.reading : null;
  if (!reading) return null;
  return (
    <UsageWindows agent={agent} reading={reading} {...(nowMs === undefined ? {} : { nowMs })} />
  );
}
