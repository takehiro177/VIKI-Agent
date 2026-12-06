/**
 * The code surfaces as App wires them now that Projects replaced the Code view. The Projects view
 * is stubbed to its props (its own suite covers its screens): the code folders App hands it, and
 * the page Back, Settings and Escape rules around it. The Files tab and the file preview run for
 * real: the editor settings, a quote and an open it sends back, and the vault surfaces a code
 * folder turns off.
 */
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { emptyRails, fakeViki, gate } from "../../accept/m3b/fakes";
import type { CodeApi } from "../../clients/code/codeApi";
import type { ProjectsViewProps } from "../../components/Projects/ProjectsView";
import type { CodePreviewProps } from "../../components/Workbench/CodePreview";
import type { Rails } from "../../protocol";
import { dropBuffer, getBuffer, putBuffer } from "../../state/codeBuffers";
import { setUnsavedWork } from "../../state/unsavedWork";
import type { VaultApi } from "../../state/vaultApi";
import type { VaultOpsApi } from "../../state/vaultOpsApi";
import { fakeDurable } from "../../testDurable";
import {
  capabilitiesFixture,
  fakeShellApi,
  listingFixture,
  settingsFixture,
  workspaceFixture,
} from "../../testShell";
import {
  emptyRootsApi,
  openFilesTab,
  openListedChat,
  openProjects,
  restWithChat,
} from "../projects/testProjects";

vi.mock("../../components/Projects/ProjectsView", () => ({
  ProjectsView: (props: ProjectsViewProps) => (
    <section>
      <h1>Projects stub</h1>
      <p data-testid="folders">
        {props.folders
          .filter((folder) => folder.kind === "code")
          .map((folder) => folder.name)
          .join(",")}
      </p>
      <section className="code-editor">
        {/* biome-ignore lint/a11y/useSemanticElements: the stub stands for a contenteditable editor */}
        <div
          contentEditable
          suppressContentEditableWarning
          role="textbox"
          aria-label="stub editor"
          tabIndex={0}
          data-testid="stub-editor"
        />
        <input aria-label="stub find" />
      </section>
      <button type="button">elsewhere</button>
    </section>
  ),
}));

// Keep the real preview; capture its props to read what App hands the editor.
let previewProps: CodePreviewProps | null = null;
vi.mock("../../components/Workbench/CodePreview", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../components/Workbench/CodePreview")>();
  return {
    ...actual,
    CodePreview: (props: CodePreviewProps) => {
      previewProps = props;
      return <actual.CodePreview {...props} />;
    },
  };
});

const CODE_ID = "55555555-5555-4555-8555-555555555555";

beforeEach(() => {
  window.sessionStorage.clear();
  previewProps = null;
});

afterEach(() => {
  cleanup();
  delete (window.navigator as { platform?: string }).platform;
  window.sessionStorage.clear();
  vi.restoreAllMocks();
});

function codeApi(): CodeApi {
  const pending = () => new Promise<never>(() => {});
  return {
    tree: async (_id, path) => ({
      path,
      entries: [{ name: "a.ts", type: "file", size: 10 }],
      truncated: false,
    }),
    file: async (_id, path) => ({
      path,
      size: 10,
      sha256: "a".repeat(64),
      encoding: "utf-8",
      newline: "lf",
      text: "first line\nsecond line",
      reason: null,
    }),
    search: pending,
    changes: pending,
    diff: pending,
    save: pending,
  };
}

function vaultApi(): VaultApi {
  const pending = () => new Promise<never>(() => {});
  return {
    entries: pending,
    note: pending,
    backlinks: pending,
    history: pending,
    bookmarks: async () => ({ bookmarks: [] }),
    addBookmark: pending,
    removeBookmark: pending,
    createNote: pending,
    saveNote: pending,
    recovery: async () => [],
  };
}

