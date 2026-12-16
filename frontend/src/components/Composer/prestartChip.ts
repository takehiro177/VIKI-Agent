/**
 * The model/effort chip's data before a chat's first `session.started`: a chat's saved or
 * default prefs, the provider's last model list, and a new-chat pick held locally until `commit`
 * writes it.
 *
 * - The prefs read runs while `api && enabled && chatKey !== null`, and again on every change of
 *   `api`, `chatKey`, `enabled` or `refreshKey`, and on `refresh()`. Each run aborts the one
 *   before it; an aborted read's answer is dropped (guarded by its own `AbortController`, so a
 *   key change or a redundant `refresh()` can never let a stale answer land). The slot for the
 *   current key is left untouched while a re-read is in flight, so the last good read keeps
 *   showing; once a (re-)read settles, success or failure, it replaces that slot outright — a
 *   failure clears the chip (null), it does not keep the previous good value.
 * - The model list is fetched once per `chatKey` (not on every `refreshKey`/`refresh()`, to
 *   save the request); a failure, an empty list or no `models` function at all all settle the
 *   list as "none", which is what turns on the `NO_CATALOG_NOTE` fallback row below.
 * - `hold`/`commit` track one in-progress pick per editor, independent of the read: `hold` only
 *   moves the chip's own label (no request), `commit` is the one call that writes it.
 * - A Claude account held for a new chat ("default" or an account id; "" lets go of it) needs no
 *   landed read: no read reports one. `commit` sends it as `claude_account` with any held model
 *   or effort, in the one PATCH that goes before the chat's first `session.open`.
 */
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { ModelConnectionsContext } from "../../clients/app/modelConnectionsApi";
import type {
  ChatPrefs,
  PrefsChanges,
  SessionPrefsApi,
} from "../../clients/conversations/sessionPrefsApi";
import type { ModelOption } from "../../protocol";

export const NO_CATALOG_NOTE = "More models appear after a chat starts";

export interface PrestartChip {
  chip: { models: readonly ModelOption[]; model: string; effort: string } | null;
  hold(kind: "model" | "effort" | "account", value: string): void;
  /** The Claude account held for the current chat key, or "" when none is. */
  account: string;
  holds(key: string): boolean;
  commit(key: string, targetId?: string): Promise<boolean>;
  refresh(): void;
  preview(key: string): { model: string | null } | null;
}

export interface UsePrestartChipOptions {
  api: SessionPrefsApi | undefined;
  models: ((signal: AbortSignal) => Promise<readonly ModelOption[]>) | undefined;
  chatKey: string | null;
  enabled: boolean;
  refreshKey: unknown;
  picks?: Map<string, Held>;
}

interface ReadSlot {
  key: string;
  /** null means the (re-)read that last settled for this key failed. */
  prefs: ChatPrefs | null;
}

interface ListSlot {
  key: string;
  models: readonly ModelOption[];
}

interface Choice {
  value: string;
  /** A request for this draft's own destination may already have written this field. */
  submitted: boolean;
}

export interface Held {
  model?: Choice;
  effort?: Choice;
  account?: Choice;
}

function holdsSomething(held: Held): boolean {
  return held.model !== undefined || held.effort !== undefined || held.account !== undefined;
}

