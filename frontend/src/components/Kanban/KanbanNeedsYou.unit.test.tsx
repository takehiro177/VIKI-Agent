import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { BotRow } from "../../clients/messaging/botsApi";
import { t, tf } from "../../i18n/t";
import { hasAnyUnsavedWork, hasUnsavedWork } from "../../state/unsavedWork";
import { resetCardDrafts } from "./cardDrafts";
import {
  type CardMessageView,
  KanbanNeedsYou,
  type KanbanNeedsYouProps,
  type NeedsYouItem,
  SEND_ARM_MS,
  updatedText,
} from "./KanbanNeedsYou";
import type { CardBody, CardOption, CardRead } from "./kanbanBody";
import type { KanbanCard, KanbanNotice } from "./kanbanCards";
import { CARD_TEXT_CAP } from "./kanbanMessage";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  resetCardDrafts();
});

const body = (over: Partial<CardBody> = {}): CardBody => ({
  what: null,
  now: null,
  needs: null,
  done: null,
  verdict: null,
  ...over,
});
const card = (over: Partial<KanbanCard> = {}): KanbanCard => ({
  ref: "kanban/a.md",
  title: "A card",
  owners: [],
  status: "blocked",
  ageDays: null,
  stale: false,
  unread: null,
  ...over,
});
const read = (over: Partial<CardBody> = {}): CardRead => ({
  source: "",
  sha256: "a".repeat(64),
  body: body(over),
});
const item = (over: Partial<NeedsYouItem> = {}): NeedsYouItem => ({
  card: card(),
  read: read(),
  ownerTags: null,
  botName: null,
  ...over,
});
const option = (over: Partial<CardOption> = {}): CardOption => ({
  letter: "A",
  label: "One",
  recommended: false,
  effect: null,
  ...over,
});
const bot = (name: string): BotRow =>
  ({
    bot_id: "b1",
    profile_id: "p1",
    workspace_id: "w1",
    profile: {
      revision: 1,
      archived: false,
      identity: {
        name,
        purpose: "",
        avatar_asset_id: null,
        accent: "slate",
        shape: "rounded",
      },
    },
  }) as BotRow;
const messageView = (over: Partial<CardMessageView> = {}): CardMessageView => ({
  draft: null,
  sent: new Map(),
  onSend: vi.fn(),
  onCancel: vi.fn(),
  ...over,
});

function setup(over: Partial<KanbanNeedsYouProps> = {}) {
  const onAnswer = vi.fn();
  const onUndo = vi.fn();
  const onOpenNote = vi.fn();
  const onResume = vi.fn();
  const props: KanbanNeedsYouProps = {
    workspaceId: "w1",
    items: [],
    counts: null,
    reading: false,
    canWrite: true,
    saving: false,
    lockedRef: null,
    notice: null,
    onAnswer,
    onUndo,
    onOpenNote,
    onResume,
    ...over,
  };
  const view = render(<KanbanNeedsYou {...props} />);
  return { ...view, onAnswer, onUndo, onOpenNote, onResume, props };
}

describe("updatedText", () => {
  it("words today, yesterday and N days ago", () => {
    expect(updatedText(0)).toBe(t("kanban.card.updated_today"));
    expect(updatedText(1)).toBe(t("kanban.card.updated_yesterday"));
    expect(updatedText(4)).toBe(tf("kanban.card.updated_days", { days: 4 }));
  });
});

