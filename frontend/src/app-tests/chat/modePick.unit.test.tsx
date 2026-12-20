import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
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

const MSG_MODE = "Couldn't switch the mode. The chat keeps its current mode.";

async function openChat() {
  const rest = fakeRest({ sessions: [sessionRow({ session_id: "s1", title: "Chat" })] });
  const { viki, socket } = fakeViki();
  const durable = fakeDurable();
  const { container } = render(<App viki={viki} rest={rest} durable={durable} />);
  act(() => socket.open());
  const row = await waitFor(() => {
    const found = container.querySelector<HTMLElement>('[data-session-id="s1"]');
    if (!found) throw new Error("no row");
    return found;
  });
  await act(async () => {
    fireEvent.click(row);
  });
  act(() =>
    socket.receive(
      frame("s1", 1, "session.started", {
        model: "sonnet",
        mode: "auto",
        effort: "low",
        commands: [],
        agents: [],
        models: [],
        cli_version: "2.1.259",
        resumed: true,
      }),
    ),
  );
  const chip = () => container.querySelector(".mode-chip") as HTMLElement;
  socket.controlStatus = "unknown";
  const box = screen.getByLabelText<HTMLTextAreaElement>("Message");
  fireEvent.change(box, { target: { value: "now edit the files" } });
  function choose(mode: "Manual" | "Plan") {
    fireEvent.click(chip());
    fireEvent.click(within(screen.getByRole("menu")).getByText(mode));
  }
  const send = () =>
    act(async () => {
      fireEvent.keyDown(box, { key: "Enter" });
    });
  const refuse = (seq: number) =>
    act(async () => {
      socket.receive(
        frame("s1", seq, "error", { code: "bad_request", message: MSG_MODE, recoverable: true }),
      );
    });
  const report = (seq: number, mode: string) =>
    act(async () => {
      socket.receive(frame("s1", seq, "status", { state: "idle", mode }));
    });
  return { socket, durable, box, chip, choose, send, refuse, report };
}

async function sendWhileSwitching() {
  const chat = await openChat();
  chat.choose("Plan");
  expect(chat.socket.sent.filter((s) => s.type === "session.set_mode")).toHaveLength(1);
  await chat.send();
  expect(chat.durable.submissions).toHaveLength(0);
  expect(chat.box.value).toBe("now edit the files");
  return chat;
}

test("refusing a switch from Auto to Plan keeps the message and explains why", async () => {
  const { durable, box, chip, refuse } = await sendWhileSwitching();
  await refuse(2);
  expect(chip().textContent).toContain("Auto");
  expect(document.body.textContent).toContain(MSG_MODE);
  expect(document.querySelector(".composer-refusal")?.textContent).toContain(
    "Couldn’t confirm the permission mode",
  );
  expect(durable.submissions).toHaveLength(0);
  expect(box.value).toBe("now edit the files");
});

test("Send waits for the chat to report Plan, then sends the draft once", async () => {
  const { durable, box, chip, report } = await sendWhileSwitching();
  await report(2, "plan");
  expect(chip().textContent).toContain("Plan");
  expect(durable.submissions).toHaveLength(1);
  expect([...durable.commands.values()]).toMatchObject([{ text: "now edit the files" }]);
  expect(box.value).toBe("");
});

/** The server can emit the status or error before returning the control receipt. */
async function holdReceipts() {
  const chat = await openChat();
  const acknowledge = chat.socket.acknowledge.bind(chat.socket);
  const requests: Record<string, unknown>[] = [];
  chat.socket.acknowledge = (message, status) => {
    if (message.type === "session.set_mode") requests.push(message);
    else acknowledge(message, status);
  };
  const receipt = (index: number, status: "unknown" | "rejected" = "unknown") =>
    act(async () => {
      const message = requests[index];
      if (!message) throw new Error("missing mode control");
      acknowledge(message, status);
    });
  return { ...chat, receipt, picks: () => requests.map((message) => message.mode) };
}

test.each(["queued", "retried"])(
  "a %s Plan pick can succeed after a refused pick",
  async (when) => {
    const { choose, send, picks, refuse, receipt, report, durable, box, chip } =
      await holdReceipts();
    const queued = when === "queued";
    choose(queued ? "Manual" : "Plan");
    if (queued) choose("Plan");
    await send();
    await refuse(2);
    expect(picks()).toEqual([queued ? "default" : "plan"]);
    await receipt(0);
    expect(durable.submissions).toHaveLength(0);
    expect(box.value).toBe("now edit the files");
    if (!queued) {
      choose("Plan");
      await send();
    }
    expect(picks()).toEqual([queued ? "default" : "plan", "plan"]);
    await report(3, "plan");
    expect(chip().textContent).toContain("Plan");
    expect(durable.submissions).toHaveLength(0);
    await receipt(1);
    expect(durable.submissions).toHaveLength(1);
    expect(box.value).toBe("");
    expect(document.querySelector(".composer-refusal")).toBeNull();
  },
);

test("an early receipt after a refusal still waits for a new report and honors an identical fresh error", async () => {
  const { choose, send, refuse, report, box, durable } = await sendWhileSwitching();
  await refuse(2);
  choose("Plan");
  await report(3, "");
  await send();
  expect(durable.submissions).toHaveLength(0);
  expect(document.querySelector(".composer-refusal")).toBeNull();
  await refuse(4);
  expect(document.querySelector(".composer-refusal")?.textContent).toContain("Couldn’t confirm");
  expect(durable.submissions).toHaveLength(0);
  expect(box.value).toBe("now edit the files");
});

test.each(["a new error", "a rejected receipt", "a report of the unchanged mode"])(
  "%s keeps the waiting draft",
  async (outcome) => {
    const { choose, send, refuse, report, receipt, durable, box } = await holdReceipts();
    choose("Manual");
    choose("Plan");
    await send();
    await refuse(2);
    await receipt(0);
    if (outcome === "a new error") await refuse(3);
    await report(
      outcome === "a new error" ? 4 : 3,
      outcome === "a report of the unchanged mode" ? "auto" : "plan",
    );
    await receipt(1, outcome === "a rejected receipt" ? "rejected" : "unknown");
    expect(document.querySelector(".composer-refusal")?.textContent).toContain("Couldn’t confirm");
    expect(durable.submissions).toHaveLength(0);
    expect(box.value).toBe("now edit the files");
  },
);
