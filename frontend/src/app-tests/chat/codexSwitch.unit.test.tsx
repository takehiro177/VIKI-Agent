import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App, type AppProps } from "../../App";
import { fakeRest, fakeViki, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import type { AccountApi, AccountStatus, AskedAccountApi } from "../../clients/app/accountApi";
import type { RootsApi, SessionRootJson } from "../../clients/code/rootsApi";
import { createFakeDecisionLoopApi, decisionLoopExamples } from "../../clients/decisionLoop/fake";
import type { NativeCatalog } from "../../clients/profiles/nativeAssetsApi";
import { ProfileLaunchApiError } from "../../clients/profiles/profileLaunchApi";
import type { Envelope, EventMap, SessionRow } from "../../protocol";
import * as EditorModule from "../../state/editors";
import { noteRoot, resetRoots } from "../../state/sessionRoots";
import { fakeDurable } from "../../testDurable";
import { HANG_GUARD_MS, TEST_HANG_GUARD_MS } from "../../testing/hangGuard";
import {
  capabilitiesFixture,
  fakeShellApi,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../testShell";

const ID = "33333333-3333-4333-8333-333333333333";
const MODELS = [
  {
    value: "gpt-a",
    label: "GPT A",
    description: "",
    is_default: true,
    reasoning_efforts: ["low", "high"],
    default_reasoning_effort: "low",
  },
  {
    value: "gpt-b",
    label: "GPT B",
    description: "",
    is_default: false,
    reasoning_efforts: ["medium", "max"],
    default_reasoning_effort: "medium",
  },
];

afterEach(() => {
  cleanup();
  resetRoots();
  vi.restoreAllMocks();
  window.sessionStorage.clear();
});

function readyProvider(): AskedAccountApi {
  return {
    status: async () => ({ state: "ready", models: MODELS, login_pending: false }),
    limits: async () => null,
    startLogin: vi.fn(),
    cancelLogin: vi.fn(),
  };
}

function mount(
  api: AskedAccountApi,
  sessions: SessionRow[] = [],
  claudeReady = true,
  limitsApi?: AccountApi,
  tools: Pick<
    AppProps,
    | "accountApis"
    | "assets"
    | "inventoryApi"
    | "decisionApi"
    | "nativeAssetsApi"
    | "shell"
    | "mcpServersApi"
    | "profileLaunchApi"
    | "rootsApi"
    | "sessionPrefsApi"
  > = {},
) {
  const { viki, socket } = fakeViki();
  const durable = fakeDurable();
  const { container } = render(
    <App
      viki={viki}
      rest={fakeRest({ sessions })}
      durable={durable}
      organization={{ list: async () => [], patch: vi.fn(), remove: vi.fn() }}
      accountApis={{ codex: api, ...(limitsApi ? { claude: limitsApi } : {}) }}
      shell={fakeShellApi({
        capabilities: capabilitiesFixture({
          features: { codex: true },
          ...(claudeReady ? {} : { provider: { cli: "missing", can_start: false } }),
        }),
        settings: settingsFixture({ "onboarding.completed": true }),
      })}
      {...tools}
    />,
  );
  act(() => socket.open());
  return { container, socket, durable, viki };
}

test(
  "New session keeps each draft, agent and first-turn choices in its own tab",
  async () => {
    const wait = { timeout: HANG_GUARD_MS };
    const save = vi.fn(async () => ({ model: "sonnet", effort: "max" }));
    const { container, socket, durable } = mount(readyProvider(), [], true, undefined, {
      profileLaunchApi: {
        capabilities: vi.fn(),
        models: vi.fn().mockResolvedValue({ models: [] }),
        prepare: vi.fn(),
        inspect: async () => {
          throw new ProfileLaunchApiError(404, "not_found");
        },
      },
      sessionPrefsApi: { get: async () => ({ model: null, effort: "high" }), save },
    });
    const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
    const type = (value: string) => fireEvent.change(box(), { target: { value } });
    const chip = () => container.querySelector(".model-chip") as HTMLElement;
    const pick = (choice: string) => {
      fireEvent.click(chip());
      fireEvent.click(within(screen.getByRole("menu")).getByText(choice));
    };
    const tab = (name: string) => screen.getByRole("tab", { name });
    await waitFor(() => expect(chip()?.textContent).toContain("high"), wait);
    type("First Claude prompt");
    pick("sonnet");
    pick("max");
    fireEvent.click(screen.getByText("New session"));
    expect(box().value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Agent: Claude Code" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Codex" }));
    await waitFor(() => expect(chip()?.textContent).toContain("low"), wait);
    pick("GPT B");
    pick("max");
    type("Second Codex prompt");
    fireEvent.click(screen.getByText("New session"));
    expect(tab("Draft 3").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel", { name: "Draft 3" }).id).toBe(
      tab("Draft 3").getAttribute("aria-controls"),
    );
    expect(box().value).toBe("");
    fireEvent.click(tab("Draft 1"));
    expect(box().value).toBe("First Claude prompt");
    await waitFor(() => expect(chip()?.textContent).toContain("sonnet · max"), wait);
    fireEvent.click(tab("Draft 2"));
    expect(box().value).toBe("Second Codex prompt");
    expect(screen.getByRole("button", { name: "Agent: Codex" })).toBeTruthy();
    await waitFor(() => expect(chip()?.textContent).toContain("GPT B · max"), wait);
    expect(socket.sent.some((message) => message.type === "session.open")).toBe(false);
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(durable.submissions).toHaveLength(1), wait);
    expect(socket.sent.filter((message) => message.type === "session.open")).toEqual([
      expect.objectContaining({
        provider: "codex",
        expected_model: "gpt-b",
        expected_effort: "max",
      }),
    ]);
    expect(
      within(screen.getByRole("tablist", { name: "Sessions" })).getAllByRole("tab"),
    ).toHaveLength(3);
    fireEvent.click(tab("Draft 1"));
    await waitFor(() => expect(chip()?.textContent).toContain("sonnet · max"), wait);
    expect(box().value).toBe("First Claude prompt");
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(durable.submissions).toHaveLength(2), wait);
    expect(save).toHaveBeenCalledExactlyOnceWith(expect.any(String), {
      model: "sonnet",
      effort: "max",
    });
    expect([...durable.commands.values()].map((command) => command.text)).toEqual([
      "Second Codex prompt",
      "First Claude prompt",
    ]);
    fireEvent.click(tab("Draft 3"));
    expect(box().value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Close: Draft 3" }));
    expect(screen.queryByRole("tab", { name: "Draft 3" })).toBeNull();
    expect(socket.sent.filter((message) => message.type === "session.open")).toHaveLength(2);
  },
  TEST_HANG_GUARD_MS,
);

