import { useEffect, useRef, useState } from "react";
import { type RootsApi, RootsApiError } from "../clients/code/rootsApi";
import type { DurableApi } from "../clients/conversations/durableApi";
import { t } from "../i18n/t";
import type { ChatAgent, ContinuationPlace } from "./chatAgents";
import { canChangeAgent, chatHandoff, fitContinuation } from "./chatHandoff";
import { type EditorStore, trimTrailingNewlines } from "./editors";
import { noteRoot } from "./sessionRoots";
import type { SessionView } from "./view";
import type { Viki } from "./viki";

interface Link {
  parent: string;
  title: string;
  generation: string;
  seq: number;
}

export interface SwitchDraft {
  agent: ChatAgent;
  /** An unsent switch reads fresh defaults and holds choices independently of its source. */
  key: string;
}

interface Switch {
  source: SessionView;
  sourceAgent: ChatAgent;
  title: string;
  text: string;
  place: ContinuationPlace;
  rootsApi: RootsApi | undefined;
  writableVault: boolean;
  current: () => boolean;
  savePreferences?: (id: string) => Promise<boolean>;
  onOpen: (id: string) => void;
}

export function switchBlocked(source: SessionView, place: ContinuationPlace) {
  if (!canChangeAgent(source)) return t("chat.agent.wait");
  if (
    !source.turns.findLast(
      (turn) =>
        turn.earlier || (turn.status === "success" && turn.user && !turn.userCut && !turn.steered),
    )
  )
    return t("chat.agent.no_context");
  if (place.kind === "unavailable") return t(`chat.agent.continue.${place.kind}`);
  return undefined;
}

export function noteMode(mode: string) {
  if (mode === "manual") return "default";
  if (mode === "read-only") return "plan";
  return mode === "auto" || mode === "default" || mode === "acceptEdits" || mode === "plan"
    ? mode
    : null;
}

/** Either agent's control receipt can beat the status stream. Only an explicit mode
 * report confirms or contradicts the choice. Ignore unrelated activity while waiting. */
export async function confirmMode(
  viki: Viki,
  id: string,
  mode: string,
  grantVault = false,
): Promise<boolean> {
  const view = () => viki.store.getSnapshot().sessions[id];
  const before = view();
  if (!before?.synced || before.closed) return false;
  const matches = (current: SessionView) =>
    noteMode(current.mode) === mode && (!grantVault || current.codexVaultAccess?.enabled === true);
  if (matches(before)) return true;
  const status = grantVault
    ? await viki.actions.setVaultEdits(id, true, mode)
    : await viki.actions.setMode(id, mode);
  if (status === "rejected" || (grantVault && status !== "applied")) return false;
  return new Promise((resolve) => {
    const finish = (matches: boolean) => {
      clearTimeout(timer);
      unsubscribe();
      resolve(matches);
    };
    const check = () => {
      const current = view();
      if (
        !current?.synced ||
        current.closed ||
        current.error ||
        current.generation !== before.generation ||
        current.requestId !== before.requestId
      )
        finish(false);
      else if (matches(current)) finish(true);
      else if (
        ((current.modeSeq ?? 0) > before.seq || current.mode !== before.mode) &&
        noteMode(current.mode) !== mode
      )
        finish(false);
    };
    const unsubscribe = viki.store.subscribe(check);
    const timer = setTimeout(() => finish(false), 30_000);
    check();
  });
}

function clearIfUnchanged(editors: EditorStore, id: string, text: string) {
  const entry = editors.getSnapshot().editors[id];
  if (
    !entry ||
    entry.text !== text ||
    entry.attachments.length ||
    entry.pendingCommand ||
    entry.conflictRevision !== null ||
    entry.submitting
  )
    return;
  editors.edit(id, "");
  void editors.flush(id);
}

/** Only an explicit send allocates the destination. Leave an undelivered message on the
 * source, and keep uncertain command IDs attached to their original destination. */
