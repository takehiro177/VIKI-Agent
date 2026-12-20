import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { ShellApiError } from "../clients/app/shellApi";
import {
  BOT_HUES_KEY,
  BOT_ICONS_KEY,
  BotHuesContext,
  createBotLookQueue,
  parseBotHues,
  parseBotIcons,
} from "../components/Bots/botHues";
import { BotHueField } from "../components/Profiles/BotHueField";
import { ProvidersPage } from "../components/Settings/ProvidersPage";
import { fakeShellApi, settingsFixture } from "../testShell";
import { createShellStore, type ShellStore } from "./shell";
import { AppStore } from "./store";
import { useSnapshot } from "./viki";

afterEach(cleanup);

/** Another window saved these settings after this window read revision 3. */
async function changedElsewhere(changes: Record<string, unknown>) {
  const api = fakeShellApi();
  const store = createShellStore(api, new AppStore());
  await Promise.all([store.refreshCapabilities(), store.refreshSettings()]);
  const current = settingsFixture(changes, { revision: 4 });
  api.data.settings = { ...current, effective: { ...current.effective, ...changes } };
  const save = api.patchSettings;
  const revisions: number[] = [];
  api.patchSettings = async (id, revision, patch) => {
    revisions.push(revision);
    if (revision !== api.data.settings.revision)
      throw new ShellApiError(409, "stale_revision", { current: api.data.settings });
    return save(id, revision, patch);
  };
  return { api, store, revisions };
}

function showProviders(store: ShellStore) {
  function Page() {
    return <ProvidersPage store={store} snapshot={useSnapshot(store)} onOpenUrl={vi.fn()} />;
  }
  render(<Page />);
  return screen.getByLabelText("Default chat agent");
}

it("Default chat agent saves on the first click after a model change elsewhere", async () => {
  const { api, store, revisions } = await changedElsewhere({ "chat.default_model": "opus" });
  const select = showProviders(store);
  await act(async () => {
    fireEvent.change(select, { target: { value: "codex" } });
  });
  expect(revisions).toEqual([3, 4]);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(api.data.settings.effective).toMatchObject({
    "chat.default_agent": "codex",
    "chat.default_model": "opus",
  });
});

it("Default chat agent reports a conflicting choice and the next choice saves", async () => {
  const { api, store, revisions } = await changedElsewhere({ "chat.default_agent": "codex" });
  const select = showProviders(store);
  await act(async () => {
    fireEvent.change(select, { target: { value: "codex" } });
  });
  expect(screen.getByRole("alert").textContent).toContain("Changed elsewhere");
  expect(revisions).toEqual([3]);
  await act(async () => {
    fireEvent.change(select, { target: { value: "claude" } });
  });
  expect(revisions).toEqual([3, 4]);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(api.data.settings.effective["chat.default_agent"]).toBe("claude");
});

it("a Bot colour retry saves and keeps another Bot's colour from the conflict", async () => {
  const bot = "11111111-1111-4111-8111-111111111111";
  const other = "22222222-2222-4222-8222-222222222222";
  const { api, store, revisions } = await changedElsewhere({
    [BOT_HUES_KEY]: JSON.stringify({ [other]: "blue" }),
  });
  const queue = createBotLookQueue({
    read: () => {
      const settings = store.getSnapshot().settings?.effective;
      return {
        hues: parseBotHues(settings?.[BOT_HUES_KEY]),
        icons: parseBotIcons(settings?.[BOT_ICONS_KEY]),
      };
    },
    patch: store.patch,
  });
  render(
    <BotHuesContext.Provider value={{ hues: {}, icons: {}, set: queue.set }}>
      <BotHueField profileId={bot} name="Nova" />
    </BotHuesContext.Provider>,
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("radio", { name: "Green" }));
  });
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(revisions).toEqual([3]);
  await act(async () => {
    fireEvent.click(screen.getByRole("radio", { name: "Teal" }));
  });
  expect(revisions).toEqual([3, 4]);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(parseBotHues(api.data.settings.effective[BOT_HUES_KEY])).toEqual({
    [bot]: "teal",
    [other]: "blue",
  });
});
