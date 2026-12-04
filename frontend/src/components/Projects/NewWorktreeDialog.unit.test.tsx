import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { en } from "../../i18n";
import { NewWorktreeDialog, type NewWorktreeDialogProps } from "./NewWorktreeDialog";

afterEach(cleanup);

const APP = "00000000-0000-4000-8000-0000000000a1";
const SITE = "00000000-0000-4000-8000-0000000000a2";

function open(over: Partial<NewWorktreeDialogProps> = {}) {
  const props = {
    projects: [
      { workspaceId: APP, name: "app" },
      { workspaceId: SITE, name: "site" },
    ],
    onCreate: vi.fn(),
    onClose: vi.fn(),
    ...over,
  };
  render(<NewWorktreeDialog {...props} />);
  return props;
}

const createButton = () => screen.getByRole("button", { name: "Create worktree" });
const isOff = (button: HTMLElement) => (button as HTMLButtonElement).disabled;
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });
const typeBranch = (value: string) =>
  fireEvent.change(screen.getByRole("textbox", { name: "Branch" }), { target: { value } });
const click = (element: HTMLElement) => fireEvent.click(element);

describe("NewWorktreeDialog", () => {
  test("shows the five fields of design 1.6 under one heading", () => {
    open();
    expect(screen.getByRole("dialog", { name: "New worktree" })).toBeTruthy();
    expect(screen.getByLabelText("Project")).toBeTruthy();
    expect(screen.getByLabelText("Name")).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Current checkout" })).toBeTruthy();
    expect(screen.getByRole("radio", { name: "Branch" })).toBeTruthy();
    expect(screen.getByLabelText("Purpose")).toBeTruthy();
    expect(screen.getByLabelText("First message (not sent)")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  test("the project list is the projects it was given, the first one chosen", () => {
    open();
    const select = screen.getByLabelText("Project") as HTMLSelectElement;
    expect([...select.options].map((o) => o.text)).toEqual(["app", "site"]);
    expect(select.value).toBe(APP);
  });

  test("Create waits for a name, and for a branch when Start from is a branch", () => {
    open();
    expect(isOff(createButton())).toBe(true);
    type("Name", "   ");
    expect(isOff(createButton())).toBe(true);
    type("Name", "fix-login");
    expect(isOff(createButton())).toBe(false);
    click(screen.getByRole("radio", { name: "Branch" }));
    expect(isOff(createButton())).toBe(true);
    typeBranch("release/2");
    expect(isOff(createButton())).toBe(false);
  });

  test("Create from the current checkout sends the name alone, then closes at once", () => {
    const order: string[] = [];
    const props = open({
      onCreate: vi.fn(() => order.push("create")),
      onClose: vi.fn(() => order.push("close")),
    });
    type("Name", "  fix-login ");
    click(createButton());
    expect(props.onCreate).toHaveBeenCalledTimes(1);
    expect(props.onCreate).toHaveBeenCalledWith(APP, { name: "fix-login" });
    expect(props.onClose).toHaveBeenCalledTimes(1);
    expect(order).toEqual(["create", "close"]);
  });

  test("a branch becomes the base; purpose and first message ride along, the message unsent", () => {
    const props = open();
    type("Project", SITE);
    type("Name", "issue-12");
    click(screen.getByRole("radio", { name: "Branch" }));
    typeBranch(" release/2 ");
    type("Purpose", "Safari login loop");
    type("First message (not sent)", "Fix it.");
    click(createButton());
    expect(props.onCreate).toHaveBeenCalledWith(SITE, {
      name: "issue-12",
      base: "release/2",
      purpose: "Safari login loop",
      firstMessage: "Fix it.",
    });
  });

  test("choosing the current checkout again drops the branch", () => {
    const props = open();
    type("Name", "a");
    click(screen.getByRole("radio", { name: "Branch" }));
    typeBranch("dev");
    click(screen.getByRole("radio", { name: "Current checkout" }));
    expect(screen.queryByRole("textbox", { name: "Branch" })).toBeNull();
    click(createButton());
    expect(props.onCreate).toHaveBeenCalledWith(APP, { name: "a" });
  });

  test("Enter in the name field creates; Enter while an IME is composing does not", () => {
    const props = open();
    type("Name", "fix");
    const name = screen.getByLabelText("Name");
    fireEvent.keyDown(name, { key: "Enter", isComposing: true, keyCode: 229 });
    expect(props.onCreate).not.toHaveBeenCalled();
    fireEvent.keyDown(name, { key: "Enter" });
    expect(props.onCreate).toHaveBeenCalledWith(APP, { name: "fix" });
  });

  test("Enter in the name field with no name creates nothing", () => {
    const props = open();
    fireEvent.keyDown(screen.getByLabelText("Name"), { key: "Enter" });
    expect(props.onCreate).not.toHaveBeenCalled();
    expect(props.onClose).not.toHaveBeenCalled();
  });

  test("the first message is a text area, so Enter there is a new line", () => {
    open();
    expect(screen.getByLabelText("First message (not sent)").tagName).toBe("TEXTAREA");
  });

  test("a start fills the project, the name and the first message", () => {
    const props = open({
      start: { workspaceId: SITE, name: "issue-9", firstMessage: "Fix #9" },
    });
    expect((screen.getByLabelText("Project") as HTMLSelectElement).value).toBe(SITE);
    expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("issue-9");
    click(createButton());
    expect(props.onCreate).toHaveBeenCalledWith(SITE, { name: "issue-9", firstMessage: "Fix #9" });
  });

  test("a start naming an unknown project falls back to the first", () => {
    open({ start: { workspaceId: "00000000-0000-4000-8000-0000000000ff" } });
    expect((screen.getByLabelText("Project") as HTMLSelectElement).value).toBe(APP);
  });

  test("Cancel and Escape close without creating", () => {
    const props = open();
    click(screen.getByRole("button", { name: "Cancel" }));
    expect(props.onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(props.onClose).toHaveBeenCalledTimes(2);
    expect(props.onCreate).not.toHaveBeenCalled();
  });

  test("the name field takes at most 64 characters, as the server does", () => {
    open();
    expect((screen.getByLabelText("Name") as HTMLInputElement).maxLength).toBe(64);
  });

  test("with no project to create in, Create stays off", () => {
    open({ projects: [] });
    type("Name", "fix");
    expect(isOff(createButton())).toBe(true);
  });

  test("its words come from the projects catalog, with no retired word", () => {
    open();
    const text = (document.querySelector("[role=dialog]")?.textContent ?? "").toLowerCase();
    expect(text).toContain(en["projects.new.start_from"].toLowerCase());
    for (const retired of ["workspace", "code folder", "workbench", "task across folders"])
      expect(text).not.toContain(retired);
  });
});
