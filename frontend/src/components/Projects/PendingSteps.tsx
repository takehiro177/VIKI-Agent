/** The steps of a worktree being made (design 1.6): "Fetch {base}" then "Create worktree", each
 * done, current or waiting. An offline fetch says so, with Retry and, when a fetch ever worked,
 * Use last fetched {base}. It draws what the pending row carries and holds no state. */
import type { ReactElement } from "react";
import { t, tf } from "../../i18n/t";
import type { LiveNowState } from "../../state/liveNow";
import type { PendingCreation } from "../../state/projects";
import { StateMark } from "../LeftRail/StateMark";
import "./Projects.css";

export interface PendingStepsProps {
  pendingId: string;
  /** Absent reads as "create". */
  step?: PendingCreation["step"] | undefined;
  /** The pending row's refusal code; "fetch_offline" shows the offline line. */
  error: string | null;
  fetch?: PendingCreation["fetch"] | undefined;
  /** The base's name when the row carries no fetch info yet. */
  base: string;
  onRetry: (pendingId: string, options?: { useLast?: boolean }) => void;
}

type StepState = "done" | "current" | "waiting";

const MARK: Record<StepState, LiveNowState> = {
  done: "done",
  current: "working",
  waiting: "ready",
};

function Step({ state, children }: { state: StepState; children: string }): ReactElement {
  return (
    <li
      className="pending-step"
      data-state={state}
      aria-current={state === "current" ? "step" : undefined}
    >
      <StateMark state={MARK[state]} word="" />
      <span>{children}</span>
    </li>
  );
}

export function PendingSteps({
  pendingId,
  step,
  error,
  fetch,
  base,
  onRetry,
}: PendingStepsProps): ReactElement {
  const name = fetch?.base ?? base;
  const offline = error === "fetch_offline";
  const fetching = step === "fetch";
  return (
    <div className="pending-steps">
      <ul className="pending-steps-list">
        {offline ? (
          <li className="pending-step" data-state="failed">
            <StateMark state="failed" word="" />
            <span>{tf("projects.new.fetch_offline", { base: name })}</span>
          </li>
        ) : (
          <Step state={fetching ? "current" : "done"}>
            {tf("projects.new.step.fetch", { base: name })}
          </Step>
        )}
        <Step state={!offline && !fetching ? "current" : "waiting"}>
          {t("projects.new.step.create")}
        </Step>
      </ul>
      {offline ? (
        <div className="pending-steps-actions">
          <button type="button" className="btn alt sm" onClick={() => onRetry(pendingId)}>
            {t("projects.new.fetch_retry")}
          </button>
          {fetch?.oid ? (
            <button
              type="button"
              className="btn txt sm"
              onClick={() => onRetry(pendingId, { useLast: true })}
            >
              {tf("projects.new.fetch_use_last", { base: name })}
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
