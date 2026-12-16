import { act, cleanup, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { fakeRest, GENERATION, sessionRow, snapshotData } from "../../accept/m3b/fakes";
import type { ResetOutcome } from "../../clients/app/shellApi";
import { type DurableApi, DurableApiError } from "../../clients/conversations/durableApi";
import type { SessionMetadataApi } from "../../clients/conversations/sessionMetadataApi";
import type { BotsApi } from "../../clients/messaging/botsApi";
import type { SavedBotThread } from "../../clients/messaging/botThreadGroups";
import type { PreparedProfilePreview } from "../../clients/profiles/profileLaunchApi";
import { t } from "../../i18n/t";
import { fakeDurable } from "../../testDurable";
import { FAKE_WORKSPACE_ID } from "../../testShell";
import {
  BOT,
  bot,
  click,
  memoryApiFixture,
  memoryFilesApi,
  mountedShellStore,
  mountThreadCards,
  nativeBinding,
  nativePermission,
  ORDINARY,
  openBots,
  PROFILE,
  prepared,
  SECOND,
  SESSION,
  SOURCE_GENERATION,
  STAMP,
  settled,
  setup,
  sidebar,
  tabsOrganization,
} from "./botsHarness";

// The real chain: this file queues no stand-in (`chainStandIn` lives in botsIconsAndMemory.unit.test.tsx).
vi.mock("../../state/botTasks", async (importOriginal) => {
  const real = await importOriginal<typeof import("../../state/botTasks")>();
  return { ...real, startTaskThreads: vi.fn(real.startTaskThreads) };
});

beforeEach(() => {
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

test("startup leaves Bot chats closed and waits to read saved thread sources until opened", async () => {
  const durable = fakeDurable();
  const reads = vi.spyOn(durable, "getSubmission");
  const app = setup({ durable, organization: tabsOrganization });
  app.bots.groups.mockResolvedValue({
    threads: [
      {
        thread_id: "00000000-0000-4000-8000-000000000044",
        workspace_id: FAKE_WORKSPACE_ID,
        revision: 1,
        created_at: STAMP,
        updated_at: STAMP,
        state: {
          title: "Saved team task",
          phase: "paused",
          members: [
            { key: BOT, bot_id: BOT, profile_id: PROFILE, session_id: SESSION, enabled: true },
          ],
          messages: [
            { id: BOT, at: STAMP, member_key: BOT, session_id: SESSION, command_id: SECOND },
          ],
        },
      } satisfies SavedBotThread,
    ],
  });
  await settled();
  expect(app.bots.chat).not.toHaveBeenCalled();
  expect(app.launch.prepare).not.toHaveBeenCalled();
  expect(app.launch.inspect).not.toHaveBeenCalled();
  expect(reads).not.toHaveBeenCalled();
  expect(app.socket.sent.some((message) => message.type === "session.open")).toBe(false);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: /# Saved team task/ })));
  await settled();
  expect(reads).toHaveBeenCalledWith(SECOND);
  expect(app.bots.chat).not.toHaveBeenCalled();
  expect(app.launch.prepare).not.toHaveBeenCalled();
});

test("Bot main chats and earlier task chats stay out of general sidebar history after reload", async () => {
  const task = {
    ...sessionRow({
      session_id: "00000000-0000-4000-8000-000000000045",
      title: "Bot task history",
    }),
    bot: true,
  };
  setup({
    rest: fakeRest({
      sessions: [
        sessionRow({ session_id: "00000000-0000-4000-8000-000000000040", title: "Ordinary chat" }),
        sessionRow({ session_id: SESSION, title: "Main Bot history" }),
        task,
      ],
    }),
  });
  await settled();
  expect(sidebar().getByRole("button", { name: /^Ordinary chat/ })).toBeTruthy();
  expect(sidebar().queryByRole("button", { name: /^Main Bot history/ })).toBeNull();
  expect(sidebar().queryByRole("button", { name: /^Bot task history/ })).toBeNull();
  await act(async () =>
    fireEvent.click(
      within(screen.getByRole("region", { name: "Bots and their chats" })).getByRole("button", {
        name: "Open Planner",
      }),
    ),
  );
  await settled();
  expect(sessionStorage.getItem("viki.selected")).toBe(SESSION);
});

test("archived Bot main and task chats can be unarchived in Bots without opening a session", async () => {
  const taskId = "00000000-0000-4000-8000-000000000046";
  const restored = new Set<string>();
  const labels = [SESSION, taskId].map((session_id) => ({
    session_id,
    revision: 1,
    title: "",
    pinned: true,
    archived: true,
  }));
  const patch = vi.fn<SessionMetadataApi["patch"]>(async (id, revision, changes) => {
    restored.add(id);
    return {
      title: "",
      pinned: true,
      archived: true,
      ...changes,
      session_id: id,
      revision: revision + 1,
    };
  });
  const app = setup({
    organization: { list: async () => labels, patch, remove: async () => true },
  });
  app.bots.get.mockImplementation(async () => ({
    bot: { ...bot, chat: { ...bot.chat, archived: !restored.has(SESSION) } },
    chat_status: { state: restored.has(SESSION) ? "prepared" : "archived", blockers: [] },
  }));
  app.bots.threads.mockImplementation(async () => ({
    bot_id: BOT,
    has_more: false,
    threads: [
      {
        session_id: taskId,
        title: "Earlier task",
        profile_revision: 1,
        created_at: STAMP,
        started: true,
        archived: !restored.has(taskId),
      },
    ],
  }));
  await settled();
  await openBots();
  await click("Planner");
  await settled();
  await click("Unarchive conversation");
  await settled();
  expect(patch).toHaveBeenCalledWith(SESSION, 1, { archived: false });
  expect(screen.getByRole("button", { name: "Open conversation" })).toHaveProperty(
    "disabled",
    false,
  );
  await act(async () =>
    fireEvent.click(screen.getByRole("checkbox", { name: "Show archived threads" })),
  );
  await click("Unarchive conversation");
  await settled();
  expect(patch).toHaveBeenCalledWith(taskId, 1, { archived: false });
  expect(screen.getByRole("button", { name: "Open thread Earlier task" })).toHaveProperty(
    "disabled",
    false,
  );
  expect(app.bots.chat).not.toHaveBeenCalled();
  expect(app.launch.prepare).not.toHaveBeenCalled();
  expect(app.socket.sent.some((message) => message.type === "session.open")).toBe(false);
  expect(sidebar().queryByText("Earlier task")).toBeNull();
});

test.each([
  ["done", 1, true, true],
  ["partial", 1, true, true],
  ["done", 0, true, false],
  ["refused", 1, true, false],
  ["done", 1, false, false],
] as const)(
  "a command reset (%s, %i removed, matching workspace %s) reconciles only affected groups",
  async (status, count, matching, reloads) => {
    const app = setup();
    const saved: SavedBotThread = {
      thread_id: "00000000-0000-4000-8000-000000000044",
      workspace_id: FAKE_WORKSPACE_ID,
      revision: 1,
      created_at: STAMP,
      updated_at: STAMP,
      state: {
        title: "Saved team task",
        phase: "paused",
        members: [{ key: BOT, bot_id: BOT, profile_id: PROFILE, session_id: null, enabled: true }],
        messages: [],
      },
    };
    app.bots.groups.mockResolvedValue({ threads: [saved] });
    await settled();
    expect(screen.getAllByText("Saved team task").length).toBeGreaterThan(0);
    const reads = app.bots.groups.mock.calls.length;
    app.bots.groups.mockResolvedValue({ threads: [] });
    app.shell.data.reset = {
      scope_of: matching ? FAKE_WORKSPACE_ID : SECOND,
      results: { commands: { status, count } satisfies ResetOutcome },
    };
    await click("App menu");
    await act(async () =>
      fireEvent.click(screen.getByRole("menuitem", { name: "Data locations" })),
    );
    fireEvent.click(screen.getByLabelText("Send history"));
    await click("Reset");
    fireEvent.change(screen.getByLabelText("Type RESET to confirm."), {
      target: { value: "RESET" },
    });
    await act(async () =>
      fireEvent.click(
        within(screen.getByRole("alertdialog")).getByRole("button", { name: "Reset" }),
      ),
    );
    await settled();
    expect(app.bots.groups.mock.calls.length - reads).toBe(reloads ? 1 : 0);
    expect(screen.queryAllByText("Saved team task").length === 0).toBe(reloads);
    expect(app.bots.chat).not.toHaveBeenCalled();
    expect(app.launch.prepare).not.toHaveBeenCalled();
  },
);

test.each([
  ["Allow once", true],
  ["Deny", false],
] as const)(
  "Bot thread %s records the source native binding while another chat stays selected",
  async (name, allow) => {
    const { cards, posts, socket, viki } = await mountThreadCards();
    const selectedBefore = viki.store.getSnapshot().sessions[ORDINARY];
    expect(selectedBefore?.generation).toBe(GENERATION);
    expect(selectedBefore?.cards).toHaveLength(1);
    expect(viki.store.getSnapshot().sessions[SESSION]?.generation).toBe(SOURCE_GENERATION);
    await act(async () => fireEvent.click(within(cards).getByRole("button", { name })));
    await settled();
    expect(posts).toHaveLength(1);
    expect(posts[0]).toMatchObject({
      session_id: SESSION,
      generation: SOURCE_GENERATION,
      native_request: nativeBinding(),
      tool_use_id: "write-note",
      choice: { kind: "permission", allow },
    });
    expect(viki.store.getSnapshot().sessions[ORDINARY]).toBe(selectedBefore);
    expect(sessionStorage.getItem("viki.selected")).toBe(ORDINARY);
    expect(socket.sent.filter((message) => message.type === "permission.respond")).toEqual([]);
  },
);

test("Bot thread AskUserQuestion records answers for its own source generation", async () => {
  const { cards, posts, socket, viki } = await mountThreadCards();
  const selectedBefore = viki.store.getSnapshot().sessions[ORDINARY];
  const request = "00000000-0000-4000-8000-000000000045";
  await act(async () =>
    socket.receive({
      ...nativePermission(),
      seq: 2,
      type: "question.asked",
      native_request: nativeBinding(request),
      data: {
        tool_use_id: "ask-choice",
        questions: [
          {
            header: "Destination",
            question: "Where should it go?",
            options: [{ label: "Archive", description: "Keep the note" }],
            multi_select: false,
          },
        ],
      },
    }),
  );
  await act(async () => fireEvent.click(within(cards).getByRole("button", { name: /Archive/ })));
  await act(async () => fireEvent.click(within(cards).getByRole("button", { name: "Submit" })));
  await settled();
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({
    session_id: SESSION,
    generation: SOURCE_GENERATION,
    native_request: nativeBinding(request),
    tool_use_id: "ask-choice",
    choice: { kind: "question", answers: { "Where should it go?": "Archive" }, response: "" },
  });
  expect(viki.store.getSnapshot().sessions[ORDINARY]).toBe(selectedBefore);
  expect(socket.sent.filter((message) => message.type === "question.answer")).toEqual([]);
});

test("uncertain Bot-thread approval recovers the same choice ID after source resync without repost", async () => {
  const { cards, posts, durable, socket } = await mountThreadCards();
  const record = durable.recordApproval;
  durable.recordApproval = async (input) => {
    await record(input);
    throw new DurableApiError(0, "network_error");
  };
  const inspect = vi.spyOn(durable, "getApproval");
  await act(async () => fireEvent.click(within(cards).getByRole("button", { name: "Allow once" })));
  await settled();
  expect(posts).toHaveLength(1);
  const choiceId = posts[0]?.choice_id;
  expect(cards.textContent).toContain("unknown");
  vi.useFakeTimers();
  await act(async () => socket.onclose?.({ code: 1006 }));
  expect(
    within(cards).getByRole<HTMLButtonElement>("button", { name: "Allow once" }).disabled,
  ).toBe(true);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
    socket.open();
    const data = snapshotData();
    const { type, data: permission, native_request } = nativePermission();
    data.events = [{ type, data: permission, native_request }];
    socket.synchronize(SESSION, SOURCE_GENERATION, 1, data);
  });
  await settled();
  expect(inspect).toHaveBeenCalledWith(choiceId);
  expect(posts).toHaveLength(1);
  expect(durable.approvals.get(choiceId ?? "")?.choice).toEqual({
    kind: "permission",
    allow: true,
  });
  expect(durable.submissions).toEqual([]);
});

test("a replaced Bot-thread generation cannot answer the old native card", async () => {
  const { cards, posts, socket } = await mountThreadCards();
  const oldAllow = within(cards).getByRole("button", { name: "Allow once" });
  await act(async () => socket.synchronize(SESSION, "00000000-0000-4000-8000-000000000046"));
  fireEvent.click(oldAllow);
  await settled();
  expect(posts).toEqual([]);
  expect(screen.queryByRole("region", { name: "Planner · Needs your answer" })).toBeNull();
});

test("disconnecting a running Bot thread disables its native card and resync does not submit work", async () => {
  const { cards, posts, socket, launch, durable } = await mountThreadCards();
  await act(async () =>
    socket.receive({
      ...nativePermission(),
      seq: 2,
      type: "request.answered",
      data: { tool_use_id: "write-note" },
    }),
  );
  expect(cards.isConnected).toBe(false);
  const generation = "00000000-0000-4000-8000-000000000047";
  const nativeRequest = "00000000-0000-4000-8000-000000000048";
  const synchronize = socket.synchronize.bind(socket);
  vi.spyOn(socket, "synchronize").mockImplementation((sessionId, gen, seq, data) =>
    synchronize(sessionId, sessionId === ORDINARY ? gen : generation, seq, data),
  );
  launch.prepare = vi.fn(async (_profile, _command, sessionId) => ({
    ...prepared,
    session_id: sessionId,
    generation,
    bot_memory: { bot_id: BOT, ref: `bot-memory/${BOT}`, routine: false },
    draft: { ...prepared.draft, key: sessionId },
  }));
  const submit = durable.submitCommand.bind(durable);
  durable.submitCommand = async (input) => {
    const receipt = await submit(input);
    const source = await durable.getSubmission(input.command_id);
    socket.receive({
      v: 2,
      type: "user.message",
      session_id: input.session_id,
      generation,
      request_id: "",
      seq: 1,
      data: { text: source.text, command: "", at: STAMP },
    });
    socket.receive({
      ...nativePermission(input.session_id, generation, nativeRequest),
      seq: 2,
    });
    return receipt;
  };
  fireEvent.change(screen.getByRole("textbox", { name: "Message the thread" }), {
    target: { value: "Continue analysis" },
  });
  await click("Send to team");
  await settled();
  expect(durable.submissions).toHaveLength(1);
  const sessionId = durable.submissions[0]?.session_id as string;
  expect(launch.prepare).toHaveBeenCalledWith(
    PROFILE,
    expect.any(String),
    sessionId,
    1,
    FAKE_WORKSPACE_ID,
    expect.any(AbortSignal),
    BOT,
  );
  const runningCard = screen.getByRole("region", { name: "Planner · Needs your answer" });
  // A running thread's message box offers Steer; a paused one offers Send to team.
  expect(screen.getByRole("button", { name: "Steer" })).toBeTruthy();
  vi.useFakeTimers();
  await act(async () => socket.onclose?.({ code: 1006 }));
  await settled();
  expect(
    within(runningCard).getByRole<HTMLButtonElement>("button", { name: "Allow once" }).disabled,
  ).toBe(true);
  expect(screen.getByRole("button", { name: "Send to team" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Steer" })).toBeNull();
  fireEvent.click(within(runningCard).getByRole("button", { name: "Allow once" }));
  expect(posts).toEqual([]);
  const data = snapshotData();
  const permission = nativePermission(sessionId, generation, nativeRequest);
  data.events = [
    {
      type: "permission.requested",
      data: permission.data,
      native_request: permission.native_request,
    },
  ];
  await act(async () => {
    await vi.advanceTimersByTimeAsync(500);
    socket.open();
    socket.synchronize(sessionId, generation, 2, data);
  });
  await settled();
  const recovered = screen.getByRole("region", { name: "Planner · Needs your answer" });
  expect(within(recovered).getByRole<HTMLButtonElement>("button", { name: "Deny" }).disabled).toBe(
    false,
  );
  expect(screen.getByRole("button", { name: "Send to team" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Steer" })).toBeNull();
  expect(durable.submissions).toHaveLength(1);
  expect(posts).toEqual([]);
  expect(sessionStorage.getItem("viki.selected")).toBe(ORDINARY);
  await act(async () => fireEvent.click(within(recovered).getByRole("button", { name: "Deny" })));
  await settled();
  expect(posts).toHaveLength(1);
  expect(posts[0]).toMatchObject({
    session_id: sessionId,
    generation,
    native_request: nativeBinding(nativeRequest, generation),
    choice: { kind: "permission", allow: false },
  });
  expect(durable.submissions).toHaveLength(1);
});

test("Bots primary navigation opens canonical identity and activity without starting a turn", async () => {
  const { socket, container } = setup();
  await settled();
  await openBots();
  await click("Planner");
  await click("Open conversation");
  await settled();
  expect(sessionStorage.getItem("viki.selected")).toBe(SESSION);
  expect(container.querySelector('[data-region="conversation-header"]')?.textContent).toContain(
    "Planner",
  );
  expect(screen.getByRole("region", { name: "Bot activity" })).toBeTruthy();
  expect(
    socket.sent.some(
      (message) =>
        message.type === "session.open" &&
        message.session_id === SESSION &&
        message.existing_only === true,
    ),
  ).toBe(true);
  expect(
    socket.sent.some((message) => message.type === "turn.send" || message.type === "session.new"),
  ).toBe(false);
});

test("Bot memory forgetting opens an unsent request for file confirmation", async () => {
  const durable = fakeDurable();
  const vaultApi = memoryApiFixture();
  const { launch, socket } = setup({ durable, vaultApi });
  vi.mocked(launch.prepare).mockImplementation(async (_profile, _command, sessionId) => ({
    ...prepared,
    session_id: sessionId,
    draft: { ...prepared.draft, key: sessionId },
    bot_memory: { bot_id: BOT, ref: `bot-memory/${BOT}`, routine: false },
  }));
  await settled();
  await openBots();
  await click("Planner");
  await settled();
  expect(screen.getByRole("button", { name: "Bot settings" })).toBeTruthy();
  await act(async () => fireEvent.click(screen.getByText("Bot memory")));
  await click("Ask to forget all…");
  await settled();
  expect(launch.prepare).toHaveBeenCalledWith(
    PROFILE,
    expect.any(String),
    expect.any(String),
    1,
    FAKE_WORKSPACE_ID,
    expect.any(AbortSignal),
    BOT,
  );
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }).value).toContain(
    `this Bot's requested folder at bot-memory/${BOT}/`,
  );
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }).value).toContain(
    "Ask me to confirm the listed files before changing or deleting anything.",
  );
  expect(durable.submissions).toEqual([]);
  expect(socket.sent.some((message) => message.type === "turn.send")).toBe(false);
});

test("asking Bot to change memory opens main chat and appends only the server-bound unsent request", async () => {
  const vaultApi = memoryApiFixture();
  const { bots, socket } = setup({ vaultApi });
  bots.chat.mockResolvedValue({
    bot_id: BOT,
    state_revision: 1,
    preview: { ...prepared, bot_memory: { bot_id: BOT, ref: `bot-memory/${BOT}`, routine: false } },
  });
  await settled();
  await openBots();
  await click("Planner");
  await settled();
  await act(async () => fireEvent.click(screen.getByText("Bot memory")));
  await click("Ask Planner to change…");
  await settled();
  expect(bots.chat).toHaveBeenCalledExactlyOnceWith(bot);
  expect(vaultApi.entries).toHaveBeenCalledWith(
    FAKE_WORKSPACE_ID,
    undefined,
    expect.any(AbortSignal),
  );
  expect(sessionStorage.getItem("viki.selected")).toBe(SESSION);
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }).value).toContain(
    `bot-memory/${BOT}`,
  );
  expect(socket.sent.some((message) => message.type === "turn.send")).toBe(false);
});

