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

/** The last settled summary read, kept outside the component: App mounts a Bot's Home only while
 * its Home tab is selected, so a remount (Work and back, another chat, another Bot) would
 * otherwise read again. The summary covers every Bot, so Bot Homes of one client share it. */
interface Settled {
  at: number;
  summary: UsageSummary | null;
  failed: boolean;
}
const lastSettled = new WeakMap<BotUsageApi, Settled>();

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
  const [summary, setSummary] = useState<UsageSummary | null>(
    () => (usageApi && lastSettled.get(usageApi)?.summary) ?? null,
  );
  const [summaryFailed, setSummaryFailed] = useState(
    () => (usageApi && lastSettled.get(usageApi)?.failed) ?? false,
  );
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
    const last = lastSettled.get(usageApi);
    if (last !== undefined && clock.current() - last.at < SUMMARY_GAP_MS) {
      setSummary(last.summary);
      setSummaryFailed(last.failed);
      return;
    }
    const ctl = new AbortController();
    usageApi.summary(7, ctl.signal).then(
      (s) => {
        if (ctl.signal.aborted) return;
        lastSettled.set(usageApi, { at: clock.current(), summary: s, failed: false });
        setSummary(s);
        setSummaryFailed(false);
      },
      () => {
        if (ctl.signal.aborted) return;
        // A failed read keeps the last summary, as a failed limits read keeps its reading.
        const kept = lastSettled.get(usageApi)?.summary ?? null;
        lastSettled.set(usageApi, { at: clock.current(), summary: kept, failed: true });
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