/** A vault and a code folder in the listing; `active` says which one the window is on. */
function shellApi(active: "vault" | "code" | null, effective: Record<string, unknown> = {}) {
  const stored = settingsFixture({ "onboarding.completed": true });
  const settings = { ...stored, effective: { ...stored.effective, ...effective } };
  const code = workspaceFixture({ workspace_id: CODE_ID, kind: "code", name: "app code" });
  const vault = workspaceFixture({ root_physical_id: "12:34" });
  const base = capabilitiesFixture();
  const row = active === "code" ? code : vault;
  return fakeShellApi({
    capabilities: capabilitiesFixture({
      workspace: {
        shared_scratch: false,
        chat_only: active === null,
        active:
          active === null
            ? base.workspace.active
            : {
                id: row.workspace_id,
                kind: row.kind,
                name: row.name,
                policy: row.policy,
                layout: "unknown",
                source: "created",
                aliased: false,
                root_available: true,
              },
      },
    }),
    settings,
    workspaces: {
      ...listingFixture([vault, code]),
      active_id: row.workspace_id,
      chat_only: active === null,
    },
  });
}

async function settled(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
  });
}

async function click(element: HTMLElement): Promise<void> {
  await act(async () => {
    fireEvent.click(element);
  });
}

const draftOf = () => (screen.getByLabelText("Message") as HTMLTextAreaElement).value;

function mount(
  options: {
    code?: boolean;
    active?: "vault" | "code" | null;
    rails?: Rails;
    effective?: Record<string, unknown>;
    ops?: VaultOpsApi;
  } = {},
) {
  const fake = fakeViki();
  const shell = shellApi(options.active ?? "code", options.effective);
  const { container } = render(
    <App
      viki={fake.viki}
      rest={restWithChat(options.rails ? { rails: options.rails } : {})}
      durable={fakeDurable()}
      shell={shell}
      rootsApi={emptyRootsApi()}
      vaultApi={vaultApi()}
      {...(options.ops ? { vaultOpsApi: options.ops } : {})}
      {...(options.code === false ? {} : { codeApi: codeApi() })}
    />,
  );
  act(() => fake.socket.open());
  return { ...fake, container, shell };
}

const codeContent = () => screen.getByRole("region", { name: "Code content" });
const explorer = () => screen.queryByRole("region", { name: "Explorer" });

/** Opens a.ts from the Files tab of the listed chat, in the middle preview. */
async function openFile(): Promise<void> {
  await openListedChat();
  await openFilesTab();
  await settled();
  await click(screen.getByRole("button", { name: "a.ts" }));
  await settled();
}

/** Settings, from the app menu. */
async function openSettings(): Promise<void> {
  await click(screen.getByRole("button", { name: "App menu" }));
  await click(screen.getByRole("menuitem", { name: /^Settings/ }));
}

const selectedSettingsTab = () =>
  document.querySelector('[id^="settings-tab-"][aria-selected="true"]')?.id;

async function quoteLine(): Promise<void> {
  fireEvent.click(within(codeContent()).getByText("1"));
  await click(screen.getByRole("button", { name: "Quote in chat" }));
}

test("the Projects icon shows the view with the code folders, and no Code destination remains", async () => {
  mount();
  await settled();
  expect(screen.queryByText("Projects stub")).toBeNull();
  await openProjects();
  expect(screen.getByText("Projects stub")).toBeTruthy();
  expect(JSON.parse(window.sessionStorage.getItem("viki.view") ?? "null")).toMatchObject({
    view: "projects",
  });
  expect(
    within(screen.getByRole("navigation", { name: "Navigation and sessions" })).queryByRole(
      "button",
      { name: "Code" },
    ),
  ).toBeNull();
  expect(screen.getByTestId("folders").textContent).toBe("app code");
});

test("Escape inside the code editor stays in Projects; elsewhere in it, Escape returns to the chat", async () => {
  mount();
  await settled();
  await openProjects();
  const escapeFrom = (element: HTMLElement) => {
    act(() => element.focus());
    fireEvent.keyDown(document.activeElement as Element, { key: "Escape" });
  };
  escapeFrom(screen.getByTestId("stub-editor"));
  expect(screen.getByText("Projects stub")).toBeTruthy();
  escapeFrom(screen.getByLabelText("stub find"));
  expect(screen.getByText("Projects stub")).toBeTruthy();
  escapeFrom(screen.getByRole("button", { name: "elsewhere" }));
  expect(screen.queryByText("Projects stub")).toBeNull();
});

