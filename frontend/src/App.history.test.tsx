import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { App } from "./App";
import { fakeRest, fakeViki } from "./accept/m3b/fakes";
import type { HistoryPage } from "./protocol";
import { fakeDurable } from "./testDurable";

afterEach(cleanup);

async function openChat() {
  const row = {
    session_id: "s1",
    title: "Hello there",
    first_prompt: "",
    entrypoint: "viki-agent",
    modified: "2026-09-12T08:00:00.000Z",
    cli_version: "2.1.259",
    other: false,
  };
  const { viki, socket } = fakeViki();
  const { container } = render(
    <App durable={fakeDurable()} viki={viki} rest={fakeRest({ sessions: [row] })} />,
  );
  act(() => socket.open());
  const found = await waitFor(() => {
    const el = container.querySelector<HTMLElement>('[data-session-id="s1"]');
    if (!el) throw new Error("not yet");
    return el;
  });
  fireEvent.click(found);
  const requests = () =>
    socket.sent.filter((f) => f.type === "history.more") as unknown as {
      generation: string;
      request_id: string;
      before_uuid?: string;
    }[];
  const answer = (data: HistoryPage["data"]) => {
    const sent = requests().at(-1);
    if (!sent) throw new Error("no history request");
    act(() =>
      socket.receive({
        v: 2,
        generation: sent.generation,
        request_id: sent.request_id,
        type: "history.page",
        session_id: "s1",
        seq: 1,
        data,
      }),
    );
  };
  const notes = () =>
    [...container.querySelectorAll(".history-note[role=status]")].map((n) => n.textContent ?? "");
  return { viki, requests, answer, notes };
}

const failed: HistoryPage["data"] = { events: [], next_before_uuid: null, error: "unavailable" };
const page = (text: string, next: string | null, omitted?: number): HistoryPage["data"] => ({
  events: [{ type: "user.message", data: { text } }] as HistoryPage["data"]["events"],
  next_before_uuid: next,
  ...(omitted === undefined ? {} : { omitted_steps: omitted }),
});

test("an unavailable first page offers Try again, which re-requests only on click", async () => {
  const chat = await openChat();
  chat.answer(failed);
  expect(chat.requests()).toHaveLength(1);
  expect(chat.notes()[0]).toContain("Couldn't load past conversations. Select Try again.");

  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(chat.requests()).toHaveLength(2);
  expect(chat.requests()[1]?.before_uuid).toBeUndefined();

  // A second failure shows the note and the button again, without another request.
  chat.answer(failed);
  expect(chat.requests()).toHaveLength(2);
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  chat.answer(page("recovered", null));
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(chat.notes()).toEqual([]);
});

test("an unavailable older page retries that page, and scrolling does not", async () => {
  const chat = await openChat();
  chat.answer(page("newest", "c1"));
  act(() => chat.viki.actions.loadOlder("s1"));
  chat.answer(failed);
  act(() => chat.viki.actions.loadOlder("s1"));
  expect(chat.requests()).toHaveLength(2);

  fireEvent.click(screen.getByRole("button", { name: "Try again" }));
  expect(chat.requests()).toHaveLength(3);
  expect(chat.requests()[2]?.before_uuid).toBe("c1");
});

test("a too_large page offers no Try again", async () => {
  const chat = await openChat();
  chat.answer({ events: [], next_before_uuid: null, error: "too_large" });
  expect(chat.notes()).toEqual(["Couldn't load past conversations."]);
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
});

test.each([
  [1, "1 older step in this reply isn't shown."],
  [12, "12 older steps in this reply aren't shown."],
])("omitted_steps %i is said on the page's oldest reply", async (count, copy) => {
  const chat = await openChat();
  chat.answer(page("big", null, count));
  expect(chat.notes()).toEqual([copy]);
  expect(chat.viki.store.getSnapshot().sessions.s1?.turns[0]?.omittedSteps).toBe(count);
});

test("omitted steps stay said after an older page loads above that reply", async () => {
  const chat = await openChat();
  chat.answer(page("big", "c1", 12));
  act(() => chat.viki.actions.loadOlder("s1"));
  chat.answer(page("older", null, 0));
  expect(chat.notes()).toEqual(["12 older steps in a reply below aren't shown."]);
});
