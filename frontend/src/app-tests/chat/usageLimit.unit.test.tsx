/** A chat stopped at its usage limit: one card, a button for each alternative, nothing
 * sent. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App, type AppProps } from "../../App";
import { fakeRest, fakeViki, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import type { AccountApi, AccountStatus, AskedAccountApi } from "../../clients/app/accountApi";
import type { BotsApi } from "../../clients/messaging/botsApi";
import {
  type PreparedProfilePreview,
  ProfileLaunchApiError,
} from "../../clients/profiles/profileLaunchApi";
import { t, tf } from "../../i18n/t";
import type { Envelope, EventMap } from "../../protocol";
import type { VaultExcerptPart } from "../../state/excerptApi";
import { serializeLayout } from "../../state/paneFormat";
import { moveTab, openTab, singlePane } from "../../state/panes";
import { resetRoots } from "../../state/sessionRoots";
import { PANES_STORAGE_KEY } from "../../state/usePanes";
import type { VaultApi } from "../../state/vaultApi";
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
];
const DRAFT = "Continue where this chat stopped.";
const wait = { timeout: HANG_GUARD_MS };
const OTHER_ID = "44444444-4444-4444-8444-444444444444";
const EXCERPT: VaultExcerptPart = {
  kind: "vault_excerpt",
  vault_id: "vault",
  ref: "notes/example.md",
  start_line: 1,
  end_line: 1,
  sha256: "e".repeat(64),
};

// Hands over one excerpt where the Vault view would.
vi.mock("../../components/VaultBrowser/VaultBrowser", () => ({
  VaultBrowser: ({ onAttachExcerpt }: { onAttachExcerpt?: (part: VaultExcerptPart) => void }) => (
    <button type="button" onClick={() => onAttachExcerpt?.(EXCERPT)}>
      Attach test excerpt
    </button>
  ),
}));

afterEach(() => {
  cleanup();
  resetRoots();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.sessionStorage.clear();
});

interface Setup {
  codex?: AccountStatus["state"];
  copilot?: AccountStatus["state"];
  codexSpent?: boolean;
  claudeReady?: boolean;
  claudeSpent?: boolean;
  bot?: boolean;
  status?: "error" | "success";
  codexChat?: boolean;
  /** Another Claude Code chat in a pane beside it, which has the focus when the limit comes. */
  beside?: boolean;
  /** A picture already stored with the chat's draft. */
  picture?: boolean;
  /** A stopped reply the agent started by itself, so no message to carry over. */
  noWords?: boolean;
}

