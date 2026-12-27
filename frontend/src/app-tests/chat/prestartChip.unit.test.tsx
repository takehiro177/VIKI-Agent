/**
 * App-level wiring for the chip before a chat's first `session.started`. prestartChip.unit.test.tsx
 * pins the hook itself; this file proves what only a full App render can: App feeds it the chat's
 * key and binding, a new chat's pick is written before that chat's first `session.open`, a failed
 * write stops the send, and an opened chat with no live process picks over the socket controls,
 * then reads again.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { FakeSocket, fakeRest, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import { ModelConnectionsContext } from "../../clients/app/modelConnectionsApi";
import type { ChatPrefs, SessionPrefsApi } from "../../clients/conversations/sessionPrefsApi";
import {
  type PreparedProfilePreview,
  type ProfileLaunchApi,
  ProfileLaunchApiError,
  type ProviderModelView,
} from "../../clients/profiles/profileLaunchApi";
import { PICKS_KEY } from "../../components/Settings/claudeAccounts";
import type { Envelope, EventMap, ModelOption } from "../../protocol";
import { createViki } from "../../state/viki";
import { fakeDurable } from "../../testDurable";
import {
  capabilitiesFixture,
  fakeShellApi,
  SCRATCH_WORKSPACE_ID,
  settingsFixture,
} from "../../testShell";
import { restoreSend } from "../restoreSend";

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

/** App.tsx's own sentence, quoted rather than imported: the module keeps it private. */
const PREFS_NOT_SAVED =
  "Couldn't save this chat's settings. Check the account, model and effort, then send again.";
const DEFAULTS: ChatPrefs = { model: null, effort: "high" };
const ROW = "33333333-3333-4333-8333-333333333333";
const WORK = "55555555-5555-4555-8555-555555555555";

/** The provider's last observed list, as `GET /api/v2/providers/claude/models` answers it. */
const CATALOG: ProviderModelView = {
  provider: "claude",
  adapter_version: "viki-claude-1",
  native_version: "2.1.281",
  observed_at: null,
  catalog_key: null,
  status: "supported",
  models: [
    { value: "default", label: "Default (recommended)", description: "Use the default model" },
    { value: "sonnet", label: "Sonnet", description: "Efficient for routine tasks" },
    { value: "opus", label: "Opus", description: "Most capable" },
  ],
};

/** What a started process reports, labelled apart from CATALOG so a label proves its source. */
const LIVE_MODELS: ModelOption[] = [
  { value: "sonnet", label: "Sonnet 5", description: "Efficient for routine tasks" },
];

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function frame<K extends keyof EventMap>(
  sessionId: string,
  seq: number,
  type: K,
  data: EventMap[K],
): Envelope {
  return {
    v: 2,
    generation: GENERATION,
    request_id: "",
    type,
    session_id: sessionId,
    seq,
    data,
  } as Envelope;
}

function started(sessionId: string, seq: number): Envelope {
  return frame(sessionId, seq, "session.started", {
    model: "sonnet",
    mode: "auto",
    effort: "max",
    commands: [],
    agents: [],
    models: LIVE_MODELS,
    cli_version: "2.1.281",
    resumed: false,
  });
}

const preview = (sessionId: string): PreparedProfilePreview => ({
  launchable: true,
  fields: [],
  blockers: [],
  warnings: [],
  prefs: { mode: "default", effort: "high", model: "sonnet" },
  session_id: sessionId,
  profile_id: "profile",
  profile_revision: 1,
  generation: null,
  workspace_id: "workspace",
  workspace_revision: 1,
  policy: "ordinary",
  policy_revision: 1,
  settings_revision: 1,
  runtime: "claude",
  capability_key: "a".repeat(64),
  draft: { key: sessionId, revision: 1, text: "instructions", saved_at: null, attachments: [] },
  identity: {
    name: "Planner",
    avatar_asset_id: null,
    accent: "orange",
    shape: "circle",
    profile_revision: 1,
  },
});

const SETTLED = settingsFixture({ "onboarding.completed": true });

function goneSettings(): typeof SETTLED {
  const picks = JSON.stringify({ [`workspace:${SCRATCH_WORKSPACE_ID}`]: WORK });
  return { ...SETTLED, effective: { ...SETTLED.effective, [PICKS_KEY]: picks } };
}

function notFound(): Promise<never> {
  return Promise.reject(new ProfileLaunchApiError(404, "not_found"));
}

