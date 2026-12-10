import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { decisionLoopExamples } from "../../../clients/decisionLoop/fake";
import type {
  ItemAction,
  PageView,
  PictureLineView,
  PictureView,
} from "../../../clients/decisionLoop/types";
import { SeesRow, type SeesRowProps } from "./SeesRow";

afterEach(cleanup);

const NOW = Date.parse("2026-03-10T12:00:00Z");
const minutesAgo = (n: number) => new Date(NOW - n * 60_000).toISOString();

const chatAction: ItemAction = { type: "open_chat", label: "Open chat", primary: true };

function line(overrides: Partial<PictureLineView>): PictureLineView {
  return {
    kind: "chat",
    key: "chat-1",
    flag: "waiting",
    state: "needs",
    title: "Stored title",
    since: minutesAgo(25),
    source: "chat watch",
    percent: null,
    worktree: null,
    action: { ...chatAction, session_id: "chat-1" },
    ...overrides,
  };
}

function picture(overrides: Partial<PictureView> = {}): PictureView {
  return {
    state: "seen",
    at: minutesAgo(0),
    chats: true,
    counts: { chats: 0, worktrees: 0, cards: 0, checks: 0, approvals: 0, tasks: 0 },
    lines: [],
    ...overrides,
  };
}

function setup(pic: PictureView | null, props: Partial<SeesRowProps> = {}) {
  const page: PageView = { ...decisionLoopExamples().page, picture: pic };
  const onOpenChat = vi.fn();
  const onOpenAction = vi.fn();
  render(
    <SeesRow
      page={page}
      open
      onToggle={() => undefined}
      onOpenChat={onOpenChat}
      onOpenAction={onOpenAction}
      now={NOW}
      {...props}
    />,
  );
  return { onOpenChat, onOpenAction };
}

