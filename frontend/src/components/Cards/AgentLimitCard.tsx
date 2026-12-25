import { type ReactElement, useEffect, useRef, useState } from "react";
import { t, tf } from "../../i18n/t";
import type { RateLimitData } from "../../protocol";
import { agentLabel, type ChatAgent } from "../../state/chatAgents";
import { formatResetTime, RateLimitCard } from "./ErrorCard";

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

/** The stopped-reply card with its way to the other agent. Mounting it reads that agent's own
 * limit once. */
export function AgentLimitCard({
  data,
  agent,
  other,
  blocked,
  read,
  onContinue,
}: {
  data: RateLimitData;
  agent: ChatAgent;
  other: ChatAgent;
  blocked: string | undefined;
  read: () => Promise<number | null>;
  onContinue: () => void;
}): ReactElement {
  const until = useLimitedUntil(read);
  const spent =
    until === null
      ? undefined
      : until
        ? tf("chat.agent.limit.too_until", {
            agent: agentLabel(other),
            time: formatResetTime(until * 1000, Date.now()),
          })
        : tf("chat.agent.limit.too", { agent: agentLabel(other) });
  return (
    <RateLimitCard
      data={data}
      agent={agentLabel(agent)}
      stopped
      way={{
        label: t(`chat.agent.continue.${other}`),
        blocked: blocked ?? spent,
        onContinue,
      }}
    />
  );
}
