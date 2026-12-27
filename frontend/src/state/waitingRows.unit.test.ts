/** waitingRows: one row per thing that waits besides chats and terminals, never two for one. */
import { expect, it, vi } from "vitest";
import type { RoutineItem, RoutineRun } from "../clients/automation/routinesApi";
import type { NeedRow, ProposalNeed } from "./needsYou";
import { type CardNeed, type WaitingSources, waitingRows } from "./waitingRows";

const AT = "2026-12-25T09:00:00.000Z";

const routine = (
  id: string,
  outcome: "blocked" | "expired" | null,
  reason: string | null,
  openSession?: string,
  ranIn = "s-ended",
): RoutineItem => ({
  routine_id: id,
  name: `Routine ${id}`,
  state: "enabled",
  current_revision: 1,
  state_revision: 1,
  schedule: { kind: "daily", timezone: null },
  next_run: null,
  last_run: null,
  last_attempt: outcome
    ? ({
        recorded_at: AT,
        attempt: { outcome, reason, session_id: ranIn },
      } as unknown as RoutineRun)
    : null,
  active_run: openSession
    ? { attempt_id: "a", session_id: openSession, state: "running", stop_by: null }
    : null,
});

const card = (ref: string, why: CardNeed["why"], sessionId?: string): CardNeed => ({
  ref,
  title: `Card ${ref}`,
  why,
  since: AT,
  ...(sessionId ? { sessionId } : {}),
});

const proposal = { kind: "vault_proposal", title: "Proposal P", created_at: AT } as ProposalNeed;

const needs: NeedRow[] = [
  {
    kind: "thread",
    key: "thread:th-1",
    threadId: "th-1",
    title: "#  Release",
    bot: "Ops",
    note: "bots.thread.waiting",
  },
  { kind: "proposal", key: "proposal:p1", item: proposal },
];

function sources(): WaitingSources {
  return {
    needs,
    cards: [
      card("blocked", "blocked"),
      card("review", "review"),
      card("stopped", "stopped"),
      card("listed", "asking", "s-listed"),
      card("unlisted", "asking", "s-unlisted"),
    ],
    routines: [
      routine("blocked", "blocked", "needs_decision"),
      routine("expired", "expired", "waiting_for_user"),
      routine("waiting", null, null, "s-waiting"),
    ],
    sessions: { "s-waiting": { cards: [{} as never] } },
    listed: new Set(["s-listed", "s-waiting"]),
    threadAt: () => AT,
    proposalLine: () => "a.md · Proposed",
    open: { thread: vi.fn(), proposal: vi.fn(), card: vi.fn(), routine: vi.fn() },
  };
}

it("lists each thing to go to once, leaving requests and listed chats to their own rows", () => {
  const rows = waitingRows(sources());
  expect(rows.map((row) => row.key)).toEqual([
    "thread:th-1",
    "proposal:p1",
    "card:blocked",
    "card:review",
    "card:stopped",
    "card:unlisted",
    "routine:blocked",
    "routine:expired",
  ]);
  for (const row of rows) expect(row).toMatchObject({ state: "needs", since: AT });
  expect(rows[0]).toMatchObject({ kind: "thread", title: "# Release" });
  expect(rows[1]).toMatchObject({ kind: "proposal", line: "a.md · Proposed" });
  expect(rows[5]).toMatchObject({ kind: "card", line: "Its chat waits for you" });
});

it("leaves a card or a routine to its chat's row while that chat is listed, whatever it waits for", () => {
  const kinds = ["blocked", "review", "stopped", "asking"] as const;
  const from = (session: string): WaitingSources => ({
    ...sources(),
    needs: [],
    cards: kinds.map((why) => card(why, why, session)),
    routines: [routine("failed", "blocked", "needs_decision", undefined, session)],
  });
  expect(waitingRows(from("s-listed"))).toEqual([]);
  expect(waitingRows(from("s-ended")).map((row) => row.key)).toEqual([
    ...kinds.map((why) => `card:${why}`),
    "routine:failed",
  ]);
});

it.each([
  ["the blocked run's chat is listed", "s-older", []],
  ["only the newer run's chat is listed", "s-newer", ["routine:cards"]],
])("one slot's older run is blocked, the newer ended well: %s", (_name, listed, keys) => {
  const base = routine("cards", null, null);
  const ended = (session_id: string, outcome: string) =>
    ({ recorded_at: AT, attempt: { outcome, reason: null, session_id } }) as unknown as RoutineRun;
  const newer = ended("s-newer", "succeeded");
  const item = { ...base, last_attempt: newer, last_batch: [newer, ended("s-older", "blocked")] };
  const rows = waitingRows({
    ...sources(),
    needs: [],
    cards: [],
    routines: [item],
    listed: new Set([listed]),
  });
  expect(rows.map((row) => row.key)).toEqual(keys);
});

it("counts a routine's wait from the end of the run that waits, not from its start", () => {
  const end = "2026-12-25T10:40:00.000Z";
  const item = routine("failed", "blocked", "needs_decision");
  const attempt = { ...item.last_attempt?.attempt, finished_at: end };
  const done = { ...item, last_attempt: { ...item.last_attempt, attempt } } as RoutineItem;
  const since = (one: RoutineItem) =>
    waitingRows({ ...sources(), needs: [], cards: [], routines: [one] })[0]?.since;
  expect(since(done)).toBe(end);
  expect(since(item)).toBe(AT);
});

it("says a blocked card's own question, and fixed words until the card is read", () => {
  const line = (need: CardNeed) =>
    waitingRows({ ...sources(), needs: [], routines: [], cards: [need] })[0]?.line;
  const blocked = card("a", "blocked");
  expect(line(blocked)).toBe("Blocked: waiting for your answer");
  expect(line({ ...blocked, question: "Keep the old rows?" })).toBe("Keep the old rows?");
});

it("opens each row's own place", () => {
  const from = sources();
  for (const row of waitingRows(from)) row.onOpen();
  const { open } = from;
  expect(vi.mocked(open.thread).mock.calls).toEqual([["th-1"]]);
  expect(vi.mocked(open.proposal).mock.calls).toEqual([[proposal]]);
  expect(vi.mocked(open.card).mock.calls).toEqual([
    ["blocked"],
    ["review"],
    ["stopped"],
    ["unlisted"],
  ]);
  expect(vi.mocked(open.routine).mock.calls).toEqual([["blocked"], ["expired"]]);
});
