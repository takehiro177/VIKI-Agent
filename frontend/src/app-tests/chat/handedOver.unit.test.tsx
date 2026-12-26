/**
 * App-level wiring of handed-over chats: they stand under the chat that asked in Live now and in
 * the dated list, the asking chat stays under Working while their work goes on, one name follows
 * them everywhere, and the right side opens and stops them as their cards do.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App, type AppProps } from "../../App";
import {
  type FakeSocket,
  fakeRest,
  fakeViki,
  GENERATION,
  sessionRow,
} from "../../accept/m3b/fakes";
import type {
  HandoverEntry,
  HandoverServerState,
  HandoversApi,
} from "../../clients/conversations/handoversApi";
import type {
  SessionMetadata,
  SessionMetadataApi,
} from "../../clients/conversations/sessionMetadataApi";
import type { SessionRow } from "../../protocol";
import { fakeDurable } from "../../testDurable";

beforeEach(() => window.sessionStorage.clear());
afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

const id = (letter: string) =>
  `${letter.repeat(8)}-${letter.repeat(4)}-4${letter.repeat(3)}-8${letter.repeat(3)}-${letter.repeat(12)}`;
const ASKER = id("a");
const OTHER = id("b");
const [ONE, TWO, THREE] = [id("1"), id("2"), id("3")];
const NAME: Record<string, string> = {
  [ASKER]: "Fix the settings page",
  [OTHER]: "Plan the trip",
  [ONE]: "Add settings tests",
  [TWO]: "Write the help page",
  [THREE]: "Check the colours",
};
/** Long before any test runs. */
const PAST = "2025-01-01T10:00:00.000Z";

const listed = (session_id: string, over: Partial<SessionRow> = {}): SessionRow =>
  sessionRow({ session_id, title: NAME[session_id] ?? "", modified: PAST, ...over });
/** A chat that `asker` handed its work, as the server lists it. */
const handed = (session_id: string, asker = ASKER, over: Partial<SessionRow> = {}): SessionRow =>
  listed(session_id, { provider: "codex", asked_by: asker, ...over });

const settled = () =>
  act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });

/** What the server's record holds, by asking chat. */
let record: Map<string, HandoverEntry[]>;
beforeEach(() => {
  record = new Map();
});

function mount(sessions: SessionRow[], over: Partial<AppProps> = {}) {
  const { viki, socket } = fakeViki();
  const handoversApi: HandoversApi = {
    list: async (asked) => ({ entries: record.get(asked) ?? [], askedBy: null }),
    stop: async () => {
      throw new Error("not asked for here");
    },
    give: async () => {},
  };
  const view = render(
    <App
      viki={viki}
      rest={fakeRest({ sessions })}
      durable={fakeDurable()}
      handoversApi={handoversApi}
      {...over}
    />,
  );
  act(() => socket.open());
  return { ...view, socket };
}

/** The app's own record of the chats: what the user pinned, archived or named. */
const organized = (...rows: Partial<SessionMetadata>[]): Partial<AppProps> => ({
  organization: {
    list: async () =>
      rows.map((row) => ({
        session_id: "",
        revision: 1,
        title: "",
        pinned: false,
        archived: false,
        ...row,
      })),
    patch: vi.fn(),
    remove: async () => true,
  } satisfies SessionMetadataApi,
});

