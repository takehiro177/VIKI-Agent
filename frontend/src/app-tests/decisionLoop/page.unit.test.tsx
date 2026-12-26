/**
 * The Decision page as App wires it: `decisionApi` adds the rail's
 * Decision destination right after Chat and a restorable "decision" view that renders
 * DecisionLoopPage with the settings document's effective values, its writability, the shell
 * store's patch and App's own openers. An empty chat carries no brief and the right rail's Up
 * next no pick.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki, GENERATION, REQUEST, sessionRow } from "../../accept/m3b/fakes";
import type { SettingsView } from "../../clients/app/shellApi";
import type { ContextApi } from "../../clients/conversations/contextApi";
import { createFakeDecisionLoopApi, decisionLoopExamples } from "../../clients/decisionLoop/fake";
import type { DecisionLoopApi } from "../../clients/decisionLoop/types";
import type { ProfileApi } from "../../clients/profiles/profileApi";
import { OPEN_HOLD_MS } from "../../components/DecisionLoop/useOpenHold";
import type { Envelope } from "../../protocol";
import { fakeDurable } from "../../testDurable";
import { type FakeShellApi, fakeShellApi, settingsFixture } from "../../testShell";

beforeEach(() => {
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

const pending = () => new Promise<never>(() => {});
const profiles: ProfileApi = {
  list: async () => [],
  get: pending,
  create: pending,
  revise: pending,
  archive: pending,
  duplicate: pending,
  compare: pending,
};
const context: ContextApi = { get: pending };

async function settled() {
  await act(async () => {
    for (let index = 0; index < 5; index++) await Promise.resolve();
  });
}
function readySettings(overrides: Partial<SettingsView> = {}): SettingsView {
  return settingsFixture({ "onboarding.completed": true }, overrides);
}
function mount(
  options: {
    decisionApi?: DecisionLoopApi;
    shell?: FakeShellApi;
    contextApi?: ContextApi;
    rest?: ReturnType<typeof fakeRest>;
  } = {},
) {
  const { viki, socket } = fakeViki();
  const shell = options.shell ?? fakeShellApi({ settings: readySettings() });
  const view = render(
    <App
      viki={viki}
      rest={options.rest ?? fakeRest()}
      durable={fakeDurable()}
      shell={shell}
      profileApi={profiles}
      {...(options.decisionApi ? { decisionApi: options.decisionApi } : {})}
      {...(options.contextApi ? { contextApi: options.contextApi } : {})}
    />,
  );
  act(() => socket.open());
  return { viki, socket, shell, ...view };
}
const sidebar = () => within(screen.getByRole("navigation", { name: "Navigation and sessions" }));
const destinations = () =>
  [...document.querySelectorAll(".rail-icons .rail-nav-button")].map((button) =>
    button.getAttribute("aria-label"),
  );
const pageHeading = () => screen.queryByRole("heading", { level: 1, name: "Decision" });
const click = async (element: Element) => act(async () => void fireEvent.click(element));

/** Opens the page on its settings, the second tab. */
async function openDecision(): Promise<void> {
  await click(sidebar().getByRole("button", { name: "Decision" }));
  await click(screen.getByRole("tab", { name: "How VIKI decides" }));
  await settled();
}
/** Expands the page's row named `name` and answers its section. */
async function expandRow(name: string): Promise<HTMLElement> {
  const row = screen.getByRole("region", { name });
  await click(within(row).getByRole("button", { name }));
  return row;
}

test("the rail offers Decision, and only with a decisionApi", async () => {
  const first = mount({ decisionApi: createFakeDecisionLoopApi() });
  await settled();
  expect(destinations()).toEqual(["Chat", "Decision", "Capabilities", "Agents"]);
  first.unmount();
  mount();
  await settled();
  expect(destinations()).toEqual(["Chat", "Capabilities", "Agents"]);
});

