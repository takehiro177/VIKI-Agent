// @vitest-environment node
// @ts-expect-error no @types/node in this browser-focused tsconfig; Node itself is present
// under Vitest, which runs tests through Node, not a bundled browser.
import { readFileSync } from "node:fs";
// @ts-expect-error see above
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import type { AgentProvider } from "../../protocol";
import { AppStore } from "../../state/store";
import type { ProviderCatalogView, ProviderModelView } from "./profileLaunchApi";
import {
  CATALOG_SETTLE_MS,
  createCatalogCache,
  FRESH_MS,
  refreshAfterClaudeStarts,
} from "./providerCatalogCache";

interface Deferred<T> {
  promise: Promise<T>;
  resolve(value: T): void;
  reject(error: unknown): void;
}
function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

// Reads that stay pending until a test settles them, in call order.
function fakeRead() {
  const capabilities: Deferred<ProviderCatalogView>[] = [];
  const models: Deferred<ProviderModelView>[] = [];
  const read = {
    capabilities: vi.fn((_provider: string) => {
      const next = deferred<ProviderCatalogView>();
      capabilities.push(next);
      return next.promise;
    }),
    models: vi.fn((_provider: string) => {
      const next = deferred<ProviderModelView>();
      models.push(next);
      return next.promise;
    }),
  };
  return { read, capabilities, models };
}

const observation = (n: number) => ({
  provider: "claude",
  adapter_version: "profile-v1",
  native_version: "2.1.259",
  observed_at: `2026-09-21T00:00:0${n}.000Z`,
  catalog_key: String(n).repeat(64),
});
const catalogAt = (n: number): ProviderCatalogView => ({ ...observation(n), capabilities: [] });
const modelsAt = (n: number, values: string[] = [`model-${n}`]): ProviderModelView => ({
  ...observation(n),
  status: "supported",
  models: values.map((value) => ({ value, label: value, description: "" })),
});

// Lets the async read chain advance without timers.
async function tick(): Promise<void> {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
}

function setup() {
  const fake = fakeRead();
  const clock = { time: 0 };
  const cache = createCatalogCache(fake.read, {
    cancelled: () => new Error("cancelled"),
    now: () => clock.time,
  });
  const answer = async (n: number, values?: string[]) => {
    const index = fake.capabilities.length - 1;
    fake.capabilities[index]?.resolve(catalogAt(n));
    fake.models[index]?.resolve(modelsAt(n, values));
    await tick();
  };
  return { ...fake, clock, cache, answer };
}

