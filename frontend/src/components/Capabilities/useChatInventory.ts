import { useEffect, useState } from "react";
import {
  type InventoryApi,
  InventoryApiError,
  type McpServerStatus,
  type ToolInventory,
} from "../../clients/conversations/inventoryApi";
import type { AgentProvider } from "../../protocol";
import { CHAT_CAPABILITIES } from "../../state/chatAgents";
import type { ToolsInventoryChat } from "../Profiles/ToolsInventory";

export type InventoryChat = ToolsInventoryChat;

/** The chats whose inventory can be read at all. */
export const listingChats = <T extends InventoryChat>(chats: readonly T[]) =>
  chats.filter((chat) => CHAT_CAPABILITIES[chat.agent ?? "claude"].listsServers);

type Load = {
  api: InventoryApi;
  sessionId: string;
  agent: AgentProvider | undefined;
  revision: number;
} & ({ inventory: ToolInventory } | { error: string });

export const STATUS_WORDS: Record<McpServerStatus, string> = {
  connected: "Connected",
  "needs-auth": "Needs sign-in",
  failed: "Failed",
  pending: "Connecting",
  disabled: "Off",
};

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
export function useChatInventory(
  api: InventoryApi | undefined,
  chats: readonly InventoryChat[],
  preferred?: string | undefined,
) {
  const [picked, select] = useState("");
  const [shown, setShown] = useState("");
  const [revision, setRevision] = useState(0);
  const [load, setLoad] = useState<Load | null>(null);
  const running = (id: string | undefined) => chats.find((item) => item.sessionId === id);
  const chosen = running(picked);
  // `preferred` can be named after the chats are listed (a window reload), so it outranks the
  // fallback already shown. A chat that merely starts later outranks nothing.
  const chat = chosen ?? running(preferred) ?? running(shown) ?? chats.at(-1);
  // A pick ends with its chat: the same chat starting again must not swap the page.
  if (chat && picked && !chosen) select("");
  if (chat && chat.sessionId !== shown) setShown(chat.sessionId);
  const { sessionId, agent } = chat ?? {};
  useEffect(() => {
    if (!api || !sessionId) {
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