test("the rail opens the Decision page on what waits; its second tab reads the page view, and Back leaves", async () => {
  const api = createFakeDecisionLoopApi();
  mount({ decisionApi: api });
  await settled();
  expect(pageHeading()).toBeNull();
  await click(sidebar().getByRole("button", { name: "Decision" }));
  await settled();
  expect(pageHeading()).toBeTruthy();
  expect(screen.getByRole("tab", { name: "Waiting for you" }).getAttribute("aria-selected")).toBe(
    "true",
  );
  expect(screen.getByRole("navigation", { name: "What waits" })).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Proactive VIKI" })).toBeNull();
  await click(screen.getByRole("tab", { name: "How VIKI decides" }));
  await settled();
  expect(sidebar().getByRole("button", { name: "Decision" }).getAttribute("aria-current")).toBe(
    "page",
  );
  expect(api.requests.map((request) => request.method)).toContain("page");
  expect(screen.getByRole("region", { name: "Proactive VIKI" })).toBeTruthy();
  await click(screen.getByRole("button", { name: "Back" }));
  expect(pageHeading()).toBeNull();
});

/** The chat asks whether it may write `a.md`. */
const permission = (sessionId: string) =>
  ({
    v: 2,
    generation: GENERATION,
    request_id: "",
    type: "permission.requested",
    session_id: sessionId,
    seq: 1,
    data: {
      tool_use_id: "tu-1",
      kind: "tool",
      tool: "Write",
      summary: "a.md",
      question: "",
      reason: "",
      agent: "",
      plan: "",
    },
    native_request: { runtime_id: GENERATION, request_id: "req-1", turn_id: REQUEST },
  }) as Envelope;

/** The Decision page's lines, from the top. */
const listed = () =>
  [...document.querySelectorAll(".dqueue-entry-line")].map((line) => line.textContent);

test("a start that fails says so on the page, under its own suggestion", async () => {
  const api = createFakeDecisionLoopApi();
  mount({ decisionApi: api });
  await settled();
  await click(sidebar().getByRole("button", { name: "Decision" }));
  await settled();
  const start = decisionLoopExamples().launcher.items.find(
    (item) => item.candidate === "seat_start",
  );
  if (!start) throw new Error("the example launcher lacks the seat item");
  const list = within(screen.getByRole("navigation", { name: "What waits" }));
  await click(list.getByText(start.what));
  vi.spyOn(performance, "now").mockReturnValue(performance.now() + OPEN_HOLD_MS);
  api.fail("startSeat", "unavailable");
  await click(screen.getByRole("button", { name: "Start" }));
  await settled();
  expect(screen.getByRole("alert").textContent).toBe("VIKI couldn't start that Bot.");
  const other = listed().find((line) => line !== start.what) ?? "";
  await click(list.getByText(other));
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a suggestion about a chat goes only while that chat waits above it", async () => {
  const data = decisionLoopExamples();
  const [first] = data.launcher.items;
  if (!first) throw new Error("the example launcher has no items");
  const about = (chat: string) => ({
    ...first,
    item_key: chat,
    candidate: "chat_waiting" as const,
    what: `about ${chat}`,
    evidence: [],
    actions: [{ type: "open_chat" as const, label: "Open", primary: true, session_id: chat }],
  });
  data.launcher.items = [about("asking-chat"), about("quiet-chat")];
  const { viki, socket } = mount({ decisionApi: createFakeDecisionLoopApi(data) });
  await settled();
  await click(sidebar().getByRole("button", { name: "Decision" }));
  await settled();
  expect(listed()).toEqual(["about asking-chat", "about quiet-chat"]);
  await act(async () => {
    viki.actions.openSession("quiet-chat");
    viki.actions.openSession("asking-chat");
  });
  await act(async () => socket.receive(permission("asking-chat")));
  expect(listed()).toHaveLength(2);
  expect(listed()[0]).toContain("a.md");
  expect(listed()[1]).toBe("about quiet-chat");
});

