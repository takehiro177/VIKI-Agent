import { createContext } from "react";
import type { ConversationSearchApi } from "../clients/conversations/conversationSearchApi";

export const ArtifactContext = createContext<{
  api: ConversationSearchApi;
  sessionId: string;
} | null>(null);

/** Around a reply in an earlier part of its chat: the session that holds it. */
export const PartSessionContext = createContext<string | null>(null);