describe("KanbanNeedsYou", () => {
  it("renders nothing with no items and no notice", () => {
    const { container } = setup();
    expect(container.firstChild).toBeNull();
  });

  it("titles the section with the count and summary when counts are known", () => {
    setup({ items: [item()], counts: { blocked: 1, review: 2 } });
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
      `${tf("kanban.needs.title_count", { count: 3 })} ${tf("kanban.needs.summary", { blocked: 1, review: 2 })}`,
    );
  });

  it("falls back to the plain title with no summary when counts are unknown", () => {
    setup({ items: [item()], counts: null });
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(t("kanban.needs.title"));
  });

  it("opens the card's note", () => {
    const { onOpenNote } = setup({
      items: [item({ card: card({ ref: "kanban/x.md" }) })],
    });
    fireEvent.click(screen.getByRole("button", { name: t("kanban.needs.open") }));
    expect(onOpenNote).toHaveBeenCalledWith("kanban/x.md");
  });

  it("shows the lane chip, owner tags, Updated, the done count and the verifier verdict", () => {
    const { container } = setup({
      items: [
        item({
          card: card({ status: "review", ageDays: 1 }),
          read: read({ done: { done: 3, total: 5 }, verdict: "FAIL" }),
          review: { verdict: "FAIL", note: null, eligible: null },
          ownerTags: <span data-testid="owner">Engineer</span>,
        }),
      ],
    });
    const meta = container.querySelector(".kanban-needs-meta") as HTMLElement;
    expect(meta.querySelector('.kanban-chip[data-stage="review"]')).toBeTruthy();
    expect(within(meta).getByText(t("kanban.card.updated_yesterday"))).toBeTruthy();
    expect(within(meta).getByText(tf("kanban.card.done_of", { done: 3, total: 5 }))).toBeTruthy();
    expect(within(meta).getByText(t("kanban.card.verifier_fail"))).toBeTruthy();
    expect(within(meta).getByTestId("owner")).toBeTruthy();
  });

  it("picking an option tile answers with that decide option", () => {
    const picked = option({ recommended: true, effect: "All tests pass." });
    const target = item({
      read: read({ needs: { question: "Commit it?", options: [picked] } }),
    });
    const { onAnswer } = setup({ items: [target] });
    expect(screen.getByText("Commit it?")).toBeTruthy();
    const tile = screen.getByRole("button", { name: /A · One/ });
    expect(tile.textContent).toContain("Recommended · All tests pass.");
    expect(tile.textContent).toContain("All tests pass.");
    expect(tile.getAttribute("data-recommended")).toBe("true");
    fireEvent.click(tile);
    expect(onAnswer).toHaveBeenCalledWith(target, {
      kind: "decide",
      option: picked,
    });
  });

  it("sends a free-text reply exactly as typed, blank until a non-space character", () => {
    // Blocked, no options: the reply box is open from the start, no toggle needed.
    const target = item({ read: read({ needs: null }) });
    const { onAnswer } = setup({ items: [target] });
    const send = screen.getByRole("button", {
      name: t("kanban.needs.reply_send"),
    }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    const box = screen.getByLabelText(t("kanban.needs.reply_label"));
    fireEvent.change(box, { target: { value: "   " } });
    expect(send.disabled).toBe(true);
    fireEvent.change(box, { target: { value: "  yes, go ahead  \n" } });
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    expect(onAnswer).toHaveBeenCalledWith(target, {
      kind: "reply",
      text: "  yes, go ahead  \n",
    });
  });

  it("opens the reply box from a blocked card that has options, beside its tiles", () => {
    const target = item({
      read: read({ needs: { question: "Q", options: [option()] } }),
    });
    setup({ items: [target] });
    expect(screen.queryByLabelText(t("kanban.needs.reply_label"))).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: t("kanban.needs.reply_open") }));
    expect(screen.getByLabelText(t("kanban.needs.reply_label"))).toBeTruthy();
    expect(screen.getByRole("button", { name: /A · One/ })).toBeTruthy();
  });

  it("approves a review card", () => {
    const target = item({
      card: card({ status: "review" }),
      read: read({ needs: null }),
    });
    const { onAnswer } = setup({ items: [target] });
    fireEvent.click(screen.getByRole("button", { name: t("kanban.needs.approve") }));
    expect(onAnswer).toHaveBeenCalledWith(target, { kind: "approve" });
  });

  it("puts waiting chats, blockers and failed checks ahead of routine closures", () => {
    const reviewed = item({
      card: card({ ref: "kanban/report.md", title: "Report", status: "review" }),
      read: read({ done: { done: 1, total: 1 }, findings: "Tested", verdict: "PASS" }),
      review: { verdict: "PASS", note: null, eligible: null },
    });
    const failed = item({
      card: card({ ref: "kanban/fail.md", title: "Fix", status: "review" }),
      read: read({ verdict: "FAIL" }),
      review: { verdict: "FAIL", note: "capped", eligible: null },
    });
    const blocked = item({ card: card({ ref: "kanban/b.md", title: "Blocked work" }) });
    const asking = item({
      card: card({ ref: "kanban/chat.md", status: "working", title: "Question" }),
      asking: { botName: "Chief", sessionId: "chat" },
    });
    const unresolved = item({
      card: card({ ref: "kanban/u.md", title: "Unverified", status: "review" }),
      read: read({ verdict: "PASS" }),
    });
    setup({ items: [reviewed, unresolved, failed, blocked, asking] });
    expect(screen.getAllByRole("heading", { level: 3 }).map((h) => h.textContent)).toEqual([
      "Question",
      "Blocked work",
      "Fix",
      "Unverified",
      "Report",
    ]);
    expect(screen.getAllByText(t("kanban.card.verifier_pass"))).toHaveLength(1);
    expect(screen.getByText(t("kanban.needs.check_capped"))).toBeTruthy();
  });

  it("distinguishes the card's claim from a current check and lets the owner edit the request", () => {
    const target = item({
      botName: "Writer",
      card: card({ status: "review" }),
      read: read({ criteria: "- [x] Run tests", verdict: "PASS", findings: "<b>Passed</b>" }),
    });
    const { onAnswer } = setup({ items: [target] });
    expect(screen.queryByText(t("kanban.card.verifier_pass"))).toBeNull();
    expect(screen.getByText(t("kanban.needs.no_check"))).toBeTruthy();
    fireEvent.click(screen.getByText(t("kanban.needs.details")));
    expect(screen.getByText("<b>Passed</b>")).toBeTruthy();
    expect(screen.getByText("- [x] Run tests")).toBeTruthy();
    expect(screen.getByText(/card says PASS/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: t("kanban.needs.request_evidence") }));
    expect(onAnswer).not.toHaveBeenCalled();
    const note = screen.getByLabelText(t("kanban.needs.send_back_label")) as HTMLTextAreaElement;
    expect(note.value).toBe(t("kanban.needs.evidence_request"));
    expect(document.activeElement).toBe(note);
    fireEvent.change(note, { target: { value: "Attach the missing result." } });
    fireEvent.click(screen.getByRole("button", { name: t("kanban.needs.send_back") }));
    expect(onAnswer).toHaveBeenCalledWith(target, {
      kind: "send_back",
      note: "Attach the missing result.",
    });
  });

  it("does not promote approval when a matching pass still lacks evidence", () => {
    const target = item({
      botName: "Writer",
      card: card({ status: "review" }),
      read: read({ done: { done: 1, total: 1 }, verdict: "PASS" }),
      review: { verdict: "PASS", note: null, eligible: null },
    });
    const { onAnswer } = setup({ items: [target] });
    expect(screen.getByText(t("kanban.needs.no_findings"))).toBeTruthy();
    const approve = screen.getByRole("button", { name: "Approve" });
    expect(approve.classList.contains("go")).toBe(false);
    fireEvent.click(approve);
    expect(onAnswer).toHaveBeenCalledWith(target, { kind: "approve" });
  });

  it("can ask a blocked Bot for a specific decision without sending or overwriting text", () => {
    const target = item({
      card: card({ status: "blocked" }),
      botName: "Engineer",
      read: read({ needs: null }),
    });
    const { onAnswer } = setup({ items: [target] });
    expect(screen.getByText(t("kanban.needs.no_question"))).toBeTruthy();
    const label = t("kanban.needs.ask_recommendation");
    fireEvent.click(screen.getByRole("button", { name: label }));
    const box = screen.getByLabelText(t("kanban.needs.reply_label")) as HTMLTextAreaElement;
    expect(box.value).toBe(t("kanban.needs.clarify_note"));
    expect(onAnswer).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: "Check it again" } });
    expect(screen.queryByRole("button", { name: label })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: t("kanban.needs.reply_send") }));
    expect(onAnswer).toHaveBeenCalledWith(target, { kind: "reply", text: "Check it again" });
  });

  it("defaults a review card's question when its card names none", () => {
    setup({
      items: [item({ card: card({ status: "review" }), read: read({ needs: null }) })],
    });
    expect(screen.getByText(t("kanban.needs.review_question"))).toBeTruthy();
  });

  it("sends a send-back note exactly as typed, blank until a non-space character", () => {
    const target = item({ card: card({ status: "review" }) });
    const { onAnswer } = setup({ items: [target] });
    fireEvent.click(screen.getByRole("button", { name: t("kanban.needs.send_back_open") }));
    const send = screen.getByRole("button", {
      name: t("kanban.needs.send_back"),
    }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    const box = screen.getByLabelText(t("kanban.needs.send_back_label"));
    fireEvent.change(box, { target: { value: " " } });
    expect(send.disabled).toBe(true);
    fireEvent.change(box, { target: { value: "please redo the title" } });
    expect(send.disabled).toBe(false);
    fireEvent.click(send);
    expect(onAnswer).toHaveBeenCalledWith(target, {
      kind: "send_back",
      note: "please redo the title",
    });
  });

  it("hints which Bot will see the answer, or stays generic with none", () => {
    const withBot = setup({ items: [item({ botName: "Engineer" })] });
    expect(screen.getByText(tf("kanban.needs.reply_hint", { bot: "Engineer" }))).toBeTruthy();
    withBot.unmount();
    setup({ items: [item({ botName: null })] });
    expect(screen.getByText(t("kanban.needs.reply_hint_plain"))).toBeTruthy();
  });

  it("shows no action and the no_write line when the vault refuses saves", () => {
    const target = item({
      read: read({ needs: { question: "Q", options: [option()] } }),
    });
    setup({ items: [target], canWrite: false });
    expect(screen.getByText(t("kanban.needs.no_write"))).toBeTruthy();
    expect(screen.queryByRole("button", { name: /A · One/ })).toBeNull();
    expect(screen.queryByRole("button", { name: t("kanban.needs.reply_open") })).toBeNull();
  });

  it("shows no action while still reading, then the unread line once reading settles", () => {
    const target = item({ read: null });
    const view = setup({ items: [target], reading: true });
    expect(screen.queryByText(t("kanban.needs.unread"))).toBeNull();
    expect(screen.queryByRole("button", { name: t("kanban.needs.reply_open") })).toBeNull();
    view.rerender(<KanbanNeedsYou {...view.props} reading={false} />);
    expect(screen.getByText(t("kanban.needs.unread"))).toBeTruthy();
  });

  it("shows the notice and focuses Undo after a save", () => {
    const notice: KanbanNotice = { kind: "saved", title: "A card", undo: true };
    const { onUndo } = setup({ notice });
    const status = screen.getByRole("status");
    expect(status.textContent).toContain(tf("kanban.notice.saved", { title: "A card" }));
    const undo = screen.getByRole("button", { name: t("kanban.notice.undo") });
    expect(document.activeElement).toBe(undo);
    fireEvent.click(undo);
    expect(onUndo).toHaveBeenCalled();
  });

  it("shows a saved notice with no Undo when the save gave none", () => {
    setup({ notice: { kind: "saved", title: "A card", undo: false } });
    expect(screen.queryByRole("button", { name: t("kanban.notice.undo") })).toBeNull();
  });

  it("renders with no items once a notice is the only thing left to show", () => {
    const { container } = setup({
      notice: { kind: "undone", title: "A card" },
    });
    expect(container.querySelectorAll("article")).toHaveLength(0);
    expect(screen.getByText(tf("kanban.notice.undone", { title: "A card" }))).toBeTruthy();
  });

  it("an Undo that failed says the answer stands, and what its Bot got", () => {
    const refused = tf("kanban.notice.undo_refused", { title: "A card" });
    const shown = (ended: KanbanNotice) => {
      const view = setup({ notice: { kind: "undo_refused", title: "A card", ended } });
      const text = screen.getByRole("status").textContent;
      view.unmount();
      return text;
    };
    expect(shown({ kind: "saved", title: "A card", undo: false })).toBe(refused);
    expect(shown({ kind: "wake_failed", title: "A card", bot: bot("Engineer") })).toBe(
      `${refused} ${tf("kanban.notice.wake_failed", { bot: "Engineer" })}`,
    );
  });

  it("names the earlier cards whose Bot was not reached, beside the newest answer's Undo", () => {
    const missed = [{ kind: "wake_failed", title: "Card A", bot: bot("Engineer") } as const];
    setup({ notice: { kind: "saved", title: "Card B", undo: true, missed } });
    const ending = tf("kanban.notice.wake_failed", { bot: "Engineer" });
    expect(screen.getByText(tf("kanban.notice.missed", { title: "Card A", ending }))).toBeTruthy();
    expect(screen.getByRole("button", { name: t("kanban.notice.undo") })).toBeTruthy();
  });

  it("shows the thread and full notice text", () => {
    const BOT = bot("Engineer");
    const thread = setup({
      notice: { kind: "thread", title: "A card", bot: BOT },
    });
    expect(screen.getByRole("status").textContent).toBe(
      tf("kanban.notice.thread", { bot: "Engineer" }),
    );
    thread.unmount();

    setup({ notice: { kind: "full", title: "A card", bot: BOT } });
    expect(screen.getByRole("status").textContent).toBe(
      tf("kanban.notice.full", { bot: "Engineer" }),
    );
  });

  it("shows the resumed, resume_full and resume_failed notice text", () => {
    const BOT = bot("Engineer");
    const resumed = setup({
      notice: { kind: "resumed", title: "A card", bot: BOT },
    });
    expect(screen.getByRole("status").textContent).toBe(
      tf("kanban.notice.resumed", { bot: "Engineer", title: "A card" }),
    );
    resumed.unmount();

    const full = setup({
      notice: { kind: "resume_full", title: "A card", bot: BOT },
    });
    expect(screen.getByRole("status").textContent).toBe(
      tf("kanban.notice.resume_full", { bot: "Engineer" }),
    );
    full.unmount();

    setup({ notice: { kind: "resume_failed", title: "A card", bot: BOT } });
    expect(screen.getByRole("status").textContent).toBe(
      tf("kanban.notice.resume_failed", { title: "A card", bot: "Engineer" }),
    );
  });

  it("folds stopped into the title count and switches to the stopped summary", () => {
    setup({ items: [item()], counts: { blocked: 1, review: 2, stopped: 4 } });
    expect(screen.getByRole("heading", { level: 2 }).textContent).toBe(
      `${tf("kanban.needs.title_count", { count: 7 })} ${tf("kanban.needs.summary_stopped", { blocked: 1, review: 2, stopped: 4 })}`,
    );
  });

  it("disables controls while saving and for the locked ref, leaving other items free", () => {
    const locked = item({
      card: card({ ref: "kanban/locked.md" }),
      read: read({ needs: { question: "Q", options: [option()] } }),
    });
    const free = item({
      card: card({ ref: "kanban/free.md" }),
      read: read({ needs: { question: "Q2", options: [option()] } }),
    });
    setup({ items: [locked, free], lockedRef: "kanban/locked.md" });
    const tiles = screen.getAllByRole("button", {
      name: /A · One/,
    }) as HTMLButtonElement[];
    expect(tiles[0]?.disabled).toBe(true);
    expect(tiles[1]?.disabled).toBe(false);
  });

  it("disables every item's controls while a save is in flight", () => {
    setup({
      items: [item({ read: read({ needs: { question: "Q", options: [option()] } }) })],
      saving: true,
    });
    const tile = screen.getByRole("button", {
      name: /A · One/,
    }) as HTMLButtonElement;
    expect(tile.disabled).toBe(true);
  });
});