async function stopped(agent: keyof typeof OTHER | "copilot", setup: Setup = {}) {
  const { viki, socket } = fakeViki();
  const durable = fakeDurable();
  if (setup.beside) {
    vi.stubGlobal("matchMedia", (media: string) => ({
      media,
      matches: media.includes("min-width"),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    }));
    const beside = moveTab(openTab(singlePane(), ID), OTHER_ID, { group: "g1", zone: "right" });
    window.sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(beside));
  }
  if (setup.picture)
    durable.drafts.set(ID, {
      key: ID,
      revision: 1,
      text: "",
      saved_at: null,
      attachments: [
        {
          asset_id: OTHER_ID,
          media_type: "image/png",
          byte_size: 5,
          width: 2,
          height: 2,
          name: "shot.png",
          modified_at: null,
          source: "picker",
        },
      ],
    });
  const status = vi.fn<AskedAccountApi["status"]>(async () => ({
    state: setup.codex ?? "ready",
    models: MODELS,
    login_pending: false,
  }));
  const limits = vi.fn(async () => ({
    observed_at: null,
    status: null,
    limiting: null,
    utilization: null,
    resets_at: null,
    windows: setup.codexSpent ? [{ id: "five_hour", utilization: 100 / 100, resets_at: null }] : [],
  }));
  const copilotApi: AskedAccountApi = {
    status: async () => ({ state: setup.copilot ?? "ready", models: MODELS, login_pending: false }),
    limits: vi.fn(async () => null),
    startLogin: vi.fn(),
    cancelLogin: vi.fn(),
  };
  const codexProviderApi: AskedAccountApi = {
    status,
    limits,
    startLogin: vi.fn(),
    cancelLogin: vi.fn(),
  };
  const get = vi.fn<AccountApi["limits"]>(async () =>
    setup.claudeSpent
      ? {
          observed_at: null,
          status: "rejected",
          limiting: "five_hour",
          utilization: 1,
          resets_at: null,
          windows: [],
        }
      : null,
  );
  const vault = workspaceFixture();
  const preview = {
    session_id: ID,
    workspace_id: vault.workspace_id,
    profile_id: "profile",
    identity: { name: "Linden" },
    runtime: agent,
    profile_revision: 1,
    launchable: true,
    blockers: [],
    warnings: [],
    prefs: { mode: "plan", effort: "high", model: null },
    fields: [],
    draft: { key: ID, revision: 0, text: "", saved_at: null, attachments: [] },
  } as unknown as PreparedProfilePreview;
  const inspect: NonNullable<AppProps["profileLaunchApi"]>["inspect"] = async () => {
    if (setup.bot) return preview;
    throw new ProfileLaunchApiError(404, "not_found");
  };
  const bot = {
    bot_id: "bot",
    profile_id: "profile",
    workspace_id: vault.workspace_id,
    chat_session_id: ID,
    state_revision: 1,
    profile: { revision: 1, archived: false, identity: { name: "Linden" } },
    workspace: { name: vault.name, policy: "ordinary", active: true },
    chat: { profile_revision: 1, started: true, archived: false },
    routine_ids: [],
    delivery: { enabled: false, available: false, reason: "not_connected" },
    latest_delivery: null,
  };
  const botsApi = {
    list: async () => ({
      bots: [bot],
      scheduler: { state: "running", attended: true, paused: false },
    }),
    get: async () => ({ bot, chat_status: { state: "prepared", blockers: [] } }),
    chat: async () => ({ bot_id: "bot", state_revision: 1, preview }),
    threads: async () => ({ bot_id: "bot", threads: [], has_more: false }),
  } as unknown as BotsApi;
  render(
    <App
      viki={viki}
      rest={fakeRest({
        sessions: [
          sessionRow({ session_id: ID, title: "Long job", provider: agent }),
          ...(setup.codexChat || setup.beside
            ? [
                sessionRow({
                  session_id: OTHER_ID,
                  title: "Other job",
                  provider: setup.codexChat ? "codex" : "claude",
                }),
              ]
            : []),
        ],
      })}
      durable={durable}
      organization={{ list: async () => [], patch: vi.fn(), remove: vi.fn() }}
      accountApis={{
        copilot: copilotApi,
        codex: codexProviderApi,
        claude: { limits: get, startLogin: vi.fn() },
      }}
      vaultApi={{} as VaultApi}
      excerpts={{
        excerpt: async () => ({
          part: EXCERPT,
          text: "example",
          block: "example",
          block_bytes: 7,
          revision: "r1",
          modified_at: "",
        }),
      }}
      assets={{ upload: vi.fn(), read: async () => new Blob([]) }}
      {...(setup.bot
        ? {
            botsApi,
            profileApi: { list: async () => [] } as unknown as NonNullable<AppProps["profileApi"]>,
          }
        : {})}
      profileLaunchApi={{ capabilities: vi.fn(), models: vi.fn(), prepare: vi.fn(), inspect }}
      shell={fakeShellApi({
        capabilities: capabilitiesFixture({
          features: { codex: true, copilot: !!setup.copilot || agent === "copilot" },
          workspace: {
            active: { ...vault, id: vault.workspace_id, kind: "vault", layout: "unknown" },
            chat_only: false,
            selected_id: vault.workspace_id,
          },
          ...(setup.claudeReady === false
            ? { provider: { cli: "missing" as const, can_start: false } }
            : {}),
        }),
        settings: settingsFixture({ "onboarding.completed": true }),
        workspaces: {
          ...listingFixture([vault]),
          active_id: vault.workspace_id,
          chat_only: false,
        },
      })}
    />,
  );
  act(() => socket.open());
  // A Bot's chat is opened from its Bot, which is what tells the window whose it is.
  fireEvent.click(
    setup.bot
      ? await screen.findByRole("button", { name: "Open Linden" }, wait)
      : ((await screen.findAllByText("Long job", { selector: "span" }, wait))[0] as HTMLElement),
  );
  await waitFor(
    () =>
      expect(
        socket.sent.some((message) => message.type === "session.open" && message.session_id === ID),
      ).toBe(true),
    wait,
  );
  if (setup.beside) {
    // Once its agent menu is there, the chat is loaded; then the other pane takes the focus.
    const [left, right] = panes() as [HTMLElement, HTMLElement];
    fireEvent.pointerDown(right);
    fireEvent.pointerDown(left);
    await within(left).findByRole("button", { name: "Agent: Claude Code" }, wait);
    fireEvent.pointerDown(right);
  }
  const event = <K extends keyof EventMap>(seq: number, type: K, data: EventMap[K]) =>
    socket.receive({
      v: 2,
      type,
      seq,
      data,
      generation: GENERATION,
      request_id: "",
      session_id: ID,
    } as Envelope);
  act(() => {
    if (agent !== "claude")
      socket.receive({
        v: 2,
        type: "session.synced",
        session_id: ID,
        generation: GENERATION,
        request_id: "",
        seq: 0,
        data: { provider: agent, model: "gpt-a", effort: "low" },
      });
    if (setup.noWords) event(1, "turn.started", { turn_id: "own" });
    else event(1, "user.message", { text: "Long job", command: "", at: "" });
    event(2, "rate_limit", {
      status: "rejected",
      kind: agent === "copilot" ? "monthly" : "five_hour",
      resets_at: 0,
    });
    event(3, "turn.done", {
      status: setup.status ?? "error",
      duration_ms: 1,
      context_percent: null,
      usage: { input_tokens: 1, output_tokens: 1, cache_read_tokens: 0, cache_creation_tokens: 0 },
    });
    if (agent !== "claude")
      event(4, "error", { code: "usage_limit", message: "Usage limit", recoverable: false });
  });
  const name = t(`chat.agent.${agent}`);
  await screen.findByText(tf("chat.agent.limit.title", { agent: name }), {}, wait);
  return { socket, durable, limits, get, viki, status, copilotApi };
}

