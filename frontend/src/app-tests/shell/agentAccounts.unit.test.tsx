import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import type { AccountApi, AccountStatus, PlanLimitReading } from "../../clients/app/accountApi";
import { resetRoots } from "../../state/sessionRoots";
import { fakeDurable } from "../../testDurable";
import { HANG_GUARD_MS } from "../../testing/hangGuard";
import { capabilitiesFixture, fakeShellApi, settingsFixture } from "../../testShell";

const wait = { timeout: HANG_GUARD_MS };
const PERSONAL = "11111111-1111-4111-8111-111111111111";
const WORK = "22222222-2222-4222-8222-222222222222";
const CODEX = "33333333-3333-4333-8333-333333333333";

afterEach(() => {
  cleanup();
  resetRoots();
  window.sessionStorage.clear();
});

function mount({
  missing = false,
  signedOut = false,
  limits = async () => null,
}: {
  missing?: boolean;
  signedOut?: boolean;
  limits?: AccountApi["limits"];
} = {}) {
  const { viki, socket } = fakeViki();
  const claudeLogin = vi.fn();
  const codexLogin = vi.fn();
  const status = vi.fn(
    async (): Promise<AccountStatus> => ({
      state: signedOut ? "signed_out" : "ready",
      models: [],
      login_pending: false,
    }),
  );
  const { container } = render(
    <App
      viki={viki}
      durable={fakeDurable()}
      rest={fakeRest({
        sessions: [
          sessionRow({ session_id: PERSONAL, title: "Personal chat", provider: "claude" }),
          sessionRow({ session_id: WORK, title: "Work chat", provider: "claude" }),
          sessionRow({ session_id: CODEX, title: "Code chat", provider: "codex" }),
        ],
      })}
      accountApis={{
        claude: { limits, startLogin: claudeLogin },
        codex: { status, limits: async () => null, startLogin: codexLogin, cancelLogin: vi.fn() },
      }}
      shell={fakeShellApi({
        capabilities: capabilitiesFixture({
          features: { codex: true },
          provider: {
            accounts: [
              { id: "default", label: null, folder_exists: true },
              { id: "44444444-4444-4444-8444-444444444444", label: "Work", folder_exists: true },
            ],
            ...(missing ? { cli: "missing", can_start: false } : {}),
          },
        }),
        settings: settingsFixture({ "onboarding.completed": true }),
      })}
    />,
  );
  act(() => socket.open());
  return { container, socket, status, claudeLogin, codexLogin };
}

function weekly(utilization: number): PlanLimitReading {
  return {
    observed_at: null,
    status: "allowed",
    limiting: "seven_day",
    utilization,
    resets_at: null,
    windows: { five_hour: null, seven_day: null },
  };
}

test("with several Claude accounts a new chat asks for no usage and a different chat starts empty", async () => {
  const work = Promise.withResolvers<PlanLimitReading>();
  const limits = vi.fn<AccountApi["limits"]>(async (_signal, of) => {
    if (of?.sessionId === PERSONAL) return weekly(0.29);
    if (of?.sessionId === WORK) return work.promise;
    return null;
  });
  const { container } = mount({ limits });
  await screen.findByRole("button", { name: "Agent: Claude Code" }, wait);
  fireEvent.click(screen.getByText("New session"));
  const personal = await screen.findByText("Personal chat", {}, wait);
  expect(limits).not.toHaveBeenCalled();
  expect(container.querySelector(".statusbar-limit")).toBeNull();

  fireEvent.click(personal);
  await screen.findByText("29% used", {}, wait);
  fireEvent.click(screen.getByText("Work chat"));
  await waitFor(
    () =>
      expect(limits).toHaveBeenCalledWith(
        expect.any(AbortSignal),
        expect.objectContaining({ sessionId: WORK }),
      ),
    wait,
  );
  expect(container.querySelector(".statusbar-limit")).toBeNull();
  await act(async () => work.resolve(weekly(0.63)));
  expect(screen.getByText("63% used")).toBeTruthy();
});

test("a missing Claude CLI shows the readiness reason only in the Claude Code chat", async () => {
  const { container, status } = mount({ missing: true });
  fireEvent.click(await screen.findByText("Personal chat", {}, wait));
  await waitFor(() => expect(container.querySelector("#readiness-reason")).toBeTruthy(), wait);
  fireEvent.click(screen.getByText("Code chat"));
  await waitFor(() => expect(status).toHaveBeenCalled(), wait);
  expect(container.querySelector("#readiness-reason")).toBeNull();
});

test("a signed-out Codex chat offers its own sign-in and no Claude sign-in strip", async () => {
  const { container, socket, claudeLogin, codexLogin } = mount({ signedOut: true });
  fireEvent.click(await screen.findByText("Code chat", {}, wait));
  const frame = { v: 2, generation: GENERATION, request_id: "", session_id: CODEX };
  act(() => {
    socket.receive({ ...frame, seq: 0, type: "session.synced", data: { provider: "codex" } });
    socket.receive({
      ...frame,
      seq: 1,
      type: "user.message",
      data: { text: "Review", command: "", at: "2026-10-10T00:00:00.000Z" },
    });
    socket.receive({
      ...frame,
      seq: 2,
      type: "turn.done",
      data: {
        status: "error",
        context_percent: null,
        duration_ms: 1,
        usage: {
          input_tokens: 0,
          output_tokens: 0,
          cache_read_tokens: 0,
          cache_creation_tokens: 0,
        },
      },
    });
    socket.receive({
      ...frame,
      seq: 3,
      type: "error",
      data: { code: "not_logged_in", message: "Codex needs sign-in.", recoverable: false },
    });
  });
  await screen.findByText("Codex needs sign-in.", { selector: ".error-card .error-line" }, wait);
  const button = await screen.findByRole("button", { name: "Sign in with ChatGPT" }, wait);
  expect(container.querySelector(".signin-strip")).toBeNull();
  await act(async () => {
    fireEvent.click(button);
  });
  expect(codexLogin).toHaveBeenCalledOnce();
  expect(claudeLogin).not.toHaveBeenCalled();
});