/** App with both clients; every chat reads DEFAULTS until a test answers otherwise. */
function renderApp({
  inspect = notFound,
  tabs = false,
  sessions = [],
  customDefault = false,
  billingBlocked = false,
  manual = false,
  accounts = false,
}: {
  inspect?: ProfileLaunchApi["inspect"];
  tabs?: boolean;
  sessions?: string[];
  customDefault?: boolean;
  billingBlocked?: boolean;
  manual?: boolean;
  /** This launch runs one extra Claude account, "Work"; or none, while the open folder's pick
   * still names it ("gone"). */
  accounts?: boolean | "gone";
} = {}) {
  const ref = "viki-llm/11111111-1111-4111-8111-111111111111/example/model";
  const get = vi.fn<SessionPrefsApi["get"]>(async () =>
    customDefault ? { model: ref, effort: "high" } : DEFAULTS,
  );
  const save = vi.fn<SessionPrefsApi["save"]>();
  const models = vi.fn<ProfileLaunchApi["models"]>(async () =>
    customDefault ? { ...CATALOG, models: [] } : CATALOG,
  );
  const durable = fakeDurable();
  const socket = new FakeSocket(!manual);
  const viki = createViki({
    url: "ws://synthetic",
    token: "synthetic",
    createSocket: () => socket,
  });
  viki.client.connect();
  const { container } = render(
    <ModelConnectionsContext.Provider
      value={
        customDefault
          ? {
              list: async () => ({
                revision: 1,
                default_model: ref,
                connections: [
                  {
                    id: "11111111-1111-4111-8111-111111111111",
                    model_ref: ref,
                    name: "My connection",
                    model: "example/model",
                    base_url: "https://models.example/v1",
                    api_mode: "responses",
                    has_api_key: true,
                    is_default: true,
                  },
                ],
              }),
              save: vi.fn(),
              remove: vi.fn(),
              test: vi.fn(),
              discover: vi.fn(),
              updateKey: vi.fn(),
            }
          : null
      }
    >
      <App
        viki={viki}
        rest={fakeRest({
          sessions: sessions.map((session_id) => sessionRow({ session_id, title: session_id })),
        })}
        durable={durable}
        {...(tabs
          ? { organization: { list: async () => [], patch: vi.fn(), remove: vi.fn() } }
          : {})}
        {...(accounts
          ? {
              shell: fakeShellApi({
                settings: accounts === "gone" ? goneSettings() : SETTLED,
                capabilities: capabilitiesFixture({
                  provider: {
                    accounts: [
                      { id: "default", label: null, folder_exists: true },
                      ...(accounts === "gone"
                        ? []
                        : [{ id: WORK, label: "Work", folder_exists: true }]),
                    ],
                  },
                }),
              }),
            }
          : {})}
        {...(billingBlocked
          ? {
              shell: fakeShellApi({
                settings: settingsFixture({ "onboarding.completed": true }),
                capabilities: capabilitiesFixture({
                  provider: { billing: "blocked", can_start: false, problems: [] },
                }),
              }),
            }
          : {})}
        profileLaunchApi={{ capabilities: vi.fn(), models, inspect, prepare: vi.fn() }}
        sessionPrefsApi={{ get, save }}
      />
    </ModelConnectionsContext.Provider>,
  );
  act(() => socket.open());
  return { container, viki, socket, durable, get, save, models };
}

function chipText(container: HTMLElement): string | null {
  return container.querySelector(".model-chip")?.textContent ?? null;
}

function pick(container: HTMLElement, label: string): void {
  fireEvent.click(container.querySelector(".model-chip") as HTMLElement);
  fireEvent.click(within(screen.getByRole("menu")).getByText(label));
}

function opens(socket: FakeSocket, sessionId?: string): Record<string, unknown>[] {
  return socket.sent.filter(
    (sent) =>
      sent.type === "session.open" && (sessionId === undefined || sent.session_id === sessionId),
  );
}

function composerBox(container: HTMLElement): HTMLTextAreaElement {
  const box = container.querySelector<HTMLTextAreaElement>('[data-region="conversation"] textarea');
  if (!box) throw new Error("no composer");
  return box;
}

function typeAndSend(container: HTMLElement, text: string): void {
  fireEvent.change(composerBox(container), { target: { value: text } });
  fireEvent.keyDown(composerBox(container), { key: "Enter" });
}