test("a Codex main chat keeps its draft when asked to change Bot memory", async () => {
  const durable = fakeDurable();
  const draft = { key: SESSION, revision: 1, text: "Keep my draft", saved_at: STAMP };
  durable.drafts.set(SESSION, draft);
  const { bots } = setup({ vaultApi: memoryApiFixture(), durable });
  bots.chat.mockResolvedValue({
    bot_id: BOT,
    state_revision: 1,
    preview: {
      ...prepared,
      runtime: "codex",
      draft: { ...draft, attachments: [] },
      bot_memory: { bot_id: BOT, ref: `bot-memory/${BOT}`, routine: false },
    },
  });
  await settled();
  await openBots();
  await click("Planner");
  await act(async () => fireEvent.click(screen.getByText("Bot memory")));
  await click("Ask Planner to change…");
  await settled();
  expect(screen.getByRole("textbox", { name: "Message" })).toHaveProperty("value", draft.text);
  expect(screen.getByText(/These memory requests require Claude Code/)).toBeTruthy();
  expect(durable.saves).toEqual([]);
});

test("a never-started Bot accepts the profile revision in its first chat preview", async () => {
  const vaultApi = memoryApiFixture();
  const neverStarted = { ...bot, chat: { ...bot.chat, profile_revision: null } };
  const { bots } = setup({ vaultApi }, (api) => {
    vi.mocked(api.list).mockResolvedValue({
      bots: [neverStarted],
      scheduler: { state: "running", attended: true, paused: false },
    });
    vi.mocked(api.get).mockResolvedValue({
      bot: neverStarted,
      chat_status: { state: "prepared", blockers: [] },
    });
  });
  bots.chat.mockResolvedValue({
    bot_id: BOT,
    state_revision: neverStarted.state_revision,
    preview: { ...prepared, bot_memory: { bot_id: BOT, ref: `bot-memory/${BOT}`, routine: false } },
  });
  await settled();
  await openBots();
  await click("Planner");
  await settled();
  await act(async () => fireEvent.click(screen.getByText("Bot memory")));
  await click("Ask Planner to change…");
  await settled();
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }).value).toContain(
    `bot-memory/${BOT}`,
  );
  expect(screen.queryByText(t("bots.memory.draftError"))).toBeNull();
});

