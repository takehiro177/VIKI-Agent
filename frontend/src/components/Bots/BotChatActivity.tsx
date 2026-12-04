import { type BotRow, BotsApiError } from "../../clients/messaging/botsApi";
import { reasonText } from "./botReasons";
import "./BotsView.css";

export function botErrorText(error: unknown): string {
  if (!(error instanceof BotsApiError)) return "Bots are unavailable. Refresh Bots to try again.";
  switch (error.code) {
    case "conflict":
    case "command_conflict":
    case "profile_changed":
      return "This Bot changed. Refresh Bots before trying again.";
    case "busy":
      return "This conversation is busy. Wait or stop its current turn before trying again.";
    case "workspace_restart_required":
      return "Restart VIKI Agent to use this Bot's workspace.";
    case "transcript_missing":
      return "The saved conversation source is unavailable. Start a new conversation to continue.";
    case "profile_archived":
      return "This Bot's profile is archived. Restore it in Bot settings on the Bots page to continue.";
    case "profile_missing":
      return "This Bot's profile is unavailable. Refresh Bots or choose another profile.";
    case "delivery_unavailable":
      return "Mattermost delivery is unavailable. Refresh Bots and check Messaging.";
    case "capacity":
      return "The Bot limit was reached. Remove a Bot before creating another.";
    case "intake_timeout":
      return "The request timed out. Refresh Bots before trying again.";
    default:
      return "Bots are unavailable. Refresh Bots to try again.";
  }
}

export function BotConversationHelp() {
  return (
    <details className="bots-context-help">
      <summary>Conversation history and context</summary>
      <p>
        Saved history can exceed the model's active context. Claude manages compaction when enabled
        as context fills and may lose earlier details.
      </p>
      <p>
        Profile instructions and VIKI Agent's memory rule and Bot rules go to Claude Code as its
        system prompt each time the chat starts, so compaction does not drop them. Memory is
        separate from history and uses context when loaded. In every vault each Bot has its own
        memory folder: under bot-memory/ in an ordinary vault, otherwise in VIKI Agent's data folder
        on this computer.
      </p>
      <p>New conversation starts a fresh chat and keeps the previous conversation.</p>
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
  workspace_mismatch: "This Bot uses a different workspace from the Messaging bridge.",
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
      <p className="bots-note">Bot notice decisions are separate from desktop brief statistics.</p>
    </section>
  );
}