/** One chat's events, in order. */
function chat(socket: FakeSocket, session_id: string) {
  let seq = 0;
  const say = (type: string, data: unknown) =>
    act(() => {
      seq += 1;
      socket.receive({
        v: 2,
        generation: GENERATION,
        request_id: "",
        type,
        session_id,
        seq,
        data,
        native_request: { runtime_id: "r", request_id: "q", turn_id: "t" },
      } as Parameters<FakeSocket["receive"]>[0]);
    });
  return {
    say,
    start: () =>
      say("session.started", {
        model: "sonnet",
        mode: "auto",
        effort: "low",
        commands: [],
        agents: [],
        models: [{ value: "sonnet", label: "Sonnet", description: "" }],
        cli_version: "2.1.259",
        resumed: false,
      }),
    write: (text: string, more: object = {}) =>
      say("user.message", { text, command: "", at: PAST, ...more }),
    text: (text: string) => say("text.done", { block_id: `t${seq}`, text }),
    end: () =>
      say("turn.done", {
        status: "success",
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_read_tokens: 0,
          cache_creation_tokens: 0,
        },
        context_percent: null,
        duration_ms: 1000,
      }),
    ask: () =>
      say("permission.requested", {
        tool_use_id: "tu-1",
        kind: "tool",
        tool: "Write",
        summary: "tests/settings.test.ts",
        question: "",
        reason: "",
        agent: "",
        plan: "",
      }),
    answered: () => say("request.answered", { tool_use_id: "tu-1" }),
    /** This chat hands `child` its work, and the server has the new chat. */
    handOver: (child: string) => {
      const call = `call-${child.slice(0, 1)}`;
      const title = NAME[child];
      say("tool.started", {
        block_id: call,
        tool: "mcp__viki__hand_over",
        row: { head: "viki·hand_over", rest: "", tail: "" },
        parent_id: "",
        handover: { tool: "hand_over", agent: "codex", title, model: "", follow_up_to: "" },
      });
      enter(session_id, child, "working");
      say("tool.done", {
        block_id: call,
        is_error: false,
        summary: "",
        preview: "",
        tail: "",
        handover: { handover: `h${child.slice(0, 1)}`, chat: child, states: [], refused: "" },
      });
    },
  };
}
/** Puts one handover in the record, or moves it on. */
function enter(asker: string, child: string, state: HandoverServerState): void {
  const entry: HandoverEntry = {
    handover: `h${child.slice(0, 1)}`,
    callId: `call-${child.slice(0, 1)}`,
    sessionId: child,
    agent: "codex",
    state,
    askedAt: PAST,
    doneAt: state === "working" ? null : new Date(Date.parse(PAST) + 60_000).toISOString(),
    givenAt: null,
    resetsAt: null,
    held: false,
  };
  record.set(asker, [
    ...(record.get(asker) ?? []).filter((item) => item.sessionId !== child),
    entry,
  ]);
}

function report(socket: FakeSocket, live: string[]): void {
  for (const seq of [1, 2])
    act(() =>
      socket.receive({
        v: 2,
        generation: GENERATION,
        request_id: "",
        type: "vault.sessions",
        session_id: "",
        seq,
        data: { others: [], live },
      }),
    );
}

const rail = () => screen.getByRole("navigation", { name: "Navigation and sessions" });
const liveRow = (chatId: string) =>
  document.querySelector<HTMLElement>(`[data-live-key="session:${chatId}"]`);
const nameOf = (el: Element) =>
  (el as HTMLElement).querySelector(".live-now-title, .t")?.textContent ?? el.textContent ?? "";
/** Everything a list shows, top to bottom; what stands one step in starts with a tab. */
function shown(list: ".live-now" | ".rail-sessions"): string[] {
  const parts = ".live-now-head, .lbl, .live-now-row, .sess, .handed-over-line";
  return [...rail().querySelectorAll(`${list} :is(${parts})`)].map((el) => {
    const mark = el.closest(".handed-over") ? "\t" : "";
    return mark + (el.matches(".live-now-head, .lbl") ? `[${el.textContent}]` : nameOf(el));
  });
}
const blockLine = () => within(rail()).getByRole("button", { name: /handed over by/ });
const press = (el: Element | null | undefined) => {
  if (!el) throw new Error("nothing to press");
  return act(async () => {
    fireEvent.click(el);
  });
};
const openRow = (chatId: string) =>
  press(
    liveRow(chatId)?.querySelector(".live-now-open") ??
      rail().querySelector(`.sess[data-session-id="${chatId}"]`),
  );

