import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { decisionLoopExamples } from "../../clients/decisionLoop/fake";
import {
  CANDIDATES,
  type DecisionCandidate,
  type ItemAction,
  type ItemView,
} from "../../clients/decisionLoop/types";
import type { HandsFreeComposerEvent, HandsFreeState } from "../../voice/handsFree";
import type { UseHandsFree } from "../../voice/useHandsFree";
import { answerDecision, useDecisionChat } from "./decisionChat";
import { LauncherChat, type LauncherChatProps } from "./LauncherChat";
import { WATCH_ITEMS } from "./rows/ReachRows";

afterEach(cleanup);

function mount(overrides: Partial<LauncherChatProps> = {}) {
  const patch = vi.fn(async (_changes: Record<string, unknown>) => ({}));
  const onOpenDecision = vi.fn();
  function Host({ scope, values }: { scope: string; values?: Record<string, unknown> }) {
    const thread = useDecisionChat(scope);
    return (
      <LauncherChat
        key={scope}
        thread={thread}
        view={decisionLoopExamples().launcher}
        values={values ?? {}}
        writable
        checking={false}
        patch={patch}
        onOpenDecision={onOpenDecision}
        {...overrides}
      />
    );
  }
  const result = render(<Host scope="vault" />);
  return { ...result, patch, onOpenDecision, Host };
}

async function ask(text: string) {
  const box = screen.getByRole("textbox", { name: "Message VIKI" });
  fireEvent.change(box, { target: { value: text } });
  await act(async () => void fireEvent.keyDown(box, { key: "Enter" }));
}

const HANDS_FREE_OFF: HandsFreeState = {
  phase: "off",
  noticeOpen: false,
  notice: null,
  turnId: null,
};

/** A minimal `UseHandsFree` fake: its own `vi.fn()` handlers so a test can read whether this
 * chat's voiceControl wiring called them. */
function fakeHandsFree(state: HandsFreeState): UseHandsFree {
  return {
    state,
    bridge: {
      active: state.phase !== "off",
      listening: state.phase === "listening",
      dispatch: vi.fn((_event: HandsFreeComposerEvent) => undefined),
    },
    toggle: vi.fn(),
    confirmNotice: vi.fn(),
    cancelNotice: vi.fn(),
    dismissNotice: vi.fn(),
    interrupt: vi.fn(),
  };
}

test("answers use real evidence, follow-up questions use the same item and the next item", async () => {
  const { patch } = mount();
  expect(screen.queryByRole("button", { name: /New conversation|Open in main window/ })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "What needs me?" }));
  expect(screen.getByText(/10-projects.*tasks.md/).textContent).toContain("Draft a plan");
  await ask("Why?");
  expect(screen.getAllByText(/10-projects.*tasks.md/)).toHaveLength(2);
  await ask("What else?");
  expect(screen.getByText(/A chat is waiting/)).toBeTruthy();
  expect(patch).not.toHaveBeenCalled();
});

