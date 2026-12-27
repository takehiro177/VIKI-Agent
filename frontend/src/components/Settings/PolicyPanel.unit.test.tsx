import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { ShellApiError } from "../../clients/app/shellApi";
import { t } from "../../i18n/t";
import {
  deferredShellApi,
  FAKE_WORKSPACE_ID,
  fakeShellApi,
  inspectionFixture,
  workspaceFixture,
} from "../../testShell";
import { PolicyPanel } from "./PolicyPanel";

afterEach(() => {
  cleanup();
});

const CODE_ROW = workspaceFixture({ kind: "code", policy: "existing_readonly" });

test("a code folder's targets, notes and Claude config acknowledgement read as trust", () => {
  const api = fakeShellApi();
  const inspection = inspectionFixture({
    policy: "existing_readonly",
    markers: { mcp_json: true },
    acknowledgements_required: ["claude_config_present"],
  });
  render(
    <PolicyPanel
      workspaceId={FAKE_WORKSPACE_ID}
      api={api}
      inspection={inspection}
      workspaces={[CODE_ROW]}
    />,
  );
  const markers = screen.getAllByRole("listitem").map((li) => li.textContent ?? "");
  const claudeDir = markers.findIndex((m) => m.includes(".claude directory"));
  expect(markers[claudeDir + 1]).toContain(".mcp.json file");
  expect(screen.queryByRole("button", { name: "Protected" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Ordinary" })).toBeNull();
  expect(
    screen.getByText(
      "Until you trust it, VIKI starts no session here and runs no Git command on its working tree. You can browse its files.",
    ),
  ).toBeTruthy();
  expect(screen.queryByText(/stays read-only in the Vault view/)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Trust this folder" }));
  expect(
    screen.getByLabelText(
      "This folder supplies Claude Code configuration (.claude/ or .mcp.json). VIKI sessions run its hooks and helper commands and connect its MCP servers without asking.",
    ),
  ).toBeTruthy();
});

test("a vault row also gets the mcp_json marker row (the backend reports it for every kind)", () => {
  render(
    <PolicyPanel
      workspaceId={FAKE_WORKSPACE_ID}
      api={fakeShellApi()}
      inspection={inspectionFixture({ policy: "ordinary" })}
      workspaces={[workspaceFixture()]}
    />,
  );
  expect(screen.getByText(".mcp.json file")).toBeTruthy();
  expect(screen.getByText(".claude directory")).toBeTruthy();
});

test("a vault inspection with mcp_json present shows the row and lists claude_config_present as an acknowledgement", () => {
  const inspection = inspectionFixture({
    policy: "existing_readonly",
    markers: { mcp_json: true },
    acknowledgements_required: ["claude_config_present"],
  });
  render(
    <PolicyPanel
      workspaceId={FAKE_WORKSPACE_ID}
      api={fakeShellApi()}
      inspection={inspection}
      workspaces={[workspaceFixture({ policy: "existing_readonly" })]}
    />,
  );
  const mcpRow = screen.getByText(".mcp.json file").closest("li");
  expect(mcpRow?.getAttribute("data-present")).toBe("true");

  fireEvent.click(screen.getByRole("button", { name: "Ordinary" }));
  expect(
    screen.getByLabelText(
      "This folder supplies Claude Code configuration (.claude/ or .mcp.json). VIKI sessions run its hooks and helper commands and connect its MCP servers without asking.",
    ),
  ).toBeTruthy();
});

test("a trusted code folder offers Stop trusting and its own note", () => {
  const api = fakeShellApi();
  const inspection = inspectionFixture({
    policy: "ordinary",
    excluded_from_writes: ["CLAUDE.md", "AGENTS.md"],
  });
  render(
    <PolicyPanel
      workspaceId={FAKE_WORKSPACE_ID}
      api={api}
      inspection={inspection}
      workspaces={[workspaceFixture({ kind: "code", policy: "ordinary" })]}
    />,
  );
  expect(screen.getByRole("button", { name: "Stop trusting" })).toBeTruthy();
  expect(screen.getByRole("heading", { name: "Files the Code editor won't save" })).toBeTruthy();
  expect(screen.getByText(t("workspaces.code.trusted_note"))).toBeTruthy();
  const first = screen.getByText(t("workspaces.code.trusted_note"));
  const list = first.closest("ul");
  expect(Array.from(list?.querySelectorAll("li") ?? []).map((item) => item.textContent)).toEqual([
    t("workspaces.code.trusted_note"),
    t("workspaces.code.trust_writes"),
    t("workspaces.code.trust_loads"),
    t("workspaces.code.trust_sandbox"),
  ]);
});

test("a vault keeps its own excluded-path heading", () => {
  render(
    <PolicyPanel
      workspaceId={FAKE_WORKSPACE_ID}
      api={fakeShellApi()}
      inspection={inspectionFixture({
        policy: "ordinary",
        excluded_from_writes: ["notes/AGENTS.md"],
      })}
      workspaces={[workspaceFixture()]}
    />,
  );
  expect(screen.getByRole("heading", { name: "Paths note saves never write" })).toBeTruthy();
});

test.each([
  ["existing_readonly", "Trust this folder"],
  ["ordinary", "Stop trusting"],
] as const)("a code row on %s offers exactly the one trust button", (policy, label) => {
  render(
    <PolicyPanel
      workspaceId={FAKE_WORKSPACE_ID}
      api={fakeShellApi()}
      inspection={inspectionFixture({ policy })}
      workspaces={[workspaceFixture({ kind: "code", policy })]}
    />,
  );
  const names = Array.from(
    document.querySelectorAll(".policy-targets button"),
    (b) => b.textContent,
  );
  expect(names).toEqual([label]);
});

test("ordinary offers exactly existing_readonly and protected", () => {
  const api = fakeShellApi();
  const inspection = inspectionFixture({ policy: "ordinary" });
  render(<PolicyPanel workspaceId={FAKE_WORKSPACE_ID} api={api} inspection={inspection} />);
  expect(screen.getByRole("button", { name: "Read-only (existing folder)" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Protected" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Ordinary" })).toBeNull();
});

test("choosing Protected says it is final before Apply, and Read-only does not", () => {
  const api = fakeShellApi();
  const inspection = inspectionFixture({ policy: "ordinary" });
  render(<PolicyPanel workspaceId={FAKE_WORKSPACE_ID} api={api} inspection={inspection} />);
  const final = /You can't change its policy again or remove it from the list/;
  fireEvent.click(screen.getByRole("button", { name: "Read-only (existing folder)" }));
  expect(screen.queryByText(final)).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Protected" }));
  expect(screen.getByText(final)).toBeTruthy();
});

test("existing_readonly offers exactly ordinary and protected", () => {
  const api = fakeShellApi();
  const inspection = inspectionFixture({ policy: "existing_readonly" });
  render(<PolicyPanel workspaceId={FAKE_WORKSPACE_ID} api={api} inspection={inspection} />);
  expect(screen.getByRole("button", { name: "Ordinary" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Protected" })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Read-only (existing folder)" })).toBeNull();
});

test("protected offers no transition at all", () => {
  const api = fakeShellApi();
  const inspection = inspectionFixture({ policy: "protected" });
  render(<PolicyPanel workspaceId={FAKE_WORKSPACE_ID} api={api} inspection={inspection} />);
  expect(screen.queryByRole("button", { name: "Ordinary" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Read-only (existing folder)" })).toBeNull();
  expect(screen.getByText("A protected vault's policy cannot be changed.")).toBeTruthy();
});

test("ordinary, persistent, bootstrap complete: the edit-in-vault sentence is shown", () => {
  const api = fakeShellApi();
  const inspection = inspectionFixture({ policy: "ordinary" });
  const row = workspaceFixture({ bootstrap: "complete", persistent: true });
  render(
    <PolicyPanel
      workspaceId={FAKE_WORKSPACE_ID}
      api={api}
      inspection={inspection}
      workspaces={[row]}
    />,
  );
  expect(
    screen.getByText("Notes in this vault can be created and edited in the Vault view."),
  ).toBeTruthy();
});

test("ordinary with bootstrap none: the edit-in-vault sentence is absent, the read-only sentence is shown", () => {
  const api = fakeShellApi();
  const inspection = inspectionFixture({ policy: "ordinary" });
  const row = workspaceFixture({ bootstrap: "none", persistent: true });
  render(
    <PolicyPanel
      workspaceId={FAKE_WORKSPACE_ID}
      api={api}
      inspection={inspection}
      workspaces={[row]}
    />,
  );
  expect(
    screen.queryByText("Notes in this vault can be created and edited in the Vault view."),
  ).toBeNull();
  expect(
    screen.getByText(
      "VIKI edits notes only in a vault it created, so this folder stays read-only in the Vault view.",
    ),
  ).toBeTruthy();
});

test("ordinary with bootstrap pending: its own sentence is shown, not the general read-only one", () => {
  const api = fakeShellApi();
  const inspection = inspectionFixture({ policy: "ordinary" });
  const row = workspaceFixture({ bootstrap: "pending", persistent: true });
  render(
    <PolicyPanel
      workspaceId={FAKE_WORKSPACE_ID}
      api={api}
      inspection={inspection}
      workspaces={[row]}
    />,
  );
  expect(
    screen.getByText(
      "This vault's setup has not finished, so its notes cannot be edited yet. Finish or cancel the setup first.",
    ),
  ).toBeTruthy();
  expect(
    screen.queryByText(
      "VIKI edits notes only in a vault it created, so this folder stays read-only in the Vault view.",
    ),
  ).toBeNull();
});

/** jsdom exposes `navigator.platform` through a prototype getter, so this file's own property is
 * removed afterwards rather than restored — there is no own descriptor to put back (the pattern in
 * src/app-tests/vaults/vaultWritePlatform.unit.test.tsx). */
function setPlatform(value: string): () => void {
  Object.defineProperty(window.navigator, "platform", { value, configurable: true });
  return () => {
    delete (window.navigator as { platform?: string }).platform;
  };
}

test("ordinary, persistent, bootstrap complete, on macOS: the edit-in-vault sentence is shown", () => {
  const restore = setPlatform("MacIntel");
  try {
    const api = fakeShellApi();
    const inspection = inspectionFixture({ policy: "ordinary" });
    const row = workspaceFixture({ bootstrap: "complete", persistent: true });
    render(
      <PolicyPanel
        workspaceId={FAKE_WORKSPACE_ID}
        api={api}
        inspection={inspection}
        workspaces={[row]}
      />,
    );
    expect(
      screen.getByText("Notes in this vault can be created and edited in the Vault view."),
    ).toBeTruthy();
  } finally {
    restore();
  }
});

test("ordinary, persistent, bootstrap complete, on Linux: the edit-in-vault sentence is shown", () => {
  const restore = setPlatform("Linux x86_64");
  try {
    const api = fakeShellApi();
    const inspection = inspectionFixture({ policy: "ordinary" });
    const row = workspaceFixture({ bootstrap: "complete", persistent: true });
    render(
      <PolicyPanel
        workspaceId={FAKE_WORKSPACE_ID}
        api={api}
        inspection={inspection}
        workspaces={[row]}
      />,
    );
    expect(
      screen.getByText("Notes in this vault can be created and edited in the Vault view."),
    ).toBeTruthy();
  } finally {
    restore();
  }
});

test("ordinary, persistent, bootstrap complete, on Win32: the edit-in-vault sentence is still shown", () => {
  const restore = setPlatform("Win32");
  try {
    const api = fakeShellApi();
    const inspection = inspectionFixture({ policy: "ordinary" });
    const row = workspaceFixture({ bootstrap: "complete", persistent: true });
    render(
      <PolicyPanel
        workspaceId={FAKE_WORKSPACE_ID}
        api={api}
        inspection={inspection}
        workspaces={[row]}
      />,
    );
    expect(
      screen.getByText("Notes in this vault can be created and edited in the Vault view."),
    ).toBeTruthy();
  } finally {
    restore();
  }
});

test.each(["MacIntel", "Linux x86_64"])(
  "on %s, ordinary with bootstrap pending: its own sentence is shown, not no_write_platform",
  (platform) => {
    const restore = setPlatform(platform);
    try {
      const api = fakeShellApi();
      const inspection = inspectionFixture({ policy: "ordinary" });
      const row = workspaceFixture({ bootstrap: "pending", persistent: true });
      render(
        <PolicyPanel
          workspaceId={FAKE_WORKSPACE_ID}
          api={api}
          inspection={inspection}
          workspaces={[row]}
        />,
      );
      expect(
        screen.getByText(
          "This vault's setup has not finished, so its notes cannot be edited yet. Finish or cancel the setup first.",
        ),
      ).toBeTruthy();
      expect(
        screen.queryByText(
          "This platform cannot save notes from the Vault view yet. Edit them in a chat or another editor instead.",
        ),
      ).toBeNull();
    } finally {
      restore();
    }
  },
);

test("ordinary with no matching listing row: the read-only sentence is shown, never a claim the row can't back up", () => {
  const api = fakeShellApi();
  const inspection = inspectionFixture({ policy: "ordinary" });
  render(<PolicyPanel workspaceId={FAKE_WORKSPACE_ID} api={api} inspection={inspection} />);
  expect(
    screen.queryByText("Notes in this vault can be created and edited in the Vault view."),
  ).toBeNull();
  expect(
    screen.getByText(
      "VIKI edits notes only in a vault it created, so this folder stays read-only in the Vault view.",
    ),
  ).toBeTruthy();
});

test("after an apply, the sentence follows setPolicy's own note_write, before any listing refresh", async () => {
  const api = fakeShellApi({
    workspace: workspaceFixture({ bootstrap: "none", persistent: true }),
  });
  const inspection = inspectionFixture({
    policy: "existing_readonly",
    acknowledgements_required: [],
  });
  render(<PolicyPanel workspaceId={FAKE_WORKSPACE_ID} api={api} inspection={inspection} />);
  fireEvent.click(screen.getByRole("button", { name: "Ordinary" }));
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(api.calls.some((c) => c.method === "setPolicy")).toBe(true));
  // The fake's own `data.workspace.bootstrap` is "none", so setPolicy's `note_write` is false:
  // the panel shows the read-only sentence for the newly-ordinary row, with no `workspaces` prop
  // and before the caller has re-fetched one.
  await waitFor(() =>
    expect(
      screen.getByText(
        "VIKI edits notes only in a vault it created, so this folder stays read-only in the Vault view.",
      ),
    ).toBeTruthy(),
  );
});

test("after an apply, the sentence follows setPolicy's own note_write when it is true, before any listing refresh", async () => {
  const api = fakeShellApi({
    workspace: workspaceFixture({ bootstrap: "complete", persistent: true }),
  });
  const inspection = inspectionFixture({
    policy: "existing_readonly",
    acknowledgements_required: [],
  });
  render(<PolicyPanel workspaceId={FAKE_WORKSPACE_ID} api={api} inspection={inspection} />);
  fireEvent.click(screen.getByRole("button", { name: "Ordinary" }));
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(api.calls.some((c) => c.method === "setPolicy")).toBe(true));
  // The fake's own `data.workspace` is ordinary/persistent/bootstrap-complete, so setPolicy's
  // `note_write` is true: the panel shows the editing sentence with no `workspaces` prop at all,
  // so the listing fallback (which would answer false with no row to check) cannot be what
  // produced it.
  await waitFor(() =>
    expect(
      screen.getByText("Notes in this vault can be created and edited in the Vault view."),
    ).toBeTruthy(),
  );
});

test("apply is gated on every acknowledgement, one checkbox at a time", async () => {
  const api = fakeShellApi();
  const inspection = inspectionFixture({
    policy: "existing_readonly",
    acknowledgements_required: ["hooks_present", "git_present"],
  });
  render(<PolicyPanel workspaceId={FAKE_WORKSPACE_ID} api={api} inspection={inspection} />);
  fireEvent.click(screen.getByRole("button", { name: "Protected" }));

  const apply = screen.getByRole("button", { name: "Apply" });
  expect(apply.getAttribute("aria-disabled")).toBe("true");

  const hooksBox = screen.getByLabelText(/Claude Code hooks configured/);
  fireEvent.click(hooksBox);
  expect(apply.getAttribute("aria-disabled")).toBe("true");

  const gitBox = screen.getByLabelText(/Git repository/);
  fireEvent.click(gitBox);
  expect(apply.getAttribute("aria-disabled")).toBe("false");

  fireEvent.click(apply);
  await waitFor(() => expect(api.calls.some((c) => c.method === "setPolicy")).toBe(true));
  const call = api.calls.find((c) => c.method === "setPolicy");
  expect(call?.args[3]).toBe("protected");
  expect(call?.args[4]).toEqual(expect.arrayContaining(["hooks_present", "git_present"]));
});

test("a target the backend refuses is aria-disabled with its reason, and never chosen", () => {
  const api = fakeShellApi();
  const inspection = inspectionFixture({
    policy: "ordinary",
    admissible: { ordinary: true, protected: false, reason: "protected_root" },
  });
  render(<PolicyPanel workspaceId={FAKE_WORKSPACE_ID} api={api} inspection={inspection} />);
  const protectedButton = screen.getByRole("button", { name: "Protected" });
  expect(protectedButton.getAttribute("aria-disabled")).toBe("true");
  fireEvent.click(protectedButton);
  // A refused target never becomes the chosen one: no acknowledgement section appears.
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
});

test("a 409 acknowledgement_required names the missing items", async () => {
  const api = fakeShellApi();
  const inspection = inspectionFixture({ policy: "ordinary", acknowledgements_required: [] });
  api.fail(
    "setPolicy",
    new ShellApiError(409, "acknowledgement_required", { extra: { required: ["hooks_present"] } }),
  );
  render(<PolicyPanel workspaceId={FAKE_WORKSPACE_ID} api={api} inspection={inspection} />);
  fireEvent.click(screen.getByRole("button", { name: "Protected" }));
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Existing hooks"));
  expect(screen.getByRole("alert").textContent).not.toContain("hooks_present");
});

test("a stale revision offers a retry that re-fetches the inspection", async () => {
  const api = fakeShellApi();
  const inspection = inspectionFixture({ policy: "ordinary", acknowledgements_required: [] });
  api.fail("setPolicy", new ShellApiError(409, "stale_revision"));
  render(<PolicyPanel workspaceId={FAKE_WORKSPACE_ID} api={api} inspection={inspection} />);
  fireEvent.click(screen.getByRole("button", { name: "Protected" }));
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
  const before = api.calls.filter((c) => c.method === "policy").length;
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() =>
    expect(api.calls.filter((c) => c.method === "policy").length).toBeGreaterThan(before),
  );
});

test("a policy change with no answer reads the policy again, so a retry is not refused", async () => {
  const api = fakeShellApi();
  const onChanged = vi.fn();
  api.data.inspection = inspectionFixture({
    policy: "ordinary",
    policy_revision: 5,
    acknowledgements_required: [],
  });
  api.fail("setPolicy", new ShellApiError(0, "timeout"));
  render(
    <PolicyPanel
      workspaceId={FAKE_WORKSPACE_ID}
      api={api}
      inspection={inspectionFixture({ policy: "existing_readonly", acknowledgements_required: [] })}
      onChanged={onChanged}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Ordinary" }));
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("No answer came."));
  expect(onChanged).toHaveBeenCalledOnce();
  await waitFor(() => expect(screen.queryByRole("button", { name: "Ordinary" })).toBeNull());
  fireEvent.click(screen.getByRole("button", { name: "Protected" }));
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  await waitFor(() =>
    expect(api.calls.filter((call) => call.method === "setPolicy")).toHaveLength(2),
  );
  expect(api.calls.filter((call) => call.method === "setPolicy")[1]?.args[2]).toBe(5);
});

test("an instruction with no head renders no <pre>; a hostile head renders as text", () => {
  const api = fakeShellApi();
  const hostile = "<script>evil()</script>";
  const inspection = inspectionFixture({
    instructions: [
      {
        path: "D:\\Vault\\CLAUDE.md",
        bytes: 10,
        sha256: "a".repeat(64),
        head: null,
        too_large: false,
      },
      { path: "D:\\Vault\\AGENTS.md", bytes: 20, sha256: null, head: hostile, too_large: false },
    ],
  });
  const { container } = render(
    <PolicyPanel workspaceId={FAKE_WORKSPACE_ID} api={api} inspection={inspection} />,
  );
  const pres = container.querySelectorAll("pre");
  expect(pres.length).toBe(1);
  expect(pres[0]?.textContent).toBe(hostile);
  expect(container.querySelector("script")).toBeNull();
});

test("a preview that is cut says how much of the file it shows", () => {
  const file = { sha256: null, head: "x", too_large: false };
  const inspection = inspectionFixture({
    instructions: [
      { ...file, path: "D:\\Vault\\long.md", bytes: 4097 },
      { ...file, path: "D:\\Vault\\short.md", bytes: 4096 },
    ],
  });
  render(
    <PolicyPanel workspaceId={FAKE_WORKSPACE_ID} api={fakeShellApi()} inspection={inspection} />,
  );
  expect(screen.getByText("Preview the first 4 KB of D:\\Vault\\long.md")).toBeTruthy();
  expect(screen.getByText("Preview D:\\Vault\\short.md")).toBeTruthy();
});

test("without a seeded inspection the panel fetches policy(id) itself", async () => {
  const api = fakeShellApi({ inspection: inspectionFixture({ policy: "existing_readonly" }) });
  render(<PolicyPanel workspaceId={FAKE_WORKSPACE_ID} api={api} />);
  expect(screen.getByRole("status").textContent).toBe("Loading…");
  await waitFor(() => expect(screen.getByRole("button", { name: "Ordinary" })).toBeTruthy());
  expect(api.calls.some((c) => c.method === "policy")).toBe(true);
});

test("a failed fetch with no seeded inspection renders the error text", async () => {
  const api = fakeShellApi();
  api.fail("policy", new ShellApiError(0, "network_error"));
  render(<PolicyPanel workspaceId={FAKE_WORKSPACE_ID} api={api} />);
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe("The server could not be reached."),
  );
});

test("markers announce presence and absence for screen readers", () => {
  const api = fakeShellApi();
  const inspection = inspectionFixture({
    markers: {
      claude_md: true,
      agents_md: false,
      claude_dir: false,
      hooks: false,
      git: false,
      viki_manifest: false,
    },
  });
  render(<PolicyPanel workspaceId={FAKE_WORKSPACE_ID} api={api} inspection={inspection} />);
  const items = screen.getAllByRole("listitem");
  const claudeMd = items.find((li) => li.textContent?.includes("CLAUDE.md"));
  expect(claudeMd?.textContent).toContain("Present");
});

test("with api null the panel never throws and shows nothing to fetch with", () => {
  const inspection = inspectionFixture({ policy: "protected" });
  render(<PolicyPanel workspaceId={FAKE_WORKSPACE_ID} api={null} inspection={inspection} />);
  expect(screen.getByText("A protected vault's policy cannot be changed.")).toBeTruthy();
});

test.each([
  [403, "protected_root", "A protected vault's policy cannot be changed."],
  [
    409,
    "unfinished_save",
    "A vault or project has an unfinished save or note operation, so this can't change yet. Resolve it under Recovery in that vault's Vault view, or under Stopped saves when you edit a file of that project, then try again.",
  ],
])("a %s %s submit error renders the catalog sentence", async (status, code, sentence) => {
  const api = fakeShellApi();
  const inspection = inspectionFixture({ policy: "ordinary", acknowledgements_required: [] });
  api.fail("setPolicy", new ShellApiError(status, code));
  render(<PolicyPanel workspaceId={FAKE_WORKSPACE_ID} api={api} inspection={inspection} />);
  fireEvent.click(screen.getByRole("button", { name: "Protected" }));
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(screen.getByRole("alert").textContent).toBe(sentence));
});

test("identity renders present/absent, never the raw boolean", () => {
  const api = fakeShellApi();
  const inspection = inspectionFixture({ identity: { established: true } });
  render(<PolicyPanel workspaceId={FAKE_WORKSPACE_ID} api={api} inspection={inspection} />);
  const dt = screen.getByText("Git identity");
  expect(dt.nextElementSibling?.textContent).toBe("Present");
  expect(screen.queryByText("true")).toBeNull();
  expect(screen.queryByText("false")).toBeNull();
});

test("an overlap resolves to the other registration's name and root, given the listing", () => {
  const api = fakeShellApi();
  const other = workspaceFixture({
    workspace_id: "11111111-1111-4111-8111-111111111111",
    name: "Old vault",
    root: "D:\\Vaults\\Old",
  });
  const inspection = inspectionFixture({ overlaps: [other.workspace_id] });
  render(
    <PolicyPanel
      workspaceId={FAKE_WORKSPACE_ID}
      api={api}
      inspection={inspection}
      workspaces={[other]}
    />,
  );
  expect(screen.getByText("Old vault")).toBeTruthy();
  expect(screen.getByText("D:\\Vaults\\Old")).toBeTruthy();
  expect(screen.queryByText(other.workspace_id)).toBeNull();
});

test("an overlap id absent from the listing renders the not-found chip, never the raw id", () => {
  const api = fakeShellApi();
  const unknownId = "99999999-9999-4999-8999-999999999999";
  const inspection = inspectionFixture({ overlaps: [unknownId] });
  render(
    <PolicyPanel
      workspaceId={FAKE_WORKSPACE_ID}
      api={api}
      inspection={inspection}
      workspaces={[]}
    />,
  );
  expect(screen.getByText("Not found")).toBeTruthy();
  expect(screen.queryByText(unknownId)).toBeNull();
});

test("with no workspaces prop at all (the onboarding host) an overlap falls back the same way", () => {
  const api = fakeShellApi();
  const unknownId = "99999999-9999-4999-8999-999999999999";
  const inspection = inspectionFixture({ overlaps: [unknownId] });
  render(<PolicyPanel workspaceId={FAKE_WORKSPACE_ID} api={api} inspection={inspection} />);
  expect(screen.getByText("Not found")).toBeTruthy();
});

test("identity.inherits_from resolves through the same lookup as overlaps", () => {
  const api = fakeShellApi();
  const parent = workspaceFixture({
    workspace_id: "11111111-1111-4111-8111-111111111111",
    name: "Parent vault",
    root: "D:\\Vaults\\Parent",
  });
  const inspection = inspectionFixture({
    identity: { established: true, inherits_from: parent.workspace_id },
  });
  render(
    <PolicyPanel
      workspaceId={FAKE_WORKSPACE_ID}
      api={api}
      inspection={inspection}
      workspaces={[parent]}
    />,
  );
  expect(screen.getByText("Parent vault")).toBeTruthy();
  expect(screen.queryByText(parent.workspace_id)).toBeNull();
});

test("every button this panel renders carries a styled btn variant", () => {
  const api = fakeShellApi();
  const inspection = inspectionFixture({
    policy: "ordinary",
    admissible: { ordinary: true, protected: false, reason: "protected_root" },
  });
  const { container } = render(
    <PolicyPanel workspaceId={FAKE_WORKSPACE_ID} api={api} inspection={inspection} />,
  );
  // Reveals the Apply button too, so the acknowledgement-gated action is in scope.
  fireEvent.click(screen.getByRole("button", { name: "Read-only (existing folder)" }));
  const buttons = Array.from(container.querySelectorAll("button"));
  expect(buttons.length).toBeGreaterThan(0);
  for (const button of buttons) {
    const classes = button.className.split(/\s+/).filter(Boolean);
    expect(classes.includes("btn")).toBe(true);
    expect(classes.some((c) => c === "go" || c === "alt" || c === "txt")).toBe(true);
  }
});

test("markers render as a data-present checklist, the identity list as settings-facts", () => {
  const api = fakeShellApi();
  const inspection = inspectionFixture({
    markers: {
      claude_md: true,
      agents_md: false,
      claude_dir: false,
      mcp_json: false,
      hooks: false,
      git: false,
      viki_manifest: false,
    },
  });
  const { container } = render(
    <PolicyPanel workspaceId={FAKE_WORKSPACE_ID} api={api} inspection={inspection} />,
  );
  const items = screen.getAllByRole("listitem").filter((li) => li.hasAttribute("data-present"));
  expect(items.length).toBe(7);
  const present = items.find((li) => li.getAttribute("data-present") === "true");
  expect(present?.textContent).toContain("CLAUDE.md");
  expect(present?.querySelector("svg")?.getAttribute("data-icon")).toBe("check");
  for (const absent of items.filter((li) => li.getAttribute("data-present") === "false")) {
    expect(absent.querySelector("svg")).toBeNull();
  }
  expect(items.filter((li) => li.getAttribute("data-present") === "false").length).toBe(6);
  expect(container.querySelector("dl.settings-facts")).toBeTruthy();
});

test("a refetch that fails after a successful apply still shows the error, panel stays up", async () => {
  const api = fakeShellApi();
  const inspection = inspectionFixture({ policy: "ordinary", acknowledgements_required: [] });
  // The self-fetch mode's only `policy()` call for a seeded panel is the reload after apply
  // succeeds: script it to fail so the post-apply refetch, not the initial render, is under test.
  api.fail("policy", new ShellApiError(0, "network_error"));
  render(<PolicyPanel workspaceId={FAKE_WORKSPACE_ID} api={api} inspection={inspection} />);
  fireEvent.click(screen.getByRole("button", { name: "Protected" }));
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  await waitFor(() => expect(api.calls.some((c) => c.method === "setPolicy")).toBe(true));
  await waitFor(() =>
    expect(screen.getByRole("alert").textContent).toBe("The server could not be reached."),
  );
  // The panel is not blanked by the failed refetch: the policy form (still "ordinary" locally,
  // since the refetch that would have moved it never landed) is still on screen beside the error.
  // The applied target was "protected", so setPolicy's own `note_write` is false: the panel shows
  // the read-only sentence, not a stale claim left over from before the apply.
  expect(
    screen.getByText(
      "VIKI edits notes only in a vault it created, so this folder stays read-only in the Vault view.",
    ),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "Protected" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  expect(screen.getByText(t("workspaces.policy.protected_locked"))).toBeTruthy();
});

const OTHER_WORKSPACE = "00000000-0000-4000-8000-000000005555";

test("a new workspace starts with no policy choice, acknowledgements or previous failure", async () => {
  const api = fakeShellApi();
  const first = inspectionFixture({ acknowledgements_required: ["hooks_present"] });
  const next = { ...first, workspace_id: OTHER_WORKSPACE };
  const { rerender } = render(
    <PolicyPanel workspaceId={first.workspace_id} api={api} inspection={first} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Ordinary" }));
  fireEvent.click(screen.getByRole("checkbox"));
  api.fail("setPolicy", new ShellApiError(503, "unavailable"));
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  await screen.findByRole("alert");
  rerender(<PolicyPanel workspaceId={next.workspace_id} api={api} inspection={next} />);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Ordinary" }));
  expect((screen.getByRole("checkbox") as HTMLInputElement).checked).toBe(false);
  expect(screen.getByRole("button", { name: "Apply" }).getAttribute("aria-disabled")).toBe("true");
});

test("an inspection belonging to another workspace can never be applied", async () => {
  const api = deferredShellApi();
  render(<PolicyPanel workspaceId={OTHER_WORKSPACE} api={api} inspection={inspectionFixture()} />);
  expect(screen.queryByRole("button", { name: "Ordinary" })).toBeNull();
  expect(api.pending[0]?.args).toEqual([OTHER_WORKSPACE]);
  await act(async () => api.pending[0]?.resolve(inspectionFixture()));
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(api.pending.some((c) => c.method === "setPolicy")).toBe(false);
});

test.each(["late result", "late refusal"])(
  "a previous workspace's %s leaves the selected workspace alone",
  async (outcome) => {
    const api = deferredShellApi();
    const { rerender } = render(<PolicyPanel workspaceId={FAKE_WORKSPACE_ID} api={api} />);
    rerender(<PolicyPanel workspaceId={OTHER_WORKSPACE} api={api} />);
    expect(api.pending.map((c) => c.args[0])).toEqual([FAKE_WORKSPACE_ID, OTHER_WORKSPACE]);
    await act(async () =>
      api.pending[1]?.resolve(
        inspectionFixture({ workspace_id: OTHER_WORKSPACE, policy_revision: 7 }),
      ),
    );
    await act(async () => {
      if (outcome === "late result")
        api.pending[0]?.resolve(inspectionFixture({ policy: "protected" }));
      else api.pending[0]?.reject(new ShellApiError(503, "unavailable"));
    });
    expect(screen.queryByRole("alert")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Ordinary" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(api.pending[2]?.args.slice(1)).toEqual([OTHER_WORKSPACE, 7, "ordinary", []]);
  },
);

test("a reload after Apply cannot replace an inspection supplied while it was pending", async () => {
  const api = deferredShellApi();
  const first = inspectionFixture();
  const { rerender } = render(
    <PolicyPanel workspaceId={FAKE_WORKSPACE_ID} api={api} inspection={first} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Ordinary" }));
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  await act(async () =>
    api.pending[0]?.resolve({
      note_write: true,
      policy_revision: 2,
      policy: "ordinary",
      revision: 2,
    }),
  );
  expect(api.pending[1]?.method).toBe("policy");
  rerender(
    <PolicyPanel
      workspaceId={FAKE_WORKSPACE_ID}
      api={api}
      inspection={inspectionFixture({ policy_revision: 3 })}
    />,
  );
  await act(async () =>
    api.pending[1]?.resolve(inspectionFixture({ policy: "protected", policy_revision: 2 })),
  );
  expect(screen.getByRole("button", { name: "Ordinary" })).toBeTruthy();
});

test("a delayed Apply response cannot refresh another workspace or overwrite the new choice", async () => {
  const api = deferredShellApi();
  const first = inspectionFixture();
  const { rerender } = render(
    <PolicyPanel workspaceId={FAKE_WORKSPACE_ID} api={api} inspection={first} />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Ordinary" }));
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  rerender(
    <PolicyPanel
      workspaceId={OTHER_WORKSPACE}
      api={api}
      inspection={inspectionFixture({ workspace_id: OTHER_WORKSPACE })}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Protected" }));
  await act(async () =>
    api.pending[0]?.resolve({
      note_write: true,
      policy_revision: 2,
      policy: "ordinary",
      revision: 2,
    }),
  );
  expect(api.pending).toHaveLength(1);
  const apply = screen.getByRole("button", { name: "Apply" });
  expect(apply.getAttribute("aria-disabled")).toBe("false");
  fireEvent.click(apply);
  expect(api.pending[1]?.args.slice(1)).toEqual([OTHER_WORKSPACE, 1, "protected", []]);
});

test.each(["closed", "moved to another workspace"])(
  "a policy change that lands after the panel is %s still tells its owner once",
  async (how) => {
    const api = deferredShellApi();
    const onChanged = vi.fn();
    const later = vi.fn();
    const { rerender, unmount } = render(
      <PolicyPanel
        workspaceId={FAKE_WORKSPACE_ID}
        api={api}
        inspection={inspectionFixture()}
        onChanged={onChanged}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Ordinary" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    if (how === "closed") unmount();
    else
      rerender(
        <PolicyPanel
          workspaceId={OTHER_WORKSPACE}
          api={api}
          inspection={inspectionFixture({ workspace_id: OTHER_WORKSPACE })}
          onChanged={later}
        />,
      );
    expect(onChanged).not.toHaveBeenCalled();
    await act(async () =>
      api.pending[0]?.resolve({
        note_write: true,
        policy_revision: 2,
        policy: "ordinary",
        revision: 2,
      }),
    );
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(later).not.toHaveBeenCalled();
  },
);

test("Apply pins the inspected folder and a stale inspection reloads with a fresh choice required", async () => {
  const api = fakeShellApi();
  const digest = "a".repeat(64);
  api.fail("setPolicy", new ShellApiError(409, "stale_inspection"));
  render(
    <PolicyPanel
      workspaceId={FAKE_WORKSPACE_ID}
      api={api}
      inspection={inspectionFixture({ digest })}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Ordinary" }));
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  expect((await screen.findByRole("alert")).textContent).toContain(t("error.stale_inspection"));
  expect(api.calls[0]?.args.slice(1)).toEqual([FAKE_WORKSPACE_ID, 1, "ordinary", [], digest]);
  expect(api.calls[1]?.method).toBe("policy");
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
});

test("a protected overlap explains why the target is unavailable", () => {
  const inspection = inspectionFixture({
    admissible: { ordinary: false, protected: false, reason: "protected_overlap" },
  });
  render(
    <PolicyPanel workspaceId={FAKE_WORKSPACE_ID} api={fakeShellApi()} inspection={inspection} />,
  );
  const target = screen.getByRole("button", { name: "Ordinary" });
  expect(target.title).toBe(t("error.protected_overlap"));
  expect(target.getAttribute("aria-disabled")).toBe("true");
});
