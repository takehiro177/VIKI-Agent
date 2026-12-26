/** decisionQueue: the page's rows from the live list, the launcher's items without repeats, and
 * which entry an answer opens. */
import { describe, expect, it, vi } from "vitest";
import type { ItemView } from "../clients/decisionLoop/types";
import { type Covered, lastMessage, nextShown, queueIdeas, queueRows } from "./decisionQueue";
import type { LiveNowRow } from "./liveNow";
import { type Block, type Card, emptyView, type SessionView, type Turn } from "./view";

const A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const AT = "2026-12-25T09:00:00.000Z";

const live = (over: Partial<LiveNowRow>): LiveNowRow => ({
  key: `session:${A}`,
  sessionId: A,
  kind: "chat",
  state: "needs",
  title: "Move the portal",
  caption: "portal",
  line: "Which region?",
  since: AT,
  selected: false,
  onOpen: vi.fn(),
  ...over,
});

/** A row that is not a chat. */
const place = (kind: LiveNowRow["kind"], id: string): LiveNowRow => {
  const { sessionId: _chat, ...row } = live({ key: `${kind}:${id}`, kind });
  return row;
};

const request = (request_id: string) => ({ runtime_id: "r", request_id, turn_id: "t" });
const question = (id: string): Card => ({
  kind: "question",
  data: { tool_use_id: `tool-${id}`, questions: [] },
  nativeRequest: request(id),
});
const permission = (id: string, kind: "tool" | "plan"): Card => ({
  kind: "permission",
  data: {
    tool_use_id: `tool-${id}`,
    kind,
    tool: "Bash",
    summary: "",
    question: "",
    reason: "",
    agent: "",
    plan: "",
  },
  nativeRequest: request(id),
});

const view = (over: Partial<SessionView>): SessionView => ({ ...emptyView(A), ...over });
const turn = (...blocks: Block[]): Turn => ({
  id: "t1",
  user: { text: "go", command: "", at: AT },
  blocks,
  status: "success",
  usage: null,
  durationMs: 0,
  history: false,
});
const text = (value: string, done = true): Block => ({
  kind: "text",
  id: value,
  text: value,
  done,
});

describe("queueRows", () => {
  it.each([
    ["question", [question("q1")]],
    ["plan", [permission("p1", "plan")]],
    ["permission", [permission("p2", "tool"), question("q2")]],
  ] as const)(
    "answers a chat's %s on the page, with every open request of the chat",
    (kind, cards) => {
      const [row] = queueRows([live({})], { [A]: view({ cards: [...cards] }) });
      expect(row).toMatchObject({
        key: `session:${A}`,
        kind,
        title: "Move the portal",
        caption: "portal",
        line: "Which region?",
        since: AT,
        asks: { sessionId: A, requests: cards.map((card) => card.nativeRequest?.request_id) },
      });
    },
  );

  it("leaves everything else to its own place, in the live list's order", () => {
    const opened = vi.fn();
    const rows = queueRows(
      [
        { ...place("card", "a"), onOpen: opened },
        live({ state: "failed", kind: "bot" }),
        place("thread", "t"),
        { ...place("terminal", "x"), state: "failed" },
        place("proposal", "p"),
        {
          key: "routine:r",
          kind: "routine",
          state: "needs",
          title: "Morning brief",
          caption: "",
          line: "",
          selected: false,
          onOpen: vi.fn(),
        },
      ],
      // A chat that stopped can still hold a card; it is not answerable, so it is not offered.
      { [A]: view({ cards: [question("q1")] }) },
    );
    expect(rows.map((row) => row.kind)).toEqual([
      "card",
      "stopped",
      "thread",
      "terminal",
      "proposal",
      "routine",
    ]);
    expect(rows.every((row) => row.asks === undefined)).toBe(true);
    // A row with nothing to say shows its name, and one with no time has none.
    expect(rows[5]).toMatchObject({ line: "Morning brief" });
    expect(rows[5]).not.toHaveProperty("since");
    rows[0]?.onOpen();
    expect(opened).toHaveBeenCalledOnce();
  });
});

describe("queueIdeas", () => {
  const item = (candidate: ItemView["candidate"], over: Partial<ItemView> = {}): ItemView => ({
    item_key: `${candidate}-${over.what ?? ""}`,
    episode_id: "e",
    candidate,
    kind: "suggest",
    level: "list",
    what: "",
    why: "",
    evidence: [],
    actions: [],
    created_at: AT,
    mission_id: null,
    ...over,
  });
  const chat = (session_id: string) => ({
    actions: [{ type: "open_chat" as const, label: "Open chat", primary: true, session_id }],
  });
  const note = (ref: string) => ({ evidence: [{ label: "Card", workspace_id: "w", ref }] });
  const nothing: Covered = { chats: new Set(), cards: new Set(), approvals: false };

  it("drops an item that only repeats a row above, and keeps one about something else", () => {
    const items = [
      item("approvals"),
      item("chat_waiting", chat(A)),
      item("chat_waiting", { ...chat(B), what: "other" }),
      item("seat_waiting", chat(A)),
      item("card_needs_you", note("kanban/a.md")),
      item("card_needs_you", { ...note("kanban/b.md"), what: "other" }),
      // Another fact about a chat that also waits: its context is nearly full.
      item("context_handoff", chat(A)),
      item("tasks_due"),
    ];
    const covered: Covered = {
      chats: new Set([A]),
      cards: new Set(["kanban/a.md"]),
      approvals: true,
    };
    expect(queueIdeas(items, covered).map((row) => row.item_key)).toEqual([
      "chat_waiting-other",
      "card_needs_you-other",
      "context_handoff-",
      "tasks_due-",
    ]);
    expect(queueIdeas(items, nothing)).toEqual(items);
  });
});

describe("nextShown", () => {
  it.each([
    ["the first entry at the start", ["a", "b"], null, { key: "a", at: 0 }],
    ["the same entry after another left", ["b", "c"], { key: "c", at: 2 }, { key: "c", at: 1 }],
    ["the one that took its place", ["a", "c"], { key: "b", at: 1 }, { key: "c", at: 1 }],
    ["the last one when the last left", ["a", "b"], { key: "c", at: 2 }, { key: "b", at: 1 }],
    ["nothing for an empty list", [], { key: "a", at: 0 }, null],
  ] as const)("shows %s", (_name, keys, last, shown) => {
    expect(nextShown(keys, last)).toEqual(shown);
  });
});

describe("lastMessage", () => {
  it("is the newest finished reply, whole, even from an earlier turn", () => {
    const long = `# Done\n\n${"line\n".repeat(40)}`;
    expect(
      lastMessage(view({ turns: [turn(text("old")), turn(text(long), text("…", false))] })),
    ).toBe(long);
    expect(lastMessage(view({ turns: [turn(text("old")), turn(text("  "))] }))).toBe("old");
    expect(lastMessage(view({ turns: [turn()] }))).toBe("");
  });
});
