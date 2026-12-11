/** Settings › Chat's Claude accounts: the list, Add with its client-side checks, Remove, Sign in
 * for the accounts this launch runs, and (through DocumentPage) the server's field code under the
 * row. */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { ProviderLoginApi } from "../../clients/app/providerLoginApi";
import {
  type ClaudeAccountView,
  type KeySpec,
  type SettingsPatchResult,
  type SettingsView,
  ShellApiError,
} from "../../clients/app/shellApi";
import { settingsFixture } from "../../testShell";
import { ClaudeAccountsField } from "./ClaudeAccountsField";
import { ACCOUNTS_KEY } from "./claudeAccounts";
import { DocumentPage } from "./DocumentPage";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const WORK = "11111111-1111-4111-8111-111111111111";
const HOME = "22222222-2222-4222-8222-222222222222";
const NEW_ID = "33333333-3333-4333-8333-333333333333";
const SAVED = [
  { id: WORK, label: "Work", folder: "C:\\Claude\\work" },
  { id: HOME, label: "Home", folder: "C:\\Claude\\home" },
];
const ACTIVE: ClaudeAccountView[] = [
  { id: "default", label: null, folder_exists: true },
  { id: WORK, label: "Work", folder_exists: false },
];

function renderField(
  value: unknown = JSON.stringify(SAVED),
  options: { signIn?: ProviderLoginApi; readOnly?: boolean } = {},
) {
  const onChange = vi.fn<(update: (current: unknown) => string) => void>();
  const view = render(
    <ClaudeAccountsField
      value={value}
      active={ACTIVE}
      labelId="accounts-label"
      readOnlyNoticeId={options.readOnly ? "notice" : null}
      signIn={options.signIn}
      onChange={onChange}
    />,
  );
  return { onChange, ...view };
}

/** What the last change saves, built on `current` (the list the page holds). */
function written(
  onChange: ReturnType<typeof vi.fn>,
  current: unknown = JSON.stringify(SAVED),
): unknown {
  const update = onChange.mock.calls.at(-1)?.[0] as (current: unknown) => string;
  return JSON.parse(update(current));
}

function fill(label: string, folder: string): void {
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: label } });
  fireEvent.change(screen.getByLabelText("Folder"), { target: { value: folder } });
  fireEvent.click(screen.getByRole("button", { name: "Add account" }));
}

test("lists the default account first, then the saved ones with their folders", () => {
  renderField();
  const items = screen.getAllByRole("listitem");
  expect(items[0]?.textContent).toContain("Default (this computer's Claude Code home)");
  expect(within(items[0] as HTMLElement).queryByRole("button", { name: /remove/i })).toBeNull();
  expect(items[1]?.textContent).toContain("Work");
  expect(items[1]?.textContent).toContain("C:\\Claude\\work");
  expect(items[2]?.textContent).toContain("Home");
  expect(screen.getByText(/takes effect after VIKI Agent restarts/)).toBeTruthy();
});

test("Remove writes the list without that account, in order", () => {
  const { onChange } = renderField();
  fireEvent.click(screen.getByRole("button", { name: "Remove Work" }));
  expect(written(onChange)).toEqual([SAVED[1]]);
});

test("Add appends the account with a fresh id and clears once the list holds it", () => {
  vi.spyOn(crypto, "randomUUID").mockReturnValue(NEW_ID);
  const { onChange, rerender } = renderField();
  fill("  Side project ", "D:\\claude-side");
  expect(written(onChange)).toEqual([
    ...SAVED,
    { id: NEW_ID, label: "Side project", folder: "D:\\claude-side" },
  ]);
  // Until the saved list holds it, what was typed stays.
  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("  Side project ");
  rerender(
    <ClaudeAccountsField
      value={JSON.stringify([...SAVED, { id: NEW_ID, label: "Side project", folder: "D:\\x" }])}
      active={ACTIVE}
      labelId="accounts-label"
      readOnlyNoticeId={null}
      onChange={onChange}
    />,
  );
  expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("");
  expect((screen.getByLabelText("Folder") as HTMLInputElement).value).toBe("");
});

test.each([
  ["", "D:\\claude", "Enter a name."],
  ["Side", "claude\\side", "Enter the folder's full path, starting with its drive letter."],
  ["Side", "/home/me/claude", "Enter the folder's full path, starting with its drive letter."],
  ["Side", "c:\\CLAUDE\\WORK", "This folder is already listed."],
])("Add refuses %j / %j before anything is sent", (label, folder, message) => {
  const { onChange } = renderField();
  fill(label, folder);
  expect(onChange).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toBe(message);
});

test("a POSIX desktop wants a path that starts with a slash", () => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  const { onChange } = renderField("[]");
  fill("Side", "C:\\claude");
  expect(screen.getByRole("alert").textContent).toBe(
    "Enter the folder's full path, starting with /.",
  );
  fill("Side", "/home/me/.claude-side");
  expect(written(onChange, "[]")).toEqual([
    expect.objectContaining({ label: "Side", folder: "/home/me/.claude-side" }),
  ]);
});

