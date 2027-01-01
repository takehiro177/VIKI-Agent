import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { CheckResult } from "../../clients/app/shellApi";
import { ShellApiError } from "../../clients/app/shellApi";
import type { ShellSnapshot, ShellStore } from "../../state/shell";
import { capabilitiesFixture, settingsFixture } from "../../testShell";
import { ProvidersPage } from "./ProvidersPage";
import { READ_ONLY_NOTICE_ID } from "./ReadOnlyNotice";

afterEach(cleanup);

/** jsdom exposes `navigator.platform` through a prototype getter, so this file's own property
 * must be restored afterward or a later test silently inherits it (same pattern as
 * vaultWritePlatform.unit.test.tsx). */
function setPlatform(value: string): () => void {
  Object.defineProperty(window.navigator, "platform", { value, configurable: true });
  return () => {
    delete (window.navigator as { platform?: string }).platform;
  };
}

/** `navigator.clipboard` is not a real property in jsdom; each test that stubs it must restore
 * the original afterward, or a later test in this file silently inherits a stale mock (same
 * pattern as ExportPanel.unit.test.tsx). */
function stubClipboard(write: ReturnType<typeof vi.fn>): () => void {
  const original = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText: write },
    configurable: true,
  });
  return () => {
    if (original) Object.defineProperty(navigator, "clipboard", original);
    else Reflect.deleteProperty(navigator, "clipboard");
  };
}

function snapshotFixture(overrides: Partial<ShellSnapshot> = {}): ShellSnapshot {
  return {
    capabilities: capabilitiesFixture(),
    capabilitiesStatus: "ready",
    settings: null,
    settingsStatus: "unavailable",
    workspaces: null,
    workspacesStatus: "unavailable",
    errors: { capabilities: "", settings: "", workspaces: "" },
    recovery: false,
    checkRunning: null,
    ...overrides,
  };
}

function fakeStore(runCheck: ShellStore["runCheck"]): ShellStore {
  return {
    getSnapshot: () => {
      throw new Error("not used by ProvidersPage");
    },
    subscribe: () => () => {},
    refreshCapabilities: vi.fn(async () => {}),
    refreshSettings: vi.fn(async () => {}),
    refreshWorkspaces: vi.fn(async () => {}),
    rereadWorkspaces: vi.fn(async () => {}),
    patch: vi.fn(async () => {
      throw new Error("not used by ProvidersPage");
    }),
    adoptSettings: vi.fn(),
    runCheck,
    afterMutation: vi.fn(async () => {}),
    start: vi.fn(),
    stop: vi.fn(),
  };
}

/** Mirrors the page's own `localTime`: computed here too so the expectation stays portable
 * across machines instead of pinning one timezone's rendering of a fixed instant. */
function localTime(iso: string): string {
  return new Date(iso).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}

/** The button rule ("every button is `btn` plus `go`, `alt` or `txt`, or a `settings-pill`),
 * reused wherever a test checks a specific set of buttons against it — the page-wide button test
 * and, since the Setup section mounts under its own fixtures and the default fixture never
 * reaches it, the Setup-section tests below. */
function isAcceptableButton(button: Element): boolean {
  const classes = button.className.split(/\s+/);
  return (
    (classes.includes("btn") &&
      ["go", "alt", "txt"].some((variant) => classes.includes(variant))) ||
    classes.includes("settings-pill")
  );
}

/** The Setup section's own `<section aria-labelledby="provider-setup-title">`, found by that
 * relationship rather than by its (translated) heading text. */
function setupSection(): Element | null {
  return document.getElementById("provider-setup-title")?.closest("section") ?? null;
}

