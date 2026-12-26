/** The line where the asking agent waits for the others, and then where their results came in. */
import type { ReactElement } from "react";
import { tf } from "../../i18n/t";
import type { AgentProvider } from "../../protocol";
import { agentLabel } from "../../state/chatAgents";
import { StateMark } from "../LeftRail/StateMark";
import { AgentPair } from "./AgentPair";
import { type HandoverState, handoverTime, isRunning, STATE_WORD, waitingFor } from "./words";
import "./Handover.css";

export interface HandbackItem {
  id: string;
  agent: AgentProvider;
  title: string;
  state: HandoverState;
  startedAt: string | null;
  endedAt: string | null;
}

export interface HandbackLineProps {
  /** The asking chat's agent. */
  asker: AgentProvider;
  /** The wait is over. */
  done: boolean;
  /** The handovers waited for, in the state they are in (after the wait: as it ended). */
  items: readonly HandbackItem[];
}

export function HandbackLine({ asker, done, items }: HandbackLineProps): ReactElement | null {
  if (!done) {
    const needs = items.find((item) => item.state === "needs");
    const working = items.filter((item) => isRunning(item.state));
    return (
      <div className="handback">
        <StateMark state={needs ? "needs" : "working"} />
        <span>
          {needs
            ? tf("handover.needs", { agent: agentLabel(needs.agent) })
            : waitingFor(working.map((item) => item.agent))}
        </span>
      </div>
    );
  }
  const ended = items.filter((item) => !isRunning(item.state));
  if (ended.length === 0) return null;
  return (
    <>
      {ended.map((item) => {
        const time = handoverTime(item.state, item.startedAt, item.endedAt, 0);
        const said =
          item.state === "finished"
            ? tf("handover.result", { title: item.title })
            : tf("handover.outcome", { state: STATE_WORD[item.state], title: item.title });
        return (
          <div className="handback" key={item.id}>
            <AgentPair from={item.agent} to={asker} size={14} />
            <span className="sr-only">
              {tf("handover.pair", { from: agentLabel(item.agent), to: agentLabel(asker) })}
            </span>
            <span>{time ? `${said} · ${time}` : said}</span>
          </div>
        );
      })}
    </>
  );
}
