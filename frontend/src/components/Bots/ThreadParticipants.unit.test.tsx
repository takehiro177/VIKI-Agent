import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { MAX_THREAD_MEMBERS, type TeamThread, type ThreadMember } from "../../state/botThreads";
import type { LiveNowState } from "../../state/liveNow";
import { ThreadParticipants, type ThreadParticipantsProps } from "./ThreadParticipants";

afterEach(cleanup);

function member(key: string, over: Partial<ThreadMember> = {}): ThreadMember {
  return {
    key,
    name: key.toUpperCase(),
    profileId: `p-${key}`,
    identity: null,
    bot: null,
    seat: null,
    enabled: true,
    sessionId: `s-${key}`,
    ...over,
  };
}

function threadOf(members: ThreadMember[]): TeamThread {
  return {
    id: "t1",
    workspaceId: "w1",
    title: "Ship it",
    members,
    messages: [],
    phase: "idle",
    note: null,
    activeMember: null,
    draft: "",
  };
}

function setup(over: Partial<ThreadParticipantsProps> = {}) {
  const alpha = member("alpha");
  const beta = member("beta", { enabled: false, sessionId: null });
  const props: ThreadParticipantsProps = {
    thread: threadOf([alpha, beta]),
    options: [alpha, beta],
    canStart: true,
    stateOf: () => "ready",
    onToggle: vi.fn(),
    onOpenChat: vi.fn(),
    ...over,
  };
  render(<ThreadParticipants {...props} />);
  return props;
}

const rowOf = (name: string) => screen.getByRole("listitem", { name });

/** The text a control points to with `aria-describedby`, which must be real text in its row. */
function describedBy(control: HTMLElement): string | undefined {
  const node = document.getElementById(control.getAttribute("aria-describedby") ?? "");
  expect(node && control.closest("li")?.contains(node)).toBe(true);
  return node?.textContent ?? undefined;
}

test("Open <Bot> chat opens the member's session", () => {
  const props = setup();
  fireEvent.click(within(rowOf("ALPHA")).getByRole("button", { name: "Open ALPHA chat" }));
  expect(props.onOpenChat).toHaveBeenCalledWith("s-alpha");
});

test("the heading is Participants and each Bot has a row in the given order", () => {
  setup();
  expect(screen.getByText("Participants")).toBeTruthy();
  expect(screen.getAllByRole("listitem").map((row) => row.getAttribute("aria-label"))).toEqual([
    "ALPHA",
    "BETA",
  ]);
});

test("the checkbox calls toggle with the thread's id and the member", () => {
  const props = setup();
  const box = within(rowOf("BETA")).getByRole("checkbox") as HTMLInputElement;
  expect(box.checked).toBe(false);
  fireEvent.click(box);
  expect(props.onToggle).toHaveBeenCalledWith("t1", props.options[1]);
  expect((within(rowOf("ALPHA")).getByRole("checkbox") as HTMLInputElement).checked).toBe(true);
});

test("a checkbox is disabled, and says why, when no vault can start a thread", () => {
  setup({ canStart: false });
  const box = within(rowOf("ALPHA")).getByRole("checkbox") as HTMLInputElement;
  expect(box.disabled).toBe(true);
  expect(describedBy(box)).toBe("Open a persistent vault to start a Bot thread.");
  expect(box.hasAttribute("title")).toBe(false);
  expect(
    within(rowOf("ALPHA")).getByText("Open a persistent vault to start a Bot thread."),
  ).toBeTruthy();
});

test("a Bot that is off cannot join a full thread, and a member can still leave it", () => {
  const full = Array.from({ length: MAX_THREAD_MEMBERS }, (_, i) => member(`m${i}`));
  const extra = member("extra", { enabled: false, sessionId: null });
  setup({ thread: threadOf(full), options: [...full, extra] });
  const off = within(rowOf("EXTRA")).getByRole("checkbox") as HTMLInputElement;
  expect(off.disabled).toBe(true);
  expect(describedBy(off)).toBe("A thread holds up to 64 Bots. Turn one off to add another.");
  const first = within(rowOf("M0")).getByRole("checkbox") as HTMLInputElement;
  expect(first.disabled).toBe(false);
  expect(first.hasAttribute("aria-describedby")).toBe(false);
});

test("a member without a session has a disabled Open Bot chat", () => {
  const props = setup();
  const button = within(rowOf("BETA")).getByRole("button", {
    name: "Open BETA chat",
  }) as HTMLButtonElement;
  expect(button.disabled).toBe(true);
  fireEvent.click(button);
  expect(props.onOpenChat).not.toHaveBeenCalled();
});

test("a Bot with no state draws no mark", () => {
  setup({ stateOf: (m) => (m.key === "alpha" ? "working" : null) });
  expect(rowOf("ALPHA").querySelector(".state-mark")).not.toBeNull();
  expect(rowOf("BETA").querySelector(".state-mark")).toBeNull();
});

test("the row's state mark follows the state given", () => {
  setup({ stateOf: (m) => (m.key === "alpha" ? "working" : "needs") });
  const mark = (name: string) =>
    rowOf(name).querySelector(".state-mark")?.getAttribute("data-state");
  expect([mark("ALPHA"), mark("BETA")] satisfies (string | null | undefined)[]).toEqual([
    "working" satisfies LiveNowState,
    "needs" satisfies LiveNowState,
  ]);
});
