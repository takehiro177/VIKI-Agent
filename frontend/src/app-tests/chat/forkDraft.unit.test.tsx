import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import type { Envelope, EventMap } from "../../protocol";
import { fakeDurable } from "../../testDurable";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

function frame<K extends keyof EventMap>(
  sessionId: string,
  seq: number,
  type: K,
  data: EventMap[K],
): Envelope {
  return {
    v: 2,
    generation: GENERATION,
    request_id: "",
    type,
    session_id: sessionId,
    seq,
    data,
  } as Envelope;
}

function started(sessionId: string, seq: number): Envelope {
  return frame(sessionId, seq, "session.started", {
    model: "sonnet",
    mode: "auto",
    effort: "low",
    commands: [],
    agents: [],
    models: [],
    cli_version: "2.1.259",
    resumed: true,
  });
}

const box = () => screen.getByLabelText<HTMLTextAreaElement>("Message");

async function openRow(container: HTMLElement, sessionId: string): Promise<void> {
  const row = await waitFor(() => {
    const found = container.querySelector<HTMLElement>(`[data-session-id="${sessionId}"]`);
    if (!found) throw new Error(`no row ${sessionId}`);
    return found;
  });
  await act(async () => {
    fireEvent.click(row);
  });
}

async function fork(container: HTMLElement, sessionId: string): Promise<void> {
  fireEvent.click(
    container.querySelector(`[data-session-id="${sessionId}"] .sess-menu`) as HTMLElement,
  );
  fireEvent.click(await screen.findByRole("menuitem", { name: "Fork" }));
}

async function startFork() {
  const rest = fakeRest({
    sessions: [
      sessionRow({ session_id: "s1", title: "Chat one" }),
      sessionRow({ session_id: "s2", title: "Chat two" }),
    ],
  });
  const { viki, socket } = fakeViki();
  const { container } = render(
    <App
      viki={viki}
      rest={rest}
      durable={fakeDurable()}
      // With the organization client the window draws its tab strip.
      organization={{ list: async () => [], patch: vi.fn(), remove: async () => true }}
      assets={{
        upload: async () => ({
          asset_id: GENERATION,
          media_type: "image/png",
          byte_size: 5,
          width: 2,
          height: 2,
          name: "alpha.png",
        }),
        read: async () => new Blob(["image"], { type: "image/png" }),
      }}
    />,
  );
  act(() => socket.open());
  await openRow(container, "s2");
  act(() => socket.receive(started("s2", 1)));
  await openRow(container, "s1");
  act(() => socket.receive(started("s1", 1)));
  await fork(container, "s1");
  return container;
}

test("two fork drafts return to their own source chat", async () => {
  const container = await startFork();
  fireEvent.change(box(), { target: { value: "fork one" } });
  await fork(container, "s2");
  expect(box().value).toBe("");
  fireEvent.change(box(), { target: { value: "fork two" } });
  await openRow(container, "s1");
  expect(box().value).toBe("fork one");
  expect([...container.querySelectorAll("textarea")].map((text) => text.value)).toEqual([
    "fork one",
  ]);
  await openRow(container, "s2");
  expect(box().value).toBe("fork two");
});

test("a fork draft survives opening another chat and its own sidebar row", async () => {
  const container = await startFork();
  fireEvent.change(box(), { target: { value: "unsent" } });
  await openRow(container, "s2");
  expect(box().value).toBe("");
  await openRow(container, "s1");
  expect(box().value).toBe("unsent");
  await openRow(container, "s1");
  expect(box().value).toBe("unsent");
});

test("arming the same fork twice keeps the first draft", async () => {
  const container = await startFork();
  fireEvent.change(box(), { target: { value: "half-written fork prompt" } });
  await fork(container, "s1");
  expect(box().value).toBe("half-written fork prompt");
});

test("a fork with only an attachment returns after opening another fork", async () => {
  const container = await startFork();
  const input = container.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error("no attachment picker");
  await act(async () => {
    fireEvent.change(input, {
      target: { files: [new File(["image"], "alpha.png", { type: "image/png" })] },
    });
  });
  expect(screen.getByText("alpha.png")).toBeTruthy();
  await fork(container, "s2");
  expect(screen.queryByText("alpha.png")).toBeNull();
  await openRow(container, "s1");
  expect(screen.getByText("alpha.png")).toBeTruthy();
});

test("a fork draft returns when its source chat's tab is selected", async () => {
  const container = await startFork();
  fireEvent.change(box(), { target: { value: "unsent" } });
  await openRow(container, "s2");
  expect(box().value).toBe("");
  await act(async () => {
    fireEvent.click(document.getElementById("session-tab-s1") as HTMLElement);
  });
  expect(box().value).toBe("unsent");
});