test.each([false, true])(
  "first Send carries the displayed raw model rather than a later default (%s)",
  async (customDefault) => {
    const { container, viki, socket, get, save, durable } = renderApp({
      customDefault,
      manual: true,
    });
    try {
      await act(async () => Promise.resolve());
      const key = get.mock.calls[0]?.[0] as string;
      await waitFor(() => expect(chipText(container)).not.toBeNull());
      const expected = customDefault
        ? "viki-llm/11111111-1111-4111-8111-111111111111/example/model"
        : null;
      get.mockResolvedValue({ model: "later-default", effort: "high" });
      const start = vi.spyOn(viki.actions, "newSession");
      typeAndSend(container, "keep this prompt");
      expect(start.mock.calls).toEqual([[key, expected]]);
      expect(opens(socket, key)[0]).toHaveProperty("expected_model", expected);
      expect(save).not.toHaveBeenCalled();
      expect(durable.submissions).toEqual([]); // no generation/barrier, so no durable first prompt
      act(() => socket.synchronize(key));
      await waitFor(() => expect(durable.submissions).toHaveLength(1));
    } finally {
      await act(async () => viki.client.close());
    }
  },
);

test("an effort-only save cannot replace the model snapshot captured before its reply", async () => {
  const { container, viki, socket, get, save } = renderApp({ customDefault: true, manual: true });
  try {
    await act(async () => Promise.resolve());
    await waitFor(() => expect(chipText(container)).not.toBeNull());
    const key = get.mock.calls[0]?.[0] as string;
    const written = deferred<ChatPrefs>();
    save.mockReturnValue(written.promise);
    pick(container, "max");
    typeAndSend(container, "first prompt");
    await act(async () => Promise.resolve());
    expect(opens(socket)).toEqual([]);
    await act(async () => written.resolve({ model: "later-default", effort: "max" }));
    expect(save).toHaveBeenCalledExactlyOnceWith(key, { effort: "max" });
    expect(opens(socket, key)[0]).toHaveProperty(
      "expected_model",
      "viki-llm/11111111-1111-4111-8111-111111111111/example/model",
    );
  } finally {
    await act(async () => viki.client.close());
  }
});

test("a later picker change pauses the first Send until the new model is confirmed", async () => {
  const { container, viki, socket, durable, get, save } = renderApp();
  try {
    await waitFor(() => expect(chipText(container)).not.toBeNull());
    const key = get.mock.calls[0]?.[0] as string;
    const written = deferred<ChatPrefs>();
    save
      .mockReturnValueOnce(written.promise)
      .mockResolvedValueOnce({ model: "opus", effort: "high" });
    pick(container, "Sonnet");
    typeAndSend(container, "first prompt");
    await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith(key, { model: "sonnet" }));
    pick(container, "Opus");
    await act(async () => written.resolve({ model: "sonnet", effort: "high" }));
    expect(opens(socket)).toEqual([]);
    expect(durable.submissions).toHaveLength(0);
    expect(composerBox(container).value).toBe("first prompt");
    await screen.findByText(PREFS_NOT_SAVED);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(durable.submissions).toHaveLength(1));
    expect(save).toHaveBeenNthCalledWith(2, key, { model: "opus" });
    expect(opens(socket, key)).toMatchObject([{ expected_model: "opus" }]);
  } finally {
    await act(async () => viki.client.close());
  }
});

test("model_review_required keeps the same draft editable and Reopen never sends it automatically", async () => {
  const { container, viki, socket, get, durable } = renderApp({
    customDefault: true,
    manual: true,
  });
  try {
    await act(async () => Promise.resolve());
    await waitFor(() => expect(chipText(container)).not.toBeNull());
    const key = get.mock.calls[0]?.[0] as string;
    const input = composerBox(container);
    typeAndSend(container, "keep this prompt");
    const request_id = opens(socket, key)[0]?.request_id;
    act(() =>
      socket.receive({
        v: 2,
        type: "session.open.refused",
        session_id: key,
        request_id,
        generation: "",
        seq: 0,
        data: { reason: "model_review_required" },
      }),
    );
    await act(async () => Promise.resolve());
    expect(composerBox(container)).toBe(input);
    expect(input.value).toBe("keep this prompt");
    expect(
      screen.getByText(
        "Review the model before sending. Your message has not been sent. Reopen this chat to check the current model.",
      ),
    ).not.toBeNull();
    expect(screen.queryByText("This conversation is unavailable.")).toBeNull();
    expect(
      (container.querySelector('.model-chip[aria-haspopup="menu"]') as HTMLButtonElement).disabled,
    ).toBe(true);
    expect(durable.submissions).toEqual([]);
    fireEvent.change(input, { target: { value: "keep this newer prompt" } });
    get.mockResolvedValue({ model: "current-model", effort: "high" });
    const reopen = vi.spyOn(viki.actions, "newSession");
    fireEvent.click(screen.getByRole("button", { name: "Reopen chat" }));
    expect(reopen.mock.calls).toEqual([[key]]);
    expect(opens(socket, key)).toHaveLength(2);
    expect(opens(socket, key)[1]).not.toHaveProperty("expected_model");
    expect(durable.submissions).toEqual([]);
    expect(
      (container.querySelector('.model-chip[aria-haspopup="menu"]') as HTMLButtonElement).disabled,
    ).toBe(true);
    act(() => socket.synchronize(key));
    await act(async () => Promise.resolve());
    expect(input.value).toBe("keep this newer prompt");
    expect(durable.submissions).toEqual([]);
    expect(
      (container.querySelector('.model-chip[aria-haspopup="menu"]') as HTMLButtonElement).disabled,
    ).toBe(false);
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(durable.submissions).toHaveLength(1));
    expect(durable.submissions[0]?.session_id).toBe(key);
  } finally {
    await act(async () => viki.client.close());
  }
});

