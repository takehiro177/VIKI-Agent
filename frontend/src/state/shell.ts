/**
 * The shell's own external store: capabilities, the settings document and the
 * workspace listing, read through `src/clients/app/shellApi.ts` and published with `AppStore`'s identity rules
 * (a new snapshot object per commit, the same object until the next), so the existing
 * `useSnapshot` can read it.
 *
 * Rules:
 * - `createShellStore(api, appStore)`. With `api === null` — an App mounted without a
 *   shell, which every frozen suite does — `start`, `stop` and every `refresh*` resolve at once
 *   and the snapshot never changes. `patch` and `runCheck` have no honest value to resolve with
 *   there, so they reject with `unavailable` and still change nothing.
 * - Generation counters per kind, exactly as `rest.ts`: only the newest read of a kind may
 *   commit. A failure keeps the data already on screen, sets that kind's status to `"error"`
 *   and `errors[kind]` to the `ShellApiError` code; the next success clears it. A retry already
 *   in flight commits `"loading"` without clearing that stale code, so a view must render from
 *   `<kind>Status`, never from `errors[kind]` being non-empty. Every rejection is caught inside
 *   the store, so `refresh*` never rejects.
 * - `start()` reads capabilities first, then settings and workspaces once its first successful
 *   normal-mode answer arrives, including from a manual retry. It re-reads **capabilities**
 *   whenever the socket becomes `open` after having been something else (a reconnect).
 *   `stop()` invalidates pending reads and startup ownership. No interval:
 *   capabilities change through this window's own actions, another window's actions (which a
 *   reconnect does not signal — the Workspaces page has a manual refresh for that) or a restart.
 * - `rest.ts`'s `coalesce()` is deliberately not copied. It exists for the rest store's rule that
 *   concurrent explicit callers fold into one request; these reads are triggered by the user's
 *   own actions, which cannot burst faster than the network answers, and the generation rule
 *   already keeps a double click consistent. Folding would import a settlement subtlety to
 *   prevent a duplicate GET nobody can observe.
 * - Appearance is *not* applied here: App owns that effect, because the Appearance
 *   page's live preview must be able to override the committed values.
 * - Settings writes share one revision and run in call order, even after a failure. A stale
 *   revision updates the store from the server's document and permits one retry when the
 *   written keys are unchanged. Nothing else is retried, logged or cached.
 */
import {
  type Capabilities,
  type CheckName,
  type CheckResult,
  type SettingsPatchResult,
  type SettingsView,
  type ShellApi,
  ShellApiError,
  type WorkspacesListing,
} from "../clients/app/shellApi";
import type { AppStore } from "./store";

export type ReadStatus = "unavailable" | "loading" | "ready" | "error";
export type ReadKind = "capabilities" | "settings" | "workspaces";

export interface ShellSnapshot {
  capabilities: Capabilities | null;
  capabilitiesStatus: ReadStatus;
  settings: SettingsView | null;
  settingsStatus: ReadStatus;
  workspaces: WorkspacesListing | null;
  workspacesStatus: ReadStatus;
  /** The last failure's `ShellApiError` code per kind, "" when the last read succeeded. Stays
   * the stale code while a retry is `"loading"` (below), so this is not itself the failure
   * signal a view renders from -- `<kind>Status === "error"` is (no production view reads
   * this). */
  errors: { capabilities: string; settings: string; workspaces: string };
  recovery: boolean;
  /** The check in flight, so every button that could start one is disabled at once. */
  checkRunning: CheckName | null;
}

export interface ShellStore {
  getSnapshot(): ShellSnapshot;
  subscribe(listener: () => void): () => void;
  refreshCapabilities(): Promise<void>;
  refreshSettings(): Promise<void>;
  refreshWorkspaces(): Promise<void>;
  /**
   * PATCH on the revision held when this write reaches the front of the queue. Each request
   * has a fresh `command_id`. A 409 `stale_revision` adopts the server's current document if
   * supplied. Retry once on that revision only if both documents agree on every written key's
   * effective value. A remote edit to a queued key also raises a conflict before that
   * write can use the newer revision. Other failures, including
   * `read_only`, leave the store alone. A successful PATCH commits before the next write.
   * For `chat.*` the caller also waits for a capabilities refresh outside the queue.
   */
  patch(changes: Record<string, unknown>): Promise<SettingsPatchResult>;
  /** Commit a document the caller already holds (the 409 panel's "Load the current values and
   * re-enter", an import apply's result, a reset's aftermath). */
  adoptSettings(view: SettingsView): void;
  /** POST a check with a fresh `command_id`, hold `checkRunning`, then re-read capabilities.
   * Rejects with the `ShellApiError` (409 check_in_progress, 422 unsupported) unchanged. */
  runCheck(check: CheckName): Promise<CheckResult>;
  /** After a workspace mutation or an import: capabilities + workspaces (+ settings). */
  afterMutation(kinds: ReadKind[]): Promise<void>;
  start(): void;
  stop(): void;
}