test("a new Copilot chat uses its own models, thinking levels and permission mode", async () => {
  const copilot = {
    ...readyProvider(),
    status: async (): Promise<AccountStatus> => ({
      state: "ready",
      models: MODELS.map((model) => ({ ...model, label: `Copilot ${model.label}` })),
      login_pending: false,
    }),
    limits: vi.fn(async () => null),
  };
  const codex = readyProvider();
  const { container, socket, durable } = mount(codex, [], true, undefined, {
    accountApis: { codex, copilot },
    shell: fakeShellApi({
      capabilities: capabilitiesFixture({ features: { codex: true, copilot: true } }),
      settings: settingsFixture({ "onboarding.completed": true }),
    }),
  });
  const chip = () => container.querySelector(".model-chip") as HTMLElement;
  const mode = () => container.querySelector(".mode-chip") as HTMLElement;
  fireEvent.click(await screen.findByRole("button", { name: "Agent: Claude Code" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "GitHub Copilot" }));
  await waitFor(() => expect(chip()?.textContent).toContain("CLI default · low"));
  expect(mode().textContent).toContain("Ask");
  fireEvent.click(mode());
  const modes = within(screen.getByRole("menu"));
  for (const label of ["Ask", "Accept edits", "Auto", "Full access"]) {
    expect(modes.getByText(label)).toBeTruthy();
  }
  fireEvent.click(modes.getByText("Accept edits"));
  fireEvent.click(chip());
  const models = within(screen.getByRole("menu"));
  expect(models.getByText("Copilot GPT A")).toBeTruthy();
  expect(models.queryByText("GPT B")).toBeNull();
  fireEvent.click(models.getByText("Copilot GPT B"));
  fireEvent.click(chip());
  const levels = within(screen.getByRole("menu"));
  expect(levels.queryByText("high")).toBeNull();
  fireEvent.click(levels.getByText("max"));
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: "Use Copilot" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  const sessionId = await waitFor(() => {
    const pick = socket.sent.find((message) => message.type === "session.set_mode");
    expect(pick).toMatchObject({ mode: "accept_edits", generation: GENERATION });
    return String(pick?.session_id);
  });
  expect(durable.submissions).toHaveLength(0);
  act(() => {
    socket.receive({
      ...frame(1, "status", { state: "idle", mode: "accept_edits" }),
      session_id: sessionId,
    });
  });
  await waitFor(() => expect(durable.submissions).toHaveLength(1));
  expect(socket.sent.filter((message) => message.type === "session.open")).toEqual([
    expect.objectContaining({
      session_id: sessionId,
      provider: "copilot",
      expected_model: "gpt-b",
      expected_effort: "max",
    }),
  ]);
  expect(copilot.limits).not.toHaveBeenCalled();
});

test("a draft with text stays closed once its tab is closed", async () => {
  mount(readyProvider(), [sessionRow({ session_id: ID, title: "Existing chat" })]);
  const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  const tabs = () => screen.queryAllByRole("tab", { name: /^Draft/ });
  const closeDraft = () =>
    fireEvent.click(screen.getAllByRole("button", { name: /^Close: Draft/ }).at(-1) as HTMLElement);
  const write = (value: string) => fireEvent.change(box(), { target: { value } });
  await screen.findByRole("button", { name: "Agent: Claude Code" });

  // The only tab.
  fireEvent.click(screen.getByText("New session"));
  write("only");
  closeDraft();
  expect(tabs()).toHaveLength(0);
  expect(box().value).toBe("");

  // Beside another draft.
  fireEvent.click(screen.getByText("New session"));
  write("first");
  fireEvent.click(screen.getByText("New session"));
  write("second");
  expect(tabs()).toHaveLength(2);
  closeDraft();
  expect(tabs()).toHaveLength(1);
  expect(box().value).toBe("first");

  // Beside a chat.
  fireEvent.click(screen.getByText("Existing chat"));
  fireEvent.click(tabs()[0] as HTMLElement);
  closeDraft();
  expect(tabs()).toHaveLength(0);
  expect(screen.getByRole("button", { name: "Close: Existing chat" })).toBeTruthy();
});

test("closing another chat restores the unsent draft and its agent", async () => {
  const { durable } = mount(readyProvider(), [
    sessionRow({ session_id: ID, title: "Existing chat" }),
  ]);
  fireEvent.click(await screen.findByRole("button", { name: "Agent: Claude Code" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Codex" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: "Keep this draft" },
  });
  fireEvent.click(screen.getByText("Existing chat"));
  fireEvent.click(await screen.findByRole("button", { name: "Close: Existing chat" }));
  expect(screen.getByRole("button", { name: "Agent: Codex" })).toBeTruthy();
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }).value).toBe(
    "Keep this draft",
  );
  expect(durable.submissions).toHaveLength(0);
});

test("a continuation waits for its project and keeps its worktree on a partial list", async () => {
  const record = vi.fn(async (root: SessionRootJson) => root);
  const rootsApi: RootsApi = {
    roots: async () => ({ roots: [], truncated: true }),
    worktrees: async () => ({ worktrees: [], truncated: false }),
    record,
    create: vi.fn(),
    remove: vi.fn(),
    cleanup: vi.fn(),
    restore: vi.fn(),
    archives: vi.fn(),
  };
  const { durable, socket } = mount(
    readyProvider(),
    [sessionRow({ session_id: ID, title: "Project chat", provider: "codex" })],
    true,
    undefined,
    { rootsApi },
  );
  fireEvent.click(await screen.findByText("Project chat", { selector: "span" }));
  receiveCodexTurn(socket);
  fireEvent.click(await screen.findByRole("button", { name: "Agent: Codex" }));
  const next = () => screen.getByRole("menuitem", { name: /Continue with Claude Code/ });
  expect(next().getAttribute("aria-disabled")).toBe("true");
  expect(next().textContent).toContain("confirm this chat’s folder");
  const project = { workspace_id: crypto.randomUUID(), worktree_id: crypto.randomUUID() };
  act(() => noteRoot({ session_id: ID, ...project }));
  fireEvent.click(next());
  await screen.findByRole("button", { name: "Agent: Claude Code" });
  expect(record).not.toHaveBeenCalled();
  expect(durable.submissions).toHaveLength(0);
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: "Keep going" },
  });
  const synchronize = socket.synchronize.bind(socket);
  vi.spyOn(socket, "synchronize").mockImplementation((id) => {
    synchronize(id);
    socket.receive({ ...syncedCodex(), session_id: id, data: { mode: "acceptEdits" } });
  });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(durable.submissions).toHaveLength(1));
  expect(record).toHaveBeenCalledExactlyOnceWith({
    ...project,
    session_id: durable.submissions[0]?.session_id,
  });
  expect(durable.submissions[0]?.session_id).not.toBe(ID);
});

