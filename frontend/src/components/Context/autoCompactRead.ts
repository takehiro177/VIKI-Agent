/**
 * One reading of `auto_compact`, shared by ContextMeter and ContextView so a single
 * report never shows two different ways: `{enabled: false, threshold: 167000}` could read
 * "on" in the popover and "off" on the page, and `{enabled: true, threshold: null}` the
 * reverse. Both views classify through here instead of reading `enabled`/`threshold` themselves,
 * and take the sentence for a report without figures from `failedReportText`.
 */
import type {
  ContextPart,
  ContextReason,
  ContextReport,
} from "../../clients/conversations/contextApi";
import { REASON_TEXT } from "./ContextItems";

type AutoCompact = ContextReport["auto_compact"];

export type AutoCompactRead =
  | { status: "on"; threshold: number }
  | { status: "off" }
  | { status: "not_reported" };

/** "On" (mark shown, "Auto-compact at N tokens") needs both `enabled` and a known threshold.
 * `enabled: false` always reads "off", whatever `threshold` holds. Anything else — a null
 * `auto_compact`, or `enabled: true` with no threshold — is not safe to call "off"; it is simply
 * not reported. */
export function readAutoCompact(autoCompact: AutoCompact): AutoCompactRead {
  if (autoCompact === null) return { status: "not_reported" };
  if (!autoCompact.enabled) return { status: "off" };
  if (autoCompact.threshold === null) return { status: "not_reported" };
  return { status: "on", threshold: autoCompact.threshold };
}

/** What both views show for the two states other than "on". */
export const AUTO_COMPACT_OFF_TEXT = "Auto-compact is off";
export const AUTO_COMPACT_NOT_REPORTED_TEXT = REASON_TEXT.absent;

const PARTS: readonly ContextPart[] = [
  "categories",
  "memory_files",
  "mcp_servers",
  "skills",
  "agents",
];

/** `failed_report` (context_report.py) sets every part in REPORT_PARTS to the identical `reason`,
 * so any one part says why the whole report has no figures; reading `categories` first is no
 * different from reading the rest. */
function sharedReason(report: ContextReport): ContextReason | null {
  for (const part of PARTS) {
    const reason = report.reasons[part];
    if (reason !== undefined) return reason;
  }
  return null;
}

/** The one sentence both views show in place of the figures when `observed_at` is null: a new
 * process has not ended a reply yet (`not_observed`), or the first read itself timed out or
 * failed, which carries its own reason in the same null shape. */
export function failedReportText(report: ContextReport): string {
  return REASON_TEXT[sharedReason(report) ?? "not_observed"];
}
