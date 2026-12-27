import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { BotTaskSplit } from "./BotTaskSplit";

afterEach(cleanup);

const LIST = "- one\n- two\n- three";

function split(
  over: Partial<Parameters<typeof BotTaskSplit>[0]> = {},
): Parameters<typeof BotTaskSplit>[0] {
  return {
    text: LIST,
    name: "Chief",
    max: 5,
    room: 5,
    disabled: false,
    onStart: vi.fn(),
    onOpen: vi.fn(),
    ...over,
  };
}

test("renders nothing for a draft that is not a plain task list", () => {
  const { container } = render(<BotTaskSplit {...split({ text: "just a note" })} />);
  expect(container.firstChild).toBeNull();
});

test("renders nothing while bots.max_tasks is unreadable", () => {
  const { container } = render(<BotTaskSplit {...split({ max: null })} />);
  expect(container.firstChild).toBeNull();
});

test("offers the task count and a send button", () => {
  render(<BotTaskSplit {...split()} />);
  expect(screen.getByText("This message lists 3 tasks.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Send as 3 task threads" })).toBeTruthy();
});

test("disables Send while the disabled prop is set", () => {
  render(<BotTaskSplit {...split({ disabled: true })} />);
  const button = screen.getByRole("button", { name: "Send as 3 task threads" });
  expect((button as HTMLButtonElement).disabled).toBe(true);
});

test("disables Send once a send is in flight", () => {
  const onStart = vi.fn(() => new Promise<{ started: string[]; failed: string | null }>(() => {}));
  render(<BotTaskSplit {...split({ onStart })} />);
  const button = screen.getByRole("button", { name: "Send as 3 task threads" });
  fireEvent.click(button);
  expect((button as HTMLButtonElement).disabled).toBe(true);
});

test("refuses to start over room, as an alert, and never calls onStart", () => {
  const onStart = vi.fn();
  render(<BotTaskSplit {...split({ max: 2, room: 1, onStart })} />);
  fireEvent.click(screen.getByRole("button", { name: "Send as 3 task threads" }));
  expect(screen.getByRole("alert").textContent).toBe(
    "Chief can take 1 more task now (2 at once). Send fewer, or wait for one to finish.",
  );
  expect(onStart).not.toHaveBeenCalled();
});

test("a refusal over room goes once a task ends or the list is shorter", () => {
  const { rerender } = render(<BotTaskSplit {...split({ room: 2 })} />);
  fireEvent.click(screen.getByRole("button", { name: /Send as/ }));
  expect(screen.getByRole("alert")).toBeTruthy();
  rerender(<BotTaskSplit {...split({ room: 3 })} />);
  expect(screen.queryByRole("alert")).toBeNull();
  rerender(<BotTaskSplit {...split({ room: 2, text: "" })} />);
  expect(screen.queryByRole("alert")).toBeNull();
});

test("starts a list exactly the size of the room", () => {
  const onStart = vi.fn(() => new Promise<{ started: string[]; failed: string | null }>(() => {}));
  render(<BotTaskSplit {...split({ room: 3, onStart })} />);
  fireEvent.click(screen.getByRole("button", { name: "Send as 3 task threads" }));
  expect(onStart).toHaveBeenCalledWith(["one", "two", "three"], expect.any(AbortSignal));
  expect(screen.queryByRole("alert")).toBeNull();
});

test("starts every thread and offers one Open button each", async () => {
  const onStart = vi.fn().mockResolvedValue({ started: ["s1", "s2", "s3"], failed: null });
  const onOpen = vi.fn();
  render(<BotTaskSplit {...split({ onStart, onOpen })} />);
  fireEvent.click(screen.getByRole("button", { name: "Send as 3 task threads" }));
  expect(onStart).toHaveBeenCalledWith(["one", "two", "three"], expect.any(AbortSignal));
  expect(await screen.findByText("Started 3 task threads.")).toBeTruthy();
  const openButtons = screen.getAllByRole("button", { name: /Open task/ });
  expect(openButtons.map((button) => button.textContent)).toEqual([
    "Open task 1",
    "Open task 2",
    "Open task 3",
  ]);
  fireEvent.click(openButtons[1] as HTMLElement);
  expect(onOpen).toHaveBeenCalledWith("s2");
});

test("reports a partial failure together with the failure code", async () => {
  const onStart = vi.fn().mockResolvedValue({ started: ["s1"], failed: "launch_blocked" });
  render(<BotTaskSplit {...split({ onStart })} />);
  fireEvent.click(screen.getByRole("button", { name: "Send as 3 task threads" }));
  expect(
    await screen.findByText("Started 1 of 3 task threads; the rest did not start."),
  ).toBeTruthy();
  expect(screen.getByText("launch_blocked")).toBeTruthy();
});

test("keeps the started confirmation up after the draft that produced it clears", async () => {
  const onStart = vi.fn().mockResolvedValue({ started: ["s1", "s2", "s3"], failed: null });
  const view = render(<BotTaskSplit {...split({ onStart })} />);
  fireEvent.click(screen.getByRole("button", { name: "Send as 3 task threads" }));
  expect(await screen.findByText("Started 3 task threads.")).toBeTruthy();
  view.rerender(<BotTaskSplit {...split({ text: "", onStart })} />);
  expect(screen.getByText("Started 3 task threads.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /Send as/ })).toBeNull();
});

test("an unmount leaves a started send running: its signal is never aborted", () => {
  const signals: AbortSignal[] = [];
  const onStart = vi.fn((_messages: string[], signal: AbortSignal) => {
    signals.push(signal);
    return new Promise<{ started: string[]; failed: string | null }>(() => {});
  });
  const view = render(<BotTaskSplit {...split({ onStart })} />);
  fireEvent.click(screen.getByRole("button", { name: "Send as 3 task threads" }));
  expect(signals).toHaveLength(1);
  view.unmount();
  expect(signals[0]?.aborted).toBe(false);
});
