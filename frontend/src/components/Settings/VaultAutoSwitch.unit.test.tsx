import { expect, test } from "vitest";
import type { SettingsView, WorkspaceJson } from "../../clients/app/shellApi";
import { listingFixture, settingsFixture, workspaceFixture } from "../../testShell";
import { vaultAutoOn } from "./VaultAutoSwitch";

const KEY = "bots.manual_vaults";
const ID = "11111111-1111-4111-8111-111111111111";
const OTHER = "11111111-1111-4111-8111-111111111100";

/** Settings with the manual list stored as `ids`; `undefined` stores none, as a fresh install. */
function settingsOf(
  ids: readonly string[] | undefined,
  over: Partial<SettingsView> = {},
): SettingsView {
  const base = settingsFixture();
  const effective = { ...base.effective };
  if (ids !== undefined) effective[KEY] = JSON.stringify(ids);
  return { ...base, effective, ...over };
}

function setup(
  row: Partial<WorkspaceJson> = {},
  settings: SettingsView | null = settingsOf(undefined),
  chatOnly = false,
) {
  const active = workspaceFixture({ workspace_id: ID, name: "Active", ...row });
  return vaultAutoOn(
    {
      workspaces: { ...listingFixture([active]), chat_only: chatOnly },
      settings,
    },
    ID,
  );
}

test("eligible vaults start automatically without a setting", () => {
  expect(setup()).toBe(true);
  expect(setup({ policy: "protected" })).toBe(true);
  expect(setup({}, settingsOf([OTHER]))).toBe(true);
});

test("the eligibility checks and existing opt-outs still apply", () => {
  expect(setup({}, settingsOf([ID]))).toBe(false);
  expect(setup({}, settingsOf([], { read_only: true }))).toBe(false);
  expect(setup({}, null)).toBe(false);
  expect(setup({}, settingsOf([]), true)).toBe(false);
  expect(setup({ bootstrap: "pending" })).toBe(false);
  expect(setup({ persistent: false })).toBe(false);
  expect(setup({ policy: "existing_readonly" })).toBe(false);
  expect(setup({}, settingsOf([], { effective: { [KEY]: "!unreadable" } }))).toBe(false);
});