describe("catalog cache", () => {
  it("shares one read between concurrent models and capabilities callers", async () => {
    const { read, capabilities, models, cache } = setup();
    const first = cache.models("claude");
    const second = cache.models("claude");
    const caps = cache.capabilities("claude");
    expect(read.capabilities).toHaveBeenCalledTimes(1);
    expect(read.models).toHaveBeenCalledTimes(1);
    capabilities[0]?.resolve(catalogAt(1));
    models[0]?.resolve(modelsAt(1));
    const [a, b, c] = await Promise.all([first, second, caps]);
    expect(a).toBe(b);
    expect(a.observed_at).toBe(c.observed_at);
    expect(a.catalog_key).toBe(c.catalog_key);
  });

  it("serves a stored pair and refreshes in the background only after FRESH_MS", async () => {
    const { read, clock, cache, answer } = setup();
    const first = cache.models("claude");
    await answer(1);
    expect((await first).models[0]?.value).toBe("model-1");

    clock.time = FRESH_MS;
    expect((await cache.models("claude")).models[0]?.value).toBe("model-1");
    expect(read.models).toHaveBeenCalledTimes(1);

    clock.time = FRESH_MS + 1;
    expect((await cache.models("claude")).models[0]?.value).toBe("model-1");
    expect((await cache.capabilities("claude")).observed_at).toBe(catalogAt(1).observed_at);
    expect(read.models).toHaveBeenCalledTimes(2);
    expect(read.capabilities).toHaveBeenCalledTimes(2);

    await answer(2);
    expect((await cache.models("claude")).models[0]?.value).toBe("model-2");
    expect((await cache.capabilities("claude")).observed_at).toBe(catalogAt(2).observed_at);
    expect(read.models).toHaveBeenCalledTimes(2);
  });

  it("reads again when the parts disagree and stores nothing if they still do", async () => {
    const { read, capabilities, models, cache } = setup();
    const caps = cache.capabilities("claude");
    const list = cache.models("claude");
    capabilities[0]?.resolve(catalogAt(1));
    models[0]?.resolve(modelsAt(2));
    await tick();
    expect(read.models).toHaveBeenCalledTimes(2);
    capabilities[1]?.resolve(catalogAt(3));
    models[1]?.resolve(modelsAt(4));
    expect((await caps).observed_at).toBe(catalogAt(3).observed_at);
    expect((await list).observed_at).toBe(modelsAt(4).observed_at);

    const next = cache.models("claude");
    expect(read.models).toHaveBeenCalledTimes(3);
    capabilities[2]?.resolve(catalogAt(5));
    models[2]?.resolve(modelsAt(5));
    expect((await next).models[0]?.value).toBe("model-5");
  });

  it("stores the pair when the second read agrees", async () => {
    const { read, capabilities, models, cache } = setup();
    const list = cache.models("claude");
    capabilities[0]?.resolve(catalogAt(1));
    models[0]?.resolve(modelsAt(2));
    await tick();
    capabilities[1]?.resolve(catalogAt(3));
    models[1]?.resolve(modelsAt(3));
    expect((await list).models[0]?.value).toBe("model-3");
    await cache.models("claude");
    expect(read.models).toHaveBeenCalledTimes(2);
  });

  it("does not store an empty list and drops an older pair when the server now has none", async () => {
    const { read, clock, cache, answer } = setup();
    const empty = cache.models("claude");
    await answer(1, []);
    expect((await empty).models).toEqual([]);
    const again = cache.models("claude");
    expect(read.models).toHaveBeenCalledTimes(2);
    await answer(2);
    await again;

    clock.time = FRESH_MS + 1;
    expect((await cache.models("claude")).models[0]?.value).toBe("model-2");
    await answer(3, []);
    const next = cache.models("claude");
    expect(read.models).toHaveBeenCalledTimes(4);
    await answer(4);
    expect((await next).models[0]?.value).toBe("model-4");
  });

  it("keeps the stored pair when a background read fails", async () => {
    const { read, capabilities, models, clock, cache, answer } = setup();
    const first = cache.models("claude");
    await answer(1);
    await first;

    clock.time = FRESH_MS + 1;
    await cache.models("claude");
    capabilities[1]?.reject(new Error("offline"));
    models[1]?.resolve(modelsAt(2));
    await tick();
    expect((await cache.models("claude")).models[0]?.value).toBe("model-1");
    expect(read.models.mock.calls.length).toBeGreaterThanOrEqual(2);
  });

  it("rejects an aborted caller at once while the read still stores for the others", async () => {
    const { read, cache, answer } = setup();
    const controller = new AbortController();
    const removed = vi.spyOn(controller.signal, "removeEventListener");
    const aborted = cache.models("claude", controller.signal);
    const other = cache.models("claude");
    controller.abort();
    await expect(aborted).rejects.toThrow("cancelled");
    expect(removed).toHaveBeenCalled();
    await answer(1);
    expect((await other).models[0]?.value).toBe("model-1");
    await cache.models("claude");
    expect(read.models).toHaveBeenCalledTimes(1);
  });

  it("rejects an already aborted caller before any read", async () => {
    const { read, cache } = setup();
    const controller = new AbortController();
    controller.abort();
    await expect(cache.capabilities("claude", controller.signal)).rejects.toThrow("cancelled");
    expect(read.capabilities).not.toHaveBeenCalled();
    expect(read.models).not.toHaveBeenCalled();
  });

  it("gives each caller its own part's error when nothing is stored", async () => {
    const { read, capabilities, models, cache } = setup();
    const failure = new Error("capabilities down");
    const caps = cache.capabilities("claude");
    const list = cache.models("claude");
    capabilities[0]?.reject(failure);
    models[0]?.resolve(modelsAt(1));
    await expect(caps).rejects.toBe(failure);
    expect((await list).models[0]?.value).toBe("model-1");
    const next = cache.models("claude");
    expect(read.models).toHaveBeenCalledTimes(2);
    capabilities[1]?.resolve(catalogAt(2));
    models[1]?.resolve(modelsAt(2));
    await next;
  });

  it("a refresh during a read is followed by one more, which may hold the newer menu", async () => {
    const { read, cache, answer } = setup();
    const first = cache.models("claude");
    cache.refresh("claude");
    cache.refresh("claude");
    expect(read.models).toHaveBeenCalledTimes(1);
    await answer(1);
    await first;
    expect(read.models).toHaveBeenCalledTimes(2);
    await answer(2);
    expect((await cache.models("claude")).models[0]?.value).toBe("model-2");
    expect(read.models).toHaveBeenCalledTimes(2);
  });

  it("refresh starts one read at a time and swallows its failure", async () => {
    const { read, capabilities, models, cache } = setup();
    cache.refresh("claude");
    cache.refresh("claude");
    expect(read.models).toHaveBeenCalledTimes(1);
    capabilities[0]?.reject(new Error("offline"));
    models[0]?.reject(new Error("offline"));
    await tick();
    cache.refresh("claude");
    expect(read.models).toHaveBeenCalledTimes(2);
  });

  it("refresh replaces a stored pair that is still fresh", async () => {
    const { read, cache, answer } = setup();
    const first = cache.models("claude");
    await answer(1);
    expect((await first).models[0]?.value).toBe("model-1");
    cache.refresh("claude");
    expect(read.models).toHaveBeenCalledTimes(2);
    await answer(2);
    // Still inside FRESH_MS: the next menu gets the refreshed pair without another read.
    expect((await cache.models("claude")).models[0]?.value).toBe("model-2");
    expect(read.models).toHaveBeenCalledTimes(2);
  });
});

