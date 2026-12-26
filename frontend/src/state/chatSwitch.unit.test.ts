import { act, renderHook } from "@testing-library/react";
import { expect, test, vi } from "vitest";
import { type CommandInput, DurableApiError } from "../clients/conversations/durableApi";
import type { AgentProvider, ChatPart } from "../protocol";
import { FAKE_GENERATION, fakeDurable } from "../testDurable";
import { type SwitchDraft, switchBlocked, useChatSwitch } from "./chatSwitch";
import { createEditorStore } from "./editors";
import { applyHistoryPage } from "./sessionReducer";
import { AppStore } from "./store";
import { emptyView, type SessionView, type Turn } from "./view";
import type { Viki } from "./viki";

// What a Codex chat whose only reply hit the usage limit looks like after a reload.
function reloaded(status: "error" | "cancelled"): SessionView {
  const view = { ...emptyView("original"), generation: "g", synced: true };
  return applyHistoryPage(view, {
    events: [
      { type: "user.message", data: { text: "Fix the bug", command: "", at: "" } },
      { type: "turn.started", data: { turn_id: "t1" } },
      { type: "turn.done", data: { status, usage: {}, duration_ms: 0 } },
    ],
    next_before_uuid: null,
  } as unknown as Parameters<typeof applyHistoryPage>[1]);
}

test.each(["error", "cancelled"] as const)(
  "a chat whose only turn ended as %s can switch agents",
  (status) => {
    const view = reloaded(status);
    expect(view.turns[0]?.status).toBe(status);
    expect(switchBlocked(view, { kind: "vault" })).toBeUndefined();
  },
);

const original: Turn = {
  id: "turn",
  status: "success",
  history: false,
  usage: null,
  durationMs: 1,
  user: { text: "Where?", command: "", at: "" },
  blocks: [{ kind: "text", id: "done", text: "Here.", done: true }],
};
const open = { generation: FAKE_GENERATION, synced: true, historyCursor: null };
const SOURCE: SessionView = { ...emptyView("source"), ...open, seq: 3, turns: [original] };
const FRESH: SwitchDraft = { agent: "codex", key: "choices", back: false };

/** A window with the chat `source`, whose next message is typed. `quick`: that message shows in
 * its new session as soon as it is sent. */