test("eight accounts is the most: Add is off and says so", () => {
  const eight = Array.from({ length: 8 }, (_, index) => ({
    id: `${index}1111111-1111-4111-8111-111111111111`,
    label: `Account ${index}`,
    folder: `C:\\Claude\\${index}`,
  }));
  renderField(JSON.stringify(eight));
  expect((screen.getByRole("button", { name: "Add account" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  expect(screen.getByText("You can add up to 8 accounts.")).toBeTruthy();
});

test("read-only: neither Add nor Remove writes", () => {
  const { onChange } = renderField(JSON.stringify(SAVED), { readOnly: true });
  expect((screen.getByRole("button", { name: "Remove Work" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  expect((screen.getByRole("button", { name: "Add account" }) as HTMLButtonElement).disabled).toBe(
    true,
  );
  expect(onChange).not.toHaveBeenCalled();
});

test("Sign in is offered for each account this launch runs, with its own id", async () => {
  const open = vi.fn<ProviderLoginApi["open"]>(async () => {});
  renderField(JSON.stringify(SAVED), { signIn: { open } });
  expect(screen.queryByRole("button", { name: "Sign in to Home" })).toBeNull();
  const home = screen.getAllByRole("listitem")[2] as HTMLElement;
  expect(home.textContent).toContain("Not in use until VIKI Agent restarts.");
  const work = screen.getAllByRole("listitem")[1] as HTMLElement;
  expect(work.textContent).toContain("Folder not found yet. Sign in creates it.");
  const first = screen.getAllByRole("listitem")[0] as HTMLElement;
  expect(first.textContent).not.toContain("Folder not found yet");

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Sign in to Work" }));
  });
  expect(open.mock.calls.at(-1)?.[1]).toBe(WORK);
  expect(within(work).getByRole("status").textContent).toBe(
    "Finish signing in in the window that opened.",
  );
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Sign in to Default (this computer's Claude Code home)" }),
    );
  });
  expect(open.mock.calls.at(-1)?.[1]).toBe("default");
});

test("a refused sign-in says why on its own row", async () => {
  const { ProviderLoginApiError } = await import("../../clients/app/providerLoginApi");
  const open = vi.fn<ProviderLoginApi["open"]>(async () => {
    throw new ProviderLoginApiError("unknown_account");
  });
  renderField(JSON.stringify(SAVED), { signIn: { open } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Sign in to Work" }));
  });
  expect(screen.getByRole("alert").textContent).toBe(
    "This account isn't in use in this launch. Restart VIKI Agent, then sign in.",
  );
});

const ACCOUNTS_SPEC: KeySpec = {
  scope: "app",
  applies: "next_launch",
  kind: "string",
  allowed: null,
  default: "[]",
  personal: true,
};

function withAccountsKey(settings: SettingsView, value: string): SettingsView {
  return {
    ...settings,
    keys: { ...settings.keys, [ACCOUNTS_KEY]: ACCOUNTS_SPEC },
    effective: { ...settings.effective, [ACCOUNTS_KEY]: value },
    sources: { ...settings.sources, [ACCOUNTS_KEY]: "setting" },
  };
}

test("two quick Removes build on each other: the final list is empty", async () => {
  const settings = withAccountsKey(settingsFixture(), JSON.stringify(SAVED));
  // The prop never changes here (the parent has not re-rendered), as between two quick clicks.
  const sent: unknown[] = [];
  const resolvers: Array<() => void> = [];
  const patch = vi.fn(
    (changes: Record<string, unknown>) =>
      new Promise<SettingsPatchResult>((resolve) => {
        sent.push(JSON.parse(changes[ACCOUNTS_KEY] as string));
        resolvers.push(() => resolve({} as SettingsPatchResult));
      }),
  );
  render(
    <DocumentPage
      page="chat"
      settings={settings}
      headingId="heading"
      readOnlyNoticeId={null}
      patch={patch}
      onConflict={vi.fn()}
      accounts={ACTIVE}
    />,
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Remove Work" }));
    fireEvent.click(screen.getByRole("button", { name: "Remove Home" }));
  });
  await waitFor(() => expect(resolvers).toHaveLength(1));
  await act(async () => {
    resolvers[0]?.();
  });
  await waitFor(() => expect(sent).toHaveLength(2));
  await act(async () => {
    resolvers[1]?.();
  });
  expect(sent).toEqual([[SAVED[1]], []]);
});

test("on Chat, a change saves the whole list and a refused field shows under the row", async () => {
  const settings = withAccountsKey(settingsFixture(), JSON.stringify(SAVED));
  const patch = vi.fn<(changes: Record<string, unknown>) => Promise<SettingsPatchResult>>(() =>
    Promise.reject(
      new ShellApiError(400, "invalid_settings", { fields: { [ACCOUNTS_KEY]: "too_long" } }),
    ),
  );
  render(
    <DocumentPage
      page="chat"
      settings={settings}
      headingId="heading"
      readOnlyNoticeId={null}
      patch={patch}
      onConflict={vi.fn()}
      accounts={ACTIVE}
    />,
  );
  expect(screen.getByRole("heading", { name: "Claude accounts" })).toBeTruthy();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Remove Home" }));
  });
  expect(patch).toHaveBeenCalledWith({ [ACCOUNTS_KEY]: JSON.stringify([SAVED[0]]) });
  const row = document.querySelector(`[data-setting-key="${ACCOUNTS_KEY}"]`);
  expect(row?.querySelector(".settings-error")?.textContent).toBe("Outside the allowed length.");
});
