/**
 * The right sidebar's tabs as App wires them: five tabs always drawn, Home selected at start, and
 * the Connectors tab reading the chat's MCP inventory only while it is selected (once per
 * selection, once per chat opened while it stays selected, and once more when that chat starts and
 * when it finishes a turn). The tabs and the panels have their
 * own suite in components/RightRail.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import type { InventoryApi, ToolInventory } from "../../clients/conversations/inventoryApi";
import type { Envelope, EventMap } from "../../protocol";
import { fakeDurable } from "../../testDurable";

afterEach(() => {
  cleanup();
  window.sessionStorage.clear();
});

const inventory: ToolInventory = {
  observed_at: null,
  mcp_servers: [],
  mcp_tools: null,
  skills: null,
  memory_files: null,
  system_tools: null,
  agents: null,
  reasons: {},
};

async function settled(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
}

function started(sessionId: string): Envelope {
  return {
    v: 2,
    generation: GENERATION,
    request_id: "",
    type: "session.started",
    session_id: sessionId,
    seq: 1,
    data: {
      model: "sonnet",
      mode: "auto",
      effort: "low",
      commands: [],
      agents: [],
      models: [],
      cli_version: "2.1.259",
      resumed: true,
    },
  } as Envelope;
}

/** Mounts App, waits for the rails read, and returns the fake socket. */
async function mount(inventoryApi?: InventoryApi) {
  const rest = fakeRest();
  const { viki, socket } = fakeViki();
  render(
    <App
      viki={viki}
      rest={rest}
      durable={fakeDurable()}
      {...(inventoryApi ? { inventoryApi } : {})}
    />,
  );
  act(() => socket.open());
  await waitFor(() => expect(rest.calls).toContain("rails"));
  return { viki, socket };
}

/** Clicks "New session", answers the handshake with session.started, and returns the new id. */
async function newSession(socket: {
  sent: Record<string, unknown>[];
  receive: (m: unknown) => void;
}): Promise<string> {
  fireEvent.click(screen.getByText("New session"));
  const opened = socket.sent.findLast((item) => item.type === "session.open") as {
    session_id: string;
  };
  act(() => socket.receive(started(opened.session_id)));
  await settled();
  return opened.session_id;
}

const tablist = () => screen.getByRole("tablist", { name: "Right sidebar" });
const tab = (name: string) => within(tablist()).getByRole("tab", { name });

test("the right sidebar always shows five tabs, with Home selected, even without a code client", async () => {
  await mount();
  expect(
    within(tablist())
      .getAllByRole("tab")
      .map((item) => item.textContent),
  ).toEqual(["Home", "Work", "Overview", "Connectors", "Files"]);
  expect(tab("Home").getAttribute("aria-selected")).toBe("true");
  expect(tab("Work").getAttribute("aria-selected")).toBe("false");
});

test("the Connectors tab reads the chat's inventory only while it is selected", async () => {
  const get = vi.fn().mockResolvedValue(inventory);
  const { socket } = await mount({ get });
  const first = await newSession(socket);
  expect(get).not.toHaveBeenCalled();

  fireEvent.click(tab("Connectors"));
  await settled();
  expect(get).toHaveBeenCalledTimes(1);
  expect(get).toHaveBeenLastCalledWith(first, expect.any(AbortSignal));

  // A chat opened while Connectors stays selected is read once for its own id.
  const second = await newSession(socket);
  expect(get).toHaveBeenCalledTimes(2);
  expect(get).toHaveBeenLastCalledWith(second, expect.any(AbortSignal));
});

test("leaving Connectors for Home and coming back reads the inventory again", async () => {
  const get = vi.fn().mockResolvedValue(inventory);
  const { socket } = await mount({ get });
  await newSession(socket);
  fireEvent.click(tab("Connectors"));
  await settled();
  expect(get).toHaveBeenCalledTimes(1);

  fireEvent.click(tab("Home"));
  await settled();
  expect(get).toHaveBeenCalledTimes(1);

  fireEvent.click(tab("Connectors"));
  await settled();
  expect(get).toHaveBeenCalledTimes(2);
});

/** Feeds the frames of one turn, a start and then a finish, one render each. */
async function runTurn(
  socket: { receive: (m: unknown) => void },
  sessionId: string,
  after: (step: "started" | "done") => void,
): Promise<void> {
  const frame = <K extends keyof EventMap>(seq: number, type: K, data: EventMap[K]): Envelope =>
    ({
      v: 2,
      generation: GENERATION,
      request_id: "",
      type,
      session_id: sessionId,
      seq,
      data,
    }) as Envelope;
  act(() => socket.receive(frame(2, "turn.started", { turn_id: "t1" })));
  await settled();
  after("started");
  act(() =>
    socket.receive(
      frame(3, "turn.done", {
        status: "success",
        usage: {
          input_tokens: 0,
          output_tokens: 0,
          cache_read_tokens: 0,
          cache_creation_tokens: 0,
        },
        context_percent: null,
        duration_ms: 10,
      }),
    ),
  );
  await settled();
  after("done");
}

