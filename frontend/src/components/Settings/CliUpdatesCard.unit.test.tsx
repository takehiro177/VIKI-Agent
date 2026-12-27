import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CliAgent, CliStatus, CliUpdatesApi } from "../../clients/app/cliUpdatesApi";
import type { ShellStore } from "../../state/shell";
import { capabilitiesFixture } from "../../testShell";
import { CliUpdatesCard } from "./CliUpdatesCard";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function agent(id: CliAgent["id"], over: Partial<CliAgent> = {}): CliAgent {
  return {
    id,
    plan: "update",
    command: `${id} update`,
    version: "1.0.0",
    latest: "",
    state: "idle",
    previous: "",
    reason: "",
    output: "",
    ...over,
  };
}

function status(
  claude: Partial<CliAgent> = {},
  codex: Partial<CliAgent> = {},
  running = false,
): CliStatus {
  return { running, agents: [agent("claude", claude), agent("codex", codex)] };
}

function setup(api: Partial<CliUpdatesApi>, source: "installed" | "bundled" = "installed") {
  const refreshCapabilities = vi.fn(async () => {});
  const check = vi.fn();
  const full: CliUpdatesApi = {
    status: vi.fn(async () => status()),
    updateAll: vi.fn(async () => status()),
    ...api,
  };
  const view = render(
    <CliUpdatesCard
      api={full}
      store={{ refreshCapabilities } as unknown as ShellStore}
      provider={capabilitiesFixture({ provider: { source, version: "2.1.358" } }).provider.claude}
      accounts={{
        codex: { check, status: null, error: null, busy: false, signIn: vi.fn(), cancel: vi.fn() },
      }}
    />,
  );
  return { ...view, api: full, refreshCapabilities, check };
}

const flush = () => act(async () => {});
const tick = () => act(() => vi.advanceTimersByTimeAsync(2_000));
const button = () => screen.getByRole("button", { name: /^(Update all|Updating…)$/ });
function rowOf(name: "Claude Code" | "Codex") {
  const term = screen.getByText(name, { selector: "dt" });
  return within(term.nextElementSibling as HTMLElement);
}

test("Claude failed, Codex updated: each row keeps its own result when the page opens", async () => {
  const { refreshCapabilities, check } = setup({
    status: vi.fn(async () =>
      status(
        { state: "failed", reason: "exit", command: "npm install -g x", output: "boom <b>" },
        { state: "updated", previous: "0.177.4", version: "0.180.0" },
      ),
    ),
  });
  await flush();
  const claude = rowOf("Claude Code");
  expect(claude.getByText("The update didn't finish. Try again or run:")).toBeTruthy();
  expect(claude.getByText("npm install -g x")).toBeTruthy();
  expect(claude.getByRole("button", { name: "Copy the Claude Code command" })).toBeTruthy();
  const summary = claude.getByText("Show updater output");
  expect(summary.closest("details")?.open).toBe(false);
  expect(claude.getByText("boom <b>")).toBeTruthy();
  expect(rowOf("Codex").getByText("Updated 0.177.4 → 0.180.0")).toBeTruthy();
  expect(rowOf("Codex").queryByText("Show updater output")).toBeNull();
  expect(refreshCapabilities).toHaveBeenCalledTimes(1);
  expect(check).toHaveBeenCalledTimes(1);
});

test("one click posts, polls every 2 s while running, then refreshes once and stops", async () => {
  const running = status({ state: "updating" }, { state: "waiting" }, true);
  const done = status(
    { state: "unchanged", previous: "1.0.0" },
    { state: "updated", version: "1.1.0" },
  );
  const read = vi
    .fn()
    .mockResolvedValueOnce(status())
    .mockResolvedValueOnce(running)
    .mockResolvedValue(done);
  const updateAll = vi.fn(async () => running);
  const { refreshCapabilities, check } = setup({ status: read, updateAll });
  expect(screen.getByText("Checking versions…")).toBeTruthy();
  fireEvent.click(button());
  expect(updateAll).not.toHaveBeenCalled();
  await flush();
  expect(screen.queryByText("Checking versions…")).toBeNull();

  await act(async () => {
    fireEvent.click(button());
  });
  expect(updateAll).toHaveBeenCalledTimes(1);
  expect(button().textContent).toBe("Updating…");
  expect(button().getAttribute("aria-disabled")).toBe("true");
  expect(screen.getByText("This can take several minutes. Keep VIKI Agent open.")).toBeTruthy();
  expect(rowOf("Claude Code").getByRole("status").textContent).toBe("Updating…");
  expect(rowOf("Codex").getByRole("status").textContent).toBe("Waiting");
  fireEvent.click(button());
  expect(updateAll).toHaveBeenCalledTimes(1);

  await tick();
  expect(read).toHaveBeenCalledTimes(2);
  expect(refreshCapabilities).not.toHaveBeenCalled();
  await tick();
  expect(rowOf("Claude Code").getByRole("status").textContent).toBe(
    "No newer version was installed.",
  );
  expect(rowOf("Codex").getByRole("status").textContent).toBe("Updated to 1.1.0");
  expect(refreshCapabilities).toHaveBeenCalledTimes(1);
  expect(check).toHaveBeenCalledTimes(1);
  await tick();
  await tick();
  expect(read).toHaveBeenCalledTimes(3);
  expect(refreshCapabilities).toHaveBeenCalledTimes(1);
});