function errorCode(error: unknown): string {
  return error instanceof ShellApiError ? error.code : "unavailable";
}

function writtenKeysUnchanged(
  base: SettingsView,
  current: SettingsView,
  changes: Record<string, unknown>,
  localWrites?: ReadonlyMap<string, SettingsView>,
): boolean {
  return Object.keys(changes).every((key) => {
    const saved = localWrites?.get(key);
    const expected = (saved && saved.revision > base.revision ? saved : base).effective;
    return (
      Object.hasOwn(expected, key) === Object.hasOwn(current.effective, key) &&
      JSON.stringify(expected[key]) === JSON.stringify(current.effective[key])
    );
  });
}

/** The three vault surfaces (tiles, Needs you, git chip) draw unless the app KNOWS it runs in the
 * shared scratch root or in a code folder: null → true; `shared_scratch` → false; a code folder
 * active → false; everything else → true. */
export function vaultSurfaces(snapshot: ShellSnapshot): boolean {
  const workspace = snapshot.capabilities?.workspace;
  return workspace?.shared_scratch !== true && workspace?.active?.kind !== "code";
}

/** null → null (unknown, which every caller treats as allowed); else `provider.claude.can_start`. */
export function canStart(snapshot: ShellSnapshot): boolean | null {
  return snapshot.capabilities?.provider.claude.can_start ?? null;
}