test("readiness facts render from capabilities", () => {
  const snapshot = snapshotFixture({
    capabilities: capabilitiesFixture({
      provider: { cli: "ready", version: "1.2.3", login: "signed_in", billing: "clear" },
      git: { state: "ready", version: "2.45.0" },
    }),
  });
  render(<ProvidersPage store={fakeStore(vi.fn())} snapshot={snapshot} onOpenUrl={() => {}} />);
  expect(screen.getAllByText("Ready").length).toBe(2);
  expect(screen.getByText("1.2.3")).toBeTruthy();
  expect(screen.getByText("Signed in")).toBeTruthy();
  expect(screen.getByText("Clear")).toBeTruthy();
  expect(screen.getByText("2.45.0")).toBeTruthy();
  // An Installation row names the source (the default fixture's "installed").
  expect(screen.getByText("Your own installation")).toBeTruthy();
});

test("the Claude card's Last checked renders as a formatted <time> element", () => {
  const lastCheckedAt = "2026-09-17T00:00:00.000Z";
  const snapshot = snapshotFixture({
    capabilities: capabilitiesFixture({ provider: { last_checked_at: lastCheckedAt } }),
  });
  render(<ProvidersPage store={fakeStore(vi.fn())} snapshot={snapshot} onOpenUrl={() => {}} />);
  const card = screen.getByRole("heading", { name: "Claude Code" }).closest(".settings-card");
  const timeEl = card?.querySelector("time") ?? null;
  expect(timeEl).not.toBeNull();
  expect(timeEl?.getAttribute("dateTime")).toBe(lastCheckedAt);
  expect(timeEl?.textContent).toBe(localTime(lastCheckedAt));
});

test("Last checked shows an em dash when the provider has never been checked", () => {
  const snapshot = snapshotFixture({
    capabilities: capabilitiesFixture({ provider: { last_checked_at: null } }),
  });
  render(<ProvidersPage store={fakeStore(vi.fn())} snapshot={snapshot} onOpenUrl={() => {}} />);
  const card = screen.getByRole("heading", { name: "Claude Code" }).closest(".settings-card");
  expect(card?.querySelector("time")).toBeNull();
  expect(card?.textContent).toContain("—");
});