async function openRow(container: HTMLElement, sessionId: string): Promise<void> {
  const row = await waitFor(() => {
    const found = container.querySelector<HTMLElement>(`[data-session-id="${sessionId}"]`);
    if (!found) throw new Error("no row yet");
    return found;
  });
  fireEvent.click(row);
}

test("at start, with nothing selected, the chip reads the defaults before any send", async () => {
  const { container, viki, socket, get, models } = renderApp();
  await waitFor(() => expect(chipText(container)).toBe("Default (recommended) · high ▾"));
  expect(get).toHaveBeenCalledTimes(1);
  expect(models).toHaveBeenCalledWith("claude", expect.anything());
  expect(opens(socket)).toEqual([]);
  viki.client.close();
});

test("an existing uninitialized chat can explicitly select the current custom default with no native catalog", async () => {
  const { container, viki, socket } = renderApp({ sessions: [ROW], customDefault: true });
  try {
    await openRow(container, ROW);
    await waitFor(() => expect(chipText(container)).toBe("My connection · example/model · high ▾"));
    pick(container, "My connection · example/model");
    await waitFor(() =>
      expect(container.querySelector(".chip-note")?.getAttribute("data-kind")).toBe("applied"),
    );
    expect(
      socket.sent
        .filter((sent) => sent.type === "session.set_model")
        .map((sent) => [sent.session_id, sent.model]),
    ).toEqual([[ROW, "viki-llm/11111111-1111-4111-8111-111111111111/example/model"]]);
  } finally {
    viki.client.close();
  }
});

test("an existing uninitialized chat can explicitly select the current native default", async () => {
  const { container, viki, socket } = renderApp({ sessions: [ROW] });
  try {
    await openRow(container, ROW);
    await waitFor(() => expect(chipText(container)).toBe("Default (recommended) · high ▾"));
    pick(container, "Default (recommended)");
    await waitFor(() =>
      expect(container.querySelector(".chip-note")?.getAttribute("data-kind")).toBe("applied"),
    );
    expect(
      socket.sent.filter((sent) => sent.type === "session.set_model").map((sent) => sent.model),
    ).toEqual(["default"]);
  } finally {
    viki.client.close();
  }
});

test("a native billing refusal leaves New session usable for an explicit custom model pick", async () => {
  const { container, viki, socket } = renderApp({ customDefault: true, billingBlocked: true });
  try {
    await waitFor(() => expect(chipText(container)).toBe("My connection · example/model · high ▾"));
    const button = container.querySelector<HTMLButtonElement>('[data-region="new-session"]');
    if (!button) throw new Error("no New session button");
    expect(button?.disabled).toBe(false);
    fireEvent.click(button);
    await waitFor(() => expect(opens(socket)).toHaveLength(1));
    pick(container, "My connection · example/model");
    await waitFor(() =>
      expect(socket.sent.filter((sent) => sent.type === "session.set_model")).toHaveLength(1),
    );
    expect(screen.getByRole("status", { name: "Chat activity" }).textContent).not.toContain(
      "unavailable",
    );
  } finally {
    viki.client.close();
  }
});