describe("KanbanNeedsYou asking items", () => {
  const SESSION = "11111111-1111-4111-8111-111111111111";
  const askingItem = (status: "todo" | "working" | "review" = "working") =>
    item({
      card: card({ status }),
      read: null,
      asking: { botName: "Engineer", sessionId: SESSION },
    });

  it("says the Bot waits in its chat and Open chat calls onOpenChat with the session id", () => {
    const onOpenChat = vi.fn();
    const { onAnswer } = setup({ items: [askingItem()], onOpenChat });
    expect(screen.getByText(tf("kanban.needs.asking_question", { bot: "Engineer" }))).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: t("kanban.needs.open_chat") }));
    expect(onOpenChat).toHaveBeenCalledWith(SESSION);
    expect(onAnswer).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: t("kanban.needs.approve") })).toBeNull();
  });

  it("keeps Open card, draws the card's own stage chip, and counts asking in the title", () => {
    const view = setup({
      items: [askingItem("review")],
      counts: { blocked: 0, review: 0, asking: 1 },
      onOpenChat: vi.fn(),
    });
    expect(view.container.querySelector('.kanban-chip[data-stage="review"]')).toBeTruthy();
    expect(screen.getByRole("button", { name: t("kanban.needs.open") })).toBeTruthy();
    expect(screen.getByRole("heading", { level: 2 }).textContent).toContain(
      tf("kanban.needs.title_count", { count: 1 }),
    );
    expect(screen.getByRole("heading", { level: 2 }).textContent).toContain(
      "1 waiting in a chat · 0 blocked · 0 to review",
    );
  });

  it("names the asking count in the stopped-aware summary too", () => {
    setup({
      items: [askingItem()],
      counts: { blocked: 0, review: 0, stopped: 1, asking: 1 },
      onOpenChat: vi.fn(),
    });
    expect(screen.getByRole("heading", { level: 2 }).textContent).toContain(
      "1 waiting in a chat · 0 blocked · 1 stopped · 0 to review",
    );
  });

  it("draws no Open chat button without onOpenChat", () => {
    setup({ items: [askingItem()] });
    expect(screen.queryByRole("button", { name: t("kanban.needs.open_chat") })).toBeNull();
  });
});

