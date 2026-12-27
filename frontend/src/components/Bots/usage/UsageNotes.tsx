/** Cache reads use an input-only denominator. The other shares are independent comparisons
 * against all tokens; the largest conversation can also include routine and subagent calls. */
import type { UsageSummary } from "../../../clients/messaging/botUsageApi";
import { t, tf, tn } from "../../../i18n/t";
import { formatCount, localDayLabel, percentText, tokensOf } from "./usageFormat";
import "./UsageNotes.css";

export interface UsageNotesProps {
  summary: UsageSummary;
}

function Share({
  label,
  part,
  whole,
  description,
}: {
  label: string;
  part: number;
  whole: number;
  description:
    | "botUsage.notes.cacheReadShare"
    | "botUsage.notes.routineShare"
    | "botUsage.notes.subagentShare"
    | "botUsage.notes.largestShare";
}) {
  const share = percentText(part, whole);
  const counts = tf("botUsage.notes.tokenCounts", {
    part: formatCount(part),
    whole: formatCount(whole),
  });
  return (
    <div className="bot-usage-share">
      <span aria-hidden="true">{label}</span>
      <span className="bot-usage-counts" aria-hidden="true">
        {counts}
      </span>
      <strong aria-hidden="true">{share}</strong>
      <meter aria-label={label} aria-valuetext={`${counts} · ${share}`} max={whole} value={part}>
        {tf(description, { share })}
      </meter>
    </div>
  );
}

/** Gaps stay visible even when the explanation of log retention is collapsed. */
function coverageGaps({ coverage }: UsageSummary): string[] {
  const lines: string[] = [];

  if (coverage.log_only_sessions > 0) {
    lines.push(
      tf(
        coverage.log_only_sessions === 1
          ? "botUsage.notes.removedTranscripts.one"
          : "botUsage.notes.removedTranscripts.many",
        {
          count: formatCount(coverage.log_only_sessions),
          calls: tf(
            coverage.log_only_calls === 1
              ? "botUsage.count.calls.one"
              : "botUsage.count.calls.many",
            { count: formatCount(coverage.log_only_calls) },
          ),
        },
      ),
    );
  }
  if (coverage.unlogged > 0) {
    lines.push(
      tf(
        coverage.unlogged === 1
          ? "botUsage.notes.noTranscript.one"
          : "botUsage.notes.noTranscript.many",
        { count: formatCount(coverage.unlogged) },
      ),
    );
  }
  if (coverage.pending > 0) {
    lines.push(
      tf(
        coverage.pending === 1
          ? "botUsage.notes.stillReading.one"
          : "botUsage.notes.stillReading.many",
        { count: formatCount(coverage.pending) },
      ),
    );
  }
  return lines;
}

export function UsageNotes({ summary }: UsageNotesProps) {
  const { totals, coverage } = summary;
  const inputSide = totals.input + totals.cache_read + totals.cache_write;
  const allTokens = tokensOf(totals);
  const average = totals.calls ? formatCount(Math.round(inputSide / totals.calls)) : null;
  const routine = summary.kinds.find((row) => row.kind === "routine");
  const subagent = summary.kinds.find((row) => row.kind === "subagent");
  const largest = summary.largest[0];
  const gaps = coverageGaps(summary);

  return (
    <div className="bot-usage-notes">
      <section className="bot-usage-shares">
        <h2>{t("botUsage.notes.measuredFacts")}</h2>
        {average !== null ? (
          <p className="bot-usage-average">
            <span aria-hidden="true">{t("botUsage.notes.avgLabel")}</span>
            <strong aria-hidden="true">{average}</strong>
            <span className="sr-only">{tf("botUsage.notes.avgContext", { count: average })}</span>
          </p>
        ) : null}
        {inputSide > 0 ? (
          <Share
            label={t("botUsage.notes.cachedInput")}
            part={totals.cache_read}
            whole={inputSide}
            description="botUsage.notes.cacheReadShare"
          />
        ) : null}
        {allTokens > 0 && routine ? (
          <Share
            label={t("botUsage.kind.routineRuns")}
            part={tokensOf(routine)}
            whole={allTokens}
            description="botUsage.notes.routineShare"
          />
        ) : null}
        {allTokens > 0 && subagent ? (
          <Share
            label={t("botUsage.kind.subagents")}
            part={tokensOf(subagent)}
            whole={allTokens}
            description="botUsage.notes.subagentShare"
          />
        ) : null}
        {allTokens > 0 && largest ? (
          <Share
            label={t("botUsage.notes.largestLabel")}
            part={tokensOf(largest)}
            whole={allTokens}
            description="botUsage.notes.largestShare"
          />
        ) : null}
        {allTokens === 0 ? <p>{t("botUsage.notes.empty")}</p> : null}
      </section>
      {gaps.map((line) => (
        <p key={line} className="bot-usage-gap">
          {line}
        </p>
      ))}
      <details className="bot-usage-coverage">
        <summary>
          <h2>{t("botUsage.notes.aboutNumbers")}</h2>
        </summary>
        <p>
          {tf("botUsage.notes.coverage", {
            days: formatCount(coverage.max_age_days),
            rows: formatCount(coverage.max_rows),
          })}
        </p>
        {coverage.oldest_at !== null ? (
          <p>
            {tn("botUsage.notes.logHolds", coverage.rows, {
              rows: formatCount(coverage.rows),
              date: localDayLabel(coverage.oldest_at),
            })}
          </p>
        ) : null}
        <p>{t("botUsage.notes.cleanupPeriod")}</p>
        <p>{t("botUsage.notes.gatewayLimited")}</p>
      </details>
    </div>
  );
}