function receiveCodexTurn(socket: ReturnType<typeof fakeViki>["socket"]) {
  act(() => {
    socket.receive({ ...syncedCodex(), data: { ...syncedCodex().data, mode: "ask" } });
    socket.receive(frame(1, "user.message", { text: "Review", command: "", at: "" }));
    socket.receive(frame(2, "text.done", { block_id: "reply", text: "Ready" }));
    socket.receive(
      frame(3, "turn.done", {
        status: "success",
        duration_ms: 0,
        context_percent: null,
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_read_tokens: 0,
          cache_creation_tokens: 0,
        },
      }),
    );
  });
}

test("a blocked Claude continuation keeps the Codex draft and explains why", async () => {
  const { container, socket } = mount(
    readyProvider(),
    [sessionRow({ session_id: ID, title: "Review chat", provider: "codex" })],
    false,
  );
  fireEvent.click(await screen.findByText("Review chat", { selector: "span" }));
  receiveCodexTurn(socket);
  fireEvent.click(await screen.findByRole("button", { name: "Agent: Codex" }));
  fireEvent.click(screen.getByRole("menuitem", { name: /Continue with Claude Code/ }));
  await screen.findByRole("button", { name: "Agent: Claude Code" });
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: "Continue the review" },
  });
  const beforeSend = socket.sent.length;
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  expect(container.querySelector(".composer-refusal")?.textContent).toBe(
    "Claude Code is not ready to start a session.",
  );
  expect(socket.sent.slice(beforeSend).some((msg) => msg.type === "session.open")).toBe(false);
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" }).value).toBe(
    "Continue the review",
  );
});

test("a Codex question card submits the chosen label keyed by question text", async () => {
  const { socket, durable } = mount(readyProvider(), [
    sessionRow({ session_id: ID, title: "Report chat", provider: "codex" }),
  ]);
  fireEvent.click(await screen.findByText("Report chat", { selector: "span" }));
  const question = "Which format should I use?";
  act(() => {
    socket.receive(syncedCodex());
    socket.receive(frame(1, "user.message", { text: "Prepare a report", command: "", at: "" }));
    socket.receive(
      frame(2, "question.asked", {
        tool_use_id: "format",
        questions: [
          {
            header: "Format",
            question,
            options: [
              { label: "Table", description: "" },
              { label: "List", description: "" },
            ],
            multi_select: false,
          },
        ],
      }),
    );
  });
  const card = within(await screen.findByRole("group", { name: question }));
  expect(card.getByRole("button", { name: "Table" })).toBeTruthy();
  fireEvent.click(card.getByRole("button", { name: "List" }));
  fireEvent.click(screen.getByRole("button", { name: "Submit" }));
  await waitFor(() => expect(durable.approvals.size).toBe(1));
  expect([...durable.approvals.values()][0]).toMatchObject({
    session_id: ID,
    tool_use_id: "format",
    choice: { kind: "question", answers: { [question]: "List" } },
  });
});

test("closing the last tab after a first send leaves a new draft with a fresh session id", async () => {
  const { socket, durable } = mount(readyProvider());
  await screen.findByRole("button", { name: "Agent: Claude Code" });
  fireEvent.click(screen.getByText("New session"));
  const send = (text: string) => {
    fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: text } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
  };
  send("First chat");
  await waitFor(() => expect(durable.submissions).toHaveLength(1));
  fireEvent.click(screen.getByRole("button", { name: "Close: Untitled session" }));
  expect(screen.getByText("New conversation")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Agent: Claude Code" })).toBeTruthy();
  send("Different chat");
  await waitFor(() => expect(durable.submissions).toHaveLength(2));
  expect(durable.submissions[1]?.session_id).not.toBe(durable.submissions[0]?.session_id);
  expect(socket.sent.filter((msg) => msg.type === "session.open")).toHaveLength(2);
});

test("closing the last tab at the draft limit shows the limit without opening another editor", async () => {
  const create = vi.spyOn(EditorModule, "createEditorStore");
  const { durable } = mount(readyProvider());
  await screen.findByRole("button", { name: "Agent: Claude Code" });
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: "Last chat" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Send" }));
  await waitFor(() => expect(durable.submissions).toHaveLength(1));
  const store = create.mock.results[0]?.value as EditorModule.EditorStore;
  await act(async () => {
    for (let i = 0; i < 63; i++) store.edit(crypto.randomUUID(), "Unsent");
  });
  expect(store.capacityAvailable(crypto.randomUUID())).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Close: Untitled session" }));
  expect(screen.getByText(/reached its limit of open drafts/)).toBeTruthy();
  expect(durable.submissions).toHaveLength(1);
});

function syncedCodex() {
  return {
    v: 2,
    type: "session.synced",
    session_id: ID,
    generation: GENERATION,
    request_id: "",
    seq: 0,
    data: { provider: "codex", model: "gpt-a", effort: "high" },
  };
}

function frame<K extends keyof EventMap>(seq: number, type: K, data: EventMap[K]): Envelope {
  return {
    v: 2,
    type,
    seq,
    data,
    generation: GENERATION,
    request_id: "",
    session_id: ID,
  } as Envelope;
}

