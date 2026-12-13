import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import type { CodexProviderApi, CodexStatus } from "../../clients/app/codexProviderApi";
import type { Envelope, EventMap, SessionRow } from "../../protocol";
import { fakeDurable } from "../../testDurable";
import { capabilitiesFixture, fakeShellApi, settingsFixture } from "../../testShell";

const ID = "33333333-3333-4333-8333-333333333333";
const MODELS = [
  { value: "gpt-a", label: "GPT A", description: "" },
  { value: "gpt-b", label: "GPT B", description: "" },
];

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

function mount(api: CodexProviderApi, sessions: SessionRow[] = [], claudeReady = true) {
  const { viki, socket } = fakeViki();
  const durable = fakeDurable();
  const { container } = render(
    <App
      viki={viki}
      rest={fakeRest({ sessions })}
      durable={durable}
      codexProviderApi={api}
      shell={fakeShellApi({
        capabilities: capabilitiesFixture({
          features: { codex: true },
          ...(claudeReady ? {} : { provider: { cli: "missing", can_start: false } }),
        }),
        settings: settingsFixture({ "onboarding.completed": true }),
      })}
    />,
  );
  act(() => socket.open());
  return { container, socket, durable, viki };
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

test("a Codex draft signs in and starts with the chosen GPT model even when Claude is unavailable", async () => {
  let status: CodexStatus = { state: "signed_out", models: [], login_pending: false };
  const startLogin = vi.fn(async () => {
    status = { state: "unavailable", models: [], login_pending: true };
  });
  const { container, socket, durable } = mount(
    { status: async () => status, startLogin, cancelLogin: vi.fn() },
    [],
    false,
  );

  await screen.findByRole("button", { name: "Agent: Claude Code" });
  fireEvent.click(screen.getByText("New session"));
  fireEvent.click(screen.getByRole("button", { name: "Agent: Claude Code" }));
  fireEvent.click(screen.getByRole("menuitemradio", { name: "Codex" }));

  fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
    target: { value: "Use GPT" },
  });
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(true);
  expect(socket.sent.some((message) => message.type === "session.open")).toBe(false);

  fireEvent.click(await screen.findByRole("button", { name: "Sign in with ChatGPT" }));
  await screen.findByText(
    "Finish signing in in your browser. VIKI Agent is checking for completion.",
  );
  expect(startLogin).toHaveBeenCalledOnce();
  expect(screen.getByRole("button", { name: "Cancel sign-in" })).toBeTruthy();

  status = { state: "ready", models: MODELS, login_pending: false };
  fireEvent.click(screen.getByRole("button", { name: "Check Codex" }));
  await waitFor(() =>
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Send" }).disabled).toBe(false),
  );
  fireEvent.click(container.querySelector(".model-chip") as HTMLElement);
  const picker = within(screen.getByRole("menu"));
  expect(picker.queryByText("Effort")).toBeNull();
  fireEvent.click(picker.getByText("GPT B"));
  fireEvent.click(screen.getByRole("button", { name: "Send" }));

  await waitFor(() => expect(durable.submissions).toHaveLength(1));
  expect(socket.sent.filter((message) => message.type === "session.open")).toEqual([
    expect.objectContaining({ provider: "codex", expected_model: "gpt-b" }),
  ]);
  expect([...durable.commands.values()][0]?.text).toBe("Use GPT");
});

test("a reopened chat keeps its Codex binding and creates an editable handoff to Claude", async () => {
  const { container, socket, durable, viki } = mount(
    {
      status: async () => ({ state: "ready", models: MODELS, login_pending: false }),
      startLogin: vi.fn(),
      cancelLogin: vi.fn(),
    },
    [sessionRow({ session_id: ID, title: "Existing chat" })],
  );
  const sessions = await screen.findByText("Existing chat");
  fireEvent.click(sessions);
  act(() => {
    socket.receive({
      v: 2,
      type: "session.synced",
      session_id: ID,
      generation: GENERATION,
      request_id: "",
      seq: 0,
      data: { provider: "codex", model: "gpt-a" },
    });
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

  await waitFor(() => expect(container.querySelector(".model-chip")?.textContent).toBe("GPT A ▾"));
  fireEvent.click(container.querySelector(".model-chip") as HTMLElement);
  fireEvent.click(within(screen.getByRole("menu")).getByText("GPT B"));
  expect(socket.sent).toContainEqual(
    expect.objectContaining({ type: "session.set_model", model: "gpt-b" }),
  );
  act(() => socket.receive(frame(5, "status", { state: "idle", mode: "", model: "gpt-b" })));
  expect(container.querySelector(".model-chip")?.textContent).toBe("GPT B ▾");

  fireEvent.click(screen.getByRole("button", { name: "Agent: Codex" }));
  fireEvent.click(screen.getByRole("menuitem", { name: /Continue with Claude Code/ }));
  await screen.findByRole("button", { name: "Agent: Claude Code" });
  const draft = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  expect(draft.value).toContain("Find the report");
  expect(draft.value).toContain("The report is in the project.");
  expect(draft.value).not.toContain("Internal reasoning");
  expect(durable.submissions).toEqual([]);
  expect(viki.store.getSnapshot().sessions[ID]?.provider).toBe("codex");
  expect(socket.sent.filter((message) => message.type === "session.open")).toHaveLength(1);
});