const OTHER = { codex: "Claude Code", claude: "Codex" } as const;
/** The mode that a new session of the other agent starts in. */
const MODE = { codex: "Manual", claude: "Full access" } as const;
const goesOn = (agent: keyof typeof OTHER) =>
  tf("chat.agent.next_mode", { agent: OTHER[agent], mode: MODE[agent] });
const panes = () => [...document.querySelectorAll<HTMLElement>("section.conversation.pane")];
const button = (agent: keyof typeof OTHER) =>
  screen.findByRole("button", { name: `Continue with ${OTHER[agent]}` }, wait);
const box = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });

test.each(["codex", "claude"] as const)(
  "a stopped %s chat offers the other agent, fills an empty box and sends nothing",
  async (agent) => {
    const { durable, socket } = await stopped(agent);
    expect(document.querySelectorAll(".error-card")).toHaveLength(1);
    const go = await button(agent);
    expect(screen.getAllByRole("button", { name: /^Continue with/ })).toHaveLength(1);
    await waitFor(() => expect(go.getAttribute("aria-disabled")).toBeNull(), wait);
    const opened = socket.sent.filter((message) => message.type === "session.open").length;
    fireEvent.click(go);
    expect(box().value).toBe(DRAFT);
    expect(document.activeElement).toBe(box());
    expect(screen.getByRole("button", { name: `Agent: ${OTHER[agent]}` })).toBeTruthy();
    expect(screen.getByText(goesOn(agent))).toBeTruthy();
    expect(durable.submissions).toHaveLength(0);
    expect(socket.sent.filter((message) => message.type === "session.open")).toHaveLength(opened);
  },
  TEST_HANG_GUARD_MS,
);