export function createShellStore(api: ShellApi | null, appStore: AppStore): ShellStore {
  let snapshot: ShellSnapshot = {
    capabilities: null,
    capabilitiesStatus: "unavailable",
    settings: null,
    settingsStatus: "unavailable",
    workspaces: null,
    workspacesStatus: "unavailable",
    errors: { capabilities: "", settings: "", workspaces: "" },
    recovery: false,
    checkRunning: null,
  };
  const listeners = new Set<() => void>();
  const generations: Record<ReadKind, number> = { capabilities: 0, settings: 0, workspaces: 0 };

  function commit(patch: Partial<ShellSnapshot>): void {
    snapshot = { ...snapshot, ...patch };
    for (const listener of [...listeners]) listener();
  }

  function statusPatch(kind: ReadKind, status: ReadStatus, code: string): Partial<ShellSnapshot> {
    const errors = { ...snapshot.errors, [kind]: code };
    if (kind === "capabilities") return { capabilitiesStatus: status, errors };
    if (kind === "settings") return { settingsStatus: status, errors };
    return { workspacesStatus: status, errors };
  }

  /** One read of one kind: newest-wins, never rejects, never empties what is on screen. */
  async function read<T>(
    kind: ReadKind,
    load: (client: ShellApi) => Promise<T>,
    apply: (value: T) => void,
  ): Promise<void> {
    if (api === null) return;
    generations[kind] += 1;
    const generation = generations[kind];
    commit(statusPatch(kind, "loading", snapshot.errors[kind]));
    try {
      const value = await load(api);
      if (generation === generations[kind]) apply(value);
    } catch (error) {
      if (generation === generations[kind]) commit(statusPatch(kind, "error", errorCode(error)));
    }
  }

  function refreshCapabilities(): Promise<void> {
    const currentLifecycle = lifecycle;
    return read(
      "capabilities",
      (client) => client.capabilities(),
      (value) => {
        commit({
          capabilities: value,
          recovery: value.app.mode === "recovery",
          ...statusPatch("capabilities", "ready", ""),
        });
        // Recovery serves neither settings nor workspaces; a failed read admits neither.
        if (
          started &&
          lifecycle === currentLifecycle &&
          !initialized &&
          value.app.mode === "normal"
        ) {
          initialized = true;
          void refreshSettings();
          void refreshWorkspaces();
        }
      },
    );
  }

  function refreshSettings(): Promise<void> {
    return read(
      "settings",
      (client) => client.settings(),
      (value) => adoptSettings(value, true),
    );
  }

  function refreshWorkspaces(): Promise<void> {
    return read(
      "workspaces",
      (client) => client.workspaces(),
      (value) => commit({ workspaces: value, ...statusPatch("workspaces", "ready", "") }),
    );
  }

  function refreshOf(kind: ReadKind): Promise<void> {
    if (kind === "capabilities") return refreshCapabilities();
    if (kind === "settings") return refreshSettings();
    return refreshWorkspaces();
  }

  function afterMutation(kinds: ReadKind[]): Promise<void> {
    return Promise.all(kinds.map(refreshOf)).then(() => undefined);
  }

  function adoptSettings(view: SettingsView, fromRead = false): void {
    if (snapshot.settings && view.revision < snapshot.settings.revision) {
      if (fromRead) commit(statusPatch("settings", "ready", ""));
      return;
    }
    // A GET already in flight must not land on top of the accepted document.
    generations.settings += 1;
    commit({ settings: view, ...statusPatch("settings", "ready", "") });
  }

  let patchTail: Promise<void> | null = null;
  // Until the queue empties, remember which values our own successful writes
  // can account for. A GET can report a PATCH before its reply arrives.
  const localWrites = new Map<string, SettingsView>();

  async function writeSettings(
    client: ShellApi,
    changes: Record<string, unknown>,
    base: SettingsView | null,
    allowRetry = true,
  ): Promise<SettingsPatchResult> {
    let result: SettingsPatchResult;
    try {
      result = await client.patchSettings(crypto.randomUUID(), base?.revision ?? 0, changes);
    } catch (error) {
      if (
        !(error instanceof ShellApiError) ||
        error.status !== 409 ||
        error.code !== "stale_revision" ||
        error.current === null
      )
        throw error;
      adoptSettings(error.current);
      const current = snapshot.settings;
      if (
        !allowRetry ||
        base === null ||
        current === null ||
        !writtenKeysUnchanged(base, error.current, changes) ||
        (current !== error.current && !writtenKeysUnchanged(base, current, changes))
      )
        throw error;
      return writeSettings(client, changes, current, false);
    }
    adoptSettings(result);
    return result;
  }

  let started = false;
  let initialized = false;
  let lifecycle = 0;
  let unsubscribe: (() => void) | undefined;

  return {
    getSnapshot: () => snapshot,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    refreshCapabilities,
    refreshSettings,
    refreshWorkspaces,
    async patch(changes) {
      if (api === null) throw new ShellApiError(0, "unavailable");
      // Start an idle write immediately, including a rail resize just before unmount.
      const previous = patchTail;
      const { promise, resolve } = Promise.withResolvers<void>();
      patchTail = promise;
      let result: SettingsPatchResult;
      try {
        if (previous) {
          const base = snapshot.settings;
          await previous;
          const current = snapshot.settings;
          // A queued map, such as the colours of every Bot, must not overwrite
          // another window's edits just because an unrelated write went first.
          if (current && (!base || !writtenKeysUnchanged(base, current, changes, localWrites))) {
            throw new ShellApiError(409, "stale_revision", {
              current,
              currentRevision: current.revision,
            });
          }
        }
        result = await writeSettings(api, changes, snapshot.settings);
        for (const key of Object.keys(changes)) localWrites.set(key, result);
      } finally {
        if (patchTail === promise) {
          patchTail = null;
          localWrites.clear();
        }
        resolve();
      }
      // The session defaults are recomputed server-side from `chat.*`, so what the next session
      // would start with has changed; cheap to re-read and harmless when nothing moved.
      if (Object.keys(changes).some((key) => key.startsWith("chat.")))
        await afterMutation(["capabilities"]);
      return result;
    },
    adoptSettings,
    async runCheck(check) {
      if (api === null) throw new ShellApiError(0, "unavailable");
      if (snapshot.checkRunning !== null) throw new ShellApiError(409, "check_in_progress");
      const currentLifecycle = lifecycle;
      commit({ checkRunning: check });
      let result: CheckResult;
      try {
        result = await api.runCheck(crypto.randomUUID(), check);
      } catch (error) {
        // A refused check ran nothing, so there is no new readiness to read.
        commit({ checkRunning: null });
        throw error;
      }
      commit({ checkRunning: null });
      if (lifecycle === currentLifecycle) await refreshCapabilities();
      return result;
    },
    afterMutation,
    start() {
      if (started || api === null) return;
      started = true;
      initialized = false;
      void refreshCapabilities();
      let previous = appStore.getSnapshot().status;
      unsubscribe = appStore.subscribe(() => {
        const status = appStore.getSnapshot().status;
        if (status === "open" && previous !== "open") void refreshCapabilities();
        previous = status;
      });
    },
    stop() {
      started = false;
      lifecycle += 1;
      generations.capabilities += 1;
      generations.settings += 1;
      generations.workspaces += 1;
      unsubscribe?.();
      unsubscribe = undefined;
    },
  };
}
