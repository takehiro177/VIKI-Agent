/** The `@` menu: the agents this chat can hand work to. It opens and closes like the `/` menu and
 * takes the same keys (menuKeys.ts), and Tab. A greyed row is never highlighted. The message box
 * keeps the focus, so it hears the highlighted row through `aria-activedescendant`. */
import { type ReactElement, useEffect, useRef, useState } from "react";
import { t, tf } from "../../i18n/t";
import { agentLabel, type ChatAgent } from "../../state/chatAgents";
import { AgentIcon } from "../AgentMark/AgentMark";
import type { MentionAgent } from "./mention";
import { useMenuKeys } from "./menuKeys";
import "./SlashMenu.css";
import "./MentionMenu.css";

export function MentionMenu({
  id,
  own,
  agents,
  onPick,
  onClose,
  onActive,
}: {
  id: string;
  /** The chat's own agent. */
  own: ChatAgent | undefined;
  /** The rows that match what was typed; at least one. */
  agents: readonly MentionAgent[];
  onPick: (agent: ChatAgent) => void;
  onClose: () => void;
  onActive: (optionId: string | undefined) => void;
}): ReactElement {
  const menuRef = useRef<HTMLDivElement>(null);
  const ready = agents.filter((row) => row.blocked === undefined);
  const [chosen, setChosen] = useState<ChatAgent>();
  // By agent, not by place: a row that goes away or turns grey hands on to the first one.
  const on = (ready.find((row) => row.agent === chosen) ?? ready[0])?.agent;
  const activeId = on ? `${id}-${on}` : undefined;
  useEffect(() => {
    onActive(activeId);
    return () => onActive(undefined);
  }, [activeId, onActive]);

  useMenuKeys({
    menuRef,
    onMove: (step) => {
      const at = ready.findIndex((row) => row.agent === on);
      setChosen(ready[(at + step + ready.length) % ready.length]?.agent);
    },
    onPick: on ? () => onPick(on) : undefined,
    onClose,
    tabPicks: true,
  });

  return (
    <div
      ref={menuRef}
      id={id}
      role="listbox"
      aria-label={t("chat.agent.mention.label")}
      className="menu menu-panel mention-menu"
    >
      {agents.map(({ agent, blocked }) => (
        <button
          type="button"
          role="option"
          id={`${id}-${agent}`}
          key={agent}
          tabIndex={-1}
          aria-selected={agent === on}
          aria-disabled={blocked !== undefined}
          className={`mi${agent === on ? " on" : ""}`}
          // The message box keeps the focus and its caret.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            if (blocked === undefined) onPick(agent);
          }}
        >
          <AgentIcon agent={agent} size={16} />
          <span className="mention-name">{agentLabel(agent)}</span>
          <span className="d">
            {blocked ??
              tf(agent === own ? "chat.agent.mention.hand_same" : "chat.agent.mention.hand", {
                agent: agentLabel(agent),
              })}
          </span>
        </button>
      ))}
    </div>
  );
}