test("a new chat's pick moves the label without a socket frame, and Send writes it before the chat's first session.open", async () => {
  const { container, viki, socket, durable, get, save } = renderApp();
  await waitFor(() => expect(chipText(container)).toBe("Default (recommended) · high ▾"));
  const key = get.mock.calls[0]?.[0] as string;
  const written = deferred<ChatPrefs>();
  const opensAtWrite: number[] = [];
  save.mockImplementation((sessionId) => {
    opensAtWrite.push(opens(socket, sessionId).length);
    return written.promise;
  });

  pick(container, "Sonnet");
  pick(container, "max");
  expect(chipText(container)).toBe("Sonnet · max ▾");
  expect(
    socket.sent.filter(
      (sent) => sent.type === "session.set_model" || sent.type === "session.set_effort",
    ),
  ).toEqual([]);

  typeAndSend(container, "hi");
  await waitFor(() =>
    expect(save).toHaveBeenCalledExactlyOnceWith(key, { model: "sonnet", effort: "max" }),
  );
  expect(opensAtWrite).toEqual([0]);
  expect(opens(socket, key)).toEqual([]); // held back while the write is out
  await act(async () => {
    written.resolve({ model: "sonnet", effort: "max" });
  });
  await waitFor(() => expect(opens(socket, key)).toHaveLength(1));
  await waitFor(() => expect(durable.submissions).toHaveLength(1));

  act(() => socket.receive(started(key, 1)));
  expect(chipText(container)).toBe("Sonnet 5 · max ▾");
  viki.client.close();
});

test("reverting effort while saving writes the original effort before opening", async () => {
  const { container, viki, socket, durable, get, save } = renderApp();
  try {
    await waitFor(() => expect(chipText(container)).not.toBeNull());
    const key = get.mock.calls[0]?.[0] as string;
    const written = deferred<ChatPrefs>();
    save.mockReturnValueOnce(written.promise).mockResolvedValueOnce(DEFAULTS);
    pick(container, "max");
    typeAndSend(container, "Keep this draft");
    await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith(key, { effort: "max" }));
    pick(container, "high");
    await act(async () => written.resolve({ model: null, effort: "max" }));
    expect(opens(socket)).toEqual([]);
    expect(durable.submissions).toHaveLength(0);
    expect(composerBox(container).value).toBe("Keep this draft");
    await screen.findByText(PREFS_NOT_SAVED);
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(durable.submissions).toHaveLength(1));
    expect(save).toHaveBeenNthCalledWith(2, key, { effort: "high" });
    expect(opens(socket, key)).toMatchObject([{ expected_model: null }]);
  } finally {
    viki.client.close();
  }
});

test("a failed write keeps the text and the model and effort picks after the refresh", async () => {
  const { container, viki, socket, get, save } = renderApp();
  save.mockRejectedValue(new Error("unavailable"));
  await waitFor(() => expect(chipText(container)).toBe("Default (recommended) · high ▾"));
  const key = get.mock.calls[0]?.[0] as string;
  pick(container, "Sonnet");
  pick(container, "max");

  typeAndSend(container, "hi");
  await waitFor(() =>
    expect(container.querySelector(".composer-refusal")?.textContent).toBe(PREFS_NOT_SAVED),
  );
  expect(save).toHaveBeenCalledExactlyOnceWith(key, { model: "sonnet", effort: "max" });
  expect(opens(socket)).toEqual([]);
  expect(composerBox(container).value).toBe("hi");
  await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
  expect(get).toHaveBeenLastCalledWith(key, expect.anything());
  expect(chipText(container)).toBe("Sonnet · max ▾");
  viki.client.close();
});

test("an opened chat with no live process shows its saved choice; a pick goes over the socket, then reads again", async () => {
  const { container, viki, socket, get } = renderApp({ sessions: [ROW] });
  let stored: ChatPrefs = { model: "sonnet", effort: "max" };
  const readsAfterControl: boolean[] = [];
  get.mockImplementation(async (sessionId) => {
    if (sessionId !== ROW) return DEFAULTS;
    readsAfterControl.push(socket.sent.some((sent) => sent.type === "session.set_model"));
    return stored;
  });

  await openRow(container, ROW);
  await waitFor(() => expect(chipText(container)).toBe("Sonnet · max ▾"));

  stored = { model: "opus", effort: "max" }; // what the server holds once the control lands
  pick(container, "Opus");
  expect(
    socket.sent
      .filter((sent) => sent.type === "session.set_model")
      .map((sent) => [sent.session_id, sent.model]),
  ).toEqual([[ROW, "opus"]]);
  expect(chipText(container)).toBe("Sonnet · max ▾"); // the label waits for the saved value
  await waitFor(() => {
    expect(chipText(container)).toBe("Opus · max ▾");
    expect(container.querySelector(".chip-note")?.textContent).toBe("Now using Opus");
  });
  expect(readsAfterControl).toEqual([false, true]);
  viki.client.close();
});