test("memory request lock spans Bot chat preparation and editor loading", async () => {
  const vaultApi = memoryApiFixture();
  const durable = fakeDurable();
  let resolveDraft!: (draft: {
    key: string;
    revision: number;
    text: string;
    saved_at: string;
  }) => void;
  durable.getDraft = vi.fn(
    () =>
      new Promise<Awaited<ReturnType<DurableApi["getDraft"]>>>(
        (resolve) => (resolveDraft = resolve),
      ),
  );
  const { bots } = setup({ vaultApi, durable });
  let resolveChat!: (answer: {
    bot_id: string;
    state_revision: number;
    preview: PreparedProfilePreview;
  }) => void;
  bots.chat.mockImplementation(() => new Promise((resolve) => (resolveChat = resolve)));
  await settled();
  await openBots();
  await click("Planner");
  await settled();
  await act(async () => fireEvent.click(screen.getByText("Bot memory")));
  const ask = screen.getByRole("button", { name: "Ask Planner to change…" });
  await act(async () => {
    fireEvent.click(ask);
    fireEvent.click(ask);
  });
  expect(bots.chat).toHaveBeenCalledTimes(1);
  expect(ask).toHaveProperty("disabled", true);
  await act(async () =>
    resolveChat({
      bot_id: BOT,
      state_revision: 1,
      preview: {
        ...prepared,
        bot_memory: { bot_id: BOT, ref: `bot-memory/${BOT}`, routine: false },
      },
    }),
  );
  await waitFor(() => expect(resolveDraft).toBeTypeOf("function"));
  expect(ask).toHaveProperty("disabled", true);
  expect(durable.saves).toEqual([]);
  await act(async () => resolveDraft({ key: SESSION, revision: 0, text: "", saved_at: STAMP }));
  await settled();
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }).value).toContain(
    `bot-memory/${BOT}`,
  );
});