test(
  "a monthly Copilot stop shows one card with no invented reset or plan meter",
  async () => {
    const { copilotApi } = await stopped("copilot");
    await screen.findByRole("button", { name: "Continue with Codex" }, wait);
    expect(screen.getByRole("button", { name: "Continue with Claude Code" })).toBeTruthy();
    expect(document.querySelectorAll(".error-card")).toHaveLength(1);
    expect(screen.getByText(/monthly allowance.*reset time is unknown/)).toBeTruthy();
    expect(copilotApi.limits).not.toHaveBeenCalled();
  },
  TEST_HANG_GUARD_MS,
);

test.each(["missing", "signed_out", "ready"] as const)(
  "a stopped chat offers Copilot according to its account (%s)",
  async (copilot) => {
    const { copilotApi } = await stopped("claude", { copilot });
    await button("claude");
    const name = "Continue with GitHub Copilot";
    if (copilot === "missing") {
      expect(screen.queryByRole("button", { name })).toBeNull();
      return;
    }
    const go = await screen.findByRole("button", { name }, wait);
    expect(go.getAttribute("aria-disabled")).toBe(copilot === "ready" ? null : "true");
    fireEvent.click(go);
    if (copilot === "ready") {
      expect(
        screen.getByText(tf("chat.agent.next_mode", { agent: "GitHub Copilot", mode: "Ask" })),
      ).toBeTruthy();
      expect(box().value).toBe(DRAFT);
    } else expect(box().value).toBe("");
    expect(copilotApi.limits).not.toHaveBeenCalled();
  },
  TEST_HANG_GUARD_MS,
);

test(
  "the note before a change of agent says that running commands stop",
  async () => {
    const { socket } = await stopped("claude");
    const shells = [{ block_id: "b1", description: "npm run dev", started_at: "" }];
    act(() =>
      socket.receive({
        v: 2,
        type: "background.changed",
        seq: 4,
        data: { agents: 0, shells },
        generation: GENERATION,
        request_id: "",
        session_id: ID,
      } as Envelope),
    );
    fireEvent.click(await button("claude"));
    const stops = tf("chat.agent.commands_end", { agent: "Claude Code" });
    expect(screen.getByText(`${goesOn("claude")} ${stops}`)).toBeTruthy();
  },
  TEST_HANG_GUARD_MS,
);

test.each(["codex", "claude"] as const)(
  "a stopped %s chat keeps the words already in the box",
  async (agent) => {
    await stopped(agent);
    const go = await button(agent);
    fireEvent.change(box(), { target: { value: "Keep these words" } });
    fireEvent.click(go);
    expect(box().value).toBe("Keep these words");
    expect(document.activeElement).toBe(box());
  },
  TEST_HANG_GUARD_MS,
);

test.each([
  ["codex", { claudeReady: false }, undefined],
  ["claude", { codex: "signed_out" }, "chat.agent.send.account_required"],
] as const)(
  "a stopped %s chat has the button off while the other agent is not ready",
  async (agent, setup, reason) => {
    await stopped(agent, setup);
    const go = await button(agent);
    await waitFor(() => expect(go.getAttribute("aria-disabled")).toBe("true"), wait);
    const said = document.getElementById(go.getAttribute("aria-describedby") as string);
    if (reason) expect(said?.textContent).toBe(tf(reason, { agent: OTHER[agent] }));
    else expect(said?.textContent).toBeTruthy();
    fireEvent.click(go);
    expect(box().value).toBe("");
  },
  TEST_HANG_GUARD_MS,
);

