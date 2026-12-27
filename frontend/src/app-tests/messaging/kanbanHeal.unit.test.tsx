/**
 * The Kanban card healer as App wires it (AC-12): a stopped card's one retry goes through Start with
 * `retry: true` under its keyed session; a card whose retry is used (or whose start budget is spent)
 * goes to the Ops Bot over the Ops route, then its task thread; a thread that never opens gives the
 * Ops claim back; no Ops seat means no delivery; a run its owner stopped is neither retried nor
 * delivered. Built on the rig `kanbanLine.unit.test.tsx` shares (`kanbanHarness.tsx`).
 */
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { CardLineApiError } from "../../clients/code/cardLineApi";
import type { BotCardRun, BotRow } from "../../clients/messaging/botsApi";
import { keyedSession } from "../../components/Kanban/cardStarts";
import {
  opsThreadMessage,
  resumePlainThreadMessage,
  resumeThreadMessage,
} from "../../components/Kanban/kanbanMessage";
import { resetRoots } from "../../state/sessionRoots";
import { HANG_GUARD_MS, TEST_HANG_GUARD_MS } from "../../testing/hangGuard";
import { FAKE_WORKSPACE_ID } from "../../testShell";
import {
  CODE_ID,
  click,
  ENGINEER,
  mount,
  openKanban,
  openThreads,
  seatBot,
  sentText,
  settled,
  TODO_REF,
  verifier,
} from "./kanbanHarness";

const OPS = "00000000-0000-4000-8000-0000000000a1";
/** The session of the Engineer's ended run (a Bots row carries it, as the server sends it). */
const WORKER_SESSION = "00000000-0000-4000-8000-0000000000a2";
const HEX = /^[0-9a-f]{64}$/;
const PLAIN = ["owner/engineer"];
const CODE = ["owner/engineer", "project/app"];

beforeEach(() => {
  window.sessionStorage.clear();
  resetRoots();
});
afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
  resetRoots();
});

const until = (check: () => void) => waitFor(check, { timeout: HANG_GUARD_MS });

/** The Engineer, whose task run of the card ended long ago: the card is stopped, a retry is due. */
const stoppedEngineer = (over: Partial<BotCardRun> = {}): BotRow =>
  seatBot(ENGINEER, "engineer", "Engineer", {
    card_runs: [
      {
        ref: TODO_REF,
        kind: "task",
        fixes: 0,
        state: "ended",
        started_at: "2026-12-05T10:01:00.000Z",
        ended_at: "2026-12-05T10:05:00.000Z",
        session_id: WORKER_SESSION,
        ...over,
      },
    ],
  } as Partial<BotRow>);

const opsBot = seatBot(OPS, "ops", "Ops");

/** Lets what the runner started by itself run: macrotasks, since the keys hash off the microtask queue. */
async function pump(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await act(async () => {
      await new Promise((done) => setTimeout(done, 0));
    });
    await settled();
  }
}

// A todo card with no hand-off marker whose run ended after its last change is stopped too: its
// retry still sends the resume text, not the first-start text.
test.each([
  ["plain", "working", PLAIN, [], resumePlainThreadMessage],
  ["code", "working", CODE, [CODE_ID], resumeThreadMessage],
  ["plain", "todo", PLAIN, [], resumePlainThreadMessage],
  ["code", "todo", CODE, [CODE_ID], resumeThreadMessage],
] as const)(
  "a stopped %s %s card's retry goes through Start with retry: true, under its keyed session, with the resume text",
  async (_kind, todoStatus, tags, auto, message) => {
    const mounted = mount({
      bots: [stoppedEngineer(), verifier()],
      todoStatus,
      tags,
      auto,
    });
    openThreads(mounted);
    await until(() => expect(sentText(mounted.durable)).toHaveLength(1));

    const { line, launch } = mounted;
    expect(line.start).toHaveBeenCalledTimes(1);
    const [vaultId, body] = line.start.mock.calls[0] ?? [];
    expect(vaultId).toBe(FAKE_WORKSPACE_ID);
    expect(body).toEqual({
      ref: TODO_REF,
      bot_id: ENGINEER,
      session_id: expect.any(String),
      auto: true,
      start_key: expect.stringMatching(HEX),
      retry: true,
    });
    const session = await keyedSession(FAKE_WORKSPACE_ID, TODO_REF, body?.start_key ?? "");
    expect(body?.session_id).toBe(session);
    // The thread opens under exactly the claimed session, carrying the resume text whatever the status.
    expect(launch.prepare.mock.calls[0]?.[2]).toBe(session);
    expect(sentText(mounted.durable)).toEqual([message(TODO_REF, true)]);
    expect(line.ops).not.toHaveBeenCalled();
  },
  TEST_HANG_GUARD_MS,
);