test("writes only a reviewed Decision setting and announces a failed save before retry", async () => {
  const { patch } = mount();
  patch.mockRejectedValueOnce(new Error());
  await ask("Watch pull requests");
  expect(
    screen.getByText(/uses the GitHub CLI to read pull requests and check results/),
  ).toBeTruthy();
  expect(patch).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Apply change" }));
  expect(await screen.findByRole("alert")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Apply change" }));
  expect(await screen.findByText("Saved")).toBeTruthy();
  expect(patch).toHaveBeenCalledTimes(2);
  expect(patch).toHaveBeenCalledWith({ "decision.watch.pulls": true });
  expect(screen.queryByRole("button", { name: "Apply change" })).toBeNull();
});

test("asks about one topic, remembers it for a follow-up and offers the real check intervals", async () => {
  const { patch } = mount();
  await ask("Are you watching pull requests?");
  expect(screen.queryByRole("button", { name: "Apply change" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Turn it on" }));
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message VIKI" }));
  expect(
    screen.getByText(/uses the GitHub CLI to read pull requests and check results/),
  ).toBeTruthy();
  expect(patch).not.toHaveBeenCalled();
  await ask("How often do you check?");
  fireEvent.click(screen.getByRole("button", { name: "Check every 15 minutes" }));
  expect(screen.getByText(/all watched topics every 15 minutes/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Apply change" }));
  expect(await screen.findByText("Saved")).toBeTruthy();
  expect(patch).toHaveBeenCalledExactlyOnceWith({ "decision.cadence": "15m" });
  expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "Message VIKI" }));
});

test("specific requests respect negation and do not treat a topic preference as a global change", () => {
  const { launcher } = decisionLoopExamples();
  const key = "decision.watch.pulls";
  expect(answerDecision("Please be more proactive about PRs", launcher, {}).proposal).toMatchObject(
    { key, value: true },
  );
  expect(
    answerDecision("Let me know when tasks are due", launcher, { "decision.watch.tasks": false })
      .proposal,
  ).toMatchObject({ key: "decision.watch.tasks", value: true });
  expect(
    answerDecision("Don't notify me about PRs", launcher, { [key]: true }).proposal,
  ).toMatchObject({ key, value: false });
  expect(answerDecision("Don't notify me about PRs", launcher, {}).proposal).toBeUndefined();
  expect(answerDecision("Don't turn off PRs", launcher, { [key]: true }).proposal).toBeUndefined();
  expect(answerDecision("Don't watch my inbox", launcher, {}).text).toContain(
    "Off also stops inbox suggestions",
  );
  for (const off of ["Turn off Decisions", "Stop watching my decisions", "Ignore decision notes"])
    expect(answerDecision(off, launcher, {}).proposal, off).toMatchObject({
      key: "decision.watch.decisions",
      value: false,
    });
  expect(
    answerDecision("Watch decisions", launcher, { "decision.watch.decisions": false }).proposal,
  ).toMatchObject({ key: "decision.watch.decisions", value: true });
  for (const page of ["What is on the Decision page?", "Turn off Decision", "Open Decision"])
    expect(answerDecision(page, launcher, {}), page).not.toMatchObject({
      watchKey: "decision.watch.decisions",
    });
  for (const question of [
    "Check inbox every 5 minutes",
    "Fewer nudges about tasks",
    "How many nudges per day?",
    "Don't stop nudges",
    "Watch PRs only",
  ]) {
    expect(answerDecision(question, launcher, {}).proposal).toBeUndefined();
  }
});

test.each([
  ["No nudges", 0],
  ["No more nudges", 0],
  ["No more than 1 nudge per hour", 1],
  ["Don't nudge me more than once an hour", 1],
])("%s asks for %i an hour and says what the limit covers", (question, value) => {
  const { launcher } = decisionLoopExamples();
  const answer = answerDecision(question, launcher, {});
  expect(answer.proposal).toMatchObject({ key: "decision.nudges_per_hour", value });
  expect(answer.text).toContain("The most nudges and alerts in any hour");
});

test.each(["off", "paused"] as const)(
  "a question about how often says that Proactive VIKI is %s",
  (state) => {
    const { launcher } = decisionLoopExamples();
    const question = "How often do you check?";
    expect(answerDecision(question, launcher, {}).text).not.toContain("Proactive VIKI is");
    expect(answerDecision(question, { ...launcher, state }, {}).text).toContain(
      `Proactive VIKI is ${state}.`,
    );
  },
);

test("turning off alerts answers about alerts, not watched topics", () => {
  const { launcher } = decisionLoopExamples();
  const answer = answerDecision("Turn off alerts", launcher, { "decision.alerts": true });
  expect(answer.link).toBe("reach");
  expect(answer.text).toContain("Alerts are on.");
});

/** The labels of the topics under which a question finds `item` as the one open card. */
function foundUnder(item: ItemView): string[] {
  const { launcher } = decisionLoopExamples();
  return WATCH_ITEMS.map((watch) => watch.label).filter(
    (label) =>
      answerDecision(`Anything about ${label}?`, { ...launcher, items: [item] }, {}).itemKey ===
      item.item_key,
  );
}

function openItem(candidate: DecisionCandidate, actions: ItemAction[] = []): ItemView {
  const [example] = decisionLoopExamples().launcher.items;
  if (!example) throw new Error("the example launcher lacks items");
  return { ...example, candidate, actions };
}

test.each(CANDIDATES)("a question about its topic finds an open %s card", (candidate) => {
  expect(foundUnder(openItem(candidate))).toHaveLength(1);
});

test.each<[DecisionCandidate, Partial<ItemAction> & Pick<ItemAction, "type">, string]>([
  ["act_chat_stalled", { type: "open_chat", session_id: "chat-1" }, "Chats and runs"],
  ["act_my_step_back", { type: "draft_chat", session_id: "chat-1" }, "Chats and runs"],
  ["act_my_card_question", { type: "open_note", ref: "kanban/plan.md" }, "Kanban"],
  ["act_my_task_overdue", { type: "open_note", ref: "projects/garden.md" }, "Tasks due"],
  ["act_my_checks_failed", { type: "open_code", workspace_id: "folder-1" }, "Pull requests"],
])("a question finds an open %s card by what its button opens", (candidate, action, label) => {
  const item = openItem(candidate, [{ label: "Open", primary: true, ...action }]);
  expect(foundUnder(item)).toEqual([label]);
});

test("follow-ups don't borrow context from a later episode with the same item key", () => {
  const { launcher } = decisionLoopExamples();
  const answer = answerDecision("What's due?", launcher, {});
  const items = launcher.items.map((item) => ({
    ...item,
    episode_id: crypto.randomUUID(),
    what: "A chat mentioned tasks",
  }));
  expect(answerDecision("Why?", { ...launcher, items }, {}, answer).text).toContain("closed");
  const chats = items.filter((item) => item.candidate === "approvals");
  expect(answerDecision("What's due?", { ...launcher, items: chats }, {}).itemKey).toBeUndefined();
});

test("the launcher composer does not advertise the main window's attachment and slash menus", () => {
  const { container } = mount();
  expect(container.querySelector("textarea")?.placeholder).toBe(
    "Ask about suggestions or change a setting",
  );
  expect(container.querySelector(".composer-icon")).toBeNull();
});

test.each([true, false])(
  "settings questions work without a fresh view, checking=%s",
  async (checking) => {
    const { patch } = mount({ checking, view: checking ? decisionLoopExamples().launcher : null });
    expect(screen.queryByText("Send unavailable")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "What do you watch?" }));
    expect(screen.getByText(/Topics turned on/)).toBeTruthy();
    expect(screen.queryByText(/Proactive VIKI is/)).toBeNull();
    await ask("Fewer nudges");
    expect(screen.getByText(/from 2 to 1/)).toBeTruthy();
    expect(patch).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Apply change" }));
    expect(await screen.findByText("Saved")).toBeTruthy();
    expect(patch).toHaveBeenCalledExactlyOnceWith({ "decision.nudges_per_hour": 1 });
  },
);

test("a re-check neither answers from stale items nor guesses weekly feedback", async () => {
  mount({ checking: true });
  const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message VIKI" });
  for (const question of ["What needs me?", "Any weekly feedback?"]) {
    await ask(question);
    expect(box.value).toBe(question);
    expect(screen.getByRole("alert").textContent).toContain("Still checking suggestions");
    expect(screen.queryByText(/tasks.md|No weekly check|waiting for review/)).toBeNull();
  }
  await ask("How often do you check?");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(box.value).toBe("");
  expect(screen.getByText(/VIKI checks all watched topics/)).toBeTruthy();
});

test("unreadable settings cannot supply made-up defaults or a proposal", async () => {
  const props: Partial<LauncherChatProps> = { values: null };
  const { patch, Host, rerender } = mount(props);
  await ask("Fewer nudges");
  expect(screen.getByRole("alert").textContent).toContain("settings are unavailable");
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message VIKI" }).value).toBe(
    "Fewer nudges",
  );
  expect(screen.queryByRole("button", { name: "Apply change" })).toBeNull();
  expect(patch).not.toHaveBeenCalled();
  props.values = { "decision.nudges_per_hour": 1 };
  rerender(<Host scope="vault" />);
  expect(screen.queryByRole("alert")).toBeNull();
  await ask("Fewer nudges");
  expect(screen.getByText(/from 1 to 0/)).toBeTruthy();
});

