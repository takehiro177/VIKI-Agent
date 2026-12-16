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
import { ProfileLaunchApiError } from "../../clients/profiles/profileLaunchApi";
import type { Envelope, EventMap, SessionRow, SessionStartedData } from "../../protocol";
import { quotedContinuation } from "../../state/chatHandoff";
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
    mode: "read-only",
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
  return { ...view, socket };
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
) {
  fireEvent.click(await screen.findByText("Meeting chat", {}, WAIT));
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
function nextChatMode(socket: FakeSocket, mode: string, protectedVault = false) {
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
        ...(provider === "codex" ? { provider, model: null, host_access: { root: null } } : {}),
        ...(protectedVault ? { vault_access: { enabled: false, active: false } } : {}),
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
  "a Codex vault draft shares the Manual default and can choose Plan without sending a turn",
  async () => {
    const durable = fakeDurable();
    const { socket } = mount(durable);
    fireEvent.click(await screen.findByText("New session", {}, WAIT));
    fireEvent.click(await screen.findByRole("button", { name: "Agent: Claude Code" }, WAIT));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Codex" }));
    fireEvent.change(message(), { target: { value: PROMPT } });
    fireEvent.click(await screen.findByRole("button", { name: /^Mode: Manual/ }, WAIT));
    fireEvent.click(within(screen.getByRole("menu")).getByText("Plan"));
    await screen.findByRole("button", { name: /^Mode: Plan/ }, WAIT);
    expect(socket.sent.some((item) => item.type === "session.open")).toBe(false);
    expect(message().value).toBe(PROMPT);
    fireEvent.click(screen.getByRole("button", { name: "Agent: Codex" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Claude Code" }));
    expect(message().value).toBe(PROMPT);
    fireEvent.click(screen.getByRole("button", { name: /^Mode: Plan/ }));
    fireEvent.click(within(screen.getByRole("menu")).getByText("Manual"));
    fireEvent.click(screen.getByRole("button", { name: "Agent: Claude Code" }));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Codex" }));
    fireEvent.click(screen.getByRole("button", { name: /^Mode: Manual/ }));
    fireEvent.click(within(screen.getByRole("menu")).getByText("Plan"));
    socket.controlStatus = "unknown";
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const sessionId = await waitFor(() => {
      const change = socket.sent.find((item) => item.type === "session.set_mode");
      expect(change).toMatchObject({ mode: "plan", generation: GENERATION });
      return String(change?.session_id);
    }, WAIT);
    expect(message().value).toBe(PROMPT);
    expect(durable.submissions).toHaveLength(0);
    act(() => {
      socket.receive(frame(sessionId, 1, "status", { state: "idle", mode: "plan" }));
    });
    await screen.findByRole("button", { name: /^Mode: Plan/ }, WAIT);
    await waitFor(() => expect(durable.submissions).toHaveLength(1), WAIT);
    expect(socket.sent.filter((item) => item.type === "session.open")).toEqual([
      expect.objectContaining({ session_id: sessionId, provider: "codex" }),
    ]);
  },
  TEST_HANG_GUARD_MS,
);

test(
  "a Codex default opens with its own model and effort without granting protected access",
  async () => {
    const durable = fakeDurable();
    const { socket } = mount(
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
      },
    );
    nextChatMode(socket, "auto");
    fireEvent.click(await screen.findByText("New session", {}, WAIT));
    await screen.findByRole("button", { name: "Agent: Codex" }, WAIT);
    expect(screen.getByRole("button", { name: /^Mode: Auto/ }).textContent).toContain(
      "Vault read-only",
    );
    fireEvent.change(message(), { target: { value: PROMPT } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(durable.submissions).toHaveLength(1), WAIT);
    expect(socket.sent.find((x) => x.type === "session.open")).toMatchObject({
      provider: "codex",
      expected_model: "gpt-b",
      expected_effort: "high",
    });
    expect(socket.sent.some((x) => x.type === "session.set_vault_edits")).toBe(false);
  },
  TEST_HANG_GUARD_MS,
);

test.each(ENGINES)(
  "$name keeps a failed Plan choice across Send until the user confirms another mode",
  async ({ provider }) => {
    const durable = fakeDurable();
    const { socket } = mount(durable, [], undefined, VAULT, { "chat.default_agent": provider });
    nextChatMode(socket, "auto");
    fireEvent.click(await screen.findByText("New session", {}, WAIT));
    fireEvent.click(await screen.findByRole("button", { name: /^Mode:/ }, WAIT));
    fireEvent.click(within(screen.getByRole("menu")).getByText("Plan"));
    fireEvent.change(message(), { target: { value: PROMPT } });
    socket.controlStatus = "rejected";
    const send = () => fireEvent.click(screen.getByRole("button", { name: "Send" }));
    send();
    await screen.findByText(/Couldn’t keep the current edit mode/, {}, WAIT);
    await act(async () => {
      send();
    });
    expect(durable.submissions).toHaveLength(0);
    expect(message().value).toBe(PROMPT);
    const controls = () => socket.sent.filter((item) => item.type === "session.set_mode");
    expect(controls()).toHaveLength(1);
    expect(controls()[0]).toMatchObject({ mode: "plan" });
    socket.controlStatus = "applied";
    fireEvent.click(screen.getByRole("button", { name: /^Mode: Auto/ }));
    fireEvent.click(within(screen.getByRole("menu")).getByText("Manual"));
    await waitFor(() => expect(controls()[1]).toMatchObject({ mode: "default" }), WAIT);
    await act(async () => {
      send();
    });
    expect(durable.submissions).toHaveLength(0);
    const id = String(controls()[0]?.session_id);
    act(() => socket.receive(frame(id, 1, "status", { state: "idle", mode: "default" })));
    send();
    await waitFor(() => expect(durable.submissions).toHaveLength(1), WAIT);
    expect(controls()).toHaveLength(2);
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
    vi.spyOn(durable, "getDraftCommand").mockImplementationOnce(async () => {
      socket.receive(frame(id, 2, "status", { state: "idle", mode: "auto" }));
      return null;
    });
    act(() => socket.receive(frame(id, 1, "status", { state: "idle", mode: "plan" })));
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

test.each(["rejected", "unknown"] as const)(
  "a %s protected mode change keeps the draft and does not submit a turn",
  async (status) => {
    const durable = fakeDurable();
    const { socket } = mount(
      durable,
      [],
      undefined,
      { ...VAULT, policy: "protected" },
      {
        "chat.default_agent": "codex",
      },
    );
    nextChatMode(socket, "default");
    socket.controlStatus = status;
    fireEvent.click(await screen.findByText("New session", {}, WAIT));
    fireEvent.click(await screen.findByRole("button", { name: "Mode: Manual. Change mode" }, WAIT));
    fireEvent.click(within(screen.getByRole("menu")).getByText("Manual"));
    fireEvent.change(message(), { target: { value: PROMPT } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText(/confirm the change to vault access/, {}, WAIT);
    const grants = () => socket.sent.filter((item) => item.type === "session.set_vault_edits");
    expect(grants()[0]).toMatchObject({
      mode: "default",
      allow: true,
    });
    expect(durable.submissions).toHaveLength(0);
    expect(message().value).toBe(PROMPT);
    const id = String(grants()[0]?.session_id);
    act(() =>
      socket.receive(frame(id, 1, "session.codex_vault_access", { enabled: false, active: false })),
    );
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
    });
    expect(durable.submissions).toHaveLength(0);
    expect(grants()).toHaveLength(1);
    expect(message().value).toBe(PROMPT);
    // Only an explicit choice in the header can issue a fresh grant.
    socket.controlStatus = "applied";
    fireEvent.click(screen.getByRole("button", { name: /^Mode: Manual/ }));
    fireEvent.click(within(screen.getByRole("menu")).getByText("Accept edits"));
    await waitFor(() => expect(grants()[1]).toMatchObject({ mode: "acceptEdits" }), WAIT);
    act(() => {
      socket.receive(frame(id, 2, "session.codex_vault_access", { enabled: true, active: false }));
      socket.receive(frame(id, 3, "status", { state: "idle", mode: "acceptEdits" }));
    });
    expect(durable.submissions).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(durable.submissions).toHaveLength(1), WAIT);
    expect(grants()).toHaveLength(2);
  },
  TEST_HANG_GUARD_MS,
);

test(
  "choosing an editing mode grants protected access in one action and preserves revocation",
  async () => {
    const durable = fakeDurable();
    const { socket } = mount(durable, [], undefined, { ...VAULT, policy: "protected" });
    nextChatMode(socket, "default");
    fireEvent.click(await screen.findByText("New session", {}, WAIT));
    fireEvent.click(await screen.findByRole("button", { name: "Agent: Claude Code" }, WAIT));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Codex" }));
    fireEvent.click(await screen.findByRole("button", { name: "Mode: Manual. Change mode" }, WAIT));
    const menu = within(screen.getByRole("menu"));
    expect(
      menu
        .getByRole("menuitemcheckbox", { name: "Ask for host access" })
        .getAttribute("aria-disabled"),
    ).toBe("true");
    expect(menu.getByText(/authorizes edits in this vault/)).toBeTruthy();
    for (const name of ["Manual", "Accept edits", "Auto", "Plan"])
      expect(menu.getByText(name)).toBeTruthy();
    fireEvent.click(menu.getByText("Accept edits"));
    fireEvent.click(screen.getByRole("button", { name: /^Mode: Accept edits/ }));
    fireEvent.click(screen.getByText("Stop vault edits"));
    const restricted = screen.getByRole("button", { name: /^Mode: Accept edits/ });
    expect(restricted.textContent).toContain("Vault read-only");
    fireEvent.click(restricted);
    fireEvent.click(within(screen.getByRole("menu")).getByText("Accept edits"));
    expect(socket.sent.some((item) => item.type === "session.open")).toBe(false);
    fireEvent.change(message(), { target: { value: PROMPT } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const sessionId = await waitFor(() => {
      const change = socket.sent.find((item) => item.type === "session.set_vault_edits");
      expect(change).toMatchObject({ mode: "acceptEdits", allow: true, generation: GENERATION });
      return String(change?.session_id);
    }, WAIT);
    expect(socket.sent.some((item) => item.type === "session.set_mode")).toBe(false);
    act(() => {
      socket.receive(
        frame(sessionId, 1, "session.codex_vault_access", { enabled: true, active: false }),
      );
      socket.receive(frame(sessionId, 2, "status", { state: "idle", mode: "acceptEdits" }));
    });
    await waitFor(() => expect(durable.submissions).toHaveLength(1), WAIT);
    fireEvent.click(await screen.findByRole("button", { name: /^Mode: Accept edits/ }, WAIT));
    fireEvent.click(screen.getByText("Stop vault edits"));
    await waitFor(() => {
      expect(socket.sent.findLast((item) => item.type === "session.set_vault_edits")).toMatchObject(
        {
          session_id: sessionId,
          allow: false,
        },
      );
    }, WAIT);
    act(() =>
      socket.receive(
        frame(sessionId, 3, "session.codex_vault_access", { enabled: false, active: false }),
      ),
    );
    expect(screen.getByRole("button", { name: /^Mode: Accept edits/ }).textContent).toContain(
      "Vault read-only",
    );
  },
  TEST_HANG_GUARD_MS,
);

const hostToggle = () => screen.getByRole("menuitemcheckbox", { name: "Ask for host access" });

async function protectedDraft(shared?: typeof SHARED) {
  const durable = fakeDurable();
  const { socket } = mount(
    durable,
    [],
    shared ? { workspace: shared } : undefined,
    { ...VAULT, policy: "protected" },
    {
      "chat.default_agent": "codex",
      "chat.default_mode": "auto",
      ...(shared ? { "chat.workspace_ids": JSON.stringify([shared.workspace_id]) } : {}),
    },
  );
  nextChatMode(socket, "auto", true);
  fireEvent.click(await screen.findByText("New session", {}, WAIT));
  fireEvent.change(message(), { target: { value: PROMPT } });
  fireEvent.click(await screen.findByRole("button", { name: /^Mode: Auto/ }, WAIT));
  expect(hostToggle().getAttribute("aria-disabled")).toBe("true");
  expect(hostToggle().textContent).toContain("Git");
  fireEvent.click(hostToggle());
  expect(socket.sent.some((item) => item.type === "session.open")).toBe(false);
  fireEvent.click(within(screen.getByRole("menu")).getByText("Accept edits"));
  fireEvent.click(screen.getByRole("button", { name: /^Mode: Accept edits/ }));
  expect(screen.getByText("Stop vault edits")).toBeTruthy();
  expect(hostToggle().textContent).toContain("pull request");
  return { socket, durable };
}

test(
  "an unavailable shared project keeps host approval off and vault revocation visible",
  async () => {
    const { socket, durable } = await protectedDraft({ ...SHARED, root_available: false });
    expect(hostToggle().getAttribute("aria-disabled")).toBe("true");
    expect(hostToggle().textContent).toContain("shared project");
    fireEvent.click(hostToggle());
    fireEvent.click(screen.getByText("Stop vault edits"));
    expect(socket.sent.some((item) => item.type === "session.open")).toBe(false);
    expect(durable.submissions).toHaveLength(0);
  },
  TEST_HANG_GUARD_MS,
);

async function requestProtectedHost() {
  const { socket, durable } = await protectedDraft(SHARED);
  expect(hostToggle().getAttribute("aria-disabled")).toBeNull();
  expect(hostToggle().textContent).toContain("next message");
  const grants = () => socket.sent.filter((item) => item.type === "session.set_host_access");
  fireEvent.click(hostToggle());
  const id = await waitFor(() => {
    const edit = socket.sent.find((item) => item.type === "session.set_vault_edits");
    expect(edit).toMatchObject({ allow: true, generation: GENERATION, mode: "acceptEdits" });
    return String(edit?.session_id);
  }, WAIT);
  expect(grants()).toHaveLength(0);
  const confirmEdits = () =>
    act(() => {
      socket.receive(frame(id, 1, "session.codex_vault_access", { enabled: true, active: false }));
      socket.receive(frame(id, 2, "status", { state: "idle", mode: "acceptEdits" }));
    });
  return { socket, durable, id, grants, confirmEdits };
}

test(
  "a protected draft confirms vault edits before host approval and Stop revokes both",
  async () => {
    const { socket, durable, id, grants, confirmEdits } = await requestProtectedHost();
    confirmEdits();
    await waitFor(
      () =>
        expect(grants()).toMatchObject([{ session_id: id, generation: GENERATION, allow: true }]),
      WAIT,
    );
    expect(durable.submissions).toHaveLength(0);
    expect(message().value).toBe(PROMPT);
    act(() =>
      socket.receive(frame(id, 3, "session.codex_host_access", { root: "/scratch/vault" })),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /^Mode: Accept edits.*Host approval/ }, WAIT),
    );
    expect(hostToggle().getAttribute("aria-checked")).toBe("true");
    fireEvent.click(screen.getByText("Stop vault edits"));
    await waitFor(
      () =>
        expect(
          socket.sent.findLast((item) => item.type === "session.set_vault_edits"),
        ).toMatchObject({ session_id: id, allow: false }),
      WAIT,
    );
    act(() => {
      socket.receive(frame(id, 4, "session.codex_host_access", { root: null }));
      socket.receive(frame(id, 5, "session.codex_vault_access", { enabled: false, active: false }));
    });
    fireEvent.click(screen.getByRole("button", { name: /^Mode: Accept edits/ }));
    expect(hostToggle().getAttribute("aria-checked")).toBe("false");
    expect(hostToggle().getAttribute("aria-disabled")).toBe("true");
    expect(grants()).toHaveLength(1);
    expect(durable.submissions).toHaveLength(0);
  },
  TEST_HANG_GUARD_MS,
);

test(
  "a rejected host grant leaves protected edits visible and Plan revokes an explicit retry",
  async () => {
    const { socket, durable, id, grants, confirmEdits } = await requestProtectedHost();
    socket.controlStatus = "rejected";
    confirmEdits();
    await screen.findByText(/Vault edits are on/, {}, WAIT);
    expect(message().value).toBe(PROMPT);
    expect(grants()).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /^Mode: Accept edits/ }));
    expect(screen.getByText("Stop vault edits")).toBeTruthy();
    expect(hostToggle().getAttribute("aria-checked")).toBe("false");
    socket.controlStatus = "applied";
    fireEvent.click(hostToggle());
    await waitFor(() => expect(grants()).toHaveLength(2), WAIT);
    expect(socket.sent.filter((item) => item.type === "session.set_vault_edits")).toHaveLength(1);
    act(() =>
      socket.receive(frame(id, 3, "session.codex_host_access", { root: "/scratch/vault" })),
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /^Mode: Accept edits.*Host approval/ }, WAIT),
    );
    fireEvent.click(within(screen.getByRole("menu")).getByText("Plan"));
    await waitFor(
      () =>
        expect(socket.sent.find((item) => item.type === "session.set_mode")).toMatchObject({
          session_id: id,
          mode: "plan",
        }),
      WAIT,
    );
    act(() => {
      socket.receive(frame(id, 4, "session.codex_host_access", { root: null }));
      socket.receive(frame(id, 5, "status", { state: "idle", mode: "plan" }));
    });
    fireEvent.click(await screen.findByRole("button", { name: /^Mode: Plan/ }, WAIT));
    expect(hostToggle().getAttribute("aria-disabled")).toBe("true");
    expect(hostToggle().getAttribute("aria-checked")).toBe("false");
    expect(hostToggle().textContent).toContain("off in Plan");
    expect(grants()).toHaveLength(2);
    expect(durable.submissions).toHaveLength(0);
  },
  TEST_HANG_GUARD_MS,
);

