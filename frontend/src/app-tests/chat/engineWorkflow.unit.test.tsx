import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import {
  type FakeSocket,
  fakeRest,
  fakeViki,
  GENERATION,
  REQUEST,
  sessionRow,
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
  project?: { workspace: ReturnType<typeof workspaceFixture>; roots: RootsApi },
  vault = VAULT,
) {
  const { viki, socket } = fakeViki();
  clients.push(viki.client);
  const view = render(
    <App
      viki={viki}
      durable={durable}
      rest={fakeRest({ sessions })}
      {...(project ? { rootsApi: project.roots } : {})}
      profileLaunchApi={{
        capabilities: vi.fn(),
        models: vi.fn(),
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
        settings: settingsFixture({ "onboarding.completed": true }),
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
      data: { mode, ...(provider === "codex" ? { provider, model: null } : {}) },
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
  "a protected Codex draft supports all four modes and can revoke write access",
  async () => {
    const { socket } = mount(fakeDurable(), [], undefined, { ...VAULT, policy: "protected" });
    nextChatMode(socket, "default");
    fireEvent.click(await screen.findByText("New session", {}, WAIT));
    fireEvent.click(await screen.findByRole("button", { name: "Agent: Claude Code" }, WAIT));
    fireEvent.click(screen.getByRole("menuitemradio", { name: "Codex" }));

    fireEvent.click(await screen.findByRole("button", { name: "Mode: Manual. Change mode" }, WAIT));
    expect(screen.queryByText("Read-only")).toBeNull();
    const menu = within(screen.getByRole("menu"));
    expect(
      menu
        .getByRole("menuitemcheckbox", { name: "Allow vault edits" })
        .getAttribute("aria-checked"),
    ).toBe("false");
    for (const name of ["Manual", "Accept edits", "Auto", "Plan"])
      expect(menu.getByText(name)).toBeTruthy();
    fireEvent.click(menu.getByText("Accept edits"));
    expect(socket.sent.some((item) => item.type === "session.open")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "Mode: Accept edits. Change mode" }));
    socket.controlStatus = "unknown";
    fireEvent.click(screen.getByRole("menuitemcheckbox", { name: "Allow vault edits" }));
    const sessionId = await waitFor(() => {
      const change = socket.sent.find((item) => item.type === "session.set_mode");
      expect(change).toMatchObject({ mode: "acceptEdits", generation: GENERATION });
      return String(change?.session_id);
    }, WAIT);
    expect(socket.sent.some((item) => item.type === "session.set_vault_edits")).toBe(false);
    socket.controlStatus = "applied";
    act(() => {
      socket.receive(frame(sessionId, 1, "status", { state: "idle", mode: "acceptEdits" }));
    });
    await waitFor(() => {
      expect(socket.sent.find((item) => item.type === "session.set_vault_edits")).toMatchObject({
        session_id: sessionId,
        allow: true,
      });
    }, WAIT);
    act(() =>
      socket.receive(
        frame(sessionId, 2, "session.codex_vault_access", { enabled: true, active: false }),
      ),
    );
    await screen.findByRole("button", { name: /^Mode: Accept edits/ }, WAIT);
    act(() =>
      socket.receive(
        frame(sessionId, 3, "session.started", {
          provider: "codex",
          model: "gpt-a",
          mode: "acceptEdits",
          effort: "medium",
          commands: [],
          agents: [],
          models: CODEX_MODELS,
          cli_version: "0.177.4",
          resumed: false,
        }),
      ),
    );
    fireEvent.click(await screen.findByRole("button", { name: /^Mode: Accept edits/ }, WAIT));
    const enabled = await screen.findByRole(
      "menuitemcheckbox",
      { name: "Allow vault edits" },
      WAIT,
    );
    expect(enabled.getAttribute("aria-checked")).toBe("true");
    fireEvent.click(enabled);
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
        frame(sessionId, 4, "session.codex_vault_access", { enabled: false, active: false }),
      ),
    );
    await screen.findByRole("button", { name: "Mode: Accept edits. Change mode" }, WAIT);
    expect(screen.queryByText("Read-only")).toBeNull();
  },
  TEST_HANG_GUARD_MS,
);

test(
  "a Codex chat shows its host grant and requires review of the command in the chat",
  async () => {
    const { socket } = mount(fakeDurable());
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
    const second = mount(durable, [
      sessionRow({ session_id: sessionId, title: "Meeting chat", ...(codex ? { provider } : {}) }),
    ]);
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
    nextChatMode(second.socket, "default");
    const submit = vi.spyOn(durable, "submitCommand");
    const handoff = await send(durable, "Continue with the revised meeting note", 3);
    expect(handoff.session_id).not.toBe(sessionId);
    expect(handoff.continued).toBe(true);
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
    await screen.findByText(/Couldn’t keep the current edit mode/, {}, WAIT);
    const change = socket.sent.find((item) => item.type === "session.set_mode");
    expect(change?.mode).toBe("default");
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

test(
  "Accept edits stays selected on Codex and waits for the effective mode before sending",
  async () => {
    const durable = fakeDurable();
    const { socket } = mount(durable, [
      sessionRow({ session_id: EDIT_TURN, title: "Meeting chat" }),
    ]);
    await reopenMeetingChat(socket, EDIT_TURN, "", "acceptEdits");
    nextChatMode(socket, "auto");
    socket.controlStatus = "unknown";
    await chooseCodex();
    fireEvent.change(message(), { target: { value: "Review this note" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    const target = await waitFor(() => {
      const change = socket.sent.find((item) => item.type === "session.set_mode");
      expect(change?.mode).toBe("acceptEdits");
      return String(change?.session_id);
    }, WAIT);
    expect(durable.submissions).toEqual([]);
    act(() => socket.receive(frame(target, 1, "status", { state: "idle", mode: "acceptEdits" })));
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
    const workspace = workspaceFixture({
      kind: "code",
      workspace_id: "44444444-4444-4444-8444-444444444444",
      name: "Meeting project",
      root: "D:/Projects/Meeting",
      root_physical_id: "12:35",
      source: "opened",
    });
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
  },
  TEST_HANG_GUARD_MS,
);
