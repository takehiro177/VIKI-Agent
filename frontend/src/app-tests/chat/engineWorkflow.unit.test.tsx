import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App, type AppProps } from "../../App";
import {
  type FakeSocket,
  fakeRest,
  fakeViki,
  GENERATION,
  REQUEST,
  sessionRow,
  snapshotData,
} from "../../accept/m3b/fakes";
import type { RootsApi, SessionRootJson } from "../../clients/code/rootsApi";
import { DurableApiError } from "../../clients/conversations/durableApi";
import { ProfileLaunchApiError } from "../../clients/profiles/profileLaunchApi";
import type { Envelope, EventMap, SessionRow, SessionStartedData } from "../../protocol";
import { resetRoots } from "../../state/sessionRoots";
import { fakeDurable } from "../../testDurable";
import { HANG_GUARD_MS, TEST_HANG_GUARD_MS } from "../../testing/hangGuard";
import {
  capabilitiesFixture,
  fakeShellApi,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../testShell";

const CODEX_MODELS = [
  {
    value: "gpt-a",
    label: "GPT A",
    description: "",
    is_default: true,
    reasoning_efforts: ["medium", "high"],
    default_reasoning_effort: "medium",
  },
  {
    value: "gpt-b",
    label: "GPT B",
    description: "",
    is_default: false,
    reasoning_efforts: ["medium", "high"],
    default_reasoning_effort: "medium",
  },
];

const ENGINES = [
  {
    provider: "claude",
    name: "Claude Code",
    other: "Codex",
    cli: "2.1.332",
    mode: "default",
    models: [
      { value: "sonnet", label: "Sonnet", description: "" },
      { value: "opus", label: "Opus", description: "" },
    ],
  },
  {
    provider: "codex",
    name: "Codex",
    other: "Claude Code",
    cli: "0.177.4",
    mode: "ask",
    models: CODEX_MODELS,
  },
] as const;

const VAULT = workspaceFixture({ name: "Workflow vault", root_physical_id: "12:34" });
const SHARED = workspaceFixture({
  kind: "code",
  workspace_id: "44444444-4444-4444-8444-444444444444",
  name: "Meeting project",
  root: "D:/Projects/Meeting",
  root_physical_id: "12:35",
  source: "opened",
});
const PROMPT = "Update the meeting note";
const REPLY = "The meeting note has been updated.";
const NOTE = "notes/meeting.md";
const QUESTION = "Allow the meeting note edit?";
const EDIT_TURN = "33333333-3333-4333-8333-333333333333";
const EDIT_REQUEST = { runtime_id: GENERATION, request_id: REQUEST, turn_id: EDIT_TURN };
const USAGE = { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0 };
const COMPLETED: EventMap["turn.done"] = {
  status: "success",
  duration_ms: 5,
  usage: USAGE,
  context_percent: 0,
};
const WAIT = { timeout: HANG_GUARD_MS };
const clients: ReturnType<typeof fakeViki>["viki"]["client"][] = [];

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.close();
  window.sessionStorage.clear();
  resetRoots();
});

function mount(
  durable: ReturnType<typeof fakeDurable>,
  sessions: SessionRow[] = [],
  project?: { workspace: ReturnType<typeof workspaceFixture>; roots?: RootsApi },
  vault = VAULT,
  preferences: Record<string, unknown> = {},
  sessionPrefsApi?: AppProps["sessionPrefsApi"],
) {
  const { viki, socket } = fakeViki();
  clients.push(viki.client);
  const settings = settingsFixture({ "onboarding.completed": true, ...preferences });
  const view = render(
    <App
      viki={viki}
      durable={durable}
      rest={fakeRest({ sessions })}
      {...(sessionPrefsApi ? { sessionPrefsApi } : {})}
      {...(project?.roots ? { rootsApi: project.roots } : {})}
      profileLaunchApi={{
        capabilities: vi.fn(),
        models: async (provider) => ({
          provider,
          adapter_version: "fixture",
          native_version: null,
          observed_at: null,
          catalog_key: null,
          status: "unverified",
          models: [],
        }),
        prepare: vi.fn(),
        inspect: async () => {
          throw new ProfileLaunchApiError(404, "not_found");
        },
      }}
      codexProviderApi={{
        status: async () => ({ state: "ready", models: CODEX_MODELS, login_pending: false }),
        limits: async () => ({ five_hour_limit: null, weekly_limit: null }),
        startLogin: vi.fn(),
        cancelLogin: vi.fn(),
      }}
      shell={fakeShellApi({
        capabilities: capabilitiesFixture({
          features: { codex: true },
          ...(sessionPrefsApi
            ? {
                provider: {
                  accounts: [
                    { id: "default", label: null, folder_exists: true },
                    {
                      id: "55555555-5555-4555-8555-555555555555",
                      label: "Work",
                      folder_exists: true,
                    },
                  ],
                },
              }
            : {}),
          workspace: {
            active: {
              id: vault.workspace_id,
              kind: "vault",
              name: vault.name,
              policy: vault.policy,
              layout: "unknown",
              source: vault.source,
              aliased: false,
              root_available: true,
            },
            chat_only: false,
          },
        }),
        settings: { ...settings, effective: { ...settings.effective, ...preferences } },
        workspaces: {
          ...listingFixture(project ? [vault, project.workspace] : [vault]),
          active_id: vault.workspace_id,
          chat_only: false,
        },
      })}
    />,
  );
  act(() => socket.open());
  return { ...view, socket, viki };
}

function frame<K extends keyof EventMap>(
  id: string,
  seq: number,
  type: K,
  data: EventMap[K],
): Envelope {
  return {
    v: 2,
    generation: GENERATION,
    request_id: "",
    session_id: id,
    seq,
    type,
    data,
  } as Envelope;
}

const message = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });

async function send(durable: ReturnType<typeof fakeDurable>, text: string, count: number) {
  fireEvent.change(message(), { target: { value: text } });
  const sendButton = screen.getByRole<HTMLButtonElement>("button", { name: "Send" });
  await waitFor(() => expect(sendButton.disabled).toBe(false), WAIT);
  fireEvent.click(sendButton);
  await waitFor(() => expect(durable.submissions).toHaveLength(count), WAIT);
  const turn = durable.submissions[count - 1];
  if (!turn) throw new Error("The turn was not submitted");
  expect(durable.commands.get(turn.command_id)?.text).toBe(text);
  return turn;
}

