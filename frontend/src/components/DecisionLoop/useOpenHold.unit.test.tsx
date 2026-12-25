import { cleanup, createEvent, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { useOpenHold } from "./useOpenHold";

let now = 0;
beforeEach(() => {
  now = 1000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const onClick = vi.fn();
const onKey = vi.fn();

function Held({ identity }: { identity: string }) {
  const hold = useOpenHold(identity);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: hears what the hold lets through
    <div onKeyDown={(event) => onKey(event.key)}>
      <div {...hold}>
        <button type="button" onClick={onClick}>
          Allow
        </button>
        <p>Some words</p>
        <input aria-label="One line" />
        <textarea aria-label="Lines" />
      </div>
    </div>
  );
}

beforeEach(() => {
  onClick.mockClear();
  onKey.mockClear();
});

const button = () => screen.getByRole("button", { name: "Allow" });
/** Whether the event's default survived: false when the hold dropped it. */
const press = (init: MouseEventInit = { detail: 1 }) => fireEvent.mouseDown(button(), init);
const key = (value: string, init: KeyboardEventInit = {}) =>
  fireEvent.keyDown(button(), { key: value, ...init });

test("for 500 ms after mounting it takes no press, no click and no key", () => {
  render(<Held identity="a" />);
  now += 499;
  expect(press()).toBe(false);
  fireEvent.click(button(), { detail: 1 });
  fireEvent.click(button(), { detail: 0 });
  expect(onClick).not.toHaveBeenCalled();
  for (const held of ["Enter", " ", "1"]) expect(key(held)).toBe(false);
  expect(onKey).not.toHaveBeenCalled();
  now += 1;
  expect(press()).toBe(true);
  fireEvent.click(button(), { detail: 1 });
  expect(onClick).toHaveBeenCalledTimes(1);
  expect(key("Enter")).toBe(true);
});

test("Tab, Escape, j and k pass during the hold", () => {
  render(<Held identity="a" />);
  for (const free of ["Tab", "Escape", "j", "k"]) expect(key(free)).toBe(true);
  expect(onKey.mock.calls.flat()).toEqual(["Tab", "Escape", "j", "k"]);
});

test("a text field takes what is typed at any time, but no Enter during the hold", () => {
  render(<Held identity="a" />);
  for (const field of screen.getAllByRole("textbox")) {
    const type = (value: string, init: KeyboardEventInit = {}) =>
      fireEvent.keyDown(field, { key: value, ...init });
    for (const typed of ["a", "1", " ", "Backspace"]) expect(type(typed)).toBe(true);
    expect(type(" ", { repeat: true })).toBe(true);
    expect(type("Enter")).toBe(false);
  }
});

test("a new identity holds again in the same commit; the same one does not", () => {
  const view = render(<Held identity="a" />);
  now += 600;
  view.rerender(<Held identity="a" />);
  fireEvent.click(button());
  expect(onClick).toHaveBeenCalledTimes(1);
  view.rerender(<Held identity="b" />);
  fireEvent.click(button());
  expect(onClick).toHaveBeenCalledTimes(1);
});

test("a press that began during the hold does not complete after it", () => {
  render(<Held identity="a" />);
  press();
  now += 600;
  fireEvent.click(button(), { detail: 1 });
  expect(onClick).not.toHaveBeenCalled();
  press();
  fireEvent.click(button(), { detail: 1 });
  expect(onClick).toHaveBeenCalledTimes(1);
});

test("a repeated Enter or Space and the later clicks of a multi-click do nothing at any time", () => {
  render(<Held identity="a" />);
  now += 600;
  expect(key("Enter", { repeat: true })).toBe(false);
  expect(key(" ", { repeat: true })).toBe(false);
  expect(press({ detail: 2 })).toBe(false);
  fireEvent.click(button(), { detail: 2 });
  expect(onClick).not.toHaveBeenCalled();
  expect(onKey).not.toHaveBeenCalled();
});

test("a double click still selects text", () => {
  render(<Held identity="a" />);
  now += 600;
  const down = createEvent.mouseDown(screen.getByText("Some words"), { detail: 2 });
  fireEvent(screen.getByText("Some words"), down);
  expect(down.defaultPrevented).toBe(false);
});