function opsApi(): VaultOpsApi {
  return {
    preview: vi.fn(),
    apply: vi.fn(),
    recovery: vi.fn(),
    forgetOperation: vi.fn(),
    resolve: vi.fn(async () => ({}) as never),
  };
}

function setPlatform(platform: string) {
  Object.defineProperty(window.navigator, "platform", { value: platform, configurable: true });
}

function editorSettings(): string {
  const props = previewProps;
  if (!props) throw new Error("preview was not opened");
  return `${props.fontSize}|${props.lineWrap}|${props.recovery ? "recovery" : "none"}`;
}

test("passes the editor settings to the file preview", async () => {
  setPlatform("Win32");
  const ops = opsApi();
  mount({
    effective: { "workbench.code_font_size": 16, "workbench.line_wrap": true },
    ops,
  });
  await settled();
  await openFile();
  expect(editorSettings()).toBe("16|true|recovery");
  await act(async () => {
    await previewProps?.recovery?.list();
    await previewProps?.recovery?.forget("op-1");
  });
  expect(ops.resolve).toHaveBeenCalledWith("op-1", "forget");
});

test("the editor settings fall back off Windows, out of range and without an ops client", async () => {
  setPlatform("MacIntel");
  mount({ effective: { "workbench.code_font_size": 30, "workbench.line_wrap": "yes" } });
  await settled();
  await openFile();
  expect(editorSettings()).toBe("13|false|none");
  cleanup();
  mount({ effective: { "workbench.code_font_size": 12.5 } });
  await settled();
  await openFile();
  expect(editorSettings()).toBe("13|false|none");
});

test("a held code buffer: leaving Projects asks nothing and unload is prevented", async () => {
  putBuffer({
    workspaceId: CODE_ID,
    ref: "src/a.ts",
    base: { text: "a", sha256: "0".repeat(64), encoding: "utf-8", newline: "lf" },
    text: "b",
  });
  try {
    const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
    mount();
    await settled();
    await openProjects();
    await click(screen.getByRole("button", { name: "Back" }));
    expect(screen.queryByText("Projects stub")).toBeNull();
    expect(confirm).not.toHaveBeenCalled();
    const event = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(true);
  } finally {
    dropBuffer(CODE_ID, "src/a.ts");
  }
});

test("a code folder is active: the Files tab shows its tree; a vault is active: it shows no code tree", async () => {
  mount({ active: "code" });
  await settled();
  await openListedChat();
  await openFilesTab();
  await settled();
  const code = explorer();
  expect(code).toBeTruthy();
  // The folder the tree belongs to is named (the old Project select is gone).
  expect(within(code as HTMLElement).getByText("app code")).toBeTruthy();
  expect(within(code as HTMLElement).getByRole("button", { name: "a.ts" })).toBeTruthy();
  cleanup();

  mount({ active: "vault" });
  await settled();
  await openListedChat();
  await openFilesTab();
  await settled();
  // The Explorer shows the vault; This chat has no folder, so no code tree is drawn.
  const vault = explorer();
  expect(vault).toBeTruthy();
  expect(
    within(vault as HTMLElement)
      .getByRole("button", { name: "This chat" })
      .getAttribute("aria-disabled"),
  ).toBe("true");
  expect(screen.queryByRole("button", { name: "a.ts" })).toBeNull();
});

test("a chat with no view still gets the Explorer's words, and FilesTab's empty line stays out", async () => {
  mount({ active: null, code: false });
  await settled();
  await openListedChat();
  await openFilesTab();
  await settled();
  const none = explorer();
  expect(none).toBeTruthy();
  expect(within(none as HTMLElement).getByText("Nothing to browse in this chat.")).toBeTruthy();
  expect(screen.queryByText("No files in this chat yet.")).toBeNull();
});

