import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { SessionMetadata } from "../../clients/conversations/sessionMetadataApi";
import { SessionRenameDialog } from "./SessionRenameDialog";

afterEach(cleanup);

const session: SessionMetadata = {
  session_id: "session-a",
  title: "Original title",
  revision: 3,
  pinned: false,
  archived: false,
};

function mount(over: Partial<Parameters<typeof SessionRenameDialog>[0]> = {}) {
  const props = {
    session,
    pending: false,
    errorCode: null,
    onSave: vi.fn(async () => session),
    onReload: vi.fn(),
    onClose: vi.fn(),
    ...over,
  };
  return { ...render(<SessionRenameDialog {...props} />), props };
}

test("seeds the title, focuses its capped input and saves only the trimmed name", async () => {
  const { props } = mount();
  const input = screen.getByRole("textbox", { name: "Session name" }) as HTMLInputElement;
  expect(input.value).toBe("Original title");
  expect(input.maxLength).toBe(256);
  expect(document.activeElement).toBe(input);
  fireEvent.change(input, { target: { value: "  New title  " } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save" })));
  expect(props.onSave).toHaveBeenCalledExactlyOnceWith("New title");
  expect(props.onClose).toHaveBeenCalledOnce();
});

test("a chat's dialog reads Rename session and Session name", () => {
  mount();
  expect(screen.getByRole("dialog", { name: "Rename session" })).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "Session name" })).toBeTruthy();
});

test("a given heading and field label replace the defaults, for a thread's own words", () => {
  mount({ heading: "Rename thread", fieldLabel: "Thread name" });
  expect(screen.getByRole("dialog", { name: "Rename thread" })).toBeTruthy();
  expect(screen.getByRole("textbox", { name: "Thread name" })).toBeTruthy();
  expect(screen.queryByText("Rename session")).toBeNull();
  expect(screen.queryByText("Session name")).toBeNull();
});