test("before any chat is read, the list alone puts each handed-over chat under the chat that asked", async () => {
  mount([
    listed(ASKER),
    listed(OTHER, { modified: "2025-01-01T09:00:00.000Z" }),
    handed(ONE, ASKER, { modified: "2025-01-01T10:01:00.000Z" }),
    handed(TWO, ASKER, { modified: "2025-01-01T10:03:00.000Z" }),
    handed(THREE, OTHER, { modified: "2025-01-01T10:02:00.000Z" }),
  ]);
  await settled();
  const closed = [
    "[Earlier]",
    "Fix the settings page",
    "\t2 handed over by Fix the settings page to Codex",
    "Plan the trip",
    // One needs no line: it is always in sight.
    "\tCheck the colours",
  ];
  expect(shown(".rail-sessions")).toEqual(closed);
  expect(liveRow(THREE)?.querySelector('img[src="/logos/agents/codex.svg"]')).not.toBeNull();

  await press(blockLine());
  expect(shown(".rail-sessions")).toEqual([
    ...closed.slice(0, 3),
    "\tWrite the help page",
    "\tAdd settings tests",
    ...closed.slice(3),
  ]);
  await press(blockLine());
  expect(shown(".rail-sessions")).toEqual(closed);
});

test("the asking chat stays under Working with the work under it until it ends, then says its own words", async () => {
  const { socket } = mount([listed(ASKER), listed(OTHER), handed(ONE)]);
  await settled();
  report(socket, [ASKER, ONE]);
  const asker = chat(socket, ASKER);
  const child = chat(socket, ONE);
  const line = () => liveRow(ASKER)?.querySelector(".live-now-open")?.getAttribute("title");
  asker.start();
  asker.write("Fix the settings page");
  asker.handOver(ONE);
  child.start();
  child.write("Write the tests", { from_agent: { provider: "claude", chat: ASKER } });
  await settled();
  const working = ["[Working 1]", "Fix the settings page", "\tAdd settings tests"];
  expect(shown(".live-now")).toEqual(working);
  expect(shown(".rail-sessions")).toEqual(["[Earlier]", "Plan the trip"]);
  expect(liveRow(ONE)?.querySelector(".state-mark")?.textContent).toBe("Working");

  // Its own reply ends; the work goes on.
  asker.text("I asked Codex.");
  asker.end();
  await settled();
  expect(shown(".live-now")).toEqual(working);
  expect(line()).toBe("Codex works on Add settings tests");

  // The work needs the user: one row of its own, which says whose work it is.
  child.ask();
  await settled();
  expect(shown(".live-now")).toEqual([
    "[Needs you 1]",
    "Add settings tests",
    "[Working 1]",
    "Fix the settings page",
  ]);
  expect(liveRow(ONE)?.querySelector(".live-now-caption")?.textContent).toBe(
    "for Fix the settings page",
  );
  expect(line()).toBe("Codex needs you");
  child.answered();
  await settled();
  expect(shown(".live-now")).toEqual(working);
  expect(line()).toBe("Codex works on Add settings tests");

  child.text("The tests pass.");
  enter(ASKER, ONE, "finished");
  child.end();
  await settled();
  expect(shown(".live-now")).toEqual([
    "[Finished 1]",
    "Fix the settings page",
    "\tAdd settings tests",
  ]);
  expect(line()).toBe("I asked Codex.");
  expect(liveRow(ONE)?.querySelector(".state-mark")?.textContent).toBe("Finished");
});