test("with Connectors selected, a turn's start and its finish each read the chat's inventory again", async () => {
  const get = vi.fn().mockResolvedValue(inventory);
  const { socket } = await mount({ get });
  const sessionId = await newSession(socket);
  fireEvent.click(tab("Connectors"));
  await settled();
  expect(get).toHaveBeenCalledTimes(1);

  await runTurn(socket, sessionId, (step) => {
    expect(get).toHaveBeenCalledTimes(step === "started" ? 2 : 3);
    expect(get).toHaveBeenLastCalledWith(sessionId, expect.any(AbortSignal));
  });
});

test("with Home selected, a turn adds no inventory read", async () => {
  const get = vi.fn().mockResolvedValue(inventory);
  const { socket } = await mount({ get });
  const sessionId = await newSession(socket);
  await runTurn(socket, sessionId, () => expect(get).not.toHaveBeenCalled());
});

test("with Connectors selected, an older history page adds no inventory read", async () => {
  const get = vi.fn().mockResolvedValue(inventory);
  const rest = fakeRest({ sessions: [sessionRow({ session_id: "s1", title: "Earlier chat" })] });
  const { viki, socket } = fakeViki();
  const { container } = render(
    <App viki={viki} rest={rest} durable={fakeDurable()} inventoryApi={{ get }} />,
  );
  act(() => socket.open());
  const row = await waitFor(() => {
    const found = container.querySelector<HTMLElement>('[data-session-id="s1"]');
    if (!found) throw new Error("no row s1");
    return found;
  });
  await act(async () => {
    fireEvent.click(row);
  });
  fireEvent.click(tab("Connectors"));
  await settled();
  expect(get).toHaveBeenCalledTimes(1);
  expect(get).toHaveBeenLastCalledWith("s1", expect.any(AbortSignal));

  // The page prepends a finished turn, which changes the chat's turn count but starts no turn.
  const more = socket.sent.find((item) => item.type === "history.more") as {
    generation: string;
    request_id: string;
  };
  act(() =>
    socket.receive({
      v: 2,
      generation: more.generation,
      request_id: more.request_id,
      type: "history.page",
      session_id: "s1",
      seq: 1,
      data: {
        events: [
          { type: "user.message", data: { text: "an earlier prompt", command: "", at: "" } },
          {
            type: "turn.done",
            data: {
              status: "success",
              usage: {
                input_tokens: 0,
                output_tokens: 0,
                cache_read_tokens: 0,
                cache_creation_tokens: 0,
              },
              context_percent: null,
              duration_ms: 1,
            },
          },
        ],
        next_before_uuid: null,
      },
    }),
  );
  await settled();
  screen.getByText("an earlier prompt");
  expect(get).toHaveBeenCalledTimes(1);
});

test("ArrowRight on the last tab wraps to Home", async () => {
  await mount();
  fireEvent.click(tab("Files"));
  fireEvent.keyDown(tab("Files"), { key: "ArrowRight" });
  expect(tab("Home").getAttribute("aria-selected")).toBe("true");
  expect(document.activeElement).toBe(tab("Home"));
});

test("changing Codex edit mode retires the displayed tools before the new inventory returns", async () => {
  const first = { ...inventory, skills: ["daily"] };
  const get = vi
    .fn()
    .mockResolvedValueOnce(first)
    .mockImplementation(() => new Promise(() => {}));
  const rest = fakeRest({
    sessions: [sessionRow({ session_id: "s1", provider: "codex", title: "Codex review session" })],
  });
  const { viki, socket } = fakeViki();
  const { container } = render(
    <App viki={viki} rest={rest} durable={fakeDurable()} inventoryApi={{ get }} />,
  );
  act(() => socket.open());
  await waitFor(() => expect(container.querySelector('[data-session-id="s1"]')).toBeTruthy());
  fireEvent.click(container.querySelector('[data-session-id="s1"]') as HTMLElement);
  const start = started("s1");
  act(() => socket.receive({ ...start, data: { ...start.data, provider: "codex", mode: "ask" } }));
  fireEvent.click(tab("Connectors"));
  expect(await screen.findByText("daily")).toBeTruthy();
  expect(get).toHaveBeenCalledTimes(1);
  act(() =>
    socket.receive({
      ...start,
      seq: 2,
      type: "status",
      data: { state: "idle", mode: "auto_review" },
    }),
  );
  await settled();
  expect(get).toHaveBeenCalledTimes(2);
  expect(screen.queryByText("daily")).toBeNull();
  viki.client.close();
});
