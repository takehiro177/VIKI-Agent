/**
 * The live-session cap as App actually wires it, not as any one surface renders it in isolation:
 * the settings document (when it carries the key) decides what New session and the new-chat send
 * gate on, ahead of the server's reported snapshot value and the built-in 3; a live PATCH result
 * moves that gate with no remount; and "Change limit" — from the toast or a too_many_sessions
 * error card — opens Settings › Chat at the same field,
 * already focused. The resolver's own rules live in state/live.unit.test.ts, the toast's two
 * frozen sentences in accept/m3c and the frozen 3-with-nothing-set default in accept/m4b; this
 * file is only the seam between App and the document.
 */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import type { AgentChangesApi } from "../../clients/app/agentChangesApi";
import type { KeySpec, SettingsView as SettingsDocument } from "../../clients/app/shellApi";
import type { SessionMetadataApi } from "../../clients/conversations/sessionMetadataApi";
import { createFakeDecisionLoopApi } from "../../clients/decisionLoop/fake";
import { t } from "../../i18n/t";
import type { Envelope, EventMap } from "../../protocol";
import { fakeDurable } from "../../testDurable";
import {
  capabilitiesFixture,
  type DeferredShellApi,
  deferredShellApi,
  type FakeShellApi,
  fakeShellApi,
  listingFixture,
  settingsFixture,
} from "../../testShell";

afterEach(cleanup);

function frame<K extends keyof EventMap>(
  session: string,
  seq: number,
  type: K,
  data: EventMap[K],
): Envelope {
  return {
    v: 2,
    generation: GENERATION,
    request_id: "",
    type,
    session_id: session,
    seq,
    data,
  } as Envelope;
}

// `chat.max_live_sessions` never joins testShell's SPECS (a frozen App test depends on its
// absence), so each case here adds it to the fixture's document itself, as the server would send
// it, with onboarding already complete so App opens straight on the chat view rather than onto
// the create/open cards (shell_only, zero registered workspaces, onboarding.completed !== true).
const BOUNDED_SPEC: KeySpec = {
  scope: "app",
  applies: "now",
  kind: "number",
  allowed: null,
  default: 30,
  personal: false,
  bounds: [1, 999],
};

function documentWithLimit(value: number): SettingsDocument {
  const base = settingsFixture({ "onboarding.completed": true });
  return {
    ...base,
    effective: { ...base.effective, "chat.max_live_sessions": value },
    sources: { ...base.sources, "chat.max_live_sessions": "setting" },
    keys: { ...base.keys, "chat.max_live_sessions": BOUNDED_SPEC },
  };
}

function shellWithLimit(value: number): FakeShellApi {
  return fakeShellApi({ settings: documentWithLimit(value) });
}

/** Resolves every pending deferred call of `method`: `start()`'s own first read and the one its
 * socket-open re-check fires both land in `pending`, and only the generation check decides which
 * of the two answers a late resolve of the other would be ignored for — resolving both is simpler
 * than guessing which one is still live. */
function resolvePending(api: DeferredShellApi, method: string, value: unknown): void {
  for (const call of api.pending) if (call.method === method) call.resolve(value);
}

function mount(
  options: {
    shell?: FakeShellApi;
    decisionApi?: ReturnType<typeof createFakeDecisionLoopApi>;
    organization?: SessionMetadataApi;
  } = {},
) {
  const { viki, socket } = fakeViki();
  const durable = fakeDurable();
  const utils = render(
    <App
      viki={viki}
      rest={fakeRest()}
      durable={durable}
      {...(options.shell ? { shell: options.shell } : {})}
      {...(options.decisionApi ? { decisionApi: options.decisionApi } : {})}
      {...(options.organization ? { organization: options.organization } : {})}
    />,
  );
  act(() => socket.open());
  socket.sent.length = 0;
  return { ...utils, socket };
}

async function settled(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}

const sessionOpens = (socket: ReturnType<typeof mount>["socket"]) =>
  socket.sent.filter((sent) => sent.type === "session.open");

const newSessionButton = () => screen.getByText("New session");

async function click(element: Element): Promise<void> {
  await act(async () => {
    fireEvent.click(element);
  });
}

