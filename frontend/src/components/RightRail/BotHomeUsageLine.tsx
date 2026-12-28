/** The usage line in a Bot's Home. The words come from `usageLine`; this draws them and reads the
 * plan's limits while the Home is on screen. Today's use is not read here: its only source runs a
 * full usage capture, which Bots > Usage asks for when opened. */
import { useEffect, useState } from "react";
import type { AccountApi, PlanLimitReading } from "../../clients/app/accountApi";
import { t } from "../../i18n/t";
import { usageLine } from "./botHomeUsage";
import "./BotHomeUsageLine.css";

export interface BotHomeUsageProps {
  accountApi?: AccountApi;
  botId: string;
  nextRuns: readonly string[];
  /** Reads happen only while the Home is on screen. */
  shown: boolean;
  /** A refresh cue: a new value reads again. */
  cue: string;
  nowMs: number;
}

export function BotHomeUsage({
  accountApi,
  botId,
  nextRuns,
  shown,
  cue,
  nowMs,
}: BotHomeUsageProps) {
  const [reading, setReading] = useState<PlanLimitReading | null | undefined>(undefined);
  // `cue` is a trigger, not a value the effect reads.
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new cue reads again
  useEffect(() => {
    if (!shown || !accountApi) return;
    const ctl = new AbortController();
    accountApi.limits(ctl.signal, { botId }).then(
      (r) => {
        if (!ctl.signal.aborted) setReading(r);
      },
      () => {}, // keeps the last reading
    );
    return () => ctl.abort();
  }, [shown, cue, accountApi, botId]);

  if (!shown) return null;
  const line = usageLine({ reading, nextRuns, nowMs });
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
