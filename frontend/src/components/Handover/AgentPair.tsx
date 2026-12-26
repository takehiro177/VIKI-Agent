/** Who handed to whom, as two marks and an arrow. Decorative: the words beside it, or the label
 * of what holds it, name the agents. */
import type { ReactElement } from "react";
import type { AgentProvider } from "../../protocol";
import { AgentIcon, type MarkSize } from "../AgentMark/AgentMark";
import "./Handover.css";

export function AgentPair({
  from,
  to,
  size = 20,
}: {
  from: AgentProvider;
  to: AgentProvider;
  size?: MarkSize;
}): ReactElement {
  return (
    <span className="agent-pair" aria-hidden="true">
      <AgentIcon agent={from} size={size} />
      <span>→</span>
      <AgentIcon agent={to} size={size} />
    </span>
  );
}