test("a profile-bound chat shows no chip before its first session.started and is never read", async () => {
  const inspected = deferred<PreparedProfilePreview>();
  const inspect = vi.fn<ProfileLaunchApi["inspect"]>((sessionId) =>
    sessionId === ROW ? inspected.promise : notFound(),
  );
  const { container, viki, get } = renderApp({ inspect, sessions: [ROW] });
  await waitFor(() => expect(chipText(container)).toBe("Default (recommended) · high ▾"));

  await openRow(container, ROW);
  await waitFor(() => expect(inspect).toHaveBeenCalledWith(ROW, expect.anything()));
  expect(chipText(container)).toBeNull(); // its binding is not known yet
  await act(async () => {
    inspected.resolve(preview(ROW));
  });
  await waitFor(() => expect(composerBox(container).placeholder).toContain("Planner"));
  expect(chipText(container)).toBeNull();
  expect(get).not.toHaveBeenCalledWith(ROW, expect.anything());
  viki.client.close();
});

test("with nothing held, Send opens the chat at once and writes nothing", async () => {
  const { container, viki, socket, get, save } = renderApp();
  await waitFor(() => expect(chipText(container)).toBe("Default (recommended) · high ▾"));
  const key = get.mock.calls[0]?.[0] as string;
  typeAndSend(container, "hi");
  expect(opens(socket, key)).toHaveLength(1); // no await stood between Send and the open
  expect(save).not.toHaveBeenCalled();
  viki.client.close();
});

test("a closed chat retains its text and stored preference when reopened from the session list", async () => {
  const ROW2 = "44444444-4444-4444-8444-444444444444";
  const stored: ChatPrefs = { model: "sonnet", effort: "max" };
  const { container, viki, socket, get, save } = renderApp({ sessions: [ROW, ROW2] });
  get.mockImplementation(async (sessionId) => (sessionId === ROW ? stored : DEFAULTS));

  await openRow(container, ROW);
  await waitFor(() => expect(chipText(container)).toBe("Sonnet · max ▾"));
  fireEvent.change(composerBox(container), { target: { value: "draft for the closed chat" } });
  await act(async () => {
    await viki.actions.closeSession(ROW);
  });
  await openRow(container, ROW2);

  await openRow(container, ROW);
  await waitFor(() => expect(composerBox(container).value).toBe("draft for the closed chat"));
  await waitFor(() => expect(chipText(container)).toBe("Sonnet · max ▾"));
  const opened = opens(socket, ROW).length;
  fireEvent.keyDown(composerBox(container), { key: "Enter" });
  expect(opens(socket, ROW)).toHaveLength(opened);
  expect(save).not.toHaveBeenCalled();
  viki.client.close();
});

test("new sessions retain independent pre-start picks without a list of unfinished chats", async () => {
  const { container, viki, get } = renderApp();
  await waitFor(() => expect(chipText(container)).toBe("Default (recommended) · high ▾"));
  const firstKey = get.mock.calls[0]?.[0];
  fireEvent.change(composerBox(container), { target: { value: "never sent" } });
  const newSessionButton = container.querySelector<HTMLButtonElement>(
    '[data-region="new-session"]',
  );
  if (!newSessionButton) throw new Error("no New session button");
  fireEvent.click(newSessionButton);
  await waitFor(() => expect(composerBox(container).value).toBe(""));
  await waitFor(() => expect(get.mock.calls.at(-1)?.[0]).not.toBe(firstKey));
  expect(screen.queryByText("never sent")).toBeNull();
  viki.client.close();
});

test("a started chat keeps its text on return, without creating a new pre-start pick", async () => {
  const { container, viki, get, socket } = renderApp({ sessions: [ROW], tabs: true });
  await waitFor(() => expect(chipText(container)).toBe("Default (recommended) · high ▾"));
  const key = get.mock.calls[0]?.[0] as string;
  typeAndSend(container, "hi");
  await waitFor(() => expect(composerBox(container).value).toBe(""));
  act(() => socket.receive(started(key, 1)));
  fireEvent.change(composerBox(container), { target: { value: "second draft" } });
  await openRow(container, ROW);
  const tab = container.querySelector<HTMLElement>(`#session-tab-${key}`);
  if (!tab) throw new Error("missing original tab");
  fireEvent.click(tab);
  await waitFor(() => expect(composerBox(container).value).toBe("second draft"));
  expect(chipText(container)).toBe("Sonnet 5 · max ▾");
  viki.client.close();
});

test("text restored from send history gets a freshly minted key with the pre-start chip", async () => {
  const { container, viki, durable } = renderApp();
  await waitFor(() => expect(chipText(container)).toBe("Default (recommended) · high ▾"));

  await restoreSend(durable, "recovered text");
  await waitFor(() => expect(composerBox(container).value).toBe("recovered text"));
  await waitFor(() => expect(chipText(container)).toBe("Default (recommended) · high ▾"));
  viki.client.close();
});

