/** The agents of a chat's row: the one that has the chat now, then the others that wrote a part
 * of it, each once. */
import { tf } from "../i18n/t";
import type { AgentProvider, ChatPart } from "../protocol";
import { agentLabel } from "./chatAgents";

export function rowAgents(
  provider: AgentProvider,
  parts: readonly ChatPart[] | undefined,
): AgentProvider[] {
  return [...new Set([provider, ...(parts ?? []).map((part) => part.provider)])];
}

/** For a screen reader and the tooltip, where `agents` has more than one. */
export function agentsWords([now, ...before]: readonly AgentProvider[]): string {
  return tf("chat.agent.row", {
    now: now ? agentLabel(now) : "",
    before: before.map(agentLabel).join(", "),
  });
}
