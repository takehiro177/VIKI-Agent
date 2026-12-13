import * as Dropdown from "@radix-ui/react-dropdown-menu";
import { type ReactElement, useState } from "react";
import { t, tf } from "../../i18n/t";
import { AgentIcon } from "../AgentMark/AgentMark";
import "./ModelChip.css";
import "./AgentChip.css";

export type ChatAgent = "claude" | "codex";

export const agentLabel = (agent: ChatAgent): string =>
  t(agent === "codex" ? "codex.agent" : "codex.claude");

export function AgentChip({
  agent,
  draft,
  carriesContext,
  disabled,
  onChoose,
}: {
  agent: ChatAgent;
  draft: boolean;
  carriesContext: boolean;
  disabled?: boolean;
  onChoose: (agent: ChatAgent) => void;
}): ReactElement {
  const [open, setOpen] = useState(false);
  const other = agent === "codex" ? "claude" : "codex";
  return (
    <Dropdown.Root open={open} onOpenChange={setOpen}>
      <Dropdown.Trigger
        className="agent-chip"
        aria-label={tf("codex.agent.label", { agent: agentLabel(agent) })}
        disabled={disabled}
        onClick={() => {
          if (!open) setOpen(true);
        }}
      >
        <AgentIcon agent={agent} size={14} />
        <span>{agentLabel(agent)}</span>
        <span aria-hidden="true" className="agent-chip-caret">
          ▾
        </span>
      </Dropdown.Trigger>
      <Dropdown.Portal>
        <Dropdown.Content className="chip-menu menu-panel" side="top" sideOffset={8} align="start">
          {draft ? (
            <>
              <Dropdown.Label className="lbl">{t("codex.agent.choose")}</Dropdown.Label>
              <Dropdown.RadioGroup value={agent}>
                {(["claude", "codex"] as const).map((value) => (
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
            <Dropdown.Item className="mi" onSelect={() => onChoose(other)}>
              <AgentIcon agent={other} size={16} />
              <span className="chip-model-text">
                <span className="chip-model-label">
                  {carriesContext
                    ? t(`codex.agent.continue.${other}`)
                    : tf("codex.agent.new", { agent: agentLabel(other) })}
                </span>
                {carriesContext && (
                  <span className="d chip-model-desc">{t("codex.agent.continue_detail")}</span>
                )}
              </span>
            </Dropdown.Item>
          )}
        </Dropdown.Content>
      </Dropdown.Portal>
    </Dropdown.Root>
  );
}