test("a document value of 5 with no reported snapshot gates New session at 5, not the built-in 3", async () => {
  const { socket } = mount({ shell: shellWithLimit(5) });
  await settled();

  for (let i = 1; i <= 5; i++) {
    await click(newSessionButton());
    expect(sessionOpens(socket)).toHaveLength(i);
  }
  await click(newSessionButton());
  expect(sessionOpens(socket)).toHaveLength(5);
  expect(document.querySelector(".toast")?.textContent).toContain(
    "Up to 5 sessions can run at once",
  );
});

test("the toast names a chat by the name the user gave it", async () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const organization: SessionMetadataApi = {
    list: async () => [
      { session_id: id, revision: 1, title: "Tax 2026", pinned: false, archived: false },
    ],
    patch: async () => {
      throw new Error("unused");
    },
    remove: async () => true,
  };
  const { socket } = mount({ shell: shellWithLimit(1), organization });
  await settled();
  // The first report makes this window open the chat; the second one stands after its idle answer.
  for (const seq of [1, 2])
    act(() => socket.receive(frame("", seq, "vault.sessions", { others: [], live: [id] })));
  socket.sent.length = 0;
  act(() =>
    socket.receive(
      frame(id, 1, "session.started", {
        model: "sonnet",
        mode: "auto",
        effort: "low",
        commands: [],
        agents: [],
        models: [],
        cli_version: "2.1.259",
        resumed: true,
      }),
    ),
  );
  await click(newSessionButton());
  expect(sessionOpens(socket)).toHaveLength(0);
  expect(document.querySelector(".toast-row")?.textContent).toContain("Tax 2026");
});

test("a change card names a chat by the name the user gave it", async () => {
  const id = "11111111-1111-4111-8111-111111111111";
  const agentChangesApi: AgentChangesApi = {
    list: async () => ({
      seq: 1,
      notices: [],
      changes: [
        {
          change_id: "c1",
          session_id: id,
          kind: "setting",
          summary: { key: "chat.default_mode", from: "manual", to: "auto", reset: false },
          expires_in_s: 600,
        },
      ],
    }),
    decide: async () => ({ state: "applied" }),
  };
  render(
    <App
      viki={fakeViki().viki}
      rest={fakeRest({ sessions: [sessionRow({ session_id: id, title: "First words" })] })}
      durable={fakeDurable()}
      agentChangesApi={agentChangesApi}
      organization={{
        list: async () => [
          { session_id: id, revision: 1, title: "Tax 2026", pinned: false, archived: false },
        ],
        patch: async () => {
          throw new Error("unused");
        },
        remove: async () => true,
      }}
    />,
  );
  expect(await screen.findByText("Chat “Tax 2026” asks to change chat.default_mode.")).toBeTruthy();
});

test("a PATCH result the live document adopts gates the very next start, with no remount", async () => {
  const { socket } = mount({ shell: shellWithLimit(5) });
  await settled();
  await click(newSessionButton());
  await click(newSessionButton());
  expect(sessionOpens(socket)).toHaveLength(2);

  await click(screen.getByRole("button", { name: "App menu" }));
  await click(screen.getByRole("menuitem", { name: /^Settings\s*Ctrl/ }));
  await click(screen.getByRole("tab", { name: "Chat" }));
  const field = screen.getByLabelText("Sessions running at once");
  fireEvent.change(field, { target: { value: "2" } });
  await act(async () => {
    fireEvent.blur(field);
    await Promise.resolve();
    await Promise.resolve();
  });

  // New session always opens Chat first when a non-chat view is showing (handleNewSession's own
  // rule), so clicking it here from the Chat settings page proves the live gate with no extra
  // navigation step of this test's own.
  await click(newSessionButton());
  expect(sessionOpens(socket)).toHaveLength(2);
  expect(document.querySelector(".toast")?.textContent).toContain(
    "Up to 2 sessions can run at once",
  );
});

test("the toast's Change limit opens Settings › Chat with the field focused, and the toast is gone", async () => {
  const { socket } = mount({ shell: shellWithLimit(1) });
  await settled();
  await click(newSessionButton());
  await click(newSessionButton());
  expect(document.querySelector(".toast")).not.toBeNull();

  await click(screen.getByRole("button", { name: t("shell.limit.change") }));

  expect(document.querySelector(".toast")).toBeNull();
  expect(document.activeElement).toBe(screen.getByLabelText("Sessions running at once"));
  expect(sessionOpens(socket)).toHaveLength(1);
});