async function chat(
  options: {
    parts?: ChatPart[];
    views?: SessionView[];
    draft?: SwitchDraft;
    quick?: boolean;
    /** A send that the window remembers from before a reload. */
    earlier?: CommandInput;
  } = {},
) {
  const store = new AppStore();
  for (const view of [SOURCE, ...(options.views ?? [])]) store.update(view.sessionId, () => view);
  /** The session's own copy of the message, with the mark of a change. */
  const echo = (id: string) =>
    store.update(id, (view) => ({
      ...view,
      turns: [
        ...view.turns,
        { ...original, id: "echo", earlier: { messages: [], left_out: 0 }, status: "running" },
      ],
    }));
  const durable = fakeDurable();
  const { submitCommand } = durable;
  durable.submitCommand = async (input, continuation) => {
    const receipt = await submitCommand(input, continuation);
    if (options.quick) echo(input.session_id);
    return receipt;
  };
  const submit = vi.spyOn(durable, "submitCommand");
  const { earlier } = options;
  const stored = new Map(
    earlier ? [[`viki.editor.pending.${earlier.session_id}`, JSON.stringify(earlier)]] : [],
  );
  const editors = createEditorStore(durable, {
    storage: {
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => void stored.set(key, value),
      removeItem: (key) => void stored.delete(key),
    },
  });
  await editors.ensure("source");
  editors.edit("source", "Keep going");
  const actions = {
    openExistingSession: vi.fn((id: string) => store.update(id, (view) => ({ ...view, ...open }))),
    prepareTarget: vi.fn(async (id: string) => ({ session_id: id, generation: FAKE_GENERATION })),
    setMode: vi.fn(async (id: string, mode: string) => {
      store.update(id, (view) => ({ ...view, mode }));
      return "applied";
    }),
    closeSession: vi.fn(async (id: string) => {
      store.remove(id);
      return "applied";
    }),
  };
  const chats = { partsOf: () => options.parts, changed: vi.fn() };
  const viki = { store, actions } as unknown as Viki;
  const hook = renderHook(() => useChatSwitch(viki, editors, durable, chats));
  const state = { current: true };
  const draft = options.draft ?? FRESH;
  const started: string[] = [];
  const onSent = vi.fn();
  const request = {
    source: SOURCE,
    draft,
    change: { from: "claude" as AgentProvider, to: draft.agent, model: "gpt" },
    text: "Keep going",
    place: { kind: "vault" as const },
    rootsApi: undefined,
    mode: undefined as string | undefined,
    current: () => state.current,
    onOpen: (id: string) => {
      started.push(id);
      store.update(id, (view) => ({ ...view, ...open }));
    },
    onSent,
  };
  return {
    store,
    durable,
    submit,
    editors,
    actions,
    chats,
    hook,
    state,
    started,
    onSent,
    request,
    echo,
    /** How the record of every message so far ends. */
    end: (state: "unknown" | "not_dispatched", reason: string) => {
      for (const command of durable.commands.values()) Object.assign(command, { state, reason });
    },
  };
}
test("a chat with nothing to carry, or with work on its way, stays with its agent", async () => {
  const { hook, durable, request } = await chat();
  const empty = { ...SOURCE, turns: [] };
  const running = { ...SOURCE, turns: [{ ...original, status: "running" as const }] };
  for (const [source, note, handed] of [
    [empty, /^No completed exchange is available/],
    [running, /^Finish the current reply/],
    [{ ...SOURCE, background: 1 }, /^Agents of this chat still work in the background/],
    [running, /^This chat was handed its work/, "handed"],
  ] as const) {
    const place = { kind: handed ?? ("vault" as const) };
    expect(switchBlocked(source, place)).toMatch(note);
    await act(async () => {
      expect(await hook.result.current.send({ ...request, source, place })).toEqual({
        note: expect.stringMatching(note),
      });
    });
  }
  expect(durable.submissions).toEqual([]);
  hook.unmount();
});

test.each([
  "status",
  "rate",
  "refresh",
  "edited",
  "steer",
  "generation",
  "unsynced",
  "closed",
  "turn",
  "running",
  "replaced",
  "card",
  "selection",
])("an agent switch rechecks the source when the new chat opens (%s)", async (change) => {
  const { store, state, submit, actions, hook, request } = await chat({ quick: true });
  actions.prepareTarget.mockImplementation(async (id: string) => {
    const updated = { ...SOURCE, seq: SOURCE.seq + 1 };
    if (change === "generation") updated.generation = "other";
    if (change === "unsynced") updated.synced = false;
    if (change === "closed") updated.closed = true;
    if (change === "turn") updated.turns = [original, { ...original, id: "second" }];
    if (change === "running") updated.turns = [{ ...original, status: "running" }];
    if (change === "replaced") updated.turns = [{ ...original, id: "new" }];
    if (change === "card")
      updated.cards = [
        { kind: "question", data: { tool_use_id: "a", questions: [] }, nativeRequest: null },
      ];
    if (change === "selection") state.current = false;
    if (change === "status") updated.mode = "ask";
    if (change === "rate")
      updated.rateLimit = { status: "allowed_warning", kind: "window", resets_at: 100 };
    if (change === "refresh") updated.turns = [{ ...original }];
    if (change === "edited")
      updated.turns = [{ ...original, user: { text: "Changed", command: "", at: "" } }];
    if (change === "steer")
      updated.steers = [{ steer_id: "s1", text: "wait", command: "", images: 0, at: "" }];
    store.update("source", () => updated);
    return { session_id: id, generation: FAKE_GENERATION };
  });
  const continued = change === "status" || change === "rate" || change === "refresh";
  await act(async () => {
    await hook.result.current.send(request);
  });
  expect(submit).toHaveBeenCalledTimes(continued ? 1 : 0);
  // The window names the chat. The server reads it.
  if (continued)
    expect(submit.mock.calls[0]?.[1]).toEqual({
      session_id: "source",
      generation: FAKE_GENERATION,
    });
  // Whichever of the two is not needed any more ends.
  expect(actions.closeSession).toHaveBeenCalledTimes(1);
  expect(actions.closeSession.mock.calls[0]?.[0] === "source").toBe(continued);
  hook.unmount();
});

