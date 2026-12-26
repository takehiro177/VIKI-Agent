// @vitest-environment node
// @ts-expect-error no @types/node in this browser-focused tsconfig; Node itself is present
// under Vitest, which runs tests through Node, not a bundled browser.
import { readFileSync } from "node:fs";
// @ts-expect-error see above
import { fileURLToPath } from "node:url";
import { expect, test, vi } from "vitest";
import { keepListings, lastConnections } from "./connectionListing";
import {
  ModelConnectionError,
  type ModelConnectionsApi,
  type ModelConnectionsListing,
} from "./modelConnectionsApi";

function listing(revision: number): ModelConnectionsListing {
  return { revision, connections: [], default_model: null };
}

test("main.tsx gives the window the wrapped connections client", () => {
  // `here` stays a variable: Vite rewrites `new URL(literal, import.meta.url)` written inline.
  const here = import.meta.url;
  const source: string = readFileSync(fileURLToPath(new URL("../../main.tsx", here)), "utf-8");
  expect(source).toMatch(
    /^const modelConnectionsApi = keepListings\(createModelConnectionsApi\(token\)\);$/m,
  );
  expect(source).toContain("<ModelConnectionsContext.Provider value={modelConnectionsApi}>");
});

function fakeApi(overrides: Partial<ModelConnectionsApi> = {}): ModelConnectionsApi {
  return {
    list: vi.fn(async () => listing(1)),
    save: vi.fn(async () => listing(2)),
    remove: vi.fn(async () => listing(3)),
    updateKey: vi.fn(async () => listing(4)),
    test: vi.fn(async () => []),
    discover: vi.fn(async () => []),
    ...overrides,
  };
}

test("an unwrapped api keeps nothing", async () => {
  const api = fakeApi();
  await api.list();
  expect(lastConnections(api)).toBeNull();
});

test.each([
  ["list", (api: ModelConnectionsApi) => api.list(), 1],
  ["save", (api: ModelConnectionsApi) => api.save(1, {} as never), 2],
  ["remove", (api: ModelConnectionsApi) => api.remove(1, "id"), 3],
  ["updateKey", (api: ModelConnectionsApi) => api.updateKey("id", 1, "k"), 4],
])("%s records its result and returns it unchanged", async (_name, call, revision) => {
  const api = keepListings(fakeApi());
  expect(lastConnections(api)).toBeNull();
  expect(await call(api)).toEqual(listing(revision));
  expect(lastConnections(api)).toEqual(listing(revision));
});

test("list() always reaches the original", async () => {
  const original = fakeApi();
  const api = keepListings(original);
  await api.list();
  await api.list();
  expect(original.list).toHaveBeenCalledTimes(2);
});

test("a lower revision does not replace a higher one, an equal one does", async () => {
  const reads = [listing(5), listing(3), { ...listing(5), default_model: "x" }];
  const api = keepListings(fakeApi({ list: vi.fn(async () => reads.shift() as never) }));
  await api.list();
  await api.list();
  expect(lastConnections(api)?.revision).toBe(5);
  await api.list();
  expect(lastConnections(api)?.default_model).toBe("x");
});

test("an error records nothing and rejects unchanged", async () => {
  const error = new ModelConnectionError("unavailable");
  const list = vi.fn<ModelConnectionsApi["list"]>().mockResolvedValueOnce(listing(1));
  const api = keepListings(fakeApi({ list, save: vi.fn().mockRejectedValue(error) }));
  await expect(api.save(1, {} as never)).rejects.toBe(error);
  expect(lastConnections(api)).toBeNull();
  await api.list();
  await expect(api.save(1, {} as never)).rejects.toBe(error);
  expect(lastConnections(api)).toEqual(listing(1));
});

test("two wrapped apis keep separate listings", async () => {
  const one = keepListings(fakeApi());
  const two = keepListings(fakeApi());
  await one.list();
  expect(lastConnections(two)).toBeNull();
});

test("other members stay reachable and an absent testTools stays absent", async () => {
  const magpie = {} as never;
  const original = fakeApi({ magpie });
  const api = keepListings(original);
  expect(api.magpie).toBe(magpie);
  expect(await api.test({} as never)).toEqual([]);
  expect("testTools" in api).toBe(false);
});
