import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { StarterPlan } from "../clients/app/shellApi";
import type { BotRow, BotsList } from "../clients/messaging/botsApi";
import type { ProfileDefinition } from "../clients/profiles/profileApi";
import { TEAM } from "../components/Bots/team";
import { TEAM_TEXT_HASH } from "../components/Bots/teamText";
import {
  SEEN_KEY,
  seenOf,
  useVaultUpdates,
  type VaultUpdatesInput,
  withSeen,
} from "./vaultUpdates";

afterEach(cleanup);

const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";
const chief = TEAM[0] as (typeof TEAM)[number];

const uid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const stored = (map: unknown) => ({ [SEEN_KEY]: JSON.stringify(map) });

const plan = (over: Partial<StarterPlan> = {}): StarterPlan => ({
  state: "available",
  from_version: 32,
  to_version: 33,
  notify: true,
  items: [],
  agents: null,
  ...over,
});
const none = plan({ state: "none", from_version: null, notify: false });

const seatBot = (workspace = A) =>
  ({
    bot_id: "chief",
    workspace_id: workspace,
    profile_id: chief.profileId,
    profile: { revision: 1, archived: false, identity: { name: chief.name } },
  }) as BotRow;

const definition = (instructions: string) =>
  ({
    archived: false,
    document: {
      identity: { name: chief.name, purpose: chief.starter.purpose },
      instructions,
    },
  }) as unknown as ProfileDefinition;

function input(
  over: {
    plan?: (id: string, base?: number) => Promise<StarterPlan>;
    bots?: BotRow[];
    text?: string;
    effective?: Record<string, unknown> | null;
  } = {},
) {
  const rows = over.bots ?? [seatBot()];
  return {
    vaultId: A as string | null,
    effective: over.effective === undefined ? {} : over.effective,
    starterPlan: vi.fn(over.plan ?? (async () => plan())),
    botsApi: { list: vi.fn(async () => ({ bots: rows }) as BotsList) },
    profileApi: { get: vi.fn(async () => definition(over.text ?? "mine")) },
    patch: vi.fn(async (_changes: Record<string, unknown>) => {}),
  };
}

const run = (props: VaultUpdatesInput) =>
  renderHook((next: VaultUpdatesInput) => useVaultUpdates(next), { initialProps: props });

const settled = () => act(async () => new Promise<void>((done) => setTimeout(done, 0)));

const patched = (props: ReturnType<typeof input>) =>
  JSON.parse(props.patch.mock.calls.at(-1)?.[0][SEEN_KEY] as string);

test("seenOf reads one vault and ignores anything unusable", () => {
  expect(seenOf(stored({ [A]: { base: 31, team: "0123abcd" } }), A)).toEqual({
    base: 31,
    team: "0123abcd",
  });
  for (const value of ["x", "[1]", "null", JSON.stringify({ [A]: { base: true, team: "X" } })]) {
    expect(seenOf({ [SEEN_KEY]: value }, A)).toEqual({});
  }
  expect(seenOf(null, A)).toEqual({});
});

test("withSeen keeps other vaults, sorts keys and drops unknown ids only past 64", () => {
  expect(withSeen(stored({ [B]: { starter: 3 } }), A, { starter: 4 }, [A])).toBe(
    JSON.stringify({ [A]: { starter: 4 }, [B]: { starter: 3 } }),
  );
  const many = Object.fromEntries(Array.from({ length: 64 }, (_, n) => [uid(n), { base: 1 }]));
  const next = JSON.parse(withSeen(stored(many), A, { base: 2 }, [uid(5)]));
  expect(Object.keys(next)).toHaveLength(64);
  expect(next[A]).toEqual({ base: 2 });
  expect(next[uid(5)]).toEqual({ base: 1 });
});

test("withSeen drops other vaults to stay within 8192 characters", () => {
  const long = Object.fromEntries(
    Array.from({ length: 10 }, (_, n) => [`${n}`.padEnd(1000, "x"), { base: 1 }]),
  );
  const next = withSeen(stored(long), A, { starter: 4 }, []);
  expect(next.length).toBeLessThanOrEqual(8192);
  expect(JSON.parse(next)[A]).toEqual({ starter: 4 });
  expect(Object.keys(JSON.parse(next)).length).toBeGreaterThan(1);
});