test("the chat stays as it is until its message is out, and goes on in one step", async () => {
  const { store, durable, editors, actions, chats, hook, onSent, request, echo } = await chat();
  let sending: Promise<unknown> = Promise.resolve();
  await act(async () => {
    sending = hook.result.current.send(request);
    await vi.waitFor(() => expect(durable.submissions).toHaveLength(1));
  });
  const target = durable.submissions[0]?.session_id ?? "";
  // The agent is still starting: the message is on its way, and the old session is still open.
  act(() => store.update(target, (view) => ({ ...view, mode: "auto" })));
  expect(hook.result.current.switching.get("source")).toEqual(request.change);
  expect(onSent).not.toHaveBeenCalled();
  expect(chats.changed).not.toHaveBeenCalled();
  expect(store.getSnapshot().sessions.source).toBe(SOURCE);
  expect(editors.getSnapshot().editors.source?.text).toBe("Keep going");

  editors.edit("source", "And then this");
  await act(async () => {
    echo(target);
    // At once, with the update that brought the message.
    expect(onSent).toHaveBeenCalledWith(target);
    await sending;
  });
  expect(chats.changed).toHaveBeenCalledWith(SOURCE, [
    { session_id: "source", provider: "claude", model: null },
    { session_id: target, provider: "codex", model: "gpt" },
  ]);
  expect(hook.result.current.switching.size).toBe(0);
  expect(actions.closeSession.mock.calls).toEqual([["source"]]);
  // What was typed meanwhile is the chat's draft, so it goes along.
  expect(editors.getSnapshot().editors.source?.text).toBe("");
  expect(editors.getSnapshot().editors[target]?.text).toBe("And then this");
  hook.unmount();
});

test("a message that did not go out leaves everything as it was", async () => {
  const { durable, editors, actions, chats, hook, onSent, request, end } = await chat();
  vi.spyOn(durable, "getCommand").mockImplementationOnce(async (id) => {
    end("not_dispatched", "start_failed");
    return durable.getCommand(id);
  });
  await act(async () => {
    expect(await hook.result.current.send(request)).toEqual({
      note: "Couldn’t switch agents. Your message is still here.",
    });
  });
  expect(onSent).not.toHaveBeenCalled();
  expect(chats.changed).not.toHaveBeenCalled();
  expect(editors.getSnapshot().editors.source?.text).toBe("Keep going");
  // Only the session that was started for it ends.
  const target = durable.submissions[0]?.session_id;
  expect(actions.closeSession.mock.calls).toEqual([[target]]);
  hook.unmount();
});

const PARTS: ChatPart[] = [
  { session_id: "first", provider: "codex", model: "gpt" },
  { session_id: "source", provider: "claude", model: null },
];

test("a chat goes back to the session its agent has in it, with that session's own mode", async () => {
  const { store, durable, editors, actions, chats, hook, started, onSent, request } = await chat({
    parts: PARTS,
    quick: true,
  });
  let box: string | undefined;
  onSent.mockImplementation((id: string) => {
    box = editors.getSnapshot().editors[id]?.text;
  });
  let draft: SwitchDraft | undefined;
  await act(async () => {
    draft = hook.result.current.draftFor("source", "codex");
  });
  expect(draft).toEqual({ agent: "codex", key: "first", back: true });
  // Opened at once: the message box shows what it runs on before anything is sent.
  expect(actions.openExistingSession).toHaveBeenCalledWith("first");
  await act(async () => {
    const info = { model: "gpt-x" } as SessionView["info"];
    store.update("first", (view) => ({ ...view, info }));
    const result = await hook.result.current.send({ ...request, draft: draft ?? FRESH });
    expect(result).toEqual({ targetId: "first" });
  });
  expect(started).toEqual([]);
  expect(actions.setMode).not.toHaveBeenCalled();
  expect(durable.submissions.map((item) => item.session_id)).toEqual(["first"]);
  expect(onSent).toHaveBeenCalledWith("first");
  // The message can show before the server has answered the send. The box is empty then too.
  expect(box).toBe("");
  // The session says what it runs once it is open, which can be after the change was chosen.
  expect(chats.changed.mock.calls[0]?.[1]).toEqual([
    ...PARTS,
    { session_id: "first", provider: "codex", model: "gpt-x" },
  ]);
  hook.unmount();
});

