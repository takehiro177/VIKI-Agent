/** The mark that leads a row or tab: who does the work. A coding agent's own site icon, the
 * terminal glyph for the plain shell, or a letter tile where there
 * is no icon (an agent without one, a chat on a saved model connection). Every mark is decorative:
 * the name beside it carries the meaning, so it adds nothing to an accessible name. */

import type { ReactElement } from "react";
import type { AgentProvider } from "../../protocol";
import { CHAT_CAPABILITIES } from "../../state/chatAgents";
import { Icon } from "../Icon/Icon";
import { AGENT_ICON_DIR, agentIconFiles, SHELL_ID } from "./agentIcons";
import { isConnectionModel } from "./chatModel";
import "./AgentMark.css";

export type MarkSize = 14 | 16 | 20;

function Picture({ file, size, className }: { file: string; size: MarkSize; className: string }) {
  return (
    <img
      className={className}
      src={`${AGENT_ICON_DIR}${file}`}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
      draggable={false}
    />
  );
}

/** Agent `agent` (a roster id, or "shell"). `label` names the letter tile of an id with no icon. */
export function AgentIcon({
  agent,
  label,
  size = 16,
}: {
  agent: string;
  label?: string;
  size?: MarkSize;
}): ReactElement {
  if (agent === SHELL_ID) return <Icon name="terminal" size={size} />;
  const files = agentIconFiles(agent);
  if (!files) return <LetterTile name={label ?? agent} size={size} />;
  if (!files.dark) return <Picture file={files.light} size={size} className="agent-icon" />;
  // Both files load; the theme's CSS shows one, so a theme change needs no re-render.
  return (
    <span className="agent-icon-pair" data-size={size} aria-hidden="true">
      <Picture file={files.light} size={size} className="agent-icon agent-icon-light" />
      <Picture file={files.dark} size={size} className="agent-icon agent-icon-dark" />
    </span>
  );
}

/** The first letter of `name`, upper-cased, in a small rounded tile ("?" for an empty name). */
export function LetterTile({ name, size = 16 }: { name: string; size?: MarkSize }): ReactElement {
  const first = Array.from(name.trim())[0] ?? "?";
  return (
    <span className="mark-tile" data-size={size} aria-hidden="true">
      {first.toLocaleUpperCase()}
    </span>
  );
}

/** Ordinary chats use their provider mark. A custom model uses the saved connection's initial. */
export function ChatMark({
  model,
  connection,
  provider = "claude",
  size = 14,
}: {
  model: string | null | undefined;
  connection?: string | null;
  provider?: AgentProvider;
  size?: MarkSize;
}): ReactElement {
  if (CHAT_CAPABILITIES[provider].connectedModels && model && isConnectionModel(model)) {
    const tail = model.split("/").slice(2).join("/");
    return <LetterTile name={connection || tail} size={size} />;
  }
  return <AgentIcon agent={provider} size={size} />;
}
