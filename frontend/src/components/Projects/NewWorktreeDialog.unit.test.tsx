import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { en } from "../../i18n";
import { hasUnsavedWork } from "../../state/unsavedWork";
import { NewWorktreeDialog, type NewWorktreeDialogProps } from "./NewWorktreeDialog";

afterEach(cleanup);

const APP = "00000000-0000-4000-8000-0000000000a1";
const SITE = "00000000-0000-4000-8000-0000000000a2";
const DOCS = "00000000-0000-4000-8000-0000000000a3";

function open(over: Partial<NewWorktreeDialogProps> = {}) {
  const props = {
    projects: [
      { workspaceId: APP, name: "app" },
      { workspaceId: SITE, name: "site" },
    ],
    onCreate: vi.fn(),
    onCreateAcross: undefined as NewWorktreeDialogProps["onCreateAcross"],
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

  test("Start from names the fetched base when the project has one", () => {
    open({
      projects: [
        { workspaceId: APP, name: "app", base: "origin/main", baseRemote: "origin" },
        { workspaceId: SITE, name: "site" },
      ],
    });
    expect(screen.getByRole("radio", { name: "origin/main, fetched now" })).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Project"), { target: { value: SITE } });
    expect(screen.getByRole("radio", { name: "Current checkout" })).toBeTruthy();
  });

  test("a local base (no remote) reads Current checkout, never fetched now", () => {
    open({
      projects: [
        { workspaceId: APP, name: "app", base: "main", baseRemote: null },
        { workspaceId: SITE, name: "site", base: "main" },
      ],
    });
    expect(screen.getByRole("radio", { name: "Current checkout" })).toBeTruthy();
    expect(screen.queryByText(/fetched now/)).toBeNull();
    fireEvent.change(screen.getByLabelText("Project"), { target: { value: SITE } });
    expect(screen.getByRole("radio", { name: "Current checkout" })).toBeTruthy();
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

  test("typed text counts as unsaved work until the form closes", () => {
    open();
    type("Name", "issue-12");
    expect(hasUnsavedWork()).toBe(false);
    type("First message (not sent)", "Fix it.");
    expect(hasUnsavedWork()).toBe(true);
    cleanup();
    expect(hasUnsavedWork()).toBe(false);
  });

  test("a form opened with a purpose asks before it closes only once the purpose changed", () => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const props = open({ start: { workspaceId: APP, name: "a", purpose: "Safari login loop" } });
    type("Purpose", "Safari");
    click(screen.getByRole("button", { name: "Cancel" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(props.onClose).not.toHaveBeenCalled();
    type("Purpose", "Safari login loop");
    click(screen.getByRole("button", { name: "Cancel" }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(props.onClose).toHaveBeenCalledTimes(1);
    confirm.mockRestore();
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

  test.each(["Purpose", "First message (not sent)"])("closing asks before it drops %s", (label) => {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    const props = open({ start: { firstMessage: "from the chat" } });
    type(label, "a long text");
    fireEvent.keyDown(window, { key: "Escape" });
    click(screen.getByRole("button", { name: "Cancel" }));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(props.onClose).not.toHaveBeenCalled();
    confirm.mockReturnValue(true);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(props.onClose).toHaveBeenCalledTimes(1);
    confirm.mockRestore();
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

  describe("a name the server would refuse", () => {
    const RULE =
      "Use lowercase letters, digits, dots, dashes and underscores, up to 64 characters.";

    test.each(["Fix Login Bug", "新機能", "fix login"])(
      "%s keeps the dialog open with the hint, Create off and the typed text kept",
      (name) => {
        const props = open();
        type("Name", name);
        type("First message (not sent)", "a long first message the user typed");
        expect(screen.getByText(RULE)).toBeTruthy();
        expect(isOff(createButton())).toBe(true);
        fireEvent.keyDown(screen.getByLabelText("Name"), { key: "Enter" });
        click(createButton());
        expect(props.onCreate).not.toHaveBeenCalled();
        expect(props.onClose).not.toHaveBeenCalled();
        expect((screen.getByLabelText("First message (not sent)") as HTMLInputElement).value).toBe(
          "a long first message the user typed",
        );
      },
    );

    test("a suggestion is offered and takes the field", () => {
      const props = open();
      type("Name", "Fix Login Bug");
      click(screen.getByRole("button", { name: "Use fix-login-bug" }));
      expect((screen.getByLabelText("Name") as HTMLInputElement).value).toBe("fix-login-bug");
      expect(screen.queryByText(RULE)).toBeNull();
      click(createButton());
      expect(props.onCreate).toHaveBeenCalledWith(APP, { name: "fix-login-bug" });
    });

    test.each(["a", "fix-login", "v1.2_x", "a".repeat(64), "x-"])(
      "%s is a name the server takes, so there is no hint",
      (name) => {
        open();
        type("Name", name);
        expect(screen.queryByText(RULE)).toBeNull();
        expect(isOff(createButton())).toBe(false);
      },
    );

    test.each(["con", "nul", "com1", "aux.notes", "a..b", "fix.lock", "lpt9", "CON.txt"])(
      "%s is refused as the server refuses it (a device name, two dots or a .lock end)",
      (name) => {
        const props = open();
        type("Name", name);
        expect(screen.getByText(RULE)).toBeTruthy();
        expect(isOff(createButton())).toBe(true);
        fireEvent.keyDown(screen.getByLabelText("Name"), { key: "Enter" });
        click(createButton());
        expect(props.onCreate).not.toHaveBeenCalled();
        expect(props.onClose).not.toHaveBeenCalled();
      },
    );

    test("a suggestion is never a name the server refuses", () => {
      open();
      type("Name", "Con");
      expect(screen.queryByRole("button", { name: /^Use / })).toBeNull();
      type("Name", "Fix Login.lock");
      expect(screen.queryByRole("button", { name: /^Use / })).toBeNull();
    });

    test("the Use button sits on its own line, outside the line that holds the rule", () => {
      open();
      type("Name", "Fix Login Bug");
      const button = screen.getByRole("button", { name: "Use fix-login-bug" });
      const rule = screen.getByText(RULE);
      expect(rule.contains(button)).toBe(false);
      expect(button.parentElement).not.toBe(rule.parentElement);
      expect(button.parentElement?.textContent).toBe("Use fix-login-bug");
    });

    test.each(["fix.", "-x", ".x"])("%s is refused, as the server refuses it", (name) => {
      open();
      type("Name", name);
      expect(screen.getByText(RULE)).toBeTruthy();
      expect(isOff(createButton())).toBe(true);
    });
  });

  describe("a project removed while the dialog is open", () => {
    const REMOVED = "This project was removed. Choose another one.";

    test("Create is off and says so, and nothing is handed on", () => {
      const props = {
        onCreate: vi.fn(),
        onClose: vi.fn(),
      };
      const both = [
        { workspaceId: APP, name: "app" },
        { workspaceId: SITE, name: "site" },
      ];
      const view = render(
        <NewWorktreeDialog projects={both} start={{ workspaceId: APP }} {...props} />,
      );
      type("Name", "fix-login");
      view.rerender(
        <NewWorktreeDialog
          projects={[{ workspaceId: SITE, name: "site" }]}
          start={{ workspaceId: APP }}
          {...props}
        />,
      );
      expect(screen.getByRole("alert").textContent).toBe(REMOVED);
      expect(isOff(createButton())).toBe(true);
      click(createButton());
      expect(props.onCreate).not.toHaveBeenCalled();
      type("Project", SITE);
      expect(screen.queryByText(REMOVED)).toBeNull();
      expect(isOff(createButton())).toBe(false);
      click(createButton());
      expect(props.onCreate).toHaveBeenCalledWith(SITE, { name: "fix-login" });
    });
  });

  describe("Also in", () => {
    const three = [
      { workspaceId: APP, name: "app" },
      { workspaceId: SITE, name: "site" },
      { workspaceId: DOCS, name: "docs" },
    ];
    const withAcross = (over: Partial<NewWorktreeDialogProps> = {}) =>
      open({ projects: three, onCreateAcross: vi.fn(), ...over });
    const ticks = () =>
      screen.queryAllByRole("checkbox").map((b) => (b as HTMLInputElement).checked);

    test("lists the other projects as checkboxes, the chosen one left out, all off", () => {
      withAcross();
      expect(screen.getByText("Also in")).toBeTruthy();
      expect(
        screen
          .getAllByRole("checkbox")
          .map((b) => [b.parentElement?.textContent, (b as HTMLInputElement).checked]),
      ).toEqual([
        ["site", false],
        ["docs", false],
      ]);
      type("Project", SITE);
      expect(screen.getAllByRole("checkbox").map((b) => b.parentElement?.textContent)).toEqual([
        "app",
        "docs",
      ]);
    });

    test("without onCreateAcross there is no Also in", () => {
      open({ projects: three });
      expect(screen.queryByText("Also in")).toBeNull();
      expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    });

    test("with no other project the row says so and has no checkbox", () => {
      withAcross({ projects: [{ workspaceId: APP, name: "app" }] });
      expect(screen.getByText(en["projects.also_in.none"])).toBeTruthy();
      expect(screen.queryAllByRole("checkbox")).toHaveLength(0);
    });

    test("with other projects the none line is absent", () => {
      withAcross();
      expect(screen.queryByText(en["projects.also_in.none"])).toBeNull();
    });

    test("ticking one shows One branch: viki/<name>, following the name, and unticking hides it", () => {
      withAcross();
      expect(screen.queryByText(/One branch/)).toBeNull();
      type("Name", "issue-1234");
      click(screen.getByLabelText("site"));
      expect(screen.getByText("One branch: viki/issue-1234")).toBeTruthy();
      type("Name", "  issue-9 ");
      expect(screen.getByText("One branch: viki/issue-9")).toBeTruthy();
      click(screen.getByLabelText("site"));
      expect(screen.queryByText(/One branch/)).toBeNull();
    });

    test("Create with ticks hands the chosen project first, then the ticked, to onCreateAcross only", () => {
      const props = withAcross();
      type("Name", "fix-login");
      type("Purpose", "Safari login loop");
      type("First message (not sent)", "Fix it.");
      click(screen.getByLabelText("docs"));
      click(screen.getByLabelText("site"));
      click(createButton());
      expect(props.onCreateAcross).toHaveBeenCalledTimes(1);
      expect(props.onCreateAcross).toHaveBeenCalledWith([APP, SITE, DOCS], {
        name: "fix-login",
        purpose: "Safari login loop",
        firstMessage: "Fix it.",
      });
      expect(props.onCreate).not.toHaveBeenCalled();
      expect(props.onClose).toHaveBeenCalledTimes(1);
    });

    test("with nothing ticked Create is the plain create", () => {
      const props = withAcross();
      type("Name", "fix");
      click(screen.getByLabelText("site"));
      click(screen.getByLabelText("site"));
      click(createButton());
      expect(props.onCreate).toHaveBeenCalledWith(APP, { name: "fix" });
      expect(props.onCreateAcross).not.toHaveBeenCalled();
    });

    test("Enter in the name field with a tick creates across", () => {
      const props = withAcross();
      type("Name", "fix");
      click(screen.getByLabelText("site"));
      fireEvent.keyDown(screen.getByLabelText("Name"), { key: "Enter" });
      expect(props.onCreateAcross).toHaveBeenCalledWith([APP, SITE], { name: "fix" });
    });

    test("changing the project drops a tick on the project that becomes the chosen one", () => {
      const props = withAcross();
      type("Name", "fix");
      click(screen.getByLabelText("site"));
      type("Project", SITE);
      expect(ticks()).toEqual([false, false]);
      type("Project", APP);
      expect(ticks()).toEqual([false, false]);
      type("Project", SITE);
      expect(screen.queryByText(/One branch/)).toBeNull();
      click(createButton());
      expect(props.onCreate).toHaveBeenCalledWith(SITE, { name: "fix" });
    });

    test("Start from a branch hides Also in and ignores ticks, since every tree starts from the current checkout", () => {
      const props = withAcross();
      type("Name", "fix");
      click(screen.getByLabelText("site"));
      click(screen.getByRole("radio", { name: "Branch" }));
      expect(screen.queryByText("Also in")).toBeNull();
      expect(screen.queryByText(/One branch/)).toBeNull();
      typeBranch("dev");
      click(createButton());
      expect(props.onCreate).toHaveBeenCalledWith(APP, { name: "fix", base: "dev" });
      expect(props.onCreateAcross).not.toHaveBeenCalled();
    });

    test("with 7 others ticked the rest are off with the reason; unticking one frees them", () => {
      const nine = Array.from({ length: 9 }, (_, index) => ({
        workspaceId: `00000000-0000-4000-8000-00000000b${index}`,
        name: `p${index}`,
      }));
      const props = open({ projects: nine, onCreateAcross: vi.fn() });
      const boxes = () => screen.getAllByRole("checkbox") as HTMLInputElement[];
      expect(screen.queryByText("Up to 8 projects at once.")).toBeNull();
      for (const box of boxes().slice(0, 7)) click(box);
      expect(boxes().map((box) => box.disabled)).toEqual([
        false,
        false,
        false,
        false,
        false,
        false,
        false,
        true,
      ]);
      expect(screen.getByText("Up to 8 projects at once.")).toBeTruthy();
      click(boxes()[0] as HTMLInputElement);
      expect(boxes().some((box) => box.disabled)).toBe(false);
      expect(screen.queryByText("Up to 8 projects at once.")).toBeNull();
      type("Name", "fix");
      click(boxes()[7] as HTMLInputElement);
      click(createButton());
      expect(props.onCreateAcross).toHaveBeenCalledTimes(1);
      const ids = vi.mocked(props.onCreateAcross as NonNullable<typeof props.onCreateAcross>).mock
        .calls[0]?.[0];
      expect(ids).toHaveLength(8);
    });

    test("a start naming a project keeps its tick list clean and the dialog has no retired word", () => {
      withAcross({ start: { workspaceId: SITE } });
      expect(screen.getAllByRole("checkbox")).toHaveLength(2);
      const text = (document.querySelector("[role=dialog]")?.textContent ?? "").toLowerCase();
      expect(text).toContain("also in");
      for (const retired of ["workspace", "code folder", "ticked folders", "folder group"])
        expect(text).not.toContain(retired);
    });
  });
});
