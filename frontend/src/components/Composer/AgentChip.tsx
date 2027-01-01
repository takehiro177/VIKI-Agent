import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { type ReactElement, useState } from "react";
import { t, tf } from "../../i18n/t";
import { agentLabel, CHAT_AGENTS, type ChatAgent } from "../../state/chatAgents";
import { AgentIcon } from "../AgentMark/AgentMark";
import "./ModelChip.css";
import "./AgentChip.css";

export function AgentChip({
  agent,
  agents = CHAT_AGENTS,
  draft,
  carriesContext,
  continuationBlocked,
  disabled,
  onChoose,
}: {
  agent: ChatAgent;
  agents?: readonly ChatAgent[];
  draft: boolean;
  carriesContext: boolean;
  continuationBlocked?: string;
  disabled?: boolean;
  onChoose: (agent: ChatAgent) => void;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const alternatives = agents.filter((value) => value !== agent);
  const detail = (other: ChatAgent) =>
    continuationBlocked ??
    (carriesContext ? tf("chat.agent.continue_detail", { agent: agentLabel(other) }) : "");
  return (
    <Dropdown.Root open={open} onOpenChange={setOpen}>
      <Dropdown.Trigger
        className="agent-chip"
        aria-label={tf("chat.agent.label", { agent: agentLabel(agent) })}
        disabled={disabled}
        onClick={() => {
          if (!open) setOpen(true);
        }}
      >
        <AgentIcon agent={agent} size={14} />
        <span className="agent-chip-name">{agentLabel(agent)}</span>
        <span aria-hidden="true" className="agent-chip-caret">
          ▾
        </span>
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content className="chip-menu menu-panel" side="top" sideOffset={8} align="start">
          {draft ? (
            <>
              <Dropdown.Label className="lbl">{t("chat.agent.choose")}</Dropdown.Label>
              <Dropdown.RadioGroup value={agent}>
                {agents.map((value) => (
                  <Dropdown.RadioItem
                    key={value}
                    className={`mi${value === agent ? " on" : ""}`}
                    value={value}
                    onSelect={() => onChoose(value)}
                  >
                    <span className="chip-check" aria-hidden="true">
                      {value === agent ? "✓" : ""}
                    </span>
                    <AgentIcon agent={value} size={16} />
                    {agentLabel(value)}
                  </Dropdown.RadioItem>
                ))}
              </Dropdown.RadioGroup>
            </>
          ) : (
            alternatives.map((other) => (
              <Dropdown.Item
                key={other}
                className="mi agent-continuation"
                disabled={continuationBlocked !== undefined}
                onSelect={() => onChoose(other)}
              >
                <AgentIcon agent={other} size={16} />
                <span className="chip-model-text">
                  <span className="chip-model-label">
                    {carriesContext
                      ? t(`chat.agent.continue.${other}`)
                      : tf("chat.agent.new", { agent: agentLabel(other) })}
                  </span>
                  {detail(other) && <span className="d chip-model-desc">{detail(other)}</span>}
                </span>
              </Dropdown.Item>
            ))
          )}
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}
