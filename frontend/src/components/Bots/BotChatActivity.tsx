import { type BotRow, BotsApiError } from "../../clients/messaging/botsApi";
import { problemText } from "../Profiles/profileCopy";
import { reasonText } from "./botReasons";
import "./BotsView.css";

/** The words for a failed Bot request. `full` says which store a `capacity` refusal is about: the
 * conversations, or, for a request that makes a Bot, the Bots. */
export function botErrorText(error: unknown, full: "chats" | "bots" = "chats"): string {
  if (!(error instanceof BotsApiError)) return "Bots are unavailable.";
  switch (error.code) {
    case "conflict":
    case "command_conflict":
    case "profile_changed":
      return "This Bot changed. Try again.";
    case "busy":
      return "This Bot is working. Wait, or stop its current turn, before trying again.";
    case "workspace_restart_required":
      return "Restart VIKI Agent to use this Bot's vault.";
    case "transcript_missing":
      return "The saved conversation source is unavailable. Start a new conversation to continue.";
    case "profile_archived":
      return "This Bot's profile is archived. Restore it in Bot settings on the Bots page to continue.";
    case "profile_missing":
      return "This Bot's profile is unavailable. Choose another profile.";
    case "delivery_unavailable":
      return "Mattermost delivery is unavailable. Check Messaging.";
    case "capacity":
      return full === "bots"
        ? "The Bot limit was reached. Remove a Bot before creating another."
        : "VIKI Agent can't store another conversation.";
    case "intake_timeout":
      return "The request timed out. Try again.";
    case "provider_unavailable":
    case "workspace_missing":
    case "workspace_unavailable":
    case "profile_blocked":
    case "session_exists":
    case "app_closing":
    case "corrupt":
      return problemText(error.code);
    default:
      return "Bots are unavailable.";
  }
}

export function BotConversationHelp() {
  return (
    <details className="bots-context-help">
      <summary>Conversation history and context</summary>
      <p>
        Saved history can exceed the model's active context. The chat's agent compacts it as context
        fills and may lose earlier details.
      </p>
      <p>
        Profile instructions and VIKI Agent's Bot rules go to the agent each time the chat starts,
        so compaction does not drop them. Claude Code also gets the memory rule. Memory is separate
        from history and uses context when loaded. In every vault each Bot has its own memory
        folder: under bot-memory/ in an ordinary vault, otherwise in VIKI Agent's data folder on
        this computer.
      </p>
    </details>
  );
}

export const RECEIPT_LABELS: Record<string, string> = {
  succeeded: "Succeeded",
  failed: "Failed",
  cancelled: "Cancelled",
  expired: "Expired",
  blocked: "Blocked",
  unknown: "Unknown",
  held: "Held",
  off: "Off",
  unavailable: "Unavailable",
  sending: "Sending",
  sent: "Sent",
};
const DELIVERY_REASONS: Record<string, string> = {
  none: "",
  off: "Delivery is off.",
  held: "Held by Decision's rules.",
  not_connected: "Mattermost is not connected.",
  workspace_mismatch: "This Bot uses a different vault from the Messaging bridge.",
  stale_bot: "The Bot changed before delivery.",
  stale_consent: "Delivery consent changed before dispatch.",
  policy_changed: "The attention policy changed before dispatch.",
  app_closing: "VIKI Agent is closing.",
  send_failed: "Mattermost delivery failed.",
  send_unknown: "Mattermost delivery could not be confirmed.",
  unsupported_outcome: "This outcome is not sent to Mattermost.",
  capacity: "The delivery queue was full.",
};
export function BotDeliverySummary({
  bot,
  onOpenSession,
}: {
  bot: BotRow;
  onOpenSession(id: string): void;
}) {
  const receipt = bot.latest_delivery;
  return (
    <section className="bots-delivery-summary" aria-label="Latest routine result">
      {receipt ? (
        <>
          <p>{`Routine outcome: ${RECEIPT_LABELS[receipt.outcome]}`}</p>
          <p>{`Mattermost delivery: ${RECEIPT_LABELS[receipt.state]}`}</p>
          <p>{reasonText(receipt.reason)}</p>
          {DELIVERY_REASONS[receipt.delivery_reason] ? (
            <p>{DELIVERY_REASONS[receipt.delivery_reason]}</p>
          ) : null}
          <button
            type="button"
            className="btn alt"
            onClick={() => onOpenSession(receipt.session_id)}
          >
            Open latest run chat
          </button>
        </>
      ) : (
        <p>No routine delivery result yet.</p>
      )}
    </section>
  );
}