test("two chats at work keep their places while the work of one starts, asks, goes on and ends", async () => {
  const { socket } = mount([listed(ASKER), listed(OTHER), handed(ONE), handed(THREE, OTHER)]);
  await settled();
  report(socket, [ASKER, OTHER, ONE, THREE]);
  const [asker, other, one, three] = [ASKER, OTHER, ONE, THREE].map((item) => chat(socket, item));
  if (!asker || !other || !one || !three) throw new Error("no chats");
  for (const [who, text] of [
    [asker, "Fix the settings page"],
    [other, "Plan the trip"],
  ] as const) {
    who.start();
    who.write(text);
  }
  const askers = () =>
    [...rail().querySelectorAll('[data-group="working"] > .live-now-row')].map(nameOf);
  const places = askers();
  expect(places).toHaveLength(2);

  const seen: string[][] = [];
  const step = async (run: () => void) => {
    run();
    await settled();
    seen.push(askers());
  };
  await step(() => other.handOver(THREE));
  await step(() => asker.handOver(ONE));
  await step(() => {
    one.start();
    one.write("Write the tests");
    three.start();
    three.write("Check them");
  });
  await step(() => asker.end());
  await step(() => one.ask());
  await step(() => one.answered());
  await step(() => {
    enter(OTHER, THREE, "finished");
    three.end();
  });
  expect(seen).toEqual(seen.map(() => places));
});

test("a handed-over chat on screen opens its block, and the block is as it was when it leaves", async () => {
  mount([listed(ASKER), listed(OTHER), handed(ONE), handed(TWO)], organized());
  await settled();
  const closed = [
    "[Earlier]",
    "Fix the settings page",
    "\t2 handed over by Fix the settings page to Codex",
    "Plan the trip",
  ];
  const open = [...closed.slice(0, 3), "\tAdd settings tests", "\tWrite the help page", closed[3]];
  await press(blockLine());
  await openRow(ONE);
  expect(document.querySelector(".conversation-title")?.textContent).toBe("Add settings tests");
  expect(liveRow(ONE)?.dataset.selected).toBe("true");
  // Another chat on screen: the block stays as the user left it, open.
  await openRow(OTHER);
  expect(shown(".rail-sessions")).toEqual(open);
  await press(blockLine());
  expect(shown(".rail-sessions")).toEqual(closed);

  await press(document.getElementById(`session-tab-${ONE}`));
  expect(shown(".rail-sessions")).toEqual(open);
  expect(blockLine().getAttribute("aria-expanded")).toBe("true");
  await press(document.getElementById(`session-tab-${OTHER}`));
  expect(shown(".rail-sessions")).toEqual(closed);
});

test("one the user pinned stands in Pinned, one whose asking chat is gone alone, and one goes with it into the archive", async () => {
  mount(
    [
      listed(ASKER),
      listed(OTHER),
      handed(ONE),
      handed(TWO, OTHER),
      handed(THREE, id("f"), { modified: "2025-01-01T09:00:00.000Z" }),
    ],
    organized({ session_id: ONE, pinned: true }, { session_id: OTHER, archived: true }),
  );
  await settled();
  expect(shown(".rail-sessions")).toEqual([
    "[Pinned]",
    "Add settings tests",
    "[Earlier]",
    "Fix the settings page",
    "Check the colours",
  ]);
  // The archive has the chat that asked, so the work stands with it there and only there.
  await press(within(rail()).getByRole("button", { name: "Archived (1)" }));
  expect(shown(".rail-sessions")).toEqual(["[Earlier]", "Plan the trip", "\tWrite the help page"]);
});

test("a row in the block has the chat's own menu", async () => {
  mount([listed(ASKER), handed(ONE)], organized());
  await settled();
  const trigger = liveRow(ONE)?.querySelector<HTMLElement>(".sess-menu");
  trigger?.focus();
  fireEvent.keyDown(trigger as HTMLElement, { key: "ArrowDown" });
  expect((await screen.findAllByRole("menuitem")).map((item) => item.textContent)).toEqual(
    expect.arrayContaining(["Rename…", "Pin", "Mark as unread", "Archive"]),
  );
});

