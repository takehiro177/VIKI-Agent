import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App, type AppProps } from "../../App";
import { fakeRest, fakeViki, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import { ModelConnectionsContext } from "../../clients/app/modelConnectionsApi";
import type { BotRow, BotsApi } from "../../clients/messaging/botsApi";
import type { ProfileSummary } from "../../clients/profiles/profileApi";
import { ProfileLaunchApiError } from "../../clients/profiles/profileLaunchApi";
import {
  BOT_HUES_KEY,
  BOT_ICONS_KEY,
  parseBotHues,
  parseBotIcons,
} from "../../components/Bots/botHues";
import { startTaskThreads } from "../../state/botTasks";
import { fakeDurable } from "../../testDurable";
import { FAKE_WORKSPACE_ID, fakeShellApi, settingsFixture } from "../../testShell";
import {
  BOT,
  bot,
  click,
  document,
  MEMORY_FILE,
  memoryFilesApi,
  mountThreadCards,
  ORDINARY,
  openBots,
  PROFILE,
  prepared,
  railBots,
  SECOND,
  SESSION,
  STAMP,
  settled,
  setup,
  sidebar,
  writableKanbanShell,
} from "./botsHarness";

// The real chain unless a test queues a stand-in (`chainStandIn`, the FX1 tests near the end).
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

test("creating a non-seat Bot patches bots.hues for its profile", async () => {
  const { bots, profiles, launch, shell } = setup();
  launch.capabilities = vi.fn(() => new Promise<never>(() => {}));
  profiles.get = vi.fn().mockResolvedValue({
    profile_id: PROFILE,
    revision: 1,
    current_revision: 1,
    state_revision: 1,
    created_at: STAMP,
    updated_at: STAMP,
    archived: false,
    document,
  });
  const scheduler = { state: "running" as const, attended: true, paused: false };
  bots.list.mockResolvedValue({ bots: [], scheduler });
  bots.create.mockImplementation(async () => {
    bots.list.mockResolvedValue({ bots: [bot], scheduler });
    return { bot, replayed: false };
  });
  await settled();
  await openBots();
  await click("Bot settings");
  await act(async () => fireEvent.click(screen.getByRole("button", { name: /^Planner — / })));
  await settled();
  await click("Use as Bot");
  await settled();
  expect(bots.create).toHaveBeenCalledWith(
    expect.any(String),
    PROFILE,
    1,
    FAKE_WORKSPACE_ID,
    expect.any(AbortSignal),
  );
  // Planner is not a seat name (botIconDesign.ts), so it is the hue assigner's to colour: the
  // only other Bot listed (itself) is no "other", so the least-used hue is BOT_HUES's first.
  expect(parseBotHues(shell.data.settings.effective[BOT_HUES_KEY])).toEqual({ [PROFILE]: "blue" });
});

test("Bots settings shows Bot color and picking Pink patches it", async () => {
  const { profiles, launch, shell } = setup();
  launch.capabilities = vi.fn(() => new Promise<never>(() => {}));
  profiles.get = vi.fn().mockResolvedValue({
    profile_id: PROFILE,
    revision: 1,
    current_revision: 1,
    state_revision: 1,
    created_at: STAMP,
    updated_at: STAMP,
    archived: false,
    document,
  });
  await settled();
  await openBots();
  await click("Planner");
  await click("Edit profile");
  await settled();
  expect(screen.getByText("Bot color")).toBeTruthy();
  const pink = screen.getByRole("radio", { name: "Pink" });
  await act(async () => fireEvent.click(pink));
  await settled();
  expect(parseBotHues(shell.data.settings.effective[BOT_HUES_KEY])).toEqual({ [PROFILE]: "pink" });
});

test("Bot settings renders its saved icon override on first load", async () => {
  window.sessionStorage.setItem("viki.view", JSON.stringify({ view: "bots" }));
  const settings = settingsFixture({ "onboarding.completed": true });
  const shell = fakeShellApi({
    settings: {
      ...settings,
      effective: { ...settings.effective, [BOT_ICONS_KEY]: JSON.stringify({ [PROFILE]: "door" }) },
    },
  });
  setup({ shell });
  await settled();
  await click("Bot settings");
  await settled();
  const profileList = within(screen.getByRole("navigation", { name: "Active profiles" }));
  const planner = profileList.getByRole("button", { name: /Planner.*revision 1/ });
  expect(planner.querySelector('.bot-icon[data-icon="door"]')).toBeTruthy();
});

test("Bots settings saves a selected Bot icon", async () => {
  const { profiles, launch, shell } = setup();
  launch.capabilities = vi.fn(() => new Promise<never>(() => {}));
  profiles.get = vi.fn().mockResolvedValue({
    profile_id: PROFILE,
    revision: 1,
    current_revision: 1,
    state_revision: 1,
    created_at: STAMP,
    updated_at: STAMP,
    archived: false,
    document,
  });
  await settled();
  await openBots();
  await click("Planner");
  await click("Edit profile");
  await settled();
  await click("Choose icon…");
  await act(async () => fireEvent.click(screen.getByRole("radio", { name: "Door" })));
  await click("Use icon");
  await settled();
  expect(parseBotIcons(shell.data.settings.effective[BOT_ICONS_KEY])).toEqual({
    [PROFILE]: "door",
  });
});

test.each([
  ["native", "claude-sonnet-4-5", "App default is claude-sonnet-4-5."],
  ["absent", undefined, "App default uses Claude Code's default for this profile."],
  [
    "connection-qualified",
    "viki-llm/00000000-0000-4000-8000-000000000009/custom-model",
    "App default uses Claude Code's default for this profile.",
  ],
])("Bot model help reflects the %s app default", async (_kind, defaultModel, help) => {
  const shell = fakeShellApi({
    settings: settingsFixture({
      "onboarding.completed": true,
      ...(defaultModel === undefined ? {} : { "chat.default_model": defaultModel }),
    }),
  });
  const { profiles, launch } = setup({ shell });
  launch.capabilities = vi.fn(() => new Promise<never>(() => {}));
  profiles.get = vi.fn().mockResolvedValue({
    profile_id: PROFILE,
    revision: 1,
    current_revision: 1,
    state_revision: 1,
    created_at: STAMP,
    updated_at: STAMP,
    archived: false,
    document,
  });
  await settled();
  await openBots();
  await click("Planner");
  await click("Edit profile");
  await settled();
  const modelField = screen.getByLabelText("Model");
  const helpId = modelField.getAttribute("aria-describedby");
  expect(helpId).toBeTruthy();
  expect(modelField.parentElement?.textContent).toContain(help);
});

test("Agents Profiles with Bots available keeps regular profile controls and no Bot look UI", async () => {
  window.sessionStorage.setItem("viki.view", JSON.stringify({ view: "agents" }));
  const { profiles, launch, container } = setup();
  launch.capabilities = vi.fn(() => new Promise<never>(() => {}));
  profiles.get = vi.fn().mockResolvedValue({
    profile_id: PROFILE,
    revision: 1,
    current_revision: 1,
    state_revision: 1,
    created_at: STAMP,
    updated_at: STAMP,
    archived: false,
    document,
  });
  await settled();
  expect(screen.getByRole("button", { name: "All Bots" })).toBeTruthy();
  const profileList = within(screen.getByRole("navigation", { name: "Active profiles" }));
  await act(async () =>
    fireEvent.click(profileList.getByRole("button", { name: /Planner.*revision 1/ })),
  );
  await settled();
  expect(container.querySelector('.profile-overview .avatar[data-accent="blue"]')).toBeTruthy();
  expect(screen.getByLabelText(/^Accent/)).toBeTruthy();
  expect(screen.queryByText("Look")).toBeNull();
  expect(screen.queryByText("Bot color")).toBeNull();
  expect(screen.queryByRole("button", { name: /Choose icon/ })).toBeNull();
  expect(screen.queryByText(/Connected models/)).toBeNull();
  expect(screen.queryByText(/^Project$/)).toBeNull();
});

test("a Bot-thread reply draws its own Bot icon, not just the Bot's chat bar", async () => {
  // mountThreadCards's saved thread carries no message yet; sending one through the thread's own
  // composer is the only path that gives a message a server-matchable turn (threadTurn reads the
  // live session, since a saved/loaded message is always `prompt: null`). This also exercises
  // `identityFor`, the same formula R5's mutant M1 guts, but for a thread entry rather than the
  // focused pane's own `chatIdentity`. While the turn runs, the log shows a status line (the
  // Bot's own face, no `renderTurn` call); the reply itself renders only once the turn ends.
  const { socket, launch, durable, container } = await mountThreadCards();
  // fakeViki auto-synchronizes a freshly opened session at the fixed GENERATION (fakes.ts); a
  // reply frame at any other generation is for a stale session and gets dropped.
  launch.prepare = vi.fn(async (_profile, _command, sessionId) => ({
    ...prepared,
    session_id: sessionId,
    generation: GENERATION,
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
      generation: GENERATION,
      request_id: "",
      seq: 1,
      data: { text: source.text, command: "", at: STAMP },
    });
    socket.receive({
      v: 2,
      type: "text.delta",
      session_id: input.session_id,
      generation: GENERATION,
      request_id: "",
      seq: 2,
      data: { block_id: "b1", text: "On it." },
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
  // Still running: a status line with the Bot's own face, not the reply itself.
  expect(container.querySelector(".bot-thread-reply")).toBeNull();
  expect(container.querySelector(".bot-thread-working .bot-face")).toBeTruthy();
  expect(container.querySelector(".bot-thread-working svg.bot-icon")).toBeTruthy();
  const usage = {
    input_tokens: 0,
    output_tokens: 0,
    cache_read_tokens: 0,
    cache_creation_tokens: 0,
  };
  await act(async () => {
    socket.receive({
      v: 2,
      type: "text.done",
      session_id: sessionId,
      generation: GENERATION,
      request_id: "",
      seq: 3,
      data: { block_id: "b1", text: "On it." },
    });
    socket.receive({
      v: 2,
      type: "turn.done",
      session_id: sessionId,
      generation: GENERATION,
      request_id: "",
      seq: 4,
      data: { status: "success", usage, context_percent: null, duration_ms: 1 },
    });
  });
  await settled();
  expect(container.querySelector(".bot-thread-reply svg.bot-icon")).toBeTruthy();
});

test("two non-seat creates in a row assign different hues and keep the first entry", async () => {
  const PROFILE2 = "00000000-0000-4000-8000-000000000006";
  const researcherIdentity = { ...document.identity, name: "Researcher" };
  const { bots, profiles, launch, shell } = setup();
  launch.capabilities = vi.fn(() => new Promise<never>(() => {}));
  profiles.list = vi.fn().mockResolvedValue([
    {
      profile_id: PROFILE,
      revision: 1,
      current_revision: 1,
      state_revision: 1,
      archived: false,
      created_at: STAMP,
      updated_at: STAMP,
      identity: document.identity,
      runtime: document.runtime,
      provenance: document.provenance,
    } satisfies ProfileSummary,
    {
      profile_id: PROFILE2,
      revision: 1,
      current_revision: 1,
      state_revision: 1,
      archived: false,
      created_at: STAMP,
      updated_at: STAMP,
      identity: researcherIdentity,
      runtime: document.runtime,
      provenance: document.provenance,
    } satisfies ProfileSummary,
  ]);
  profiles.get = vi.fn().mockImplementation((id) =>
    Promise.resolve({
      profile_id: id,
      revision: 1,
      current_revision: 1,
      state_revision: 1,
      created_at: STAMP,
      updated_at: STAMP,
      archived: false,
      document: id === PROFILE ? document : { ...document, identity: researcherIdentity },
    }),
  );
  const scheduler = { state: "running" as const, attended: true, paused: false };
  const bot2: BotRow = {
    ...bot,
    bot_id: SECOND,
    profile_id: PROFILE2,
    chat_session_id: SECOND,
    profile: { revision: 1, archived: false, identity: researcherIdentity },
  };
  bots.list.mockResolvedValue({ bots: [], scheduler });
  bots.create
    .mockImplementationOnce(async () => {
      bots.list.mockResolvedValue({ bots: [bot], scheduler });
      return { bot, replayed: false };
    })
    .mockImplementationOnce(async () => {
      bots.list.mockResolvedValue({ bots: [bot, bot2], scheduler });
      return { bot: bot2, replayed: false };
    });
  await settled();
  await openBots();
  await click("Bot settings");
  await act(async () => fireEvent.click(screen.getByRole("button", { name: /^Planner — / })));
  await settled();
  await click("Use as Bot");
  await settled();
  await click("Bot settings");
  await act(async () => fireEvent.click(screen.getByRole("button", { name: /^Researcher — / })));
  await settled();
  await click("Use as Bot");
  await settled();
  expect(bots.create).toHaveBeenCalledTimes(2);
  // Each assign reads bots.hues fresh (App.tsx's `read`, not a snapshot captured once): the
  // second assign's write keeps the first assign's entry instead of overwriting it away.
  expect(parseBotHues(shell.data.settings.effective[BOT_HUES_KEY])).toEqual({
    [PROFILE]: "blue",
    [PROFILE2]: "green",
  });
});

test("a Bot's thread-leg chat opened from the session list still draws its icon in Running work once left", async () => {
  // The selection effect resolves a session two ways: the Bot's own main chat (by
  // `chat_session_id` — also covered, redundantly, by `botsApi.list`'s own marking below, since
  // that is the same row), or — this case — a thread-leg session found through
  // `profileLaunchApi.inspect` plus `botsApi.threads`. Only that second branch's own
  // `markBotSession` call covers a thread-leg session; `botsApi.list` never sees it at all.
  const THREAD_LEG = "00000000-0000-4000-8000-000000000007";
  const { bots, launch, socket, container } = setup({
    rest: fakeRest({
      sessions: [sessionRow({ session_id: THREAD_LEG, title: "Thread leg chat" })],
    }),
  });
  launch.inspect = vi
    .fn()
    .mockImplementation((id) =>
      id === THREAD_LEG
        ? Promise.resolve({ ...prepared, session_id: THREAD_LEG })
        : Promise.reject(new ProfileLaunchApiError(404, "not_found")),
    );
  bots.threads.mockResolvedValue({
    bot_id: BOT,
    threads: [
      {
        session_id: THREAD_LEG,
        profile_revision: 1,
        created_at: STAMP,
        started: true,
        title: "Thread",
        archived: false,
      },
    ],
    has_more: false,
  });
  await settled();
  await act(async () =>
    fireEvent.click(sidebar().getByRole("button", { name: /^Thread leg chat/ })),
  );
  await settled();
  for (const seq of [1, 2]) {
    await act(async () =>
      socket.receive({
        v: 2,
        type: "vault.sessions",
        session_id: "",
        generation: "",
        request_id: "",
        seq,
        data: { live: [THREAD_LEG], others: [] },
      }),
    );
  }
  await act(async () => fireEvent.click(sidebar().getByRole("button", { name: "Capabilities" })));
  await act(async () => fireEvent.click(screen.getByRole("tab", { name: "Subagents" })));
  await settled();
  const running = within(screen.getByRole("region", { name: "Running work" }));
  expect(running.getByRole("button", { name: "Open" })).toBeTruthy();
  expect(container.querySelector(".session-organizer svg.bot-icon")).toBeTruthy();
});

test("after a fresh mount, a live Bot chat draws its icon in Running work once the Bots list has loaded", async () => {
  // No chat is ever opened here: the only source for this session's Bot binding is `botsApi`'s
  // own `list` wrapping marking every row's `chat_session_id`, triggered by opening Bots (which
  // fetches the roster) with nothing else touching `botSessions`.
  const { socket, container } = setup();
  await settled();
  await openBots();
  await settled();
  for (const seq of [1, 2]) {
    await act(async () =>
      socket.receive({
        v: 2,
        type: "vault.sessions",
        session_id: "",
        generation: "",
        request_id: "",
        seq,
        data: { live: [SESSION], others: [] },
      }),
    );
  }
  await act(async () => fireEvent.click(sidebar().getByRole("button", { name: "Capabilities" })));
  await act(async () => fireEvent.click(screen.getByRole("tab", { name: "Subagents" })));
  await settled();
  const running = within(screen.getByRole("region", { name: "Running work" }));
  expect(running.getByRole("button", { name: "Open" })).toBeTruthy();
  expect(container.querySelector(".session-organizer svg.bot-icon")).toBeTruthy();
});

const CONNECTION_REF = "viki-llm/11111111-2222-4333-8444-555555555555/gpt-x";

async function sendToLabel(
  connections: readonly { model_ref: string; name: string; model: string }[],
) {
  const rest = fakeRest({ sessions: [sessionRow({ session_id: "s1", title: "Foo" })] });
  const { viki, socket } = fakeViki();
  const list = vi.fn().mockResolvedValue({ revision: 1, default_model: null, connections });
  const { container } = render(
    <ModelConnectionsContext.Provider value={{ list } as never}>
      <App
        durable={fakeDurable()}
        viki={viki}
        rest={rest}
        assets={{ upload: () => new Promise(() => {}), read: () => new Promise(() => {}) }}
      />
    </ModelConnectionsContext.Provider>,
  );
  act(() => socket.open());
  const row = await waitFor(() => {
    const found = container.querySelector<HTMLElement>('[data-session-id="s1"]');
    if (!found) throw new Error("no row s1");
    return found;
  });
  await act(async () => fireEvent.click(row));
  act(() =>
    socket.receive({
      v: 2,
      generation: GENERATION,
      request_id: "",
      type: "session.started",
      session_id: "s1",
      seq: 1,
      data: {
        model: CONNECTION_REF,
        mode: "auto",
        effort: "high",
        commands: [],
        agents: [],
        models: [],
        cli_version: "2.1.259",
        resumed: false,
      },
    }),
  );
  await settled();
  return container;
}

test("Send to names a pinned connection and its model, never the raw ref", async () => {
  const container = await sendToLabel([
    { model_ref: CONNECTION_REF, name: "Work gateway", model: "gpt-x" },
  ]);
  expect(
    container.querySelector(`[aria-label='Claude · Work gateway · gpt-x · "Foo"']`),
  ).not.toBeNull();
  expect(container.innerHTML).not.toContain("viki-llm/");
});

test("Send to shows only the model for a removed connection, never the raw ref", async () => {
  const container = await sendToLabel([]);
  expect(container.querySelector(`[aria-label='Claude · gpt-x · "Foo"']`)).not.toBeNull();
  expect(container.innerHTML).not.toContain("viki-llm/");
});

async function openBotChat() {
  await settled();
  await openBots();
  await click("Planner");
  await click("Open conversation");
  await settled();
}

test("the Bot chat header Memory button opens the memory dialog with the editor opener", async () => {
  const { socket } = setup({ vaultApi: memoryFilesApi() });
  await openBotChat();
  await click("Memory");
  await settled();
  expect(screen.getByRole("dialog", { name: "Bot memory" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Open in VS Code" })).toBeNull();
  expect(socket.sent).not.toContainEqual(
    expect.objectContaining({ type: "open.vault", path: MEMORY_FILE }),
  );
});

test("a Codex Bot chat shows memory files without offering Edit", async () => {
  const { bots } = setup({
    vaultApi: memoryFilesApi(),
    rest: fakeRest({
      sessions: [sessionRow({ session_id: SESSION, provider: "codex", bot: true })],
    }),
  });
  bots.chat.mockResolvedValue({
    bot_id: BOT,
    state_revision: 1,
    preview: { ...prepared, runtime: "codex" },
  });
  await openBotChat();
  await click("Memory");
  await settled();
  const dialog = screen.getByRole("dialog", { name: "Bot memory" });
  expect(within(dialog).getByText("old line")).toBeTruthy();
  expect(within(dialog).queryByRole("button", { name: "Edit" })).toBeNull();
});

test("the Bot chat header offers Memory only with a memory-capable Bot workspace", async () => {
  setup();
  await openBotChat();
  expect(screen.getByRole("button", { name: "Settings for Planner" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Memory" })).toBeNull();
});

test("Save from a Bot chat appends the replacement request to that chat's unsent draft", async () => {
  const { socket } = setup({ vaultApi: memoryFilesApi() });
  await openBotChat();
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: "my own words" },
  });
  await settled();
  await click("Memory");
  await settled();
  await click("Edit");
  fireEvent.change(screen.getByRole("textbox", { name: "New text of this file" }), {
    target: { value: "new line\n" },
  });
  await click("Save");
  await settled();
  const draft = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }).value;
  expect(draft.startsWith("my own words\n\n")).toBe(true);
  expect(draft).toContain(MEMORY_FILE);
  expect(draft).toContain("new line");
  expect(socket.sent.some((message) => message.type === "turn.send")).toBe(false);
});

test("the Bots page memory viewer omits external editors", async () => {
  const { socket } = setup({ vaultApi: memoryFilesApi() });
  await settled();
  await openBots();
  await click("Planner");
  await settled();
  await click("View memory");
  await settled();
  expect(screen.queryByRole("button", { name: "Open in VS Code" })).toBeNull();
  expect(socket.sent).not.toContainEqual(
    expect.objectContaining({ type: "open.vault", path: MEMORY_FILE }),
  );
});

async function editMemoryAndSave(text: string) {
  await click("Memory");
  await settled();
  await click("Edit");
  fireEvent.change(screen.getByRole("textbox", { name: "New text of this file" }), {
    target: { value: text },
  });
  await click("Save");
  await settled();
}

test("Save during a pending send leaves the chat's draft unchanged and shows the error", async () => {
  sessionStorage.setItem(
    `viki.editor.pending.${SESSION}`,
    JSON.stringify({
      command_id: SECOND,
      session_id: SESSION,
      generation: prepared.generation,
      draft_revision: 1,
    }),
  );
  const durable = fakeDurable();
  durable.drafts.set(SESSION, { key: SESSION, revision: 1, text: "already sent", saved_at: STAMP });
  const { socket } = setup({ vaultApi: memoryFilesApi(), durable });
  await openBotChat();
  await editMemoryAndSave("new line\n");
  const dialog = screen.getByRole("dialog", { name: "Bot memory" });
  expect(within(dialog).getByRole("alert").textContent).toContain("could not be prepared");
  expect(within(dialog).getByRole("textbox", { name: "New text of this file" })).toBeTruthy();
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }).value).toBe(
    "already sent",
  );
  expect(durable.saves).toEqual([]);
  expect(socket.sent.some((message) => message.type === "turn.send")).toBe(false);
});

test("Save refuses a request that would take the chat's unsent draft past the draft limit", async () => {
  const durable = fakeDurable();
  const unsent = "x".repeat(700_000);
  durable.drafts.set(SESSION, { key: SESSION, revision: 1, text: unsent, saved_at: STAMP });
  setup({ vaultApi: memoryFilesApi(), durable });
  await openBotChat();
  // Under the limit alone, over it once joined to the unsent draft.
  await editMemoryAndSave("y".repeat(400_000));
  const dialog = screen.getByRole("dialog", { name: "Bot memory" });
  expect(within(dialog).getByRole("alert").textContent).toContain("could not be prepared");
  expect(
    within(dialog).getByRole<HTMLTextAreaElement>("textbox", { name: "New text of this file" })
      .value,
  ).toHaveLength(400_000);
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }).value).toBe(unsent);
  expect(durable.saves).toEqual([]);
});

