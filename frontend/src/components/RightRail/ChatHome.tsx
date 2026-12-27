/** The chat Home's status card and Outline: what this chat says about itself and the prompts in
 * it. Prompts and lines are drawn as text nodes only. The caller passes `nowMs` (App already ticks
 * for the other Home sections), so nothing here reads a clock. */
import type { ReactElement } from "react";
import { t, tf } from "../../i18n/t";
import { chatOutline, type OutlineRow } from "../../state/chatOutline";
import { type ChatStatusState, chatStatus } from "../../state/chatStatus";
import type { HandedWork, LiveNowState } from "../../state/liveNow";
import { timeLabel } from "../../state/rows";
import { shortAge } from "../../state/shortAge";
import type { SessionView } from "../../state/view";
import { Icon } from "../Icon/Icon";
import { StateMark } from "../LeftRail/StateMark";
import { ShowAll, WorkFold } from "./WorkFold";
import "./ChatHome.css";

/** The key App keeps this fold's open state under. */
export const OUTLINE_FOLD = "chat-home.outline";

export interface ChatHomeProps {
  view: SessionView;
  /** What the chat handed over and still goes on. */
  work?: readonly HandedWork[] | undefined;
  nowMs: number;
  outlineOpen: boolean;
  onToggleOutline: () => void;
  onJump: (turnId: string) => void;
  /** What the chat runs on, as `runsOn` words it; absent or empty while the model is unknown. */
  runsOn?: string | null;
}

/** Stopped has no mark of its own: it draws the quiet ready one. */
function markState(state: ChatStatusState): LiveNowState {
  return state === "stopped" ? "ready" : state;
}

function wordOf(state: ChatStatusState): string {
  return state === "stopped" ? t("chat_home.state.stopped") : t(`live_now.state.${state}`);
}

export function ChatHome({
  view,
  work,
  nowMs,
  outlineOpen,
  onToggleOutline,
  onJump,
  runsOn,
}: ChatHomeProps): ReactElement {
  const status = chatStatus(view, work);
  const outline = chatOutline(view);
  const last = view.turns.at(-1);
  const finishedTurn =
    status.state === "done" ||
    status.state === "stopped" ||
    (status.state === "failed" && last?.status === "error");
  const duration =
    finishedTurn && (view.provider ?? view.info?.provider) === "codex"
      ? (last?.durationMs ?? 0)
      : 0;
  const age = status.since ? shortAge(nowMs - status.since.at) : "";
  const time =
    status.since === null
      ? ""
      : status.since.kind === "running"
        ? age
        : tf("chat_home.status.ago", { age });
  // An open card is waiting for the owner whatever the last turn's own flag says. The card's data
  // carries no time of its own (the prompt's time is not the question's), so none is named.
  const asked = status.askedAt
    ? t("chat_home.status.asked")
    : status.state === "needs"
      ? ""
      : t("chat_home.status.nothing_waiting");
  const sub = [
    status.turn === null ? "" : tf("chat_home.status.turn", { count: status.turn }),
    duration > 0 ? tf("chat_home.status.elapsed", { duration: shortAge(duration) }) : "",
    asked,
  ]
    .filter((part) => part !== "")
    .join(" · ");
  return (
    <>
      <section className="chat-home-card" aria-label={t("chat_home.status.label")}>
        <div className="chat-home-head">
          <StateMark state={markState(status.state)} size={14} word="" />
          <span className="chat-home-word lbl">{wordOf(status.state)}</span>
          {time ? <span className="chat-home-time">{time}</span> : null}
        </div>
        {status.state === "ready" ? (
          // Only when the view holds the whole history (`turn` is then a number): while it loads
          // or after a failed page the loaded part says nothing about the chat.
          status.turn === null ? null : (
            <div className="chat-home-line">{t("chat_home.status.empty")}</div>
          )
        ) : status.line ? (
          <div className="chat-home-line">{status.line}</div>
        ) : null}
        {status.state !== "ready" && sub ? <div className="chat-home-sub">{sub}</div> : null}
        {runsOn ? <div className="chat-home-runs">{runsOn}</div> : null}
      </section>
      {outline.rows.length > 0 ? (
        <WorkFold
          title={t("chat_home.outline.title")}
          total={String(outline.rows.length)}
          open={outlineOpen}
          onToggle={onToggleOutline}
        >
          <ShowAll total={outline.rows.length}>
            {(count) => (
              <div className="chat-home-outline">
                {outline.rows.slice(-count).map((row, index, shown) => (
                  <OutlineButton
                    key={row.turnId}
                    row={row}
                    nowMs={nowMs}
                    latest={index === shown.length - 1}
                    onJump={onJump}
                  />
                ))}
              </div>
            )}
          </ShowAll>
          {outline.olderNotLoaded ? (
            <p className="work-note">{t("chat_home.outline.older")}</p>
          ) : null}
        </WorkFold>
      ) : null}
    </>
  );
}

function OutlineButton({
  row,
  nowMs,
  latest,
  onJump,
}: {
  row: OutlineRow;
  nowMs: number;
  latest: boolean;
  onJump: (turnId: string) => void;
}): ReactElement {
  return (
    <button
      type="button"
      className={`chat-home-outline-row${latest ? " is-latest" : ""}`}
      title={t("chat_home.outline.jump")}
      onClick={() => onJump(row.turnId)}
    >
      <span className="chat-home-outline-time">{timeLabel(row.at, nowMs)}</span>
      <span className="chat-home-outline-text">{row.text || t("chat_home.outline.no_text")}</span>
      {row.changed ? (
        <span
          className="chat-home-outline-mark"
          role="img"
          aria-label={t("chat_home.outline.changed")}
        >
          <Icon name="rename" size={12} />
        </span>
      ) : null}
      {row.asked ? (
        <span
          className="chat-home-outline-mark"
          role="img"
          aria-label={t("chat_home.outline.asked")}
        >
          <Icon name="question" size={12} />
        </span>
      ) : null}
      {row.live ? (
        <span
          className="chat-home-outline-mark"
          role="img"
          aria-label={t("chat_home.outline.working")}
        >
          <StateMark state="working" word="" />
        </span>
      ) : null}
    </button>
  );
}
