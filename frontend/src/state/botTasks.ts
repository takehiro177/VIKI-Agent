/** Starts one task thread per message, each a fresh Bot session (a caller-claimed id when
 * `sessionIds` names one for it, else a random one). Stops at the first failure; sessions
 * already started keep running. No retry, no queue. */
import type { BotRow } from "../clients/messaging/botsApi";
import type {
  PreparedProfilePreview,
  ProfileLaunchApi,
} from "../clients/profiles/profileLaunchApi";
import type { EditorStore } from "./editors";

export interface TaskThreadDeps {
  launch: Pick<ProfileLaunchApi, "prepare">;
  actions: {
    openExistingSession(sessionId: string): void;
    prepareTarget(sessionId: string): Promise<{ session_id: string; generation: string } | null>;
  };
  editors: Pick<EditorStore, "ensure" | "edit" | "submit" | "getSnapshot">;
  onPrepared(preview: PreparedProfilePreview): void;
  /** Awaited after the draft is set and before it is submitted; a throw ends that thread
   * `unavailable` with nothing sent. */
  beforeSend?(sessionId: string): Promise<void>;
}

export async function startTaskThreads(
  deps: TaskThreadDeps,
  bot: BotRow,
  messages: readonly string[],
  signal: AbortSignal,
  sessionIds?: readonly string[],
): Promise<{ started: string[]; failed: string | null }> {
  const started: string[] = [];
  for (const [index, message] of messages.entries()) {
    try {
      if (signal.aborted) return { started, failed: "cancelled" };
      if (!bot.profile || bot.profile.archived) return { started, failed: "unavailable" };
      const sessionId = sessionIds?.[index] ?? crypto.randomUUID();
      const preview = await deps.launch.prepare(
        bot.profile_id,
        crypto.randomUUID(),
        sessionId,
        bot.profile.revision,
        bot.workspace_id,
        signal,
        bot.bot_id,
      );
      if (
        !("session_id" in preview) ||
        !preview.launchable ||
        preview.session_id !== sessionId ||
        preview.profile_id !== bot.profile_id ||
        preview.profile_revision !== bot.profile.revision ||
        preview.workspace_id !== bot.workspace_id
      )
        return { started, failed: "launch_blocked" };
      deps.onPrepared(preview);
      deps.actions.openExistingSession(sessionId);
      const target = await deps.actions.prepareTarget(sessionId);
      if (!target) return { started, failed: "unavailable" };
      await deps.editors.ensure(sessionId);
      const draft = deps.editors.getSnapshot().editors[sessionId];
      if (
        draft?.status !== "saved" ||
        draft.pendingCommand ||
        draft.attachments.length ||
        draft.text !== preview.draft.text
      )
        return { started, failed: "draft_exists" };
      const text = draft.text ? `${draft.text}\n\n${message}` : message;
      deps.editors.edit(sessionId, text);
      await deps.beforeSend?.(sessionId);
      const receipt = await deps.editors.submit(sessionId, target.generation, text);
      if (
        receipt?.session_id !== sessionId ||
        receipt.generation !== target.generation ||
        (receipt.state !== "accepted" && receipt.state !== "dispatching")
      )
        return { started, failed: "not_sent" };
      started.push(sessionId);
    } catch {
      return { started, failed: signal.aborted ? "cancelled" : "unavailable" };
    }
  }
  return { started, failed: null };
}