test.each([true, false])(
  "a delayed first-send preference result (%s) preserves a newer chat and its draft",
  async (saved) => {
    const { container, viki, socket, durable, get, save } = renderApp({ sessions: [ROW] });
    try {
      await act(async () => Promise.resolve());
      const key = get.mock.calls[0]?.[0] as string;
      const written = deferred<ChatPrefs>();
      save.mockImplementation(async () => {
        const prefs = await written.promise;
        if (!saved) throw new Error("unavailable");
        return prefs;
      });
      pick(container, "Sonnet");
      typeAndSend(container, "message A");
      await act(async () => Promise.resolve());
      expect(save).toHaveBeenCalledTimes(1);
      await openRow(container, ROW);
      const current = composerBox(container);
      fireEvent.change(current, { target: { value: "newer draft for B" } });
      current.focus();
      current.setSelectionRange(2, 8);
      await act(async () => written.resolve({ model: "sonnet", effort: "high" }));
      expect(window.sessionStorage.getItem("viki.selected")).toBe(ROW);
      expect(composerBox(container)).toBe(current);
      expect(current.value).toBe("newer draft for B");
      expect([current.selectionStart, current.selectionEnd]).toEqual([2, 8]);
      expect(document.activeElement).toBe(current);
      expect(container.querySelector(".composer-refusal")).toBeNull();
      expect(opens(socket, key)).toHaveLength(0);
      expect(durable.submissions).toHaveLength(0);
    } finally {
      viki.client.close();
    }
  },
);

test("a delayed first send preserves a freshly restored new draft", async () => {
  const { container, viki, durable, save } = renderApp();
  try {
    await act(async () => Promise.resolve());
    const written = deferred<ChatPrefs>();
    save.mockImplementation(() => written.promise);
    pick(container, "Sonnet");
    typeAndSend(container, "message A");
    await act(async () => Promise.resolve());
    await restoreSend(durable, "fresh new draft");
    const current = composerBox(container);
    expect(current.value).toBe("fresh new draft");
    current.focus();
    await act(async () => written.resolve({ model: "sonnet", effort: "high" }));
    expect(window.sessionStorage.getItem("viki.selected")).toBeNull();
    expect(composerBox(container)).toBe(current);
    expect(current.value).toBe("fresh new draft");
    expect(document.activeElement).toBe(current);
    expect(durable.submissions).toHaveLength(0);
  } finally {
    viki.client.close();
  }
});

function accountSelect(): HTMLSelectElement {
  return screen.getByRole("combobox", {
    name: "Claude account for this chat",
  }) as HTMLSelectElement;
}

test("a new chat's chosen Claude account is saved before its first session.open", async () => {
  const { container, viki, socket, get, save } = renderApp({ accounts: true, manual: true });
  try {
    await act(async () => Promise.resolve());
    await waitFor(() => expect(accountSelect()).toBeTruthy());
    const key = get.mock.calls[0]?.[0] as string;
    expect(accountSelect().value).toBe("");
    const written = deferred<ChatPrefs>();
    save.mockReturnValue(written.promise);
    fireEvent.change(accountSelect(), { target: { value: WORK } });
    typeAndSend(container, "first prompt");
    await act(async () => Promise.resolve());
    expect(save).toHaveBeenCalledExactlyOnceWith(key, { claude_account: WORK });
    expect(opens(socket)).toEqual([]);
    await act(async () => written.resolve(DEFAULTS));
    expect(opens(socket, key)).toHaveLength(1);
  } finally {
    await act(async () => viki.client.close());
  }
});

test("a failed account save waits for Send again before opening with the same choice", async () => {
  const { container, viki, socket, durable, get, save } = renderApp({ accounts: true });
  try {
    await waitFor(() => expect(accountSelect()).toBeTruthy());
    const key = get.mock.calls[0]?.[0] as string;
    save.mockRejectedValueOnce(new Error("unavailable")).mockResolvedValueOnce(DEFAULTS);
    fireEvent.change(accountSelect(), { target: { value: WORK } });
    typeAndSend(container, "first prompt");
    await screen.findByText(PREFS_NOT_SAVED);
    expect(save).toHaveBeenCalledExactlyOnceWith(key, { claude_account: WORK });
    expect(accountSelect().value).toBe(WORK);
    expect(composerBox(container).value).toBe("first prompt");
    expect(opens(socket)).toEqual([]);
    expect(durable.submissions).toEqual([]);
    fireEvent.keyDown(composerBox(container), { key: "Enter" });
    await waitFor(() => expect(durable.submissions).toHaveLength(1));
    expect(save).toHaveBeenNthCalledWith(2, key, { claude_account: WORK });
    expect(opens(socket, key)).toHaveLength(1);
  } finally {
    await act(async () => viki.client.close());
  }
});