test("running a check shows its status, version, duration and a formatted checked-at time", async () => {
  const result: CheckResult = {
    check: "git",
    status: "ok",
    result: { version: "9.9.9" },
    checked_at: "2026-09-18T06:00:00.000Z",
    duration_ms: 42,
  };
  const runCheck = vi.fn(async () => result);
  render(
    <ProvidersPage store={fakeStore(runCheck)} snapshot={snapshotFixture()} onOpenUrl={() => {}} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Check Git" }));
  expect(runCheck).toHaveBeenCalledWith("git");
  await waitFor(() => expect(screen.getByText("42 ms")).toBeTruthy());
  const card = screen.getByRole("heading", { name: "Git" }).closest(".settings-card");
  // Status and Version sit before Duration, in the same facts grid: the second one in the
  // card, the first being the git readiness facts rendered whether or not a check has run.
  const resultFacts = card?.querySelectorAll(".settings-facts")[1] ?? null;
  expect(Array.from(resultFacts?.querySelectorAll("dt") ?? []).map((dt) => dt.textContent)).toEqual(
    ["Status", "Version", "Duration", "Checked at"],
  );
  expect(resultFacts?.querySelector("dd.mono")?.textContent).toBe("9.9.9");
  expect(screen.getByText("OK")).toBeTruthy();
  const timeEl = card?.querySelector("time") ?? null;
  expect(timeEl?.getAttribute("dateTime")).toBe(result.checked_at);
  expect(timeEl?.textContent).toBe(localTime(result.checked_at));
});

test("a 409 check_in_progress is rendered through the catalog", async () => {
  const runCheck = vi.fn(async () => {
    throw new ShellApiError(409, "check_in_progress");
  });
  render(
    <ProvidersPage store={fakeStore(runCheck)} snapshot={snapshotFixture()} onOpenUrl={() => {}} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Check Git" }));
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe("Another check is running."),
  );
});

test("the provider_cli button is aria-disabled unless the cli is ready, with a described reason", () => {
  const snapshot = snapshotFixture({
    capabilities: capabilitiesFixture({ provider: { cli: "missing" } }),
  });
  render(<ProvidersPage store={fakeStore(vi.fn())} snapshot={snapshot} onOpenUrl={() => {}} />);
  const button = screen.getByRole("button", { name: "Check Claude Code" });
  expect(button.getAttribute("aria-disabled")).toBe("true");
  const describedBy = button.getAttribute("aria-describedby");
  expect(describedBy).not.toBeNull();
  expect(document.getElementById(describedBy as string)?.textContent).toBe(
    "Claude Code is not ready to be checked.",
  );
});

test("a disabled check button's click is a no-op", () => {
  const runCheck = vi.fn();
  const snapshot = snapshotFixture({
    capabilities: capabilitiesFixture({ provider: { cli: "missing" } }),
  });
  render(<ProvidersPage store={fakeStore(runCheck)} snapshot={snapshot} onOpenUrl={() => {}} />);
  fireEvent.click(screen.getByRole("button", { name: "Check Claude Code" }));
  expect(runCheck).not.toHaveBeenCalled();
});

test("the page is aria-busy while a check runs", () => {
  const snapshot = snapshotFixture({ checkRunning: "git" });
  const { container } = render(
    <ProvidersPage store={fakeStore(vi.fn())} snapshot={snapshot} onOpenUrl={() => {}} />,
  );
  expect(container.querySelector("[aria-busy]")?.getAttribute("aria-busy")).toBe("true");
});

test("installation instructions appear when the provider cannot start, and spawn nothing", () => {
  const restorePlatform = setPlatform("Win32");
  const snapshot = snapshotFixture({
    capabilities: capabilitiesFixture({
      provider: { cli: "missing", can_start: false, problems: ["not_found"] },
    }),
  });
  const runCheck = vi.fn();
  const { container } = render(
    <ProvidersPage store={fakeStore(runCheck)} snapshot={snapshot} onOpenUrl={vi.fn()} />,
  );
  expect(
    screen.getByText("Install Claude Code with Anthropic's installer, then restart VIKI Agent."),
  ).toBeTruthy();
  expect(screen.getByText(/does not run this for you/)).toBeTruthy();
  // The setup section's own buttons only copy text or open the guide link: the two check
  // buttons, two Windows install commands' Copy buttons, and the guide button, none of them
  // the store's runCheck.
  expect(container.querySelectorAll("button").length).toBe(5);
  expect(runCheck).not.toHaveBeenCalled();
  restorePlatform();
});

test("a ready provider shows no setup section", () => {
  const snapshot = snapshotFixture({
    capabilities: capabilitiesFixture({ provider: { cli: "ready", can_start: true } }),
  });
  render(<ProvidersPage store={fakeStore(vi.fn())} snapshot={snapshot} onOpenUrl={() => {}} />);
  expect(screen.queryByText(/does not run this for you/)).toBeNull();
});

test("can_start false for a non-provider reason (storage) shows no empty setup block", () => {
  // cli ready, login signed in, billing clear: setupLines() is empty even though can_start is
  // false for some other readiness fact this page does not own (src/viki_agent/app/diagnostics.py).
  const snapshot = snapshotFixture({
    capabilities: capabilitiesFixture({
      provider: {
        cli: "ready",
        login: "signed_in",
        billing: "clear",
        can_start: false,
      },
    }),
  });
  const { container } = render(
    <ProvidersPage store={fakeStore(vi.fn())} snapshot={snapshot} onOpenUrl={() => {}} />,
  );
  expect(container.querySelector("#provider-setup-title")).toBeNull();
  const claudeCard = screen.getByRole("heading", { name: "Claude Code" }).closest(".settings-card");
  expect(claudeCard?.querySelector("pre")).toBeNull();
});

test("every button is btn plus go, alt or txt, or a settings-pill", () => {
  render(
    <ProvidersPage store={fakeStore(vi.fn())} snapshot={snapshotFixture()} onOpenUrl={() => {}} />,
  );
  const buttons = screen.getAllByRole("button");
  expect(buttons.length > 0 && buttons.every(isAcceptableButton)).toBe(true);
});

test("each provider is a card with a title, a pill, a Check button and a facts grid", () => {
  const snapshot = snapshotFixture({
    capabilities: capabilitiesFixture({
      provider: { cli: "ready", version: "1.2.3" },
      git: { state: "missing", version: "" },
    }),
  });
  const { container } = render(
    <ProvidersPage store={fakeStore(vi.fn())} snapshot={snapshot} onOpenUrl={() => {}} />,
  );
  expect(container.querySelectorAll(".settings-card").length).toBe(2);

  const claudeCard = screen.getByRole("heading", { name: "Claude Code" }).closest(".settings-card");
  expect(claudeCard?.querySelector(".settings-pill")?.getAttribute("data-tone")).toBe("ready");
  expect(claudeCard?.querySelector(".settings-pill")?.textContent).toBe("Ready");
  expect(claudeCard?.querySelector("button")?.textContent).toBe("Check Claude Code");
  expect(claudeCard?.querySelector(".settings-facts")).not.toBeNull();

  const gitCard = screen.getByRole("heading", { name: "Git" }).closest(".settings-card");
  expect(gitCard?.querySelector(".settings-pill")?.getAttribute("data-tone")).toBe("error");
  expect(gitCard?.querySelector(".settings-pill")?.textContent).toBe("Not found");
  expect(gitCard?.querySelector("button")?.textContent).toBe("Check Git");
  expect(gitCard?.querySelector(".settings-facts")).not.toBeNull();
});

test("a missing CLI on Windows shows the PowerShell and WinGet install commands, each copyable, and a guide button", () => {
  const restorePlatform = setPlatform("Win32");
  const write = vi.fn().mockResolvedValue(undefined);
  const restoreClipboard = stubClipboard(write);
  const onOpenUrl = vi.fn();
  const runCheck = vi.fn();
  const snapshot = snapshotFixture({
    capabilities: capabilitiesFixture({ provider: { cli: "missing", can_start: false } }),
  });
  render(<ProvidersPage store={fakeStore(runCheck)} snapshot={snapshot} onOpenUrl={onOpenUrl} />);

  expect(screen.getByText("irm https://claude.ai/install.ps1 | iex")).toBeTruthy();
  expect(screen.getByText("winget install Anthropic.ClaudeCode")).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Copy the PowerShell command" }));
  expect(write).toHaveBeenCalledWith("irm https://claude.ai/install.ps1 | iex");

  fireEvent.click(screen.getByRole("button", { name: "Anthropic's setup guide" }));
  expect(onOpenUrl).toHaveBeenCalledWith("https://code.claude.com/docs/en/setup");
  // Copying a command and opening the guide never touch the store.
  expect(runCheck).not.toHaveBeenCalled();

  // The page-wide button rule covers the page's default fixture, which never mounts the Setup
  // section — hold its
  // own Copy and guide buttons to the same rule here instead.
  const setupButtons = Array.from(setupSection()?.querySelectorAll("button") ?? []);
  expect(setupButtons.length).toBe(3);
  expect(setupButtons.every(isAcceptableButton)).toBe(true);

  restoreClipboard();
  restorePlatform();
});

test("a missing CLI on macOS shows the curl and Homebrew install commands, not WinGet's", () => {
  const restorePlatform = setPlatform("MacIntel");
  const write = vi.fn().mockResolvedValue(undefined);
  const restoreClipboard = stubClipboard(write);
  const snapshot = snapshotFixture({
    capabilities: capabilitiesFixture({ provider: { cli: "missing", can_start: false } }),
  });
  render(<ProvidersPage store={fakeStore(vi.fn())} snapshot={snapshot} onOpenUrl={() => {}} />);

  expect(screen.getByText("curl -fsSL https://claude.ai/install.sh | bash")).toBeTruthy();
  expect(screen.getByText("brew install --cask claude-code")).toBeTruthy();
  expect(screen.queryByText("winget install Anthropic.ClaudeCode")).toBeNull();

  fireEvent.click(screen.getByRole("button", { name: "Copy the Homebrew command" }));
  expect(write).toHaveBeenCalledWith("brew install --cask claude-code");

  restoreClipboard();
  restorePlatform();
});

test("a missing CLI on Linux shows only the curl install command", () => {
  const restorePlatform = setPlatform("Linux x86_64");
  const snapshot = snapshotFixture({
    capabilities: capabilitiesFixture({ provider: { cli: "missing", can_start: false } }),
  });
  const { container } = render(
    <ProvidersPage store={fakeStore(vi.fn())} snapshot={snapshot} onOpenUrl={() => {}} />,
  );

  expect(screen.getByText("curl -fsSL https://claude.ai/install.sh | bash")).toBeTruthy();
  expect(container.querySelectorAll(".providers-command").length).toBe(1);

  restorePlatform();
});

test("an older CLI shows update steps (claude update, then WinGet) and a package-manager note", () => {
  const restorePlatform = setPlatform("Win32");
  const snapshot = snapshotFixture({
    capabilities: capabilitiesFixture({
      provider: {
        cli: "ready",
        version: "2.1.200",
        version_status: "older",
        tested: ["2.1.281", "2.1.282"],
      },
    }),
  });
  render(<ProvidersPage store={fakeStore(vi.fn())} snapshot={snapshot} onOpenUrl={() => {}} />);

  expect(
    screen.getByText("Update Claude Code to 2.1.281 or newer, then choose Check Claude Code:"),
  ).toBeTruthy();
  expect(screen.getByText("claude update")).toBeTruthy();
  expect(screen.getByText("winget upgrade Anthropic.ClaudeCode")).toBeTruthy();
  expect(
    screen.getByText(
      "Installed it with WinGet, Homebrew or a Linux package manager? Upgrade it there instead.",
    ),
  ).toBeTruthy();

  // The same button rule, scoped to the Setup section (claude update, WinGet upgrade, guide).
  const setupButtons = Array.from(setupSection()?.querySelectorAll("button") ?? []);
  expect(setupButtons.length).toBe(3);
  expect(setupButtons.every(isAcceptableButton)).toBe(true);

  restorePlatform();
});

test("a newer CLI version adds only the newer note beside the version, with no setup section", () => {
  const snapshot = snapshotFixture({
    capabilities: capabilitiesFixture({
      provider: {
        version: "2.1.300",
        version_status: "newer",
        tested: ["2.1.281", "2.1.282"],
        source: "bundled",
      },
    }),
  });
  render(<ProvidersPage store={fakeStore(vi.fn())} snapshot={snapshot} onOpenUrl={() => {}} />);

  expect(screen.getByText("2.1.300")).toBeTruthy();
  expect(screen.getByText("· Newer than tested (2.1.281 to 2.1.282)")).toBeTruthy();
  expect(screen.getByText("SDK copy (source checkout)")).toBeTruthy();
  expect(screen.queryByText(/does not run this for you/)).toBeNull();
});

test("the Installation row shows an em dash when the source is empty", () => {
  const snapshot = snapshotFixture({
    capabilities: capabilitiesFixture({ provider: { source: "" } }),
  });
  render(<ProvidersPage store={fakeStore(vi.fn())} snapshot={snapshot} onOpenUrl={() => {}} />);
  const card = screen.getByRole("heading", { name: "Claude Code" }).closest(".settings-card");
  expect(card?.textContent).toContain("Installation");
  expect(screen.getByText("—")).toBeTruthy();
});

test("the page has no Add an MCP server panel; the chat's MCP dialog keeps it", () => {
  render(
    <ProvidersPage store={fakeStore(vi.fn())} snapshot={snapshotFixture()} onOpenUrl={() => {}} />,
  );
  expect(screen.queryByRole("region", { name: "Add an MCP server" })).toBeNull();
  expect(screen.queryByRole("region", { name: "Where to put .mcp.json" })).toBeNull();
});

test("the available agents show the same facts and their own checks above the Git card", () => {
  const check = vi.fn();
  const signIn = vi.fn();
  const { container } = render(
    <ProvidersPage
      store={fakeStore(vi.fn())}
      snapshot={snapshotFixture()}
      onOpenUrl={vi.fn()}
      accounts={{
        codex: {
          status: { state: "ready", models: [], login_pending: false, version: "0.166.0" },
          busy: false,
          error: null,
          check,
          signIn,
          cancel: vi.fn(),
        },
      }}
    />,
  );
  const cards = container.querySelectorAll(".provider-pair .settings-card");
  expect(screen.getByRole("region", { name: "Claude Code" })).toBe(cards[0]);
  expect(screen.getByRole("region", { name: "Codex" })).toBe(cards[1]);
  expect(cards[0]?.querySelector('h3 img[src$="/claude.svg"]')).toBeTruthy();
  expect(cards[1]?.querySelector('h3 img[src$="/codex.svg"]')).toBeTruthy();
  expect(Array.from(cards, (card) => card.querySelector("h3")?.textContent?.trim())).toEqual([
    "Claude Code",
    "Codex",
  ]);
  for (const card of cards) {
    expect(Array.from(card.querySelectorAll("dt"), (row) => row.textContent).slice(0, 3)).toEqual([
      "Version",
      "Installation",
      "Login",
    ]);
  }
  expect(cards[1]?.textContent).toContain("0.166.0");
  expect(cards[1]?.textContent).toContain("Signed in");
  expect(container.querySelector(".provider-pair + .settings-card h3")?.textContent).toBe("Git");
  fireEvent.click(screen.getByRole("button", { name: "Check Codex" }));
  expect(check).toHaveBeenCalledTimes(1);
  expect(signIn).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Sign in again" }));
  expect(signIn).toHaveBeenCalledTimes(1);
});

test("Copilot opens sign-in, waits for the browser and offers cancellation without sign-out", () => {
  const signIn = vi.fn();
  const cancel = vi.fn();
  const page = (pending: boolean, ready = false) => (
    <ProvidersPage
      store={fakeStore(vi.fn())}
      snapshot={snapshotFixture()}
      onOpenUrl={vi.fn()}
      accounts={{
        copilot: {
          status: {
            state: ready ? "ready" : "signed_out",
            models: [],
            login_pending: pending,
            version: "1.0.127",
          },
          busy: false,
          error: null,
          signIn,
          cancel,
          check: vi.fn(),
        },
      }}
    />
  );
  const { rerender } = render(page(false));
  const card = screen.getByRole("region", { name: "GitHub Copilot" });
  expect(card.querySelector('img[src$="/copilot.svg"]')).toBeTruthy();
  expect(card.querySelector('img[src$="/copilot-dark.svg"]')).toBeTruthy();
  expect(card.textContent).toContain("credential store");
  expect(card.textContent).toContain("GitHub CLI (gh)");
  fireEvent.click(screen.getByRole("button", { name: "Sign in with GitHub" }));
  expect(signIn).toHaveBeenCalledOnce();
  rerender(page(true));
  expect(screen.getByText(/Use your browser to finish signing in/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Cancel sign-in" }));
  expect(cancel).toHaveBeenCalledOnce();
  rerender(page(false, true));
  expect(screen.queryByRole("button", { name: /sign out/i })).toBeNull();
  expect(screen.getByRole("button", { name: "Sign in again" })).toBeTruthy();
});

test("with read-only settings the default agent names the notice as its reason", () => {
  const settings = settingsFixture({}, { read_only: true, reason: "corrupt" });
  const snapshot = snapshotFixture({ settings, settingsStatus: "ready" });
  render(<ProvidersPage snapshot={snapshot} store={fakeStore(vi.fn())} onOpenUrl={vi.fn()} />);
  const select = screen.getByLabelText("Default chat agent");
  expect(select.getAttribute("aria-disabled")).toBe("true");
  expect(select.getAttribute("aria-describedby")).toContain(READ_ONLY_NOTICE_ID);
});

test.each(["codex", "copilot"])(
  "Providers saves %s as the default agent without changing model routes",
  async (agent) => {
    const store = fakeStore(vi.fn());
    const snapshot = snapshotFixture({ settings: settingsFixture(), settingsStatus: "ready" });
    render(<ProvidersPage snapshot={snapshot} store={store} onOpenUrl={vi.fn()} />);
    const select = screen.getByLabelText("Default chat agent") as HTMLSelectElement;
    expect(select.value).toBe("claude");
    fireEvent.change(select, { target: { value: agent } });
    await waitFor(() => expect(store.patch).toHaveBeenCalledWith({ "chat.default_agent": agent }));
  },
);

const idleApi = {
  status: async () => ({ running: false, agents: [] }),
  updateAll: async () => ({ running: false, agents: [] }),
};

function olderSnapshot(source: "installed" | "bundled"): ShellSnapshot {
  return snapshotFixture({
    capabilities: capabilitiesFixture({
      provider: {
        version: "2.1.200",
        version_status: "older",
        tested: ["2.1.281", "2.1.282"],
        source,
      },
    }),
  });
}

test("with Update all, an older CLI points at the card under the agent cards", async () => {
  const { container } = render(
    <ProvidersPage
      store={fakeStore(vi.fn())}
      snapshot={olderSnapshot("installed")}
      onOpenUrl={() => {}}
      cliUpdatesApi={idleApi}
    />,
  );
  expect(
    screen.getByText(
      "Update Claude Code to 2.1.281 or newer: choose Update all below, or run one of these and then choose Check Claude Code:",
    ),
  ).toBeTruthy();
  expect(screen.queryByText(/does not run this for you/)).toBeNull();
  const card = await screen.findByRole("region", { name: "Update agents" });
  expect(container.querySelector(".provider-pair")?.nextElementSibling).toBe(card);
});

test("on the SDK copy, an older CLI keeps the manual sentence and the terminal note", async () => {
  render(
    <ProvidersPage
      store={fakeStore(vi.fn())}
      snapshot={olderSnapshot("bundled")}
      onOpenUrl={() => {}}
      cliUpdatesApi={idleApi}
    />,
  );
  await screen.findByRole("region", { name: "Update agents" });
  expect(
    screen.getByText("Update Claude Code to 2.1.281 or newer, then choose Check Claude Code:"),
  ).toBeTruthy();
  expect(screen.getByText(/does not run this for you/)).toBeTruthy();
});

test("without the API there is no Update all card", () => {
  render(
    <ProvidersPage store={fakeStore(vi.fn())} snapshot={snapshotFixture()} onOpenUrl={() => {}} />,
  );
  expect(screen.queryByRole("region", { name: "Update agents" })).toBeNull();
});

test("Copilot kept from running by a file names it and offers no setup guide", () => {
  render(
    <ProvidersPage
      store={fakeStore(vi.fn())}
      snapshot={snapshotFixture()}
      onOpenUrl={vi.fn()}
      accounts={{
        copilot: {
          status: {
            state: "unavailable",
            models: [],
            login_pending: false,
            reason: "settings",
            config_path: "/data/copilot/other.json",
          },
          busy: false,
          error: null,
          signIn: vi.fn(),
          cancel: vi.fn(),
          check: vi.fn(),
        },
      }}
    />,
  );
  const card = within(screen.getByRole("region", { name: "GitHub Copilot" }));
  expect(
    card.getByText(
      "GitHub Copilot would use /data/copilot/other.json, which VIKI Agent did not write. Move that file away, then check GitHub Copilot again.",
    ),
  ).toBeTruthy();
  expect(card.queryByRole("button", { name: "GitHub Copilot CLI setup" })).toBeNull();
});
