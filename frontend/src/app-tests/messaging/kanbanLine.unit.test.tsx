/**
 * The Kanban card line as App wires it from main.tsx's clients (AC-14): Start claims the run on
 * the server, then opens the Engineer's task thread under exactly the claimed session id; Publish
 * reads the card copy's health once, confirms, and sends exactly the values it read; Approve,
 * after the undo window, releases the card's worktree; a card copy's Open card goes to Kanban;
 * and the check launcher words an `ungranted` refusal under the card.
 */
// @ts-expect-error no @types/node in this browser-focused tsconfig; Node itself is present
// under Vitest, which runs tests through Node, not a bundled browser.
import { readFileSync } from "node:fs";
// @ts-expect-error see above
import { fileURLToPath } from "node:url";
import { act, cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { GENERATION } from "../../accept/m3b/fakes";
import { type CardLineApi, CardLineApiError } from "../../clients/code/cardLineApi";
import { PullsApiError } from "../../clients/code/pullsApi";
import type { ReviewApi } from "../../clients/code/reviewApi";
import { type BotCardRun, type BotRow, BotsApiError } from "../../clients/messaging/botsApi";
import { withProofKeys } from "../../components/Kanban/cardChecks";
import { keyedSession } from "../../components/Kanban/cardStarts";
import { readCard } from "../../components/Kanban/kanbanBody";
import { handoffThreadMessage, waitOverThreadMessage } from "../../components/Kanban/kanbanMessage";
import { UNDO_MS } from "../../components/Kanban/useCardAnswer";
import * as RailBotsModule from "../../components/LeftRail/useRailBots";
import { t, tf } from "../../i18n/t";
import { resetRoots } from "../../state/sessionRoots";
import { FAKE_WORKSPACE_ID } from "../../testShell";
import { fakePrActionsApi, fakePullsApi, pullJson } from "../projects/testProjects";
import {
  AT,
  BRANCH,
  CODE_ID,
  cardCopy,
  cardLineApi,
  click,
  ENGINEER,
  engineer,
  HEAD,
  icons,
  LINE,
  mount,
  openKanban,
  openThreads,
  pending,
  REVIEW_REF,
  reviewSource,
  rootsApi,
  seatBot,
  seatProfile,
  sentText,
  settled,
  sha,
  syncApi,
  TODO_REF,
  tileOf,
  verifier,
  WORKTREE_ID,
} from "./kanbanHarness";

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

test("AC-14: main.tsx makes the card-line client once and hands it to App", () => {
  // `here` stays a variable: Vite rewrites `new URL(literal, import.meta.url)` written inline.
  const here = import.meta.url;
  const source: string = readFileSync(fileURLToPath(new URL("../../main.tsx", here)), "utf-8");
  expect(source.match(/createCardLineApi\(token, fetch\)/g)).toHaveLength(1);
  expect(source).toContain("cardLineApi={cardLineApi}");
});

test("AC-14: Start claims the run on the server, then opens the thread with the claimed session id", async () => {
  const { line, launch } = mount();
  await openKanban();
  const start = await waitFor(() => tileOf(TODO_REF).getByRole("button", { name: "Start" }));
  await click(start);
  await waitFor(() => expect(launch.prepare).toHaveBeenCalledTimes(1));

  expect(line.start).toHaveBeenCalledTimes(1);
  const [vaultId, body] = line.start.mock.calls[0] ?? [];
  expect(vaultId).toBe(FAKE_WORKSPACE_ID);
  expect(body).toEqual({ ref: TODO_REF, bot_id: ENGINEER, session_id: expect.any(String) });
  // The thread opens under exactly the claimed id, for the Engineer, after the claim.
  const prepared = launch.prepare.mock.calls[0] ?? [];
  expect(prepared[0]).toBe(seatProfile("engineer"));
  expect(prepared[2]).toBe(body?.session_id);
  expect(prepared[6]).toBe(ENGINEER);
  expect(line.start.mock.invocationCallOrder[0]).toBeLessThan(
    launch.prepare.mock.invocationCallOrder[0] ?? 0,
  );
});

test("AC-14: Publish reads the copy's health once, confirms, and sends exactly the read values", async () => {
  const { line, sync } = mount();
  await openKanban();
  const worktreeReads = () =>
    sync.health.mock.calls.filter((call) => call[1] === WORKTREE_ID).length;
  const publish = await waitFor(() => tileOf(REVIEW_REF).getByRole("button", { name: "Publish" }));
  expect(worktreeReads()).toBe(0);
  await click(publish);

  const confirm = await screen.findByRole("alertdialog");
  expect(worktreeReads()).toBe(1);
  expect(confirm.textContent).toContain(
    `Push ${BRANCH} and open a draft pull request into main on GitHub, titled "Fix login", at commit ${HEAD.slice(0, 12)}?`,
  );
  expect(line.publish).not.toHaveBeenCalled();
  await click(within(confirm).getByRole("button", { name: "Publish" }));

  expect(line.publish).toHaveBeenCalledTimes(1);
  expect(line.publish.mock.calls[0]?.[0]).toBe(FAKE_WORKSPACE_ID);
  expect(line.publish.mock.calls[0]?.[1]).toEqual({
    ref: REVIEW_REF,
    worktree_id: WORKTREE_ID,
    policy_revision: 1,
    root_physical_id: "12:34",
    branch: BRANCH,
    base: "main",
    head_oid: HEAD,
    title: "Fix login",
  });
  expect(worktreeReads()).toBe(1);
});

test("AC-14: Approve, after the undo window, releases the card's worktree", async () => {
  const { line, vault } = mount();
  await openKanban();
  const timeouts = vi.spyOn(globalThis, "setTimeout");
  const approve = await screen.findByRole("button", { name: t("kanban.needs.approve") });
  await click(approve);
  await waitFor(() => expect(vault.saveNote).toHaveBeenCalledTimes(1));
  const undo = await waitFor(() => {
    const call = timeouts.mock.calls.find((args) => args[1] === UNDO_MS);
    expect(call).toBeTruthy();
    return call?.[0] as () => void;
  });
  expect(line.release).not.toHaveBeenCalled();

  await act(async () => undo());
  await settled();

  expect(line.release).toHaveBeenCalledTimes(1);
  expect(line.release).toHaveBeenCalledWith(FAKE_WORKSPACE_ID, { ref: REVIEW_REF });
});

test("AC-14: a card copy's Open card on the Projects tree opens Kanban with that card", async () => {
  mount();
  await settled();
  await click(icons().getByRole("button", { name: "Projects" }));
  await settled();
  const tree = screen.getByRole("navigation", { name: "Projects" });
  const openCard = await waitFor(() => within(tree).getByRole("button", { name: "Open card" }));
  await click(openCard);

  expect(
    icons()
      .getByRole("button", { name: /^Kanban/ })
      .getAttribute("aria-current"),
  ).toBe("page");
  expect(await waitFor(() => tileOf(REVIEW_REF).getByRole("button", { name: "Publish" }))).toBe(
    tileOf(REVIEW_REF).getByRole("button", { name: "Publish" }),
  );
});

test("the check launcher words an ungranted refusal under the card", async () => {
  const { bots } = mount({ bots: [engineer, verifier([])], check: "" });
  bots.cardRun.mockRejectedValue(new BotsApiError(409, "ungranted"));
  await openKanban();
  await waitFor(() => expect(bots.cardRun).toHaveBeenCalled());
  expect(bots.cardRun.mock.calls[0]?.[1]).toEqual(
    expect.objectContaining({ ref: REVIEW_REF, kind: "check" }),
  );
  expect(
    await waitFor(() => tileOf(REVIEW_REF).getByText(t("kanban.check.ungranted"))),
  ).toBeTruthy();
});

test("a project switched to Bots work on their own starts its todo card once, with auto and a kept session id on busy", async () => {
  const timeouts = vi.spyOn(globalThis, "setTimeout");
  const { line, launch } = mount({ auto: [CODE_ID] });
  line.start.mockRejectedValueOnce(new CardLineApiError("auto_full"));
  await waitFor(() => expect(line.start).toHaveBeenCalledTimes(1));
  expect(line.start.mock.calls[0]?.[1]).toEqual({
    ref: TODO_REF,
    bot_id: ENGINEER,
    session_id: expect.any(String),
    auto: true,
  });
  expect(launch.prepare).not.toHaveBeenCalled();
  // The busy answer arms the runner's one retry; it asks again with the same session id.
  const retry = await waitFor(() => {
    const call = timeouts.mock.calls.find((args) => args[1] === 60_000);
    expect(call).toBeTruthy();
    return call?.[0] as () => void;
  });
  await act(async () => retry());
  await waitFor(() => expect(launch.prepare).toHaveBeenCalledTimes(1));
  expect(line.start).toHaveBeenCalledTimes(2);
  const [first, second] = line.start.mock.calls.map((call) => call[1]);
  expect(second?.session_id).toBe(first?.session_id);
  expect(second?.auto).toBe(true);
  expect(launch.prepare.mock.calls[0]?.[2]).toBe(first?.session_id);
});

const retryTimer = (timeouts: { mock: { calls: unknown[][] } }) =>
  timeouts.mock.calls.find((args) => args[1] === 60_000);

test("R1: card_started is one call and the card is not asked again", async () => {
  const timeouts = vi.spyOn(globalThis, "setTimeout");
  const { line } = mount({ auto: [CODE_ID] });
  line.start.mockRejectedValue(new CardLineApiError("card_started"));
  await waitFor(() => expect(line.start).toHaveBeenCalledTimes(1));
  await settled();
  await settled();
  // A refusal that is not a wait arms no retry, so nothing asks again.
  expect(retryTimer(timeouts)).toBeUndefined();
  expect(line.start).toHaveBeenCalledTimes(1);
});

test("R1: a lost answer (not the client's own error) is asked again later with the same session id", async () => {
  const timeouts = vi.spyOn(globalThis, "setTimeout");
  const { line, launch } = mount({ auto: [CODE_ID] });
  line.start.mockRejectedValueOnce(new TypeError("Failed to fetch"));
  await waitFor(() => expect(line.start).toHaveBeenCalledTimes(1));
  const retry = await waitFor(() => {
    const call = retryTimer(timeouts);
    expect(call).toBeTruthy();
    return call?.[0] as () => void;
  });
  await act(async () => retry());
  await waitFor(() => expect(launch.prepare).toHaveBeenCalledTimes(1));
  expect(line.start).toHaveBeenCalledTimes(2);
  const [first, second] = line.start.mock.calls.map((call) => call[1]);
  expect(second?.session_id).toBe(first?.session_id);
});

test.each(["auto_held", "auto_full"])(
  "N1: %s stops the pass, so one call on that read although other todo cards wait",
  async (code) => {
    const timeouts = vi.spyOn(globalThis, "setTimeout");
    const { line } = mount({
      auto: [CODE_ID],
      moreTodo: ["kanban/second.md", "kanban/third.md"],
    });
    line.start.mockRejectedValue(new CardLineApiError(code));
    await waitFor(() => expect(line.start).toHaveBeenCalledTimes(1));
    await settled();
    await settled();
    expect(line.start).toHaveBeenCalledTimes(1);
    // It is kept as a wait: the one retry is armed.
    expect(retryTimer(timeouts)).toBeTruthy();
  },
  30_000,
);

test.each([
  "overloaded",
  "card_cleaning",
  "limit",
  "folder_busy",
  "provider_unavailable",
  "models_unread",
  "model_unlisted",
  "launch_blocked",
  "vault_unavailable",
])(
  "%s is a wait: the card is asked again later with the same session id",
  async (code) => {
    const timeouts = vi.spyOn(globalThis, "setTimeout");
    const { line } = mount({ auto: [CODE_ID] });
    line.start.mockRejectedValueOnce(new CardLineApiError(code));
    await waitFor(() => expect(line.start).toHaveBeenCalledTimes(1));
    const retry = await waitFor(() => {
      const call = retryTimer(timeouts);
      expect(call).toBeTruthy();
      return call?.[0] as () => void;
    });
    await act(async () => retry());
    await waitFor(() => expect(line.start).toHaveBeenCalledTimes(2));
    const [first, second] = line.start.mock.calls.map((call) => call[1]);
    expect(second?.session_id).toBe(first?.session_id);
  },
  30_000,
);

test("R1: a claim whose thread does not start is not asked again", async () => {
  const timeouts = vi.spyOn(globalThis, "setTimeout");
  const { line, launch } = mount({ auto: [CODE_ID] });
  // The fake launch API's prepare refuses, so no thread starts after the claim lands.
  await waitFor(() => expect(launch.prepare).toHaveBeenCalledTimes(1));
  await settled();
  await settled();
  expect(retryTimer(timeouts)).toBeUndefined();
  expect(line.start).toHaveBeenCalledTimes(1);
  expect(launch.prepare).toHaveBeenCalledTimes(1);
});

/** A prepare answer the thread cannot start from: the right session, not launchable. */
const notLaunchable = async (_profile: string, _request: string, sessionId: string) =>
  ({ session_id: sessionId, launchable: false }) as never;

test("R1: a claim whose thread does not start is given back at once, with the claimed session id", async () => {
  const { line, launch } = mount({ auto: [CODE_ID] });
  await waitFor(() => expect(line.unclaim).toHaveBeenCalledTimes(1));
  const claimed = line.start.mock.calls[0]?.[1];
  expect(line.unclaim).toHaveBeenCalledWith(FAKE_WORKSPACE_ID, {
    ref: TODO_REF,
    session_id: claimed?.session_id,
  });
  // No signal: the give-back must still go out when the runner's own signal is aborted.
  expect(line.unclaim.mock.calls[0]?.[2]).toBeUndefined();
  expect(launch.prepare.mock.invocationCallOrder[0]).toBeLessThan(
    line.unclaim.mock.invocationCallOrder[0] ?? 0,
  );
});

test("R1: a lost give-back changes nothing: the card is still not asked again", async () => {
  const timeouts = vi.spyOn(globalThis, "setTimeout");
  const { line } = mount({ auto: [CODE_ID] });
  line.unclaim.mockRejectedValue(new TypeError("Failed to fetch"));
  await waitFor(() => expect(line.unclaim).toHaveBeenCalledTimes(1));
  await settled();
  await settled();
  expect(retryTimer(timeouts)).toBeUndefined();
  expect(line.start).toHaveBeenCalledTimes(1);
});

test("an automatic start whose preview is not launchable gives the claim back and is not asked again", async () => {
  const timeouts = vi.spyOn(globalThis, "setTimeout");
  const { line, launch } = mount({ auto: [CODE_ID] });
  launch.prepare.mockImplementation(notLaunchable);
  await waitFor(() => expect(line.unclaim).toHaveBeenCalledTimes(1));
  await settled();
  await settled();
  expect(line.unclaim.mock.calls[0]?.[1].session_id).toBe(line.start.mock.calls[0]?.[1].session_id);
  expect(retryTimer(timeouts)).toBeUndefined();
  expect(line.start).toHaveBeenCalledTimes(1);
});

test("the owner's Start whose thread does not start gives the claim back and says it couldn't complete", async () => {
  const { line, launch } = mount();
  await openKanban();
  await click(await waitFor(() => tileOf(TODO_REF).getByRole("button", { name: "Start" })));
  await waitFor(() => expect(line.unclaim).toHaveBeenCalledTimes(1));
  const claimed = line.start.mock.calls[0]?.[1];
  expect(line.unclaim).toHaveBeenCalledWith(FAKE_WORKSPACE_ID, {
    ref: TODO_REF,
    session_id: claimed?.session_id,
  });
  expect(line.start.mock.invocationCallOrder[0]).toBeLessThan(
    launch.prepare.mock.invocationCallOrder[0] ?? 0,
  );
  expect(await tileOf(TODO_REF).findByText(t("kanban.refusal.unavailable"))).toBeTruthy();
});

test("the owner's Start whose preview is not launchable says the Bot's profile can't start a chat", async () => {
  const { line, launch } = mount();
  launch.prepare.mockImplementation(notLaunchable);
  await openKanban();
  await click(await waitFor(() => tileOf(TODO_REF).getByRole("button", { name: "Start" })));
  expect(await tileOf(TODO_REF).findByText(t("kanban.refusal.launch_blocked"))).toBeTruthy();
  expect(line.unclaim).toHaveBeenCalledTimes(1);
});

test("a Start with a card line client that has no unclaim still ends in the refusal's words", async () => {
  const { start } = cardLineApi();
  const partial = { start } as unknown as CardLineApi;
  mount({ over: { cardLineApi: partial } });
  await openKanban();
  await click(await waitFor(() => tileOf(TODO_REF).getByRole("button", { name: "Start" })));
  expect(await tileOf(TODO_REF).findByText(t("kanban.refusal.unavailable"))).toBeTruthy();
});

test("in a protected vault the card shows the dry run's words, asked for the owner's Start", async () => {
  const { line } = mount({ policy: "protected" });
  line.check.mockImplementation(async (_vaultId, cards) => cards.map(() => "model_unlisted"));
  await openKanban();
  expect(await tileOf(TODO_REF).findByText(t("kanban.refusal.model_unlisted"))).toBeTruthy();
  const asked = line.check.mock.calls.find((call) => call[1].some((card) => card.ref === TODO_REF));
  expect(asked?.[0]).toBe(FAKE_WORKSPACE_ID);
  expect(asked?.[1]).toContainEqual({ ref: TODO_REF, bot_id: ENGINEER, auto: false });
  // The Start button stays: the note says why it would be refused.
  expect(tileOf(TODO_REF).getByRole("button", { name: "Start" })).toBeTruthy();
});

test("a switched-on project's todo card is checked as the automatic start", async () => {
  const { line } = mount({ auto: [CODE_ID] });
  await waitFor(() => expect(line.start).toHaveBeenCalledTimes(1));
  await openKanban();
  await waitFor(() => expect(line.check).toHaveBeenCalled());
  const asked = line.check.mock.calls.flatMap((call) => call[1]);
  expect(asked).toContainEqual({ ref: TODO_REF, bot_id: ENGINEER, auto: true });
});

test("a card line client with no check shows no dry run note and does not crash", async () => {
  const { start, publish, release } = cardLineApi();
  const partial = { start, publish, release } as unknown as CardLineApi;
  mount({ over: { cardLineApi: partial } });
  await openKanban();
  const tile = await waitFor(() => tileOf(TODO_REF));
  await tile.findByRole("button", { name: "Start" });
  expect(tile.queryByRole("alert")).toBeNull();
});

test("in a protected vault a switched-on project's todo card starts by itself", async () => {
  const { line } = mount({ auto: [CODE_ID], policy: "protected" });
  await waitFor(() => expect(line.start).toHaveBeenCalledTimes(1));
  expect(line.start.mock.calls[0]?.[1]).toEqual({
    ref: TODO_REF,
    bot_id: ENGINEER,
    session_id: expect.any(String),
    auto: true,
  });
});

test("in a protected vault the Verifier launcher checks a review card", async () => {
  const { bots } = mount({ bots: [engineer, verifier([])], check: "", policy: "protected" });
  await waitFor(() => expect(bots.cardRun).toHaveBeenCalled());
  expect(bots.cardRun.mock.calls[0]?.[1]).toEqual(
    expect.objectContaining({ ref: REVIEW_REF, kind: "check" }),
  );
});

test("a read-only vault starts and checks nothing by itself", async () => {
  const { line, bots } = mount({
    bots: [engineer, verifier([])],
    check: "",
    auto: [CODE_ID],
    policy: "existing_readonly",
  });
  await settled();
  await settled();
  expect(line.start).not.toHaveBeenCalled();
  expect(bots.cardRun).not.toHaveBeenCalled();
});

test("a project that is not switched on starts nothing by itself", async () => {
  const { line } = mount();
  await openKanban();
  await tileOf(TODO_REF).findByRole("button", { name: "Start" });
  expect(line.start).not.toHaveBeenCalled();
});

test("R1: a busy wake of a code card claims its run through Start, then opens the thread under that id, with no late bind", async () => {
  const { line, launch, bots, socket } = mount({ todoStatus: "blocked" });
  await settled();
  // The Engineer's main chat is mid-turn, so the wake goes to a task thread.
  for (const seq of [1, 2]) {
    await act(async () =>
      socket.receive({
        v: 2,
        type: "vault.sessions",
        session_id: "",
        generation: "",
        request_id: "",
        seq,
        data: { live: [engineer.chat_session_id], others: [] },
      }),
    );
  }
  await act(async () =>
    socket.receive({
      v: 2,
      type: "user.message",
      session_id: engineer.chat_session_id,
      generation: GENERATION,
      request_id: "",
      seq: 1,
      data: { text: "Working", command: "", at: AT },
    }),
  );
  await openKanban();
  const timeouts = vi.spyOn(globalThis, "setTimeout");
  await click(await screen.findByRole("button", { name: "A · Ship now" }));
  const undo = await waitFor(() => {
    const call = timeouts.mock.calls.find((args) => args[1] === UNDO_MS);
    expect(call).toBeTruthy();
    return call?.[0] as () => void;
  });
  await act(async () => undo());
  await waitFor(() => expect(launch.prepare).toHaveBeenCalledTimes(1));

  expect(line.start).toHaveBeenCalledTimes(1);
  const body = line.start.mock.calls[0]?.[1];
  expect(body).toEqual({
    ref: TODO_REF,
    bot_id: ENGINEER,
    session_id: expect.any(String),
    wake: true,
  });
  expect(launch.prepare.mock.calls[0]?.[2]).toBe(body?.session_id);
  expect(line.start.mock.invocationCallOrder[0]).toBeLessThan(
    launch.prepare.mock.invocationCallOrder[0] ?? 0,
  );
  expect(bots.cardRun).not.toHaveBeenCalled();
  // The fake launch API's prepare refuses, so the claimed thread never starts: the claim goes back.
  await waitFor(() => expect(line.unclaim).toHaveBeenCalledTimes(1));
  expect(line.unclaim).toHaveBeenCalledWith(FAKE_WORKSPACE_ID, {
    ref: TODO_REF,
    session_id: body?.session_id,
  });
});

test.each(["card_changed", "vault_not_ordinary", "untrusted"])(
  "a busy wake whose Start answers %s starts without a claim: a thread, then the late bind",
  async (code) => {
    const { line, launch, socket } = mount({ todoStatus: "blocked" });
    line.start.mockRejectedValueOnce(new CardLineApiError(code));
    await settled();
    for (const seq of [1, 2]) {
      await act(async () =>
        socket.receive({
          v: 2,
          type: "vault.sessions",
          session_id: "",
          generation: "",
          request_id: "",
          seq,
          data: { live: [engineer.chat_session_id], others: [] },
        }),
      );
    }
    await act(async () =>
      socket.receive({
        v: 2,
        type: "user.message",
        session_id: engineer.chat_session_id,
        generation: GENERATION,
        request_id: "",
        seq: 1,
        data: { text: "Working", command: "", at: AT },
      }),
    );
    await openKanban();
    const timeouts = vi.spyOn(globalThis, "setTimeout");
    await click(await screen.findByRole("button", { name: "A · Ship now" }));
    const undo = await waitFor(() => {
      const call = timeouts.mock.calls.find((args) => args[1] === UNDO_MS);
      expect(call).toBeTruthy();
      return call?.[0] as () => void;
    });
    await act(async () => undo());
    await waitFor(() => expect(launch.prepare).toHaveBeenCalledTimes(1));
    expect(line.start).toHaveBeenCalledTimes(1);
    // Not claimed: the thread starts under its own session id, not the one Start was sent.
    expect(launch.prepare.mock.calls[0]?.[2]).not.toBe(line.start.mock.calls[0]?.[1].session_id);
    // Nothing was claimed, so nothing is given back.
    expect(line.unclaim).not.toHaveBeenCalled();
  },
  30_000,
);

const PLAIN = ["owner/engineer"];

const WAIT_FOR_START =
  "This card needs your first Start before a Bot can work on it automatically.";

test.each(["start", "check"])(
  "a plain card awaiting its first Start appears in Needs you after %s",
  async (route) => {
    const timeouts = vi.spyOn(globalThis, "setTimeout");
    const mounted = mount({ tags: PLAIN });
    const { line, launch, durable } = mounted;
    openThreads(mounted);
    if (route === "start") {
      line.start.mockRejectedValueOnce(new CardLineApiError("auto_unapproved"));
      line.check.mockRejectedValue(new Error("no dry run"));
    } else {
      const claim = line.start.getMockImplementation() as typeof line.start;
      line.start.mockImplementation(async (vault, body, signal) => {
        if (body.auto) throw new CardLineApiError("auto_held");
        return claim(vault, body, signal);
      });
      line.check.mockImplementation(async (_vault, cards) =>
        cards.map(() =>
          line.start.mock.calls.some(([, body]) => !body.auto) ? null : "auto_unapproved",
        ),
      );
    }
    await openKanban();
    await waitFor(() => expect(line.check).toHaveBeenCalled());
    await settled();
    // A dry run that answers first leaves the start runner nothing to ask.
    const asked = line.start.mock.calls.length;
    if (route === "start") expect(asked).toBe(1);
    else expect(asked).toBeLessThanOrEqual(1);
    expect(line.start.mock.calls.every(([, body]) => body.auto === true)).toBe(true);
    expect(launch.prepare).not.toHaveBeenCalled();
    if (route === "start") expect(retryTimer(timeouts)).toBeUndefined();
    expect(liveCard(TODO_REF)?.textContent).toContain(t("live_now.line.card.start"));
    expect(screen.getByRole("heading", { name: "Needs you 2" })).toBeTruthy();
    expect(tileOf(TODO_REF).getByText(WAIT_FOR_START)).toBeTruthy();
    await click(tileOf(TODO_REF).getByRole("button", { name: "Start" }));
    expect(line.start.mock.calls.filter(([, body]) => !body.auto).map(([, body]) => body)).toEqual([
      { ref: TODO_REF, bot_id: ENGINEER, session_id: expect.any(String) },
    ]);
    expect(sentText(durable)).toHaveLength(1);
    expect(screen.queryByText(WAIT_FOR_START)).toBeNull();
    expect(screen.getByRole("heading", { name: "Needs you 1" })).toBeTruthy();
  },
);

/** The card's row in the left sidebar's list of what needs the owner. */
const liveCard = (ref: string) =>
  document.querySelector<HTMLElement>(`[data-live-key="card:${ref}"]`);

test("with the server's runner the window starts nothing, and the sidebar still lists a first Start", async () => {
  const mounted = mount({ tags: PLAIN });
  const { line, bots, launch } = mounted;
  const list = vi.mocked(bots.list);
  const answer = await bots.list();
  list.mockResolvedValue({ ...answer, card_runner: true });
  line.check.mockImplementation(async (_vault, cards) => cards.map(() => "auto_unapproved"));
  // Kanban never opens: the read-only dry run alone tells the sidebar.
  await waitFor(() =>
    expect(liveCard(TODO_REF)?.textContent).toContain(t("live_now.line.card.start")),
  );
  expect(screen.getByRole("heading", { name: "Needs you 2" })).toBeTruthy();
  await settled();
  expect(line.check).toHaveBeenCalledWith(FAKE_WORKSPACE_ID, [
    { ref: TODO_REF, bot_id: ENGINEER, auto: true },
  ]);
  expect(line.start).not.toHaveBeenCalled();
  expect(launch.prepare).not.toHaveBeenCalled();
});

test("the Verifier waits for an owner start without retrying a refused review", async () => {
  const timeouts = vi.spyOn(globalThis, "setTimeout");
  const { bots, launch } = mount({
    tags: PLAIN,
    bots: [engineer, verifier([])],
    check: "",
    manualVaults: [FAKE_WORKSPACE_ID],
  });
  bots.cardRun.mockRejectedValue(new BotsApiError(409, "auto_unapproved"));
  await openKanban();
  await waitFor(() => expect(bots.cardRun).toHaveBeenCalledTimes(1));
  await settled();
  expect(launch.prepare).not.toHaveBeenCalled();
  expect(retryTimer(timeouts)).toBeUndefined();
  const review = within(screen.getByRole("article", { name: "Fix login" }));
  expect(review.getByText(/To do.*Start/)).toBeTruthy();
  expect(review.queryByText(t("kanban.needs.check_eligible"))).toBeNull();
});

/** The Verifier's proof of the review card, and the report the card ends in. */
async function provenRun(over: Partial<BotCardRun> = {}) {
  const report = "1. PROVEN · login test · passed\nVerdict: PROVEN\n";
  const card = readCard({ note: { source: reviewSource(report), sha256: "a".repeat(64) } });
  if (card === null) throw new Error("Expected a card");
  const keys = await withProofKeys(card);
  const [check] = verifier().card_runs ?? [];
  const proven = {
    ...check,
    run_id: ENGINEER,
    verdict: "PROVEN",
    proof_key: keys.proofKey,
    check_context: keys.checkContext,
    head_oid: HEAD,
    ...over,
  } as BotCardRun;
  return { report, proven };
}

// The server's hold is a minute old, so the sidebar leaves it alone until the owner can close it.
test.each([
  ["no", null, "Publish"],
  ["an open", "OPEN", "Approve"],
  ["a merged", "MERGED", "Approve"],
  ["an earlier merged", "MERGED", "Send back"],
] as const)(
  "a proven card the server will not land, with %s pull request, offers only its route",
  async (_, state, route) => {
    const { report, proven } = await provenRun({
      landing: "no_proof_command",
      landing_at: new Date(Date.now() - 60_000).toISOString(),
    });
    mount({
      auto: [CODE_ID],
      check: report,
      bots: [engineer, verifier([proven])],
      proofCommands: "{}",
      over: {
        pullsApi: fakePullsApi(
          WORKTREE_ID,
          state && pullJson(route === "Send back" ? "d".repeat(40) : HEAD, { state }),
        ).api,
      },
    });
    await openKanban();
    const publish = () => tileOf(REVIEW_REF).queryAllByRole("button", { name: "Publish" });
    const approve = () => screen.queryAllByRole("button", { name: "Approve" });
    if (route === "Publish") {
      await waitFor(() => expect(publish()).toHaveLength(1));
      await settled();
      expect(approve()).toHaveLength(0);
      expect(liveCard(REVIEW_REF)).toBeNull();
      return;
    }
    if (route === "Send back") {
      await waitFor(() =>
        expect(
          tileOf(REVIEW_REF).getByText(`Proven · ${t("kanban.landing.branch_merged")}`),
        ).toBeTruthy(),
      );
      await waitFor(() => expect(liveCard(REVIEW_REF)).toBeTruthy());
      expect(screen.getAllByRole("button", { name: /^Send back/ })).toHaveLength(1);
      expect(approve()).toHaveLength(0);
      expect(publish()).toHaveLength(0);
      expect(screen.queryByText(t("kanban.card.merged_approve"))).toBeNull();
      return;
    }
    await waitFor(() => expect(approve()).toHaveLength(1));
    await waitFor(() => expect(liveCard(REVIEW_REF)).toBeTruthy());
    expect(publish()).toHaveLength(0);
    expect(tileOf(REVIEW_REF).queryByText(t("kanban.card.publish_waiting"))).toBeNull();
  },
);

test.each([true, false])(
  "a card returned after its branch merged is the owner's while the project is off (on: %s)",
  async (on) => {
    const { report, proven } = await provenRun({
      verdict: "NOT PROVEN",
      landing: "reverted",
      landing_reason: "branch_merged",
      landing_at: new Date(Date.now() - 60_000).toISOString(),
    });
    mount({ auto: on ? [CODE_ID] : [], check: report, bots: [engineer, verifier([proven])] });
    await openKanban();
    const next = t(on ? "kanban.landing.next.bot" : "kanban.landing.next.send_back");
    await waitFor(() => expect(tileOf(REVIEW_REF).getByText(next)).toBeTruthy());
    await settled();
    expect(screen.queryAllByRole("button", { name: "Approve" })).toHaveLength(0);
    if (on) return;
    expect(screen.getAllByRole("button", { name: /^Send back/ }).length).toBeGreaterThan(0);
    await waitFor(() => expect(liveCard(REVIEW_REF)).toBeTruthy());
  },
);

test.each([
  ["with", true, false],
  ["without", false, true],
])(
  "a proven card in an automatic project %s a proof command offers one route",
  async (_, command, publishes) => {
    const { report, proven } = await provenRun();
    mount({
      auto: [CODE_ID],
      check: report,
      bots: [engineer, verifier([proven])],
      proofCommands: JSON.stringify(
        command ? { [CODE_ID]: { command: ["check"], timeout_s: 60, workflows: false } } : {},
      ),
    });
    await openKanban();
    await waitFor(() =>
      expect(tileOf(REVIEW_REF).getByText("Proven · Not merged yet")).toBeTruthy(),
    );
    await settled();
    expect(tileOf(REVIEW_REF).queryAllByRole("button", { name: "Publish" })).toHaveLength(
      publishes ? 1 : 0,
    );
  },
);

/** Keep the same card and handoff while the owner changes the status in the note. */
function changeStatus(vault: ReturnType<typeof mount>["vault"], ref: string, initial: string) {
  let status = initial;
  if (!vault.metadata) throw new Error("Expected metadata");
  const metadata = vi.mocked(vault.metadata).getMockImplementation();
  const note = vi.mocked(vault.note).getMockImplementation();
  if (!metadata || !note) throw new Error("Expected vault reads");
  vi.mocked(vault.metadata).mockImplementation(async (...args) => {
    const batch = await metadata(...args);
    for (const item of batch.items)
      if (item.ref === ref && item.display_metadata) item.display_metadata.status = status;
    return batch;
  });
  vi.mocked(vault.note).mockImplementation(async (...args) => {
    const response = await note(...args);
    if (args[1] === ref) {
      const card = response.note as { source: string };
      card.source = card.source.replace(`status: ${initial}`, `status: ${status}`);
    }
    return response;
  });
  return (next: string) => {
    status = next;
  };
}

test("the Verifier can take the same handoff after the owner's Start", async () => {
  const mounted = mount({
    tags: PLAIN,
    bots: [engineer, verifier([])],
    check: "",
    manualVaults: [FAKE_WORKSPACE_ID],
  });
  const { vault, bots, socket, line, durable } = mounted;
  openThreads(mounted);
  const status = changeStatus(vault, REVIEW_REF, "review");
  const refresh = async (seq: number) => {
    await act(async () =>
      socket.receive({
        v: 2,
        type: "kanban.changed",
        session_id: "",
        generation: GENERATION,
        request_id: "",
        seq,
        data: { workspace_id: FAKE_WORKSPACE_ID },
      }),
    );
    await settled();
  };
  bots.cardRun.mockRejectedValueOnce(new BotsApiError(409, "auto_unapproved"));
  await openKanban();
  await waitFor(() => expect(bots.cardRun).toHaveBeenCalledTimes(1));
  await refresh(1);
  expect(tileOf(REVIEW_REF).getByText(/To do.*Start/)).toBeTruthy();
  expect(bots.cardRun).toHaveBeenCalledTimes(1);
  status("todo");
  await refresh(2);
  await click(tileOf(REVIEW_REF).getByRole("button", { name: "Start" }));
  expect(line.start).toHaveBeenCalledTimes(1);
  expect(sentText(durable)).toHaveLength(1);
  status("review");
  await refresh(3);
  await refresh(4);
  expect(bots.cardRun).toHaveBeenCalledTimes(2);
  for (const [, body] of bots.cardRun.mock.calls) {
    expect(body).toMatchObject({ ref: REVIEW_REF, kind: "check", review_key: sha(LINE) });
  }
  expect(sentText(durable)).toHaveLength(2);
});

test("a plain card's Start claims the run, then opens the thread under that id", async () => {
  const { line, launch } = mount({ tags: PLAIN, manualVaults: [FAKE_WORKSPACE_ID] });
  await openKanban();
  await click(await waitFor(() => tileOf(TODO_REF).getByRole("button", { name: "Start" })));
  await waitFor(() => expect(launch.prepare).toHaveBeenCalledTimes(1));

  const body = line.start.mock.calls[0]?.[1];
  expect(body).toEqual({ ref: TODO_REF, bot_id: ENGINEER, session_id: expect.any(String) });
  const prepared = launch.prepare.mock.calls[0] ?? [];
  expect(prepared[2]).toBe(body?.session_id);
  expect(line.start.mock.invocationCallOrder[0]).toBeLessThan(
    launch.prepare.mock.invocationCallOrder[0] ?? 0,
  );
});

test.each([
  ["a routine's run", "routine"],
  ["a Start in another window", "task"],
] as const)(
  "%s counts as a card's first Start, so its check follows by itself",
  async (_, kind) => {
    const { vault, bots, socket, launch } = mount({
      tags: PLAIN,
      bots: [engineer, verifier([])],
      check: "",
      manualVaults: [FAKE_WORKSPACE_ID],
    });
    const status = changeStatus(vault, REVIEW_REF, "review");
    const refresh = async (seq: number, run: Partial<BotCardRun>) => {
      const card_runs: BotCardRun[] = [
        {
          ref: REVIEW_REF,
          kind: "routine",
          review_key: null,
          fixes: 0,
          state: "live",
          started_at: "2026-12-05T09:00:00.000Z",
          ended_at: null,
          ...run,
        },
      ];
      vi.mocked(bots.list).mockResolvedValue({
        bots: [{ ...engineer, card_runs }, verifier([])],
        scheduler: { state: "running", attended: true, paused: false },
        projects: [],
      });
      await act(async () =>
        socket.receive({
          v: 2,
          type: "kanban.changed",
          session_id: "",
          generation: GENERATION,
          request_id: "",
          seq,
          data: { workspace_id: FAKE_WORKSPACE_ID },
        }),
      );
      await settled();
    };
    const waits = t("kanban.needs.review_unapproved");
    const ended = { state: "ended" as const, ended_at: "2026-12-05T09:30:00.000Z" };
    bots.cardRun.mockRejectedValueOnce(new BotsApiError(409, "auto_unapproved"));
    await openKanban();
    await waitFor(() => expect(bots.cardRun).toHaveBeenCalledTimes(1));
    // A mention in a Bot thread is no Start: the card still waits.
    await refresh(1, { kind: "thread", ...ended });
    expect(tileOf(REVIEW_REF).getAllByText(waits).length).toBeGreaterThan(0);
    expect(bots.cardRun).toHaveBeenCalledTimes(1);
    status("working");
    await refresh(2, { kind });
    status("review");
    await refresh(3, { kind, ...ended });
    await waitFor(() => expect(bots.cardRun).toHaveBeenCalledTimes(2));
    expect(bots.cardRun.mock.calls[1]?.[1]).toMatchObject({ ref: REVIEW_REF, kind: "check" });
    expect(tileOf(REVIEW_REF).queryByText(waits)).toBeNull();
    expect(launch.prepare).toHaveBeenCalled();
  },
);

test("a vault with no manual list starts its plain todo card by itself, and no project switch is needed", async () => {
  const { line } = mount({ tags: PLAIN });
  await waitFor(() => expect(line.start).toHaveBeenCalledTimes(1));
  expect(line.start.mock.calls[0]?.[1]).toEqual({
    ref: TODO_REF,
    bot_id: ENGINEER,
    session_id: expect.any(String),
    auto: true,
  });
});

/** The cases where this vault's Bots don't work on their own, as App reads them. */
const VAULT_OFF: [string, Parameters<typeof mount>[0]][] = [
  ["the vault switched off", { manualVaults: [FAKE_WORKSPACE_ID] }],
  ["read-only settings", { readOnly: true }],
  ["an unreadable list", { manualVaults: "!unreadable" }],
  ["a read-only vault", { policy: "existing_readonly" }],
];

test("the dry run checks a plain todo card as the automatic start with no manual list", async () => {
  const { line } = mount({ tags: PLAIN });
  await openKanban();
  await waitFor(() =>
    expect(line.check.mock.calls.flatMap((call) => call[1])).toContainEqual({
      ref: TODO_REF,
      bot_id: ENGINEER,
      auto: true,
    }),
  );
});

test.each(VAULT_OFF.slice(0, 3))(
  "with %s the dry run checks a plain todo card as the owner's Start",
  async (_case, options) => {
    const { line } = mount({ tags: PLAIN, ...options });
    await openKanban();
    await waitFor(() => expect(line.check).toHaveBeenCalled());
    const asked = line.check.mock.calls.flatMap((call) => call[1]);
    expect(asked).toContainEqual({ ref: TODO_REF, bot_id: ENGINEER, auto: false });
    expect(asked).not.toContainEqual(expect.objectContaining({ auto: true }));
  },
  30_000,
);

async function openSettingsBots(): Promise<void> {
  await settled();
  await click(screen.getByRole("button", { name: "App menu" }));
  await click(screen.getByRole("menuitem", { name: /^Settings/ }));
  await click(screen.getByRole("tab", { name: "Bots" }));
}

test("Settings › Bots shows no redundant status for an automatic vault", async () => {
  mount({ tags: PLAIN });
  await openSettingsBots();
  expect(screen.queryByText("Automatic vault tasks are paused.")).toBeNull();
  expect(screen.queryByText("Bots work on their own: on")).toBeNull();
});

test.each(VAULT_OFF)(
  "with %s Settings › Bots says off",
  async (_case, options) => {
    mount({ tags: PLAIN, ...options });
    await openSettingsBots();
    expect(await screen.findByText("Automatic vault tasks are paused.")).toBeTruthy();
    expect(screen.queryByText("Bots work on their own: on")).toBeNull();
  },
  30_000,
);

test("a plain todo card starts nothing by itself while the vault is switched off", async () => {
  const { line } = mount({ tags: PLAIN, auto: [CODE_ID], manualVaults: [FAKE_WORKSPACE_ID] });
  await openKanban();
  await tileOf(TODO_REF).findByRole("button", { name: "Start" });
  expect(line.start).not.toHaveBeenCalled();
});

/** The Engineer's main chat is mid-turn, so a wake of its card goes to a task thread. */
async function engineerBusy(socket: ReturnType<typeof mount>["socket"]): Promise<void> {
  await settled();
  for (const seq of [1, 2]) {
    await act(async () =>
      socket.receive({
        v: 2,
        type: "vault.sessions",
        session_id: "",
        generation: "",
        request_id: "",
        seq,
        data: { live: [engineer.chat_session_id], others: [] },
      }),
    );
  }
  await act(async () =>
    socket.receive({
      v: 2,
      type: "user.message",
      session_id: engineer.chat_session_id,
      generation: GENERATION,
      request_id: "",
      seq: 1,
      data: { text: "Working", command: "", at: AT },
    }),
  );
}

test("a busy wake of a plain card claims its run through Start first, with no late bind", async () => {
  const { line, launch, bots, socket } = mount({ todoStatus: "blocked", tags: PLAIN });
  await engineerBusy(socket);
  await openKanban();
  const timeouts = vi.spyOn(globalThis, "setTimeout");
  await click(await screen.findByRole("button", { name: "A · Ship now" }));
  const undo = await waitFor(() => {
    const call = timeouts.mock.calls.find((args) => args[1] === UNDO_MS);
    expect(call).toBeTruthy();
    return call?.[0] as () => void;
  });
  await act(async () => undo());
  await waitFor(() => expect(launch.prepare).toHaveBeenCalledTimes(1));

  const body = line.start.mock.calls[0]?.[1];
  expect(body).toEqual({
    ref: TODO_REF,
    bot_id: ENGINEER,
    session_id: expect.any(String),
    wake: true,
  });
  expect(launch.prepare.mock.calls[0]?.[2]).toBe(body?.session_id);
  expect(bots.cardRun).not.toHaveBeenCalled();
});

test("a busy wake saves the answer and leaves the first Start to the owner", async () => {
  const mounted = mount({ todoStatus: "blocked", tags: PLAIN, manualVaults: [FAKE_WORKSPACE_ID] });
  const { vault, bots, socket, line, launch } = mounted;
  const status = changeStatus(vault, TODO_REF, "blocked");
  line.start.mockRejectedValueOnce(new CardLineApiError("auto_unapproved"));
  await engineerBusy(socket);
  await openKanban();
  const timeouts = vi.spyOn(globalThis, "setTimeout");
  await click(await screen.findByRole("button", { name: "A · Ship now" }));
  const finish = await waitFor(() => {
    const call = timeouts.mock.calls.find((args) => args[1] === UNDO_MS);
    expect(call).toBeTruthy();
    return call?.[0] as () => void;
  });
  expect(vault.saveNote).toHaveBeenCalledWith(
    FAKE_WORKSPACE_ID,
    expect.anything(),
    expect.anything(),
    TODO_REF,
    expect.stringContaining("A. Ship now"),
    expect.anything(),
  );
  status("todo");
  await act(async () => finish());
  await settled();
  expect(line.start.mock.calls[0]?.[1]).toEqual({
    ref: TODO_REF,
    bot_id: ENGINEER,
    session_id: expect.any(String),
    wake: true,
  });
  expect(vault.saveNote).toHaveBeenCalledTimes(1);
  expect(bots.cardRun).not.toHaveBeenCalled();
  expect(launch.prepare).not.toHaveBeenCalled();
  expect(screen.getByText("Saved your answer on Start me.")).toBeTruthy();
  const article = within(screen.getByRole("article", { name: "Start me" }));
  expect(article.getByText(WAIT_FOR_START)).toBeTruthy();
  await click(article.getByRole("button", { name: "Start" }));
  expect(line.start.mock.calls[1]?.[1]).toEqual({
    ref: TODO_REF,
    bot_id: ENGINEER,
    session_id: expect.any(String),
  });
  expect(launch.prepare).toHaveBeenCalledTimes(1);
});

test("a Resume that goes through resumeCard (a card with two project tags) claims the run first, with no late bind", async () => {
  const stopped = seatBot(ENGINEER, "engineer", "Engineer", {
    card_runs: [
      {
        ref: TODO_REF,
        kind: "task",
        fixes: 0,
        state: "ended",
        started_at: "2026-12-05T10:01:00.000Z",
        ended_at: "2026-12-05T10:05:00.000Z",
      },
    ],
  } as Partial<BotRow>);
  const { line, launch, bots } = mount({
    bots: [stopped, verifier()],
    todoStatus: "working",
    tags: ["owner/engineer", "project/app", "project/other"],
  });
  await openKanban();
  await click(await screen.findByRole("button", { name: /Resume/ }));
  await waitFor(() => expect(launch.prepare).toHaveBeenCalledTimes(1));

  expect(line.start).toHaveBeenCalledTimes(1);
  const body = line.start.mock.calls[0]?.[1];
  expect(body).toEqual({
    ref: TODO_REF,
    bot_id: ENGINEER,
    session_id: expect.any(String),
    wake: true,
  });
  expect(launch.prepare.mock.calls[0]?.[2]).toBe(body?.session_id);
  expect(bots.cardRun).not.toHaveBeenCalled();
  // The fake launch API's prepare refuses, so the claimed thread never starts: the claim goes back.
  await waitFor(() => expect(line.unclaim).toHaveBeenCalledTimes(1));
});

test("a busy wake whose claim answers card_changed binds the run with cardRun before the message is submitted", async () => {
  const mounted = mount({ todoStatus: "blocked" });
  const order = openThreads(mounted);
  mounted.line.start.mockRejectedValueOnce(new CardLineApiError("card_changed"));
  await engineerBusy(mounted.socket);
  await openKanban();
  const timeouts = vi.spyOn(globalThis, "setTimeout");
  await click(await screen.findByRole("button", { name: "A · Ship now" }));
  const undo = await waitFor(() => {
    const call = timeouts.mock.calls.find((args) => args[1] === UNDO_MS);
    expect(call).toBeTruthy();
    return call?.[0] as () => void;
  });
  await act(async () => undo());
  await waitFor(() => expect(sentText(mounted.durable)).toHaveLength(1));

  // Not claimed: the thread is bound to the card by its own cardRun, before its first message.
  expect(mounted.bots.cardRun).toHaveBeenCalledTimes(1);
  expect(mounted.bots.cardRun.mock.calls[0]?.[1]).toEqual({
    session_id: mounted.launch.prepare.mock.calls[0]?.[2],
    ref: TODO_REF,
    kind: "task",
    thread_id: null,
    review_key: null,
  });
  expect(order).toEqual(["cardRun", "submit"]);
  expect(mounted.line.unclaim).not.toHaveBeenCalled();
});

test("a Resume whose claim answers card_changed binds the run with cardRun before the message is submitted", async () => {
  const stopped = seatBot(ENGINEER, "engineer", "Engineer", {
    card_runs: [
      {
        ref: TODO_REF,
        kind: "task",
        fixes: 0,
        state: "ended",
        started_at: "2026-12-05T10:01:00.000Z",
        ended_at: "2026-12-05T10:05:00.000Z",
      },
    ],
  } as Partial<BotRow>);
  const mounted = mount({
    bots: [stopped, verifier()],
    todoStatus: "working",
    tags: ["owner/engineer", "project/app", "project/other"],
  });
  const order = openThreads(mounted);
  mounted.line.start.mockRejectedValueOnce(new CardLineApiError("card_changed"));
  await openKanban();
  await click(await screen.findByRole("button", { name: /Resume/ }));
  await waitFor(() => expect(sentText(mounted.durable)).toHaveLength(1));

  expect(mounted.bots.cardRun).toHaveBeenCalledTimes(1);
  expect(mounted.bots.cardRun.mock.calls[0]?.[1]).toEqual(
    expect.objectContaining({ ref: TODO_REF, kind: "task" }),
  );
  expect(order).toEqual(["cardRun", "submit"]);
});

const HANDOFF = "- 2026-12-05 · engineer · todo · next part · ready · none";
const handedSource = (front = "") =>
  `---\ntype: card\nstatus: todo\nmodified: 2026-12-05\n${front}---\n\n## Summary\nWhat: Next part.\n## Request\nDo it\n## Done when\n- [ ] Next part ready\n\n## Handoff\n${HANDOFF}\n`;
/** The Engineer has ended a run of the card already, so the card's next start is a hand-off. */
const endedEngineer = seatBot(ENGINEER, "engineer", "Engineer", {
  card_runs: [
    {
      ref: TODO_REF,
      kind: "task",
      fixes: 0,
      state: "ended",
      started_at: "2026-12-05T10:01:00.000Z",
      ended_at: "2026-12-05T10:05:00.000Z",
    },
  ],
} as Partial<BotRow>);

test("an automatic hand-off start sends its start key under the keyed session id, with the hand-off text", async () => {
  const mounted = mount({
    auto: [CODE_ID],
    bots: [endedEngineer, verifier()],
    source: handedSource(),
  });
  openThreads(mounted);
  await waitFor(() => expect(sentText(mounted.durable)).toHaveLength(1));

  const key = sha(`${HANDOFF}\nengineer\n`);
  const session = await keyedSession(FAKE_WORKSPACE_ID, TODO_REF, key);
  expect(mounted.line.start).toHaveBeenCalledTimes(1);
  expect(mounted.line.start.mock.calls[0]?.[1]).toEqual({
    ref: TODO_REF,
    bot_id: ENGINEER,
    session_id: session,
    auto: true,
    start_key: key,
  });
  expect(mounted.launch.prepare.mock.calls[0]?.[2]).toBe(session);
  expect(sentText(mounted.durable)).toEqual([handoffThreadMessage(TODO_REF, true, false)]);
});

test("an automatic start of a card whose waits are over sends the wait-over text under its key", async () => {
  const mounted = mount({
    auto: [CODE_ID],
    bots: [
      endedEngineer,
      verifier(
        verifier().card_runs?.map((run) => ({
          ...run,
          verdict: "PROVEN",
          proof_key: sha('["Do it","Login works"]'),
          check_context: sha(JSON.stringify(["- [x] Login works", LINE])),
          head_oid: HEAD,
          landing: "merged",
        })),
      ),
    ],
    source: handedSource(`waits: "[[fix-login]]"\n`),
  });
  openThreads(mounted);
  await waitFor(() => expect(sentText(mounted.durable)).toHaveLength(1));

  const key = sha(`${HANDOFF}\nengineer\nfix-login`);
  expect(mounted.line.start.mock.calls[0]?.[1]).toEqual({
    ref: TODO_REF,
    bot_id: ENGINEER,
    session_id: await keyedSession(FAKE_WORKSPACE_ID, TODO_REF, key),
    auto: true,
    start_key: key,
  });
  expect(sentText(mounted.durable)).toEqual([waitOverThreadMessage(TODO_REF, true, false)]);

  // The waited card's check passed, so its tile says handed, not waiting.
  await openKanban();
  const tile = await waitFor(() => tileOf(TODO_REF));
  await tile.findByText(tf("kanban.card.handed", { bot: "Engineer" }));
  expect(tile.queryByText(tf("kanban.card.waiting", { card: "fix-login" }))).toBeNull();
});

const publishedBody = {
  ref: REVIEW_REF,
  worktree_id: WORKTREE_ID,
  policy_revision: 1,
  root_physical_id: "12:34",
  branch: BRANCH,
  base: "main",
  head_oid: HEAD,
  title: "Fix login",
  auto: true,
};

test("a switched-on project's passed card is published once by itself, with auto, and not again on the next listing", async () => {
  const { line } = mount({ auto: [CODE_ID] });
  await waitFor(() => expect(line.publish).toHaveBeenCalledTimes(1));
  expect(line.publish.mock.calls[0]?.[0]).toBe(FAKE_WORKSPACE_ID);
  expect(line.publish.mock.calls[0]?.[1]).toEqual(publishedBody);
  // The publish reads Kanban again, and so does opening it: a newer listing asks for nothing.
  await settled();
  await openKanban();
  await settled();
  expect(line.publish).toHaveBeenCalledTimes(1);
});

test("the base is fetched with the folder's revision and root right before the automatic publish", async () => {
  const sync = syncApi();
  const { line } = mount({ auto: [CODE_ID], over: { syncApi: sync } });
  await waitFor(() => expect(line.publish).toHaveBeenCalledTimes(1));
  expect(sync.fetch).toHaveBeenCalledTimes(1);
  expect(sync.fetch.mock.calls[0]?.[0]).toBe(CODE_ID);
  expect(sync.fetch.mock.calls[0]?.[1]).toEqual({ policy_revision: 1, root_physical_id: "12:34" });
  expect(sync.fetch.mock.invocationCallOrder[0]).toBeLessThan(
    line.publish.mock.invocationCallOrder[0] ?? 0,
  );
  expect(line.publish.mock.calls[0]?.[1]).toEqual(publishedBody);
});

test.each([
  [
    "offline",
    () => Promise.resolve({ outcome: "offline", base: "origin/main", oid: null } as const),
  ],
  ["a thrown error", () => Promise.reject(new Error("lost"))],
])(
  "an automatic publish whose base fetch is %s publishes nothing and is asked again",
  async (_name, answer) => {
    const timeouts = vi.spyOn(globalThis, "setTimeout");
    const sync = syncApi();
    sync.fetch.mockImplementation(answer);
    const { line } = mount({ auto: [CODE_ID], over: { syncApi: sync } });
    await waitFor(() => expect(sync.fetch).toHaveBeenCalledTimes(1));
    await settled();
    await settled();
    expect(line.publish).not.toHaveBeenCalled();
    expect(retryTimer(timeouts)).toBeDefined();
  },
  30_000,
);

test("Publish into a base with no copy from the remote says so and never asks", async () => {
  const { line, sync } = mount();
  await openKanban();
  const publish = await waitFor(() => tileOf(REVIEW_REF).getByRole("button", { name: "Publish" }));
  const read = await sync.health(CODE_ID, WORKTREE_ID);
  sync.health.mockResolvedValue({
    ...read,
    base: { name: "origin/feature", oid: null, remote: "origin" },
  });
  await click(publish);
  expect(await screen.findByText(t("projects.refusal.no_base"), { exact: false })).toBeTruthy();
  expect(screen.queryByRole("alertdialog")).toBeNull();
  expect(line.publish).not.toHaveBeenCalled();
});

test("the owner's Publish fetches nothing", async () => {
  const { line, sync } = mount();
  await openKanban();
  await click(await waitFor(() => tileOf(REVIEW_REF).getByRole("button", { name: "Publish" })));
  const confirm = await screen.findByRole("alertdialog");
  await click(within(confirm).getByRole("button", { name: "Publish" }));
  expect(line.publish).toHaveBeenCalledTimes(1);
  expect(sync.fetch).not.toHaveBeenCalled();
});

test("a project that is not switched on publishes nothing by itself", async () => {
  const { line, bots } = mount();
  await openKanban();
  await tileOf(REVIEW_REF).findByRole("button", { name: "Publish" });
  await settled();
  expect(bots.cardRun).not.toHaveBeenCalled();
  expect(line.publish).not.toHaveBeenCalled();
});

test("a card copy whose pull request read is unread publishes nothing, and the project's pull requests are asked for, once a minute at most", async () => {
  const pulls = fakePullsApi(WORKTREE_ID, null);
  pulls.api.project.mockRejectedValue(new PullsApiError("unavailable"));
  const { line } = mount({ auto: [CODE_ID], over: { pullsApi: pulls.api } });
  await waitFor(() => expect(pulls.api.project).toHaveBeenCalledTimes(1));
  expect(pulls.api.project.mock.calls[0]?.[0]).toBe(CODE_ID);
  await settled();
  await openKanban();
  await settled();
  expect(pulls.api.project).toHaveBeenCalledTimes(1);
  expect(line.publish).not.toHaveBeenCalled();
});

test("a card copy whose pull request was closed is not published again by itself", async () => {
  const pulls = fakePullsApi(WORKTREE_ID, pullJson(HEAD, { state: "CLOSED" }));
  const { line } = mount({ auto: [CODE_ID], over: { pullsApi: pulls.api } });
  await waitFor(() => expect(pulls.api.project).toHaveBeenCalled());
  await settled();
  await openKanban();
  await settled();
  expect(line.publish).not.toHaveBeenCalled();
});

test("an open pull request is not published again by itself", async () => {
  const pulls = fakePullsApi(WORKTREE_ID, pullJson(HEAD));
  const { line } = mount({ auto: [CODE_ID], over: { pullsApi: pulls.api } });
  await waitFor(() => expect(pulls.api.project).toHaveBeenCalled());
  await settled();
  await openKanban();
  await settled();
  expect(line.publish).not.toHaveBeenCalled();
});

test.each([
  ["auto_held", true],
  ["auto_unchecked", false],
  ["card_busy", true],
  ["pr_busy", true],
  ["overloaded", true],
  ["unavailable", true],
  ["push_unknown", true],
  ["a plain Error", true],
  ["auto_off", false],
  ["pr_exists", false],
])(
  "a publish refused with %s is %s to be asked again",
  async (code, again) => {
    const timeouts = vi.spyOn(globalThis, "setTimeout");
    const { line } = mount({ auto: [CODE_ID] });
    line.publish.mockRejectedValue(
      code === "a plain Error" ? new Error("lost") : new CardLineApiError(code),
    );
    await waitFor(() => expect(line.publish).toHaveBeenCalledTimes(1));
    await settled();
    await settled();
    expect(line.publish).toHaveBeenCalledTimes(1);
    expect(retryTimer(timeouts) !== undefined).toBe(again);
  },
  30_000,
);

const mergeReview: ReviewApi = {
  review: pending,
  view: pending,
  commit: pending,
  integrate: pending,
  push: pending,
  check: pending,
};

/** The review card's copy on its worktree page, a pull request #41 ready to merge. */
async function openMergeConfirm(
  source?: (text: string) => string,
  outcome: "merged" | "queued" = "merged",
  extra: {
    /** What the merge cleaned up: null leaves the worktree (the page stays), a remove ends it. */
    cleanup?: "remove";
    /** The vault the card copy's card names, when not the active one. */
    cardVault?: string;
    /** The worktree is one a chat linked to the card, not the card's Bot copy. */
    linkedOnly?: boolean;
    /** Runs before the Merge click, with the mounted fakes. */
    before?: (mounted: ReturnType<typeof mount>) => void;
  } = {},
) {
  const prActions = fakePrActionsApi();
  prActions.merge.mockResolvedValue({
    outcome,
    number: 41,
    cleanup:
      extra.cleanup === "remove"
        ? {
            worktree_id: WORKTREE_ID,
            action: "remove",
            reason: "merged",
            idle_since: null,
            eligible_at: null,
            bytes: null,
          }
        : null,
  } as never);
  const cardVault = extra.cardVault;
  const { bot_copy: _copy, ...linked } = cardCopy;
  const mounted = mount({
    over: {
      pullsApi: fakePullsApi(WORKTREE_ID, pullJson(HEAD)).api,
      prActionsApi: prActions,
      reviewApi: mergeReview,
      ...(cardVault || extra.linkedOnly
        ? {
            rootsApi: {
              ...rootsApi,
              worktrees: async () => ({
                worktrees: [
                  {
                    ...(extra.linkedOnly ? { ...linked, origin: "ui" as const } : cardCopy),
                    card: { vault_id: cardVault ?? FAKE_WORKSPACE_ID, ref: REVIEW_REF },
                  },
                ],
                truncated: false,
              }),
            },
          }
        : {}),
    },
  });
  extra.before?.(mounted);
  if (source) {
    const original = mounted.vault.note as unknown as (id: string, ref: string) => Promise<unknown>;
    (mounted.vault as unknown as { note: unknown }).note = vi.fn(
      async (id: string, ref: string) => {
        const answer = (await original(id, ref)) as { note: { source: string; sha256: string } };
        return { note: { ...answer.note, source: source(answer.note.source) } };
      },
    );
  }
  await settled();
  await click(icons().getByRole("button", { name: "Projects" }));
  await settled();
  const tree = screen.getByRole("navigation", { name: "Projects" });
  await click(await waitFor(() => within(tree).getByRole("button", { name: "Merge #41" })));
  await settled();
  const page = screen.getByRole("region", { name: "fix-login" });
  await click(within(page).getByRole("button", { name: "Merge #41" }));
  await click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Merge #41" }));
  await settled();
  return { ...mounted, prActions };
}

test("a merged card copy writes its card done with the Handoff line, then lets the worktree go", async () => {
  const { vault, line, prActions } = await openMergeConfirm();
  expect(prActions.merge).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(vault.saveNote).toHaveBeenCalledTimes(1));
  const [vaultId, , , ref, text, expected] = vault.saveNote.mock.calls[0] as unknown as [
    string,
    number,
    string,
    string,
    string,
    string,
  ];
  expect(vaultId).toBe(FAKE_WORKSPACE_ID);
  expect(ref).toBe(REVIEW_REF);
  expect(expected).toBe("a".repeat(64));
  expect(text).toContain("status: done");
  expect(text).toMatch(
    /- \d{4}-\d{2}-\d{2} · owner · done · this card · merged PR #41 on its worktree page · none/,
  );
  expect(text).toContain(`${LINE}`);
  await waitFor(() =>
    expect(line.release).toHaveBeenCalledWith(FAKE_WORKSPACE_ID, { ref: REVIEW_REF }),
  );
  expect(await screen.findByText(/The card is done\./)).toBeTruthy();
});