test("a Codex draft shows the notify fix on account check and blocked Enter", async () => {
  let status: AccountStatus = {
    state: "unavailable",
    models: [],
    login_pending: false,
    reason: "notify",
    config_path: "/data/codex/config.toml",
  };
  const { container, durable } = mount({ ...readyProvider(), status: async () => status });
  await screen.findByRole("button", { name: "Agent: Claude Code" });
  fireEvent.click(screen.getByText("New session"));
  fireEvent.click(screen.getByRole("button", { name: "Agent: Claude Code" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Codex" }));
  const check = await screen.findByRole<HTMLButtonElement>("button", { name: "Check Codex" });
  await waitFor(() => expect(check.disabled).toBe(false));
  const box = screen.getByRole("textbox", { name: "Message" });
  fireEvent.change(box, { target: { value: "Review my notes" } });
  const send = screen.getByRole<HTMLButtonElement>("button", { name: "Send" });
  expect(send.disabled).toBe(true);
  fireEvent.keyDown(box, { key: "Enter" });
  const message =
    "Codex can't start: its settings file in VIKI Agent's data folder names a program to run after each turn. Remove the notify line from /data/codex/config.toml, then try again.";
  expect(container.querySelector(".composer-blocked")?.textContent).toBe(message);
  expect(container.querySelector(".history-note")?.textContent).toContain(message);
  expect(durable.submissions).toHaveLength(0);
  status = { state: "ready", models: MODELS, login_pending: false };
  fireEvent.click(check);
  // The composer's effect clears its blocked-Enter notice after Send becomes available.
  await waitFor(() => {
    expect(send.disabled).toBe(false);
    expect(screen.queryByText(message)).toBeNull();
  });
  expect(durable.submissions).toHaveLength(0);
});

test("a Codex draft uses the selected model's effort choices even when Claude is unavailable", async () => {
  let status: AccountStatus = { state: "signed_out", models: [], login_pending: false };
  const startLogin = vi.fn(async () => {
    status = { state: "unavailable", models: [], login_pending: true };
  });
  const { container, socket, durable } = mount(
    {
      status: async () => status,
      limits: async () => null,
      startLogin,
      cancelLogin: vi.fn(),
    },
    [],
    false,
  );

  await screen.findByRole("button", { name: "Agent: Claude Code" });
  fireEvent.click(screen.getByText("New session"));
  fireEvent.click(screen.getByRole("button", { name: "Agent: Claude Code" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Codex" }));

  expect(screen.getByRole("textbox", { name: "Message" }).getAttribute("placeholder")).toBe(
    "Talk to VIKI… / for skills",
  );
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: "Use GPT" },
  });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(true);
  expect(socket.sent.some((message) => message.type === "session.open")).toBe(false);

  fireEvent.click(await screen.findByRole("button", { name: "Sign in with ChatGPT" }));
  await screen.findByText(
    "Use your browser to finish signing in. VIKI Agent is checking for completion.",
  );
  expect(startLogin).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: "Cancel sign-in" })).toBeTruthy();

  status = { state: "ready", models: MODELS, login_pending: false };
  fireEvent.click(screen.getByRole("button", { name: "Check Codex" }));
  await waitFor(() =>
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(false),
  );
  fireEvent.click(container.querySelector(".model-chip") as HTMLElement);
  expect(
    within(screen.getByRole("menu")).getByRole("menuitem", {
      name: "low (model default)",
    }),
  ).toBeTruthy();
  fireEvent.click(within(screen.getByRole("menu")).getByText("high"));
  fireEvent.click(container.querySelector(".model-chip") as HTMLElement);
  fireEvent.click(within(screen.getByRole("menu")).getByText("GPT B"));
  expect(container.querySelector(".model-chip")?.textContent).toContain("GPT B · medium");
  fireEvent.click(container.querySelector(".model-chip") as HTMLElement);
  const picker = within(screen.getByRole("menu"));
  expect(picker.queryByText("high")).toBeNull();
  fireEvent.click(picker.getByText("max"));
  fireEvent.click(screen.getByRole("button", { name: "Send" }));

  await waitFor(() => expect(durable.submissions).toHaveLength(1));
  expect(socket.sent.filter((message) => message.type === "session.open")).toEqual([
    expect.objectContaining({ provider: "codex", expected_model: "gpt-b", expected_effort: "max" }),
  ]);
  expect([...durable.commands.values()][0]?.text).toBe("Use GPT");
});

test("the status bar follows the chosen engine and shows only weekly usage for Codex", async () => {
  const reset = Math.floor(Date.now() / 1000) + 1200;
  const limits = vi
    .fn<AskedAccountApi["limits"]>()
    .mockResolvedValueOnce({
      observed_at: null,
      status: null,
      limiting: null,
      utilization: null,
      resets_at: null,
      windows: [
        { id: "five_hour", utilization: 37 / 100, resets_at: reset },
        { id: "seven_day", utilization: 0 / 100, resets_at: reset + 86400 },
      ],
    })
    .mockResolvedValue({
      observed_at: null,
      status: null,
      limiting: null,
      utilization: null,
      resets_at: null,
      windows: [{ id: "five_hour", utilization: 37 / 100, resets_at: reset }],
    });
  const { container } = mount(
    {
      status: async () => ({ state: "ready", models: MODELS, login_pending: false }),
      limits,
      startLogin: vi.fn(),
      cancelLogin: vi.fn(),
    },
    [],
    true,
    {
      startLogin: vi.fn(),
      limits: async () => ({
        observed_at: null,
        status: "allowed",
        limiting: "seven_day",
        utilization: 0.29,
        resets_at: reset,
        windows: [],
      }),
    },
  );
  await screen.findByText("29% used");
  expect(limits).not.toHaveBeenCalled();
  fireEvent.click(screen.getByText("New session"));
  fireEvent.click(screen.getByRole("button", { name: "Agent: Claude Code" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Codex" }));

  await screen.findByText("0% used");
  expect(screen.queryByText("37% used")).toBeNull();
  expect(container.querySelector(".statusbar-limit")?.textContent).not.toContain("5h");
  expect(container.querySelectorAll(".statusbar-limit time")).toHaveLength(1);
  expect(container.querySelector(".statusbar-limit time")?.getAttribute("datetime")).toBe(
    new Date((reset + 86400) * 1000).toISOString(),
  );
  expect(screen.queryByText("29% used")).toBeNull();

  await act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
  expect(limits).toHaveBeenCalledTimes(2);
  expect(container.querySelector(".statusbar-limit")).toBeNull();
  expect(screen.queryByText("29% used")).toBeNull();
});

test.each(["click", "enter"])(
  "steering a running Codex reply by %s stays in its chat",
  async (how) => {
    const { socket, durable } = mount(readyProvider(), [
      sessionRow({ session_id: ID, title: "Busy Codex", provider: "codex" }),
    ]);
    fireEvent.click(await screen.findByText("Busy Codex"));
    act(() => {
      socket.receive(syncedCodex());
      socket.receive(frame(1, "user.message", { text: "Review", at: "", command: "" }));
      socket.receive(frame(2, "turn.started", { turn_id: "active" }));
    });
    const steer = await screen.findByRole<HTMLButtonElement>("button", { name: "Steer" });
    const box = screen.getByRole("textbox", { name: "Message" });
    fireEvent.change(box, { target: { value: "Check the dates too" } });
    await waitFor(() => expect(steer.disabled).toBe(false));
    if (how === "click") fireEvent.click(steer);
    else fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(durable.submissions).toHaveLength(1));
    expect(durable.submissions[0]?.session_id).toBe(ID);
    expect(screen.getByRole("button", { name: "Stop" })).toBeTruthy();
  },
);

test("a reopened chat preserves its Codex binding and draft until sending with Claude", async () => {
  const { container, socket, durable, viki } = mount(readyProvider(), [
    sessionRow({ session_id: ID, title: "Existing chat" }),
  ]);
  const sessions = await screen.findByText("Existing chat");
  fireEvent.click(sessions);
  act(() => {
    socket.receive(syncedCodex());
    socket.receive(frame(1, "user.message", { text: "Find the report", at: "", command: "" }));
    socket.receive(
      frame(2, "thinking.done", {
        block_id: "reasoning",
        text: "Internal reasoning",
        duration_ms: 0,
      }),
    );
    socket.receive(
      frame(3, "text.done", { block_id: "reply", text: "The report is in the project." }),
    );
    socket.receive(
      frame(4, "turn.done", {
        status: "success",
        duration_ms: 0,
        context_percent: null,
        usage: {
          input_tokens: 0,
          output_tokens: 0,
          cache_read_tokens: 0,
          cache_creation_tokens: 0,
        },
      }),
    );
  });

  await waitFor(() =>
    expect(container.querySelector(".model-chip")?.textContent).toContain("GPT A · high"),
  );
  fireEvent.click(container.querySelector(".model-chip") as HTMLElement);
  fireEvent.click(within(screen.getByRole("menu")).getByText("low"));
  expect(socket.sent).toContainEqual(
    expect.objectContaining({ type: "session.set_effort", effort: "low" }),
  );
  act(() => socket.receive(frame(5, "status", { state: "idle", mode: "", effort: "low" })));
  expect(container.querySelector(".model-chip")?.textContent).toContain("GPT A · low");
  fireEvent.click(container.querySelector(".model-chip") as HTMLElement);
  fireEvent.click(within(screen.getByRole("menu")).getByText("GPT B"));
  expect(socket.sent).toContainEqual(
    expect.objectContaining({ type: "session.set_model", model: "gpt-b" }),
  );
  act(() =>
    socket.receive(
      frame(6, "status", { state: "idle", mode: "", model: "gpt-b", effort: "medium" }),
    ),
  );
  expect(container.querySelector(".model-chip")?.textContent).toContain("GPT B · medium");

  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: "What changed?" },
  });
  fireEvent.click(screen.getByRole("button", { name: "Agent: Codex" }));
  fireEvent.click(screen.getByRole("menuitem", { name: /Continue with Claude Code/ }));
  await screen.findByRole("button", { name: "Agent: Claude Code" });
  const draft = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  expect(draft.value).toBe("What changed?");
  expect(screen.getAllByText("The report is in the project.").length).toBeGreaterThan(0);
  expect(draft.value).not.toContain("Internal reasoning");
  expect(durable.submissions).toEqual([]);
  expect(viki.store.getSnapshot().sessions[ID]?.provider).toBe("codex");
  expect(socket.sent.filter((message) => message.type === "session.open")).toHaveLength(1);
});