test("a chat goes back also while the hidden box of that session is not empty yet", async () => {
  const back: SwitchDraft = { agent: "codex", key: "first", back: true };
  const { durable, editors, hook, onSent, request } = await chat({
    parts: PARTS,
    views: [{ ...emptyView("first"), ...open }],
    quick: true,
  });
  // The words that were sent from there are being cleared: the save is on its way.
  await editors.ensure("first");
  editors.edit("first", "Sent before");
  await editors.flush("first");
  const { saveDraft } = durable;
  let save = () => {};
  const saving = new Promise<void>((resolve) => {
    save = resolve;
  });
  durable.saveDraft = async (...args) => {
    await saving;
    return saveDraft(...args);
  };
  editors.edit("first", "");
  void editors.flush("first");
  await act(async () => {
    const sending = hook.result.current.send({ ...request, draft: back });
    save();
    expect(await sending).toEqual({ targetId: "first" });
  });
  expect(onSent).toHaveBeenCalledWith("first");
  expect(durable.submissions.map((item) => item.session_id)).toEqual(["first"]);
  hook.unmount();
});

test("words that stayed behind in the hidden box of a session do not close the way back", async () => {
  const back: SwitchDraft = { agent: "codex", key: "first", back: true };
  const { durable, hook, request } = await chat({
    parts: PARTS,
    views: [{ ...emptyView("first"), ...open }],
    quick: true,
  });
  // The app ended before it had cleared them.
  await durable.saveDraft("first", 0, "Sent before");
  await act(async () => {
    const result = await hook.result.current.send({ ...request, draft: back });
    expect(result).toEqual({ targetId: "first" });
  });
  expect(durable.saves.map((item) => item.text)).toContain("Keep going");
  expect(durable.submissions.map((item) => item.session_id)).toEqual(["first"]);
  hook.unmount();
});

test("an agent whose session cannot be opened starts a new one, and the box shows it", async () => {
  const { store, actions, hook } = await chat({ parts: PARTS });
  await act(async () => {
    hook.result.current.choose("source", hook.result.current.draftFor("source", "codex"));
  });
  expect(hook.result.current.nextAgents.get("source")).toMatchObject({ key: "first", back: true });
  store.update("first", (view) => ({ ...view, openRefused: "unavailable" }));
  hook.rerender();
  const draft = hook.result.current.nextAgents.get("source");
  expect(draft).toMatchObject({ agent: "codex", back: false });
  expect(draft?.key).not.toBe("first");
  expect(actions.closeSession).not.toHaveBeenCalled();
  hook.unmount();
});

test("an agent whose session does not start goes on in a new one, no freer than shown", async () => {
  const first = { ...emptyView("first"), ...open, mode: "ask", turns: [original] };
  const { store, durable, actions, hook, started, onSent, request, echo, end } = await chat({
    parts: PARTS,
    views: [first],
  });
  vi.spyOn(durable, "getCommand").mockImplementationOnce(async (id) => {
    end("not_dispatched", "start_failed");
    return durable.getCommand(id);
  });
  let sending: Promise<unknown> = Promise.resolve();
  await act(async () => {
    sending = hook.result.current.send({
      ...request,
      draft: { agent: "codex", key: "first", back: true },
    });
    await vi.waitFor(() => expect(durable.submissions).toHaveLength(2));
  });
  const [, retry] = durable.submissions;
  expect(started).toEqual([retry?.session_id]);
  expect(retry?.session_id).not.toBe("first");
  expect(store.getSnapshot().sessions[retry?.session_id ?? ""]?.mode).toBe("ask");
  await act(async () => {
    echo(retry?.session_id ?? "");
    await sending;
  });
  expect(onSent.mock.calls).toEqual([[retry?.session_id]]);
  // The earlier session stays readable: it holds messages of this chat.
  expect(actions.closeSession.mock.calls).toEqual([["source"]]);
  hook.unmount();
});