async function reopenMeetingChat(
  socket: FakeSocket,
  sessionId: string,
  command = "",
  mode = "default",
  title = "Meeting chat",
) {
  fireEvent.click(await screen.findByText(title, {}, WAIT));
  const request = await waitFor(() => {
    const history = socket.sent.find(
      (item) => item.type === "history.more" && item.session_id === sessionId,
    );
    if (!history) throw new Error("The chat has not requested its transcript");
    return history;
  }, WAIT);
  if (mode)
    act(() =>
      socket.receive({
        v: 2,
        type: "session.synced",
        session_id: sessionId,
        generation: GENERATION,
        request_id: "",
        seq: 0,
        data: { mode },
      }),
    );
  act(() =>
    socket.receive({
      v: 2,
      type: "history.page",
      session_id: sessionId,
      generation: request.generation,
      request_id: request.request_id,
      data: {
        events: [
          { type: "user.message", data: { text: PROMPT, command, at: "" } },
          { type: "text.done", data: { block_id: "reply", text: REPLY } },
          { type: "turn.done", data: { ...COMPLETED, context_percent: null } },
        ],
        next_before_uuid: null,
      },
    }),
  );
  await screen.findByText(REPLY, { selector: ".reply p" }, WAIT);
}

// A fresh destination reports its own mode before the switch can submit a command.
function nextChatMode(socket: FakeSocket, mode: string) {
  const synchronize = socket.synchronize.bind(socket);
  vi.spyOn(socket, "synchronize").mockImplementation((id) => {
    synchronize(id);
    const provider = socket.sent.find(
      (item) => item.type === "session.open" && item.session_id === id,
    )?.provider;
    socket.receive({
      v: 2,
      type: "session.synced",
      session_id: id,
      generation: GENERATION,
      request_id: "",
      seq: 0,
      data: {
        mode,
        ...(provider === "codex" ? { provider, model: null } : {}),
      },
    });
  });
}

test(
  "a Claude Code draft waits for Plan confirmation before its first message",
  async () => {
    const durable = fakeDurable();
    const { socket } = mount(durable);
    nextChatMode(socket, "default");
    fireEvent.click(await screen.findByText("New session", {}, WAIT));
    fireEvent.change(message(), { target: { value: PROMPT } });
    fireEvent.click(await screen.findByRole("button", { name: /^Mode: Manual/ }, WAIT));
    fireEvent.click(within(screen.getByRole("menu")).getByText("Plan"));
    await screen.findByRole("button", { name: /^Mode: Plan/ }, WAIT);
    expect(socket.sent.some((item) => item.type === "session.open")).toBe(false);
    socket.controlStatus = "unknown";
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const id = await waitFor(() => {
      const change = socket.sent.find((item) => item.type === "session.set_mode");
      expect(change).toMatchObject({ mode: "plan", generation: GENERATION });
      return String(change?.session_id);
    }, WAIT);
    expect(message().value).toBe(PROMPT);
    expect(durable.submissions).toHaveLength(0);
    act(() => socket.receive(frame(id, 1, "status", { state: "idle", mode: "plan" })));
    await waitFor(() => expect(durable.submissions).toHaveLength(1), WAIT);
    expect(socket.sent.find((item) => item.type === "session.open")?.provider).not.toBe("codex");
  },
  TEST_HANG_GUARD_MS,
);

