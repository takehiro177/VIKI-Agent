import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App, type AppProps } from "../../App";
import { fakeRest, fakeViki, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import type { AccountStatus } from "../../clients/app/accountApi";
import type { SessionMetadataApi } from "../../clients/conversations/sessionMetadataApi";
import { createBotsApi } from "../../clients/messaging/botsApi";
import { createProfileApi } from "../../clients/profiles/profileApi";
import { serializeLayout } from "../../state/paneFormat";
import { moveTab, openTab, singlePane } from "../../state/panes";
import { resetRoots } from "../../state/sessionRoots";
import { LAYOUT_SETTING, PANES_STORAGE_KEY } from "../../state/usePanes";
import { fakeDurable } from "../../testDurable";
import { capabilitiesFixture, fakeShellApi, settingsFixture } from "../../testShell";

const chat = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const other = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const settings = settingsFixture({ "onboarding.completed": true });
const organization: SessionMetadataApi = { list: async () => [], patch: vi.fn(), remove: vi.fn() };
const never = () => new Promise<never>(() => {});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  delete document.documentElement.dataset.appReady;
  resetRoots();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

async function launch(options: Partial<AppProps> = {}, live = true, { viki, socket } = fakeViki()) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const report = () =>
    socket.receive({
      v: 2,
      generation: GENERATION,
      request_id: "",
      type: "vault.sessions",
      session_id: "",
      seq: 0,
      data: { others: [], live: [] },
    });
  socket.open();
  if (live) report();
  const change = vi.fn<(message: string | null) => void>();
  await act(async () => {
    render(
      <App
        viki={viki}
        rest={fakeRest({ sessions: [sessionRow({ session_id: chat })] })}
        durable={fakeDurable()}
        shell={fakeShellApi({ settings })}
        organization={organization}
        onLaunchChange={change}
        {...options}
      />,
      { reactStrictMode: true },
    );
  });
  const history = (id = chat) =>
    socket.receive({
      v: 2,
      type: "history.page",
      generation: GENERATION,
      request_id: "",
      session_id: id,
      data: { events: [], next_before_uuid: null },
    });
  return { change, socket, report, history };
}

test("waits for a live report and the rails, then stays dismissed through disconnect", async () => {
  const rest = fakeRest();
  const rails = Promise.withResolvers<void>();
  const { change, report, socket } = await launch(
    {
      rest: { ...rest, rails: () => rails.promise.then(() => rest.rails()) },
    },
    false,
  );
  expect(change).toHaveBeenNthCalledWith(1, "Opening VIKI Agent…");
  expect(change).toHaveBeenLastCalledWith("Connecting…");
  await act(async () => report());
  expect(change).toHaveBeenLastCalledWith("Loading chats…");
  expect(document.documentElement.dataset.appReady).toBeUndefined();
  await act(async () => rails.resolve());
  expect(change).toHaveBeenLastCalledWith(null);
  expect(document.documentElement.dataset.appReady).toBe("true");
  const count = change.mock.calls.length;
  await act(async () => socket.onclose?.({ code: 1006 }));
  expect(change).toHaveBeenCalledTimes(count);
});

test("names the outstanding settings and folder reads", async () => {
  const shell = fakeShellApi({ settings });
  const prefs = Promise.withResolvers<void>();
  const folders = Promise.withResolvers<void>();
  const { change } = await launch({
    shell: {
      ...shell,
      settings: () => prefs.promise.then(() => settings),
      workspaces: () => folders.promise.then(() => shell.workspaces()),
    },
  });
  expect(change).toHaveBeenLastCalledWith("Loading settings…");
  await act(async () => prefs.resolve());
  expect(change).toHaveBeenLastCalledWith("Opening folders…");
  await act(async () => folders.resolve());
  expect(change).toHaveBeenLastCalledWith(null);
});

