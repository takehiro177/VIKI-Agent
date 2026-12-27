import { useEffect, useRef, useState } from "react";
import { type RootsApi, RootsApiError } from "../clients/code/rootsApi";
import type { CommandReceipt, DurableApi } from "../clients/conversations/durableApi";
import { t, tf } from "../i18n/t";
import type { ChatPart } from "../protocol";
import { agentLabel, type ChatAgent, type ContinuationPlace } from "./chatAgents";
import { canChangeAgent, carriesContext } from "./chatHandoff";
import type { AgentChange } from "./chatParts";
import { type EditorStore, trimTrailingNewlines } from "./editors";
import { OUTGOING_CHECK_MS } from "./outgoing";
import { noteRoot } from "./sessionRoots";
import type { ChatPartsOfWindow } from "./useChatParts";
import type { SessionView, Turn } from "./view";
import type { Viki } from "./viki";

export interface SwitchDraft {
  agent: ChatAgent;
  /** An unsent switch reads fresh defaults and holds choices independently of its source. */
  key: string;
  /** The agent wrote in this chat before, in the session `key`: the chat goes back to it, with
   * the choices it has. */
  back: boolean;
}

interface Switch {
  source: SessionView;
  draft: SwitchDraft;
  change: AgentChange;
  text: string;
  place: ContinuationPlace;
  rootsApi: RootsApi | undefined;
  mode: string | undefined;
  current: () => boolean;
  savePreferences?: (id: string) => Promise<boolean>;
  /** Starts the new agent's session. */
  onOpen: (id: string) => void;
  /** The message went out, and the chat goes on in `id`: called with the update that shows it. */
  onSent: (id: string) => void;
}

/** `null`: the agent's earlier session could not go on. */
type Outcome = { note: string } | { targetId: string } | null;

export function switchBlocked(source: SessionView, place: ContinuationPlace) {
  if (place.kind === "handed") return t(`chat.agent.continue.${place.kind}`);
  if (!canChangeAgent(source)) return t("chat.agent.wait");
  // They end with the session that the chat leaves, and their results with them.
  if (source.background) return t("chat.agent.background");
  if (!source.turns.some((turn) => turn.earlier || carriesContext(turn)))
    return t("chat.agent.no_context");
  if (place.kind === "unavailable") return t(`chat.agent.continue.${place.kind}`);
  return undefined;
}

/** How long the record of a message that went out may be ahead of the message itself. */
const ECHO_MS = 1000;
/** How often a message without a record goes out again, under the same id. */
const TRIES = 4;
/** How long typed words wait for the messages of the session they go along to. */
const READ_MS = 10_000;

/** What a person reads of a turn. */
function words(turn: Turn | undefined): string {
  const text = turn?.blocks.filter((block) => block.kind === "text");
  return JSON.stringify([turn?.id, turn?.status, turn?.user?.text, text]);
}

export function reportedMode(mode: string) {
  return mode === "manual" ? "default" : mode;
}

/** Either agent's control receipt can beat the status stream. Only an explicit mode
 * report confirms or contradicts the choice. Ignore unrelated activity while waiting. */
export async function confirmMode(viki: Viki, id: string, mode: string): Promise<boolean> {
  const view = () => viki.store.getSnapshot().sessions[id];
  const before = view();
  if (!before?.synced || before.closed) return false;
  const matches = (current: SessionView) => reportedMode(current.mode) === mode;
  if (matches(before)) return true;
  const status = await viki.actions.setMode(id, mode);
  if (status === "rejected") return false;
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
        // Status retains the previous error. A new event gets its own object, even for the same message.
        (current.error && current.error !== before.error) ||
        current.generation !== before.generation ||
        current.requestId !== before.requestId
      )
        finish(false);
      else if (matches(current)) finish(true);
      else if (
        ((current.modeSeq ?? 0) > before.seq || current.mode !== before.mode) &&
        reportedMode(current.mode) !== mode
      )
        finish(false);
    };
    const unsubscribe = viki.store.subscribe(check);
    const timer = setTimeout(() => finish(false), 30_000);
    check();
  });
}