test(
  "an unsent draft remembers separate permissions per agent and confirms the Codex choice",
  async () => {
    const durable = fakeDurable();
    const { socket } = mount(durable);
    nextChatMode(socket, "full_access");
    fireEvent.click(await screen.findByText("New session", {}, WAIT));
    fireEvent.click(await screen.findByRole("button", { name: "Agent: Claude Code" }, WAIT));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Codex" }));
    fireEvent.change(message(), { target: { value: PROMPT } });
    fireEvent.click(await screen.findByRole("button", { name: /^Mode: Full access/ }, WAIT));
    fireEvent.click(within(screen.getByRole("menu")).getByText("Ask for approval"));
    await screen.findByRole("button", { name: /^Mode: Ask for approval/ }, WAIT);
    expect(socket.sent.some((item) => item.type === "session.open")).toBe(false);
    expect(message().value).toBe(PROMPT);
    fireEvent.click(screen.getByRole("button", { name: "Agent: Codex" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Claude Code" }));
    expect(message().value).toBe(PROMPT);
    fireEvent.click(screen.getByRole("button", { name: /^Mode: Manual/ }));
    fireEvent.click(within(screen.getByRole("menu")).getByText("Plan"));
    fireEvent.click(screen.getByRole("button", { name: "Agent: Claude Code" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Codex" }));
    expect(screen.getByRole("button", { name: /^Mode: Ask for approval/ })).toBeTruthy();
    socket.controlStatus = "unknown";
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const sessionId = await waitFor(() => {
      const change = socket.sent.find((item) => item.type === "session.set_mode");
      expect(change).toMatchObject({ mode: "ask", generation: GENERATION });
      return String(change?.session_id);
    }, WAIT);
    expect(message().value).toBe(PROMPT);
    expect(durable.submissions).toHaveLength(0);
    act(() => {
      socket.receive(frame(sessionId, 1, "status", { state: "idle", mode: "ask" }));
    });
    await screen.findByRole("button", { name: /^Mode: Ask for approval/ }, WAIT);
    await waitFor(() => expect(durable.submissions).toHaveLength(1), WAIT);
    expect(socket.sent.filter((item) => item.type === "session.open")).toEqual([
      expect.objectContaining({ session_id: sessionId, provider: "codex" }),
    ]);
  },
  TEST_HANG_GUARD_MS,
);

test(
  "a Codex default opens with its own model, effort and permissions in a protected vault",
  async () => {
    const durable = fakeDurable();
    const { socket, viki } = mount(
      durable,
      [],
      undefined,
      { ...VAULT, policy: "protected" },
      {
        "chat.default_agent": "codex",
        "chat.default_model": "sonnet",
        "chat.codex_model": "gpt-b",
        "chat.codex_effort": "high",
        "chat.default_mode": "auto",
        "chat.codex_mode": "auto_review",
      },
    );
    const start = vi.spyOn(viki.actions, "newSession");
    nextChatMode(socket, "auto_review");
    fireEvent.click(await screen.findByText("New session", {}, WAIT));
    await screen.findByRole("button", { name: "Agent: Codex" }, WAIT);
    expect(screen.getByRole("button", { name: /^Mode: Approve for me/ })).toBeTruthy();
    fireEvent.change(message(), { target: { value: PROMPT } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(durable.submissions).toHaveLength(1), WAIT);
    expect(start.mock.calls).toEqual([
      [durable.submissions[0]?.session_id, "gpt-b", "codex", "high"],
    ]);
    expect(socket.sent.find((x) => x.type === "session.open")).toMatchObject({
      provider: "codex",
      expected_model: "gpt-b",
      expected_effort: "high",
    });
    expect(socket.sent.some((x) => x.type === "session.set_mode")).toBe(false);
  },
  TEST_HANG_GUARD_MS,
);

test(
  "a changed default cannot silently give a sandboxed draft Full access",
  async () => {
    const durable = fakeDurable();
    const { socket } = mount(durable, [], undefined, VAULT, {
      "chat.default_agent": "codex",
      "chat.codex_mode": "ask",
    });
    nextChatMode(socket, "full_access");
    fireEvent.click(await screen.findByText("New session", {}, WAIT));
    await screen.findByRole("button", { name: /^Mode: Ask for approval/ }, WAIT);
    fireEvent.change(message(), { target: { value: PROMPT } });
    socket.controlStatus = "rejected";
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText(/Couldn’t confirm the permission mode/, {}, WAIT);
    expect(socket.sent.find((item) => item.type === "session.set_mode")).toMatchObject({
      mode: "ask",
    });
    expect(durable.submissions).toHaveLength(0);
    expect(message().value).toBe(PROMPT);
  },
  TEST_HANG_GUARD_MS,
);

test.each(ENGINES)(
  "$name keeps a failed mode choice across Send until the user confirms another mode",
  async ({ provider }) => {
    const durable = fakeDurable();
    const { socket } = mount(durable, [], undefined, VAULT, { "chat.default_agent": provider });
    const codex = provider === "codex";
    const replacement = codex ? "auto_review" : "default";
    nextChatMode(socket, codex ? "full_access" : "auto");
    fireEvent.click(await screen.findByText("New session", {}, WAIT));
    fireEvent.click(await screen.findByRole("button", { name: /^Mode:/ }, WAIT));
    fireEvent.click(
      within(screen.getByRole("menu")).getByText(codex ? "Ask for approval" : "Plan"),
    );
    fireEvent.change(message(), { target: { value: PROMPT } });
    socket.controlStatus = "rejected";
    const send = () => fireEvent.click(screen.getByRole("button", { name: "Send" }));
    send();
    await screen.findByText(/Couldn’t confirm the permission mode/, {}, WAIT);
    await act(async () => {
      send();
    });
    expect(durable.submissions).toHaveLength(0);
    expect(message().value).toBe(PROMPT);
    const controls = () => socket.sent.filter((item) => item.type === "session.set_mode");
    expect(controls()).toHaveLength(1);
    expect(controls()[0]).toMatchObject({ mode: codex ? "ask" : "plan" });
    socket.controlStatus = "applied";
    fireEvent.click(
      screen.getByRole("button", { name: codex ? /^Mode: Full access/ : /^Mode: Auto/ }),
    );
    fireEvent.click(
      within(screen.getByRole("menu")).getByText(codex ? "Approve for me" : "Manual"),
    );
    await waitFor(() => expect(controls()[1]).toMatchObject({ mode: replacement }), WAIT);
    await act(async () => {
      send();
    });
    expect(durable.submissions).toHaveLength(0);
    const id = String(controls()[0]?.session_id);
    act(() => socket.receive(frame(id, 1, "status", { state: "idle", mode: replacement })));
    send();
    await waitFor(() => expect(durable.submissions).toHaveLength(1), WAIT);
    expect(controls()).toHaveLength(2);
  },
  TEST_HANG_GUARD_MS,
);

test(
  "a new chat shows the sent words until the server's own copy arrives",
  async () => {
    const durable = fakeDurable();
    const { socket } = mount(durable);
    nextChatMode(socket, "default");
    fireEvent.click(await screen.findByText("New session", {}, WAIT));
    fireEvent.change(message(), { target: { value: PROMPT } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(durable.submissions).toHaveLength(1), WAIT);
    await waitFor(() => expect(message().value).toBe(""), WAIT);
    const row = () => document.querySelector(".outgoing-turn");
    expect(row()?.textContent).toBe(`${PROMPT}Sending…`);

    const id = String(durable.submissions[0]?.session_id);
    act(() =>
      socket.receive(
        frame(id, 1, "user.message", { text: PROMPT, command: "", at: "2026-12-26T00:00:00Z" }),
      ),
    );
    expect(row()).toBeNull();
    expect(document.querySelectorAll(".user-turn")).toHaveLength(1);
  },
  TEST_HANG_GUARD_MS,
);

test(
  "a refused send takes its row away and keeps the words in the box",
  async () => {
    const durable = fakeDurable();
    const { socket } = mount(durable);
    nextChatMode(socket, "default");
    let refuse = () => {};
    vi.spyOn(durable, "submitCommand").mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          refuse = () => reject(new DurableApiError(409, "turn_running"));
        }),
    );
    fireEvent.click(await screen.findByText("New session", {}, WAIT));
    fireEvent.change(message(), { target: { value: PROMPT } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(durable.submitCommand).toHaveBeenCalled(), WAIT);
    expect(document.querySelector(".outgoing-turn")?.textContent).toContain(PROMPT);
    expect(message().classList.contains("sending")).toBe(true);

    await act(async () => refuse());
    await waitFor(() => expect(document.querySelector(".outgoing-turn")).toBeNull(), WAIT);
    expect(message().value).toBe(PROMPT);
    expect(message().classList.contains("sending")).toBe(false);
  },
  TEST_HANG_GUARD_MS,
);

test(
  "a mode change while preparing the first command blocks dispatch and an unconfirmed retry",
  async () => {
    const durable = fakeDurable();
    const { socket } = mount(durable);
    nextChatMode(socket, "default");
    fireEvent.click(await screen.findByText("New session", {}, WAIT));
    fireEvent.change(message(), { target: { value: PROMPT } });
    fireEvent.click(await screen.findByRole("button", { name: /^Mode: Manual/ }, WAIT));
    fireEvent.click(within(screen.getByRole("menu")).getByText("Plan"));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const id = await waitFor(() => {
      const change = socket.sent.find((item) => item.type === "session.set_mode");
      expect(change).toMatchObject({ mode: "plan" });
      return String(change?.session_id);
    }, WAIT);
    // The confirmation and the change after it land before the send that waits for the first.
    act(() => {
      socket.receive(frame(id, 1, "status", { state: "idle", mode: "plan" }));
      socket.receive(frame(id, 2, "status", { state: "idle", mode: "auto" }));
    });
    await screen.findByText(/Choose a mode in the chat header/, {}, WAIT);
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
    });
    expect(durable.submissions).toHaveLength(0);
    expect(message().value).toBe(PROMPT);
    expect(socket.sent.filter((item) => item.type === "session.set_mode")).toHaveLength(1);
  },
  TEST_HANG_GUARD_MS,
);

test(
  "a replacement session must confirm the draft mode even if its label already matches",
  async () => {
    const durable = fakeDurable();
    const { socket } = mount(durable);
    nextChatMode(socket, "default");
    fireEvent.click(await screen.findByText("New session", {}, WAIT));
    fireEvent.change(message(), { target: { value: PROMPT } });
    fireEvent.click(await screen.findByRole("button", { name: /^Mode: Manual/ }, WAIT));
    fireEvent.click(within(screen.getByRole("menu")).getByText("Plan"));
    socket.controlStatus = "unknown";
    const send = () => fireEvent.click(screen.getByRole("button", { name: "Send" }));
    send();
    const controls = () => socket.sent.filter((item) => item.type === "session.set_mode");
    await waitFor(() => expect(controls()).toHaveLength(1), WAIT);
    const id = String(controls()[0]?.session_id);
    act(() => socket.receive(frame(id, 1, "status", { state: "idle", mode: "default" })));
    await screen.findByText(/Choose a mode in the chat header/, {}, WAIT);
    const replacement = { v: 2, session_id: id, generation: REQUEST, request_id: "", seq: 0 };
    const data = snapshotData();
    data.state.mode = "plan";
    act(() => {
      socket.receive({ ...replacement, type: "session.snapshot", data });
      socket.receive({ ...replacement, type: "session.synced", data: { mode: "plan" } });
    });
    await act(async () => {
      send();
    });
    expect(durable.submissions).toHaveLength(0);
    expect(controls()).toHaveLength(1);
    socket.controlStatus = "applied";
    fireEvent.click(screen.getByRole("button", { name: /^Mode: Plan/ }));
    fireEvent.click(within(screen.getByRole("menu")).getByText("Plan"));
    await waitFor(
      () => expect(controls()[1]).toMatchObject({ mode: "plan", generation: REQUEST }),
      WAIT,
    );
    send();
    await waitFor(() => expect(durable.submissions).toHaveLength(1), WAIT);
    expect(durable.submissions[0]?.generation).toBe(REQUEST);
  },
  TEST_HANG_GUARD_MS,
);

test.each(ENGINES)(
  "$name starts, accepts a vault edit, stops, reopens and hands off in the same vault workflow",
  async ({ provider, name, other, cli, mode, models }) => {
    const durable = fakeDurable();
    const first = mount(durable);
    fireEvent.click(await screen.findByText("New session", {}, WAIT));
    fireEvent.click(await screen.findByRole("button", { name: "Agent: Claude Code" }, WAIT));
    expect(screen.getByRole("menuitemradio", { name: other })).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitemradio", { name }));
    await screen.findByRole("button", { name: `Agent: ${name}` }, WAIT);

    const { session_id: sessionId, command_id: commandId } = await send(durable, PROMPT, 1);
    const open = first.socket.sent.find(
      (item) => item.type === "session.open" && item.session_id === sessionId,
    );
    expect(open).toBeDefined();
    expect(open?.provider ?? "claude").toBe(provider);

    const [initial, next] = models;
    if (!initial || !next) throw new Error("The engine fixture must offer two models");
    const codex = provider === "codex";
    const started: SessionStartedData = {
      provider,
      model: initial.value,
      mode,
      effort: "medium",
      commands: [],
      agents: [],
      models: [...models],
      cli_version: cli,
      resumed: false,
    };
    act(() => {
      first.socket.receive(frame(sessionId, 1, "session.started", started));
      first.socket.receive(
        frame(sessionId, 2, "user.message", { text: PROMPT, command: commandId, at: "" }),
      );
      first.socket.receive(frame(sessionId, 3, "turn.started", { turn_id: EDIT_TURN }));
      first.socket.receive({
        ...frame(sessionId, 4, "permission.requested", {
          tool_use_id: "edit-note",
          kind: "tool",
          tool: codex ? "Edit note" : "Edit",
          summary: NOTE,
          question: QUESTION,
          reason: "",
          agent: "",
          plan: "",
          ...(codex ? { file_change: "Meeting at eleven." } : {}),
        }),
        native_request: EDIT_REQUEST,
      });
    });
    expect(
      screen.getByRole("button", {
        name: codex ? "Mode: Ask for approval. Change mode" : "Mode: Manual. Change mode",
      }),
    ).toBeTruthy();
    expect(screen.queryByLabelText(/^Context window:/)).toBeNull();

    const approval = within(await screen.findByRole("group", { name: QUESTION }, WAIT));
    expect(approval.getByText(NOTE)).toBeTruthy();
    if (codex) expect(approval.getByText("Meeting at eleven.")).toBeTruthy();
    fireEvent.click(approval.getByRole("button", { name: "Allow once" }));
    await waitFor(
      () =>
        expect([...durable.approvals.values()]).toEqual([
          expect.objectContaining({
            session_id: sessionId,
            generation: GENERATION,
            tool_use_id: "edit-note",
            native_request: EDIT_REQUEST,
            choice: { kind: "permission", allow: true },
          }),
        ]),
      WAIT,
    );
    act(() => {
      first.socket.receive({
        ...frame(sessionId, 5, "request.answered", { tool_use_id: "edit-note" }),
        native_request: EDIT_REQUEST,
      });
      first.socket.receive(frame(sessionId, 6, "text.done", { block_id: "reply", text: REPLY }));
      first.socket.receive(frame(sessionId, 7, "turn.done", COMPLETED));
    });
    await screen.findByText(REPLY, { selector: ".reply p" }, WAIT);
    await screen.findByRole("img", { name: "Context window: 0% used" }, WAIT);

    fireEvent.click(screen.getByRole("button", { name: new RegExp(initial.label) }));
    fireEvent.click(within(screen.getByRole("menu")).getByText(next.label));
    expect(first.socket.sent).toContainEqual(
      expect.objectContaining({
        type: "session.set_model",
        session_id: sessionId,
        model: next.value,
      }),
    );
    act(() =>
      first.socket.receive(
        codex
          ? frame(sessionId, 8, "status", {
              state: "idle",
              mode,
              model: next.value,
              effort: started.effort,
            })
          : frame(sessionId, 8, "session.started", { ...started, model: next.value }),
      ),
    );
    await screen.findByRole("button", { name: new RegExp(next.label) }, WAIT);

    const followup = "Check tomorrow's notes";
    const sent = await send(durable, followup, 2);
    expect(sent.session_id).toBe(sessionId);
    act(() => {
      first.socket.receive(
        frame(sessionId, 9, "user.message", { text: followup, command: sent.command_id, at: "" }),
      );
      first.socket.receive(frame(sessionId, 10, "turn.started", { turn_id: "turn-stop" }));
      first.socket.receive(
        frame(sessionId, 11, "text.delta", { block_id: "stopping", text: "Checking…" }),
      );
    });
    fireEvent.click(await screen.findByRole("button", { name: "Stop" }, WAIT));
    expect(first.socket.sent).toContainEqual(
      expect.objectContaining({ type: "turn.interrupt", session_id: sessionId }),
    );
    act(() =>
      first.socket.receive(
        frame(sessionId, 12, "turn.done", {
          ...COMPLETED,
          status: "cancelled",
          context_percent: null,
        }),
      ),
    );
    expect(screen.queryByRole("button", { name: "Stop" })).toBeNull();
    expect(screen.getByText("Stopped", { selector: ".reply-cancelled" })).toBeTruthy();

    first.unmount();
    window.sessionStorage.clear();
    const save = vi.fn(async () => ({ model: null, effort: "high" }));
    const second = mount(
      durable,
      [
        sessionRow({
          session_id: sessionId,
          title: "Meeting chat",
          ...(codex ? { provider } : {}),
        }),
      ],
      undefined,
      VAULT,
      {},
      codex ? { get: async () => ({ model: null, effort: "high" }), save } : undefined,
    );
    await reopenMeetingChat(second.socket, sessionId, commandId);
    expect(second.socket.sent).toContainEqual(
      expect.objectContaining({
        type: "session.open",
        session_id: sessionId,
        ...(codex ? { existing_only: true } : {}),
      }),
    );
    expect(screen.queryByLabelText(/^Context window:/)).toBeNull();

    fireEvent.click(await screen.findByRole("button", { name: `Agent: ${name}` }, WAIT));
    fireEvent.click(screen.getByRole("menuitem", { name: new RegExp(`Continue with ${other}`) }));
    await screen.findByRole("button", { name: `Agent: ${other}` }, WAIT);
    expect(message().value).toBe("");
    expect(screen.getAllByText(REPLY).length).toBeGreaterThan(0);
    expect(screen.getAllByText(VAULT.name).length).toBeGreaterThan(0);
    expect(durable.submissions).toHaveLength(2);
    expect(second.socket.sent.filter((item) => item.type === "session.open")).toHaveLength(1);

    if (!codex) {
      fireEvent.click(await screen.findByRole("button", { name: /CLI default · medium/ }, WAIT));
      fireEvent.click(within(screen.getByRole("menu")).getByText("GPT B"));
      fireEvent.click(screen.getByRole("button", { name: /GPT B · medium/ }));
      fireEvent.click(within(screen.getByRole("menu")).getByText("high"));
      expect(
        second.socket.sent.some(
          (item) => item.type === "session.set_model" || item.type === "session.set_effort",
        ),
      ).toBe(false);
    }
    if (codex) {
      const account = await screen.findByRole(
        "combobox",
        { name: "Claude account for this chat" },
        WAIT,
      );
      fireEvent.change(account, { target: { value: "55555555-5555-4555-8555-555555555555" } });
      expect(save).not.toHaveBeenCalled();
    }
    nextChatMode(second.socket, codex ? "default" : "full_access");
    const start = vi.spyOn(second.viki.actions, "newSession");
    const submit = vi.spyOn(durable, "submitCommand");
    const handoff = await send(durable, "Continue with the revised meeting note", 3);
    expect(handoff.session_id).not.toBe(sessionId);
    expect(start.mock.calls).toEqual([
      codex ? [handoff.session_id, null] : [handoff.session_id, "gpt-b", "codex", "high"],
    ]);
    expect(handoff.continued).toBe(true);
    if (codex)
      expect(save).toHaveBeenCalledExactlyOnceWith(handoff.session_id, {
        claude_account: "55555555-5555-4555-8555-555555555555",
      });
    expect(submit).toHaveBeenCalledWith(handoff, {
      session_id: sessionId,
      generation: GENERATION,
    });
    const handoffOpen = second.socket.sent.find(
      (item) => item.type === "session.open" && item.session_id === handoff.session_id,
    );
    expect(handoffOpen).toBeDefined();
    expect(handoffOpen?.provider ?? "claude").toBe(codex ? "claude" : "codex");
    if (!codex)
      expect(handoffOpen).toMatchObject({ expected_model: "gpt-b", expected_effort: "high" });
  },
  TEST_HANG_GUARD_MS,
);

test(
  "a continuation carrying a placeholder title keeps the inherited name in the sidebar",
  async () => {
    const durable = fakeDurable();
    const title = "Codex chat";
    const sessions = [sessionRow({ session_id: EDIT_TURN, title })];
    const { socket } = mount(durable, sessions);
    await reopenMeetingChat(socket, EDIT_TURN, "", "default", title);
    nextChatMode(socket, "full_access");
    await chooseCodex();
    const sent = await send(durable, "A question in the second chat", 1);
    const id = sent.session_id;
    const rows = () =>
      [...document.querySelectorAll(".sess[data-session-id]")].map((row) => [
        row.getAttribute("data-session-id"),
        row.getAttribute("title"),
      ]);
    await act(async () => {
      socket.receive(
        frame(id, 1, "user.message", {
          text: "A question in the second chat",
          command: "",
          at: "",
          earlier: { messages: [], left_out: 0 },
        }),
      );
      socket.receive(frame(id, 2, "turn.done", COMPLETED));
    });
    // The chat's one row goes on under the new session, before the list says so and after.
    expect(rows()).toEqual([[id, title]]);
    const parts = [
      { session_id: EDIT_TURN, provider: "claude" as const, model: null },
      { session_id: id, provider: "codex" as const, model: null },
    ];
    sessions.splice(0, 1, sessionRow({ session_id: id, provider: "codex", title, parts }));
    await act(async () => {
      socket.receive(frame(id, 3, "turn.started", { turn_id: "more" }));
      socket.receive(frame(id, 4, "turn.done", COMPLETED));
    });
    expect(rows()).toEqual([[id, title]]);
  },
  TEST_HANG_GUARD_MS,
);

async function chooseCodex() {
  fireEvent.click(await screen.findByRole("button", { name: "Agent: Claude Code" }, WAIT));
  fireEvent.click(screen.getByRole("menuitem", { name: /Continue with Codex/ }));
  await screen.findByRole("button", { name: "Agent: Codex" }, WAIT);
}

test(
  "a protected vault uses Codex permissions during a handoff and restores Claude mode on cancel",
  async () => {
    const durable = fakeDurable();
    const { socket } = mount(
      durable,
      [sessionRow({ session_id: EDIT_TURN, title: "Meeting chat" })],
      undefined,
      { ...VAULT, policy: "protected" },
    );
    await reopenMeetingChat(socket, EDIT_TURN);
    nextChatMode(socket, "full_access");
    await chooseCodex();
    await screen.findByRole("button", { name: /^Mode: Full access/ }, WAIT);
    fireEvent.click(screen.getByRole("button", { name: "Agent: Codex" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Continue with Claude Code/ }));
    await screen.findByRole("button", { name: /^Mode: Manual/ }, WAIT);
    expect(socket.sent.filter((item) => item.type === "session.open")).toHaveLength(1);
    await chooseCodex();
    await send(durable, "Let's review the changes", 1);
    await screen.findByRole("button", { name: /^Mode: Full access/ }, WAIT);
    expect(socket.sent.some((item) => item.type === "session.set_mode")).toBe(false);
  },
  TEST_HANG_GUARD_MS,
);

// Its process can take seconds to end after the chat left it, and refuses a choice meanwhile.
test(
  "a chat that goes back while the agent's session ends offers its mode only once it is there",
  async () => {
    const chat = "44444444-4444-4444-8444-444444444444";
    const sessions = [sessionRow({ session_id: EDIT_TURN, title: "Meeting chat" })];
    const { socket, viki } = mount(fakeDurable(), sessions);
    await reopenMeetingChat(socket, EDIT_TURN, "", "auto");
    const parts = [
      { session_id: EDIT_TURN, provider: "claude" as const, model: null },
      { session_id: chat, provider: "codex" as const, model: null },
    ];
    sessions.splice(
      0,
      1,
      sessionRow({ session_id: chat, title: "Meeting chat", provider: "codex", parts }),
    );
    const live = { others: [], live: [chat, EDIT_TURN] };
    act(() => socket.receive(frame("", 1, "vault.sessions" as never, live as never)));
    act(() => {
      socket.receive(
        frame(chat, 1, "user.message", {
          text: "Go on in Codex",
          command: "",
          at: "",
          earlier: { messages: [], left_out: 0 },
        }),
      );
      socket.receive(frame(chat, 2, "turn.done", COMPLETED));
    });
    await screen.findByRole("button", { name: "Agent: Codex" }, WAIT);

    const acknowledge = socket.acknowledge.bind(socket);
    const closes: Record<string, unknown>[] = [];
    vi.spyOn(socket, "acknowledge").mockImplementation((message, status) => {
      if (message.type === "session.close") closes.push(message);
      else acknowledge(message, status);
    });
    act(() => void viki.actions.closeSession(EDIT_TURN));
    fireEvent.click(screen.getByRole("button", { name: "Agent: Codex" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Continue with Claude Code/ }));
    const mode = () => screen.getByRole<HTMLButtonElement>("button", { name: /^Mode: Auto/ });
    await waitFor(() => expect(mode().disabled).toBe(true), WAIT);
    expect(mode().title).toBe("Loading…");

    nextChatMode(socket, "auto");
    await act(async () => acknowledge(closes[0] ?? {}, "applied"));
    await waitFor(() => expect(mode().disabled).toBe(false), WAIT);
  },
  TEST_HANG_GUARD_MS,
);

test(
  "a pending or failed first history page cannot become a context-free switch",
  async () => {
    const durable = fakeDurable();
    const { socket } = mount(durable, [
      sessionRow({ session_id: EDIT_TURN, title: "Meeting chat" }),
    ]);
    fireEvent.click(await screen.findByText("Meeting chat", {}, WAIT));
    fireEvent.click(await screen.findByRole("button", { name: "Agent: Claude Code" }, WAIT));
    const item = await screen.findByRole("menuitem", { name: /Continue with Codex/ }, WAIT);
    expect(item.getAttribute("aria-disabled")).toBe("true");
    act(() =>
      socket.receive({
        v: 2,
        type: "history.page",
        session_id: EDIT_TURN,
        generation: GENERATION,
        request_id: "",
        data: { events: [], next_before_uuid: null, error: "busy" },
      }),
    );
    expect(
      screen.getByRole("menuitem", { name: /Continue with Codex/ }).getAttribute("aria-disabled"),
    ).toBe("true");
    expect(durable.submissions).toEqual([]);
    expect(socket.sent.filter((item) => item.type === "session.open")).toHaveLength(1);
  },
  TEST_HANG_GUARD_MS,
);

test(
  "a handoff keeps the source draft when Codex fails to confirm Ask for approval",
  async () => {
    const durable = fakeDurable();
    const { socket } = mount(durable, [
      sessionRow({ session_id: EDIT_TURN, title: "Meeting chat" }),
    ]);
    await reopenMeetingChat(socket, EDIT_TURN, "", "manual");
    nextChatMode(socket, "full_access");
    await chooseCodex();
    fireEvent.click(await screen.findByRole("button", { name: /^Mode: Full access/ }, WAIT));
    fireEvent.click(within(screen.getByRole("menu")).getByText("Ask for approval"));
    fireEvent.change(message(), { target: { value: "Keep my message" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const change = await waitFor(() => {
      const request = socket.sent.find((item) => item.type === "session.set_mode");
      expect(request?.mode).toBe("ask");
      return request;
    }, WAIT);
    act(() =>
      socket.receive(
        frame(String(change?.session_id), 1, "status", { state: "idle", mode: "full_access" }),
      ),
    );
    await screen.findByText(/Couldn’t confirm the permission mode/, {}, WAIT);
    expect(socket.sent).toContainEqual(
      expect.objectContaining({
        type: "session.close",
        session_id: change?.session_id,
      }),
    );
    expect(message().value).toBe("Keep my message");
    expect(screen.getByText(REPLY, { selector: ".reply p" })).toBeTruthy();
    expect(durable.submissions).toEqual([]);
  },
  TEST_HANG_GUARD_MS,
);

test(
  "a legacy source without a saved mode uses the destination agent’s default",
  async () => {
    const durable = fakeDurable();
    const { socket } = mount(durable, [
      sessionRow({ session_id: EDIT_TURN, title: "Meeting chat" }),
    ]);
    await reopenMeetingChat(socket, EDIT_TURN, "", "");
    nextChatMode(socket, "full_access");
    await chooseCodex();
    await send(durable, "Read my notes", 1);
    expect(socket.sent.some((item) => item.type === "session.set_mode")).toBe(false);
  },
  TEST_HANG_GUARD_MS,
);

test.each(["unknown", "applied"] as const)(
  "Approve for me waits for the effective mode after a %s receipt and unrelated status",
  async (receipt) => {
    const durable = fakeDurable();
    const { socket } = mount(durable, [
      sessionRow({ session_id: EDIT_TURN, title: "Meeting chat" }),
    ]);
    await reopenMeetingChat(socket, EDIT_TURN, "", "acceptEdits");
    nextChatMode(socket, "full_access");
    socket.controlStatus = receipt;
    await chooseCodex();
    fireEvent.click(await screen.findByRole("button", { name: /^Mode: Full access/ }, WAIT));
    fireEvent.click(within(screen.getByRole("menu")).getByText("Approve for me"));
    fireEvent.change(message(), { target: { value: "Review this note" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const target = await waitFor(() => {
      const change = socket.sent.find((item) => item.type === "session.set_mode");
      expect(change?.mode).toBe("auto_review");
      return String(change?.session_id);
    }, WAIT);
    expect(durable.submissions).toEqual([]);
    await act(async () => socket.receive(frame(target, 1, "status", { state: "idle", mode: "" })));
    expect(durable.submissions).toEqual([]);
    act(() => socket.receive(frame(target, 2, "status", { state: "idle", mode: "auto_review" })));
    await waitFor(() => expect(durable.submissions).toHaveLength(1), WAIT);
    expect(durable.submissions[0]).toMatchObject({ session_id: target, continued: true });
  },
  TEST_HANG_GUARD_MS,
);

test(
  "a failed first dispatch leaves the draft and history on the source for an explicit retry",
  async () => {
    const durable = fakeDurable();
    const { socket } = mount(durable, [
      sessionRow({ session_id: EDIT_TURN, title: "Meeting chat" }),
    ]);
    await reopenMeetingChat(socket, EDIT_TURN, "", "manual");
    nextChatMode(socket, "full_access");
    await chooseCodex();
    const submit = durable.submitCommand.bind(durable);
    const posted = vi
      .spyOn(durable, "submitCommand")
      .mockImplementationOnce(async (input, context) => {
        const receipt = await submit(input, context);
        return { ...receipt, state: "not_dispatched", reason: "start_failed" };
      });
    const text = "Continue after sign-in";
    await send(durable, text, 1);
    await screen.findByText(/Couldn’t switch agents/, {}, WAIT);
    expect(message().value).toBe(text);
    expect(screen.getByText(REPLY, { selector: ".reply p" })).toBeTruthy();
    expect(durable.submissions).toHaveLength(1);
    // The next one is answered once Codex has it, with a record that can never say more.
    let answer = () => {};
    const dispatched = new Promise<void>((resolve) => {
      answer = resolve;
    });
    posted.mockImplementationOnce(async (input, context) => {
      const receipt = await submit(input, context);
      await dispatched;
      return { ...receipt, state: "unknown", reason: "native_unconfirmed" };
    });
    const retry = await send(durable, text, 2);
    expect(retry.session_id).not.toBe(durable.submissions[0]?.session_id);
    expect(posted.mock.calls[1]?.[1]).toEqual(posted.mock.calls[0]?.[1]);
    expect(posted.mock.calls[1]?.[1]?.session_id).toBe(EDIT_TURN);
    expect(socket.sent.some((item) => item.type === "session.set_mode")).toBe(false);
    // Codex is still starting. The chat stays on screen, and the message waits below the change.
    expect(screen.getByText(REPLY, { selector: ".reply p" })).toBeTruthy();
    expect(screen.getByText("Codex took over from Claude Code.")).toBeTruthy();
    expect(screen.getByText(text, { selector: ".outgoing-text" })).toBeTruthy();
    act(() => {
      socket.receive(
        frame(retry.session_id, 1, "user.message", {
          text,
          command: "",
          at: "",
          earlier: { messages: [{ agent: "claude", user: PROMPT, assistant: REPLY }], left_out: 3 },
        }),
      );
      socket.receive(frame(retry.session_id, 2, "text.done", { block_id: "reply", text: "Done" }));
      socket.receive(frame(retry.session_id, 3, "turn.done", COMPLETED));
    });
    // The same chat goes on. Nothing is quoted: the messages themselves are above.
    expect(await screen.findByText("Done", { selector: ".reply p" }, WAIT)).toBeTruthy();
    expect(screen.getByText(REPLY, { selector: ".reply p" })).toBeTruthy();
    expect(screen.getAllByText("Codex took over from Claude Code.")).toHaveLength(1);
    expect(screen.queryByText("Earlier messages in this chat")).toBeNull();
    expect(document.querySelector(".outgoing-turn")).toBeNull();
    expect(
      [...document.querySelectorAll(".reply-agent")].map((agent) => agent.textContent),
    ).toEqual(["Claude Code", "Codex"]);
    expect(message().value).toBe("");
    // The message itself shows, so nothing asks what became of its send, now or later.
    expect(document.querySelector(".draft-status")).toBeNull();
    await act(async () => answer());
    await waitFor(() => expect(document.querySelector(".agent-chip[disabled]")).toBeNull(), WAIT);
    expect(document.querySelector(".draft-status")).toBeNull();
    expect(socket.sent.filter((item) => item.type === "session.close").at(-1)?.session_id).toBe(
      EDIT_TURN,
    );
  },
  TEST_HANG_GUARD_MS,
);

test(
  "a changed source while saving the target draft cancels the send and clears only its staged copy",
  async () => {
    const durable = fakeDurable();
    const { socket } = mount(durable, [
      sessionRow({ session_id: EDIT_TURN, title: "Meeting chat" }),
    ]);
    await reopenMeetingChat(socket, EDIT_TURN);
    nextChatMode(socket, "full_access");
    await chooseCodex();
    const save = durable.saveDraft.bind(durable);
    vi.spyOn(durable, "saveDraft").mockImplementation(async (key, ...draft) => {
      if (key !== EDIT_TURN)
        socket.receive(
          frame(EDIT_TURN, 1, "user.message", { text: "Sent elsewhere", command: "", at: "" }),
        );
      return save(key, ...draft);
    });
    fireEvent.change(message(), { target: { value: "Keep these words" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText(/Couldn’t switch agents/, {}, WAIT);
    const closed = socket.sent.find((item) => item.type === "session.close");
    expect(closed).toBeDefined();
    expect(closed?.session_id).not.toBe(EDIT_TURN);
    await waitFor(
      () => expect(durable.drafts.get(String(closed?.session_id))?.text).toBe(""),
      WAIT,
    );
    expect(message().value).toBe("Keep these words");
    expect(durable.submissions).toEqual([]);
  },
  TEST_HANG_GUARD_MS,
);

test.each([false, true])(
  "the next explicit send keeps project folders and starts with Codex permissions (additional worktree %s)",
  async (multiple) => {
    const workspace = SHARED;
    const source: SessionRootJson = {
      session_id: EDIT_TURN,
      workspace_id: workspace.workspace_id,
      worktree_id: multiple ? crypto.randomUUID() : null,
      ...(multiple
        ? {
            additional_workspace_ids: [crypto.randomUUID()],
            additional_worktree_ids: [crypto.randomUUID()],
          }
        : {}),
    };
    const record = vi.fn(async (root: SessionRootJson) => root);
    const copyForContinuation = vi.fn(async (session_id: string, _sourceId: string) => ({
      ...source,
      session_id,
    }));
    const roots: RootsApi = {
      copyForContinuation,
      roots: async () => ({ roots: [source], truncated: false }),
      record,
      worktrees: async () => ({ worktrees: [], truncated: false }),
      create: vi.fn(),
      remove: vi.fn(),
      archives: vi.fn(),
      cleanup: vi.fn(),
      restore: vi.fn(),
    };
    const durable = fakeDurable();
    const { socket } = mount(
      durable,
      [sessionRow({ session_id: source.session_id, title: "Meeting chat" })],
      { workspace, roots },
    );
    await reopenMeetingChat(socket, source.session_id);
    nextChatMode(socket, "full_access");
    fireEvent.click(await screen.findByRole("button", { name: "Agent: Claude Code" }, WAIT));
    const continueItem = screen.getByRole("menuitem", { name: /Continue with Codex/ });
    await waitFor(() => expect(continueItem.getAttribute("aria-disabled")).toBeNull(), WAIT);
    fireEvent.click(continueItem);
    await screen.findByRole("button", { name: "Agent: Codex" }, WAIT);

    expect(record).not.toHaveBeenCalled();
    expect(message().value).toBe("");
    expect(durable.submissions).toEqual([]);
    await send(durable, "Use this checkout", 1);
    if (multiple) {
      expect(copyForContinuation).toHaveBeenCalledExactlyOnceWith(
        durable.submissions[0]?.session_id,
        source.session_id,
      );
      expect(record).not.toHaveBeenCalled();
    } else {
      expect(record).toHaveBeenCalledExactlyOnceWith({
        session_id: expect.any(String),
        workspace_id: workspace.workspace_id,
        worktree_id: null,
      });
      expect(record.mock.calls[0]?.[0].session_id).not.toBe(source.session_id);
    }
    expect(durable.submissions[0]?.continued).toBe(true);
    expect(await screen.findByRole("button", { name: /^Mode: Full access/ }, WAIT)).toBeTruthy();
    expect(socket.sent.some((item) => item.type === "session.set_mode")).toBe(false);
  },
  TEST_HANG_GUARD_MS,
);
