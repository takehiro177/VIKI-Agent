import { expect, test } from "vitest";
import { isAppChord } from "./appKeys";

function key(init: KeyboardEventInit, type = "keydown"): KeyboardEvent {
  return new KeyboardEvent(type, init);
}

test.each<[string, KeyboardEventInit]>([
  ["Ctrl+K", { key: "k", code: "KeyK", ctrlKey: true }],
  ["Ctrl+Comma", { key: ",", code: "Comma", ctrlKey: true }],
  ["Alt+N", { key: "n", code: "KeyN", altKey: true }],
  ["Alt+Shift+N", { key: "N", code: "KeyN", altKey: true, shiftKey: true }],
  ["Ctrl+Shift+O", { key: "O", code: "KeyO", ctrlKey: true, shiftKey: true }],
  ["Ctrl+1", { key: "1", code: "Digit1", ctrlKey: true }],
  ["Ctrl+4", { key: "4", code: "Digit4", ctrlKey: true }],
  ["Alt+1", { key: "1", code: "Digit1", altKey: true }],
  ["Alt+9", { key: "9", code: "Digit9", altKey: true }],
  ["Alt+W", { key: "w", code: "KeyW", altKey: true }],
  ["Alt+V", { key: "v", code: "KeyV", altKey: true }],
  ["Alt+T", { key: "t", code: "KeyT", altKey: true }],
])("%s is an app chord on Windows and Linux", (_name, init) => {
  expect(isAppChord(key(init), false)).toBe(true);
});

test.each<[string, KeyboardEventInit]>([
  ["Escape", { key: "Escape", code: "Escape" }],
  ["Ctrl+C", { key: "c", code: "KeyC", ctrlKey: true }],
  ["Ctrl+backslash", { key: "\\", code: "Backslash", ctrlKey: true }],
  ["Ctrl+F", { key: "f", code: "KeyF", ctrlKey: true }],
  ["Ctrl+Shift+K", { key: "K", code: "KeyK", ctrlKey: true, shiftKey: true }],
  ["a plain letter", { key: "k", code: "KeyK" }],
  ["a plain digit", { key: "1", code: "Digit1" }],
  ["Shift+K", { key: "K", code: "KeyK", shiftKey: true }],
  ["Alt+X", { key: "x", code: "KeyX", altKey: true }],
  ["Alt+0", { key: "0", code: "Digit0", altKey: true }],
  ["Ctrl+5", { key: "5", code: "Digit5", ctrlKey: true }],
  ["Ctrl+Shift+1", { key: "!", code: "Digit1", ctrlKey: true, shiftKey: true }],
  ["Ctrl+O without Shift", { key: "o", code: "KeyO", ctrlKey: true }],
  ["Alt+Shift+V", { key: "V", code: "KeyV", altKey: true, shiftKey: true }],
  ["Cmd+K on Windows", { key: "k", code: "KeyK", metaKey: true }],
  ["Alt+Ctrl+Shift+N", { key: "N", code: "KeyN", altKey: true, ctrlKey: true, shiftKey: true }],
])("%s stays with the terminal", (_name, init) => {
  expect(isAppChord(key(init), false)).toBe(false);
});

test("AltGr (Ctrl+Alt) is never an app chord", () => {
  for (const init of [
    { key: "n", code: "KeyN" },
    { key: "w", code: "KeyW" },
    { key: "1", code: "Digit1" },
    { key: "v", code: "KeyV" },
    { key: ",", code: "Comma" },
  ]) {
    const event = key({ ...init, ctrlKey: true, altKey: true });
    expect(isAppChord(event, false)).toBe(false);
    expect(isAppChord(event, true)).toBe(false);
  }
});

test("mac decides whether Cmd or Ctrl stands for the primary key", () => {
  const cmdK = key({ key: "k", code: "KeyK", metaKey: true });
  expect(isAppChord(cmdK, true)).toBe(true);
  expect(isAppChord(cmdK, false)).toBe(false);
  expect(isAppChord(key({ key: ",", code: "Comma", metaKey: true }), true)).toBe(true);
  expect(isAppChord(key({ key: "2", code: "Digit2", metaKey: true }), true)).toBe(true);
  expect(isAppChord(key({ key: "O", code: "KeyO", metaKey: true, shiftKey: true }), true)).toBe(
    true,
  );
  expect(isAppChord(key({ key: "k", code: "KeyK", ctrlKey: true }), true)).toBe(true);
});

test("macOS Option+N is matched by its physical key", () => {
  const dead = key({ key: "Dead", code: "KeyN", altKey: true });
  expect(isAppChord(dead, true)).toBe(true);
  expect(isAppChord(dead, false)).toBe(false);
  expect(isAppChord(key({ key: "Dead", code: "KeyN", altKey: true, metaKey: true }), true)).toBe(
    false,
  );
});

test("keyup of a listed chord is an app chord too, so the shell never sees half of it", () => {
  expect(isAppChord(key({ key: "k", code: "KeyK", ctrlKey: true }, "keyup"), false)).toBe(true);
  expect(isAppChord(key({ key: "Escape", code: "Escape" }, "keyup"), false)).toBe(false);
});

test("a held-key repeat of a chord still passes through", () => {
  expect(isAppChord(key({ key: "w", code: "KeyW", altKey: true, repeat: true }), false)).toBe(true);
});