test("Save does not edit the draft of a chat that was left while its editor loaded", async () => {
  const durable = fakeDurable();
  const loadDraft = durable.getDraft.bind(durable);
  let release!: () => void;
  // The chat's editor load stays pending, so Save waits inside `editors.ensure`.
  let hold = true;
  durable.getDraft = vi.fn(async (key: string) => {
    if (hold && key === SESSION) await new Promise<void>((resolve) => (release = resolve));
    return loadDraft(key);
  });
  const { socket } = setup({
    vaultApi: memoryFilesApi(),
    durable,
    rest: fakeRest({
      sessions: [sessionRow({ session_id: ORDINARY, title: "Previous conversation" })],
    }),
  });
  await openBotChat();
  await editMemoryAndSave("new line\n");
  await waitFor(() => expect(release).toBeTypeOf("function"));
  await click("Cancel");
  await click("Close");
  await act(async () =>
    fireEvent.click(sidebar().getByRole("button", { name: /^Previous conversation/ })),
  );
  await settled();
  await act(async () => release());
  await settled();
  hold = false;
  await openBots();
  await click("Planner");
  await click("Open conversation");
  await settled();
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }).value).toBe("");
  expect(durable.saves).toEqual([]);
  expect(socket.sent.some((message) => message.type === "turn.send")).toBe(false);
});