test.each([
  ["metadata", false],
  ["settings", false],
  ["metadata", true],
  ["settings", true],
] as const)(
  "restores the active tab when %s arrives last (remembered selection: %s)",
  async (last, remembered) => {
    if (remembered) sessionStorage.setItem("viki.selected", chat);
    const layout = serializeLayout(openTab(openTab(singlePane(), other), chat));
    const gate = Promise.withResolvers<void>();
    const shell = fakeShellApi({ settings });
    if (last === "metadata") sessionStorage.setItem(PANES_STORAGE_KEY, layout);
    else
      shell.settings = () =>
        gate.promise.then(() => ({
          ...settings,
          effective: { ...settings.effective, [LAYOUT_SETTING]: layout },
        }));
    const { change, history, socket } = await launch({
      shell,
      organization:
        last === "metadata"
          ? { ...organization, list: () => gate.promise.then(() => []) }
          : organization,
    });
    expect(change).not.toHaveBeenCalledWith(null);
    await act(async () => gate.resolve());
    expect(
      socket.sent.filter((item) => item.type === "session.open").map((item) => item.session_id),
    ).toEqual([chat]);
    expect(change).toHaveBeenLastCalledWith("Restoring your chat…");
    expect(change).not.toHaveBeenCalledWith(null);
    await act(async () => history());
    expect(change).toHaveBeenLastCalledWith(null);
  },
);

test.each([true, false])(
  "a remembered chat waits for source admission only without a restored pane (pane: %s)",
  async (pane) => {
    sessionStorage.setItem("viki.selected", chat);
    if (pane)
      sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(openTab(singlePane(), chat)));
    const preview = Promise.withResolvers<never>();
    const inspect = vi.fn(() => preview.promise);
    const botsApi = createBotsApi("", never);
    botsApi.list = async () => ({
      bots: [],
      scheduler: { state: "running", attended: true, paused: false },
    });
    const { change, history } = await launch({
      rest: fakeRest(),
      botsApi,
      profileApi: createProfileApi("", never),
      profileLaunchApi: { inspect, prepare: never, models: never, capabilities: never },
    });
    expect(change).toHaveBeenLastCalledWith("Restoring your chat…");
    if (pane) await act(async () => history());
    else {
      expect(inspect).toHaveBeenCalledTimes(1);
      await act(async () => preview.reject(new Error("stale")));
    }
    expect(change).toHaveBeenLastCalledWith(null);
  },
);

function splitChats(wide: boolean) {
  vi.stubGlobal("matchMedia", (query: string) => ({
    media: query,
    matches: (wide ? 1600 : 600) >= Number(/min-width:\s*(\d+)px/.exec(query)?.[1] ?? "0"),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  }));
  const layout = moveTab(openTab(singlePane(), other), chat, { group: "g1", zone: "right" });
  sessionStorage.setItem(PANES_STORAGE_KEY, serializeLayout(layout));
}

test("a failed draft in the second visible pane releases pending history in the first", async () => {
  splitChats(true);
  const durable = fakeDurable();
  const { change } = await launch({
    durable: {
      ...durable,
      getDraft: async (key) => {
        if (key === other) throw new Error("offline");
        return durable.getDraft(key);
      },
    },
  });
  expect(change).toHaveBeenLastCalledWith(null);
});

test.each([true, false])("only visible panes need their first page (wide: %s)", async (wide) => {
  splitChats(wide);
  const { change, history } = await launch();
  expect(change).not.toHaveBeenCalledWith(null);
  await act(async () => history());
  if (wide) {
    expect(change).not.toHaveBeenCalledWith(null);
    await act(async () => history(other));
  }
  expect(change).toHaveBeenLastCalledWith(null);
});

test("an admitted window waits for its own draft even after history", async () => {
  const durable = fakeDurable();
  const draft = Promise.withResolvers<void>();
  const { change, history } = await launch({
    sessionHandoff: { kind: "target", sessionId: chat },
    durable: { ...durable, getDraft: (key) => draft.promise.then(() => durable.getDraft(key)) },
  });
  await act(async () => history());
  expect(change).toHaveBeenLastCalledWith("Restoring your chat…");
  await act(async () => draft.resolve());
  expect(change).toHaveBeenLastCalledWith(null);
});

test("shows a failed draft read even with history still pending", async () => {
  const { change } = await launch({
    sessionHandoff: { kind: "target", sessionId: chat },
    durable: {
      ...fakeDurable(),
      getDraft: async () => {
        throw new Error("offline");
      },
    },
  });
  expect(change).toHaveBeenLastCalledWith(null);
});