test.each(["conflict", "update_failed"])(
  "%s keeps entered text and offers Reload",
  async (code) => {
    const { props } = mount({ onSave: vi.fn(async () => null), errorCode: code });
    const input = screen.getByRole("textbox", { name: "Session name" }) as HTMLInputElement;
    fireEvent.change(input, { target: { value: "My unsaved title" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save" })));
    expect(input.value).toBe("My unsaved title");
    expect(props.onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("alert").textContent).toContain(
      code === "conflict" ? "changed elsewhere" : "Could not save",
    );
    fireEvent.click(screen.getByRole("button", { name: "Reload" }));
    expect(props.onReload).toHaveBeenCalledOnce();
  },
);

test("a rejected save is visible and a pending save cannot be sent twice", async () => {
  let reject!: (cause: Error) => void;
  const onSave = vi.fn(
    () =>
      new Promise<SessionMetadata | null>((_, fail) => {
        reject = fail;
      }),
  );
  const { props } = mount({ onSave });
  const button = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
  fireEvent.click(button);
  fireEvent.click(button);
  expect(button.disabled).toBe(true);
  expect(onSave).toHaveBeenCalledOnce();
  const field = screen.getByRole("textbox") as HTMLInputElement;
  expect(field.readOnly).toBe(true);
  await act(async () => reject(new Error("synthetic refusal")));
  expect(screen.getByRole("alert").textContent).toContain("Could not save");
  expect(button.disabled).toBe(false);
  expect(field.readOnly).toBe(false);
  expect(props.onClose).not.toHaveBeenCalled();
});

test("an external pending mutation and composing Enter refuse another save", () => {
  const { props } = mount({ pending: true });
  fireEvent.keyDown(screen.getByRole("textbox"), { key: "Enter" });
  expect(props.onSave).not.toHaveBeenCalled();
  expect((screen.getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
});

test("Enter supports empty-title fallback while an IME Enter is ignored", async () => {
  const { props } = mount();
  const input = screen.getByRole("textbox");
  fireEvent.change(input, { target: { value: "   " } });
  fireEvent.keyDown(input, { key: "Enter", keyCode: 229, isComposing: true });
  expect(props.onSave).not.toHaveBeenCalled();
  await act(async () => fireEvent.keyDown(input, { key: "Enter" }));
  expect(props.onSave).toHaveBeenCalledExactlyOnceWith("");
});

test("Escape dismisses and unmount restores the connected opener", () => {
  const opener = document.createElement("button");
  document.body.append(opener);
  opener.focus();
  const { props, unmount } = mount();
  fireEvent.keyDown(window, { key: "Escape" });
  expect(props.onClose).toHaveBeenCalledOnce();
  unmount();
  expect(document.activeElement).toBe(opener);
  opener.remove();
});

test("completion after dismissal cannot close a later dialog", async () => {
  let resolve!: (row: SessionMetadata) => void;
  const { props, unmount } = mount({
    onSave: vi.fn(
      () =>
        new Promise<SessionMetadata>((done) => {
          resolve = done;
        }),
    ),
  });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  unmount();
  await act(async () => resolve(session));
  expect(props.onClose).not.toHaveBeenCalled();
});

test("a chat's dialog saves an empty name, as before", async () => {
  const { props } = mount();
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "  " } });
  const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
  expect(save.disabled).toBe(false);
  await act(async () => fireEvent.click(save));
  expect(props.onSave).toHaveBeenCalledExactlyOnceWith("");
});

test("with a name required, an empty or blank name leaves Save off and Enter saves nothing", async () => {
  const { props } = mount({ requireName: true });
  const input = screen.getByRole("textbox");
  const save = screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;
  expect(save.disabled).toBe(false);
  for (const blank of ["", "   "]) {
    fireEvent.change(input, { target: { value: blank } });
    expect(save.disabled).toBe(true);
    await act(async () => fireEvent.keyDown(input, { key: "Enter" }));
    await act(async () => fireEvent.click(save));
  }
  expect(props.onSave).not.toHaveBeenCalled();
  fireEvent.change(input, { target: { value: "Plan" } });
  expect(save.disabled).toBe(false);
  await act(async () => fireEvent.click(save));
  expect(props.onSave).toHaveBeenCalledExactlyOnceWith("Plan");
});

test("a given failure line replaces the generic one but not the conflict line", async () => {
  mount({ onSave: vi.fn(async () => null), failedText: "The name could not be saved." });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save" })));
  expect(screen.getByRole("alert").textContent).toContain("The name could not be saved.");
  expect(screen.getByRole("alert").textContent).not.toContain("Could not save");
  cleanup();
  mount({
    onSave: vi.fn(async () => null),
    errorCode: "conflict",
    failedText: "The name could not be saved.",
  });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save" })));
  expect(screen.getByRole("alert").textContent).toContain("changed elsewhere");
});

test("a Reload that finds the typed name saved takes the failure away", async () => {
  const { props, rerender } = mount({ onSave: vi.fn(async () => null) });
  const input = screen.getByRole("textbox") as HTMLInputElement;
  fireEvent.change(input, { target: { value: "Mine" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save" })));
  expect(screen.getByRole("alert")).toBeTruthy();
  const reloaded = { ...session, revision: 4, title: "Mine" };
  rerender(<SessionRenameDialog {...props} session={reloaded} />);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole("status").textContent).toBe("This name is saved.");
  // Typing on: the name on disk is this window's own, not one from another window.
  fireEvent.change(input, { target: { value: "Mine 2" } });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("status")).toBeNull();
});

test("after a conflict and Reload the newer name is shown and the typed text stays", async () => {
  const { props, rerender } = mount({ onSave: vi.fn(async () => null), errorCode: "conflict" });
  const input = screen.getByRole("textbox") as HTMLInputElement;
  fireEvent.change(input, { target: { value: "Mine" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save" })));
  const newer = { ...session, revision: 4, title: "Theirs" };
  rerender(<SessionRenameDialog {...props} session={newer} errorCode={null} />);
  expect(screen.getByRole("alert").textContent).toContain("Now named “Theirs” in another window.");
  expect(input.value).toBe("Mine");
});

test.each([
  ["Theirs", "Now named “Theirs” in another window. Save again to use your name."],
  [session.title, "The session changed elsewhere. Save again to use your name."],
])(
  "once a chat's newer row (%s) is read after a conflict, the words ask to save again, not to reload",
  async (title, words) => {
    const { props, rerender } = mount({ onSave: vi.fn(async () => null), errorCode: "conflict" });
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Mine" } });
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save" })));
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
    rerender(<SessionRenameDialog {...props} session={{ ...session, revision: 4, title }} />);
    expect(screen.getByRole("alert").textContent).toBe(words);
    expect(screen.queryByRole("button", { name: "Reload" })).toBeNull();
    // Refused again: this row is the one that was sent, so another read has to come first.
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save" })));
    expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
  },
);

test("a Bot's thread keeps Reload when its row moved, because only a reload lets it save again", async () => {
  const { props, rerender } = mount({ onSave: vi.fn(async () => null), errorCode: null });
  fireEvent.change(screen.getByRole("textbox"), { target: { value: "Mine" } });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save" })));
  rerender(<SessionRenameDialog {...props} session={{ ...session, revision: 4 }} />);
  expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();
});
