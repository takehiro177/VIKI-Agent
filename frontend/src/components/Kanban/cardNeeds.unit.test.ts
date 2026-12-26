import { expect, it } from "vitest";
import { cardNeeds } from "./cardNeeds";
import type { CardRead } from "./kanbanBody";
import type { CardRunView, KanbanCard, NeedsYouSet } from "./kanbanCards";

const card = (ref: string, status: string): KanbanCard => ({
  ref,
  title: `Card ${ref}`,
  owners: [],
  status,
  ageDays: null,
  stale: false,
  unread: null,
});

const run = (ended_at: string | null, session_id: string): CardRunView =>
  ({ run: { ended_at, session_id } }) as unknown as CardRunView;

const set = (over: Partial<NeedsYouSet>): NeedsYouSet => ({
  cards: [],
  held: [],
  stopped: [],
  asking: [],
  ...over,
});

const SECONDS = Date.parse("2026-12-25T09:00:00.000Z") / 1000;

it("says why each card needs the user, since when, and which chat its run worked in", () => {
  const needs = cardNeeds(
    set({
      cards: [card("blocked", "blocked"), card("review", "review")],
      held: [card("held", "review")],
      stopped: [card("stopped", "working")],
      asking: [card("asking", "working")],
    }),
    new Map([
      ["blocked", run(null, "s-3")],
      ["stopped", run("2026-12-25T10:00:00.000Z", "s-1")],
      ["asking", run(null, "s-2")],
    ]),
    new Map([["blocked", SECONDS]]),
    new Map(),
    [card("start", "todo")],
  );
  expect(needs).toEqual([
    {
      ref: "blocked",
      title: "Card blocked",
      why: "blocked",
      since: "2026-12-25T09:00:00.000Z",
      sessionId: "s-3",
    },
    { ref: "review", title: "Card review", why: "review" },
    { ref: "start", title: "Card start", why: "start" },
    {
      ref: "stopped",
      title: "Card stopped",
      why: "stopped",
      since: "2026-12-25T10:00:00.000Z",
      sessionId: "s-1",
    },
    { ref: "asking", title: "Card asking", why: "asking", sessionId: "s-2" },
  ]);
});

it("lists a card in two lists once", () => {
  const twice = card("a", "blocked");
  const needs = cardNeeds(
    set({ cards: [twice], stopped: [twice] }),
    new Map(),
    new Map(),
    new Map(),
    [twice],
  );
  expect(needs.map((need) => [need.ref, need.why])).toEqual([["a", "blocked"]]);
});

it("a card that waits for its first Start says so, also after a run of it ended", () => {
  const ended = card("a", "todo");
  const needs = cardNeeds(
    set({ stopped: [ended] }),
    new Map([["a", run("2026-12-25T10:00:00.000Z", "s-1")]]),
    new Map(),
    new Map(),
    [ended],
  );
  expect(needs.map((need) => [need.ref, need.why])).toEqual([["a", "start"]]);
});

it("carries a blocked card's own question once the card has been read", () => {
  const asks = (question: string) =>
    ({ body: { needs: { question, options: [] } } }) as unknown as CardRead;
  const needs = cardNeeds(
    set({
      cards: [
        card("a", "blocked"),
        card("b", "blocked"),
        card("c", "blocked"),
        card("d", "review"),
      ],
    }),
    new Map(),
    new Map(),
    new Map([
      ["a", asks("Keep the old rows?")],
      ["b", asks("")],
      ["d", asks("Is it right?")],
    ]),
    [],
  );
  expect(needs.map((need) => need.question)).toEqual([
    "Keep the old rows?",
    undefined,
    undefined,
    undefined,
  ]);
});
