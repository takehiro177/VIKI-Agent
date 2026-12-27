import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "vitest";
import { App } from "../../App";
import { fakeRest, fakeViki, GENERATION, sessionRow } from "../../accept/m3b/fakes";
import type { HandoversApi } from "../../clients/conversations/handoversApi";
import { createFakeDecisionLoopApi } from "../../clients/decisionLoop/fake";
import { fakeDurable } from "../../testDurable";

afterEach(() => {
  cleanup();
  sessionStorage.clear();
});

const AT = "2026-10-30T00:00:00.000Z";
const QUESTION = "May I hand this work to the other agent?";
const api: HandoversApi = {
  list: async () => ({ entries: [], askedBy: null }),
  stop: async () => {
    throw new Error("not asked for here");
  },
  give: async () => {},
};

// Claude Code reads the message once the call has ended. Codex takes it at once, and the call goes on.
test.each(["claude", "codex"] as const)(
  "%s: a message written while the start is asked leaves one question and one card",
  async (provider) => {
    const { viki, socket } = fakeViki();
    const { container } = render(
      <App
        viki={viki}
        durable={fakeDurable()}
        rest={fakeRest({ sessions: [{ ...sessionRow({ session_id: "s1" }), provider }] })}
        handoversApi={api}
        decisionApi={createFakeDecisionLoopApi()}
      />,
    );
    act(() => socket.open());
    const row = await waitFor(() => {
      const found = container.querySelector<HTMLElement>('[data-session-id="s1"]');
      if (!found) throw new Error("no row");
      return found;
    });
    await act(async () => {
      fireEvent.click(row);
    });
    let seq = 0;
    const say = (type: string, data: unknown) =>
      act(() => {
        seq += 1;
        socket.receive({
          v: 2,
          generation: GENERATION,
          request_id: "",
          type,
          session_id: "s1",
          seq,
          data,
          native_request: { runtime_id: "r", request_id: "q", turn_id: "t" },
        });
      });
    const card = () => container.querySelector(".handover")?.getAttribute("data-state");

    say("user.message", { text: "Have the other agent write the tests", command: "", at: AT });
    say("turn.started", { turn_id: "t" });
    say("tool.started", {
      block_id: "call-1",
      tool: "mcp__viki__hand_over",
      row: { head: "viki·hand_over", rest: "", tail: "" },
      parent_id: "",
      handover: {
        tool: "hand_over",
        agent: provider === "claude" ? "codex" : "claude",
        title: "Write tests",
        model: "",
        follow_up_to: "",
      },
    });
    say("permission.requested", {
      tool_use_id: "call-1",
      kind: "tool",
      tool: "Hand over",
      summary: "Write tests",
      question: QUESTION,
      agent: "",
      reason: "",
      plan: "",
    });
    say("steer.pending", { steer_id: "s", text: "Also the docs", command: "", images: 0, at: AT });
    if (provider === "codex") {
      say("steer.ended", { steer_id: "s", outcome: "started" });
      say("user.message", { text: "Also the docs", command: "", at: AT });
    }
    expect(screen.getAllByText(QUESTION)).toHaveLength(1);
    expect(card()).toBe("needs");
    // That card is the question's only place in the chat, so the Decision page leads to it.
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Decide" })));
    await act(async () => void fireEvent.click(screen.getByRole("button", { name: "Open chat" })));
    expect(document.activeElement).toBe(container.querySelector(".handover .card-target"));
    say("request.answered", { tool_use_id: "call-1" });
    expect(card()).toBe("starting");
  },
);
