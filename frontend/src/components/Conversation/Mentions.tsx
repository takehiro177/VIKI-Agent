/** A sent message that names an agent with `@` shows its logo before the name. The text stays the
 * one that was sent, and code in it stays as it is. */
import type { ReactNode } from "react";
import { agentLabel, CHAT_AGENTS } from "../../state/chatAgents";
import { AgentIcon } from "../AgentMark/AgentMark";
import { NOT_AFTER } from "../Composer/mention";
import "./Mentions.css";

/** A fenced block or a `code` span, else an agent's name at a word's start. */
function pattern(names: readonly string[]): RegExp {
  return new RegExp(
    "```[\\s\\S]*?(?:```|$)|`[^`\\n]*`|" +
      `${NOT_AFTER}[@\\uFF20](${names.join("|")})(?![\\w/-]|\\.\\w)`,
    "g",
  );
}

export function withMentions(text: string): ReactNode {
  if (!/[@\uFF20]/.test(text)) return text;
  const agents = new Map(CHAT_AGENTS.map((agent) => [agentLabel(agent), agent]));
  const parts: ReactNode[] = [];
  let done = 0;
  for (const match of text.matchAll(pattern([...agents.keys()]))) {
    const agent = agents.get(match[1] ?? "");
    if (!agent) continue;
    parts.push(
      text.slice(done, match.index),
      <span className="mention" key={match.index}>
        <AgentIcon agent={agent} size={14} />
        {match[0]}
      </span>,
    );
    done = match.index + match[0].length;
  }
  return done ? [...parts, text.slice(done)] : text;
}