test("returning to inheritance after a lost response clears the prior pick before open", async () => {
  const { container, viki, socket, get, save } = renderApp({ accounts: true, manual: true });
  try {
    await waitFor(() => expect(accountSelect()).toBeTruthy());
    const key = get.mock.calls[0]?.[0] as string;
    const clearing = deferred<ChatPrefs>();
    save.mockRejectedValueOnce(new Error("unavailable")).mockReturnValueOnce(clearing.promise);
    fireEvent.change(accountSelect(), { target: { value: "default" } });
    typeAndSend(container, "first prompt");
    await screen.findByText(PREFS_NOT_SAVED);
    expect(save).toHaveBeenCalledExactlyOnceWith(key, { claude_account: "default" });
    fireEvent.change(accountSelect(), { target: { value: "" } });
    fireEvent.keyDown(composerBox(container), { key: "Enter" });
    expect(save).toHaveBeenNthCalledWith(2, key, { claude_account: "inherit" });
    expect(opens(socket)).toEqual([]);
    await act(async () => clearing.resolve(DEFAULTS));
    expect(opens(socket, key)).toHaveLength(1);
  } finally {
    await act(async () => viki.client.close());
  }
});

test("a save that finishes after leaving a draft keeps its account visible on return", async () => {
  const { container, viki, socket, get, save } = renderApp({
    accounts: true,
    tabs: true,
    sessions: [ROW],
  });
  try {
    await waitFor(() => expect(accountSelect()).toBeTruthy());
    const key = get.mock.calls[0]?.[0] as string;
    const written = deferred<ChatPrefs>();
    save.mockReturnValueOnce(written.promise).mockResolvedValueOnce(DEFAULTS);
    fireEvent.change(accountSelect(), { target: { value: WORK } });
    typeAndSend(container, "first prompt");
    expect(save).toHaveBeenCalledExactlyOnceWith(key, { claude_account: WORK });
    await openRow(container, ROW);
    await act(async () => written.resolve(DEFAULTS));
    expect(opens(socket, key)).toEqual([]);
    fireEvent.click(screen.getByRole("tab", { name: "Draft 1" }));
    expect(screen.getByRole("alert").textContent).toContain("This message was not sent");
    expect(accountSelect().value).toBe(WORK);
    expect(composerBox(container).value).toBe("first prompt");
    fireEvent.change(accountSelect(), { target: { value: "" } });
    fireEvent.keyDown(composerBox(container), { key: "Enter" });
    await waitFor(() => expect(opens(socket, key)).toHaveLength(1));
    expect(save).toHaveBeenNthCalledWith(2, key, { claude_account: "inherit" });
  } finally {
    await act(async () => viki.client.close());
  }
});

test("the folder's or Bot's choice sends no account and opens at once", async () => {
  const { container, viki, socket, get, save } = renderApp({ accounts: true, manual: true });
  try {
    await act(async () => Promise.resolve());
    await waitFor(() => expect(accountSelect()).toBeTruthy());
    const key = get.mock.calls[0]?.[0] as string;
    fireEvent.change(accountSelect(), { target: { value: WORK } });
    fireEvent.change(accountSelect(), { target: { value: "" } });
    typeAndSend(container, "first prompt");
    expect(save).not.toHaveBeenCalled();
    expect(opens(socket, key)).toHaveLength(1);
  } finally {
    await act(async () => viki.client.close());
  }
});

test("where the folder's pick names an account that is gone, a new chat can start on the default", async () => {
  const { container, viki, get, save } = renderApp({ accounts: "gone", manual: true });
  try {
    await act(async () => Promise.resolve());
    await waitFor(() => expect(accountSelect()).toBeTruthy());
    const key = get.mock.calls[0]?.[0] as string;
    save.mockResolvedValue(DEFAULTS);
    fireEvent.change(accountSelect(), { target: { value: "default" } });
    typeAndSend(container, "first prompt");
    await act(async () => Promise.resolve());
    expect(save).toHaveBeenCalledExactlyOnceWith(key, { claude_account: "default" });
  } finally {
    await act(async () => viki.client.close());
  }
});

test("without an extra account this launch, a new chat offers no account select", async () => {
  const { viki, container } = renderApp({ manual: true });
  try {
    await act(async () => Promise.resolve());
    await waitFor(() => expect(chipText(container)).not.toBeNull());
    expect(screen.queryByRole("combobox", { name: "Claude account for this chat" })).toBeNull();
  } finally {
    await act(async () => viki.client.close());
  }
});