test("a retry awaiting owner approval stays in Needs you without a delivery to Ops", async () => {
  const mounted = mount({
    bots: [stoppedEngineer(), verifier(), opsBot],
    todoStatus: "working",
    tags: PLAIN,
  });
  const { line, launch } = mounted;
  openThreads(mounted);
  line.start.mockRejectedValueOnce(new CardLineApiError("auto_unapproved"));
  await openKanban();
  await until(() => expect(line.start).toHaveBeenCalledTimes(1));
  await until(() => {
    expect(screen.getByRole("article", { name: "Start me" }).textContent).toContain(
      "This card needs your first Start before a Bot can work on it automatically.",
    );
  });
  expect(line.ops).not.toHaveBeenCalled();
  expect(launch.prepare).not.toHaveBeenCalled();
  const article = within(screen.getByRole("article", { name: "Start me" }));
  await click(article.getByRole("button", { name: "Start" }));
  await pump();
  expect(line.start).toHaveBeenCalledTimes(2);
  expect(line.ops).not.toHaveBeenCalled();
});

test.each([
  ["retry_used", "stalled"],
  ["auto_budget", "spent"],
] as const)(
  "a retry the server answers %s sends the card to Ops as %s, over the Ops route and a task thread",
  async (code, trouble) => {
    const mounted = mount({
      bots: [stoppedEngineer(), verifier(), opsBot],
      todoStatus: "working",
      tags: PLAIN,
    });
    mounted.line.start.mockRejectedValue(new CardLineApiError(code));
    openThreads(mounted);
    await until(() => expect(sentText(mounted.durable)).toHaveLength(1));

    const { line, launch } = mounted;
    expect(line.ops).toHaveBeenCalledTimes(1);
    const [vaultId, body] = line.ops.mock.calls[0] ?? [];
    expect(vaultId).toBe(FAKE_WORKSPACE_ID);
    expect(body).toEqual({
      ref: TODO_REF,
      bot_id: OPS,
      session_id: expect.any(String),
      ops_key: expect.stringMatching(HEX),
    });
    const session = await keyedSession(FAKE_WORKSPACE_ID, TODO_REF, body?.ops_key ?? "");
    expect(body?.session_id).toBe(session);
    expect(launch.prepare.mock.calls[0]?.[2]).toBe(session);
    expect(launch.prepare.mock.calls[0]?.[6]).toBe(OPS);
    expect(sentText(mounted.durable)).toEqual([opsThreadMessage(TODO_REF, trouble)]);
    // The claim came first, and the retry that was answered is not asked again.
    expect(line.ops.mock.invocationCallOrder[0]).toBeLessThan(
      launch.prepare.mock.invocationCallOrder[0] ?? 0,
    );
    expect(line.start).toHaveBeenCalledTimes(1);
  },
  TEST_HANG_GUARD_MS,
);

test(
  "an Ops delivery whose thread never opens gives the Ops claim back and is not asked again",
  async () => {
    const { line, launch } = mount({
      bots: [stoppedEngineer(), verifier(), opsBot],
      todoStatus: "working",
      tags: PLAIN,
    });
    line.start.mockRejectedValue(new CardLineApiError("retry_used"));
    // The fake launch API's prepare refuses, so the claimed thread never starts.
    await until(() => expect(line.unclaim).toHaveBeenCalledTimes(1));

    expect(line.ops).toHaveBeenCalledTimes(1);
    const claimed = line.ops.mock.calls[0]?.[1];
    expect(line.unclaim).toHaveBeenCalledWith(FAKE_WORKSPACE_ID, {
      ref: TODO_REF,
      session_id: claimed?.session_id,
    });
    // No signal: the give-back goes out even when the runner's own signal is aborted.
    expect(line.unclaim.mock.calls[0]?.[2]).toBeUndefined();
    expect(line.ops.mock.invocationCallOrder[0]).toBeLessThan(
      launch.prepare.mock.invocationCallOrder[0] ?? 0,
    );
    expect(launch.prepare.mock.invocationCallOrder[0]).toBeLessThan(
      line.unclaim.mock.invocationCallOrder[0] ?? 0,
    );
    await pump();
    expect(line.ops).toHaveBeenCalledTimes(1);
    expect(line.unclaim).toHaveBeenCalledTimes(1);
  },
  TEST_HANG_GUARD_MS,
);

test(
  "with no Ops seat a card whose retry is used is delivered to nobody",
  async () => {
    const { line, launch } = mount({
      bots: [stoppedEngineer(), verifier()],
      todoStatus: "working",
      tags: PLAIN,
    });
    line.start.mockRejectedValue(new CardLineApiError("retry_used"));
    await until(() => expect(line.start).toHaveBeenCalledTimes(1));
    await pump();

    expect(line.ops).not.toHaveBeenCalled();
    expect(line.unclaim).not.toHaveBeenCalled();
    expect(launch.prepare).not.toHaveBeenCalled();
    expect(line.start).toHaveBeenCalledTimes(1);
  },
  TEST_HANG_GUARD_MS,
);