test("a second window's run is shown and polled, and leaving the page stops the polling", async () => {
  const read = vi.fn(async () => status({ state: "updating" }, { state: "waiting" }, true));
  const { unmount } = setup({ status: read });
  await flush();
  await tick();
  expect(read).toHaveBeenCalledTimes(2);
  unmount();
  await tick();
  expect(read).toHaveBeenCalledTimes(2);
});

test.each([
  [
    "locked",
    "A file was in use. Close other Codex windows, including VS Code, then try again or run:",
  ],
  ["timeout", "Stopped after 30 minutes. Try again or run:"],
  ["start", "The update didn't finish. Try again or run:"],
  ["offline", "The updater couldn't reach the package registry in time. Try again or run:"],
] as const)("failed: %s", async (reason, text) => {
  setup({ status: vi.fn(async () => status({}, { state: "failed", reason })) });
  await flush();
  expect(rowOf("Codex").getByText(text)).toBeTruthy();
});

test("broken names the agent and gives the repair command", async () => {
  setup({
    status: vi.fn(async () => status({ state: "broken", version: "", command: "fix it" })),
  });
  await flush();
  expect(
    rowOf("Claude Code").getByText("Claude Code doesn't run after the update. To repair it, run:"),
  ).toBeTruthy();
  expect(rowOf("Claude Code").getByText("fix it")).toBeTruthy();
});

test("the newest release is named only when it is numerically newer", async () => {
  setup({
    status: vi.fn(async () =>
      status({ version: "0.9.0", latest: "0.10.0" }, { version: "1.2.0", latest: "1.2.0" }),
    ),
  });
  await flush();
  expect(rowOf("Claude Code").getByText("0.9.0 installed. Newest release: 0.10.0.")).toBeTruthy();
  expect(rowOf("Codex").getByText("1.2.0")).toBeTruthy();
  expect(button().getAttribute("aria-disabled")).toBe("false");
});

test("with one updatable CLI the button works and the other shows its command", async () => {
  const updateAll = vi.fn(async () => status());
  setup({
    status: vi.fn(async () => status({ plan: "command", command: "winget upgrade x" })),
    updateAll,
  });
  await flush();
  expect(rowOf("Claude Code").getByText("Installed with a package manager. Run:")).toBeTruthy();
  expect(rowOf("Claude Code").getByText("winget upgrade x")).toBeTruthy();
  await act(async () => {
    fireEvent.click(button());
  });
  expect(updateAll).toHaveBeenCalledTimes(1);
});

test("with no updatable CLI the button stays focusable, is off and says why", async () => {
  const updateAll = vi.fn(async () => status());
  setup({
    status: vi.fn(async () =>
      status({ plan: "command", command: "" }, { plan: "missing", command: "", version: "" }),
    ),
    updateAll,
  });
  await flush();
  expect(rowOf("Claude Code").getByText("Update it the way you installed it.")).toBeTruthy();
  expect(rowOf("Codex").getByText("Not installed")).toBeTruthy();
  const off = button() as HTMLButtonElement;
  expect(off.disabled).toBe(false);
  expect(off.getAttribute("aria-disabled")).toBe("true");
  expect(document.getElementById(off.getAttribute("aria-describedby") ?? "")?.textContent).toBe(
    "Nothing here can be updated with one click.",
  );
  fireEvent.click(off);
  expect(updateAll).not.toHaveBeenCalled();
});

test("a failed read says so, and the button tries again", async () => {
  const updateAll = vi.fn(async () => status());
  setup({
    status: vi.fn(async () => {
      throw new Error("down");
    }),
    updateAll,
  });
  await flush();
  expect(screen.getByRole("alert").textContent).toBe("Couldn't reach the updater. Try again.");
  await act(async () => {
    fireEvent.click(button());
  });
  expect(updateAll).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("a failed start says so and keeps the rows", async () => {
  setup({
    updateAll: vi.fn(async () => {
      throw new Error("down");
    }),
  });
  await flush();
  await act(async () => {
    fireEvent.click(button());
  });
  expect(screen.getByRole("alert").textContent).toBe("Couldn't reach the updater. Try again.");
  expect(rowOf("Codex").getByText("1.0.0")).toBeTruthy();
});

test("the SDK copy note appears only when chats use that copy", async () => {
  const note =
    "Claude chats here use the copy that comes with VIKI Agent's source checkout (2.1.358). Update all doesn't change that copy.";
  setup({}, "bundled");
  await flush();
  expect(screen.getByText(note)).toBeTruthy();
  cleanup();
  setup({});
  await flush();
  expect(screen.queryByText(note)).toBeNull();
});