test("a Bot memory request without a server binding opens chat with the started-before-memory line", async () => {
  const vaultApi = memoryApiFixture();
  const { bots, socket } = setup({ vaultApi });
  bots.chat.mockResolvedValue({ bot_id: BOT, state_revision: 1, preview: prepared });
  await settled();
  await openBots();
  await click("Planner");
  await settled();
  await act(async () => fireEvent.click(screen.getByText("Bot memory")));
  await click("Ask Planner to change…");
  await settled();
  expect(screen.getByText(t("bots.memory.noBinding"))).toBeTruthy();
  expect(sessionStorage.getItem("viki.selected")).toBe(SESSION);
  expect(
    socket.sent.some(
      (message) => message.type === "session.open" && message.session_id === SESSION,
    ),
  ).toBe(true);
  expect(socket.sent.some((message) => message.type === "turn.send")).toBe(false);
});

test("current Bot activity reads memory only after the matching Bot chat opens", async () => {
  const vaultApi = memoryApiFixture();
  const { socket } = setup({ vaultApi });
  await settled();
  await openBots();
  await click("Planner");
  await click("Open conversation");
  await settled();
  expect(screen.getByRole("region", { name: "Bot activity" })).toBeTruthy();
  // Bot Home's Kanban count reads the same `entries` listing, so the memory read is the call the
  // Memory click adds, not the call that is already there.
  const readsBeforeMemory = vi.mocked(vaultApi.entries).mock.calls.length;
  await click("Memory");
  await settled();
  expect(screen.getByRole("dialog", { name: "Bot memory" })).toBeTruthy();
  expect(vi.mocked(vaultApi.entries).mock.calls.length).toBeGreaterThan(readsBeforeMemory);
  expect(vaultApi.entries).toHaveBeenLastCalledWith(
    FAKE_WORKSPACE_ID,
    undefined,
    expect.any(AbortSignal),
  );
  expect(socket.sent.some((message) => message.type === "turn.send")).toBe(false);
});