test("Save on the Bots page opens a task thread whose unsent draft holds the replacement request", async () => {
  const { launch, socket } = setup({ vaultApi: memoryFilesApi() });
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
  await click("View memory");
  await settled();
  await click("Edit");
  fireEvent.change(screen.getByRole("textbox", { name: "New text of this file" }), {
    target: { value: "new line" },
  });
  await click("Save");
  await settled();
  const draft = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }).value;
  expect(draft).toContain(MEMORY_FILE);
  expect(draft).toContain("new line");
  expect(sessionStorage.getItem("viki.selected")).not.toBe(SESSION);
  expect(socket.sent.some((message) => message.type === "turn.send")).toBe(false);
});

test("a Bots-page Save whose draft cannot be read stays on the page with the typed text, and a second Save places it once", async () => {
  const durable = fakeDurable();
  const loadDraft = durable.getDraft.bind(durable);
  let failDrafts = true;
  durable.getDraft = vi.fn(async (key: string) => {
    if (failDrafts && key !== SESSION) throw new Error("unavailable");
    return loadDraft(key);
  });
  const { launch, socket } = setup({ vaultApi: memoryFilesApi(), durable });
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
  await click("View memory");
  await settled();
  await click("Edit");
  fireEvent.change(screen.getByRole("textbox", { name: "New text of this file" }), {
    target: { value: "typed line" },
  });
  await click("Save");
  await settled();

  const dialog = screen.getByRole("dialog", { name: "Bot memory" });
  expect(within(dialog).getByRole("alert").textContent).toContain("could not be prepared");
  expect(
    within(dialog).getByRole<HTMLTextAreaElement>("textbox", { name: "New text of this file" })
      .value,
  ).toBe("typed line");
  expect(screen.queryByRole("textbox", { name: "Message" })).toBeNull();

  failDrafts = false;
  await click("Save");
  await settled();
  expect(launch.prepare).toHaveBeenCalledTimes(2);
  const [first, second] = vi.mocked(launch.prepare).mock.calls;
  // The retry reuses the command and the thread the refused Save prepared.
  expect(second?.slice(0, 3)).toEqual(first?.slice(0, 3));
  const draft = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }).value;
  expect(draft.split("typed line")).toHaveLength(2);
  expect(draft).toContain(MEMORY_FILE);
  expect(socket.sent.some((message) => message.type === "turn.send")).toBe(false);
});

