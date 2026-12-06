import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CodeApi } from "../../clients/code/codeApi";
import { FilePalette, isFileFinderKey } from "./FilePalette";

const key = (init: Partial<KeyboardEventInit> & { key: string }) => ({
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...init,
});

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

test("the chord table: Ctrl+P off macOS, Cmd+P on macOS, never with Alt or Shift", () => {
  expect(isFileFinderKey(key({ key: "p", ctrlKey: true }), false)).toBe(true);
  expect(isFileFinderKey(key({ key: "P", ctrlKey: true }), false)).toBe(true);
  expect(isFileFinderKey(key({ key: "p", metaKey: true }), true)).toBe(true);
  expect(isFileFinderKey(key({ key: "p", ctrlKey: true }), true)).toBe(false);
  expect(isFileFinderKey(key({ key: "p", metaKey: true }), false)).toBe(false);
  expect(isFileFinderKey(key({ key: "p", ctrlKey: true, metaKey: true }), false)).toBe(false);
  expect(isFileFinderKey(key({ key: "p", metaKey: true, ctrlKey: true }), true)).toBe(false);
  expect(isFileFinderKey(key({ key: "p", ctrlKey: true, altKey: true }), false)).toBe(false);
  expect(isFileFinderKey(key({ key: "p", ctrlKey: true, shiftKey: true }), false)).toBe(false);
  expect(isFileFinderKey(key({ key: "p" }), false)).toBe(false);
  expect(isFileFinderKey(key({ key: "k", ctrlKey: true }), false)).toBe(false);
});

function fakeApi(hits: string[] = ["src/a.ts", "src/b.ts"]) {
  const search = vi.fn(async () => ({ hits, truncated: false }));
  return { api: { search } as unknown as CodeApi, search };
}

function Host({
  api,
  trusted = true,
  onPick = () => {},
  restoreFocusOnPick,
}: {
  api: CodeApi;
  trusted?: boolean;
  onPick?: (ref: string) => void;
  restoreFocusOnPick?: boolean;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        opener
      </button>
      <button type="button">elsewhere</button>
      {open && (
        <FilePalette
          api={api}
          workspaceId="w-alpha"
          folderName="alpha"
          trusted={trusted}
          onPick={onPick}
          onClose={() => setOpen(false)}
          {...(restoreFocusOnPick === undefined ? {} : { restoreFocusOnPick })}
        />
      )}
    </>
  );
}

function openIt() {
  const opener = screen.getByText("opener");
  opener.focus();
  fireEvent.click(opener);
  return opener;
}

async function typeAndFind() {
  fireEvent.change(screen.getByLabelText("Find a file"), { target: { value: "src" } });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
}

test("opens as a named modal dialog with the search field focused", () => {
  render(<Host api={fakeApi().api} />);
  openIt();
  const dialog = screen.getByRole("dialog", { name: "Find a file in alpha" });
  expect(dialog.getAttribute("aria-modal")).toBe("true");
  expect(document.activeElement).toBe(screen.getByLabelText("Find a file"));
});

test("a pick reports the ref, closes the dialog and returns the focus", async () => {
  const onPick = vi.fn();
  render(<Host api={fakeApi().api} onPick={onPick} />);
  const opener = openIt();
  await typeAndFind();
  fireEvent.click(screen.getByText("src/b.ts"));
  expect(onPick).toHaveBeenCalledWith("src/b.ts");
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(opener);
});

test("it shows the folder searched as a visible title, besides the dialog's label", () => {
  render(<Host api={fakeApi().api} />);
  openIt();
  expect(screen.getByRole("heading", { name: "Find a file in alpha" }).textContent).toBe(
    "Find a file in alpha",
  );
});

test("with restoreFocusOnPick off, a pick leaves the focus to what the pick opened", async () => {
  const onPick = vi.fn(() => screen.getByText("elsewhere").focus());
  render(<Host api={fakeApi().api} onPick={onPick} restoreFocusOnPick={false} />);
  const opener = openIt();
  await typeAndFind();
  fireEvent.click(screen.getByText("src/b.ts"));
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(screen.getByText("elsewhere"));
  expect(document.activeElement).not.toBe(opener);
});

test("with restoreFocusOnPick off, Escape still gives the focus back", () => {
  render(<Host api={fakeApi().api} restoreFocusOnPick={false} />);
  const opener = openIt();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(document.activeElement).toBe(opener);
});

test("Escape closes it and the focus goes back", () => {
  render(<Host api={fakeApi().api} />);
  const opener = openIt();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(opener);
});

test("Escape works when the focus sits on nothing in the dialog", () => {
  render(<Host api={fakeApi().api} />);
  openIt();
  (document.activeElement as HTMLElement).blur();
  fireEvent.keyDown(document.body, { key: "Escape" });
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a mousedown on the backdrop closes it, one inside the dialog does not", () => {
  render(<Host api={fakeApi().api} />);
  const opener = openIt();
  fireEvent.mouseDown(screen.getByRole("dialog"));
  expect(screen.queryByRole("dialog")).not.toBeNull();
  fireEvent.mouseDown(screen.getByRole("dialog").parentElement as HTMLElement);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(document.activeElement).toBe(opener);
});

test("Tab and Shift+Tab stay inside the dialog", async () => {
  render(<Host api={fakeApi().api} />);
  openIt();
  await typeAndFind();
  const input = screen.getByLabelText("Find a file");
  const last = screen.getByText("src/b.ts");
  last.focus();
  fireEvent.keyDown(last, { key: "Tab" });
  expect(document.activeElement).toBe(input);
  fireEvent.keyDown(input, { key: "Tab", shiftKey: true });
  expect(document.activeElement).toBe(last);
});

test("an untrusted folder shows QuickOpen's trust line and still holds the focus", () => {
  render(<Host api={fakeApi().api} trusted={false} />);
  openIt();
  expect(screen.getByText("Trust this folder to search its tracked files.")).toBeTruthy();
  const dialog = screen.getByRole("dialog");
  expect(dialog.contains(document.activeElement)).toBe(true);
  fireEvent.keyDown(dialog, { key: "Tab" });
  expect(dialog.contains(document.activeElement)).toBe(true);
});

test("after it closes, Escape does nothing and no listener is left", () => {
  const onPick = vi.fn();
  render(<Host api={fakeApi().api} onPick={onPick} />);
  openIt();
  fireEvent.keyDown(window, { key: "Escape" });
  const other = screen.getByText("elsewhere");
  other.focus();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(document.activeElement).toBe(other);
});