export function useChatSwitch(viki: Viki, editors: EditorStore, durable: DurableApi) {
  const [continuations, setLinks] = useState<ReadonlyMap<string, Link>>(() => new Map());
  const [nextAgents, setAgents] = useState<ReadonlyMap<string, SwitchDraft>>(() => new Map());
  const [switching, setSwitching] = useState<ReadonlySet<string>>(() => new Set());
  const awaiting = useRef(new Map<string, { parent: string; generation: string; text: string }>());

  // The durable service can acknowledge a slow start before it emits the first turn.
  // Leave the source recoverable until the echo arrives. Never re-post on a notification.
  useEffect(
    () =>
      viki.store.subscribe(() => {
        if (!awaiting.current.size) return;
        const { sessions } = viki.store.getSnapshot();
        for (const [id, held] of awaiting.current) {
          const target = sessions[id];
          if (!target || target.generation !== held.generation || target.error || target.closed)
            awaiting.current.delete(id);
          else if (target.turns.some((turn) => turn.earlier)) {
            awaiting.current.delete(id);
            clearIfUnchanged(editors, held.parent, held.text);
          }
        }
      }),
    [editors, viki],
  );

  function choose(id: string, draft: SwitchDraft | null) {
    setAgents((previous) => {
      const next = new Map(previous);
      if (draft) next.set(id, draft);
      else next.delete(id);
      return next;
    });
  }

  async function send(request: Switch) {
    const { source, title, text, place, rootsApi, current } = request;
    const id = source.sessionId;
    const original = editors.getSnapshot().editors[id];
    const refused = (note: string) => ({ note }) as const;
    const failed = () => refused(t("chat.agent.failed"));
    const earlier = chatHandoff(source, request.sourceAgent);
    if (!earlier) return refused(t("chat.agent.no_context"));
    const continuation = fitContinuation(earlier, text);
    if (!continuation) return refused(t("chat.agent.too_long"));
    if (place.kind !== "vault" && place.kind !== "project")
      return refused(t(`chat.agent.continue.${place.kind}`));
    const keepMode = place.kind === "project" || request.writableVault;
    // A revoked protected chat must not hand off a writable default to Claude Code.
    const mode = keepMode
      ? source.codexVaultAccess?.enabled === false
        ? "plan"
        : noteMode(source.mode)
      : null;
    if (keepMode && !mode) return refused(t("chat.agent.mode_failed"));
    const targetId = crypto.randomUUID();
    if (!editors.capacityAvailable(targetId)) return failed();
    const view = () => viki.store.getSnapshot().sessions[targetId];
    const stillHere = () => {
      const live = viki.store.getSnapshot().sessions[id];
      return (
        current() &&
        live?.generation === source.generation &&
        live?.seq === source.seq &&
        live.synced &&
        !live.closed
      );
    };
    setSwitching((previous) => new Set(previous).add(id));
    let retain = false;
    let openedGeneration: string | undefined;
    let staged = false;
    try {
      if (place.kind === "project") {
        const recorded = place.root.additional_workspace_ids?.length
          ? await rootsApi?.copyForContinuation?.(targetId, id)
          : await rootsApi?.record({
              session_id: targetId,
              workspace_id: place.root.workspace_id,
              worktree_id: place.root.worktree_id,
            });
        if (
          recorded?.session_id !== targetId ||
          recorded.workspace_id !== place.root.workspace_id ||
          recorded.worktree_id !== place.root.worktree_id ||
          JSON.stringify(recorded.additional_workspace_ids ?? []) !==
            JSON.stringify(place.root.additional_workspace_ids ?? []) ||
          JSON.stringify(recorded.additional_worktree_ids ?? []) !==
            JSON.stringify(place.root.additional_worktree_ids ?? [])
        )
          return refused(t("chat.agent.continue.unavailable"));
        noteRoot(recorded);
      }
      if (!stillHere()) return failed();
      if (request.savePreferences) {
        if (!(await request.savePreferences(targetId)) || !stillHere()) return failed();
      }
      request.onOpen(targetId);
      const target = await viki.actions.prepareTarget(targetId);
      openedGeneration = target?.generation;
      if (target?.session_id !== targetId || !stillHere() || view()?.error) return failed();
      if (mode && !(await confirmMode(viki, targetId, mode)))
        return refused(t("chat.agent.mode_failed"));
      const admit = () => {
        const live = view();
        return (
          stillHere() &&
          live?.generation === target.generation &&
          live.synced &&
          !live.closed &&
          !live.error &&
          !live.turns.length &&
          (!mode || noteMode(live.mode) === mode)
        );
      };
      if (!admit()) return failed();
      await editors.ensure(targetId);
      const draft = editors.getSnapshot().editors[targetId];
      if (!admit() || !draft || draft.status !== "saved" || draft.text || draft.attachments.length)
        return failed();
      editors.edit(targetId, text);
      staged = true;
      let receipt = await editors.submit(targetId, target.generation, text, [], [], admit, {
        continuation,
      });
      if (!receipt && !editors.getSnapshot().editors[targetId]?.pendingCommand) return failed();
      if (receipt?.state === "accepted" && !view()?.turns.length) {
        // A single read catches a failed start that settled during the draft clear.
        receipt = await durable.getCommand(receipt.command_id).catch(() => receipt);
      }
      if (receipt?.state === "not_dispatched") {
        editors.releaseCompleted(targetId, receipt.command_id);
        return failed();
      }
      retain = true;
      if (original && trimTrailingNewlines(original.text) === text) {
        if (view()?.turns.some((turn) => turn.earlier) || receipt?.reason === "native_unconfirmed")
          clearIfUnchanged(editors, id, original.text);
        else
          awaiting.current.set(targetId, {
            parent: id,
            generation: target.generation,
            text: original.text,
          });
      }
      choose(id, null);
      setLinks((previous) =>
        new Map(previous).set(targetId, {
          parent: id,
          title,
          generation: continuation.generation,
          seq: source.seq,
        }),
      );
      return { targetId, accepted: Boolean(receipt) };
    } catch (error) {
      if (error instanceof RootsApiError) return refused(t("chat.agent.continue.unavailable"));
      return failed();
    } finally {
      // A refused or stale switch must not leave a second draft or an idle Claude process.
      const unused = view();
      if (
        !retain &&
        unused &&
        !unused.turns.length &&
        !unused.cards.length &&
        (unused.openRefused || unused.generation === openedGeneration)
      ) {
        if (staged) clearIfUnchanged(editors, targetId, text);
        if (unused.synced || unused.openRefused) void viki.actions.closeSession(targetId);
      }
      setSwitching((previous) => {
        const next = new Set(previous);
        next.delete(id);
        return next;
      });
    }
  }

  return { continuations, nextAgents, switching, choose, send };
}