test("trying to ask during Apply keeps the draft and clears the notice when saving finishes", async () => {
  const { patch } = mount();
  let finish = () => {};
  patch.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = () => resolve({});
      }),
  );
  await ask("Fewer nudges");
  fireEvent.click(screen.getByRole("button", { name: "Apply change" }));
  await ask("What needs me?");
  expect(screen.getByRole("alert").textContent).toContain("Still saving");
  await act(async () => finish());
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message VIKI" }).value).toBe(
    "What needs me?",
  );
});

test("an unavailable snapshot keeps the question editable until suggestions load", async () => {
  const props: Partial<LauncherChatProps> = { view: null };
  const { Host, rerender, patch } = mount(props);
  await ask("What needs me?");
  const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message VIKI" });
  expect(box.value).toBe("What needs me?");
  expect(screen.getByText("Retry loading suggestions before sending your question.")).toBeTruthy();
  expect(screen.getByRole<HTMLButtonElement>("button", { name: "What needs me?" }).disabled).toBe(
    true,
  );
  props.view = decisionLoopExamples().launcher;
  rerender(<Host scope="vault" />);
  expect(screen.queryByRole("alert")).toBeNull();
  expect(box.value).toBe("What needs me?");
  await act(async () => void fireEvent.keyDown(box, { key: "Enter" }));
  expect(screen.getByText(/10-projects.*tasks.md/).textContent).toContain("Draft a plan");
  expect(box.value).toBe("");
  expect(patch).not.toHaveBeenCalled();
});