// F2: a focus key set while the document was still loading must not survive a page change made
// before it ever got the chance to fire — otherwise it fires later, on a Chat visit the user
// never asked to be focused into, once the document finally loads.
test("a focus key set while the document is still loading does not survive a page change away from it", async () => {
  const api = deferredShellApi();
  const { viki, socket } = fakeViki();
  render(<App viki={viki} rest={fakeRest()} durable={fakeDurable()} shell={api} />);
  act(() => socket.open());
  await settled();

  // capabilities and workspaces settle normally; settings (the document) stays pending — "still
  // loading" is this test's premise, until the resolve below.
  act(() => resolvePending(api, "capabilities", capabilitiesFixture()));
  await settled();
  act(() => resolvePending(api, "workspaces", listingFixture()));
  await settled();
  expect(api.pending.some((call) => call.method === "settings")).toBe(true);

  // Hits the built-in 3 (no document, no snapshot yet) to open the toast, same as the frozen
  // m4b default, then "Change limit" sets the focus key for chat.max_live_sessions.
  for (let i = 0; i < 3; i++) await click(newSessionButton());
  await click(newSessionButton());
  await click(screen.getByRole("button", { name: t("shell.limit.change") }));
  expect(screen.getByRole("tab", { name: "Chat", selected: true })).toBeTruthy();

  // Switches away before the document, and so the field, ever arrives.
  await click(screen.getByRole("tab", { name: "General" }));

  act(() => resolvePending(api, "settings", documentWithLimit(5)));
  await settled();

  // Back to Chat: the field exists now, but this later visit never asked to be focused into it.
  await click(screen.getByRole("tab", { name: "Chat" }));
  expect(document.activeElement).not.toBe(screen.getByLabelText("Sessions running at once"));
});

test("a too_many_sessions error card's Change limit opens the same field, focused", async () => {
  const { socket } = mount({ shell: shellWithLimit(5) });
  await settled();
  await click(newSessionButton());
  const id = sessionOpens(socket)[0]?.session_id as string;

  await act(async () => {
    socket.receive(
      frame(id, 1, "error", {
        code: "too_many_sessions",
        message: "stub refusal text",
        recoverable: true,
      }),
    );
  });
  expect(screen.getByText(t("shell.limit.error_title"))).toBeTruthy();

  await click(screen.getByRole("button", { name: t("shell.limit.change") }));

  expect(document.activeElement).toBe(screen.getByLabelText("Sessions running at once"));
});

test.each(["open", "reconnecting"])(
  "Decision can still explain a suggestion at the live chat limit while the socket is %s",
  async (status) => {
    const { socket } = mount({
      shell: shellWithLimit(1),
      decisionApi: createFakeDecisionLoopApi(),
    });
    await settled();
    await click(newSessionButton());
    expect(sessionOpens(socket)).toHaveLength(1);

    const launcherButton = document.querySelector<HTMLButtonElement>("button.dloop-launcher");
    if (!launcherButton) throw new Error("no launcher button");
    await click(launcherButton);
    await settled();
    if (status === "reconnecting") {
      act(() => socket.onclose?.({ code: 1006 }));
      await settled();
    }

    const dialog = within(screen.getByRole("dialog", { name: "VIKI" }));
    const box = dialog.getByRole("textbox", { name: "Message VIKI" });
    fireEvent.change(box, { target: { value: "What is due today?" } });
    await act(async () => void fireEvent.keyDown(box, { key: "Enter" }));
    await settled();

    expect(dialog.getByRole("log").textContent).toContain("10-projects/garden-planner/tasks.md");
    expect((box as HTMLTextAreaElement).value).toBe("");
    expect(sessionOpens(socket)).toHaveLength(1);
    expect(socket.sent.some((frame) => frame.type === "turn.send")).toBe(false);
  },
);

test("the limit toast goes once the close it offered has freed a slot", async () => {
  const { socket } = mount({ shell: shellWithLimit(1) });
  await settled();
  await click(newSessionButton());
  await click(newSessionButton());
  const close = document.querySelector(".toast .toast-row-close");
  if (!close) throw new Error("no toast row to close");

  await click(close);
  await settled();

  expect(socket.sent.filter((sent) => sent.type === "session.close")).toHaveLength(1);
  expect(document.querySelector(".toast")).toBeNull();
});
