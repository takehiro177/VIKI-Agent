import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { HandoversStore } from "../../state/handovers";
import { AppStore } from "../../state/store";
import { emptyView, type MessageBlock, type SessionView, type Turn } from "../../state/view";
import { Conversation } from "./Conversation";
import { HandoverContext } from "./Handovers";

afterEach(cleanup);

const OWN = "aaaaaaaa-0000-4000-8000-000000000001";
const OTHER = "bbbbbbbb-0000-4000-8000-000000000002";

const sent = (over: Partial<MessageBlock> = {}): MessageBlock => ({
  kind: "message",
  id: "t1",
  title: "Release 0.3",
  childId: OTHER,
  status: "sent",
  joined: false,
  refusal: "",
  ...over,
});
const asking = sent({ status: "asking", childId: "" });
const refused = (refusal: string) => sent({ status: "refused", childId: "", refusal });

const turn = (over: Partial<Turn> = {}): Turn => ({
  id: "turn-1",
  user: { text: "go", at: "2026-01-01T00:00:00Z", command: "" },
  blocks: [],
  status: "success",
  usage: null,
  durationMs: 0,
  history: false,
  ...over,
});
const view = (turns: Turn[], over: Partial<SessionView> = {}): SessionView => ({
  ...emptyView(OWN),
  turns,
  ...over,
});

function mount(shown: SessionView) {
  const observe = vi.fn(() => () => {});
  const open = vi.fn();
  const services = {
    store: new AppStore(),
    observe,
    records: {} as HandoversStore,
    request: () => null,
    open,
    openUrl: () => {},
  };
  render(
    <HandoverContext.Provider value={{ parentId: OWN, services }}>
      <Conversation view={shown} nowMs={0} onOpenUrl={() => {}} />
    </HandoverContext.Provider>,
  );
  return { observe, open };
}

test.each([
  [asking, "running", "waits for you"],
  [asking, "cancelled", "the reply ended before an answer came"],
  [sent(), "running", "sent"],
  [sent({ joined: true }), "success", "joined its reply"],
  [refused("declined"), "success", "not sent. You said no"],
  [refused("unknown"), "success", "may not have arrived. Look in that chat"],
  [refused(""), "success", "not sent"],
  [refused("constructor"), "success", "not sent"],
] as const)("the line says how the message stands (%#)", (block, status, words) => {
  mount(view([turn({ blocks: [block], status })]));
  expect(screen.getByText(`Message to “Release 0.3” · ${words}`)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Open: Release 0.3" }) !== null).toBe(
    block.status === "sent",
  );
});

test("Open shows that chat, which the window holds from then on", () => {
  const { open, observe } = mount(view([turn({ blocks: [sent()] })]));
  expect(observe).toHaveBeenCalledWith(OTHER);
  fireEvent.click(screen.getByRole("button", { name: "Open: Release 0.3" }));
  expect(open).toHaveBeenCalledWith(OWN, OTHER);
});

test("a line from history opens nothing by itself", () => {
  const { observe } = mount(view([turn({ blocks: [sent()], history: true })]));
  expect(observe).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Open: Release 0.3" })).toBeTruthy();
});

test("without the window's services the line has no button", () => {
  render(<Conversation view={view([turn({ blocks: [sent()] })])} nowMs={0} onOpenUrl={() => {}} />);
  expect(screen.getByText("Message to “Release 0.3” · sent")).toBeTruthy();
  expect(screen.queryByRole("button", { name: /^Open/ })).toBeNull();
});

const FROM = { agent: "claude", title: "T3 plan" } as const;
const arrived = { text: "Rebase on main.", at: "", command: "", sentFrom: FROM };

test("in the other chat the message never looks like the user's own", () => {
  const { container } = render(
    <Conversation
      view={view([turn({ user: arrived, status: "error" })])}
      nowMs={0}
      onOpenUrl={() => {}}
      onReusePrompt={() => {}}
      onQuoteTurn={() => {}}
      onRetryTurn={() => {}}
    />,
  );
  expect(screen.getByText("From Claude Code in “T3 plan”")).toBeTruthy();
  expect(container.querySelector(".turn-user")).toBeNull();
  expect(container.querySelector(".turn-from-text")?.textContent).toBe("Rebase on main.");
  expect(screen.queryByRole("button", { name: /Retry/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "More actions" }));
  expect(screen.getByRole("menuitem", { name: "Quote into draft" })).toBeTruthy();
  expect(screen.queryByRole("menuitem", { name: "Edit in a new chat" })).toBeNull();
});

test("a chat without a title is only named by its agent", () => {
  mount(view([turn({ user: { ...arrived, sentFrom: { agent: "codex", title: "" } } })]));
  expect(screen.getByText("From Codex")).toBeTruthy();
});

test("while it waits to join a reply it says who wrote it too", () => {
  const steer = { steer_id: "s1", text: "Rebase", command: "", images: 0, at: "", sent_from: FROM };
  mount(view([turn({ status: "running" })], { steers: [steer] }));
  expect(screen.getByText("From Claude Code in “T3 plan”")).toBeTruthy();
});
