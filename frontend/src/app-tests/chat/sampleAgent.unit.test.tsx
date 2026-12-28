import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { FakeSocket, fakeRest, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import { BotAgentSelect } from "../../components/Bots/BotAgent";
import { OnboardingView } from "../../components/Onboarding/OnboardingView";
import { DocumentPage } from "../../components/Settings/DocumentPage";
import { ProvidersPage } from "../../components/Settings/ProvidersPage";
import type { Envelope, EventMap } from "../../protocol";
import { resetRoots } from "../../state/sessionRoots";
import { createShellStore } from "../../state/shell";
import { AppStore } from "../../state/store";
import { createViki } from "../../state/viki";
import { fakeDurable } from "../../testDurable";
import { capabilitiesFixture, fakeShellApi } from "../../testShell";
import type { Attachment } from "../../turnInput";
import {
  expectNoCodex,
  SAMPLE_MODELS,
  SAMPLE_ROW,
  sampleAccount,
  sampleSettings,
  standInForCodex,
} from "./sampleAgentHarness";

const ID = "33333333-3333-4333-8333-333333333333";
const image: Attachment = {
  asset_id: "22222222-2222-4222-8222-222222222222",
  media_type: "image/png",
  byte_size: 1,
  width: 1,
  height: 1,
  name: "shot.png",
  modified_at: null,
  source: "picker",
};

standInForCodex();
afterEach(() => {
  cleanup();
  resetRoots();
  window.sessionStorage.clear();
});

function mount({ existing = false, account = sampleAccount() } = {}) {
  const socket = new FakeSocket(existing);
  const viki = createViki({
    url: "ws://synthetic",
    token: "synthetic",
    createSocket: () => socket,
  });
  viki.client.connect();
  const durable = fakeDurable();
  if (existing)
    durable.drafts.set(ID, {
      key: ID,
      revision: 1,
      text: "Check this",
      saved_at: "2026-12-25T09:00:00.000Z",
      attachments: [image],
    });
  render(
    <App
      viki={viki}
      rest={fakeRest({
        sessions: existing
          ? [sessionRow({ session_id: ID, title: "Sample work", provider: "codex" })]
          : [],
      })}
      durable={durable}
      organization={{ list: async () => [], patch: vi.fn(), remove: vi.fn() }}
      accountApis={{ codex: account }}
      shell={fakeShellApi({
        capabilities: capabilitiesFixture({ features: { codex: true } }),
        settings: sampleSettings({ "onboarding.completed": true, "chat.default_agent": "codex" }),
      })}
    />,
  );
  act(() => socket.open());
  return { socket, durable };
}

const button = (name: string | RegExp) => screen.getByRole<HTMLButtonElement>("button", { name });
const items = () => screen.getAllByRole("menuitemradio").map((item) => item.textContent);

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

async function openChat(socket: FakeSocket) {
  fireEvent.click(await screen.findByText("Sample work", { selector: "span" }));
  act(() => {
    socket.receive({
      v: 2,
      type: "session.synced",
      session_id: ID,
      generation: GENERATION,
      request_id: "",
      seq: 0,
      data: { provider: "codex", mode: "careful" },
    });
    socket.receive(frame(1, "user.message", { text: "Review", command: "", at: "" }));
  });
}

test("a new chat offers the sample's modes and models", async () => {
  mount();
  fireEvent.click(await screen.findByRole("button", { name: "Agent: Sample" }));
  expect(items()).toEqual([
    expect.stringContaining("Claude Code"),
    expect.stringContaining("Sample"),
  ]);
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  fireEvent.click(await screen.findByRole("button", { name: /^Mode: Check with me/ }));
  const modes = screen.getByRole("menu").textContent;
  for (const text of [
    "Sample asks you before it acts.",
    "Sample checks its own requests.",
    "Sample acts without asking.",
  ])
    expect(modes).toContain(text);
  expectNoCodex();
  fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
  const chip = document.querySelector(".model-chip") as HTMLElement;
  await waitFor(() => expect(chip.textContent).toContain("quick"));
  fireEvent.click(chip);
  expect(screen.getByRole("menu").textContent).toContain("Sample Large");
  expect(screen.getByRole("menu").textContent).toContain("Sample Small");
  expectNoCodex();
});

test("the sample's chat sends an image", async () => {
  const { durable } = mount({ existing: true });
  fireEvent.click(await screen.findByText("Sample work", { selector: "span" }));
  await screen.findByDisplayValue("Check this");
  expect(screen.queryByRole("button", { name: "Remove images" })).toBeNull();
  await waitFor(() => expect(button("Send").disabled).toBe(false));
  fireEvent.click(button("Send"));
  await waitFor(() => expect(durable.submissions).toHaveLength(1));
  expectNoCodex();
});

test("the sample's approval and question cards name it", async () => {
  const { socket, durable } = mount({ existing: true });
  await openChat(socket);
  act(() => {
    socket.receive(
      frame(2, "permission.requested", {
        tool_use_id: "edit",
        kind: "tool",
        tool: "Write",
        summary: "notes.md",
        question: "",
        reason: "",
        agent: "",
        plan: "",
      }),
    );
  });
  fireEvent.click(await screen.findByRole("button", { name: "Allow once" }));
  await waitFor(() => expect(document.body.textContent).toMatch(/to Sample\./));
  expectNoCodex();
  act(() => {
    socket.receive(
      frame(4, "question.asked", {
        tool_use_id: "format",
        questions: [
          {
            header: "Format",
            question: "Which format?",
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
  const card = within(await screen.findByRole("group", { name: "Which format?" }));
  fireEvent.click(card.getByRole("button", { name: "List" }));
  fireEvent.click(button("Submit"));
  await waitFor(() => expect(durable.approvals.size).toBe(2));
  expectNoCodex();
});

test("the sample's limit card and its menus name it", async () => {
  const { socket } = mount({ existing: true });
  await openChat(socket);
  act(() => {
    socket.receive(
      frame(2, "rate_limit", { status: "rejected", kind: "five_hour", resets_at: 4102444800 }),
    );
    socket.receive(frame(3, "error", { code: "usage_limit", message: "", recoverable: true }));
    socket.receive(
      frame(4, "turn.done", {
        status: "error",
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
  expect(await screen.findByText("Sample has reached its usage limit")).toBeTruthy();
  fireEvent.click(button("Agent: Sample"));
  expect(screen.getByRole("menu").textContent).toContain("Claude Code");
  expectNoCodex();
});

test("a signed-out sample refuses to send by its name", async () => {
  mount({ account: sampleAccount("signed_out") });
  await screen.findByRole("button", { name: "Check Sample" });
  const box = screen.getByRole("textbox", { name: "Message" });
  fireEvent.change(box, { target: { value: "Hello" } });
  fireEvent.keyDown(box, { key: "Enter" });
  expect(document.querySelector(".composer-blocked")?.textContent).toBe(
    "Check Sample and sign in before sending.",
  );
  expectNoCodex();
});

const account = (state: "ready" | "signed_out") => ({
  status: { state, models: state === "ready" ? SAMPLE_MODELS : [], login_pending: false },
  busy: false,
  error: null,
  check: vi.fn(),
  signIn: vi.fn(),
  cancel: vi.fn(),
});

async function shell() {
  const api = fakeShellApi({
    capabilities: capabilitiesFixture({ features: { codex: true } }),
    settings: sampleSettings({ "chat.default_agent": "codex" }),
  });
  const store = createShellStore(api, new AppStore());
  store.start();
  await waitFor(() => expect(store.getSnapshot().settingsStatus).toBe("ready"));
  return { api, store };
}

test("Providers shows the sample's account and setup guide", async () => {
  const { store } = await shell();
  const onOpenUrl = vi.fn();
  render(
    <ProvidersPage
      store={store}
      snapshot={store.getSnapshot()}
      onOpenUrl={onOpenUrl}
      accounts={{ codex: account("signed_out") }}
    />,
  );
  expect(document.body.textContent).toContain(
    "Sample keeps a separate sign-in and chat history for VIKI Agent.",
  );
  expect(button("Check Sample")).toBeTruthy();
  fireEvent.click(button("Sample CLI setup"));
  expect(onOpenUrl).toHaveBeenCalledWith(SAMPLE_ROW.setupUrl);
  expectNoCodex();
});

test("Chat settings shows the sample's defaults", () => {
  render(
    <DocumentPage
      page="chat"
      settings={sampleSettings()}
      headingId="heading"
      readOnlyNoticeId={null}
      patch={vi.fn()}
      onConflict={vi.fn()}
      models={{ codex: SAMPLE_MODELS }}
    />,
  );
  const options = (name: string) =>
    [...screen.getByRole<HTMLSelectElement>("combobox", { name }).options].map((o) => o.text);
  expect(options("Sample permissions")).toEqual(
    expect.arrayContaining(["Check with me", "Careful", "No checks"]),
  );
  expect(options("Sample model")).toEqual(
    expect.arrayContaining(["Use Sample default", "Sample Large", "Sample Small"]),
  );
  expectNoCodex();
});

test("first run shows the sample's guide", async () => {
  const { api, store } = await shell();
  const onOpenUrl = vi.fn();
  render(
    <OnboardingView
      store={store}
      api={api}
      mode="choose"
      onMode={vi.fn()}
      onDone={vi.fn()}
      onNavigate={vi.fn()}
      renderInspection={() => null}
      onOpenUrl={onOpenUrl}
      accountApis={{ codex: sampleAccount("signed_out") }}
    />,
  );
  expect(await screen.findByText("Install Sample CLI")).toBeTruthy();
  expect(screen.getByText("Sign in to Sample")).toBeTruthy();
  expectNoCodex();
});

test("a Bot can't choose the sample", () => {
  render(
    <BotAgentSelect
      id="bot"
      name="Scout"
      agents={{
        picked: new Map(),
        writable: true,
        pending: null,
        failed: null,
        accounts: { codex: account("ready") },
        openProviders: vi.fn(),
        choose: vi.fn(),
      }}
    />,
  );
  const select = screen.getByRole<HTMLSelectElement>("combobox", { name: "Agent for Scout" });
  expect([...select.options].map((option) => option.text)).toEqual(["Claude Code"]);
  expectNoCodex();
});
