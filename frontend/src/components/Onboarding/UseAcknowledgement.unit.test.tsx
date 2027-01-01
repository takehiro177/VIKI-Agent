/**
 * UseAcknowledgement: the checklist, one item at a time, the "Use this folder" gate, and the
 * generic fallback for an item this catalog has no row for yet. Also the wiring from
 * `useSelectAfterVaultAction`'s own `needs_ack` outcome (a vault select's 409
 * `acknowledgement_required`) through to this component and back to a retried `run`.
 */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { ShellApiError } from "../../clients/app/shellApi";
import { createShellStore, type ShellStore } from "../../state/shell";
import { AppStore } from "../../state/store";
import { FAKE_WORKSPACE_ID, type FakeShellApi, fakeShellApi } from "../../testShell";
import { UseAcknowledgement } from "./UseAcknowledgement";
import { useSelectAfterVaultAction } from "./useVaultAction";

async function flush(): Promise<void> {
  await act(async () => {
    for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
  });
}

afterEach(() => {
  cleanup();
});

describe("UseAcknowledgement", () => {
  it("renders the legend and one checkbox per item, labelled by the catalog's own English text", () => {
    render(
      <UseAcknowledgement
        required={["instructions_present", "hooks_present", "claude_config_present", "git_present"]}
        busy={false}
        onUse={() => {}}
      />,
    );
    expect(screen.getByRole("group", { name: "Before chats run in this folder" })).toBeTruthy();
    expect(
      screen.getByLabelText(
        "It has instructions for chat agents, such as CLAUDE.md or AGENTS.md. Chats here follow them.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByLabelText("It has Claude Code hooks. Chats here run them without asking."),
    ).toBeTruthy();
    expect(
      screen.getByLabelText(
        "It has Claude Code settings (.claude/ or .mcp.json). Chats here load its helper commands, plugins and MCP servers without asking.",
      ),
    ).toBeTruthy();
    expect(
      screen.getByLabelText(
        "It is in a Git repository. Claude Code's Git in chats here follows its settings.",
      ),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Use this folder" })).toBeTruthy();
  });

  it("gates Use this folder on every item, one checkbox at a time", () => {
    render(
      <UseAcknowledgement
        required={["instructions_present", "git_present"]}
        busy={false}
        onUse={() => {}}
      />,
    );
    const use = screen.getByRole("button", { name: "Use this folder" });
    expect(use.getAttribute("aria-disabled")).toBe("true");

    fireEvent.click(screen.getByLabelText(/CLAUDE\.local\.md or AGENTS\.md/));
    expect(use.getAttribute("aria-disabled")).toBe("true");

    fireEvent.click(screen.getByLabelText(/Git repository/));
    expect(use.getAttribute("aria-disabled")).toBe("false");

    // Unticking one re-disables it; this is a live gate, not a one-shot latch.
    fireEvent.click(screen.getByLabelText(/Git repository/));
    expect(use.getAttribute("aria-disabled")).toBe("true");
  });

  it("stays aria-disabled while busy even with every item ticked", () => {
    render(<UseAcknowledgement required={["hooks_present"]} busy={true} onUse={() => {}} />);
    fireEvent.click(screen.getByLabelText(/Claude Code hooks/));
    expect(
      screen.getByRole("button", { name: "Use this folder" }).getAttribute("aria-disabled"),
    ).toBe("true");
  });

  it("calls onUse only once every item is ticked and the button is enabled", () => {
    let used = 0;
    render(
      <UseAcknowledgement
        required={["hooks_present"]}
        busy={false}
        onUse={() => {
          used += 1;
        }}
      />,
    );
    const use = screen.getByRole("button", { name: "Use this folder" });
    fireEvent.click(use);
    expect(used).toBe(0);
    fireEvent.click(screen.getByLabelText(/Claude Code hooks/));
    fireEvent.click(use);
    expect(used).toBe(1);
  });

  it("an item with no empty required list leaves Use this folder already enabled", () => {
    render(<UseAcknowledgement required={[]} busy={false} onUse={() => {}} />);
    expect(
      screen.getByRole("button", { name: "Use this folder" }).getAttribute("aria-disabled"),
    ).toBe("false");
  });

  it("renders an unrecognised item with a generic English label, never the raw code, and still lets it gate the button", () => {
    render(<UseAcknowledgement required={["future_item_v2"]} busy={false} onUse={() => {}} />);
    expect(screen.queryByText("future_item_v2")).toBeNull();
    expect(screen.queryByText("workspaces.use_ack.future_item_v2")).toBeNull();
    const checkbox = screen.getByRole("checkbox");
    const use = screen.getByRole("button", { name: "Use this folder" });
    expect(use.getAttribute("aria-disabled")).toBe("true");
    fireEvent.click(checkbox);
    expect(use.getAttribute("aria-disabled")).toBe("false");
  });
});

describe("useSelectAfterVaultAction's needs_ack outcome, rendered through UseAcknowledgement", () => {
  function makeStore(api: FakeShellApi): ShellStore {
    return createShellStore(api, new AppStore());
  }

  function Harness({ api, store }: { api: FakeShellApi; store: ShellStore }) {
    const select = useSelectAfterVaultAction(api, store);
    if (select.outcome?.kind === "needs_ack") {
      const { workspaceId, required } = select.outcome;
      return (
        <UseAcknowledgement
          required={required}
          busy={false}
          onUse={() => select.run(workspaceId, required)}
        />
      );
    }
    return (
      <>
        <button type="button" onClick={() => select.run(FAKE_WORKSPACE_ID)}>
          start
        </button>
        <p>{select.outcome?.kind ?? "idle"}</p>
      </>
    );
  }

  it("a 409 acknowledgement_required renders the checklist, and ticking everything then retries successfully", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    api.fail(
      "selectWorkspace",
      new ShellApiError(409, "acknowledgement_required", {
        extra: { required: ["hooks_present"] },
      }),
    );
    render(<Harness api={api} store={store} />);
    fireEvent.click(screen.getByText("start"));
    await flush();

    expect(screen.getByRole("group", { name: "Before chats run in this folder" })).toBeTruthy();
    const use = screen.getByRole("button", { name: "Use this folder" });
    expect(use.getAttribute("aria-disabled")).toBe("true");

    fireEvent.click(screen.getByLabelText(/Claude Code hooks/));
    expect(use.getAttribute("aria-disabled")).toBe("false");
    fireEvent.click(use);
    await flush();

    // The fake's scripted failure is one-shot, so the retried call succeeds and the hook moves
    // on to "done" — proving run's acknowledged argument reaches selectWorkspace and the outcome
    // advances past needs_ack, not that it loops back onto the same refusal.
    await waitFor(() => expect(screen.getByText("done")).toBeTruthy());
    const selects = api.calls.filter((call) => call.method === "selectWorkspace");
    expect(selects).toHaveLength(2);
  });

  it("an unrelated refusal still becomes failed, never needs_ack", async () => {
    const api = fakeShellApi();
    const store = makeStore(api);
    api.fail("selectWorkspace", new ShellApiError(500, "unavailable"));
    render(<Harness api={api} store={store} />);
    fireEvent.click(screen.getByText("start"));
    await flush();
    expect(screen.getByText("failed")).toBeTruthy();
    expect(screen.queryByRole("group", { name: "Before chats run in this folder" })).toBeNull();
  });
});
