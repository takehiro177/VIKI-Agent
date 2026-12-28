import { type ReactElement, useEffect, useId, useRef, useState } from "react";
import { tf } from "../../i18n/t";
import { agentLabel, type ChatAgent } from "../../state/chatAgents";
import { formatResetTime } from "./ErrorCard";

/** Reads once, when mounted. A read that fails or has not answered yet is no limit. A limit is
 * forgotten when its reset passes. */
function useLimitedUntil(read: () => Promise<number | null>): number | null {
  const [until, setUntil] = useState<number | null>(null);
  const first = useRef(read);
  useEffect(() => {
    let gone = false;
    first.current().then(
      (next) => {
        if (!gone) setUntil(next);
      },
      () => {},
    );
    return () => {
      gone = true;
    };
  }, []);
  useEffect(() => {
    if (!until) return;
    // A longer delay would overflow and fire at once.
    const left = Math.min(until * 1000 - Date.now(), 2 ** 31 - 1);
    const timer = setTimeout(() => setUntil(null), left);
    return () => clearTimeout(timer);
  }, [until]);
  return until;
}

/** One button on a stopped reply's card that goes on with another agent. Mounting it reads that
 * agent's own limit once. `blocked` is why the button is off. */
export function AgentContinuation({
  agent,
  blocked,
  limitedUntil,
  onContinue,
}: {
  agent: ChatAgent;
  blocked: string | undefined;
  limitedUntil: () => Promise<number | null>;
  onContinue: () => void;
}): ReactElement {
  const reasonId = useId();
  const until = useLimitedUntil(limitedUntil);
  const spent =
    until === null
      ? undefined
      : until
        ? tf("chat.agent.limit.too_until", {
            agent: agentLabel(agent),
            time: formatResetTime(until * 1000, Date.now()),
          })
        : tf("chat.agent.limit.too", { agent: agentLabel(agent) });
  const reason = blocked ?? spent;
  return (
    <>
      <button
        type="button"
        className="btn alt sm"
        aria-disabled={reason ? true : undefined}
        aria-describedby={reason ? reasonId : undefined}
        // In a split view the press activates this pane. The capture keeps the release, and so the
        // click, on this button if anything above it moves then.
        onPointerDown={(event) => event.currentTarget.setPointerCapture?.(event.pointerId)}
        onClick={reason ? undefined : onContinue}
      >
        {tf("chat.agent.continue_with", { agent: agentLabel(agent) })}
      </button>
      {reason ? (
        <span className="card-note" id={reasonId}>
          {reason}
        </span>
      ) : null}
    </>
  );
}
