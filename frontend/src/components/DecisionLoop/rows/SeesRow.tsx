/**
 * The Decision page's "What VIKI sees" row: the counts of what Proactive VIKI looked at on its
 * last pass (chats, worktrees, cards, checks, approvals, tasks) and, when opened, the flagged
 * lines that need the owner, each with an Open button. Built from the row kit (`DecisionRow`).
 *
 * The collapsed row shows the counts as one line, leaving out every kind at zero. A chat line
 * draws its live state with `StateMark`; its title comes from `chatTitle` (the app's own session
 * labels), every other line's from the line itself. `open_chat` goes to `onOpenChat`, any other
 * action to `onOpenAction`; with no `onOpenAction`, such a line has no button. Durations count
 * from a line's `since` to `picture.at`, so the lines describe the picture as it was taken; the
 * open row says "As of …" with that time. `now` only decides which stamps are today (clock time)
 * and which are older (a short date), so a test can pin it.
 */
import type {
  ItemAction,
  PageView,
  PictureCount,
  PictureLineView,
} from "../../../clients/decisionLoop/types";
import { PICTURE_COUNTS } from "../../../clients/decisionLoop/types";
import type { Key } from "../../../i18n";
import { t, tf } from "../../../i18n/t";
import { timeLabel } from "../../../state/rows";
import { StateMark } from "../../LeftRail/StateMark";
import { DecisionRow, useRowOpen } from "../DecisionRow";
import { ACTION_LABELS, relativeTime } from "../wording";

export interface SeesRowProps {
  page: PageView;
  open?: boolean;
  onToggle?: () => void;
  /** A chat line's title, from the app's own session labels. */
  chatTitle?: (id: string) => string;
  onOpenChat: (sessionId: string) => void;
  onOpenAction?: (action: ItemAction) => void;
  now?: number;
}

/** "N min", "N hr" or "N days" from a stamp to `nowMs`, or "" when the stamp is empty or does
 * not parse. */
function duration(since: string, nowMs: number): string {
  const at = Date.parse(since);
  if (Number.isNaN(at)) return "";
  const minutes = Math.max(1, Math.floor((nowMs - at) / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} hr`;
  const days = Math.floor(hours / 24);
  return days === 1 ? "1 day" : `${days} days`;
}

/** The flag line's words for one line, with its duration or percent when it has one. */
function flagText(line: PictureLineView, nowMs: number): string {
  const lasted = duration(line.since, nowMs);
  switch (line.flag) {
    case "waiting":
      return lasted
        ? tf("decision_page.sees.flag.waiting", { for: lasted })
        : t("decision_page.sees.flag.waiting_now");
    case "unopened": {
      const ago = line.since ? relativeTime(line.since, nowMs) : "";
      return ago
        ? tf("decision_page.sees.flag.unopened", { ago })
        : t("decision_page.sees.flag.unopened_now");
    }
    case "stalled":
      return lasted
        ? tf("decision_page.sees.flag.stalled", { for: lasted })
        : t("decision_page.sees.flag.stalled_now");
    case "context_full":
      return line.percent !== null
        ? tf("decision_page.sees.flag.context_full", { percent: line.percent })
        : t("decision_page.sees.flag.context_full_now");
    case "needs_you":
      return t("decision_page.sees.flag.needs_you");
    case "overdue":
      return t("decision_page.sees.flag.overdue");
    case "failed":
      if (line.kind === "check") return t("decision_page.sees.flag.check_failed");
      return lasted
        ? tf("decision_page.sees.flag.failed_ago", { for: lasted })
        : t("decision_page.sees.flag.failed");
  }
}

/** "4 chats · 2 worktrees · …", zero kinds left out, "1 chat" singular. */
function countsLine(counts: Record<PictureCount, number>): string {
  return PICTURE_COUNTS.filter((kind) => counts[kind] > 0)
    .map((kind) =>
      tf(`decision_page.sees.count.${kind}.${counts[kind] === 1 ? "one" : "other"}` as Key, {
        n: counts[kind],
      }),
    )
    .join(" · ");
}

export function SeesRow({
  page,
  open: openProp,
  onToggle: onToggleProp,
  chatTitle,
  onOpenChat,
  onOpenAction,
  now = Date.now(),
}: SeesRowProps) {
  const [open, toggle] = useRowOpen(false, openProp, onToggleProp);
  const picture = page.picture;
  const seen = picture !== null && picture.state === "seen";
  // Durations describe the picture as taken, so they count to `picture.at`, not the browser clock.
  const takenMs = picture !== null ? Date.parse(picture.at) : Number.NaN;
  const asOfMs = Number.isNaN(takenMs) ? now : takenMs;
  const asOf = seen && !Number.isNaN(takenMs) ? timeLabel(picture.at, now) : "";

  let status: string;
  let message: string | null = null;
  if (picture !== null && picture.state === "off") {
    status = t("decision_page.sees.status.off");
    message = t("decision_page.sees.off");
  } else if (!seen) {
    status = t("decision_page.sees.status.none");
    message = t("decision_page.sees.none");
  } else {
    status = countsLine(picture.counts) || t("decision_page.sees.status.empty");
    if (picture.lines.length === 0) message = t("decision_page.sees.empty");
  }

  function openLine(line: PictureLineView): void {
    if (line.action.type === "open_chat") onOpenChat(line.action.session_id ?? line.key);
    else onOpenAction?.(line.action);
  }

  return (
    <DecisionRow
      id="sees"
      name={t("decision_page.sees.name")}
      description={t("decision_page.sees.description")}
      status={<span className="dloop-sees-counts">{status}</span>}
      control={null}
      open={open}
      onToggle={toggle}
    >
      {asOf ? <p className="dloop-hint">{tf("decision_page.sees.as_of", { time: asOf })}</p> : null}
      {message !== null ? <p className="dloop-hint">{message}</p> : null}
      {seen && picture.lines.length > 0 ? (
        <ul className="dloop-sees-lines" aria-label={t("decision_page.sees.lines")}>
          {picture.lines.map((line) => {
            const canOpen = line.action.type === "open_chat" || onOpenAction !== undefined;
            const clock = line.since ? timeLabel(line.since, now) : "";
            return (
              <li key={`${line.kind}:${line.key}`} className="dloop-sees-line">
                <span className="dloop-sees-kind">
                  {line.kind === "chat" && line.state !== null ? (
                    <StateMark state={line.state} size={14} />
                  ) : null}
                  {t(`decision_page.sees.kind.${line.kind}` as Key)}
                </span>
                <span className="dloop-sees-text">
                  <span className="dloop-sees-title">
                    {line.kind === "chat" && chatTitle ? chatTitle(line.key) : line.title}
                  </span>
                  <span className="dloop-sees-meta">
                    {flagText(line, asOfMs)}
                    {line.worktree
                      ? ` · ${tf("decision_page.sees.worktree", { name: line.worktree })}`
                      : ""}
                    {clock ? ` · ${clock}` : ""}
                  </span>
                </span>
                {canOpen ? (
                  <button type="button" className="btn alt sm" onClick={() => openLine(line)}>
                    {line.action.label || ACTION_LABELS[line.action.type]}
                  </button>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
      {seen && !picture.chats ? (
        <p className="dloop-hint">{t("decision_page.sees.chats_off")}</p>
      ) : null}
    </DecisionRow>
  );
}
