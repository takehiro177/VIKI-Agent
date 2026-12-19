import { useEffect, useState } from "react";
import {
  type InventoryApi,
  InventoryApiError,
  type ToolInventory,
} from "../../clients/conversations/inventoryApi";
import type { AgentProvider } from "../../protocol";
import type { ToolsInventoryChat } from "../Profiles/ToolsInventory";

export type InventoryChat = ToolsInventoryChat & { agent?: AgentProvider | undefined };

type Load = {
  api: InventoryApi;
  sessionId: string;
  agent: AgentProvider | undefined;
  revision: number;
} & ({ inventory: ToolInventory } | { error: string });

function failure(error: unknown) {
  if (error instanceof InventoryApiError) {
    switch (error.code) {
      case "not_running":
        return "This chat is not running.";
      case "not_found":
        return "This chat is no longer open.";
      case "timeout":
        return "The inventory request timed out.";
      case "overloaded":
        return "Inventory is busy. Try refreshing later.";
    }
  }
  return "The chat inventory is unavailable.";
}

/** Skills, Tools and Plugins share one observation. A handoff can change the
 * provider while leaving the session ID intact. */
export function useChatInventory(api: InventoryApi | undefined, chats: readonly InventoryChat[]) {
  const [selected, select] = useState("");
  const [revision, setRevision] = useState(0);
  const [load, setLoad] = useState<Load | null>(null);
  const chat = chats.find((item) => item.sessionId === selected);
  const { sessionId, agent } = chat ?? {};
  useEffect(() => {
    if (!api || !sessionId) {
      select("");
      setLoad(null);
      return;
    }
    const controller = new AbortController();
    const owner = { api, sessionId, agent, revision };
    setLoad(null);
    void api.get(sessionId, controller.signal).then(
      (inventory) => {
        if (!controller.signal.aborted) setLoad({ ...owner, inventory });
      },
      (error: unknown) => {
        if (!controller.signal.aborted) setLoad({ ...owner, error: failure(error) });
      },
    );
    return () => controller.abort();
  }, [api, sessionId, agent, revision]);
  const current =
    load !== null &&
    load.api === api &&
    load.sessionId === sessionId &&
    load.agent === agent &&
    load.revision === revision
      ? load
      : null;
  return { chat, select, current, refresh: () => setRevision((value) => value + 1) };
}