test("a Bot binding is reacquired after workspace away and back", async () => {
  // Lists a memory file, so any read of Bot memory (the dialog) would call `note`.
  const vaultApi = memoryFilesApi();
  const app = setup({ vaultApi });
  const shellStore = mountedShellStore(app.container);
  await settled();
  await openBots();
  await click("Planner");
  await click("Open conversation");
  await settled();
  expect(screen.getByRole("button", { name: "Memory" })).toBeTruthy();
  const original = app.shell.data.capabilities;
  const active = original.workspace.active;
  if (!active) throw new Error("The fixture has no active workspace");
  let resolveAway!: (answer: Awaited<ReturnType<BotsApi["list"]>>) => void;
  app.bots.list.mockResolvedValue({
    bots: [],
    scheduler: { state: "running", attended: true, paused: false },
  });
  app.bots.list.mockImplementationOnce(() => new Promise((resolve) => (resolveAway = resolve)));
  app.shell.data.capabilities = {
    ...original,
    workspace: { ...original.workspace, active: { ...active, id: SECOND, name: "Other vault" } },
  };
  await act(async () => shellStore.refreshCapabilities());
  await settled();
  expect(screen.queryByRole("button", { name: "Memory" })).toBeNull();
  app.shell.data.capabilities = original;
  await act(async () => shellStore.refreshCapabilities());
  await settled();
  expect(app.bots.list.mock.calls.length).toBeGreaterThanOrEqual(3);
  expect(screen.queryByRole("button", { name: "Memory" })).toBeNull();
  await act(async () =>
    resolveAway({
      bots: [bot],
      scheduler: { state: "running", attended: true, paused: false },
    }),
  );
  await settled();
  expect(screen.queryByRole("button", { name: "Memory" })).toBeNull();
  // The Kanban count remounts and lists the vault on each workspace change, so an `entries` tally
  // no longer measures memory reads; a memory file body only ever comes through `note`, which the
  // count never calls and the Memory dialog calls once it lists a file.
  expect(screen.queryByRole("dialog", { name: "Bot memory" })).toBeNull();
  expect(vaultApi.note).not.toHaveBeenCalled();
});

