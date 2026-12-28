import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { FakeSocket, fakeRest, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import { AgentChip } from "../../components/Composer/AgentChip";
import { t, tf } from "../../i18n/t";
import { CHAT_CAPABILITIES } from "../../state/chatAgents";
import { resetRoots } from "../../state/sessionRoots";
import { createViki } from "../../state/viki";
import { fakeDurable } from "../../testDurable";
import { capabilitiesFixture, fakeShellApi, settingsFixture } from "../../testShell";
import type { Attachment } from "../../turnInput";

const ID = "33333333-3333-4333-8333-333333333333";
const image: Attachment = {
  asset_id: "22222222-2222-4222-8222-222222222222",
  media_type: "image/png",
  byte_size: 1,
  width: 1,
  height: 1,
  name: "shot.png",
  modified_at: null,
  source: "picker",
};
const imageNote = "Image attachments are unavailable in Codex chats.";
const { images, modeRestarts } = CHAT_CAPABILITIES.codex;

afterEach(() => {
  Object.assign(CHAT_CAPABILITIES.codex, { images, modeRestarts });
  cleanup();
  resetRoots();
  window.sessionStorage.clear();
});

function mount(existing: boolean) {
  const socket = new FakeSocket(existing);
  const viki = createViki({
    url: "ws://synthetic",
    token: "synthetic",
    createSocket: () => socket,
  });
  viki.client.connect();
  const durable = fakeDurable();
  const sessions = existing
    ? [sessionRow({ session_id: ID, title: "Image draft", provider: "codex" })]
    : [];
  if (existing) {
    durable.drafts.set(ID, {
      key: ID,
      revision: 1,
      text: "Check this",
      saved_at: "2026-12-25T09:00:00.000Z",
      attachments: [image],
    });
  }
  render(
    <App
      viki={viki}
      rest={fakeRest({ sessions })}
      durable={durable}
      organization={{ list: async () => [], patch: vi.fn(), remove: vi.fn() }}
      accountApis={{
        codex: {
          status: async () => ({ state: "ready", models: [], login_pending: false }),
          limits: async () => null,
          startLogin: vi.fn(),
          cancelLogin: vi.fn(),
        },
      }}
      shell={fakeShellApi({
        capabilities: capabilitiesFixture({ features: { codex: true } }),
        settings: settingsFixture({ "onboarding.completed": true, "chat.default_agent": "codex" }),
      })}
    />,
  );
  act(() => socket.open());
  return { socket, durable, viki };
}

const send = () => screen.getByRole<HTMLButtonElement>("button", { name: "Send" });

test("a Codex image draft cannot send until Remove images clears the attachment", async () => {
  const { durable } = mount(true);
  fireEvent.click(await screen.findByText("Image draft", { selector: "span" }));
  expect(await screen.findByText(imageNote)).toBeTruthy();
  expect(send().disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Remove images" }));
  expect(screen.queryByText(imageNote)).toBeNull();
  await waitFor(() => expect(send().disabled).toBe(false));
  expect(durable.submissions).toHaveLength(0);
});

test("Reopen chat after model review opens Codex again without sending", async () => {
  const { socket, durable, viki } = mount(false);
  const opens = () => socket.sent.filter((frame) => frame.type === "session.open");
  await screen.findByRole("button", { name: "Agent: Codex" });
  const box = screen.getByRole("textbox", { name: "Message" });
  fireEvent.change(box, { target: { value: "keep this prompt" } });
  await waitFor(() => expect(send().disabled).toBe(false));
  fireEvent.click(send());
  await waitFor(() => expect(opens()).toHaveLength(1));
  const first = opens()[0];
  expect(first?.provider).toBe("codex");
  act(() =>
    socket.receive({
      v: 2,
      type: "session.open.refused",
      session_id: first?.session_id,
      request_id: first?.request_id,
      generation: "",
      seq: 0,
      data: { reason: "model_review_required" },
    }),
  );
  fireEvent.click(await screen.findByRole("button", { name: "Reopen chat" }));
  expect(opens()).toHaveLength(2);
  expect(opens()[1]).toMatchObject({ provider: "codex", session_id: first?.session_id });
  await act(async () => socket.synchronize(String(first?.session_id)));
  expect(durable.submissions).toHaveLength(0);
  expect(socket.sent.some((frame) => frame.type === "turn.send")).toBe(false);
  viki.client.close();
});

test("an agent with images sends the draft with its image and no refusal", async () => {
  Object.assign(CHAT_CAPABILITIES.codex, { images: true });
  const { durable } = mount(true);
  fireEvent.click(await screen.findByText("Image draft", { selector: "span" }));
  await screen.findByDisplayValue("Check this");
  expect(screen.queryByText(imageNote)).toBeNull();
  await waitFor(() => expect(send().disabled).toBe(false));
  const submit = durable.submitCommand;
  const submitted = vi.fn();
  durable.submitCommand = (input) => {
    submitted(durable.drafts.get(input.session_id));
    return submit(input);
  };
  fireEvent.click(send());
  await waitFor(() => expect(durable.submissions).toHaveLength(1));
  expect(submitted).toHaveBeenCalledWith(
    expect.objectContaining({
      revision: durable.submissions[0]?.draft_revision,
      attachments: [image],
    }),
  );
});

test("an agent that changes mode live keeps its chip enabled during a reply", async () => {
  Object.assign(CHAT_CAPABILITIES.codex, { modeRestarts: false });
  const { socket } = mount(true);
  fireEvent.click(await screen.findByText("Image draft", { selector: "span" }));
  const frame = { v: 2, session_id: ID, request_id: "", generation: GENERATION };
  act(() => {
    socket.receive({
      ...frame,
      type: "session.synced",
      seq: 0,
      data: { provider: "codex", mode: "ask" },
    });
    socket.receive({ ...frame, type: "turn.started", seq: 1, data: { turn_id: "active" } });
  });
  await screen.findByRole("button", { name: "Steer" });
  const chip = screen.getByRole<HTMLButtonElement>("button", { name: /^Mode: Ask for approval/ });
  expect(chip.disabled).toBe(false);
});

test("the agent menu lists only the supplied agents", () => {
  render(
    <AgentChip
      agent="claude"
      agents={["claude"]}
      draft
      carriesContext={false}
      onChoose={vi.fn()}
    />,
  );
  fireEvent.click(screen.getByRole("button", { name: "Agent: Claude Code" }));
  expect(screen.getAllByRole("menuitemradio")).toHaveLength(1);
  expect(screen.getByRole("menuitemradio", { name: "Claude Code" })).toBeTruthy();
});

test("the shared chat messages keep the Codex wording", () => {
  const words = { agent: "Codex" };
  expect(t("chat.agent.mode_pending")).toBe("VIKI is changing this chat’s permissions.");
  expect(t("chat.agent.model_default")).toBe("CLI default");
  expect(tf("chat.agent.message_skills", { assistant: "VIKI" })).toBe("Talk to VIKI… / for skills");
  expect(tf("chat.agent.send.account_required", words)).toBe(
    "Check Codex and sign in before sending.",
  );
  expect(tf("chat.agent.send.workspace_unavailable", words)).toBe(
    "Codex needs an available chat folder and writable app storage.",
  );
  expect(tf("chat.agent.send.switch_model", words)).toBe(
    "Choose a model from the current Codex model list.",
  );
  expect(tf("chat.agent.send.text_only", words)).toBe(imageNote);
  expect(t("chat.agent.send.remove_media")).toBe("Remove images");
});
