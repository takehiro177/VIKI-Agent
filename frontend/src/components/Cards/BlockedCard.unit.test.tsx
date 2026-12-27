import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { SessionBlockedData } from "../../protocol";
import { BlockedCard } from "./BlockedCard";

afterEach(cleanup);

const blocked: SessionBlockedData = {
  reason: "live_elsewhere",
  holder: {
    session_id: "synthetic-blocked",
    entrypoint: "Synthetic Provider <img src=x>",
    pid: 20412,
    title: "A user's own title",
  },
};

test("blocked guidance preserves the literal unknown holder and does not invoke an action", () => {
  const onFork = vi.fn();
  const onClose = vi.fn();
  const { container } = render(<BlockedCard data={blocked} onFork={onFork} onClose={onClose} />);
  expect(container.querySelector(".chip")?.textContent).toBe("In use");
  expect(container.querySelector(".blocked-holder")?.textContent).toBe(
    "Synthetic Provider <img src=x> · pid 20412",
  );
  expect(container.querySelector(".card-question")?.textContent).toBe(
    "This conversation is still open in Synthetic Provider <img src=x>",
  );
  expect(container.querySelector(".blocked-line")?.textContent).toBe(
    "Writing from both places can corrupt the record, so continue in a fork here.",
  );
  expect(container.querySelector("img")).toBeNull();
  expect(onFork).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();
});

test("both buttons are off only while a close is on its way", async () => {
  let answer = () => {};
  const onClose = vi.fn(
    () =>
      new Promise<void>((resolve) => {
        answer = resolve;
      }),
  );
  const onFork = vi.fn();
  render(<BlockedCard data={blocked} onFork={onFork} onClose={onClose} />);
  const fork = screen.getByRole("button", { name: "Continue in a fork" }) as HTMLButtonElement;
  const close = screen.getByRole("button", { name: "Close" }) as HTMLButtonElement;

  fireEvent.click(close);
  fireEvent.click(close);
  fireEvent.click(fork);
  expect([fork.disabled, close.disabled]).toEqual([true, true]);
  expect([onFork.mock.calls.length, onClose.mock.calls.length]).toEqual([0, 1]);

  // The card is still here, so the close was not applied.
  await act(async () => answer());
  expect([fork.disabled, close.disabled]).toEqual([false, false]);
});

test("Continue in a fork is off only while a fork is armed", () => {
  const onFork = vi.fn();
  const card = (armed: boolean) => (
    <BlockedCard data={blocked} forkArmed={armed} onFork={onFork} onClose={vi.fn()} />
  );
  const view = render(card(false));
  const fork = screen.getByRole("button", { name: "Continue in a fork" }) as HTMLButtonElement;
  // The arm was refused, so the card can be asked again.
  fireEvent.click(fork);
  fireEvent.click(fork);
  expect(onFork).toHaveBeenCalledTimes(2);

  view.rerender(card(true));
  expect(fork.disabled).toBe(true);
  view.rerender(card(false));
  expect(fork.disabled).toBe(false);
});

test("where no fork can start the card offers none and does not advise one", () => {
  const onClose = vi.fn();
  const { container } = render(<BlockedCard data={blocked} onClose={onClose} />);
  expect(container.querySelector(".blocked-line")?.textContent).toBe(
    "Writing from both places can corrupt the record.",
  );
  expect(screen.getAllByRole("button").map((item) => item.textContent)).toEqual(["Close"]);
  fireEvent.click(screen.getByRole("button", { name: "Close" }));
  expect(onClose).toHaveBeenCalledTimes(1);
});
