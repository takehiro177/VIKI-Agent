import { useLayoutEffect, useMemo, useState } from "react";
import {
  type InventoryApi,
  isSkillName,
  type SkillScope,
  type ToolInventory,
} from "../../clients/conversations/inventoryApi";
import type { Command } from "../../protocol";
import { CHAT_CAPABILITIES } from "../../state/chatAgents";
import { menuCommands } from "../../state/rows";

export interface SkillSource extends SkillScope {
  load: NonNullable<InventoryApi["skills"]>;
}

interface SkillResult {
  scope: SkillScope;
  commands: Command[];
  status: "ready" | "partial" | "unavailable";
}

function skillCommands(scope: SkillScope, inventory: ToolInventory | null): SkillResult {
  if (!inventory?.skills) return { scope, commands: [], status: "unavailable" };
  const details = new Map(inventory.skill_details?.rows.map((row) => [row.name, row.description]));
  const commands = [...new Set(inventory.skills)].filter(isSkillName).map((name) => ({
    name,
    description: details.get(name) ?? "",
    argument_hint: "",
    skill: true,
  }));
  return {
    scope,
    commands:
      CHAT_CAPABILITIES[scope.agent].skills === "commands" ? menuCommands(commands) : commands,
    status: inventory.skill_details?.partial ? "partial" : "ready",
  };
}

/** One read per opening, independent of the filter. Retain known command names after
 * picking so the excerpt and steer guards still recognize the draft. */
export function useSlashSkills(source: SkillSource | undefined, open: boolean) {
  const { load, sessionId, agent, projectId, account } = source ?? {};
  const scope = useMemo(
    () => (sessionId && agent ? { sessionId, agent, projectId, account } : undefined),
    [sessionId, agent, projectId, account],
  );
  const [result, setResult] = useState<SkillResult>();
  useLayoutEffect(() => {
    if (!open || !scope || !load) return;
    setResult(undefined);
    const controller = new AbortController();
    const { signal } = controller;
    const finish = (inventory: ToolInventory | null) => {
      if (!signal.aborted) setResult(skillCommands(scope, inventory));
    };
    load(scope, signal).then(finish, () => finish(null));
    return () => controller.abort();
  }, [open, scope, load]);
  return result?.scope === scope ? result : undefined;
}