/** Once `check` holds, or after `ms`. */
function until(viki: Viki, check: () => boolean, ms: number): Promise<void> {
  if (check()) return Promise.resolve();
  return new Promise((resolve) => {
    const finish = () => {
      clearTimeout(timer);
      unsubscribe();
      resolve();
    };
    const unsubscribe = viki.store.subscribe(() => {
      if (check()) finish();
    });
    const timer = setTimeout(finish, ms);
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

/** A draft goes along with its chat. The words just sent do not. */
function carryDraft(editors: EditorStore, from: string, to: string, sent: string) {
  const text = editors.getSnapshot().editors[from]?.text ?? "";
  editors.edit(to, trimTrailingNewlines(text) === sent ? "" : text);
  clearIfUnchanged(editors, from, text);
}

const newestMark = (view: SessionView | undefined) =>
  view?.turns.findLast((turn) => turn.earlier && !turn.history)?.id;

const cannotOpen = (view: SessionView | undefined) =>
  Boolean(view?.openRefused) || view?.historyError === "transcript_missing";

/** Only an explicit send allocates the destination. Leave an undelivered message on the
 * source, and keep uncertain command IDs attached to their original destination. */
export function useChatSwitch(
  viki: Viki,
  editors: EditorStore,
  durable: DurableApi,
  chats: Pick<ChatPartsOfWindow, "partsOf" | "changed">,
) {
  const [nextAgents, setAgents] = useState<ReadonlyMap<string, SwitchDraft>>(() => new Map());
  /** The change that each chat's message is making right now. */
  const [switching, setSwitching] = useState<ReadonlyMap<string, AgentChange>>(() => new Map());
  /** Commands whose message shows in its chat. Their record never says more than "unconfirmed". */
  const [delivered, setDelivered] = useState<ReadonlySet<string>>(() => new Set());
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  function choose(id: string, draft: SwitchDraft | null) {
    setAgents((previous) => {
      const next = new Map(previous);
      if (draft) next.set(id, draft);
      else next.delete(id);
      return next;
    });
  }
  const freshDraft = (agent: ChatAgent) => ({ agent, key: crypto.randomUUID(), back: false });

  /** The chat's next message goes to `agent`: in its own session if it wrote here before. */
  function draftFor(id: string, agent: ChatAgent): SwitchDraft {
    const own = chats.partsOf(id)?.findLast((part) => part.provider === agent);
    if (!own) return freshDraft(agent);
    viki.actions.openExistingSession(own.session_id);
    return { agent, key: own.session_id, back: true };
  }
  // One that cannot be opened: its agent starts anew, and the message box shows that at once.
  useEffect(() => {
    const { sessions } = viki.store.getSnapshot();
    for (const [id, { agent, key, back }] of nextAgents)
      if (back && !switching.has(id) && cannotOpen(sessions[key])) choose(id, freshDraft(agent));
  });

  /** The chat of `from` goes on in `to` without a send of this window's: another window changed
   * the agent, or a message from before a reload did. Words typed here go along, unless they are
   * that message, under what another window typed in the box of `to`. That box was hidden here,
   * and may still wait for the message. */
  async function follow(from: string, to: string): Promise<void> {
    if (switching.has(from)) return;
    const box = (id: string) => editors.getSnapshot().editors[id];
    const view = () => viki.store.getSnapshot().sessions[to];
    const message = () => view()?.turns.findLast((turn) => turn.earlier)?.user?.text;
    const read = () => {
      const { openRefused, historyError, historyCursor, synced } = view() ?? {};
      const known = message() !== undefined || (synced && historyCursor !== undefined);
      return Boolean(known || openRefused || historyError);
    };
    const words = box(from)?.text ?? "";
    await editors.ensure(to);
    if (box(to)?.pendingCommand) {
      await editors.recoverPending(to);
      editors.releaseAccepted(to);
    }
    if (words || box(to)?.text) await until(viki, read, READ_MS);
    const sent = message();
    const held = box(to)?.text ?? "";
    const rest = [held, held === words ? "" : words]
      .filter((text) => text && trimTrailingNewlines(text) !== sent)
      .join("\n\n");
    if (rest !== held) editors.edit(to, rest);
    if (words) clearIfUnchanged(editors, from, words);
  }

  function setChange(id: string, change: AgentChange | null) {
    setSwitching((previous) => {
      const next = new Map(previous);
      if (change) next.set(id, change);
      else next.delete(id);
      return next;
    });
  }

  async function send(request: Switch): Promise<NonNullable<Outcome>> {
    const { source, draft, change, place } = request;
    const id = source.sessionId;
    const failed = { note: t("chat.agent.failed") };
    const blocked = switchBlocked(source, place);
    if (blocked) return { note: blocked };
    if (!source.generation) return failed;
    setChange(id, change);
    try {
      if (draft.back) {
        const outcome = await attempt(request, draft.key, undefined);
        if (outcome) return outcome;
      }
      // A session that starts in place of an earlier one keeps to the mode shown for that.
      const shown = draft.back ? viki.store.getSnapshot().sessions[draft.key]?.mode : undefined;
      if (draft.back && !shown) {
        // None was shown yet: the message box names the new session's mode before anything goes out.
        choose(id, freshDraft(draft.agent));
        return { note: tf("chat.agent.starts_new", { agent: agentLabel(draft.agent) }) };
      }
      const mode = shown ? reportedMode(shown) : request.mode;
      return (await attempt(request, crypto.randomUUID(), mode)) ?? failed;
    } finally {
      setChange(id, null);
    }
  }

  async function attempt(
    request: Switch,
    targetId: string,
    mode: string | undefined,
  ): Promise<Outcome> {
    const { source, draft, change, text, place, rootsApi, current } = request;
    const back = targetId === draft.key;
    const id = source.sessionId;
    const failed = { note: t("chat.agent.failed") };
    if (!editors.capacityAvailable(targetId)) return failed;
    const view = () => viki.store.getSnapshot().sessions[targetId];
    const stillHere = () => {
      const live = viki.store.getSnapshot().sessions[id];
      if (!current() || !live || live.generation !== source.generation || !canChangeAgent(live))
        return false;
      // Status and rate updates advance the sequence without changing the conversation.
      return (
        live.turns === source.turns ||
        (live.turns.length === source.turns.length &&
          words(live.turns.at(-1)) === words(source.turns.at(-1)))
      );
    };
    const before = chats.partsOf(id) ?? [{ session_id: id, provider: change.from, model: null }];
    let parts: readonly ChatPart[] = [
      ...before,
      { session_id: targetId, provider: change.to, model: null },
    ];
    // An error from before this attempt says nothing about it.
    const old = view()?.error ?? null;
    const newError = () => (view()?.error ?? null) !== old;
    let mark: string | undefined;
    const echoed = () => ![undefined, mark].includes(newestMark(view()));
    let sent = false;
    let openedGeneration: string | undefined;
    let staged = false;
    let unwatch = () => {};
    let wake = () => {};
    // All in the update that shows the message in its own session, so that nothing on screen moves.
    const goOn = () => {
      if (sent || !mounted.current) return;
      sent = true;
      unwatch();
      wake();
      const { pendingCommand } = editors.getSnapshot().editors[targetId] ?? {};
      if (pendingCommand && echoed())
        setDelivered((ids) => new Set(ids).add(pendingCommand.command_id));
      carryDraft(editors, id, targetId, text);
      const newest = parts.at(-1);
      const model = newest?.model ?? view()?.info?.model ?? change.model;
      chats.changed(
        viki.store.getSnapshot().sessions[id] ?? source,
        newest
          ? [
              ...parts.slice(0, -1),
              { ...newest, model: model === "default" ? null : model || null },
            ]
          : parts,
      );
      choose(id, null);
      setChange(id, null);
      request.onSent(targetId);
      // The session left behind has nothing to run any more. Its messages stay readable.
      void viki.actions.closeSession(id);
    };
    try {
      if (!back) {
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
            return { note: t("chat.agent.continue.unavailable") };
          noteRoot(recorded);
        }
        if (!stillHere()) return failed;
        if (request.savePreferences) {
          if (!(await request.savePreferences(targetId)) || !stillHere()) return failed;
        }
        request.onOpen(targetId);
      }
      const target = await viki.actions.prepareTarget(targetId);
      openedGeneration = target?.generation;
      if (!stillHere()) return failed;
      if (target?.session_id !== targetId || newError()) return back ? null : failed;
      if (mode && !(await confirmMode(viki, targetId, mode)))
        return { note: t("chat.agent.mode_failed") };
      const admit = () => {
        const live = view();
        return (
          stillHere() &&
          live?.generation === target.generation &&
          live.synced &&
          !live.closed &&
          !newError() &&
          (back ? canChangeAgent(live) : !live.turns.length) &&
          (!mode || reportedMode(live.mode) === mode)
        );
      };
      if (!admit()) return failed;
      if (!back) await editors.ensure(targetId);
      else if (!(await editors.renew(targetId)))
        return { note: tf("chat.agent.on_its_way", { agent: agentLabel(draft.agent) }) };
      const box = editors.getSnapshot().editors[targetId];
      if (!admit() || box?.status !== "saved" || box.text || box.attachments.length) return failed;
      mark = newestMark(view());
      unwatch = viki.store.subscribe(() => {
        if (echoed()) goOn();
      });
      editors.edit(targetId, text);
      staged = true;
      let receipt: CommandReceipt | null = await editors.submit(
        targetId,
        target.generation,
        text,
        [],
        [],
        admit,
        { continuation: { session_id: id, generation: source.generation ?? "" } },
      );
      const command =
        receipt?.command_id ?? editors.getSnapshot().editors[targetId]?.pendingCommand?.command_id;
      if (!command) return sent ? { targetId } : failed;
      if (receipt?.chat) parts = receipt.chat;
      // An agent can take long to start. The chat stays as it is until its message is out, or its
      // record says how it ended.
      let tries = 0;
      while (!sent && mounted.current) {
        if (receipt?.state === "not_dispatched") {
          editors.releaseCompleted(targetId, command);
          return back && receipt.reason === "start_failed" ? null : failed;
        }
        const ended = receipt?.state === "unknown";
        if (!ended) receipt = (await durable.getCommand(command).catch(() => null)) ?? receipt;
        if (!receipt && !sent) {
          // It never arrived, or its answer got lost. The server takes an id once, so the same one
          // may go out again. A refusal is an answer too: nothing waits then.
          if (tries === TRIES) return { note: t("chat.agent.unconfirmed") };
          tries += 1;
          receipt = await editors.retryPending(targetId);
          if (!receipt && !sent && !editors.getSnapshot().editors[targetId]?.pendingCommand)
            return failed;
        }
        if (sent || receipt?.state === "not_dispatched") continue;
        await new Promise<void>((resolve) => {
          wake = resolve;
          setTimeout(resolve, ended ? ECHO_MS : OUTGOING_CHECK_MS);
        });
        if (ended) goOn();
      }
      return { targetId };
    } catch (error) {
      if (sent) return { targetId };
      return error instanceof RootsApiError
        ? { note: t("chat.agent.continue.unavailable") }
        : failed;
    } finally {
      unwatch();
      // A refused or stale switch must not leave a second draft or an idle Claude process.
      const unused = view();
      if (!sent && staged) clearIfUnchanged(editors, targetId, text);
      if (
        !sent &&
        !back &&
        unused &&
        !unused.turns.length &&
        !unused.cards.length &&
        (unused.openRefused || unused.generation === openedGeneration) &&
        (unused.synced || unused.openRefused)
      )
        void viki.actions.closeSession(targetId);
    }
  }

  return { nextAgents, switching, delivered, choose, draftFor, follow, send };
}