const APP_REF = `${BOT}/MEMORY.md`;
const APP_FOLDER = `/data/bot-memory/${FAKE_WORKSPACE_ID}/${BOT}`;
const OPEN_APP_MEMORY = {
  type: "open.bot_memory",
  workspace_id: FAKE_WORKSPACE_ID,
  path: APP_REF,
};
function inPolicy(policy: "protected" | "existing_readonly") {
  return (api: BotsApi) => {
    const row: BotRow = { ...bot, workspace: { name: "My notes", policy, active: true } };
    vi.mocked(api.list).mockResolvedValue({
      bots: [row],
      scheduler: { state: "running", attended: true, paused: false },
    });
    vi.mocked(api.get).mockResolvedValue({
      bot: row,
      chat_status: { state: "prepared", blockers: [] },
    });
  };
}

test.each(["protected", "existing_readonly"] as const)(
  "a %s vault's Bots page reads memory through the app-kept reader and opens its listing ref",
  async (policy) => {
    const vaultApi = memoryFilesApi();
    const appMemoryApi = memoryFilesApi(APP_REF, APP_FOLDER);
    const { socket } = setup({ vaultApi, appMemoryApi }, inPolicy(policy), policy);
    await settled();
    await openBots();
    await click("Planner");
    await settled();
    await click("View memory");
    await settled();
    expect(appMemoryApi.entries).toHaveBeenCalledWith(
      FAKE_WORKSPACE_ID,
      undefined,
      expect.any(AbortSignal),
    );
    expect(vaultApi.note).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Open in Vault" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Open in VS Code" })).toBeNull();
    expect(socket.sent).not.toContainEqual(expect.objectContaining(OPEN_APP_MEMORY));
    expect(socket.sent.some((message) => message.type === "open.vault")).toBe(false);
    expect(socket.sent.some((message) => message.type === "turn.send")).toBe(false);
  },
);

