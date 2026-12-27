import { act, cleanup, fireEvent, render, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { FakeSocket } from "../../accept/m3b/fakes";
import { type CodeBuffer, dropBuffer, getBuffer, putBuffer } from "../../state/codeBuffers";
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
      "VIKI Agent hit an unexpected problem and had to stop drawing the window. Your chats and saved drafts are kept. Select Try again first: it also keeps code edits you haven't saved, and a reload drops them.",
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

test("Try again draws the window again with its unsaved code edits", () => {
  const edit: CodeBuffer = {
    workspaceId: "w1",
    ref: "src/a.ts",
    base: { text: "one", sha256: "a".repeat(64), encoding: "utf-8", newline: "lf" },
    text: "two",
  };
  putBuffer(edit);
  let broken = true;
  function Editor() {
    if (broken) throw new Error("render");
    return <p>{getBuffer(edit.workspaceId, edit.ref)?.text}</p>;
  }
  const onError = vi.fn();
  vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    const view = render(
      <AppErrorBoundary onError={onError}>
        <Editor />
      </AppErrorBoundary>,
    );
    const retry = () => fireEvent.click(view.getByRole("button", { name: "Try again" }));
    retry();
    expect(view.getByRole("alert")).toBeTruthy();
    expect(onError).toHaveBeenCalledTimes(2);

    broken = false;
    retry();
    expect(view.queryByRole("alert")).toBeNull();
    expect(view.getByText("two")).toBeTruthy();
  } finally {
    dropBuffer(edit.workspaceId, edit.ref);
  }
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