test("a refused handoff needs neither history nor a draft", async () => {
  const { viki, socket } = fakeViki();
  vi.spyOn(socket, "synchronize").mockImplementationOnce(() => {});
  const getDraft = vi.fn(never);
  const { change } = await launch(
    {
      sessionHandoff: { kind: "target", sessionId: chat },
      durable: { ...fakeDurable(), getDraft },
    },
    false,
    { viki, socket },
  );
  expect(change).not.toHaveBeenCalledWith(null);
  await act(async () =>
    socket.receive({
      v: 2,
      type: "session.open.refused",
      session_id: chat,
      generation: "",
      request_id: "",
      seq: 0,
      data: { reason: "unavailable" },
    }),
  );
  expect(change).toHaveBeenLastCalledWith(null);
  expect(getDraft).not.toHaveBeenCalled();
});

test.each(["routines", "roots"])("waits for sidebar data when %s finishes last", async (last) => {
  const routines = Promise.withResolvers<void>();
  const roots = Promise.withResolvers<never>();
  const { change } = await launch({
    rootsApi: {
      roots: () => roots.promise,
      worktrees: async () => ({ worktrees: [], truncated: false }),
      record: never,
      create: never,
      remove: never,
      archives: never,
      cleanup: never,
      restore: never,
    },
    routinesApi: {
      list: () =>
        routines.promise.then(() => ({
          routines: [],
          scheduler: { state: "running", attended: true, paused: false },
        })),
      get: never,
      runs: never,
      preview: never,
      create: never,
      revise: never,
      setState: never,
      run: never,
    },
  });
  expect(change).toHaveBeenLastCalledWith("Loading sidebar…");
  const finishRoutines = () => routines.resolve();
  const failRoots = () => roots.reject(new Error("offline"));
  await act(async () => (last === "roots" ? finishRoutines() : failRoots()));
  expect(change).not.toHaveBeenCalledWith(null);
  await act(async () => (last === "roots" ? failRoots() : finishRoutines()));
  expect(change).toHaveBeenLastCalledWith(null);
});

test.each([true, false])(
  "checks Codex once without waiting for sign-in (draft pending: %s)",
  async (loading) => {
    const account = Promise.withResolvers<AccountStatus>();
    const status = vi.fn(() => account.promise);
    const { change } = await launch({
      shell: fakeShellApi({
        settings: settingsFixture({ "onboarding.completed": true, "chat.default_agent": "codex" }),
        capabilities: capabilitiesFixture({ features: { codex: true } }),
      }),
      accountApis: { codex: { status, limits: never, startLogin: never, cancelLogin: never } },
      durable: loading ? { ...fakeDurable(), getDraft: never } : fakeDurable(),
    });
    expect(status).toHaveBeenCalledTimes(1);
    if (!loading) expect(change).toHaveBeenLastCalledWith("Checking Codex…");
    expect(change).not.toHaveBeenCalledWith(null);
    await act(async () =>
      account.resolve({ state: "signed_out", models: [], login_pending: true }),
    );
    expect(change).toHaveBeenLastCalledWith(null);
  },
);

test.each(["recovery", "onboarding", "unauthorized", "incompatible", "error"])(
  "reveals %s even if normal chat reads never finish",
  async (route) => {
    const shell = fakeShellApi({
      settings: route === "onboarding" ? settingsFixture() : settings,
      capabilities: capabilitiesFixture({
        app: { mode: route === "recovery" ? "recovery" : "normal" },
      }),
    });
    if (route === "error")
      shell.capabilities = async () => {
        throw new Error("unavailable");
      };
    const { change, socket } = await launch(
      { shell, rest: { sessions: never, search: never, rails: never } },
      false,
    );
    if (route === "unauthorized" || route === "incompatible") {
      expect(change).not.toHaveBeenCalledWith(null);
      await act(async () => socket.onclose?.({ code: route === "unauthorized" ? 4401 : 4406 }));
    }
    expect(change).toHaveBeenLastCalledWith(null);
  },
);