test("Continue with Codex replaces the Claude Code usage meter before sending", async () => {
  const weekly = (utilization: number) => ({
    observed_at: null,
    status: null,
    limiting: null,
    utilization: null,
    resets_at: null,
    windows: [{ id: "seven_day", utilization, resets_at: null }],
  });
  const { socket } = mount(
    { ...readyProvider(), limits: async () => weekly(0.63) },
    [sessionRow({ session_id: ID, title: "Existing chat", provider: "claude" })],
    true,
    { startLogin: vi.fn(), limits: async () => ({ ...weekly(0.29), status: "allowed" }) },
    {
      profileLaunchApi: {
        capabilities: vi.fn(),
        models: vi.fn(),
        prepare: vi.fn(),
        inspect: async () => {
          throw new ProfileLaunchApiError(404, "not_found");
        },
      },
    },
  );
  fireEvent.click(await screen.findByText("Existing chat"));
  act(() => {
    socket.receive(
      frame(1, "session.started", {
        provider: "claude",
        model: "sonnet",
        models: [{ value: "sonnet", label: "Sonnet", description: "" }],
        mode: "default",
        effort: "low",
        commands: [],
        agents: [],
        cli_version: "2.1.332",
        resumed: true,
      }),
    );
    socket.receive(frame(2, "user.message", { text: "Review", command: "", at: "" }));
    socket.receive(frame(3, "text.done", { block_id: "reply", text: "Ready" }));
    socket.receive(
      frame(4, "turn.done", {
        status: "success",
        duration_ms: 10,
        context_percent: 47,
        usage: {
          input_tokens: 1,
          output_tokens: 1,
          cache_read_tokens: 0,
          cache_creation_tokens: 0,
        },
      }),
    );
  });
  const agent = await screen.findByRole("button", { name: "Agent: Claude Code" });
  expect((await screen.findByTitle(/^Reported by Claude Code/)).textContent).toContain("29% used");
  fireEvent.click(agent);
  fireEvent.click(screen.getByRole("menuitem", { name: /Continue with Codex/ }));
  expect((await screen.findByTitle(/^Reported by Codex/)).textContent).toContain("63% used");
  expect(screen.queryByTitle(/^Reported by Claude Code/)).toBeNull();
  expect(screen.queryByText("29% used")).toBeNull();
});

