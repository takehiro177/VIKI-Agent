/** The logos of a row whose chat two agents wrote: the present agent's mark, then the others'.
 * Decorative, as each mark is: what holds them says it in words. */
import type { ReactElement } from "react";
import type { AgentProvider } from "../../protocol";
import { AgentIcon } from "./AgentMark";

export function RowAgents({
  now,
  before,
}: {
  now: ReactElement;
  before: readonly AgentProvider[];
}): ReactElement {
  return (
    <span className="row-agents">
      {now}
      {before.map((agent) => (
        <AgentIcon key={agent} agent={agent} size={14} />
      ))}
    </span>
  );
}