test("a workspace roundtrip during editor loading refuses the Bot memory request", async () => {
  const durable = fakeDurable();
  let resolveDraft!: (draft: {
    key: string;
    revision: number;
    text: string;
    saved_at: string;
  }) => void;
  durable.getDraft = vi.fn(
    () =>
      new Promise<Awaited<ReturnType<DurableApi["getDraft"]>>>(
        (resolve) => (resolveDraft = resolve),
      ),
  );
  const vaultApi = memoryApiFixture();
  const app = setup({ vaultApi, durable });
  const shellStore = mountedShellStore(app.container);
  app.bots.chat.mockResolvedValue({
    bot_id: BOT,
    state_revision: 1,
    preview: { ...prepared, bot_memory: { bot_id: BOT, ref: `bot-memory/${BOT}`, routine: false } },
  });
  await settled();
  await openBots();
  await click("Planner");
  await settled();
  await act(async () => fireEvent.click(screen.getByText("Bot memory")));
  await click("Ask Planner to change…");
  await waitFor(() => expect(resolveDraft).toBeTypeOf("function"));
  const original = app.shell.data.capabilities;
  const active = original.workspace.active;
  if (!active) throw new Error("The fixture has no active workspace");
  app.shell.data.capabilities = {
    ...original,
    workspace: { ...original.workspace, active: { ...active, id: SECOND, name: "Other vault" } },
  };
  await act(async () => shellStore.refreshCapabilities());
  app.shell.data.capabilities = original;
  await act(async () => shellStore.refreshCapabilities());
  await act(async () => resolveDraft({ key: SESSION, revision: 0, text: "", saved_at: STAMP }));
  await settled();
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }).value).toBe("");
  expect(durable.saves).toEqual([]);
  expect(durable.submissions).toEqual([]);
  expect(app.socket.sent.some((message) => message.type === "turn.send")).toBe(false);
});
