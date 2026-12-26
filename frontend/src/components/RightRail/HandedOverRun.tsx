/** A chat that an open chat handed work to, in the right side's run list: what its card says
 * (`HandedOverRun.facts`), with the card's Open and Stop. */
import { type ReactElement, useState } from "react";
import { t, tf } from "../../i18n/t";
import type { HandedOverRun } from "../../state/handedOver";
import { AgentIcon } from "../AgentMark/AgentMark";
import { handoverTime, isRunning, STATE_WORD } from "../Handover/words";
import "./RunStop.css";

export interface HandedOverRunRowProps {
  run: HandedOverRun;
  /** What the handed-over chat is called. */
  title: string;
  /** The chat that asked. */
  chat: string;
  nowMs: number;
  onOpen(): void;
  onStop(): Promise<void>;
}

export function HandedOverRunRow({
  run,
  title,
  chat,
  nowMs,
  onOpen,
  onStop,
}: HandedOverRunRowProps): ReactElement {
  const [stop, setStop] = useState<"sent" | "failed" | null>(null);
  const { state, startedAt, endedAt } = run.facts;
  const running = state !== null && isRunning(state);
  const says =
    state === null ? [] : [STATE_WORD[state], handoverTime(state, startedAt, endedAt, nowMs)];

  function handleStop(): void {
    if (stop === "sent") return;
    setStop("sent");
    onStop().then(
      () => setStop(null),
      () => setStop("failed"),
    );
  }

  return (
    <div className="run" data-run-key={run.key}>
      <div className="run-open">
        <AgentIcon agent={run.agent} size={16} />
        <span className="run-body">
          <span className="run-line" title={title}>
            {title}
          </span>
          <span className="run-line">{[...says, chat].filter(Boolean).join(" · ")}</span>
          {stop && running ? (
            <span className="run-line" role="status">
              {t(`handover.stop_${stop}`)}
            </span>
          ) : null}
        </span>
      </div>
      <button
        type="button"
        className="run-jump"
        aria-label={tf("handover.open.label", { title })}
        onClick={onOpen}
      >
        {t("handover.open")}
      </button>
      {running && run.handover ? (
        <button
          type="button"
          className="run-stop"
          aria-label={tf("handover.stop.label", { title })}
          onClick={handleStop}
        >
          {t("handover.stop")}
        </button>
      ) : null}
    </div>
  );
}