test("a starter vault behind shows files and differing Bot text", async () => {
  const props = input();
  const { result } = run(props);
  await waitFor(() => expect(result.current.files?.to_version).toBe(33));
  expect(result.current.bots).toBe(1);
  expect(props.starterPlan.mock.calls).toEqual([[A]]);
  expect(props.patch).not.toHaveBeenCalled();
});

test("nothing is read before settings load", async () => {
  const props = input({ effective: null });
  const hook = run(props);
  await settled();
  expect(props.starterPlan).not.toHaveBeenCalled();
  hook.rerender({ ...props, effective: {} });
  await waitFor(() => expect(hook.result.current.files).not.toBeNull());
});

test("each vault is read once, not again on a settings change", async () => {
  const props = input();
  const hook = run(props);
  await waitFor(() => expect(hook.result.current.files).not.toBeNull());
  hook.rerender({ ...props, effective: { other: 1 } });
  await settled();
  expect(props.starterPlan).toHaveBeenCalledTimes(1);
});

test("a late answer for another vault is dropped", async () => {
  let late: (value: StarterPlan) => void = () => {};
  const props = input({
    bots: [],
    plan: (id) =>
      id === A ? new Promise((done) => (late = done)) : Promise.resolve(plan({ to_version: 40 })),
  });
  const hook = run(props);
  await settled();
  hook.rerender({ ...props, vaultId: B });
  await waitFor(() => expect(hook.result.current.files?.to_version).toBe(40));
  await act(async () => late(plan()));
  expect(hook.result.current.files?.to_version).toBe(40);
});

test("a hand-built vault with a seat and no base saves today's version and shows no files", async () => {
  const props = input({ plan: async () => none });
  const { result } = run(props);
  await waitFor(() => expect(props.patch).toHaveBeenCalled());
  await settled();
  expect(patched(props)).toEqual({ [A]: { base: 33 } });
  expect(result.current.files).toBeNull();
  expect(props.starterPlan.mock.calls).toEqual([[A], [A, 33]]);
});

test("an older review record counts on the first read of a hand-built vault", async () => {
  const hand = { ...plan(), hand_built: true as const };
  const props = input({ plan: async (_id, base) => (base === undefined ? none : hand) });
  const { result } = run(props);
  await waitFor(() => expect(result.current.files).toEqual(hand));
  expect(patched(props)).toEqual({ [A]: { base: 33 } });
});

test("Dismiss leaves a part that a review button already hid", async () => {
  const props = input();
  const { result } = run(props);
  await waitFor(() => expect(result.current.bots).toBe(1));
  act(() => result.current.hide("files"));
  act(() => result.current.dismiss());
  expect(patched(props)).toEqual({ [A]: { team: TEAM_TEXT_HASH } });
});

test("Dismiss keeps a base that is still being saved", async () => {
  const hand = { ...plan(), hand_built: true as const };
  const props = input({ plan: async (_id, base) => (base === undefined ? none : hand) });
  const { result } = run(props);
  await waitFor(() => expect(result.current.files).toEqual(hand));
  act(() => result.current.dismiss());
  expect(patched(props)[A]).toMatchObject({ base: 33, starter: 33 });
});

test("a new refresh key reads again, so updated Bot text leaves the notice", async () => {
  const props = input();
  const hook = run(props);
  await waitFor(() => expect(hook.result.current.bots).toBe(1));
  props.profileApi.get.mockImplementation(async () => definition(chief.starter.instructions));
  hook.rerender({ ...props, refreshKey: "settings" });
  await waitFor(() => expect(hook.result.current.bots).toBe(0));
  expect(hook.result.current.files).not.toBeNull();
});

test("a hand-built vault with a saved base is planned from it", async () => {
  const hand = { ...plan(), hand_built: true as const };
  const props = input({
    plan: async (_id, base) => (base === undefined ? none : hand),
    effective: stored({ [A]: { base: 32 } }),
  });
  const { result } = run(props);
  await waitFor(() => expect(result.current.files).toEqual(hand));
  expect(props.starterPlan.mock.calls).toEqual([[A], [A, 32]]);
  expect(props.patch).not.toHaveBeenCalled();
});