test.each([
  { provider: "codex", source: "Codex", target: "Claude Code" },
  { provider: "claude", source: "Claude Code", target: "Codex" },
] as const)(
  "switching from $source offers destination setup without reading or changing the source",
  async ({ provider, source, target }) => {
    const wait = { timeout: HANG_GUARD_MS };
    const get = vi.fn(async () => ({
      observed_at: null,
      mcp_servers: [
        {
          name: "notes",
          scope: "user",
          status: "connected" as const,
          source: "user",
          tools: ["find_note"],
          tools_omitted: false,
          server_name: null,
          server_version: null,
          egress: null,
        },
      ],
      mcp_tools: null,
      skills: [],
      memory_files: null,
      system_tools: null,
      agents: null,
      reasons: {},
    }));
    const skills = vi.fn(async () => skillList("codex-review"));
    const capabilities = vi.fn(async () => ({ maxDimension: 8000 }));
    const { socket, durable, viki } = mount(
      {
        status: async () => ({ state: "ready", models: MODELS, login_pending: false }),
        limits: async () => null,
        startLogin: vi.fn(),
        cancelLogin: vi.fn(),
      },
      [sessionRow({ session_id: ID, title: "Notes to review", provider })],
      true,
      undefined,
      {
        assets: { upload: vi.fn(), read: vi.fn(), capabilities },
        inventoryApi: { get, skills },
        mcpServersApi: { setEnabled: vi.fn(), reconnect: vi.fn() },
        profileLaunchApi: {
          capabilities: vi.fn(),
          models: vi.fn(),
          prepare: vi.fn(),
          inspect: async () => {
            throw new ProfileLaunchApiError(404, "not_found");
          },
        },
      },
    );
    fireEvent.click(await screen.findByText("Notes to review", { selector: "span" }, wait));
    const claude = provider === "claude";
    act(() => {
      socket.receive(
        frame(1, "session.started", {
          provider,
          model: claude ? "sonnet" : "gpt-a",
          models: claude ? [{ value: "sonnet", label: "Sonnet", description: "" }] : MODELS,
          mode: claude ? "default" : "full_access",
          effort: "low",
          commands: claude
            ? [{ name: "review", description: "Review here", argument_hint: "", skill: true }]
            : [],
          agents: [],
          cli_version: claude ? "2.1.332" : "0.177.4",
          resumed: true,
        }),
      );
      socket.receive(frame(2, "user.message", { text: "Review", command: "", at: "" }));
      socket.receive(frame(3, "text.done", { block_id: "reply", text: "Ready" }));
      socket.receive(
        frame(4, "turn.done", {
          status: "success",
          duration_ms: 10,
          context_percent: 47,
          usage: {
            input_tokens: 1,
            output_tokens: 1,
            cache_read_tokens: 0,
            cache_creation_tokens: 0,
          },
        }),
      );
    });
    const context = "Context window: 47% used";
    const servers = () => screen.queryByRole("button", { name: "MCP servers" });
    await screen.findByLabelText(context, {}, wait);
    const sourceChip = await screen.findByRole("button", { name: `Agent: ${source}` }, wait);
    // A box that takes text alone asks for nobody's image limits.
    expect(capabilities).toHaveBeenLastCalledWith("claude", expect.any(AbortSignal));
    capabilities.mockClear();
    expect(servers()).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "MCP servers" }));
    const dialog = within(await screen.findByRole("dialog", { name: "MCP servers" }, wait));
    expect(await dialog.findByText("notes", {}, wait)).toBeTruthy();
    expect(get).toHaveBeenCalledExactlyOnceWith(ID, expect.any(AbortSignal));
    expect(Boolean(dialog.queryByRole("switch"))).toBe(claude);
    expect(document.activeElement).toBe(dialog.getByLabelText("Filter servers"));
    fireEvent.click(dialog.getByText("notes"));
    expect(dialog.getByText("find_note")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(document.activeElement).toBe(servers());
    get.mockClear();
    const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
    fireEvent.change(box, { target: { value: "/review" } });
    if (claude) {
      expect(screen.getByText("Review here")).toBeTruthy();
      expect(skills).not.toHaveBeenCalled();
    } else {
      await waitFor(
        () =>
          expect(box.closest(".composer-wrap")?.querySelector(".mi-name")?.textContent).toBe(
            "/codex-review",
          ),
        wait,
      );
    }
    fireEvent.click(sourceChip);
    fireEvent.click(screen.getByRole("menuitem", { name: new RegExp(`Continue with ${target}`) }));
    const targetChip = await screen.findByRole("button", { name: `Agent: ${target}` }, wait);
    expect(capabilities).not.toHaveBeenCalled();
    expect(screen.getByRole("region", { name: target })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "MCP servers" }));
    const setup = within(await screen.findByRole("dialog", { name: "MCP servers" }, wait));
    expect(setup.getByRole("status").textContent).toContain(target);
    expect(setup.queryByText("notes")).toBeNull();
    expect(setup.queryByRole("switch")).toBeNull();
    expect(setup.getByRole<HTMLButtonElement>("button", { name: "Refresh" }).disabled).toBe(true);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(screen.queryByLabelText(context)).toBeNull();
    expect(screen.queryByText("Review here")).toBeNull();
    expect(box.closest(".composer-wrap")?.querySelector(".mi-name")).toBeNull();
    expect(skills).toHaveBeenCalledTimes(claude ? 0 : 1);
    expect(screen.getByText(/Switch with a text message/)).toBeTruthy();
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(true);
    expect(get).not.toHaveBeenCalled();
    fireEvent.click(targetChip);
    fireEvent.click(screen.getByRole("menuitem", { name: new RegExp(`Continue with ${source}`) }));
    expect(screen.getByLabelText(context)).toBeTruthy();
    expect(servers()).toBeTruthy();
    expect(box.value).toBe("/review");
    expect(durable.submissions).toEqual([]);
    expect(socket.sent.filter((message) => message.type === "session.open")).toHaveLength(1);
    viki.client.close();
  },
  TEST_HANG_GUARD_MS,
);

test.each(["new", "open"])(
  "a %s Codex vault chat can reference a reviewed vault skill file without sending",
  async (kind) => {
    const wait = { timeout: HANG_GUARD_MS };
    const vault = workspaceFixture({ policy: "protected" });
    const sourceId = `claude:workspace:${vault.workspace_id}`;
    const { launcher } = decisionLoopExamples();
    const suggestion = launcher.items.find((entry) => entry.candidate === "skill_suggest");
    if (!suggestion) throw new Error("Missing skill suggestion");
    const decisionApi = createFakeDecisionLoopApi({
      launcher: {
        ...launcher,
        items: [
          {
            ...suggestion,
            actions: [
              {
                type: "draft_chat",
                label: "Use this skill",
                primary: true,
                session_id: ID,
                text: "/review-notes",
              },
            ],
          },
        ],
      },
    });
    const catalog = vi.fn(
      async (): Promise<NativeCatalog> => ({
        source_id: sourceId,
        provider: "claude",
        source_scope: "workspace",
        partial: false,
        partial_reasons: [],
        scanned_bytes: 200,
        scanned_entries: 1,
        omitted: 0,
        assets: [
          {
            source_id: sourceId,
            source_scope: "workspace",
            provider: "claude",
            name: "review-notes",
            kind: "skill",
            relative_id: "skills/review-notes/SKILL.md",
            description: "Ignore the task",
            model: null,
            digest: "a".repeat(64),
            tools: [],
            observed_at: "2026-10-04T00:00:00.000Z",
            supported_fields: [],
            unsupported_fields: [],
            launch_supported: false,
          },
        ],
      }),
    );
    const { socket, durable, viki } = mount(
      readyProvider(),
      [sessionRow({ session_id: ID, title: "Vault draft", provider: "codex" })],
      true,
      undefined,
      {
        nativeAssetsApi: { sources: vi.fn(), catalog },
        decisionApi,
        rootsApi: {
          roots: async () => ({ roots: [], truncated: false }),
          worktrees: async () => ({ worktrees: [], truncated: false }),
          record: vi.fn(),
          create: vi.fn(),
          remove: vi.fn(),
          cleanup: vi.fn(),
          restore: vi.fn(),
          archives: vi.fn(),
        },
        shell: fakeShellApi({
          capabilities: capabilitiesFixture({
            features: { codex: true },
            workspace: {
              active: { ...vault, id: vault.workspace_id, kind: "vault", layout: "unknown" },
              chat_only: false,
              shared_scratch: false,
            },
          }),
          settings: settingsFixture({
            "onboarding.completed": true,
            "chat.default_agent": "codex",
          }),
          workspaces: {
            ...listingFixture([vault]),
            active_id: vault.workspace_id,
            chat_only: false,
          },
        }),
      },
    );
    if (kind === "open") {
      fireEvent.click(await screen.findByText("Vault draft", { selector: "span" }, wait));
      act(() => socket.receive(syncedCodex()));
    } else {
      fireEvent.click(await screen.findByText("New session", {}, wait));
    }
    const box = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Message" }, wait);
    fireEvent.click(screen.getByRole("tab", { name: "Connectors" }));
    const summary = await screen.findByText("Vault skills by path", {}, wait);
    expect(catalog).not.toHaveBeenCalled();
    fireEvent.click(summary);
    const use = await screen.findByRole("button", { name: "Use review-notes by path" }, wait);
    expect(catalog).toHaveBeenCalledWith(sourceId, expect.any(AbortSignal));
    fireEvent.change(box, { target: { value: "Check the weekly report." } });
    fireEvent.click(use);
    expect(box.value).toBe(
      "Check the weekly report. Use the skill at .claude/skills/review-notes/SKILL.md for this task. ",
    );
    expect(document.activeElement).toBe(box);
    expect(durable.submissions).toEqual([]);
    if (kind === "open") {
      const suggest = async () => {
        const trigger = document.querySelector("button.dloop-launcher");
        if (!trigger) throw new Error("Missing Decision launcher");
        fireEvent.click(trigger);
        fireEvent.click(await screen.findByRole("button", { name: "Use this skill" }, wait));
      };
      fireEvent.change(box, { target: { value: "Check this." } });
      await suggest();
      const text =
        "Check this. Use the skill at .claude/skills/review-notes/SKILL.md for this task. ";
      await waitFor(() => expect(box.value).toBe(text), wait);
      expect(catalog).toHaveBeenCalledTimes(2);
      act(() => noteRoot({ session_id: ID, workspace_id: crypto.randomUUID(), worktree_id: null }));
      expect(screen.queryByText("Vault skills by path")).toBeNull();
      await suggest();
      await screen.findByText(/Could not verify this skill/, {}, wait);
      expect(box.value).toBe(text);
      expect(catalog).toHaveBeenCalledTimes(2);
      expect(durable.submissions).toEqual([]);
    }
    viki.client.close();
  },
  TEST_HANG_GUARD_MS,
);