test("a protected vault's Bot chat header Memory reads the app-kept area, opened twice", async () => {
  const vaultApi = memoryFilesApi();
  const appMemoryApi = memoryFilesApi(APP_REF, APP_FOLDER);
  const { socket } = setup({ vaultApi, appMemoryApi }, inPolicy("protected"), "protected");
  await openBotChat();
  await click("Memory");
  await settled();
  expect(screen.getByRole("dialog", { name: "Bot memory" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Open in Vault" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Open in VS Code" })).toBeNull();
  expect(socket.sent).not.toContainEqual(expect.objectContaining(OPEN_APP_MEMORY));
  await click("Close");
  await click("Memory");
  await settled();
  expect(screen.getByRole("dialog", { name: "Bot memory" })).toBeTruthy();
  expect(appMemoryApi.entries).toHaveBeenCalled();
  // The window's Kanban count lists the vault through `entries`; a memory body only ever comes
  // through `note`, which the count never calls.
  expect(vaultApi.note).not.toHaveBeenCalled();
  expect(socket.sent.some((message) => message.type === "turn.send")).toBe(false);
});

test("an ordinary vault keeps reading memory through the vault client", async () => {
  const vaultApi = memoryFilesApi();
  const appMemoryApi = memoryFilesApi(APP_REF, APP_FOLDER);
  const { socket } = setup({ vaultApi, appMemoryApi });
  await settled();
  await openBots();
  await click("Planner");
  await settled();
  await click("View memory");
  await settled();
  expect(vaultApi.entries).toHaveBeenCalled();
  expect(appMemoryApi.entries).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Open in VS Code" })).toBeNull();
  expect(socket.sent).not.toContainEqual(
    expect.objectContaining({ type: "open.vault", path: MEMORY_FILE }),
  );
});

