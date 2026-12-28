/** Settings › Chat's Claude accounts: the list, Add with its client-side checks, Remove, Sign in
 * for the accounts this launch runs, and (through DocumentPage) the server's field code under the
 * row. */
import {
  act,
  cleanup,
  fireEvent,
  render as renderView,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, expect, test, vi } from "vitest";
import type { AccountApi } from "../../clients/app/accountApi";
import {
  type ClaudeAccountView,
  type KeySpec,
  type SettingsPatchResult,
  type SettingsView,
  ShellApiError,
} from "../../clients/app/shellApi";
import { settingsFixture } from "../../testShell";
import { FolderPickerContext } from "../Onboarding/FolderPicker";
import { ClaudeAccountsField } from "./ClaudeAccountsField";
import { ACCOUNTS_KEY } from "./claudeAccounts";
import { DocumentPage } from "./DocumentPage";

let selectedFolder = "";
function render(view: ReactElement) {
  return renderView(view, {
    wrapper: ({ children }) => (
      <FolderPickerContext.Provider
        value={{
          status: { available: true, multiple: false, reason: null },
          pick: async () => [selectedFolder],
        }}
      >
        {children}
      </FolderPickerContext.Provider>
    ),
  });
}

async function chooseFolder(path: string) {
  selectedFolder = path;
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Browse…" }));
  });
}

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
  options: { signIn?: AccountApi; readOnly?: boolean } = {},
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

function written(
  onChange: ReturnType<typeof vi.fn>,
  current: unknown = JSON.stringify(SAVED),
): unknown {
  const update = onChange.mock.calls.at(-1)?.[0] as (current: unknown) => string;
  return JSON.parse(update(current));
}

async function fill(label: string, folder: string): Promise<void> {
  fireEvent.change(screen.getByLabelText("Name"), { target: { value: label } });
  await chooseFolder(folder);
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

test("Add appends the account with a fresh id and clears once the list holds it", async () => {
  vi.spyOn(crypto, "randomUUID").mockReturnValue(NEW_ID);
  const { onChange, rerender } = renderField();
  await fill("  Side project ", "D:\\claude-side");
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
  ["Side", "claude\\side", "Choose a folder for this account."],
  ["Side", "/home/me/claude", "Choose a folder for this account."],
  ["Side", "c:\\CLAUDE\\WORK", "This folder is already listed."],
])("Add refuses %j / %j before anything is sent", async (label, folder, message) => {
  const { onChange } = renderField();
  await fill(label, folder);
  expect(onChange).not.toHaveBeenCalled();
  expect(screen.getByRole("alert").textContent).toBe(message);
});

test("a POSIX desktop wants a path that starts with a slash", async () => {
  vi.spyOn(navigator, "platform", "get").mockReturnValue("Linux x86_64");
  const { onChange } = renderField("[]");
  await fill("Side", "C:\\claude");
  expect(screen.getByRole("alert").textContent).toBe("Choose a folder for this account.");
  await fill("Side", "/home/me/.claude-side");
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
  const open = vi.fn<AccountApi["startLogin"]>(async () => {});
  renderField(JSON.stringify(SAVED), { signIn: { startLogin: open, limits: async () => null } });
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
    "Use the window that opened to finish signing in.",
  );
  await act(async () => {
    fireEvent.click(
      screen.getByRole("button", { name: "Sign in to Default (this computer's Claude Code home)" }),
    );
  });
  expect(open.mock.calls.at(-1)?.[1]).toBe("default");
});

test.each([
  [
    "unknown_account",
    "This account isn't in use in this launch. Restart VIKI Agent, then sign in.",
  ],
  [
    "start_failed",
    "The sign-in window could not open. In a terminal, set CLAUDE_CONFIG_DIR to this account's folder, then run claude auth login.",
  ],
])("a sign-in refused with %s says why on its own row", async (code, words) => {
  const { AccountApiError } = await import("../../clients/app/accountApi");
  const open = vi.fn<AccountApi["startLogin"]>(async () => {
    throw new AccountApiError(code);
  });
  renderField(JSON.stringify(SAVED), { signIn: { startLogin: open, limits: async () => null } });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Sign in to Work" }));
  });
  expect(screen.getByRole("alert").textContent).toBe(words);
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

test("a second Add waits for the first, and a refused save frees it with the text kept", async () => {
  const onChange = vi.fn<(update: (current: unknown) => string, onRefused?: () => void) => void>();
  render(
    <ClaudeAccountsField
      value={JSON.stringify(SAVED)}
      active={ACTIVE}
      labelId="accounts-label"
      readOnlyNoticeId={null}
      onChange={onChange}
    />,
  );
  const label = screen.getByLabelText("Name") as HTMLInputElement;
  fireEvent.change(label, { target: { value: "Play" } });
  await chooseFolder("C:\\Claude\\play");
  const add = screen.getByRole("button", { name: "Add account" });
  fireEvent.click(add);
  fireEvent.click(add);
  expect(onChange).toHaveBeenCalledTimes(1);
  act(() => onChange.mock.calls[0]?.[1]?.());
  expect(label.value).toBe("Play");
  fireEvent.click(add);
  expect(onChange).toHaveBeenCalledTimes(2);
});

test("a saved account skipped at start says why instead of asking for a restart", () => {
  render(
    <ClaudeAccountsField
      value={JSON.stringify(SAVED)}
      active={[{ id: "default", label: null, folder_exists: true, skipped: [HOME] }]}
      labelId="accounts-label"
      readOnlyNoticeId={null}
      onChange={vi.fn()}
    />,
  );
  const row = (name: string) => screen.getByText(name).closest("li") as HTMLElement;
  expect(row("Home").textContent).toContain("Not used: this folder is the default account's");
  expect(row("Home").textContent).not.toContain("restarts");
  expect(row("Work").textContent).toContain("Not in use until VIKI Agent restarts.");
});