test("a hand-built vault without a seat Bot shows no files and saves nothing", async () => {
  const props = input({ plan: async () => none, bots: [seatBot(B)] });
  const { result } = run(props);
  await settled();
  expect(result.current).toMatchObject({ files: null, bots: 0 });
  expect(props.starterPlan).toHaveBeenCalledTimes(1);
  expect(props.patch).not.toHaveBeenCalled();
  expect(props.profileApi.get).not.toHaveBeenCalled();
});

test("equal Bot text, or a plan that does not notify, shows nothing", async () => {
  const props = input({
    text: chief.starter.instructions,
    plan: async () => plan({ notify: false }),
  });
  const { result } = run(props);
  await settled();
  expect(result.current).toMatchObject({ files: null, bots: 0 });
});

test("a dismissed version and seat text stay hidden, and profiles are not read", async () => {
  const props = input({ effective: stored({ [A]: { starter: 33, team: TEAM_TEXT_HASH } }) });
  const { result } = run(props);
  await settled();
  expect(result.current).toMatchObject({ files: null, bots: 0 });
  expect(props.profileApi.get).not.toHaveBeenCalled();
});

test("a higher version or changed seat text shows again", async () => {
  const props = input({ effective: stored({ [A]: { starter: 32, team: "00000000" } }) });
  const { result } = run(props);
  await waitFor(() => expect(result.current.files).not.toBeNull());
  expect(result.current.bots).toBe(1);
});

test("a failed read hides only its own part, and Dismiss leaves it unsaved", async () => {
  const filesFail = input({ plan: () => Promise.reject(new Error("no")) });
  const first = run(filesFail);
  await waitFor(() => expect(first.result.current.bots).toBe(1));
  expect(first.result.current.files).toBeNull();
  act(() => first.result.current.dismiss());
  expect(patched(filesFail)).toEqual({ [A]: { team: TEAM_TEXT_HASH } });

  const botsFail = input();
  botsFail.profileApi.get.mockRejectedValue(new Error("no"));
  const second = run(botsFail);
  await waitFor(() => expect(second.result.current.files).not.toBeNull());
  expect(second.result.current.bots).toBe(0);
  act(() => second.result.current.dismiss());
  expect(patched(botsFail)).toEqual({ [A]: { starter: 33 } });
});

test("Dismiss saves the version and hash, keeps base and other vaults", async () => {
  const hand = { ...plan(), hand_built: true as const };
  const props = input({
    plan: async (_id, base) => (base === undefined ? none : hand),
    effective: stored({ [A]: { base: 31 }, [B]: { starter: 2 } }),
  });
  const { result } = run(props);
  await waitFor(() => expect(result.current.files).not.toBeNull());
  act(() => result.current.dismiss());
  expect(patched(props)).toEqual({
    [A]: { base: 31, starter: 33, team: TEAM_TEXT_HASH },
    [B]: { starter: 2 },
  });
  expect(result.current).toMatchObject({ files: null, bots: 0 });
});

test("a failed Dismiss hides the notice in this window and never throws", async () => {
  const props = input();
  props.patch.mockRejectedValue(new Error("no"));
  const hook = run(props);
  await waitFor(() => expect(hook.result.current.files).not.toBeNull());
  await act(async () => hook.result.current.dismiss());
  expect(hook.result.current).toMatchObject({ files: null, bots: 0 });
  hook.rerender({ ...props, vaultId: null });
  hook.rerender(props);
  await settled();
  expect(hook.result.current).toMatchObject({ files: null, bots: 0 });
});

test("hide removes one part of one vault in this window", async () => {
  const props = input();
  const { result } = run(props);
  await waitFor(() => expect(result.current.files).not.toBeNull());
  act(() => result.current.hide("files"));
  expect(result.current).toMatchObject({ files: null, bots: 1 });
  act(() => result.current.hide("bots"));
  expect(result.current.bots).toBe(0);
  expect(props.patch).not.toHaveBeenCalled();
});