test("Ctrl+K, the tabs and their list call it by the one name, and say which chat asked", async () => {
  const MINE = "Settings: the tests";
  const snippet = "the settings tests";
  const sessions = [listed(ASKER), listed(OTHER), handed(ONE), handed(TWO, OTHER)];
  const hits = [ONE, OTHER].map((session_id) => ({
    session_id,
    title: "Write tests for the…",
    role: "user" as const,
    snippet,
    at: "",
  }));
  mount(sessions, {
    ...organized({ session_id: ONE, title: MINE }),
    rest: fakeRest({ sessions, hits }),
  });
  await settled();
  for (const chatId of [ASKER, OTHER, ONE, TWO]) await openRow(chatId);
  expect(nameOf(liveRow(ONE) as HTMLElement)).toBe(MINE);
  expect(document.getElementById(`session-tab-${ONE}`)?.textContent).toContain(MINE);

  await press(screen.getByRole("button", { name: "All 4 tabs" }));
  expect(
    screen
      .getAllByRole("menuitem")
      .flatMap((item) =>
        item.querySelector(".tab-list-title")
          ? [
              [".tab-list-title", ".tab-list-for"].map(
                (part) => item.querySelector(part)?.textContent,
              ),
            ]
          : [],
      ),
  ).toEqual([
    ["Fix the settings page", undefined],
    ["Plan the trip", undefined],
    [MINE, "for Fix the settings page"],
    ["Write the help page", "for Plan the trip"],
  ]);
  fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });

  fireEvent.keyDown(window, { key: "k", ctrlKey: true });
  const box = await screen.findByPlaceholderText("Search sessions");
  const found = async (query: string) => {
    fireEvent.change(box, { target: { value: query } });
    await waitFor(() => expect(document.querySelector(".palette .hit:enabled")).not.toBeNull());
    return [...document.querySelectorAll(".palette [data-session-id]")].map((row) =>
      [".hit-title", ".hit-snippet"].map((part) => row.querySelector(part)?.textContent),
    );
  };
  const words = [
    [MINE, `${snippet} · for Fix the settings page`],
    ["Write tests for the…", snippet],
  ];
  expect(await found("the tests")).toEqual([[MINE, "for Fix the settings page"], ...words]);
  // The search itself reads no Codex chat.
  expect(await found("help page")).toEqual([
    ["Write the help page", "for Plan the trip"],
    ...words,
  ]);
});

test("the right side lists the work beside the subagents, and opens and stops it as the card does", async () => {
  const stop = vi.fn(async (asker: string) => {
    enter(asker, ONE, "stopped");
    return record.get(asker)?.find((item) => item.sessionId === ONE) as HandoverEntry;
  });
  const { socket } = mount([listed(ASKER), listed(OTHER), handed(ONE), handed(TWO)], {
    handoversApi: {
      list: async (asked) => ({ entries: record.get(asked) ?? [], askedBy: null }),
      stop,
      give: async () => {},
    },
  });
  await settled();
  report(socket, [ASKER]);
  await openRow(ASKER);
  const asker = chat(socket, ASKER);
  asker.start();
  asker.write("Fix the settings page");
  asker.handOver(ONE);
  asker.handOver(TWO);
  enter(ASKER, TWO, "finished");
  asker.end();
  await settled();
  const groups = () =>
    [...document.querySelectorAll(".agent-runs :is(.run-group, .run-done)")].map((group) =>
      [...group.querySelectorAll(".lbl, .run-line:first-child")].map((el) =>
        el.textContent?.trim(),
      ),
    );
  expect(groups()).toEqual([
    ["Working 1", "Add settings tests"],
    ["Ready for review 1", "Write the help page"],
  ]);

  // The cards in the chat have the same buttons.
  const runs = () => within(document.querySelector(".agent-runs") as HTMLElement);
  await press(runs().getByRole("button", { name: "Open: Write the help page" }));
  expect(document.querySelector(".conversation-title")?.textContent).toBe("Write the help page");
  expect(groups()).toEqual([
    ["Working 1", "Add settings tests"],
    ["Done 1", "Write the help page"],
  ]);

  await press(runs().getByRole("button", { name: "Stop: Add settings tests" }));
  await settled();
  expect(stop.mock.calls).toEqual([[ASKER, "h1"]]);
  // Newest first.
  expect(groups()).toEqual([["Done 2", "Write the help page", "Add settings tests"]]);
});
