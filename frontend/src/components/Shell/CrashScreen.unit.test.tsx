import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { FakeSocket } from "../../accept/m3b/fakes";
import { AppErrorBoundary } from "./CrashScreen";

const failure = vi.hoisted(() => ({ error: null as Error | null }));
vi.mock("../Composer/Composer", async (importOriginal) => {
  const real = await importOriginal<typeof import("../Composer/Composer")>();
  return {
    ...real,
    Composer: (props: Parameters<typeof real.Composer>[0]) => {
      if (failure.error) throw failure.error;
      return <real.Composer {...props} />;
    },
  };
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  sessionStorage.clear();
  document.body.replaceChildren();
  delete document.documentElement.dataset.appReady;
  failure.error = null;
});

test("a later Composer render failure leaves the launched app with one manual reload", async () => {
  let socket: FakeSocket;
  vi.stubGlobal(
    "WebSocket",
    class extends FakeSocket {
      constructor() {
        super();
        socket = this;
      }
    },
  );
  vi.stubGlobal("fetch", async () => new Response("{}", { status: 503 }));
  const report = vi.fn();
  vi.stubGlobal("reportError", report);
  const root = document.createElement("div");
  root.id = "root";
  root.setAttribute("inert", "");
  const launch = document.createElement("div");
  launch.id = "launch";
  launch.style.position = "fixed";
  document.body.append(launch, root);
  await act(async () => {
    await import("../../launch");
    await vi.dynamicImportSettled();
  });
  await act(async () => socket.open());
  expect(launch.isConnected).toBe(false);
  expect(root.hasAttribute("inert")).toBe(false);
  expect(root.querySelector("textarea")).toBeTruthy();

  failure.error = new Error("private draft in sample-folder/note.md");
  vi.spyOn(console, "error").mockImplementation(() => {});
  await act(async () => {
    socket.receive({
      v: 2,
      generation: "",
      request_id: "",
      type: "vault.sessions",
      session_id: "",
      seq: 1,
      data: { live: [], others: [] },
    });
  });
  const screen = within(root);
  expect(screen.getByRole("heading", { name: "Something went wrong" })).toBeTruthy();
  expect(
    screen.getByText(
      "VIKI Agent hit an unexpected problem and had to stop drawing the window. Your chats and saved drafts are kept. Reload the window to continue.",
    ),
  ).toBeTruthy();
  expect(root.innerHTML).not.toContain(failure.error.message);
  expect(report).toHaveBeenCalledExactlyOnceWith(failure.error);
  const button = screen.getByRole("button", { name: "Reload window" });
  const reload = vi.fn();
  // jsdom's Location.reload cannot be reassigned.
  vi.stubGlobal("window", Object.create(window, { location: { value: { reload } } }));
  fireEvent.click(button);
  expect(reload).toHaveBeenCalledOnce();
});

test("an initial failure reaches the launch handler and stays failed when children change", () => {
  const error = new Error("initial render");
  function Broken(): never {
    throw error;
  }
  const onError = vi.fn();
  vi.spyOn(console, "error").mockImplementation(() => {});
  const view = render(
    <AppErrorBoundary onError={onError}>
      <Broken />
    </AppErrorBoundary>,
  );
  const button = view.getByRole("button", { name: "Reload window" });
  view.rerender(<AppErrorBoundary onError={onError}>another child</AppErrorBoundary>);
  expect(view.getByRole("button", { name: "Reload window" })).toBe(button);
  expect(view.queryByText("another child")).toBeNull();
  expect(onError).toHaveBeenCalledExactlyOnceWith(error);
});