type Info = { provider?: AgentProvider; model: string };
function fakeStore(initial: Record<string, Info> = {}) {
  let sessions: Record<string, { info: Info | null } | undefined> = {};
  for (const id of Object.keys(initial)) sessions[id] = { info: initial[id] ?? null };
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => ({ sessions }),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start(id: string, info: Info) {
      sessions = { ...sessions, [id]: { info } };
      for (const listener of [...listeners]) listener();
    },
    /** A notification that changes no session's info, like a streamed token. */
    notify() {
      for (const listener of [...listeners]) listener();
    },
  };
}

describe("main.tsx", () => {
  it("reads the Claude catalog at startup and after Claude chats start", () => {
    // `here` stays a variable: Vite rewrites `new URL(literal, import.meta.url)` written inline.
    const here = import.meta.url;
    const source: string = readFileSync(fileURLToPath(new URL("../../main.tsx", here)), "utf-8");
    expect(source).toMatch(/^profileLaunchApi\.refreshCatalog\("claude"\);$/m);
    expect(source).toMatch(
      /^refreshAfterClaudeStarts\(\s+viki\.store,\s+\(\) => profileLaunchApi\.refreshCatalog\("claude"\),/m,
    );
  });
});

describe("refreshAfterClaudeStarts", () => {
  function harness(initial?: Record<string, Info>) {
    const store = fakeStore(initial);
    const refresh = vi.fn();
    const scheduled: { fire: () => void; ms: number }[] = [];
    const stop = refreshAfterClaudeStarts(store, refresh, (fire, ms) => {
      scheduled.push({ fire, ms });
    });
    return { store, refresh, scheduled, stop };
  }

  it("accepts the real store", () => {
    refreshAfterClaudeStarts(
      new AppStore(),
      () => undefined,
      () => undefined,
    )();
  });

  it("schedules one refresh after the settle delay for a new Claude start", () => {
    const { store, refresh, scheduled } = harness();
    store.start("a", { provider: "claude", model: "sonnet" });
    expect(scheduled.map((entry) => entry.ms)).toEqual([CATALOG_SETTLE_MS]);
    expect(refresh).not.toHaveBeenCalled();
    scheduled[0]?.fire();
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("gives one refresh for several starts before it fires, then can schedule again", () => {
    const { store, refresh, scheduled } = harness();
    store.start("a", { model: "sonnet" });
    store.start("b", { model: "opus" });
    store.start("c", { provider: "claude", model: "haiku" });
    expect(scheduled).toHaveLength(1);
    scheduled[0]?.fire();
    expect(refresh).toHaveBeenCalledTimes(1);
    store.start("d", { model: "sonnet" });
    expect(scheduled).toHaveLength(2);
  });

  it("ignores Codex and connection chats and repeated notifications", () => {
    const { store, scheduled } = harness();
    store.start("a", { provider: "codex", model: "gpt" });
    store.start("b", { model: "viki-llm/some-model" });
    expect(scheduled).toHaveLength(0);
    store.start("c", { model: "sonnet" });
    scheduled[0]?.fire();
    store.notify();
    expect(scheduled).toHaveLength(1);
  });

  it("counts infos present at subscription as seen", () => {
    const { store, scheduled } = harness({ a: { model: "sonnet" } });
    store.start("b", { provider: "codex", model: "gpt" });
    expect(scheduled).toHaveLength(0);
    store.start("c", { model: "sonnet" });
    expect(scheduled).toHaveLength(1);
  });

  it("stops scheduling after unsubscribe", () => {
    const { store, scheduled, stop } = harness();
    stop();
    store.start("a", { model: "sonnet" });
    expect(scheduled).toHaveLength(0);
  });
});