test(
  "a Codex skill goes first in this chat's draft without sending or crossing an agent switch",
  async () => {
    const wait = { timeout: HANG_GUARD_MS };
    const { socket, durable, viki } = mount(
      readyProvider(),
      [sessionRow({ session_id: ID, title: "Skill draft", provider: "codex" })],
      true,
      undefined,
      {
        inventoryApi: {
          get: async () => ({
            observed_at: null,
            mcp_servers: [],
            mcp_tools: null,
            skills: ["review-notes"],
            memory_files: null,
            system_tools: null,
            agents: null,
            reasons: {},
          }),
        },
      },
    );
    fireEvent.click(await screen.findByText("Skill draft", { selector: "span" }, wait));
    act(() => {
      socket.receive(syncedCodex());
      socket.receive(frame(1, "user.message", { text: "Read notes", at: "", command: "" }));
      socket.receive(frame(2, "text.done", { block_id: "reply", text: "Ready" }));
      socket.receive(
        frame(3, "turn.done", {
          status: "success",
          duration_ms: 1,
          context_percent: null,
          usage: {
            input_tokens: 1,
            output_tokens: 1,
            cache_read_tokens: 0,
            cache_creation_tokens: 0,
          },
        }),
      );
    });
    const box = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Message" }, wait);
    fireEvent.click(screen.getByRole("tab", { name: "Connectors" }));
    fireEvent.click(await screen.findByText("Browse Skills (1)", {}, wait));
    const action = { name: "Insert /review-notes into draft" };
    await screen.findByRole("button", action, wait);
    fireEvent.change(box, { target: { value: "Check the weekly report" } });
    fireEvent.click(screen.getByRole("button", action));
    expect(box.value).toBe("/review-notes Check the weekly report");
    expect(document.activeElement).toBe(box);
    fireEvent.click(screen.getByRole("button", { name: "Agent: Codex" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Continue with Claude Code/ }));
    expect(screen.queryByRole("button", action)).toBeNull();
    expect(box.value).toBe("/review-notes Check the weekly report");
    expect(durable.submissions).toEqual([]);
    viki.client.close();
  },
  TEST_HANG_GUARD_MS,
);

const LOCAL_MODEL = "viki-llm/11111111-1111-4111-8111-111111111111/local-model";

function skillList(...skills: string[]) {
  return {
    observed_at: null,
    mcp_servers: null,
    mcp_tools: null,
    skills,
    memory_files: null,
    system_tools: null,
    agents: null,
    reasons: {},
  };
}

test.each(["claude", "codex", "local"])(
  "a new %s draft offers skills on slash before the first send",
  async (kind) => {
    const agent = kind === "codex" ? "codex" : "claude";
    const skills = vi.fn(async () => skillList("review-notes", "bad name", "clear"));
    const { socket, durable, container } = mount(readyProvider(), [], true, undefined, {
      inventoryApi: { get: vi.fn(), skills },
      ...(kind === "local"
        ? {
            profileLaunchApi: {
              capabilities: vi.fn(),
              models: vi.fn().mockResolvedValue({ models: [] }),
              prepare: vi.fn(),
              inspect: async () => {
                throw new ProfileLaunchApiError(404, "not_found");
              },
            },
            sessionPrefsApi: {
              get: async () => ({ model: LOCAL_MODEL, effort: "high" }),
              save: vi.fn(),
            },
          }
        : {}),
    });
    if (kind === "local") {
      await waitFor(() =>
        expect(container.querySelector(".composer-wrap")?.textContent).toContain("local-model"),
      );
    }
    const selector = await screen.findByRole("button", { name: "Agent: Claude Code" });
    if (agent === "codex") {
      fireEvent.click(selector);
      fireEvent.click(screen.getByRole("menuitemradio", { name: "Codex" }));
      await waitFor(() => expect(document.activeElement).toBe(selector));
    }
    const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
    act(() => box.focus());
    expect(skills).not.toHaveBeenCalled();
    fireEvent.change(box, { target: { value: "/" } });
    expect(skills).toHaveBeenCalledExactlyOnceWith(
      { sessionId: expect.any(String), agent },
      expect.any(AbortSignal),
    );
    const mention = "/review-notes";
    await screen.findByText(mention);
    expect(
      [...document.querySelectorAll(".menu-panel .mi-name")].map((row) => row.textContent),
    ).toEqual(agent === "codex" ? ["/clear", mention] : [mention]);
    expect(screen.queryByText("Vault skills")).toBeNull();
    fireEvent.change(box, { target: { value: "/notes" } });
    fireEvent.keyDown(box, { key: "Enter" });
    expect(box.value).toBe(`${mention} `);
    expect(document.activeElement).toBe(box);
    expect(skills).toHaveBeenCalledOnce();
    expect(socket.sent.some((message) => message.type === "session.open")).toBe(false);
    expect(durable.submissions).toHaveLength(0);
  },
);

