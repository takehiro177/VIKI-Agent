/** Generation-scoped subscriptions and correlated, nondurable control operations.
 *
 * Card answers are not here. A permission or question answer is recorded in the
 * durable ledger over REST before it is delivered, so `state/approvals.ts` owns that path and
 * this store never sends `permission.respond` or `question.answer`, which the server still routes.
 */
import { useSyncExternalStore } from "react";
import type { AgentProvider, ClientMessage, ControlReceipt, ServerMessage } from "../protocol";
import { hasOwnAccount } from "./chatAgents";
import { SocketClient, type WebSocketLike } from "./socket";
import { AppStore, type StoreNotifier } from "./store";

export type ControlOutcome = ControlReceipt["data"]["status"];
export interface Actions {
  openSession(sessionId: string): void;
  openExistingSession(sessionId: string): void;
  observeHistorySession?(sessionId: string): () => void;
  /** A chat this window shows stays when the card or thread that brought it in lets it go. */
  keepSession?(sessionId: string): void;
  newSession(
    sessionId?: string,
    expectedModel?: string | null,
    provider?: AgentProvider,
    expectedEffort?: string,
  ): string;
  prepareTarget(sessionId: string): Promise<{ session_id: string; generation: string } | null>;
  createFork(
    sourceId: string,
    forkId: string,
  ): Promise<{ session_id: string; generation: string } | null>;
  loadOlder(sessionId: string): void;
  /** Explicit retry for a "busy" history page: never sent automatically. */
  reloadHistory(sessionId: string): void;
  /** True is a completed local invocation, never durable or native acceptance. */
  send(sessionId: string, text: string): Promise<boolean>;
  /** The same send, telling a refusal from a receipt that never came (`unknown`). */
  sendTurn(sessionId: string, text: string): Promise<ControlOutcome>;
  fork(sourceId: string, text: string): Promise<string | null>;
  interrupt(sessionId: string): Promise<ControlOutcome>;
  setModel(sessionId: string, model: string): Promise<ControlOutcome>;
  setEffort(sessionId: string, effort: string): Promise<ControlOutcome>;
  setMode(sessionId: string, mode: string): Promise<ControlOutcome>;
  /** A refused view can be dismissed locally unless an expected turn requires a close receipt. */
  closeSession(
    sessionId: string,
    expected?: { generation: string; turnId: string },
  ): Promise<ControlOutcome>;
  openUrl(url: string): void;
  /** Compatibility with older windows. The server ignores this message. */
  openVault(path: string): void;
  /** True proves browser socket handoff only, same as `send`: never durable or native
   * acceptance. Reads the window's `ui` nonce from `location.search` itself (`MagpiePanel`'s own
   * pattern) and sends nothing for a missing or malformed one. */
  checkForUpdates(): boolean;
}
export interface Viki {
  store: AppStore;
  client: SocketClient;
  actions: Actions;
}
export interface VikiOptions {
  url: string;
  token: string;
  createSocket?: (url: string) => WebSocketLike;
  /** Bounds waits for a synchronized target and local control receipts. Tests inject timers. */
  controlTimeoutMs?: number;
  /** Passed to the store: production gives the frame notifier, tests none. */
  notifier?: StoreNotifier;
}
type Mutation = Extract<ClientMessage, { command_id: string }>;
interface PendingControl {
  sessionId: string;
  generation: string;
  epoch: number;
  finish(receipt: ControlReceipt | null): void;
}
const TOKEN_KEY = "viki.token";
const MAX_PENDING_CONTROLS = 64;

