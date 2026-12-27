/**
 * The voice pack's status, read in one place and shared by every control that shows it: the engine
 * card (`VoiceEngineField`) and the voice picker with its notes (`PackVoicesField`). The first
 * subscriber reads it; while anyone is subscribed it is read again every second during a change
 * and every five seconds at rest, so freed disk space and other windows' actions show up.
 * A hidden window does not poll.
 */

import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import { visibleInterval } from "../../state/visibility";
import {
  type PackAction,
  type PackState,
  type VoicePackApi,
  VoicePackError,
  type VoicePackServices,
  type VoicePackStatus,
} from "../../voice/voicePackApi";

const POLL_MS = 5_000;
const CHANGING_POLL_MS = 1_000;

export const CHANGING_STATES: ReadonlySet<PackState> = new Set([
  "checking",
  "installing",
  "removing",
  "starting",
]);

interface PackRead {
  status: VoicePackStatus | null;
  /** Why no status could be read; null once one has arrived. */
  error: string | null;
}

const UNREAD: PackRead = { status: null, error: null };

export function packErrorCode(error: unknown): string {
  return error instanceof VoicePackError ? error.code : "unavailable";
}

function createStore(api: VoicePackApi) {
  let snapshot = UNREAD;
  /** Reads and adoptions are numbered, so an answer older than the one shown is dropped. */
  let issued = 0;
  let applied = 0;
  let pollMs = 0;
  let stopPolling: (() => void) | null = null;
  const listeners = new Set<() => void>();

  function commit(next: PackRead): void {
    snapshot = next;
    poll();
    for (const listener of [...listeners]) listener();
  }

  function adopt(status: VoicePackStatus): void {
    if (listeners.size === 0) return;
    applied = ++issued;
    commit({ status, error: null });
  }

  /** Resolves with what this read answered, or null when it failed. A failure keeps the status
   * already shown. */
  function read(): Promise<VoicePackStatus | null> {
    const mine = ++issued;
    return api.status().then(
      (status) => {
        if (mine > applied && listeners.size > 0) {
          applied = mine;
          commit({ status, error: null });
        }
        return status;
      },
      (error: unknown) => {
        if (mine > applied && listeners.size > 0 && snapshot.status === null)
          commit({ status: null, error: packErrorCode(error) });
        return null;
      },
    );
  }

  function poll(): void {
    const state = snapshot.status?.state;
    const next = state !== undefined && CHANGING_STATES.has(state) ? CHANGING_POLL_MS : POLL_MS;
    if (next === pollMs) return;
    stopPolling?.();
    pollMs = next;
    stopPolling = visibleInterval(() => void read(), next);
  }

  return {
    getSnapshot: (): PackRead => snapshot,
    adopt,
    read,
    subscribe(listener: () => void): () => void {
      listeners.add(listener);
      if (listeners.size === 1) {
        poll();
        void read();
      }
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        stopPolling?.();
        stopPolling = null;
        pollMs = 0;
        applied = ++issued;
        snapshot = UNREAD;
      };
    },
  };
}

const stores = new WeakMap<VoicePackApi, ReturnType<typeof createStore>>();

function storeOf(api: VoicePackApi): ReturnType<typeof createStore> {
  const found = stores.get(api);
  if (found !== undefined) return found;
  const made = createStore(api);
  stores.set(api, made);
  return made;
}

const NO_SUBSCRIPTION = (): (() => void) => () => {};

export interface UsePackStatus extends PackRead {
  /** Why the last action this control asked for was refused; null once it asks again. */
  actionError: string | null;
  /** Runs an action, then reads the status again whether or not it was accepted. */
  act: (action: PackAction) => void;
  /** Shows a status that did not come from a read: an action's answer, or the change under way. */
  adopt: (status: VoicePackStatus) => void;
  read: () => Promise<VoicePackStatus | null>;
}

export function usePackStatus(services: VoicePackServices | null): UsePackStatus {
  const api = services?.api ?? null;
  const store = useMemo(() => (api === null ? null : storeOf(api)), [api]);
  const snapshot = useSyncExternalStore(
    store?.subscribe ?? NO_SUBSCRIPTION,
    store?.getSnapshot ?? (() => UNREAD),
  );
  const [actionError, setActionError] = useState<string | null>(null);
  const act = useCallback(
    (action: PackAction) => {
      if (api === null || store === null) return;
      setActionError(null);
      void api
        .act(action)
        .catch((error: unknown) => setActionError(packErrorCode(error)))
        .then(() => store.read());
    },
    [api, store],
  );
  const adopt = useCallback((status: VoicePackStatus) => store?.adopt(status), [store]);
  const read = useCallback(() => store?.read() ?? Promise.resolve(null), [store]);
  return { ...snapshot, actionError, act, adopt, read };
}
