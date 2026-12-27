/**
 * The decision inbox's items: every open card, in every tracked session, derived from the view
 * snapshot. Pure state — no React, no I/O — so the inbox and the card column can share one
 * source of what is still open and what this window knows about it.
 */
import type { PermissionRequestedData } from "../protocol";
import type { VaultProposalItem } from "./decisionsApi";
import type { Card, SessionView } from "./view";

const RESOURCE_LIMIT = 200;

/** A native permission or question card, reachable from any tracked session. */
export interface NativeDecision {
  kind: "permission" | "question";
  id: string;
  origin: { workspace_id: string | null; session_id: string; turn_id: string };
  revision: string;
  provider: "Claude Code" | "Codex";
  /** Who asks: the card's own agent, else the chat's Bot; null is the assistant. */
  actor: string | null;
  action: string;
  resource: string;
  inline: boolean;
  card: Card;
}

/** What the inbox holds: native cards derived from the view snapshot, plus the vault proposals
 * the decisions route returns. `collectDecisions` yields only the native kind. */
export type DecisionItem = NativeDecision | VaultProposalItem;

export function hasRequestPreview(request: PermissionRequestedData): boolean {
  return request.host_command !== undefined || request.file_change !== undefined;
}

export function canAnswerFromSummary(request: PermissionRequestedData): boolean {
  return request.kind === "tool" && !hasRequestPreview(request);
}

/** Cuts to at most 200 code points without splitting a surrogate pair. */
function cutResource(value: string): string {
  if (value.length <= RESOURCE_LIMIT) return value;
  const points: string[] = [];
  for (const point of value) {
    if (points.length === RESOURCE_LIMIT) return `${points.slice(0, -1).join("")}…`;
    points.push(point);
  }
  return value;
}

/** Walks every open, tracked session's cards in object then arrival order, deriving one item per
 * card that carries a native request. Closed requests never reach here: the reducer removes
 * their cards. */
export function collectDecisions(
  sessions: Readonly<Record<string, SessionView>>,
  workspaceId: string | null,
  botNameOf?: (sessionId: string) => string | null,
): NativeDecision[] {
  const items: NativeDecision[] = [];
  for (const [sessionId, view] of Object.entries(sessions)) {
    if (view.closed || !view.generation) continue;
    for (const card of view.cards) {
      const nativeRequest = card.nativeRequest;
      if (!nativeRequest) continue;
      const agent = card.kind === "permission" ? card.data.agent : "";
      const actor = agent || (botNameOf?.(sessionId) ?? null);
      const action = card.kind === "permission" ? card.data.tool : "AskUserQuestion";
      const resource =
        card.kind === "permission" ? card.data.summary : (card.data.questions[0]?.question ?? "");
      // Both providers can send file previews. Claude Code omits the provider
      // on session.started. Keep the older preview hint only until a session is known.
      const provider = view.provider ?? view.info?.provider;
      const isCodex =
        provider === "codex" ||
        (provider === undefined &&
          view.info === null &&
          card.kind === "permission" &&
          hasRequestPreview(card.data));
      items.push({
        kind: card.kind,
        id: `${sessionId}:${card.data.tool_use_id}`,
        origin: {
          workspace_id: workspaceId,
          session_id: sessionId,
          turn_id: nativeRequest.turn_id,
        },
        revision: nativeRequest.request_id,
        provider: isCodex ? "Codex" : "Claude Code",
        actor,
        action,
        resource: cutResource(
          resource || (action === "ExitPlanMode" ? "Proceed with this plan?" : ""),
        ),
        inline: card.kind === "permission" && canAnswerFromSummary(card.data),
        card,
      });
    }
  }
  return items;
}