test("a Bot whose workspace policy differs from the active vault's reads no memory", async () => {
  const vaultApi = memoryFilesApi();
  const appMemoryApi = memoryFilesApi(APP_REF, APP_FOLDER);
  setup({ vaultApi, appMemoryApi }, inPolicy("protected"));
  await openBotChat();
  expect(screen.queryByRole("button", { name: "Memory" })).toBeNull();
  expect(screen.queryByRole("button", { name: "View memory" })).toBeNull();
  // The Kanban count lists the active vault on its own, so `note` (a memory body) is the read that
  // must not happen.
  expect(vaultApi.note).not.toHaveBeenCalled();
  expect(appMemoryApi.entries).not.toHaveBeenCalled();
});

test("asking a protected vault's Bot to change memory appends its absolute folder, sending nothing", async () => {
  const { bots, socket } = setup(
    { appMemoryApi: memoryFilesApi(APP_REF, APP_FOLDER) },
    inPolicy("protected"),
    "protected",
  );
  bots.chat.mockResolvedValue({
    bot_id: BOT,
    state_revision: 1,
    preview: { ...prepared, bot_memory: { bot_id: BOT, path: APP_FOLDER, routine: false } },
  });
  await settled();
  await openBots();
  await click("Planner");
  await settled();
  await act(async () => fireEvent.click(screen.getByText("Bot memory")));
  await click("Ask Planner to change…");
  await settled();
  expect(bots.chat).toHaveBeenCalledTimes(1);
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }).value).toContain(
    APP_FOLDER,
  );
  expect(socket.sent.some((message) => message.type === "turn.send")).toBe(false);
});