test(
  "leaving the draft during edit confirmation cancels the follow-up host request",
  async () => {
    const { durable, grants, confirmEdits } = await requestProtectedHost();
    fireEvent.click(screen.getByText("New session"));
    fireEvent.change(message(), { target: { value: "New draft" } });
    await act(async () => {
      confirmEdits();
    });
    expect(grants()).toHaveLength(0);
    expect(message().value).toBe("New draft");
    expect(durable.submissions).toHaveLength(0);
  },
  TEST_HANG_GUARD_MS,
);

test.each(["rejected", "unknown"] as const)(
  "a %s protected edit request cannot start host approval",
  async (status) => {
    const { socket, durable } = await protectedDraft();
    socket.controlStatus = status;
    fireEvent.click(hostToggle());
    await screen.findByText(/confirm the change to vault access/, {}, WAIT);
    expect(socket.sent.some((item) => item.type === "session.set_host_access")).toBe(false);
    expect(socket.sent.filter((item) => item.type === "session.set_vault_edits")).toHaveLength(1);
    expect(durable.submissions).toEqual([]);
    expect(message().value).toBe(PROMPT);
  },
  TEST_HANG_GUARD_MS,
);

test(
  "a Codex chat shows its host grant and requires review of the command in the chat",
  async () => {
    const { socket } = mount(fakeDurable());
    nextChatMode(socket, "default");
    fireEvent.click(await screen.findByText("New session", {}, WAIT));
    fireEvent.click(await screen.findByRole("button", { name: "Agent: Claude Code" }, WAIT));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Codex" }));
    fireEvent.click(await screen.findByRole("button", { name: /^Mode: Manual/ }, WAIT));
    const toggle = screen.getByRole("menuitemcheckbox", { name: "Ask for host access" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    const sessionId = await waitFor(() => {
      const change = socket.sent.find((item) => item.type === "session.set_host_access");
      expect(change).toMatchObject({ allow: true, generation: GENERATION });
      return String(change?.session_id);
    }, WAIT);
    const root = "/scratch/workspace";
    act(() => {
      const opened = socket.sent.findLast(
        (item) => item.type === "session.open" && item.session_id === sessionId,
      );
      socket.receive({
        v: 2,
        type: "session.synced",
        session_id: sessionId,
        generation: GENERATION,
        request_id: opened?.request_id,
        seq: 0,
        data: { provider: "codex", mode: "default", host_access: { root: null } },
      });
      socket.receive(frame(sessionId, 1, "session.codex_host_access", { root }));
      socket.receive(
        frame(sessionId, 2, "session.started", {
          provider: "codex",
          model: "gpt-a",
          mode: "read-only",
          effort: "medium",
          commands: [],
          agents: [],
          models: CODEX_MODELS,
          cli_version: "0.177.4",
          resumed: false,
        }),
      );
      socket.receive({
        ...frame(sessionId, 3, "permission.requested", {
          tool_use_id: "host-1",
          kind: "tool",
          tool: "Codex command",
          summary: root,
          host_command: "docker version",
          question: "Run this command with your account’s access?",
          reason: "",
          agent: "",
          plan: "",
        }),
        native_request: EDIT_REQUEST,
      });
    });
    const chip = await screen.findByRole(
      "button",
      { name: "Mode: Manual. Change mode · Host approval" },
      WAIT,
    );
    expect(chip.getAttribute("title")).toBe(root);
    const preview = await screen.findByRole("region", { name: "Command to run" }, WAIT);
    expect(preview.textContent).toBe("docker version");
    expect(screen.getAllByRole("button", { name: "Allow once" })).toHaveLength(1);
    fireEvent.click(chip);
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Ask for host access" }));
    await waitFor(() => {
      expect(socket.sent.findLast((item) => item.type === "session.set_host_access")).toMatchObject(
        { session_id: sessionId, allow: false },
      );
    }, WAIT);
    act(() => socket.receive(frame(sessionId, 4, "session.codex_host_access", { root: null })));
    fireEvent.click(await screen.findByRole("button", { name: /^Mode: Manual/ }, WAIT));
    expect(
      screen
        .getByRole("menuitemcheckbox", { name: "Ask for host access" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    expect(within(screen.getByRole("menu")).getByText("Plan")).toBeTruthy();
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
      ...(codex ? { vault_edits: true, mode: "default" } : {}),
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
          ...(codex
            ? { vault_edit: { old_text: "Meeting at ten.", new_text: "Meeting at eleven." } }
            : {}),
        }),
        native_request: EDIT_REQUEST,
      });
    });
    expect(screen.getByRole("button", { name: "Mode: Manual. Change mode" })).toBeTruthy();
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
    nextChatMode(second.socket, "default");
    const submit = vi.spyOn(durable, "submitCommand");
    const handoff = await send(durable, "Continue with the revised meeting note", 3);
    expect(handoff.session_id).not.toBe(sessionId);
    expect(handoff.continued).toBe(true);
    if (codex)
      expect(save).toHaveBeenCalledExactlyOnceWith(handoff.session_id, {
        claude_account: "55555555-5555-4555-8555-555555555555",
      });
    expect(submit).toHaveBeenCalledWith(handoff, {
      provider,
      session_id: sessionId,
      generation: GENERATION,
      messages: [{ user: PROMPT, assistant: REPLY }],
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

async function chooseCodex() {
  fireEvent.click(await screen.findByRole("button", { name: "Agent: Claude Code" }, WAIT));
  fireEvent.click(screen.getByRole("menuitem", { name: /Continue with Codex/ }));
  await screen.findByRole("button", { name: "Agent: Codex" }, WAIT);
}

test(
  "a protected Codex handoff explains setup without carrying or enabling permissions",
  async () => {
    const durable = fakeDurable();
    const { socket } = mount(
      durable,
      [sessionRow({ session_id: EDIT_TURN, title: "Meeting chat" })],
      undefined,
      { ...VAULT, policy: "protected" },
    );
    await reopenMeetingChat(socket, EDIT_TURN);
    nextChatMode(socket, "default", true);
    await chooseCodex();
    const hint = /For Git or network commands/;
    expect(screen.getByText(hint).textContent).toContain("new chat’s Mode menu");
    fireEvent.click(screen.getByRole("button", { name: "Agent: Codex" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Continue with Claude Code/ }));
    expect(screen.queryByText(hint)).toBeNull();
    expect(socket.sent.filter((item) => item.type === "session.open")).toHaveLength(1);
    await chooseCodex();
    await send(durable, "Let's review the changes", 1);
    fireEvent.click(await screen.findByRole("button", { name: /^Mode: Manual/ }, WAIT));
    expect(hostToggle().getAttribute("aria-disabled")).toBe("true");
    expect(hostToggle().textContent).toContain("allow vault edits first");
    expect(
      socket.sent.some(
        (item) =>
          item.type === "session.set_host_access" || item.type === "session.set_vault_edits",
      ),
    ).toBe(false);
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
  "a reopened Manual chat keeps the source draft if the destination still reports Auto",
  async () => {
    const durable = fakeDurable();
    const { socket } = mount(durable, [
      sessionRow({ session_id: EDIT_TURN, title: "Meeting chat" }),
    ]);
    await reopenMeetingChat(socket, EDIT_TURN, "", "manual");
    nextChatMode(socket, "auto");
    await chooseCodex();
    fireEvent.change(message(), { target: { value: "Keep my message" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const change = await waitFor(() => {
      const request = socket.sent.find((item) => item.type === "session.set_mode");
      expect(request?.mode).toBe("default");
      return request;
    }, WAIT);
    act(() =>
      socket.receive(
        frame(String(change?.session_id), 1, "status", { state: "idle", mode: "auto" }),
      ),
    );
    await screen.findByText(/Couldn’t keep the current edit mode/, {}, WAIT);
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
  "a legacy chat with a completed turn but no recorded mode cannot silently select Auto",
  async () => {
    const durable = fakeDurable();
    const { socket } = mount(durable, [
      sessionRow({ session_id: EDIT_TURN, title: "Meeting chat" }),
    ]);
    await reopenMeetingChat(socket, EDIT_TURN, "", "");
    await chooseCodex();
    fireEvent.change(message(), { target: { value: "Read my notes" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await screen.findByText(/Couldn’t keep the current edit mode/, {}, WAIT);
    expect(message().value).toBe("Read my notes");
    expect(socket.sent.filter((item) => item.type === "session.open")).toHaveLength(1);
    expect(durable.submissions).toEqual([]);
  },
  TEST_HANG_GUARD_MS,
);

test.each(["unknown", "applied"] as const)(
  "Accept edits waits for the effective mode after a %s receipt and unrelated status",
  async (receipt) => {
    const durable = fakeDurable();
    const { socket } = mount(durable, [
      sessionRow({ session_id: EDIT_TURN, title: "Meeting chat" }),
    ]);
    await reopenMeetingChat(socket, EDIT_TURN, "", "acceptEdits");
    nextChatMode(socket, "auto");
    socket.controlStatus = receipt;
    await chooseCodex();
    fireEvent.change(message(), { target: { value: "Review this note" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const target = await waitFor(() => {
      const change = socket.sent.find((item) => item.type === "session.set_mode");
      expect(change?.mode).toBe("acceptEdits");
      return String(change?.session_id);
    }, WAIT);
    expect(durable.submissions).toEqual([]);
    await act(async () => socket.receive(frame(target, 1, "status", { state: "idle", mode: "" })));
    expect(durable.submissions).toEqual([]);
    act(() => socket.receive(frame(target, 2, "status", { state: "idle", mode: "acceptEdits" })));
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
    nextChatMode(socket, "default");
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
    const retry = await send(durable, text, 2);
    expect(retry.session_id).not.toBe(durable.submissions[0]?.session_id);
    expect(posted.mock.calls[1]?.[1]).toEqual(posted.mock.calls[0]?.[1]);
    const context = posted.mock.calls[1]?.[1];
    if (!context) throw Error("The retry omitted its context");
    expect(context.messages).toEqual([{ user: PROMPT, assistant: REPLY }]);
    expect(socket.sent.some((item) => item.type === "session.set_mode")).toBe(false);
    await screen.findByRole("button", { name: "Open the full earlier chat" }, WAIT);
    act(() => {
      socket.receive(
        frame(retry.session_id, 1, "user.message", {
          text: text + quotedContinuation(context),
          command: "",
          at: "",
        }),
      );
      socket.receive(frame(retry.session_id, 2, "text.done", { block_id: "reply", text: "Done" }));
      socket.receive(frame(retry.session_id, 3, "turn.done", COMPLETED));
    });
    await screen.findByText("Earlier messages from Claude Code", {}, WAIT);
    expect(screen.getByText(REPLY, { selector: ".earlier-answer p" })).toBeTruthy();
    expect(screen.queryByText(/VIKI conversation context v1/)).toBeNull();
    expect(message().value).toBe("");
    fireEvent.click(screen.getByRole("button", { name: "Open the full earlier chat" }));
    await screen.findByText(REPLY, { selector: ".reply p" }, WAIT);
    expect(message().value).toBe("");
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
    nextChatMode(socket, "default");
    await chooseCodex();
    const lookup = durable.getDraftCommand.bind(durable);
    vi.spyOn(durable, "getDraftCommand").mockImplementationOnce(async (id, revision) => {
      socket.receive(frame(EDIT_TURN, 1, "status", { state: "idle", mode: "plan" }));
      return lookup(id, revision);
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
  "the next explicit send keeps project folders and mode (additional worktree %s)",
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
    nextChatMode(socket, "default");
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
    fireEvent.click(await screen.findByRole("button", { name: /^Mode: Manual/ }, WAIT));
    expect(hostToggle().getAttribute("aria-checked")).toBe("false");
    if (multiple) {
      // This fixture does not register the second worktree's project in this window.
      expect(hostToggle().getAttribute("aria-disabled")).toBe("true");
      expect(hostToggle().textContent).toContain("available and trusted");
    } else {
      expect(hostToggle().getAttribute("aria-disabled")).toBeNull();
    }
    expect(socket.sent.some((item) => item.type === "session.set_host_access")).toBe(false);
  },
  TEST_HANG_GUARD_MS,
);