describe("SeesRow", () => {
  test("the status counts every non-zero kind with singular and plural", () => {
    setup(
      picture({
        counts: { chats: 4, worktrees: 2, cards: 7, checks: 1, approvals: 2, tasks: 9 },
      }),
    );
    expect(screen.getByRole("status").textContent).toBe(
      "4 chats · 2 worktrees · 7 cards · 1 check · 2 approvals · 9 tasks",
    );
  });

  test("a kind at zero is left out, and one is singular", () => {
    setup(
      picture({ counts: { chats: 1, worktrees: 0, cards: 0, checks: 0, approvals: 0, tasks: 1 } }),
    );
    expect(screen.getByRole("status").textContent).toBe("1 chat · 1 task");
  });

  test("each flag line reads from the catalog with its duration", () => {
    const cases: Array<[Partial<PictureLineView>, string]> = [
      [{ flag: "waiting", since: minutesAgo(25) }, "Waiting on you for 25 min"],
      [
        { flag: "unopened", state: "done", since: minutesAgo(40) },
        "Finished 40 min ago, not opened",
      ],
      [{ flag: "failed", state: "failed", since: minutesAgo(25) }, "Failed 25 min ago, not opened"],
      [{ flag: "failed", state: "failed" }, "Failed, not opened"],
      [{ flag: "stalled", state: "working", since: minutesAgo(45) }, "No activity for 45 min"],
      [{ flag: "context_full", percent: 86 }, "Context 86% full"],
      [{ kind: "card", state: null, flag: "needs_you" }, "Needs you"],
      [{ kind: "check", state: null, flag: "failed" }, "Checks failed"],
      [{ kind: "task", state: null, flag: "overdue" }, "Overdue"],
    ];
    for (const [overrides, text] of cases) {
      cleanup();
      setup(picture({ lines: [line({ ...overrides, since: overrides.since ?? "" })] }));
      expect(screen.getByText(new RegExp(`^${text}`))).toBeTruthy();
    }
  });

  test("a chat line shows its state mark, kind label, chatTitle, worktree and time", () => {
    setup(picture({ lines: [line({ worktree: "slice-a" })] }), {
      chatTitle: (id) => `Title of ${id}`,
    });
    expect(screen.getByText("Title of chat-1")).toBeTruthy();
    expect(screen.queryByText("Stored title")).toBeNull();
    expect(screen.getByText("Chat")).toBeTruthy();
    expect(document.querySelector(".state-mark")).not.toBeNull();
    expect(screen.getByText(/Worktree slice-a/)).toBeTruthy();
    expect(screen.getByText(/ · \d\d:\d\d$/)).toBeTruthy();
  });

  test("a stamp from today shows a clock time, an earlier day a short date", () => {
    setup(picture({ lines: [line({ since: minutesAgo(26 * 60) })] }));
    expect(screen.getByText(/ · \d\d-\d\d$/)).toBeTruthy();
    expect(screen.queryByText(/ · \d\d:\d\d$/)).toBeNull();
  });

  test("the open row says when the picture was taken", () => {
    setup(picture(), { now: NOW + 5 * 60_000 });
    expect(screen.getByText(/^As of \d\d:\d\d$/)).toBeTruthy();
    cleanup();
    setup(picture({ at: minutesAgo(26 * 60) }));
    expect(screen.getByText(/^As of \d\d-\d\d$/)).toBeTruthy();
    cleanup();
    setup(picture({ state: "none" }));
    expect(screen.queryByText(/^As of/)).toBeNull();
  });

  test("durations count to the picture, not to the browser clock", () => {
    setup(
      picture({ lines: [line({}), line({ key: "chat-2", flag: "failed", state: "failed" })] }),
      {
        now: NOW + 3 * 60 * 60_000,
      },
    );
    expect(screen.getByText(/^Waiting on you for 25 min/)).toBeTruthy();
    expect(screen.getByText(/^Failed 25 min ago, not opened/)).toBeTruthy();
  });

  test("a card line uses its own title and has no state mark", () => {
    setup(
      picture({
        lines: [
          line({
            kind: "card",
            key: "card-1",
            state: null,
            flag: "needs_you",
            title: "Review the plan",
            action: { type: "open_note", label: "Open note", primary: true, ref: "a.md" },
          }),
        ],
      }),
      { chatTitle: () => "wrong" },
    );
    expect(screen.getByText("Review the plan")).toBeTruthy();
    expect(screen.getByText("Card")).toBeTruthy();
    expect(document.querySelector(".state-mark")).toBeNull();
  });

  test("off, none and a missing picture say so", () => {
    setup(picture({ state: "off" }));
    expect(screen.getByText("Proactive VIKI is off, so VIKI is not watching.")).toBeTruthy();
    cleanup();
    setup(picture({ state: "none" }));
    expect(screen.getByText("VIKI has not looked yet.")).toBeTruthy();
    cleanup();
    setup(null);
    expect(screen.getByText("VIKI has not looked yet.")).toBeTruthy();
  });

  test("seen with no lines says nothing is flagged in what VIKI reads", () => {
    setup(picture());
    expect(screen.getByText("Nothing is flagged in what VIKI reads.")).toBeTruthy();
    expect(screen.queryByText("Nothing needs you.")).toBeNull();
    expect(screen.queryByText("Chats are not watched.")).toBeNull();
  });

  test("chats not watched adds its note", () => {
    setup(picture({ chats: false }));
    expect(screen.getByText("Nothing is flagged in what VIKI reads.")).toBeTruthy();
    expect(screen.getByText("Chats are not watched.")).toBeTruthy();
  });

  test("Open on a chat line calls onOpenChat; any other line calls onOpenAction", async () => {
    const note: ItemAction = { type: "open_note", label: "Open task", primary: true, ref: "t.md" };
    const { onOpenChat, onOpenAction } = setup(
      picture({
        lines: [
          line({}),
          line({ kind: "task", key: "task-1", state: null, flag: "overdue", action: note }),
        ],
      }),
    );
    const buttons = screen.getAllByRole("button", { name: /^Open/ });
    await act(async () => void fireEvent.click(buttons[0] as HTMLElement));
    expect(onOpenChat).toHaveBeenCalledWith("chat-1");
    expect(onOpenAction).not.toHaveBeenCalled();
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Open task" })));
    expect(onOpenAction).toHaveBeenCalledWith(note);
    expect(onOpenChat).toHaveBeenCalledTimes(1);
  });
});