// FX1: a started list split runs to its end whatever the window shows, changes only the draft it
// was read from, and holds that chat's own Send until it ends. The chain is a stand-in
// (`chainStandIn`): each real task thread costs App renders these tests do not need.
const TASK_LIST = "- one\n- two\n- three";
const messageBox = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });

/** Opens the Bot's main chat from its row in the left rail, one click. */
async function openStripBotChat() {
  await settled();
  await act(async () => fireEvent.click(railBots().getByRole("button", { name: "Open Planner" })));
  await settled();
}

/** The Bot's main chat with room for 5 task threads and `text` typed in its box. */
async function openSplitDraft(text: string, over: Partial<AppProps> = {}) {
  const durable = fakeDurable();
  const app = setup({
    shell: writableKanbanShell(true, { "bots.max_tasks": 5 }),
    durable,
    ...over,
  });
  await openStripBotChat();
  fireEvent.change(messageBox(), { target: { value: text } });
  await settled();
  return { ...app, durable };
}

/** The next `startTaskThreads` call, reading its signal the way the real chain does: checked
 * before each message, which then starts (recorded in `started`) unless it is message `failAt`;
 * message `holdAt` waits for `release` first, as one still preparing. Both count from 0. */
function chainStandIn({ holdAt, failAt }: { holdAt?: number; failAt?: number } = {}) {
  const started: string[] = [];
  let release!: () => void;
  const held = new Promise<void>((resolve) => (release = resolve));
  vi.mocked(startTaskThreads).mockImplementationOnce(async (_deps, _bot, messages, signal) => {
    const ids: string[] = [];
    for (const [index, message] of messages.entries()) {
      if (signal.aborted) return { started: ids, failed: "cancelled" };
      if (index === holdAt) await held;
      if (index === failAt) return { started: ids, failed: "unavailable" };
      started.push(message);
      ids.push(`thread-${index}`);
    }
    return { started: ids, failed: null };
  });
  return { started, release: () => release() };
}