test("a queued merge writes nothing to the card", async () => {
  const { vault, line, prActions } = await openMergeConfirm(undefined, "queued");
  expect(prActions.merge).toHaveBeenCalledTimes(1);
  await settled();
  expect(vault.saveNote).not.toHaveBeenCalled();
  expect(line.release).not.toHaveBeenCalled();
});

test("a merged card that is not in review is left alone, with no card sentence at all", async () => {
  const { vault, line, prActions } = await openMergeConfirm((text) =>
    text.replace("status: review", "status: working"),
  );
  expect(prActions.merge).toHaveBeenCalledTimes(1);
  expect(await screen.findByText(/^Merged PR #41\./)).toBeTruthy();
  expect(screen.queryByText(/Approve the card on Kanban to finish\./)).toBeNull();
  expect(screen.queryByText(/The card is done\./)).toBeNull();
  expect(vault.saveNote).not.toHaveBeenCalled();
  expect(line.release).not.toHaveBeenCalled();
});

test("a merged card whose save hits a conflict says to approve on Kanban and keeps the worktree", async () => {
  const { vault, line } = await openMergeConfirm(undefined, "merged", {
    before: ({ vault: api }) => {
      api.saveNote.mockResolvedValueOnce({
        operation_id: "op-2",
        status: "conflict",
        cleanup_pending: false,
      } as never);
    },
  });
  expect(await screen.findByText(/Approve the card on Kanban to finish\./)).toBeTruthy();
  expect(screen.queryByText(/The card is done\./)).toBeNull();
  expect(vault.saveNote).toHaveBeenCalledTimes(1);
  await settled();
  expect(line.release).not.toHaveBeenCalled();
});

test("a merged card whose save answer is lost is done when the card file says so", async () => {
  const { line } = await openMergeConfirm(undefined, "merged", {
    before: ({ vault: api }) => {
      api.saveNote.mockImplementationOnce(async (...args: unknown[]) => {
        const written = { note: { source: args[4], sha256: "b".repeat(64) } };
        (api as unknown as { note: unknown }).note = vi.fn(async () => written);
        throw new Error("lost");
      });
    },
  });
  expect(await screen.findByText(/The card is done\./)).toBeTruthy();
  await waitFor(() =>
    expect(line.release).toHaveBeenCalledWith(FAKE_WORKSPACE_ID, { ref: REVIEW_REF }),
  );
});

test("a merge that removes the worktree still tells the owner, on the Projects note, to approve a card that was not written", async () => {
  const { vault, line } = await openMergeConfirm(undefined, "merged", {
    cleanup: "remove",
    before: ({ vault: api }) => {
      api.saveNote.mockResolvedValueOnce({
        operation_id: "op-2",
        status: "conflict",
        cleanup_pending: false,
      } as never);
    },
  });
  const note = await screen.findByText(/The worktree and its ignored files are removed\./);
  expect(note.textContent).toBe(
    "The worktree and its ignored files are removed. Its scratch folder, if it had one, is deleted too, unless a program still had it open. Approve the card on Kanban to finish.",
  );
  expect(note.className).toContain("projects-note");
  expect(vault.saveNote).toHaveBeenCalledTimes(1);
  expect(line.release).not.toHaveBeenCalled();
});

test("a merge that removes the worktree says the card is done once it was written", async () => {
  const { vault } = await openMergeConfirm(undefined, "merged", { cleanup: "remove" });
  const note = await screen.findByText(/The worktree and its ignored files are removed\./);
  expect(note.textContent).toBe(
    "The worktree and its ignored files are removed. Its scratch folder, if it had one, is deleted too, unless a program still had it open. The card is done.",
  );
  expect(vault.saveNote).toHaveBeenCalledTimes(1);
});

test("a merge of a worktree a chat linked to the card, not its Bot copy, writes and releases nothing", async () => {
  const { vault, line, prActions } = await openMergeConfirm(undefined, "merged", {
    linkedOnly: true,
  });
  expect(prActions.merge).toHaveBeenCalledTimes(1);
  await settled();
  expect(vault.saveNote).not.toHaveBeenCalled();
  expect(line.release).not.toHaveBeenCalled();
  expect(screen.queryByText(/The card is done\./)).toBeNull();
});

test("a merged card of another vault is not written, and the page says to approve on Kanban", async () => {
  const { vault, line } = await openMergeConfirm(undefined, "merged", {
    cardVault: "99999999-9999-4999-8999-999999999999",
  });
  expect(await screen.findByText(/Approve the card on Kanban to finish\./)).toBeTruthy();
  expect(vault.saveNote).not.toHaveBeenCalled();
  expect(line.release).not.toHaveBeenCalled();
});

test("a card waiting for its first Start still waits when the Bots list is first read with an old task run", async () => {
  // The list beside the chats answers late, after the card's check was refused.
  let rail: BotRow[] | null = null;
  vi.spyOn(RailBotsModule, "useRailBots").mockImplementation(() => ({
    bots: rail,
    read: rail ? "ready" : "loading",
    retry: () => {},
  }));
  const { vault, bots, socket } = mount({
    tags: PLAIN,
    bots: [engineer, verifier([])],
    check: "",
    manualVaults: [FAKE_WORKSPACE_ID],
  });
  changeStatus(vault, REVIEW_REF, "review");
  bots.cardRun.mockRejectedValueOnce(new BotsApiError(409, "auto_unapproved"));
  await openKanban();
  await waitFor(() => expect(bots.cardRun).toHaveBeenCalledTimes(1));
  const waits = t("kanban.needs.review_unapproved");
  expect(tileOf(REVIEW_REF).getAllByText(waits).length).toBeGreaterThan(0);

  const old: BotCardRun = {
    ref: REVIEW_REF,
    kind: "task",
    review_key: null,
    fixes: 0,
    state: "ended",
    started_at: "2026-12-05T09:00:00.000Z",
    ended_at: "2026-12-05T09:30:00.000Z",
  };
  rail = [{ ...engineer, card_runs: [old] }, verifier([])];
  await act(async () =>
    socket.receive({
      v: 2,
      type: "kanban.changed",
      session_id: "",
      generation: GENERATION,
      request_id: "",
      seq: 1,
      data: { workspace_id: FAKE_WORKSPACE_ID },
    }),
  );
  await settled();
  expect(tileOf(REVIEW_REF).getAllByText(waits).length).toBeGreaterThan(0);
  expect(bots.cardRun).toHaveBeenCalledTimes(1);
});