test("without a code client no code view is enabled although a code folder is listed", async () => {
  mount({ active: "code", code: false });
  await settled();
  await openListedChat();
  await openFilesTab();
  await settled();
  // Not even the vault's own view applies here, so the Explorer has no switch and no tree.
  const region = explorer() as HTMLElement;
  expect(region).toBeTruthy();
  expect(within(region).getByText("Nothing to browse in this chat.")).toBeTruthy();
  expect(within(region).queryByRole("button", { name: "This chat" })).toBeNull();
  expect(screen.queryByRole("button", { name: "a.ts" })).toBeNull();
});

test("Projects comes back after a reload", async () => {
  window.sessionStorage.setItem(
    "viki.view",
    JSON.stringify({ view: "projects", page: "general", panel: "locations" }),
  );
  mount();
  await settled();
  expect(screen.getByText("Projects stub")).toBeTruthy();
});

test("without a code client the Projects destination is absent and the view does not come back", async () => {
  window.sessionStorage.setItem(
    "viki.view",
    JSON.stringify({ view: "projects", page: "general", panel: "locations" }),
  );
  mount({ code: false });
  await settled();
  expect(
    within(screen.getByRole("navigation", { name: "Destinations" })).queryByRole("button", {
      name: "Projects",
    }),
  ).toBeNull();
  expect(screen.getByRole("tablist", { name: "Right sidebar" })).toBeTruthy();
  expect(screen.queryByRole("tab", { name: "Code" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Open workbench" })).toBeNull();
  expect(screen.queryByText("Projects stub")).toBeNull();
});

test("a quote lands on its own line at the end of the draft and shows the chat", async () => {
  mount();
  await settled();
  await openFile();
  fireEvent.change(screen.getByLabelText("Message"), { target: { value: "look at this" } });
  await quoteLine();
  expect(screen.queryByRole("region", { name: "Code content" })).toBeNull();
  expect(draftOf()).toBe("look at this\n`a.ts:1`\n");
});

test("a quote into an empty draft adds no leading newline", async () => {
  mount();
  await settled();
  await openFile();
  await quoteLine();
  expect(draftOf()).toBe("`a.ts:1`\n");
});

test("open in the editor sends open.code with the line", async () => {
  const { socket } = mount();
  await settled();
  await openFile();
  fireEvent.click(within(codeContent()).getByText("1"));
  await click(screen.getByRole("button", { name: "Open in VS Code" }));
  expect(socket.sent.filter((message) => message.type === "open.code")).toEqual([
    { type: "open.code", workspace_id: CODE_ID, path: "a.ts", line: 1 },
  ]);
});

test("Settings Back returns to the calling Projects view with its unsaved buffer", async () => {
  putBuffer({
    workspaceId: CODE_ID,
    ref: "src/a.ts",
    base: { text: "a", sha256: "0".repeat(64), encoding: "utf-8", newline: "lf" },
    text: "b",
  });
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  try {
    mount();
    await settled();
    await openProjects();
    await openSettings();
    expect(screen.queryByText("Projects stub")).toBeNull();
    expect(selectedSettingsTab()).toBe("settings-tab-general");
    await click(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByText("Projects stub")).toBeTruthy();
    expect(getBuffer(CODE_ID, "src/a.ts")?.text).toBe("b");
    expect(confirm).not.toHaveBeenCalled();
  } finally {
    dropBuffer(CODE_ID, "src/a.ts");
  }
});

test("Settings history excludes dirty refusals and a repeated current subpage", async () => {
  mount();
  await settled();
  await openProjects();
  await openSettings();
  expect(selectedSettingsTab()).toBe("settings-tab-general");
  const vault = document.getElementById("settings-tab-workspaces") as HTMLElement;
  await click(vault);
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  act(() => setUnsavedWork("routine", true));
  try {
    await click(vault);
    expect(confirm).not.toHaveBeenCalled();
    await click(document.getElementById("settings-tab-privacy") as HTMLElement);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(vault.getAttribute("aria-selected")).toBe("true");
    await click(screen.getByRole("button", { name: "Back" }));
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(vault.getAttribute("aria-selected")).toBe("true");
  } finally {
    act(() => setUnsavedWork("routine", false));
  }
  await click(screen.getByRole("button", { name: "Back" }));
  expect(document.getElementById("settings-tab-general")?.getAttribute("aria-selected")).toBe(
    "true",
  );
  await click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByText("Projects stub")).toBeTruthy();
});

test("Data Back restores the prior panel then Projects without recording a refused or noop panel", async () => {
  mount();
  await settled();
  await openProjects();
  async function command(name: string) {
    await click(screen.getByRole("button", { name: "App menu" }));
    await click(screen.getByRole("menuitem", { name }));
  }
  await command("Data locations");
  await command("Export diagnostics");
  expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Export" }));
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  act(() => setUnsavedWork("routine", true));
  try {
    await command("Export diagnostics");
    expect(confirm).not.toHaveBeenCalled();
    await command("Import settings");
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("heading", { name: "Data" })).toBeTruthy();
  } finally {
    act(() => setUnsavedWork("routine", false));
  }
  await click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByRole("heading", { name: "Locations" })).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "App menu" }));
  const navigation = JSON.parse(window.sessionStorage.getItem("viki.view") ?? "null");
  expect(navigation).toMatchObject({ view: "data", panel: "locations" });
  await click(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByText("Projects stub")).toBeTruthy();
});