test("a list split that starts every thread clears the draft it was read from", async () => {
  await openSplitDraft(TASK_LIST);
  const chain = chainStandIn();
  await click("Send as 3 task threads");
  expect(await screen.findByText("Started 3 task threads.")).toBeTruthy();
  expect(chain.started).toEqual(["one", "two", "three"]);
  expect(messageBox().value).toBe("");
});

test("a list split that stops partway leaves only the items not started in the draft", async () => {
  await openSplitDraft(TASK_LIST);
  chainStandIn({ failAt: 1 });
  await click("Send as 3 task threads");
  expect(
    await screen.findByText("Started 1 of 3 task threads; the rest did not start."),
  ).toBeTruthy();
  expect(messageBox().value).toBe("- two\n- three");
  expect(screen.getByRole("button", { name: "Send as 2 task threads" })).toBeTruthy();
});

test("text typed while a list split runs stays in the draft once it ends", async () => {
  await openSplitDraft(TASK_LIST);
  const chain = chainStandIn({ holdAt: 1 });
  await click("Send as 3 task threads");
  const typed = `${TASK_LIST}\n\nAnd one note of my own.`;
  fireEvent.change(messageBox(), { target: { value: typed } });
  await act(async () => chain.release());
  expect(await screen.findByText("Started 3 task threads.")).toBeTruthy();
  expect(messageBox().value).toBe(typed);
});

test("selecting another chat while a list split runs neither cuts nor repeats it", async () => {
  await openSplitDraft(TASK_LIST, {
    rest: fakeRest({
      sessions: [sessionRow({ session_id: ORDINARY, title: "Previous conversation" })],
    }),
  });
  const chain = chainStandIn({ holdAt: 1 });
  await click("Send as 3 task threads");
  // The owner looks at another chat (the offer unmounts), then comes back while it still runs.
  await act(async () =>
    fireEvent.click(sidebar().getByRole("button", { name: /^Previous conversation/ })),
  );
  await settled();
  expect(screen.queryByRole("button", { name: "Send as 3 task threads" })).toBeNull();
  await openStripBotChat();
  expect(
    screen.getByRole<HTMLButtonElement>("button", { name: "Send as 3 task threads" }).disabled,
  ).toBe(true);
  await act(async () => chain.release());
  await settled();
  expect(chain.started).toEqual(["one", "two", "three"]);
  expect(messageBox().value).toBe("");
  expect(screen.queryByRole("button", { name: /^Send as/ })).toBeNull();
});

test("the chat's own Send does nothing while its list split runs", async () => {
  const app = await openSplitDraft(TASK_LIST);
  const chain = chainStandIn({ holdAt: 1 });
  await click("Send as 3 task threads");
  await act(async () => fireEvent.keyDown(messageBox(), { key: "Enter" }));
  await settled();
  expect(app.container.querySelector<HTMLButtonElement>(".composer-submit")?.disabled).toBe(true);
  expect(app.container.querySelector(".composer-blocked")?.textContent).toBe("Sending…");
  await act(async () => chain.release());
  await settled();
  expect(chain.started).toEqual(["one", "two", "three"]);
  expect(app.durable.submissions).toEqual([]);
  expect(app.socket.sent.some((message) => message.type === "turn.send")).toBe(false);
});