test("a chat that went to the other agent and back shows its own last message above the request", async () => {
  const part = (session_id: string, provider: "claude" | "codex") => ({
    session_id,
    provider,
    model: null,
  });
  // Claude Code's session holds the chat's first part and its newest one.
  const parts = [part("asking-chat", "claude"), part("s-codex", "codex")];
  parts.push(part("asking-chat", "claude"));
  const rows = [sessionRow({ session_id: "asking-chat", title: "Foo", parts })];
  const { viki, socket } = mount({
    decisionApi: createFakeDecisionLoopApi(),
    rest: fakeRest({ sessions: rows }),
  });
  await settled();
  await act(async () => viki.actions.openSession("asking-chat"));
  const say = (session_id: string, seq: number, type: string, data: object) =>
    act(async () =>
      socket.receive({
        ...{ v: 2, generation: GENERATION, request_id: "", session_id },
        ...{ seq, type, data },
      } as Envelope),
    );
  const write = (text: string, more: object = {}) => ({
    ...{ text, command: "", at: "2026-09-25T00:00:00.000Z" },
    ...more,
  });
  const done = {
    status: "success",
    usage: { input_tokens: 0, output_tokens: 0, cache_read_tokens: 0, cache_creation_tokens: 0 },
    context_percent: null,
    duration_ms: 1,
  };
  const earlier = { earlier: { messages: [], left_out: 0 } };
  await say("asking-chat", 1, "user.message", write("one"));
  await say("asking-chat", 2, "text.done", { block_id: "t1", text: "The words before Codex." });
  await say("asking-chat", 3, "turn.done", done);
  await say("asking-chat", 4, "user.message", write("three", earlier));
  await act(async () => socket.receive({ ...permission("asking-chat"), seq: 5 } as Envelope));
  await click(sidebar().getByRole("button", { name: "Decision" }));
  await settled();
  const message = () => document.querySelector(".dqueue-message")?.textContent ?? "";
  expect(listed()[0]).toContain("a.md");
  // Codex's part is not read here yet.
  expect(message()).toBe("");
  await act(async () => viki.actions.openSession("s-codex"));
  await say("s-codex", 1, "user.message", write("two", earlier));
  await say("s-codex", 2, "text.done", { block_id: "t2", text: "The words of Codex." });
  await say("s-codex", 3, "turn.done", done);
  expect(message()).toContain("The words of Codex.");
});

test("the page lists what the launcher lists, less what already waits, and sends its feedback as the page's", async () => {
  const api = createFakeDecisionLoopApi();
  const { viki, socket } = mount({ decisionApi: api });
  await settled();
  const reads = () =>
    api.requests.filter(({ method }) => ["launcher", "openLauncher", "page"].includes(method));
  const before = reads().length;
  await click(sidebar().getByRole("button", { name: "Decision" }));
  await settled();
  const { items } = decisionLoopExamples().launcher;
  const [first] = items.filter((item) => item.candidate !== "approvals");
  const approval = items.find((item) => item.candidate === "approvals");
  if (!first || !approval) throw new Error("the example launcher lacks items");
  expect(listed()).toEqual(items.map((item) => item.what));
  expect(reads()).toHaveLength(before);

  // A chat asks for a permission: its own row says so, and the launcher's reminder goes.
  await act(async () => {
    viki.actions.openSession("asking-chat");
  });
  await act(async () => socket.receive(permission("asking-chat")));
  expect(listed()[0]).toContain("a.md");
  expect(listed().slice(1)).toEqual(
    items.filter((item) => item !== approval).map((item) => item.what),
  );

  const list = screen.getByRole("navigation", { name: "What waits" });
  await click(within(list).getByText(first.what));
  const card = document.querySelector<HTMLElement>(".dqueue-pane article");
  if (!card) throw new Error("no card for the suggestion");
  vi.spyOn(performance, "now").mockReturnValue(performance.now() + OPEN_HOLD_MS);
  await click(within(card).getByRole("button", { name: "Not now" }));
  await settled();
  expect(api.requests.filter((request) => request.method === "feedback")).toEqual([
    {
      method: "feedback",
      args: [
        {
          item_key: first.item_key,
          episode_id: null,
          value: "later",
          reason: null,
          source: "page",
        },
      ],
    },
  ]);
  expect(listed()).not.toContain(first.what);
});

test("the Decision view survives a reload, and comes back only with its client", async () => {
  const first = mount({ decisionApi: createFakeDecisionLoopApi() });
  await settled();
  await openDecision();
  first.unmount();
  const second = mount({ decisionApi: createFakeDecisionLoopApi() });
  await settled();
  expect(pageHeading()).toBeTruthy();
  expect(sidebar().getByRole("button", { name: "Decision" }).getAttribute("aria-current")).toBe(
    "page",
  );
  second.unmount();
  mount();
  await settled();
  expect(pageHeading()).toBeNull();
  expect(sidebar().queryByRole("button", { name: "Decision" })).toBeNull();
});