test.each([
  ["codex", { claudeSpent: true }],
  ["claude", { codexSpent: true }],
] as const)(
  "a stopped %s chat says when the other agent is at its limit too",
  async (agent, setup) => {
    const { get, limits } = await stopped(agent, setup);
    const go = await button(agent);
    await screen.findByText(tf("chat.agent.limit.too", { agent: OTHER[agent] }), {}, wait);
    expect(go.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(go);
    expect(box().value).toBe("");
    // Claude's limit is that of the account this chat would run on.
    if (agent === "codex") expect(get).toHaveBeenCalledWith(undefined, { sessionId: ID });
    else expect(limits).toHaveBeenCalled();
  },
  TEST_HANG_GUARD_MS,
);

test.each([
  ["codex", "a Bot chat", { bot: true }],
  ["claude", "a Bot chat", { bot: true }],
  ["codex", "a chat whose last reply finished", { status: "success" }],
  ["claude", "a chat whose last reply finished", { status: "success" }],
  ["claude", "a window with Codex not installed", { codex: "missing" }],
] as const)(
  "a %s limit card has no button in %s",
  async (agent, _, setup) => {
    await stopped(agent, setup);
    // Let the binding and account reads land before looking for a button.
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    expect(screen.queryByRole("button", { name: /^Continue with/ })).toBeNull();
  },
  TEST_HANG_GUARD_MS,
);

test(
  "a click keeps the effort already picked for the other agent",
  async () => {
    const { durable } = await stopped("claude");
    const go = await button("claude");
    await waitFor(() => expect(go.getAttribute("aria-disabled")).toBeNull(), wait);
    fireEvent.click(screen.getByRole("button", { name: "Agent: Claude Code" }));
    fireEvent.click(screen.getByRole("menuitem", { name: /Continue with Codex/ }));
    const chip = () => document.querySelector(".model-chip") as HTMLElement;
    await waitFor(() => expect(chip().textContent).toContain("low"), wait);
    fireEvent.click(chip());
    fireEvent.click(within(screen.getByRole("menu")).getByText("high"));
    await waitFor(() => expect(chip().textContent).toContain("high"), wait);
    fireEvent.click(go);
    expect(chip().textContent).toContain("high");
    expect(box().value).toBe(DRAFT);
    expect(document.activeElement).toBe(box());
    expect(durable.submissions).toHaveLength(0);
  },
  TEST_HANG_GUARD_MS,
);

test(
  "a box that holds only blank text gets the words",
  async () => {
    await stopped("codex");
    const go = await button("codex");
    await waitFor(() => expect(go.getAttribute("aria-disabled")).toBeNull(), wait);
    fireEvent.change(box(), { target: { value: "  \n " } });
    fireEvent.click(go);
    expect(box().value).toBe(DRAFT);
  },
  TEST_HANG_GUARD_MS,
);

test.each(["saveDraft", "submitCommand"] as const)(
  "the button is off with the box's reason while %s of a message is on its way",
  async (held) => {
    const { durable } = await stopped("claude");
    const go = await button("claude");
    await waitFor(() => expect(go.getAttribute("aria-disabled")).toBeNull(), wait);
    const hang = vi.spyOn(durable, held).mockReturnValue(new Promise<never>(() => {}));
    fireEvent.change(box(), { target: { value: "Again" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(hang).toHaveBeenCalled(), wait);
    await waitFor(() => expect(go.getAttribute("aria-disabled")).toBe("true"), wait);
    const said = document.getElementById(go.getAttribute("aria-describedby") as string);
    expect(said?.textContent).toBe(
      held === "saveDraft"
        ? "Sending…"
        : "The previous send is being confirmed. Use Check send result to see its state.",
    );
    const words = box().value;
    fireEvent.click(go);
    expect(box().value).toBe(words);
    expect(screen.getByRole("button", { name: "Agent: Claude Code" })).toBeTruthy();
  },
  TEST_HANG_GUARD_MS,
);

test(
  "the button is off while the chat is being handed to the other agent",
  async () => {
    const { viki } = await stopped("codex");
    const go = await button("codex");
    await waitFor(() => expect(go.getAttribute("aria-disabled")).toBeNull(), wait);
    fireEvent.click(go);
    const hang = vi
      .spyOn(viki.actions, "prepareTarget")
      .mockReturnValue(new Promise<never>(() => {}));
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(hang).toHaveBeenCalled(), wait);
    fireEvent.click(screen.getAllByText("Long job", { selector: "span" })[0] as HTMLElement);
    const back = await button("codex");
    await waitFor(() => expect(back.getAttribute("aria-disabled")).toBe("true"), wait);
    const said = document.getElementById(back.getAttribute("aria-describedby") as string);
    expect(said?.textContent).toBe("Sending…");
  },
  TEST_HANG_GUARD_MS,
);

test(
  "a click that cannot switch leaves the box and the focus alone",
  async () => {
    const { viki } = await stopped("claude");
    const go = await button("claude");
    await waitFor(() => expect(go.getAttribute("aria-disabled")).toBeNull(), wait);
    // A send that has not reached the draft store yet holds the switch and leaves the button on.
    const hang = vi
      .spyOn(viki.actions, "prepareTarget")
      .mockReturnValue(new Promise<never>(() => {}));
    fireEvent.change(box(), { target: { value: "Again" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await waitFor(() => expect(hang).toHaveBeenCalled(), wait);
    fireEvent.change(box(), { target: { value: "" } });
    box().blur();
    fireEvent.click(go);
    expect(box().value).toBe("");
    expect(document.activeElement).not.toBe(box());
    expect(screen.getByRole("button", { name: "Agent: Claude Code" })).toBeTruthy();
  },
  TEST_HANG_GUARD_MS,
);

test.each(["a picture", "a vault excerpt"] as const)(
  "a box that holds only %s gets no words",
  async (held) => {
    vi.stubGlobal(
      "URL",
      class extends URL {
        static override createObjectURL = () => "blob:synthetic";
        static override revokeObjectURL() {}
      },
    );
    await stopped("codex", { picture: held === "a picture" });
    const go = await button("codex");
    await waitFor(() => expect(go.getAttribute("aria-disabled")).toBeNull(), wait);
    if (held === "a picture") await screen.findByText("shot.png", {}, wait);
    else {
      fireEvent.click(screen.getByRole("button", { name: "Vault" }));
      fireEvent.click(await screen.findByRole("button", { name: "Attach test excerpt" }, wait));
      fireEvent.click(screen.getByRole("button", { name: "Chat" }));
      await screen.findByLabelText("Excerpts to send", {}, wait);
    }
    const again = await button("codex");
    box().blur();
    fireEvent.click(again);
    expect(box().value).toBe("");
    expect(document.activeElement).toBe(box());
    expect(screen.getByRole("button", { name: "Agent: Claude Code" })).toBeTruthy();
  },
  TEST_HANG_GUARD_MS,
);

test(
  "the button is off when the chat has nothing to carry over",
  async () => {
    await stopped("codex", { noWords: true });
    const go = await button("codex");
    await waitFor(() => expect(go.getAttribute("aria-disabled")).toBe("true"), wait);
    const said = document.getElementById(go.getAttribute("aria-describedby") as string);
    expect(said?.textContent).toBe(t("chat.agent.no_context"));
    fireEvent.click(go);
    expect(box().value).toBe("");
  },
  TEST_HANG_GUARD_MS,
);

test(
  "going on to a Codex chat checks the Codex account again, and a sign-in turns the button on",
  async () => {
    const { status } = await stopped("claude", { codex: "signed_out", codexChat: true });
    const go = await button("claude");
    await waitFor(() => expect(go.getAttribute("aria-disabled")).toBe("true"), wait);
    const before = status.mock.calls.length;
    status.mockResolvedValue({ state: "ready", models: MODELS, login_pending: false });
    fireEvent.click(screen.getByText("Other job", { selector: "span" }));
    await waitFor(() => expect(status.mock.calls.length).toBeGreaterThan(before), wait);
    fireEvent.click(screen.getAllByText("Long job", { selector: "span" })[0] as HTMLElement);
    const back = await button("claude");
    await waitFor(() => expect(back.getAttribute("aria-disabled")).toBeNull(), wait);
  },
  TEST_HANG_GUARD_MS,
);

test(
  "a chat that stops in the pane beside has its button without a click into that pane",
  async () => {
    await stopped("claude", { beside: true });
    const [left, right] = panes() as [HTMLElement, HTMLElement];
    await within(left).findByRole("button", { name: "Continue with Codex" }, wait);
    expect(right.hasAttribute("data-focused")).toBe(true);
  },
  TEST_HANG_GUARD_MS,
);