const BACK: SwitchDraft = { agent: "codex", key: "first", back: true };
const EARLIER: CommandInput = {
  command_id: "11111111-1111-4111-8111-111111111111",
  session_id: "first",
  generation: FAKE_GENERATION,
  draft_revision: 1,
};
/** The way back to `first`, whose box still waits for a send from before a reload. */
async function reloadedBack(state: "accepted" | "unknown" | "not_dispatched" | "missing") {
  const window = await chat({
    parts: PARTS,
    views: [{ ...emptyView("first"), ...open, mode: "ask" }],
    quick: true,
    earlier: EARLIER,
  });
  const { durable, editors } = window;
  await durable.saveDraft("first", 0, "Keep going");
  if (state !== "missing")
    durable.commands.set(EARLIER.command_id, {
      ...EARLIER,
      state,
      reason: state === "accepted" ? "" : "start_failed",
      created_at: "",
      updated_at: "",
      bytes: 10,
      text: "Keep going",
    });
  editors.edit("source", "Do something else");
  const request = { ...window.request, draft: BACK, text: "Do something else" };
  return { ...window, request, words: (id: string) => editors.getSnapshot().editors[id]?.text };
}

test.each(["unknown", "not_dispatched", "missing"] as const)(
  "a send from before a reload never stands in for the next one (%s)",
  async (state) => {
    const { hook, durable, onSent, request, words } = await reloadedBack(state);
    await act(async () => {
      expect(await hook.result.current.send(request)).toEqual({ targetId: "first" });
    });
    const [post, ...more] = durable.submissions;
    expect(more).toEqual([]);
    expect(post?.command_id).not.toBe(EARLIER.command_id);
    expect(durable.commands.get(post?.command_id ?? "")?.text).toBe("Do something else");
    expect(onSent.mock.calls).toEqual([["first"]]);
    expect([words("source"), words("first")]).toEqual(["", ""]);
    hook.unmount();
  },
);

test("while a send from before a reload is on its way, the next one waits in its box", async () => {
  const { hook, durable, onSent, request, words } = await reloadedBack("accepted");
  await act(async () => {
    expect(await hook.result.current.send(request)).toEqual({
      note: expect.stringMatching(/^An earlier message to Codex is still on its way/),
    });
  });
  expect(durable.submissions).toEqual([]);
  expect(onSent).not.toHaveBeenCalled();
  expect(words("source")).toBe("Do something else");
  expect(hook.result.current.switching.size).toBe(0);
  hook.unmount();
});

test.each([
  ["a new session", FRESH],
  ["the way back", BACK],
] as const)(
  "a message that never arrived goes out again under its own id (%s)",
  async (_where, draft) => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const window = await chat({
      parts: PARTS,
      views: [{ ...emptyView("first"), ...open, mode: "ask" }],
      quick: true,
    });
    const { hook, submit, durable, request } = window;
    const lost = new DurableApiError(503, "unavailable");
    submit.mockRejectedValueOnce(lost).mockRejectedValueOnce(lost);
    let result: unknown;
    await act(async () => {
      const sending = hook.result.current.send({ ...request, draft }).then((end) => {
        result = end;
      });
      await vi.advanceTimersByTimeAsync(10_000);
      await sending;
    });
    expect(result).toHaveProperty("targetId");
    expect(new Set(submit.mock.calls.map(([input]) => input.command_id)).size).toBe(1);
    expect(durable.submissions).toHaveLength(1);
    hook.unmount();
    vi.useRealTimers();
  },
);

