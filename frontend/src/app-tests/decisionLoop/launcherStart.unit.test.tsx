import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki } from "../../accept/m3b/fakes";
import { createFakeDecisionLoopApi, decisionLoopExamples } from "../../clients/decisionLoop/fake";
import type { ProfileApi } from "../../clients/profiles/profileApi";
import { fakeDurable } from "../../testDurable";
import { fakeShellApi, settingsFixture } from "../../testShell";

beforeEach(() => {
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.restoreAllMocks();
});

const pending = () => new Promise<never>(() => {});
const profiles: ProfileApi = {
  list: async () => [],
  get: pending,
  create: pending,
  revise: pending,
  archive: pending,
  duplicate: pending,
  compare: pending,
};

test.each([
  ["prepare", "Draft a plan"],
  ["run", "File them in a chat"],
] as const)("the launcher disables %s until a single start settles", async (work, label) => {
  const api = createFakeDecisionLoopApi();
  const first = Promise.withResolvers<void>();
  const start = api.startMission;
  const request = vi.spyOn(api, "startMission").mockImplementationOnce(async (...args) => {
    await first.promise;
    return start(...args);
  });
  const { viki, socket } = fakeViki();
  render(
    <App
      viki={viki}
      rest={fakeRest({ sessions: [] })}
      durable={fakeDurable()}
      shell={fakeShellApi({ settings: settingsFixture({ "onboarding.completed": true }) })}
      profileApi={profiles}
      decisionApi={api}
    />,
  );
  await act(async () => socket.open());
  const button = document.querySelector<HTMLButtonElement>("button.dloop-launcher");
  if (!button) throw new Error("no launcher");
  button.focus();
  await act(async () => void fireEvent.click(button));
  const dialog = within(screen.getByRole("dialog", { name: "VIKI" }));
  const item = decisionLoopExamples().launcher.items[work === "prepare" ? 0 : 3];
  if (!item) throw new Error("no example item");
  const article = dialog.getByText(item.what).closest("article");
  if (!article) throw new Error("no item card");
  const action = within(article).getByRole<HTMLButtonElement>("button", { name: label });
  await act(async () => void fireEvent.click(action));
  await act(async () => void fireEvent.click(action));
  expect(request).toHaveBeenCalledExactlyOnceWith(item.item_key, work);
  expect(action.getAttribute("aria-disabled")).toBe("true");
  await act(async () => first.resolve());
  expect(api.requests).toContainEqual({ method: "observe", args: ["acted", [item.item_key]] });
  expect(dialog.queryByRole("alert")).toBeNull();
});