export function usePrestartChip({
  api,
  models,
  chatKey,
  enabled,
  refreshKey,
  picks,
}: UsePrestartChipOptions): PrestartChip {
  const connections = useContext(ModelConnectionsContext);
  const [readSlot, setReadSlot] = useState<ReadSlot | null>(null);
  const [listSlot, setListSlot] = useState<ListSlot | null>(null);
  const [nonce, setNonce] = useState(0);
  const [, bumpHeld] = useState(0);
  const localPicks = useRef(new Map<string, Held>());
  const heldByEditor = picks ?? localPicks.current;
  const listSlotRef = useRef(listSlot);
  listSlotRef.current = listSlot;

  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey and nonce (bumped by refresh()) are intentional re-read triggers, not values this effect's body reads.
  useEffect(() => {
    if (!api || !enabled || chatKey === null) return;
    const key = chatKey;
    const controller = new AbortController();
    api.get(key, controller.signal).then(
      (prefs) => {
        if (controller.signal.aborted) return;
        setReadSlot({ key, prefs });
      },
      () => {
        if (controller.signal.aborted) return;
        setReadSlot({ key, prefs: null });
      },
    );
    return () => controller.abort();
  }, [api, chatKey, enabled, refreshKey, nonce]);

  useEffect(() => {
    if (!enabled || chatKey === null) return;
    const key = chatKey;
    if (listSlotRef.current?.key === key) return; // already fetched once for this chat
    if (!models && !connections) {
      setListSlot({ key, models: [] });
      return;
    }
    const controller = new AbortController();
    Promise.all([
      models ? models(controller.signal).catch(() => []) : Promise.resolve([]),
      connections
        ? connections
            .list(controller.signal)
            .then((view) =>
              view.connections.map((row) => ({
                value: row.model_ref,
                label: `${row.name} · ${row.model}`,
                description: row.base_url,
              })),
            )
            .catch(() => [])
        : Promise.resolve([]),
    ]).then(
      (lists) => {
        if (controller.signal.aborted) return;
        const list = lists.flat();
        setListSlot({ key, models: list.length > 0 ? list : [] });
      },
      () => {
        if (controller.signal.aborted) return;
        setListSlot({ key, models: [] });
      },
    );
    return () => controller.abort();
  }, [models, connections, chatKey, enabled]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: api isn't read in this body; listing it only ties refresh's identity to api, the way commit's and holds' dependency lists do below.
  const refresh = useCallback(() => {
    setNonce((n) => n + 1);
  }, [api]);

  const commit = useCallback(
    async (key: string, targetId = key): Promise<boolean> => {
      const held = heldByEditor.get(key);
      if (!held) return true;
      if (!api) return false;
      const changes: PrefsChanges = {};
      if (held.model) changes.model = held.model.value;
      if (held.effort) changes.effort = held.effort.value;
      if (held.account) changes.claude_account = held.account.value || "inherit";
      // The server can accept a save even if its reply is lost. Only a retry on
      // the same destination needs to clear an earlier override explicitly.
      if (targetId === key) {
        for (const choice of [held.model, held.effort, held.account]) {
          if (choice) choice.submitted = true;
        }
      }
      try {
        const prefs = await api.save(targetId, changes);
        // Each edit replaces this object. A late reply cannot consume a newer
        // choice or authorize opening the destination captured before the edit.
        if (heldByEditor.get(key) !== held) return false;
        // A switch gets a new destination on every attempt. Keep its picks on the
        // draft until the message is accepted, even if opening the chat fails.
        if (targetId !== key) return true;
        // Leaving a tab during the save can cancel the open. A read cannot restore
        // its account, so keep it with the draft until App consumes that draft.
        if (held.account) heldByEditor.set(key, { account: held.account });
        else heldByEditor.delete(key);
        setReadSlot((slot) => (slot && slot.key !== key ? slot : { key, prefs }));
        return true;
      } catch {
        // A refresh only reports model and effort. Keep the draft's explicit choices
        // so a later Send cannot silently inherit another route after a failed save.
        refresh();
        return false;
      }
    },
    [api, refresh, heldByEditor],
  );

  const holds = useCallback((key: string): boolean => heldByEditor.has(key), [heldByEditor]);

  function hold(kind: "model" | "effort" | "account", value: string): void {
    if (chatKey === null) return;
    const prior = heldByEditor.get(chatKey);
    const choice = prior?.[kind];
    if (choice?.value === value) return;
    const read = readSlot?.key === chatKey ? readSlot.prefs : null;
    if (!read && kind !== "account") return;
    const next: Held = { ...prior };
    const reverted =
      kind === "account"
        ? value === ""
        : kind === "effort"
          ? value === read?.effort
          : choice !== undefined && value === read?.model && !value.startsWith("viki-llm/");
    // Once submitted, returning to the last read is an explicit correction.
    if (reverted && !choice?.submitted) delete next[kind];
    else next[kind] = { value, submitted: choice?.submitted ?? false };
    if (holdsSomething(next)) heldByEditor.set(chatKey, next);
    else heldByEditor.delete(chatKey);
    bumpHeld((n) => n + 1);
  }

  function currentChip(): PrestartChip["chip"] {
    if (!enabled || chatKey === null) return null;
    if (!readSlot || readSlot.key !== chatKey || readSlot.prefs === null) return null;
    if (!listSlot || listSlot.key !== chatKey) return null;
    const held = heldByEditor.get(chatKey);
    const read = readSlot.prefs;
    const model = held?.model?.value ?? read.model ?? "default";
    const effort = held?.effort?.value ?? read.effort;
    const chipModels =
      listSlot.models.length > 0
        ? listSlot.models
        : [{ value: model, label: model, description: NO_CATALOG_NOTE }];
    return { models: chipModels, model, effort };
  }

  function preview(key: string): ReturnType<PrestartChip["preview"]> {
    if (
      !enabled ||
      chatKey !== key ||
      readSlot?.key !== key ||
      !readSlot.prefs ||
      listSlot?.key !== key
    )
      return null;
    const held = heldByEditor.get(key);
    const model = held?.model?.value ?? readSlot.prefs.model;
    return { model };
  }

  const account = (chatKey !== null && heldByEditor.get(chatKey)?.account?.value) || "";
  return { chip: currentChip(), hold, account, holds, commit, refresh, preview };
}