test("entering and leaving capability Recovery clears accepted page history", async () => {
  const { viki, shell } = mount();
  await settled();
  await openProjects();
  await openSettings();
  await click(document.getElementById("settings-tab-workspaces") as HTMLElement);
  async function mode(value: "normal" | "recovery") {
    shell.data.capabilities.app.mode = value;
    await act(async () => {
      viki.store.setStatus("reconnecting");
      viki.store.setStatus("open");
    });
    await settled();
  }
  await mode("recovery");
  expect(screen.getByRole("heading", { name: "VIKI is running in recovery mode." })).toBeTruthy();
  await mode("normal");
  await click(screen.getByRole("button", { name: "Back" }));
  expect(document.getElementById("settings-tab-workspaces")?.getAttribute("aria-selected")).toBe(
    "true",
  );
  expect(screen.queryByText("Projects stub")).toBeNull();
  expect(screen.queryByLabelText("Message")).toBeNull();
});

test("with a code folder active the git chip and vault tiles are off", async () => {
  const rails: Rails = {
    ...emptyRails(),
    gates: [gate({ id: "H1", item: "Recall skill" })],
    counts: { knowledge: 4, sources: 2, inbox: 1 },
    git: {
      state: "known",
      ref_state: "branch",
      branch: "main",
      head: "abc1234",
      committed_at: "",
      dirty: 0,
    },
  };
  // The vault window draws both, so the selectors below match something.
  const vault = mount({ active: "vault", rails });
  await settled();
  await waitFor(() => expect(vault.container.querySelector(".tile")).not.toBeNull());
  expect(vault.container.querySelector(".git-chip")).not.toBeNull();
  cleanup();

  const code = mount({ active: "code", rails });
  await settled();
  await waitFor(() => expect(code.container.querySelector(".rail-section")).not.toBeNull());
  expect(code.container.querySelector(".tile")).toBeNull();
  expect(code.container.querySelector(".git-chip")).toBeNull();
  expect(code.container.textContent).not.toContain("Needs you");
});

test("with a code folder active the Vault tab shows the code-folder placeholder", async () => {
  mount();
  await settled();
  await click(
    within(screen.getByRole("navigation", { name: "Navigation and sessions" })).getByRole(
      "button",
      { name: "Vault" },
    ),
  );
  expect(screen.getByRole("heading", { level: 1, name: "Vault" })).toBeTruthy();
  expect(screen.getByText("The active folder is a project; it shows no notes.")).toBeTruthy();
  cleanup();

  mount();
  await settled();
  // The settings load sets the language, so the English copy is switched in after it.
  await click(
    within(screen.getByRole("navigation", { name: "Navigation and sessions" })).getByRole(
      "button",
      { name: "Vault" },
    ),
  );
  expect(screen.getByText("The active folder is a project; it shows no notes.")).toBeTruthy();
});