test("an empty chat shows no brief, at app open and in a new session", async () => {
  const { socket } = mount({ decisionApi: createFakeDecisionLoopApi() });
  await settled();
  expect(screen.getByText("New conversation")).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Brief" })).toBeNull();
  await click(sidebar().getByRole("button", { name: "New session" }));
  await settled();
  expect(socket.sent.some((frame) => frame.type === "session.open")).toBe(true);
  expect(screen.getByText("New conversation")).toBeTruthy();
  expect(screen.queryByRole("region", { name: "Brief" })).toBeNull();
});

test("the right rail's Up next holds no pick", async () => {
  mount({ decisionApi: createFakeDecisionLoopApi() });
  await settled();
  const rail = document.querySelector<HTMLElement>('[data-region="right-rail"]');
  if (!rail) throw new Error("no right rail");
  const upNext = rail.querySelector(".rail-up-next");
  expect(upNext).toBeTruthy();
  expect(upNext?.children).toHaveLength(0);
  expect(within(rail).queryByText(/pick/i)).toBeNull();
});

test("the page saves through the shell store, and only while settings are writable", async () => {
  const off = { page: { ...decisionLoopExamples().page, enabled: false } };
  const writable = mount({ decisionApi: createFakeDecisionLoopApi(off) });
  await settled();
  await openDecision();
  await click(screen.getByRole("button", { name: "Turn proactive VIKI on" }));
  await settled();
  const patches = writable.shell.calls.filter((call) => call.method === "patchSettings");
  expect(patches.map((call) => call.args[2])).toEqual([{ "decision.enabled": true }]);
  writable.unmount();

  sessionStorage.clear();
  const readOnly = fakeShellApi({
    settings: readySettings({ read_only: true, reason: "newer_version" }),
  });
  mount({ decisionApi: createFakeDecisionLoopApi(off), shell: readOnly });
  await settled();
  await openDecision();
  const turnOn = screen.getByRole("button", { name: "Turn proactive VIKI on" });
  expect((turnOn as HTMLButtonElement).disabled).toBe(true);
  await click(turnOn);
  expect(readOnly.calls.some((call) => call.method === "patchSettings")).toBe(false);
});

test("the page reads the effective settings and opens a URL and Context through App", async () => {
  const effective = { ...readySettings().effective, "decision.never_send": '["Private/"]' };
  const shell = fakeShellApi({ settings: readySettings({ effective }) });
  const { socket } = mount({
    decisionApi: createFakeDecisionLoopApi(),
    shell,
    contextApi: context,
  });
  await settled();
  await openDecision();
  const privacy = await expandRow("What leaves this computer");
  expect(within(privacy).getByText("Private/")).toBeTruthy();
  const model = await expandRow("Decision model");
  await click(within(model).getByRole("button", { name: "Get a key" }));
  expect(socket.sent).toContainEqual({ type: "open.url", url: "https://typesafe.ai" });
  await click(within(privacy).getByRole("button", { name: "See the last state sent" }));
  expect(screen.getByRole("heading", { level: 1, name: "Context & loadout" })).toBeTruthy();
  expect(pageHeading()).toBeNull();
});

test("a running chat's Open shows that chat in the chat view", async () => {
  const mission = decisionLoopExamples().page.missions.running[0];
  if (!mission) throw new Error("the page example has no running mission");
  const { socket } = mount({ decisionApi: createFakeDecisionLoopApi() });
  await settled();
  await openDecision();
  const doing = await expandRow("What VIKI may do");
  await click(within(doing).getByRole("button", { name: "Open" }));
  await settled();
  expect(pageHeading()).toBeNull();
  expect(
    socket.sent.some(
      (frame) => frame.type === "session.open" && frame.session_id === mission.session_id,
    ),
  ).toBe(true);
  expect(sessionStorage.getItem("viki.selected")).toBe(mission.session_id);
});