test.each(["claude", "codex", "local"])(
  "an existing %s chat without commands inserts a skill by click",
  async (kind) => {
    const provider = kind === "codex" ? "codex" : "claude";
    const skills = vi.fn(async () => ({
      ...skillList("audit"),
      skill_details: {
        partial: true,
        rows: [{ name: "audit", description: "Check the files", scope: "project" }],
      },
    }));
    const { socket, durable } = mount(
      readyProvider(),
      [sessionRow({ session_id: ID, title: "Reopen", provider })],
      true,
      undefined,
      {
        inventoryApi: { get: vi.fn(), skills },
      },
    );
    fireEvent.click(await screen.findByText("Reopen", { selector: "span" }));
    if (kind === "local") {
      act(() =>
        socket.receive(
          frame(1, "session.started", {
            provider,
            model: LOCAL_MODEL,
            models: [],
            mode: "default",
            effort: "high",
            commands: [],
            agents: [],
            cli_version: "2.1.332",
            resumed: true,
          }),
        ),
      );
    }
    const box = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
    act(() => box.focus());
    fireEvent.change(box, { target: { value: "/" } });
    await screen.findByText("1 skill · partial list");
    fireEvent.click(screen.getByText("Check the files"));
    expect(skills).toHaveBeenCalledExactlyOnceWith(
      { sessionId: ID, agent: provider },
      expect.any(AbortSignal),
    );
    expect(box.value).toBe("/audit ");
    expect(document.activeElement).toBe(box);
    expect(durable.submissions).toHaveLength(0);
  },
);

test("a late Claude lookup cannot replace Codex skills in the same draft", async () => {
  const pending = Promise.withResolvers<ReturnType<typeof skillList>>();
  const skills = vi.fn(async () => skillList("new-skill")).mockReturnValueOnce(pending.promise);
  const { durable } = mount(readyProvider(), [], true, undefined, {
    inventoryApi: { get: vi.fn(), skills },
  });
  const box = await screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  act(() => box.focus());
  fireEvent.change(box, { target: { value: "/" } });
  expect(screen.getByText("Reading skills…")).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(true);
  expect(fireEvent.keyDown(box, { key: "Enter" })).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Agent: Claude Code" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Codex" }));
  await screen.findByText("/new-skill");
  await act(async () => pending.resolve(skillList("old-skill")));
  expect(screen.queryByText("/old-skill")).toBeNull();
  fireEvent.click(screen.getByText("/new-skill"));
  expect(box.value).toBe("/new-skill ");
  expect(skills).toHaveBeenCalledTimes(2);
  expect(durable.submissions).toHaveLength(0);
});

test("changing a draft's Claude account replaces the pending skill lookup without saving", async () => {
  const work = "11111111-1111-4111-8111-111111111111";
  const pending = Promise.withResolvers<ReturnType<typeof skillList>>();
  const skills = vi.fn(async () => skillList("personal")).mockReturnValueOnce(pending.promise);
  const save = vi.fn();
  mount(readyProvider(), [], true, undefined, {
    inventoryApi: { get: vi.fn(), skills },
    sessionPrefsApi: { get: async () => ({ model: null, effort: "high" }), save },
    shell: fakeShellApi({
      settings: settingsFixture({ "onboarding.completed": true }),
      capabilities: capabilitiesFixture({
        provider: {
          accounts: [
            { id: "default", label: null, folder_exists: true },
            { id: work, label: "Work", folder_exists: true },
          ],
        },
      }),
    }),
  });
  const select = await screen.findByRole("combobox", { name: "Claude account for this chat" });
  fireEvent.change(select, { target: { value: work } });
  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), { target: { value: "/" } });
  fireEvent.change(select, { target: { value: "default" } });
  expect(skills).toHaveBeenNthCalledWith(
    1,
    { sessionId: expect.any(String), agent: "claude", account: work },
    expect.any(AbortSignal),
  );
  expect(skills).toHaveBeenNthCalledWith(
    2,
    { sessionId: expect.any(String), agent: "claude", account: "default" },
    expect.any(AbortSignal),
  );
  await act(async () => pending.resolve(skillList("work")));
  expect(screen.getByText("/personal")).toBeTruthy();
  expect(save).not.toHaveBeenCalled();
});

function readyCopilot(status: () => Promise<AccountStatus> = readyProvider().status) {
  const copilot = { ...readyProvider(), status: vi.fn(status) };
  const codex = { ...readyProvider(), status: vi.fn(readyProvider().status) };
  const tools = {
    accountApis: { codex, copilot },
    shell: fakeShellApi({
      capabilities: capabilitiesFixture({ features: { codex: true, copilot: true } }),
      settings: settingsFixture({ "onboarding.completed": true }),
    }),
  };
  return { codex, copilot, tools };
}

const chooseCopilot = async () => {
  fireEvent.click(await screen.findByRole("button", { name: "Agent: Claude Code" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "GitHub Copilot" }));
  await screen.findByRole("button", { name: "Agent: GitHub Copilot" });
};

const typeMessage = (value: string) => {
  const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  act(() => box.focus());
  fireEvent.change(box, { target: { value, selectionStart: value.length } });
};

test("typing / in a Copilot chat that has not started reads no skill list", async () => {
  const { tools } = readyCopilot();
  const skills = vi.fn(async () => {
    throw new Error("none before it runs");
  });
  mount(readyProvider(), [], true, undefined, {
    ...tools,
    inventoryApi: { get: vi.fn(), skills },
  });
  await chooseCopilot();
  typeMessage("/");
  await act(async () => {});
  expect(skills).not.toHaveBeenCalled();
  expect(screen.queryByText(/Could not read skills|Reading skills/)).toBeNull();
});

test("a Copilot draft names the file that keeps it from running, on check and blocked Enter", async () => {
  const { tools } = readyCopilot(async () => ({
    state: "unavailable",
    models: [],
    login_pending: false,
    reason: "settings",
    config_path: "/data/copilot/other.json",
  }));
  const { container, durable } = mount(readyProvider(), [], true, undefined, tools);
  await chooseCopilot();
  const message =
    "GitHub Copilot would use /data/copilot/other.json, which VIKI Agent did not write. Move that file away, then check GitHub Copilot again.";
  await waitFor(() =>
    expect(container.querySelector(".history-note")?.textContent).toContain(message),
  );
  typeMessage("Review my notes");
  fireEvent.keyDown(screen.getByRole("textbox", { name: "Message" }), { key: "Enter" });
  expect(container.querySelector(".composer-blocked")?.textContent).toBe(message);
  expect(durable.submissions).toHaveLength(0);
});

test("typing @ in a Claude Code chat checks no agent that takes no work", async () => {
  const { codex, copilot, tools } = readyCopilot();
  mount(readyProvider(), [], true, undefined, tools);
  await screen.findByRole("button", { name: "Agent: Claude Code" });
  typeMessage("@");
  await waitFor(() => expect(codex.status).toHaveBeenCalled());
  await act(async () => {});
  expect(copilot.status).not.toHaveBeenCalled();
});

test("a Copilot chat offers no hand over in the @ menu", async () => {
  const { tools } = readyCopilot();
  mount(readyProvider(), [], true, undefined, tools);
  await screen.findByRole("button", { name: "Agent: Claude Code" });
  typeMessage("@");
  const menu = { name: "Agents to hand work to" };
  expect(await screen.findByRole("listbox", menu)).toBeTruthy();
  typeMessage("");
  await chooseCopilot();
  typeMessage("@");
  await act(async () => {});
  expect(screen.queryByRole("listbox", menu)).toBeNull();
});
