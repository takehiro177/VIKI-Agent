/** The usage line in a Bot's Home. The words come from `usageLine`; this draws them and reads the
 * two sources while the Home is on screen. */
import { useEffect, useRef, useState } from "react";
import type { LimitsApi, PlanLimitReading } from "../../clients/conversations/limitsApi";
import type { BotUsageApi, UsageSummary } from "../../clients/messaging/botUsageApi";
import { t } from "../../i18n/t";
import { usageLine } from "./botHomeUsage";
import "./BotHomeUsageLine.css";

/** Each summary read runs a server capture of up to 3 s, so two cues inside a minute share one. */
export const SUMMARY_GAP_MS = 60_000;

export interface BotHomeUsageProps {
  botId: string;
  usageApi?: BotUsageApi;
  limitsApi?: LimitsApi;
  nextRuns: readonly string[];
  /** Reads happen only while the Home is on screen. */
  shown: boolean;
  /** A refresh cue: a new value reads again. */
  cue: string;
  nowMs: number;
  /** The clock for the summary's minute; a test passes its own. */
  now?: () => number;
}

export function BotHomeUsage({
  botId,
  usageApi,
  limitsApi,
  nextRuns,
  shown,
  cue,
  nowMs,
  now = Date.now,
}: BotHomeUsageProps) {
  const [reading, setReading] = useState<PlanLimitReading | null | undefined>(undefined);
  const [summary, setSummary] = useState<UsageSummary | null>(null);
  const [summaryFailed, setSummaryFailed] = useState(false);
  const settledAt = useRef<number | null>(null);
  const clock = useRef(now);
  clock.current = now;

  // `cue` is a trigger, not a value the effect reads.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new cue reads again
  useEffect(() => {
    if (!shown || !limitsApi) return;
    const ctl = new AbortController();
    limitsApi.get(ctl.signal).then(
      (r) => {
        if (!ctl.signal.aborted) setReading(r);
      },
      () => {}, // keeps the last reading
    );
    return () => ctl.abort();
  }, [shown, cue, limitsApi]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: a new cue reads again
  useEffect(() => {
    if (!shown || !usageApi) return;
    const last = settledAt.current;
    if (last !== null && clock.current() - last < SUMMARY_GAP_MS) return;
    const ctl = new AbortController();
    const settle = () => {
      settledAt.current = clock.current();
    };
    usageApi.summary(7, ctl.signal).then(
      (s) => {
        if (ctl.signal.aborted) return;
        settle();
        setSummary(s);
        setSummaryFailed(false);
      },
      () => {
        if (ctl.signal.aborted) return;
        settle();
        setSummaryFailed(true);
      },
    );
    return () => ctl.abort();
  }, [shown, cue, usageApi]);

  if (!shown) return null;
  const line = usageLine({ reading, summary, summaryFailed, botId, nextRuns, nowMs });
  if (line === null) return null;
  return (
    <section className="bot-home-usage" aria-label={t("bots.home.usage.label")}>
      <div className="bot-home-usage-line">
        <span className="lbl">{t("bots.home.usage.label")}</span>
        {line.bar !== null && (
          <span className="bot-home-usage-bar" aria-hidden="true">
            <span className="bot-home-usage-fill" style={{ width: `${line.bar}%` }} />
          </span>
        )}
        <span className="bot-home-usage-text" title={line.title ?? undefined}>
          {line.text}
        </span>
      </div>
      {line.sub !== "" && <p className="bot-home-usage-sub">{line.sub}</p>}
    </section>
  );
}