test("switching vaults discards unsent questions even on a return to the first vault", () => {
  const { Host, rerender } = mount();
  const editor = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message VIKI" });
  fireEvent.change(editor(), { target: { value: "Question for vault one" } });
  rerender(<Host scope="other" />);
  expect(editor().value).toBe("");
  rerender(<Host scope="vault" />);
  expect(editor().value).toBe("");
});

test("a changed preference makes a pending request stale and switching vaults drops the whole exchange", async () => {
  const { patch, Host, rerender } = mount();
  await ask("Fewer nudges");
  expect(screen.getByText(/from 2 to 1/)).toBeTruthy();
  rerender(<Host scope="vault" values={{ "decision.nudges_per_hour": 0 }} />);
  expect(screen.getByText(/Settings changed/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Apply change" }));
  expect(patch).not.toHaveBeenCalled();
  rerender(<Host scope="other" />);
  expect(screen.queryByText(/from 2 to 1/)).toBeNull();
  expect(screen.queryByRole("button", { name: "Apply change" })).toBeNull();
});

test("read-only settings and unknown questions cannot change anything", async () => {
  const { patch } = mount({ writable: false });
  await ask("Stop watching inbox");
  expect(screen.getByText("Settings are read-only.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Apply change" }));
  await ask("Delete every file");
  expect(screen.queryByRole("button", { name: "Apply change" })).toBeNull();
  expect(screen.getByText(/I can explain suggestions/)).toBeTruthy();
  expect(patch).not.toHaveBeenCalled();
});

test("off, paused, empty, topic-specific and ambiguous requests use the active snapshot", () => {
  const { launcher } = decisionLoopExamples();
  expect(answerDecision("What needs me?", { ...launcher, state: "off" }, {}).link).toBe(
    "proactive",
  );
  expect(
    answerDecision("What needs me?", { ...launcher, state: "paused", items: [] }, {}).text,
  ).toContain("paused");
  expect(answerDecision("What's due?", launcher, {}).itemKey).toBe(launcher.items[0]?.item_key);
  expect(answerDecision("Watch approvals and inbox", launcher, {}).proposal).toBeUndefined();
  expect(answerDecision("What do you watch?", launcher, {}).text).not.toContain(
    "Topics turned on · Pull requests",
  );
});

// The composer's voice controls, wired only when the caller gives a handsFree loop.
test("without handsFree, the composer shows no Hands-free button", () => {
  const { container } = mount();
  expect(container.querySelector(".hands-free-voice")).toBeNull();
  expect(screen.queryByRole("button", { name: "Hands-free" })).toBeNull();
});

test("with handsFree and voiceShortcut, the composer's Hands-free button carries the shortcut and its tip", () => {
  mount({
    handsFree: fakeHandsFree(HANDS_FREE_OFF),
    voiceShortcut: { aria: "Alt+T", label: "Alt+T" },
  });
  const button = screen.getByRole("button", { name: "Hands-free" });
  expect(button.getAttribute("aria-keyshortcuts")).toBe("Alt+T");
  expect(screen.getByRole("tooltip").textContent).toBe("Start voice conversation (Alt+T)");
});

test("clicking the composed Hands-free button calls handsFree's own toggle", () => {
  const handsFree = fakeHandsFree(HANDS_FREE_OFF);
  mount({ handsFree });
  fireEvent.click(screen.getByRole("button", { name: "Hands-free" }));
  expect(handsFree.toggle).toHaveBeenCalledTimes(1);
});

test("with handsFree listening, the strip between the messages box and the composer shows Listening and End", () => {
  const { container } = mount({
    handsFree: fakeHandsFree({ ...HANDS_FREE_OFF, phase: "listening" }),
  });
  const strip = container.querySelector(".hands-free-strip");
  expect(strip?.textContent).toContain("Listening");
  expect(strip?.querySelector(".hands-free-end")).toBeTruthy();
});

test("with handsFree's first-use notice open, the chat offers Start hands-free", () => {
  mount({ handsFree: fakeHandsFree({ ...HANDS_FREE_OFF, noticeOpen: true }) });
  expect(screen.getByRole("button", { name: "Start hands-free" })).toBeTruthy();
});