test(
  "a retry the server answers vault_unavailable is a wait: asked again later with the same session, not delivered to Ops",
  async () => {
    const timeouts = vi.spyOn(globalThis, "setTimeout");
    const mounted = mount({
      bots: [stoppedEngineer(), verifier(), opsBot],
      todoStatus: "working",
      tags: PLAIN,
    });
    const { line } = mounted;
    // The second try's thread opens, so it is a start, not a refused one.
    openThreads(mounted);
    // A card read that failed under load: nothing is used up, so the retry must come back.
    line.start.mockRejectedValueOnce(new CardLineApiError("vault_unavailable"));
    await until(() => expect(line.start).toHaveBeenCalledTimes(1));
    const wake = await waitFor(
      () => {
        const call = timeouts.mock.calls.find(
          (args) => typeof args[1] === "number" && args[1] > 50_000 && args[1] <= 60_000,
        );
        expect(call).toBeTruthy();
        return call;
      },
      { timeout: HANG_GUARD_MS },
    );
    expect(line.ops).not.toHaveBeenCalled();
    const fire = wake?.[0] as () => void;
    await act(async () => fire());
    await until(() => expect(line.start).toHaveBeenCalledTimes(2));

    const [first, second] = line.start.mock.calls.map((call) => call[1]);
    expect(second?.session_id).toBe(first?.session_id);
    expect(second?.retry).toBe(true);
    expect(line.ops).not.toHaveBeenCalled();
  },
  TEST_HANG_GUARD_MS,
);

test(
  "an Ops delivery with no task room claims nothing and is asked again later",
  async () => {
    const timeouts = vi.spyOn(globalThis, "setTimeout");
    // A todo card tagged for the Writer seat, which has no Bot: `no_bot`, straight to Ops.
    const { line, launch, bots } = mount({
      bots: [verifier(), opsBot],
      todoStatus: "todo",
      tags: ["owner/writer"],
      maxTasks: 0,
    });
    await until(() => expect(bots.get).toHaveBeenCalledWith(OPS));
    await pump();

    // The local room check refuses before the claim: nothing was claimed, so nothing is given back.
    expect(line.ops).not.toHaveBeenCalled();
    expect(line.unclaim).not.toHaveBeenCalled();
    expect(launch.prepare).not.toHaveBeenCalled();
    // It counts as busy, not refused: the wake timer is armed for the 60 s retry (the delay is the
    // time left to it, a little under 60 s by now).
    const delays = timeouts.mock.calls.map((args) => args[1]);
    expect(delays.some((ms) => typeof ms === "number" && ms > 50_000 && ms <= 60_000)).toBe(true);
  },
  TEST_HANG_GUARD_MS,
);

test(
  "a retry the server answers owner_stopped is neither asked again nor delivered to Ops, and the card stays in Needs you",
  async () => {
    const { line } = mount({
      bots: [stoppedEngineer(), verifier(), opsBot],
      todoStatus: "working",
      tags: PLAIN,
    });
    line.start.mockRejectedValue(new CardLineApiError("owner_stopped"));
    await until(() => expect(line.start).toHaveBeenCalledTimes(1));
    await openKanban();
    // A healing card is out of Needs you; the answer returns it, with its Resume.
    expect(
      await screen.findByRole("button", { name: /Resume/ }, { timeout: HANG_GUARD_MS }),
    ).toBeTruthy();
    await pump();

    expect(line.start).toHaveBeenCalledTimes(1);
    expect(line.ops).not.toHaveBeenCalled();
    expect(screen.getByRole("button", { name: /Resume/ })).toBeTruthy();
  },
  TEST_HANG_GUARD_MS,
);

test(
  "a stopped card whose run its owner stopped gets no retry and no Ops delivery, and stays in Needs you",
  async () => {
    const mounted = mount({
      bots: [stoppedEngineer({ stopped: true }), verifier(), opsBot],
      todoStatus: "working",
      tags: PLAIN,
    });
    openThreads(mounted);
    const { line } = mounted;
    await openKanban();
    expect(
      await screen.findByRole("button", { name: /Resume/ }, { timeout: HANG_GUARD_MS }),
    ).toBeTruthy();
    await pump();

    expect(line.start).not.toHaveBeenCalled();
    expect(line.ops).not.toHaveBeenCalled();

    // The user's own Resume tells a card with no project to work in the vault, as a retry does.
    await click(screen.getByRole("button", { name: /Resume/ }));
    await until(() =>
      expect(sentText(mounted.durable)).toEqual([resumePlainThreadMessage(TODO_REF, true)]),
    );
  },
  TEST_HANG_GUARD_MS,
);
