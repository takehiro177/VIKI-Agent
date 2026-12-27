import { act, cleanup, fireEvent, render, renderHook, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { CodexProviderApi, CodexStatus } from "../clients/app/codexProviderApi";
import { CodexAccountCard } from "../components/Settings/CodexAccount";
import { useCodexProvider } from "./codexProvider";

afterEach(cleanup);

function Account({ api }: { api: CodexProviderApi }) {
  const account = useCodexProvider(api, true);
  return <CodexAccountCard account={account} onOpenUrl={vi.fn()} />;
}

test("a status check that fails does not end the watch on a sign-in", async () => {
  const ready: CodexStatus = { state: "ready", models: [], login_pending: false };
  let status: CodexStatus | null = { ...ready, state: "signed_out" };
  const api: CodexProviderApi = {
    status: async () => {
      if (!status) throw new Error("unavailable");
      return status;
    },
    limits: vi.fn(),
    startLogin: async () => {
      status = { state: "signed_out", models: [], login_pending: true };
    },
    cancelLogin: vi.fn(),
  };
  render(<Account api={api} />);
  fireEvent.click(await screen.findByRole("button", { name: "Sign in with ChatGPT" }));
  await screen.findByRole("button", { name: "Cancel sign-in" });
  status = null;
  fireEvent.focus(window);
  await screen.findByRole("alert");
  status = ready;
  fireEvent.focus(window);
  await screen.findByText("Ready");
});

test("a Codex CLI that is too old says to update it", async () => {
  const api: CodexProviderApi = {
    status: async () => ({ state: "outdated", models: [], login_pending: false }),
    limits: vi.fn(),
    startLogin: vi.fn(),
    cancelLogin: vi.fn(),
  };
  render(<Account api={api} />);
  await screen.findByText("Update needed");
  screen.getByText("Install or update the Codex CLI, then check Codex.");
  screen.getByRole("button", { name: "Codex CLI setup" });
  expect(screen.queryByRole("button", { name: /Sign in/ })).toBeNull();
});

test("Codex settings explain how to clear notify and check again", async () => {
  let status: CodexStatus = {
    state: "unavailable",
    models: [],
    login_pending: false,
    reason: "notify",
    config_path: "/data/codex/config.toml",
  };
  const api: CodexProviderApi = {
    status: async () => status,
    limits: vi.fn(),
    startLogin: vi.fn(),
    cancelLogin: vi.fn(),
  };
  render(<Account api={api} />);
  await screen.findByText("Unavailable");
  const notice = /Remove the notify line from \/data\/codex\/config.toml, then try again\./;
  expect(screen.getByText(notice)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Sign in with ChatGPT" })).toBeNull();
  status = { state: "ready", models: [], login_pending: false };
  fireEvent.click(screen.getByRole("button", { name: "Check Codex" }));
  await screen.findByText("Ready");
  expect(screen.queryByText(notice)).toBeNull();
});

test.each(["immediate", "polled", "cancel"])(
  "the prior account stays ready after a sign-in attempt (%s)",
  async (ending) => {
    const ready: CodexStatus = { state: "ready", models: [], login_pending: false };
    const failed = { ...ready, login_failed: true };
    let status = ready;
    const api: CodexProviderApi = {
      status: async () => status,
      limits: vi.fn(),
      startLogin: async () => {
        status =
          ending === "immediate"
            ? failed
            : { state: "unavailable", models: [], login_pending: true };
      },
      cancelLogin: async () => {
        status = ready;
      },
    };
    render(<Account api={api} />);
    fireEvent.click(await screen.findByRole("button", { name: "Sign in again" }));
    if (ending !== "immediate") {
      const cancel = await screen.findByRole("button", { name: "Cancel sign-in" });
      if (ending === "cancel") fireEvent.click(cancel);
      else {
        status = failed;
        fireEvent.focus(window);
      }
    }
    if (ending === "cancel") {
      await screen.findByText("Ready");
    } else {
      expect((await screen.findByRole("alert")).textContent).toContain(
        "Couldn't confirm Codex sign-in",
      );
      expect(screen.getByText("Ready")).toBeTruthy();
      await act(async () => {
        fireEvent.click(screen.getByRole("button", { name: "Check Codex" }));
      });
    }
    expect(screen.queryByRole("alert")).toBeNull();
  },
);

test.each(["disabled", "replaced", "active"])(
  "an aborted status read only clears its own busy state when %s",
  async (change) => {
    const hanging = (): CodexProviderApi => ({
      status: () => new Promise(() => {}),
      limits: vi.fn(),
      startLogin: vi.fn(),
      cancelLogin: vi.fn(),
    });
    const { result, rerender } = renderHook(
      ({ api, active }: { api: CodexProviderApi | undefined; active: boolean }) =>
        useCodexProvider(api, active),
      { initialProps: { api: hanging() as CodexProviderApi | undefined, active: true } },
    );
    expect(result.current.busy).toBe(true);
    rerender({ api: change === "disabled" ? undefined : hanging(), active: change === "active" });
    expect(result.current.busy).toBe(change === "active");
  },
);
