import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, assert, expect, test, vi } from "vitest";
import type {
  DecisionLoopApi,
  QuestionProposalView,
  TrialRate,
} from "../../clients/decisionLoop/types";
import { BotMemoryDialog } from "../Bots/BotMemoryDialog";
import { DecisionInbox } from "../Decisions/DecisionInbox";
import { QuestionProposalInspector } from "../Decisions/QuestionProposalInspector";

afterEach(cleanup);

const noTrial: TrialRate = { yes_n: 0, yes_rate: null, no_n: 0, no_rate: null };
const view: QuestionProposalView = {
  proposal: {
    kind: "question_proposal",
    id: "11111111-1111-1111-1111-111111111111",
    origin: { workspace_id: "w1", session_id: null },
    revision: "a".repeat(64),
    state: "open",
    attention: true,
    title: "Question change: New to you?",
    name: "news",
    created_at: "2026-10-19T09:30:00.000Z",
    updated_at: "2026-10-19T09:30:00.000Z",
    approved_at: null,
    rejected_at: null,
    reason: null,
  },
  label: "New to you?",
  current_text: "a",
  proposed_text: "b",
  tried: { decisions: 0, agree: 0, labels: 0, live: noTrial, trial: noTrial },
};

// jsdom allows clicks and focus inside inert branches. Check the whole path after the
// mutation observers have seen the new backdrop.
test.each(["on its own", "in Approvals", "opened with Approvals"])(
  "Reject in the question inspector %s keeps focus in the reason prompt until dismissal",
  async (placement) => {
    const { proposal } = view;
    const actProposal = vi.fn<DecisionLoopApi["actProposal"]>().mockResolvedValue({
      ...proposal,
      state: "rejected",
      reason: "Too often",
    });
    const closeInspector = vi.fn();
    const closeInbox = vi.fn();
    const inspector = (
      <QuestionProposalInspector
        item={proposal}
        api={{ proposal: async () => view, actProposal }}
        activeWorkspaceId="w1"
        onClose={closeInspector}
        onChanged={vi.fn()}
      />
    );
    const inbox = (open: boolean) => (
      <DecisionInbox
        items={[]}
        sessionLabel={() => ""}
        workspaceName="Vault"
        renderAnswer={() => null}
        onOpenConversation={vi.fn()}
        onClose={closeInbox}
      >
        {open && inspector}
      </DecisionInbox>
    );
    render(<button type="button">Open proposal</button>);
    const opener = screen.getByRole("button", { name: "Open proposal" });
    opener.focus();
    const { rerender, unmount } = render(
      placement === "on its own" ? inspector : inbox(placement === "opened with Approvals"),
    );
    if (placement === "in Approvals") rerender(inbox(true));
    if (placement !== "on its own") {
      const shortcuts = screen.getByRole("button", { name: "Keyboard shortcuts" });
      expect(shortcuts.closest("[inert]")).not.toBeNull();
    }

    const reject = await screen.findByRole("button", { name: "Reject" });
    expect(reject.closest("[inert]")).toBeNull();
    const panel = screen.getByRole("dialog", { name: proposal.title });
    expect(document.activeElement).toBe(within(panel).getByRole("button", { name: "Close" }));
    reject.focus();
    fireEvent.click(reject);
    await act(async () => {});
    const input = screen.getByRole("textbox", { name: "Reason (optional)" });
    expect(input.closest("[inert]")).toBeNull();
    expect(reject.closest("[inert]")).not.toBeNull();
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key: "Tab", shiftKey: true });
    const cancel = screen.getByRole("button", { name: "Cancel" });
    expect(document.activeElement).toBe(cancel);
    fireEvent.keyDown(cancel, { key: "Tab" });
    expect(document.activeElement).toBe(input);
    fireEvent.keyDown(input, { key: "Escape" });
    expect(input.isConnected).toBe(false);
    expect(closeInspector).not.toHaveBeenCalled();
    expect(closeInbox).not.toHaveBeenCalled();
    expect(reject.closest("[inert]")).toBeNull();
    expect(document.activeElement).toBe(reject);

    fireEvent.click(reject);
    await act(async () => {});
    const reason = screen.getByRole("textbox");
    expect(reason.closest("[inert]")).toBeNull();
    fireEvent.change(reason, { target: { value: "Too often" } });
    fireEvent.keyDown(reason, { key: "Tab" });
    const confirm = document.activeElement;
    assert.instanceOf(confirm, HTMLButtonElement);
    expect(confirm.textContent).toBe("Reject");
    expect(confirm).not.toBe(reject);
    fireEvent.click(confirm);
    await act(async () => {});
    expect(actProposal).toHaveBeenCalledWith(proposal.id, "reject", proposal.revision, "Too often");
    expect(reject.closest("[inert]")).toBeNull();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(closeInspector).toHaveBeenCalledOnce();
    expect(closeInbox).not.toHaveBeenCalled();
    if (placement !== "on its own") {
      rerender(inbox(false));
      expect(document.activeElement).toBe(screen.getByRole("button", { name: "Close" }));
    }
    unmount();
    expect(document.activeElement).toBe(opener);
  },
);

test("the discard prompt inside Bot memory takes focus and returns it to the edit", async () => {
  const bot = { bot_id: "22222222-2222-4222-8222-222222222222", name: "Mori" };
  const ref = `bot-memory/${bot.bot_id}/MEMORY.md`;
  const note = {
    ref,
    title: "MEMORY.md",
    text: "Tea",
    source: "Tea",
    byte_size: 3,
    sha256: "a".repeat(64),
    frontmatter_error: null,
  };
  const onClose = vi.fn();
  render(
    <BotMemoryDialog
      api={{
        entries: async () => ({
          entries: [{ ref }],
          partial: false,
          partial_reasons: [],
          omitted: 0,
        }),
        note: async () => ({ note }),
      }}
      workspaceId="11111111-1111-4111-8111-111111111111"
      bot={bot}
      onClose={onClose}
      onOpenUrl={vi.fn()}
      onDraftReplacement={vi.fn()}
    />,
  );
  await screen.findByText("Tea");
  fireEvent.click(screen.getByRole("button", { name: "Edit" }));
  const editor = screen.getByRole("textbox");
  editor.focus();
  fireEvent.change(editor, { target: { value: "Coffee" } });
  fireEvent.keyDown(editor, { key: "Escape" });
  await act(async () => {});
  const prompt = screen.getByRole("alertdialog", { name: "Discard this edit?" });
  expect(prompt.closest("[inert]")).toBeNull();
  expect(editor.closest("[inert]")).not.toBeNull();
  expect(document.activeElement).toBe(within(prompt).getByRole("button", { name: "Cancel" }));
  fireEvent.keyDown(prompt, { key: "Escape" });
  expect(onClose).not.toHaveBeenCalled();
  expect(editor.closest("[inert]")).toBeNull();
  expect(document.activeElement).toBe(editor);
});