export function createViki(options: VikiOptions): Viki {
  const store = new AppStore(options.notifier);
  const client = new SocketClient(options);
  const tracked = new Set<string>();
  const explicit = new Set<string>();
  const historyObservers = new Map<string, Set<object>>();
  // Ids whose view an observer brought in. Only that view goes with its last observer: the window
  // follows every live chat anyway, and may show one in a tab it restored.
  const observed = new Set<string>();
  // Closing/untracking a target cannot widen its admission on a later global update.
  const existingOnly = new Set<string>();
  const closing = new Set<string>();
  // Ids session.closed added to closing and closedSeen: released from both at the first
  // vault.sessions frame after, whether or not it still lists the id. closeSession's applied
  // branch adds the id to closing; session.closed, when accepted, adds closedSeen too and
  // releases it the same way. Only an applied close whose session.closed the handler dropped (a
  // stale subscription, generation or seq) leaves closing alone until a frame drops it.
  const closedSeen = new Set<string>();
  // By id: the subscription whose close is not answered yet, and that answer. A process can take
  // seconds to end.
  const leaving = new Map<
    string,
    { subscription: string | null; answer: Promise<ControlOutcome> }
  >();
  const controls = new Map<string, PendingControl>();
  let pendingReadiness = 0;
  const timeoutMs = options.controlTimeoutMs ?? 30_000;
  const view = (id: string) => store.getSnapshot().sessions[id];
  const cursorOf = (id: string) => () => ({
    generation: view(id)?.generation ?? null,
    seq: view(id)?.seq ?? 0,
  });

  function sendHistory(id: string): void {
    const current = view(id);
    if (!current?.synced || !current.generation || current.historyRequestId) return;
    const requestId = crypto.randomUUID();
    store.update(id, (v) => ({ ...v, historyLoading: true, historyRequestId: requestId }));
    const sent = client.send({
      type: "history.more",
      session_id: id,
      generation: current.generation,
      request_id: requestId,
      ...(typeof current.historyCursor === "string" ? { before_uuid: current.historyCursor } : {}),
    });
    if (!sent) store.update(id, (v) => ({ ...v, historyRequestId: null }));
  }
  function requestHistory(id: string): void {
    const current = view(id);
    if (current?.historyCursor === null || current?.historyRequestId) return;
    store.update(id, (v) => ({ ...v, historyLoading: true }));
    sendHistory(id);
  }
  /** After a failure that can pass. What the view holds stays while it is read again. */
  function readAgain(id: string): void {
    const error = view(id)?.historyError;
    if (error !== "busy" && error !== "unavailable") return;
    store.update(id, (v) => ({
      ...v,
      historyError: null,
      ...(error === "unavailable" ? { historyCursor: v.historyRetryCursor } : {}),
    }));
    requestHistory(id);
  }
  function untrack(id: string, detach = false): void {
    tracked.delete(id);
    explicit.delete(id);
    historyObservers.delete(id);
    observed.delete(id);
    client.untrack(id, detach);
    store.remove(id);
  }
  function openSession(id: string, only = false): void {
    explicit.add(id);
    trackSession(id, only);
  }
  function trackSession(id: string, only = false): void {
    const refused = view(id)?.openRefused;
    // A store that was busy may have refused a chat that is not saved yet: ask for it as before.
    const existing = existingOnly.has(id) || refused !== "storage_unavailable";
    if (only && existing) existingOnly.add(id);
    if (tracked.has(id)) {
      if (only) {
        // Only this explicit action retries a refusal; ordinary global discovery does not.
        // One that is closing needs another subscription, for the close ends the one it has.
        if (refused || leaving.get(id)?.subscription === client.subscriptionId(id))
          client.untrack(id);
        client.track(id, cursorOf(id), existing);
        const requestId = client.subscriptionId(id);
        // The server drops a history page of the subscription this one replaces, so its request
        // is forgotten with it.
        store.update(id, (v) =>
          v.requestId === requestId
            ? v
            : { ...v, requestId, synced: false, openRefused: null, historyRequestId: null },
        );
      }
      return;
    }
    closing.delete(id);
    store.remove(id);
    tracked.add(id);
    store.update(id, (v) => ({ ...v, historyLoading: true }));
    client.track(id, cursorOf(id), existingOnly.has(id));
    const requestId = client.subscriptionId(id);
    store.update(id, (v) => ({ ...v, requestId }));
  }
  function ready(id: string, epoch: number): boolean {
    const current = view(id);
    return Boolean(
      client.isCurrentConnection(epoch) &&
        current?.synced &&
        current.generation &&
        current.requestId === client.subscriptionId(id),
    );
  }
  function waitReady(id: string, epoch: number): Promise<boolean> {
    // While its close is not answered, the server can still show a session that is about to end.
    const opened = () => !leaving.has(id) && ready(id, epoch);
    if (opened()) return Promise.resolve(true);
    if (
      !client.isCurrentConnection(epoch) ||
      !tracked.has(id) ||
      view(id)?.openRefused ||
      controls.size + pendingReadiness >= MAX_PENDING_CONTROLS
    )
      return Promise.resolve(false);
    pendingReadiness += 1;
    return new Promise((resolve) => {
      let settled = false;
      let unsubscribe = () => {};
      let unsubscribeStatus = () => {};
      const finish = (value: boolean) => {
        if (settled) return;
        settled = true;
        pendingReadiness -= 1;
        clearTimeout(timer);
        unsubscribe();
        unsubscribeStatus();
        resolve(value);
      };
      const check = () => {
        if (!client.isCurrentConnection(epoch) || !tracked.has(id) || view(id)?.openRefused)
          finish(false);
        else if (opened()) finish(true);
      };
      const timer = setTimeout(() => finish(false), timeoutMs);
      unsubscribe = store.subscribe(check);
      unsubscribeStatus = client.onStatus(check);
      check();
    });
  }
  function command(message: Mutation, epoch: number): Promise<ControlReceipt | null> {
    if (
      !ready(message.session_id, epoch) ||
      controls.size + pendingReadiness >= MAX_PENDING_CONTROLS
    )
      return Promise.resolve(null);
    return new Promise((resolve) => {
      const timer = setTimeout(() => finish(null), timeoutMs);
      const finish = (receipt: ControlReceipt | null) => {
        if (!controls.delete(message.command_id)) return;
        clearTimeout(timer);
        resolve(receipt);
      };
      controls.set(message.command_id, {
        sessionId: message.session_id,
        generation: message.generation,
        epoch,
        finish,
      });
      if (!client.send(message)) finish(null);
    });
  }
  async function control(
    sessionId: string,
    build: (generation: string, commandId: string) => Mutation,
  ): Promise<ControlOutcome> {
    const epoch = client.connectionId;
    const current = view(sessionId);
    if (
      !ready(sessionId, epoch) ||
      !current?.generation ||
      controls.size + pendingReadiness >= MAX_PENDING_CONTROLS
    )
      return "rejected";
    const receipt = await command(build(current.generation, crypto.randomUUID()), epoch);
    return receipt?.data.status ?? "unknown";
  }
  client.onStatus((status) => {
    if (status !== "open") {
      for (const pending of [...controls.values()]) pending.finish(null);
      for (const id of tracked)
        store.update(id, (v) => ({ ...v, synced: false, historyRequestId: null }));
    } else {
      for (const id of tracked)
        store.update(id, (v) => ({
          ...v,
          synced: v.synced && v.requestId === client.subscriptionId(id),
          requestId: client.subscriptionId(id),
          openRefused: client.subscriptionId(id) === null ? (v.openRefused ?? null) : null,
        }));
    }
    store.setStatus(status);
  });

  client.onMessage((message: ServerMessage) => {
    if (message.type === "control.receipt") {
      const pending = controls.get(message.command_id);
      if (
        pending &&
        pending.sessionId === message.session_id &&
        pending.generation === message.generation &&
        client.isCurrentConnection(pending.epoch)
      )
        pending.finish(message);
      return;
    }
    if (message.type === "vault.sessions") {
      const before = store.getSnapshot();
      store.dispatch(message);
      let released = false;
      for (const id of closedSeen) {
        closing.delete(id);
        closedSeen.delete(id);
        released = true;
      }
      if (!released && before === store.getSnapshot()) return;
      const live = new Set(message.data.live);
      for (const id of closing) if (!live.has(id)) closing.delete(id);
      for (const id of live)
        if (!closing.has(id)) {
          observed.delete(id);
          trackSession(id);
        }
      return;
    }
    if (message.type === "kanban.changed") {
      store.dispatch(message);
      return;
    }
    if (!tracked.has(message.session_id)) return;
    const id = message.session_id;
    if (message.type === "history.page") {
      store.dispatch(message);
      return;
    }
    if (message.request_id !== client.subscriptionId(id)) return;
    if (message.type === "session.open.refused") {
      const modelReviewRequired = message.data?.reason === "model_review_required";
      const providerStart = client.hasProviderExpectation(id);
      const storageBusy = message.data?.reason === "storage_unavailable";
      if (
        (modelReviewRequired
          ? !client.hasModelExpectation(id)
          : !storageBusy && !existingOnly.has(id) && !providerStart) ||
        message.generation !== "" ||
        message.seq !== 0 ||
        (message.data?.reason !== "unavailable" && !storageBusy && !modelReviewRequired)
      )
        return;
      // A refused comparison waits for an explicit Reopen; reconnect must not retry it.
      if (modelReviewRequired || providerStart) client.untrack(id);
      store.update(id, (v) => ({
        ...v,
        synced: false,
        historyLoading: false,
        historyRequestId: null,
        openRefused: message.data.reason,
      }));
      return;
    }
    // Opened again while it closes, a session still answers as it was, and refuses any choice made
    // on that. Only its end counts: then it is opened once more.
    if (leaving.has(id) && leaving.get(id)?.subscription !== message.request_id) {
      if (message.type !== "session.closed") return;
      leaving.delete(id);
      client.untrack(id);
      trackSession(id, true);
      return;
    }
    if (message.type === "session.snapshot") {
      store.dispatch(message);
      return;
    }
    const current = view(id);
    if (!current || current.generation !== message.generation) return;
    if (message.type === "session.closed") {
      if (message.seq <= current.seq) return;
      closing.add(id);
      closedSeen.add(id);
      untrack(id);
      return;
    }
    store.dispatch(message);
    if (message.type === "session.synced" && view(id)?.synced) {
      // After the provider binding is committed, reconnect can only reattach. A missing binding
      // cannot open a different provider or fabricate a replacement for the original thread.
      const bound = hasOwnAccount(message.data.provider) || client.hasProviderExpectation(id);
      if (bound) existingOnly.add(id);
      client.confirmSubscription(id, message.request_id, bound);
      const current = view(id);
      // A "busy" first page also leaves historyCursor undefined; only the explicit reload
      // button may retry it, never a resync (no automatic retry).
      if (
        current?.historyError !== "busy" &&
        (current?.historyLoading || current?.historyCursor === undefined)
      )
        requestHistory(id);
    }
  });

  const actions: Actions = {
    openSession,
    openExistingSession: (id) => openSession(id, true),
    observeHistorySession(id) {
      let observers = historyObservers.get(id);
      if (!observers) {
        observers = new Set();
        historyObservers.set(id, observers);
      }
      const lease = {};
      observers.add(lease);
      if (!tracked.has(id)) {
        observed.add(id);
        trackSession(id, true);
      } else if (observers.size === 1 && !explicit.has(id)) {
        if (view(id)?.openRefused) trackSession(id, true);
        readAgain(id);
      }
      return () => {
        if (!observers.delete(lease)) return;
        if (observers.size === 0 && historyObservers.get(id) === observers) {
          historyObservers.delete(id);
          // A chat the window follows stays. The server's live list follows one too, and names it
          // again only when it changes.
          const live = store.getSnapshot().live;
          if (
            !explicit.has(id) &&
            observed.has(id) &&
            !live?.ids.has(id) &&
            !live?.startedSince.has(id)
          )
            untrack(id, true);
        }
      };
    },
    keepSession(id) {
      if (tracked.has(id)) explicit.add(id);
    },
    async prepareTarget(sessionId) {
      const epoch = client.connectionId;
      if (!(await waitReady(sessionId, epoch))) return null;
      const generation = view(sessionId)?.generation;
      return generation && ready(sessionId, epoch) ? { session_id: sessionId, generation } : null;
    },
    async createFork(sourceId, id) {
      const epoch = client.connectionId;
      if (!(await waitReady(sourceId, epoch))) return null;
      const generation = view(sourceId)?.generation;
      if (!generation) return null;
      const receipt = await command(
        {
          type: "session.fork",
          session_id: sourceId,
          generation,
          command_id: crypto.randomUUID(),
          fork_id: id,
        },
        epoch,
      );
      if (
        receipt?.data.status !== "applied" ||
        receipt.data.target?.session_id !== id ||
        !client.isCurrentConnection(epoch)
      )
        return null;
      openSession(id);
      if (!(await waitReady(id, epoch)) || view(id)?.generation !== receipt.data.target.generation)
        return null;
      return receipt.data.target;
    },
    newSession(id = crypto.randomUUID(), expectedModel, provider, expectedEffort) {
      explicit.add(id);
      tracked.add(id);
      store.update(id, (v) => ({
        ...v,
        ...(provider ? { provider } : {}),
        historyCursor: null,
        ...(v.openRefused || expectedModel !== undefined
          ? { openRefused: null, synced: false }
          : {}),
      }));
      client.track(id, cursorOf(id), existingOnly.has(id), expectedModel, provider, expectedEffort);
      store.update(id, (v) => ({ ...v, requestId: client.subscriptionId(id) }));
      return id;
    },
    loadOlder(id) {
      const current = view(id);
      // A kept "busy" cursor must not auto-retry on scroll; only reloadHistory's explicit click
      // does.
      if (typeof current?.historyCursor === "string" && current.historyError !== "busy")
        requestHistory(id);
    },
    reloadHistory(id) {
      if (!view(id)) return;
      store.update(id, (v) => ({
        ...v,
        historyError: null,
        // "unavailable" cleared the cursor, so the page that failed is asked for again.
        ...(v.historyError === "unavailable" ? { historyCursor: v.historyRetryCursor } : {}),
      }));
      requestHistory(id);
    },
    async send(sessionId, text) {
      return (await actions.sendTurn(sessionId, text)) === "applied";
    },
    async sendTurn(sessionId, text) {
      if (!(await waitReady(sessionId, client.connectionId))) return "rejected";
      return control(sessionId, (generation, command_id) => ({
        type: "turn.send",
        session_id: sessionId,
        generation,
        command_id,
        text,
      }));
    },
    async fork(sourceId, text) {
      const epoch = client.connectionId;
      const source = view(sourceId);
      if (!ready(sourceId, epoch) || !source?.generation) return null;
      const id = crypto.randomUUID();
      const receipt = await command(
        {
          type: "session.fork",
          session_id: sourceId,
          generation: source.generation,
          command_id: crypto.randomUUID(),
          fork_id: id,
        },
        epoch,
      );
      if (
        receipt?.data.status !== "applied" ||
        receipt.data.target?.session_id !== id ||
        !client.isCurrentConnection(epoch)
      )
        return null;
      openSession(id);
      if (!(await waitReady(id, epoch)) || view(id)?.generation !== receipt.data.target.generation)
        return null;
      const turn = await command(
        {
          type: "turn.send",
          session_id: id,
          generation: receipt.data.target.generation,
          command_id: crypto.randomUUID(),
          text,
        },
        epoch,
      );
      return turn?.data.status === "applied" ? id : null;
    },
    interrupt: (id) =>
      control(id, (generation, command_id) => ({
        type: "turn.interrupt",
        session_id: id,
        generation,
        command_id,
      })),
    setModel: (id, model) =>
      control(id, (generation, command_id) => ({
        type: "session.set_model",
        session_id: id,
        generation,
        command_id,
        model,
      })),
    async setEffort(id, effort) {
      const asked = view(id)?.generation;
      const outcome = await control(id, (generation, command_id) => ({
        type: "session.set_effort",
        session_id: id,
        generation,
        command_id,
        effort,
      }));
      // The server sends no event for a pick, only this receipt; a reload reads it in the snapshot.
      if (outcome === "applied" && asked !== undefined && view(id)?.generation === asked)
        store.update(id, (v) => ({ ...v, nextEffort: v.info?.effort === effort ? "" : effort }));
      return outcome;
    },
    setMode: (id, mode) =>
      control(id, (generation, command_id) => ({
        type: "session.set_mode",
        session_id: id,
        generation,
        command_id,
        mode,
      })),
    async closeSession(id, expected) {
      if (expected && view(id)?.generation !== expected.generation) return "rejected";
      // A refused open has no subscribed actor to close.
      if (!expected && view(id)?.openRefused) {
        untrack(id);
        return "applied";
      }
      const subscription = client.subscriptionId(id);
      const before = leaving.get(id);
      const answer =
        before && before.subscription !== subscription
          ? before.answer // opened again while it closes: that close ends it
          : control(id, (generation, command_id) => ({
              type: "session.close",
              session_id: id,
              generation,
              command_id,
              ...(expected ? { turn_id: expected.turnId } : {}),
            }));
      leaving.set(id, { subscription, answer });
      const outcome = await answer;
      if (leaving.get(id)?.subscription === subscription) leaving.delete(id);
      // One that was opened again meanwhile stays: the answer is about the subscription before.
      const again = ![null, subscription].includes(client.subscriptionId(id));
      if (outcome === "applied" && !again) {
        closing.add(id);
        untrack(id);
      } else if (outcome !== "applied" && again) {
        // It did not close, and what it said meanwhile was not heard.
        client.untrack(id);
        trackSession(id, true);
      }
      return outcome;
    },
    openUrl(url) {
      client.send({ type: "open.url", url });
    },
    openVault(path) {
      client.send({ type: "open.vault", path });
    },
    checkForUpdates() {
      const ui = new URLSearchParams(window.location.search).get("ui");
      return ui !== null && /^[0-9a-f]{32}$/.test(ui) && client.send({ type: "updates.check", ui });
    },
  };
  return { store, client, actions };
}

export function readToken(
  location: { hash: string; pathname: string; search: string },
  storage: Pick<Storage, "getItem" | "setItem">,
  history: Pick<History, "replaceState">,
): string | null {
  const match = /(?:^#|[#&])token=([^&]+)/.exec(location.hash);
  if (match?.[1]) {
    const token = decodeURIComponent(match[1]);
    try {
      storage.setItem(TOKEN_KEY, token);
    } catch {
      // storage refused (private mode, quota): the token still serves this page load
    }
    history.replaceState(null, "", `${location.pathname}${location.search}`);
    return token;
  }
  try {
    return storage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

/** React access to an external store's snapshot (the AppStore, or the RestStore). */
export function useSnapshot<T>(store: {
  subscribe(listener: () => void): () => void;
  getSnapshot(): T;
}): T {
  return useSyncExternalStore(store.subscribe, store.getSnapshot);
}
