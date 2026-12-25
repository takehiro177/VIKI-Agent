import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki, sessionRow } from "../../accept/m3b/fakes";
import { createFakeDecisionLoopApi, decisionLoopExamples } from "../../clients/decisionLoop/fake";
import type { ProfileApi } from "../../clients/profiles/profileApi";
import { setUnsavedWork } from "../../state/unsavedWork";
import { fakeDurable } from "../../testDurable";
import { fakeShellApi, settingsFixture } from "../../testShell";
import { emptyRootsApi } from "../projects/testProjects";

beforeEach(() => {
  sessionStorage.clear();
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  setUnsavedWork("profile", false);
  vi.restoreAllMocks();
});

const pending = () => new Promise<never>(() => {});
const profiles: ProfileApi = {
  list: async () => [],
  get: pending,
  create: pending,
  revise: pending,
  archive: pending,
  duplicate: pending,
  compare: pending,
};

async function settled() {
  await act(async () => {
    for (let index = 0; index < 12; index++) await Promise.resolve();
  });
}

test.each(["saved", "unreadable", "forked", "kept on another page"])(
  "Draft a handoff adds to the chat's own unsent text when the draft is %s",
  async (state) => {
    const api = createFakeDecisionLoopApi();
    const item = decisionLoopExamples().launcher.items.find(
      (found) => found.candidate === "context_handoff",
    );
    const draft = item?.actions.find((action) => action.type === "draft_chat");
    if (!item || !draft?.session_id || !draft.text) throw new Error("no handoff example");
    const durable = fakeDurable();
    durable.drafts.set(draft.session_id, {
      key: draft.session_id,
      revision: 1,
      text: "my half-written message",
      saved_at: "2026-09-14T00:00:00.000Z",
    });
    const read = durable.getDraft;
    durable.getDraft = async (key) => {
      if (state === "unreadable" && key === draft.session_id) throw new Error("offline");
      return read(key);
    };
    const { viki, socket } = fakeViki();
    const settings = settingsFixture({ "onboarding.completed": true });
    render(
      <App
        viki={viki}
        rest={fakeRest({
          sessions: [sessionRow({ session_id: draft.session_id, title: "Garden plan" })],
        })}
        durable={durable}
        shell={fakeShellApi({ settings })}
        profileApi={profiles}
        decisionApi={api}
      />,
    );
    act(() => socket.open());
    await settled();
    if (state === "forked") {
      const row = `[data-session-id="${draft.session_id}"]`;
      await act(async () => void fireEvent.click(document.querySelector(row) as HTMLElement));
      fireEvent.click(document.querySelector(`${row} .sess-menu`) as HTMLElement);
      fireEvent.click(await screen.findByRole("menuitem", { name: "Fork" }));
      fireEvent.change(screen.getByRole("textbox", { name: "Message" }), {
        target: { value: "unsent fork" },
      });
    }
    if (state === "kept on another page") {
      await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Decision" })));
      setUnsavedWork("profile", true);
      vi.spyOn(window, "confirm").mockReturnValue(false);
    }
    const button = document.querySelector<HTMLButtonElement>("button.dloop-launcher");
    if (!button) throw new Error("no launcher");
    button.focus();
    await act(async () => void fireEvent.click(button));
    await settled();
    const panel = within(screen.getByRole("dialog", { name: "VIKI" }));
    const card = panel.getByText(item.what).closest("article");
    if (!(card instanceof HTMLElement)) throw new Error("no card");
    await act(
      async () =>
        void fireEvent.click(within(card).getByRole("button", { name: "Draft a handoff" })),
    );
    await settled();
    await settled();
    if (state === "kept on another page") {
      expect(window.confirm).toHaveBeenCalledTimes(1);
      expect(api.requests).not.toContainEqual({
        method: "observe",
        args: ["acted", [item.item_key]],
      });
      expect(durable.drafts.get(draft.session_id)?.text).toBe("my half-written message");
      expect(screen.getByRole("dialog", { name: "VIKI" })).toBeTruthy();
      return;
    }
    const box = screen.getByRole("textbox", { name: "Message" }) as HTMLTextAreaElement;
    const acted = { method: "observe", args: ["acted", [item.item_key]] };
    if (state === "unreadable") {
      expect(api.requests).not.toContainEqual(acted);
      expect(screen.getByRole("dialog", { name: "VIKI" }).textContent).toContain(
        "message box is busy",
      );
      return;
    }
    expect(api.requests).toContainEqual(acted);
    expect(screen.queryByRole("dialog", { name: "VIKI" })).toBeNull();
    expect(box.value).toBe(`my half-written message\n\n${draft.text}\n\n`);
    expect(document.activeElement).toBe(box);
    expect(document.querySelector(".draft-status")?.textContent ?? "").not.toContain(
      "another window",
    );
  },
);

test.each(["ready", "unavailable"])(
  "a suggested skill is marked acted only after insertion when the draft is %s",
  async (state) => {
    const { launcher } = decisionLoopExamples();
    const item = launcher.items.find((entry) => entry.candidate === "skill_suggest");
    const draft = item?.actions.find((entry) => entry.type === "draft_chat");
    if (!item || !draft?.session_id || !draft.text) throw new Error("missing skill example");
    const id = draft.session_id;
    const api = createFakeDecisionLoopApi({ launcher: { ...launcher, items: [item] } });
    const durable = fakeDurable();
    durable.drafts.set(id, { key: id, revision: 1, text: "my draft", saved_at: null });
    const read = durable.getDraft;
    durable.getDraft = async (key) => {
      if (state === "unavailable" && key === id) throw new Error("offline");
      return read(key);
    };
    const { viki, socket } = fakeViki();
    render(
      <App
        viki={viki}
        rest={fakeRest({ sessions: [sessionRow({ session_id: id, title: "Skill chat" })] })}
        durable={durable}
        shell={fakeShellApi({ settings: settingsFixture({ "onboarding.completed": true }) })}
        rootsApi={emptyRootsApi()}
        decisionApi={api}
      />,
    );
    act(() => socket.open());
    fireEvent.click(await screen.findByText("Skill chat", { selector: "span" }));
    await settled();
    const box = screen.getByLabelText<HTMLTextAreaElement>("Message");
    const launch = document.querySelector("button.dloop-launcher");
    if (!launch) throw new Error("missing launcher");
    fireEvent.click(launch);
    fireEvent.click(await screen.findByRole("button", { name: draft.label }));
    await settled();
    const acted = { method: "observe", args: ["acted", [item.item_key]] };
    if (state === "unavailable") {
      expect(api.requests).not.toContainEqual(acted);
      expect(screen.getByText(/Could not verify this skill/)).toBeTruthy();
      expect(box.value).toBe("");
    } else {
      expect(api.requests).toContainEqual(acted);
      expect(box.value).toBe(`my draft\n\n${draft.text}\n\n`);
    }
    expect(durable.submissions).toEqual([]);
  },
);
