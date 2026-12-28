import type { AgentProvider } from "../../protocol";
import { hasOwnAccount } from "../../state/chatAgents";
import type { ProfileLaunchApi, ProviderCatalogView, ProviderModelView } from "./profileLaunchApi";

export const FRESH_MS = 30_000;
export const CATALOG_SETTLE_MS = 2_000;

type CatalogRead = Pick<ProfileLaunchApi, "capabilities" | "models">;
interface Pair {
  capabilities: ProviderCatalogView;
  models: ProviderModelView;
}
type Outcome = { [K in keyof Pair]: PromiseSettledResult<Pair[K]> };

export interface CatalogCache extends CatalogRead {
  refresh(provider: string): void;
}

function agree({ capabilities: c, models: m }: Pair): boolean {
  return (
    c.provider === m.provider &&
    c.adapter_version === m.adapter_version &&
    c.native_version === m.native_version &&
    c.observed_at === m.observed_at &&
    c.catalog_key === m.catalog_key
  );
}

function fulfilled(outcome: Outcome): Pair | null {
  const { capabilities, models } = outcome;
  return capabilities.status === "fulfilled" && models.status === "fulfilled"
    ? { capabilities: capabilities.value, models: models.value }
    : null;
}

/**
 * Every view's model menu reads this pair, so keeping it lets the menus show at once.
 * Models and capabilities are always read together: the profile review compares their
 * observation stamps, and the server records a new one at many ordinary chat starts.
 */
export function createCatalogCache(
  read: CatalogRead,
  options: { cancelled: () => Error; now?: () => number },
): CatalogCache {
  const now = options.now ?? Date.now;
  const stored = new Map<string, { pair: Pair; at: number }>();
  const reading = new Map<string, Promise<Outcome>>();

  async function readBoth(provider: string): Promise<Outcome> {
    const [capabilities, models] = await Promise.allSettled([
      read.capabilities(provider),
      read.models(provider),
    ]);
    return { capabilities, models };
  }

  async function load(provider: string): Promise<Outcome> {
    let outcome = await readBoth(provider);
    let pair = fulfilled(outcome);
    if (pair && !agree(pair)) {
      outcome = await readBoth(provider);
      pair = fulfilled(outcome);
    }
    if (pair && agree(pair)) {
      // An empty list is the server's current answer: do not keep showing an older one.
      if (pair.models.models.length > 0) stored.set(provider, { pair, at: now() });
      else stored.delete(provider);
    }
    return outcome;
  }

  function start(provider: string): Promise<Outcome> {
    let current = reading.get(provider);
    if (!current) {
      current = load(provider).finally(() => reading.delete(provider));
      reading.set(provider, current);
    }
    return current;
  }

  function waitFor<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<T> {
    if (!signal) return promise;
    return new Promise<T>((resolve, reject) => {
      const abort = (): void => {
        signal.removeEventListener("abort", abort);
        reject(options.cancelled());
      };
      signal.addEventListener("abort", abort);
      promise.then(resolve, reject).then(() => signal.removeEventListener("abort", abort));
    });
  }

  async function part<K extends keyof Pair>(
    key: K,
    provider: string,
    signal: AbortSignal | undefined,
  ): Promise<Pair[K]> {
    if (signal?.aborted) throw options.cancelled();
    const entry = stored.get(provider);
    if (entry) {
      if (now() - entry.at > FRESH_MS) void start(provider);
      return entry.pair[key];
    }
    const result = (await waitFor(start(provider), signal))[key];
    if (result.status === "rejected") throw result.reason;
    return result.value;
  }

  return {
    capabilities: (provider, signal) => part("capabilities", provider, signal),
    models: (provider, signal) => part("models", provider, signal),
    refresh(provider) {
      // A read that is already going may hold the older answer, so one more follows it.
      const going = reading.get(provider);
      void (going ? going.then(() => start(provider)) : start(provider));
    },
  };
}

interface ClaudeStartStore {
  getSnapshot(): {
    sessions: Record<
      string,
      { info: { provider?: AgentProvider; model: string } | null } | undefined
    >;
  };
  subscribe(listener: () => void): () => void;
}

/**
 * The server records a chat's model menu just after it sends that chat's session.started,
 * so a Claude start makes the browser's copy out of date. Connection chats record no menu.
 */
export function refreshAfterClaudeStarts(
  store: ClaudeStartStore,
  refresh: () => void,
  schedule: (fire: () => void, ms: number) => unknown,
): () => void {
  const seen = new WeakSet<object>();
  let pending = false;
  const fire = (): void => {
    pending = false;
    refresh();
  };
  // The store notifies on every streamed token, so this stays a plain loop.
  const scan = (): boolean => {
    let claudeStart = false;
    const sessions = store.getSnapshot().sessions;
    for (const id in sessions) {
      const info = sessions[id]?.info;
      if (!info || seen.has(info)) continue;
      seen.add(info);
      if (!hasOwnAccount(info.provider) && !info.model.startsWith("viki-llm/")) claudeStart = true;
    }
    return claudeStart;
  };
  scan();
  return store.subscribe(() => {
    if (scan() && !pending) {
      pending = true;
      schedule(fire, CATALOG_SETTLE_MS);
    }
  });
}