describe("KanbanNeedsYou stopped items", () => {
  const stoppedItem = (status: "todo" | "working" = "working") =>
    item({ card: card({ status }), stopped: { botName: "Engineer" } });

  it("asks the stopped question naming the Bot, Resume first and marked recommended, then Open card", () => {
    setup({ items: [stoppedItem()] });
    expect(screen.getByText(tf("kanban.needs.stopped_question", { bot: "Engineer" }))).toBeTruthy();
    const resume = screen.getByRole("button", { name: /Resume/ });
    expect(resume.textContent).toContain(t("kanban.needs.recommended"));
    expect(resume.getAttribute("data-recommended")).toBe("true");
    expect(screen.getByRole("button", { name: t("kanban.needs.open") })).toBeTruthy();
  });

  it("labels the chip todo or working for a stopped card, never blocked", () => {
    const working = setup({ items: [stoppedItem("working")] });
    const workingMeta = working.container.querySelector(".kanban-needs-meta") as HTMLElement;
    expect(workingMeta.querySelector('.kanban-chip[data-stage="working"]')).toBeTruthy();
    expect(within(workingMeta).getByText(t("kanban.lane.working"))).toBeTruthy();

    const todo = setup({ items: [stoppedItem("todo")] });
    const todoMeta = todo.container.querySelector(".kanban-needs-meta") as HTMLElement;
    expect(todoMeta.querySelector('.kanban-chip[data-stage="todo"]')).toBeTruthy();
    expect(within(todoMeta).getByText(t("kanban.lane.todo"))).toBeTruthy();
  });

  it("calls onResume, not onAnswer, when Resume is clicked", () => {
    const target = stoppedItem();
    const { onAnswer, onResume } = setup({ items: [target] });
    fireEvent.click(screen.getByRole("button", { name: /Resume/ }));
    expect(onResume).toHaveBeenCalledWith(target);
    expect(onAnswer).not.toHaveBeenCalled();
  });

  it("in write mode also offers Review as is and Cancel card, each saving its own status", () => {
    const target = stoppedItem();
    const { onAnswer } = setup({ items: [target], canWrite: true });
    fireEvent.click(screen.getByRole("button", { name: t("kanban.needs.review_as_is") }));
    expect(onAnswer).toHaveBeenCalledWith(target, { kind: "review" });
    fireEvent.click(screen.getByRole("button", { name: t("kanban.needs.cancel_card") }));
    expect(onAnswer).toHaveBeenCalledWith(target, { kind: "cancel" });
  });

  it("message mode offers Resume (and Open card) only, never Review as is or Cancel card", () => {
    setup({ items: [stoppedItem()], canWrite: false, message: messageView() });
    expect(screen.getByRole("button", { name: /Resume/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: t("kanban.needs.open") })).toBeTruthy();
    expect(screen.queryByRole("button", { name: t("kanban.needs.review_as_is") })).toBeNull();
    expect(screen.queryByRole("button", { name: t("kanban.needs.cancel_card") })).toBeNull();
  });

  it("still offers Resume with no write and no message view (Resume never previews or saves)", () => {
    const target = stoppedItem();
    const { onResume } = setup({ items: [target], canWrite: false });
    fireEvent.click(screen.getByRole("button", { name: /Resume/ }));
    expect(onResume).toHaveBeenCalledWith(target);
  });

  it("disables Resume, Review as is and Cancel card while saving", () => {
    setup({ items: [stoppedItem()], saving: true });
    expect((screen.getByRole("button", { name: /Resume/ }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    expect(
      (
        screen.getByRole("button", {
          name: t("kanban.needs.review_as_is"),
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(
      (
        screen.getByRole("button", {
          name: t("kanban.needs.cancel_card"),
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });
});

describe("KanbanNeedsYou message mode", () => {
  it("shows the message-mode section line, the tiles and the message hint, not no_write", () => {
    const target = item({
      botName: "Engineer",
      read: read({ needs: { question: "Commit it?", options: [option()] } }),
    });
    setup({ items: [target], canWrite: false, message: messageView() });
    expect(screen.getByText(t("kanban.needs.message_mode"))).toBeTruthy();
    expect(screen.queryByText(t("kanban.needs.no_write"))).toBeNull();
    expect(screen.getByRole("button", { name: /A · One/ })).toBeTruthy();
    expect(screen.getByText(tf("kanban.needs.message_hint", { bot: "Engineer" }))).toBeTruthy();
  });

  it("shows no_bot_card and no tile or reply button when the card resolves no Bot", () => {
    const target = item({
      botName: null,
      read: read({ needs: { question: "Commit it?", options: [option()] } }),
    });
    setup({ items: [target], canWrite: false, message: messageView() });
    expect(screen.getByText(t("kanban.needs.no_bot_card"))).toBeTruthy();
    expect(screen.queryByRole("button", { name: /A · One/ })).toBeNull();
    expect(screen.queryByRole("button", { name: t("kanban.needs.reply_open") })).toBeNull();
  });

  it("previews the open draft: label, exact text, focus, no tile; Send and Cancel fire", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
    });
    const onSend = vi.fn();
    const onCancel = vi.fn();
    const target = item({
      botName: "Engineer",
      read: read({ needs: { question: "Q", options: [option()] } }),
    });
    const draftText =
      'Kanban: I answered one of your cards.\n"kanban/a.md"\n"**Owner, 2026-11-19:** A. Ship"';
    setup({
      items: [target],
      canWrite: false,
      message: messageView({
        draft: {
          ref: target.card.ref,
          sha256: target.read?.sha256 ?? "",
          botName: "Engineer",
          text: draftText,
        },
        onSend,
        onCancel,
      }),
    });
    expect(screen.getByText(tf("kanban.needs.preview_label", { bot: "Engineer" }))).toBeTruthy();
    const pre = document.querySelector(".kanban-needs-preview pre") as HTMLElement;
    expect(pre).toBeTruthy();
    expect(pre.textContent).toBe(draftText);
    expect(document.activeElement).toBe(pre);
    expect(screen.queryByRole("button", { name: /A · One/ })).toBeNull();
    act(() => {
      vi.advanceTimersByTime(SEND_ARM_MS);
    });
    fireEvent.click(screen.getByRole("button", { name: t("kanban.needs.preview_send") }));
    expect(onSend).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: t("kanban.needs.cancel") }));
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("keeps the tiles, not the preview, when the open draft names another read sha", () => {
    const target = item({
      botName: "Engineer",
      read: read({ needs: { question: "Q", options: [option()] } }),
    });
    setup({
      items: [target],
      canWrite: false,
      message: messageView({
        draft: {
          ref: target.card.ref,
          sha256: "b".repeat(64),
          botName: "Engineer",
          text: "stale draft",
        },
      }),
    });
    expect(screen.getByRole("button", { name: /A · One/ })).toBeTruthy();
    expect(document.querySelector(".kanban-needs-preview")).toBeNull();
  });

  it("reads Sending… and disables both preview buttons while saving", () => {
    const target = item({ botName: "Engineer", read: read() });
    setup({
      items: [target],
      canWrite: false,
      saving: true,
      message: messageView({
        draft: {
          ref: target.card.ref,
          sha256: target.read?.sha256 ?? "",
          botName: "Engineer",
          text: 'Kanban: hi\n"a"\n"line"',
        },
      }),
    });
    const send = screen.getByRole("button", {
      name: t("kanban.needs.preview_sending"),
    }) as HTMLButtonElement;
    const cancel = screen.getByRole("button", {
      name: t("kanban.needs.cancel"),
    }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    expect(cancel.disabled).toBe(true);
  });

  it("shows the sent line for a matching read sha, and tiles again for a new one", () => {
    const target = item({
      botName: "Engineer",
      read: read({ needs: { question: "Q", options: [option()] } }),
    });
    const sentSame = setup({
      items: [target],
      canWrite: false,
      message: messageView({
        sent: new Map([
          [target.card.ref, { sha256: target.read?.sha256 ?? "", botName: "Engineer" }],
        ]),
      }),
    });
    expect(screen.getByText(tf("kanban.needs.sent", { bot: "Engineer" }))).toBeTruthy();
    expect(screen.queryByRole("button", { name: /A · One/ })).toBeNull();
    sentSame.unmount();

    setup({
      items: [target],
      canWrite: false,
      message: messageView({
        sent: new Map([[target.card.ref, { sha256: "b".repeat(64), botName: "Engineer" }]]),
      }),
    });
    expect(screen.getByRole("button", { name: /A · One/ })).toBeTruthy();
  });

  it("disables Send until SEND_ARM_MS after the preview mounts, then enables it", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
    });
    const target = item({ botName: "Engineer", read: read() });
    setup({
      items: [target],
      canWrite: false,
      message: messageView({
        draft: {
          ref: target.card.ref,
          sha256: target.read?.sha256 ?? "",
          botName: "Engineer",
          text: 'Kanban: hi\n"a"\n"b"',
        },
      }),
    });
    const send = screen.getByRole("button", {
      name: t("kanban.needs.preview_send"),
    }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    act(() => {
      vi.advanceTimersByTime(SEND_ARM_MS);
    });
    expect(send.disabled).toBe(false);
  });

  it("calls no onSend for a click before arming, ignores only the second click of a double click once armed", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
    });
    const onSend = vi.fn();
    const target = item({ botName: "Engineer", read: read() });
    setup({
      items: [target],
      canWrite: false,
      message: messageView({
        draft: {
          ref: target.card.ref,
          sha256: target.read?.sha256 ?? "",
          botName: "Engineer",
          text: 'Kanban: hi\n"a"\n"b"',
        },
        onSend,
      }),
    });
    const send = screen.getByRole("button", {
      name: t("kanban.needs.preview_send"),
    });
    fireEvent.click(send);
    expect(onSend).not.toHaveBeenCalled();
    act(() => {
      vi.advanceTimersByTime(SEND_ARM_MS);
    });
    fireEvent.click(send, { detail: 2 });
    expect(onSend).not.toHaveBeenCalled();
    fireEvent.click(send, { detail: 1 });
    expect(onSend).toHaveBeenCalledTimes(1);
  });

  it("re-arms Send when a new draft replaces the open one", () => {
    vi.useFakeTimers({
      toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"],
    });
    const target = item({ botName: "Engineer", read: read() });
    const view = setup({
      items: [target],
      canWrite: false,
      message: messageView({
        draft: {
          ref: target.card.ref,
          sha256: target.read?.sha256 ?? "",
          botName: "Engineer",
          text: 'Kanban: hi\n"a"\n"b"',
        },
      }),
    });
    act(() => {
      vi.advanceTimersByTime(SEND_ARM_MS);
    });
    expect(
      (
        screen.getByRole("button", {
          name: t("kanban.needs.preview_send"),
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(false);
    view.rerender(
      <KanbanNeedsYou
        {...view.props}
        message={messageView({
          draft: {
            ref: target.card.ref,
            sha256: target.read?.sha256 ?? "",
            botName: "Engineer",
            text: 'Kanban: hi\n"a"\n"c"',
          },
        })}
      />,
    );
    expect(
      (
        screen.getByRole("button", {
          name: t("kanban.needs.preview_send"),
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
  });

  it("names the preview label and the sent line from the draft's/sent entry's own Bot, not the item's current one", () => {
    const target = item({
      botName: "Live Bot",
      read: read({ needs: { question: "Q", options: [option()] } }),
    });
    const previewing = setup({
      items: [target],
      canWrite: false,
      message: messageView({
        draft: {
          ref: target.card.ref,
          sha256: target.read?.sha256 ?? "",
          botName: "Draft Bot",
          text: 'Kanban: hi\n"a"\n"b"',
        },
      }),
    });
    expect(screen.getByText(tf("kanban.needs.preview_label", { bot: "Draft Bot" }))).toBeTruthy();
    expect(screen.queryByText(tf("kanban.needs.preview_label", { bot: "Live Bot" }))).toBeNull();
    previewing.unmount();

    setup({
      items: [target],
      canWrite: false,
      message: messageView({
        sent: new Map([
          [target.card.ref, { sha256: target.read?.sha256 ?? "", botName: "Sent Bot" }],
        ]),
      }),
    });
    expect(screen.getByText(tf("kanban.needs.sent", { bot: "Sent Bot" }))).toBeTruthy();
    expect(screen.queryByText(tf("kanban.needs.sent", { bot: "Live Bot" }))).toBeNull();
  });

  it("shows the message_busy, message_failed and message_refused notice text", () => {
    const BOT = bot("Engineer");
    const busy = setup({
      notice: { kind: "message_busy", title: "A card", bot: BOT },
    });
    expect(screen.getByRole("status").textContent).toBe(
      tf("kanban.notice.message_busy", { bot: "Engineer" }),
    );
    busy.unmount();

    const failed = setup({
      notice: { kind: "message_failed", title: "A card", bot: BOT },
    });
    expect(screen.getByRole("status").textContent).toBe(
      tf("kanban.notice.message_failed", { bot: "Engineer" }),
    );
    failed.unmount();

    setup({ notice: { kind: "message_refused", title: "A card" } });
    expect(screen.getByRole("status").textContent).toBe(
      tf("kanban.notice.message_refused", {
        title: "A card",
        cap: CARD_TEXT_CAP,
      }),
    );
  });

  it("shows the message_changed and message_unread notice text", () => {
    const changed = setup({
      notice: { kind: "message_changed", title: "A card" },
    });
    expect(screen.getByRole("status").textContent).toBe(
      tf("kanban.notice.message_changed", { title: "A card" }),
    );
    changed.unmount();

    setup({ notice: { kind: "message_unread", title: "A card" } });
    expect(screen.getByRole("status").textContent).toBe(
      "Couldn't read A card again, so your answer wasn't sent. Kanban is reading it again.",
    );
  });

  it("shows the message_thread and message_full notice text", () => {
    const BOT = bot("Engineer");
    const thread = setup({
      notice: { kind: "message_thread", title: "A card", bot: BOT },
    });
    expect(screen.getByRole("status").textContent).toBe(
      tf("kanban.notice.message_thread", { bot: "Engineer" }),
    );
    thread.unmount();

    setup({ notice: { kind: "message_full", title: "A card", bot: BOT } });
    expect(screen.getByRole("status").textContent).toBe(
      tf("kanban.notice.message_full", { bot: "Engineer" }),
    );
  });
});

describe("KanbanNeedsYou embedded", () => {
  const decide = () =>
    item({
      read: read({
        needs: {
          question: "Which way?",
          options: [option(), option({ letter: "B", label: "Two" })],
        },
      }),
    });

  it("draws no section, heading, counts or no-write line, only the wrapper and its items", () => {
    const { container } = setup({
      embedded: true,
      items: [decide()],
      counts: { blocked: 1, review: 0 },
      canWrite: false,
    });
    expect(container.querySelector(".kanban-needs")).toBeNull();
    expect(screen.queryByRole("heading", { level: 2 })).toBeNull();
    expect(container.querySelector(".kanban-needs-summary")).toBeNull();
    expect(container.querySelector(".kanban-needs-no-write")).toBeNull();
    const wrapper = container.querySelector("div.kanban-needs-embedded") as HTMLElement;
    expect(wrapper.querySelectorAll("article.kanban-needs-item")).toHaveLength(1);
  });

  it("still renders the options and the answer controls for a writable card", () => {
    const target = decide();
    const { container, onAnswer } = setup({ embedded: true, items: [target] });
    expect(container.querySelector(".kanban-needs-embedded .kanban-needs-options")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /B · Two/ }));
    expect(onAnswer).toHaveBeenCalledWith(target, {
      kind: "decide",
      option: option({ letter: "B", label: "Two" }),
    });
    expect(screen.getByRole("button", { name: t("kanban.needs.reply_open") })).toBeTruthy();
  });

  it("holds the notice and its Undo inside the wrapper", () => {
    const { container } = setup({
      embedded: true,
      items: [item()],
      notice: { kind: "saved", title: "A card", undo: true },
    });
    const wrapper = container.querySelector(".kanban-needs-embedded") as HTMLElement;
    expect(within(wrapper).getByRole("status")).toBeTruthy();
    expect(within(wrapper).getByRole("button", { name: t("kanban.notice.undo") })).toBeTruthy();
  });

  it("with no write, a stopped item keeps Resume and offers neither Review as is nor Cancel card", () => {
    setup({
      embedded: true,
      canWrite: false,
      items: [
        item({
          card: card({ status: "working" }),
          stopped: { botName: "Engineer" },
        }),
      ],
    });
    expect(screen.getByRole("button", { name: /Resume/ })).toBeTruthy();
    expect(screen.queryByRole("button", { name: t("kanban.needs.review_as_is") })).toBeNull();
    expect(screen.queryByRole("button", { name: t("kanban.needs.cancel_card") })).toBeNull();
  });

  it("with write, a stopped item keeps Resume", () => {
    setup({
      embedded: true,
      items: [
        item({
          card: card({ status: "working" }),
          stopped: { botName: "Engineer" },
        }),
      ],
    });
    expect(screen.getByRole("button", { name: /Resume/ })).toBeTruthy();
  });

  it("renders nothing with no items and no notice", () => {
    const { container } = setup({ embedded: true });
    expect(container.firstChild).toBeNull();
  });

  it("without embedded the section, heading and no-write line stay", () => {
    const { container } = setup({ items: [item()], canWrite: false });
    expect(container.querySelector("section.kanban-needs")).toBeTruthy();
    expect(container.querySelector(".kanban-needs-embedded")).toBeNull();
    expect(screen.getByRole("heading", { level: 2 })).toBeTruthy();
  });
});

describe("a waiting publish (D-7)", () => {
  const props = (items: NeedsYouItem[]): KanbanNeedsYouProps => ({
    workspaceId: "w1",
    items,
    counts: null,
    reading: false,
    canWrite: true,
    saving: false,
    lockedRef: null,
    notice: null,
    onAnswer: vi.fn(),
    onUndo: vi.fn(),
    onOpenNote: vi.fn(),
    onResume: vi.fn(),
  });

  it("is said on the item that has one, and only there", () => {
    render(
      <KanbanNeedsYou
        {...props([
          item({
            card: card({ ref: "kanban/a.md", title: "One", status: "review" }),
            publishWaiting: true,
          }),
          item({
            card: card({ ref: "kanban/b.md", title: "Two", status: "review" }),
          }),
        ])}
      />,
    );
    const first = screen.getByRole("heading", { name: "One" }).closest("article") as HTMLElement;
    const second = screen.getByRole("heading", { name: "Two" }).closest("article") as HTMLElement;
    expect(within(first).getByText(t("kanban.card.publish_waiting"))).toBeTruthy();
    expect(within(second).queryByText(t("kanban.card.publish_waiting"))).toBeNull();
  });
});

describe("an item's extra slot", () => {
  it("draws right after the title and changes nothing else", () => {
    const base = setup({ items: [item({ read: read({ what: "Why" }) })] });
    const stripIds = (html: string) => html.replace(/_r_\w+_/g, "ID");
    const before = stripIds(base.container.innerHTML);
    const h3 = base.container.querySelector("h3");
    expect(h3?.nextElementSibling?.tagName).toBe("P");
    cleanup();
    const withExtra = setup({
      items: [item({ read: read({ what: "Why" }), extra: <i data-extra="1">x</i> })],
    });
    const h3b = withExtra.container.querySelector("h3");
    expect(h3b?.nextElementSibling?.getAttribute("data-extra")).toBe("1");
    expect(stripIds(withExtra.container.innerHTML)).toBe(
      before.replace("</h3>", '</h3><i data-extra="1">x</i>'),
    );
  });

  it("renders a string extra as text", () => {
    const { container } = setup({ items: [item({ extra: "<b>no</b>" })] });
    expect(container.querySelector("article b")).toBeNull();
    expect(container.querySelector("h3")?.nextSibling?.textContent).toBe("<b>no</b>");
  });
});

describe("a typed answer", () => {
  const replyBox = () =>
    screen.queryByLabelText(t("kanban.needs.reply_label")) as HTMLTextAreaElement | null;
  const noteBox = () =>
    screen.queryByLabelText(t("kanban.needs.send_back_label")) as HTMLTextAreaElement | null;
  const review = () => item({ card: card({ status: "review" }) });
  const type = (box: HTMLTextAreaElement | null, value: string) =>
    fireEvent.change(box as HTMLTextAreaElement, { target: { value } });

  it("comes back after the item left the page, in the same vault only", () => {
    const first = setup({ items: [item()] });
    type(replyBox(), "a long answer");
    first.unmount();

    const other = setup({ items: [item()], workspaceId: "w2" });
    expect(replyBox()?.value).toBe("");
    other.unmount();

    setup({ items: [item()] });
    expect(replyBox()?.value).toBe("a long answer");
  });

  it("brings an opened send-back note back open, without taking the focus", () => {
    const first = setup({ items: [review()] });
    fireEvent.click(screen.getByRole("button", { name: t("kanban.needs.send_back_open") }));
    expect(document.activeElement).toBe(noteBox());
    type(noteBox(), "please add the test output");
    expect(hasAnyUnsavedWork()).toBe(true);
    first.rerender(<KanbanNeedsYou {...first.props} items={[]} />);
    // No box is left to send or cancel it in, so closing the window asks nothing.
    expect(hasAnyUnsavedWork()).toBe(false);
    first.rerender(<KanbanNeedsYou {...first.props} />);

    expect(noteBox()?.value).toBe("please add the test output");
    expect(document.activeElement).not.toBe(noteBox());
    expect(hasAnyUnsavedWork()).toBe(true);
  });

  it("is not offered as the answer to another question", () => {
    const asks = (question: string) => item({ read: read({ needs: { question, options: [] } }) });
    const view = setup({ items: [asks("Which one?")] });
    type(replyBox(), "the first");
    view.rerender(<KanbanNeedsYou {...view.props} items={[asks("When?")]} />);
    expect(replyBox()?.value).toBe("");
    expect(hasAnyUnsavedWork()).toBe(false);
  });

  it("still counts while the cards are read, and beside Bot Home's shorter list", () => {
    const view = setup({ items: [item()] });
    type(replyBox(), "a long answer");
    view.rerender(<KanbanNeedsYou {...view.props} items={[item({ read: null })]} reading />);
    expect(hasAnyUnsavedWork()).toBe(true);
    view.unmount();
    setup({ items: [], notice: { kind: "undone", title: "Another card" }, embedded: true });
    expect(hasAnyUnsavedWork()).toBe(true);
  });

  it("holds nothing back while its card waits for the first Start, which shows no box", () => {
    const view = setup({ items: [item()] });
    type(replyBox(), "a long answer");
    expect(hasAnyUnsavedWork()).toBe(true);
    const start = <button type="button">Start</button>;
    view.rerender(<KanbanNeedsYou {...view.props} items={[item({ start })]} />);
    expect(replyBox()).toBeNull();
    expect(hasAnyUnsavedWork()).toBe(false);
  });

  it("makes closing the window ask until Cancel drops it, and never asks for a view change", () => {
    setup({ items: [review()] });
    fireEvent.click(screen.getByRole("button", { name: t("kanban.needs.send_back_open") }));
    expect(hasAnyUnsavedWork()).toBe(false);
    type(noteBox(), "redo it");
    expect(hasAnyUnsavedWork()).toBe(true);
    expect(hasUnsavedWork()).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: t("kanban.needs.cancel") }));
    expect(hasAnyUnsavedWork()).toBe(false);
    expect(noteBox()).toBeNull();
  });

  it("is dropped once it was sent in message mode", () => {
    const view = setup({
      items: [item({ botName: "Chief" })],
      canWrite: false,
      message: messageView(),
    });
    type(replyBox(), "yes");
    const sent = messageView({
      sent: new Map([["kanban/a.md", { sha256: "a".repeat(64), botName: "Chief" }]]),
    });
    view.rerender(<KanbanNeedsYou {...view.props} message={sent} />);
    expect(hasAnyUnsavedWork()).toBe(false);
  });
});