test("a message that no one takes ends with a note, and the next try can go out", async () => {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  const window = await chat({
    parts: PARTS,
    views: [{ ...emptyView("first"), ...open, mode: "ask" }],
    quick: true,
  });
  const { hook, submit, durable, editors, onSent, request } = window;
  submit.mockRejectedValue(new DurableApiError(503, "unavailable"));
  const send = async () => {
    let result: unknown;
    await act(async () => {
      const sending = hook.result.current.send({ ...request, draft: BACK }).then((end) => {
        result = end;
      });
      await vi.advanceTimersByTimeAsync(20_000);
      await sending;
    });
    return result;
  };
  expect(await send()).toEqual({ note: expect.stringMatching(/^Couldn’t confirm that your/) });
  expect(hook.result.current.switching.size).toBe(0);
  expect(editors.getSnapshot().editors.source?.text).toBe("Keep going");
  expect(onSent).not.toHaveBeenCalled();

  submit.mockRestore(); // the store works again
  expect(await send()).toEqual({ targetId: "first" });
  expect(durable.submissions).toHaveLength(1);
  hook.unmount();
  vi.useRealTimers();
});

test("a session that starts in place of one whose mode was never shown waits for a second Send", async () => {
  const { store, hook, durable, actions, started, request } = await chat({
    parts: PARTS,
    views: [emptyView("first")],
  });
  actions.prepareTarget.mockImplementationOnce(async () => {
    store.update("first", (view) => ({ ...view, openRefused: "unavailable" }));
    return null as never;
  });
  await act(async () => {
    expect(await hook.result.current.send({ ...request, draft: BACK })).toEqual({
      note: expect.stringMatching(/^Codex can’t go on in its earlier session/),
    });
  });
  expect([durable.submissions, started]).toEqual([[], []]);
  expect(hook.result.current.nextAgents.get("source")).toMatchObject({
    agent: "codex",
    back: false,
  });
  hook.unmount();
});

const MARK = { ...original, id: "echo", earlier: { messages: [], left_out: 0 } };
const KEEP_GOING = { ...MARK, user: { text: "Keep going", command: "", at: "" } };

test("words typed in a chat that went on elsewhere go along, except the ones it was sent", async () => {
  for (const [typed, kept] of [
    ["Do something else", "Do something else"],
    ["Keep going", ""],
  ] as const) {
    const { hook, editors, durable } = await chat({
      parts: PARTS,
      views: [{ ...emptyView("first"), ...open, turns: [KEEP_GOING] }],
      earlier: EARLIER,
    });
    await durable.saveDraft("first", 0, "Keep going");
    durable.commands.set(EARLIER.command_id, {
      ...EARLIER,
      state: "unknown",
      reason: "native_unconfirmed",
      created_at: "",
      updated_at: "",
      bytes: 10,
      text: "Keep going",
    });
    editors.edit("source", typed);
    await act(async () => hook.result.current.follow("source", "first"));
    const { source, first } = editors.getSnapshot().editors;
    expect([source?.text, first?.text, first?.pendingCommand]).toEqual(["", kept, null]);
    hook.unmount();
  }
});

test("words that two windows typed for one chat both stay", async () => {
  const { hook, editors, durable } = await chat({
    parts: PARTS,
    views: [{ ...emptyView("first"), ...open, turns: [KEEP_GOING] }],
  });
  await durable.saveDraft("first", 0, "Words of the other window");
  editors.edit("source", "Do something else");
  await act(async () => hook.result.current.follow("source", "first"));
  const { source, first } = editors.getSnapshot().editors;
  expect(source?.text).toBe("");
  expect(first?.text).toBe("Words of the other window\n\nDo something else");
  hook.unmount();
});

test("typed words wait until the messages show which of them went out", async () => {
  const { hook, editors, store } = await chat({
    parts: PARTS,
    views: [{ ...emptyView("first"), synced: false }],
  });
  editors.edit("source", "Keep going\n");
  let followed = false;
  const following = hook.result.current.follow("source", "first").then(() => {
    followed = true;
  });
  await act(async () => {
    for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
  });
  expect(followed).toBe(false);
  act(() => store.update("first", (view) => ({ ...view, ...open, turns: [KEEP_GOING] })));
  await act(async () => following);
  const { source, first } = editors.getSnapshot().editors;
  expect([source?.text, first?.text]).toEqual(["", ""]);
  hook.unmount();
});
