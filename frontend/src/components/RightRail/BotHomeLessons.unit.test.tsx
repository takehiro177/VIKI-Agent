/** BotHomeLessons: the lessons waiting for the owner in a Bot's Home. Apply and Reject go through
 * the Learning client's `decide` for additions only; every other row sends the owner to Learning. */
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import {
  type BotLearningApi,
  BotLearningApiError,
  type LearningOverview,
  type LearningProposal,
  type ProposalState,
} from "../../clients/messaging/botLearningApi";
import { BotHomeLessons, type BotHomeLessonsProps, LESSONS_FOLD } from "./BotHomeLessons";

afterEach(cleanup);

const NOW = Date.parse("2026-12-07T12:00:00Z");
const HOUR = 3_600_000;

function proposal(
  id: string,
  over: Partial<LearningProposal> & { ageH?: number } = {},
): LearningProposal {
  const { ageH = 1, ...rest } = over;
  return {
    proposal_id: id,
    op: "lesson_add",
    state: "open",
    claim: `Claim ${id}`,
    target_claim: "",
    why: "",
    evidence: [{ session_id: `s-${id}`, quote: `Quote ${id}` }],
    result_id: null,
    created_at: new Date(NOW - ageH * HOUR).toISOString(),
    decided_at: null,
    ...rest,
  };
}

function overview(proposals: LearningProposal[]): LearningOverview {
  return {
    bot_id: "bot-1",
    running: null,
    records_readable: true,
    runs: [],
    proposals,
    records: [],
    tainted_sessions: [],
    episodes: { unreflected: 0, last_finished_at: null },
    legacy_files: 0,
  };
}

function fakeApi(proposals: LearningProposal[]) {
  return {
    openAll: vi.fn<BotLearningApi["openAll"]>(),
    overview: vi.fn(async (_botId: string, _signal?: AbortSignal) => overview(proposals)),
    decide: vi.fn(async (): Promise<ProposalState> => "applied"),
    start: vi.fn(),
    importLegacy: vi.fn(),
    untaint: vi.fn(),
  } satisfies BotLearningApi;
}

async function flush() {
  await act(async () => {
    for (let i = 0; i < 8; i += 1) await Promise.resolve();
  });
}

function props(api: BotLearningApi, over: Partial<BotHomeLessonsProps> = {}): BotHomeLessonsProps {
  return {
    botId: "bot-1",
    api,
    canAnswer: true,
    allowProfile: true,
    shown: true,
    cue: "c1",
    nowMs: NOW,
    sourceOf: (sessionId) => (sessionId === "s-a" ? "Draft the 1.4 release notes" : null),
    open: true,
    onFold: vi.fn(),
    onOpenLearning: vi.fn(),
    ...over,
  };
}

async function setup(proposals: LearningProposal[], over: Partial<BotHomeLessonsProps> = {}) {
  const api = fakeApi(proposals);
  const p = props(api, over);
  const view = render(<BotHomeLessons {...p} />);
  await flush();
  return { api, p, view };
}

test("nothing is drawn while loading, and nothing with no open proposal", async () => {
  const api = fakeApi([]);
  api.overview.mockImplementation(() => new Promise<LearningOverview>(() => {}));
  const { container } = render(<BotHomeLessons {...props(api)} />);
  await flush();
  expect(container.innerHTML).toBe("");
  cleanup();
  const done = await setup([
    proposal("a", { state: "applied" }),
    proposal("b", { state: "stale" }),
  ]);
  expect(done.view.container.innerHTML).toBe("");
});

test("rows run newest first under a head with the count, five then Show N more", async () => {
  const many = ["a", "b", "c", "d", "e", "f", "g", "h"].map((id, i) =>
    proposal(id, { ageH: 10 - i }),
  );
  const { view } = await setup([...many.slice(7), ...many.slice(0, 7)]);
  const head = screen.getByRole("button", { name: /^Lessons waiting for you/ });
  expect(head.textContent).toContain("8");
  const rows = Array.from(view.container.querySelectorAll(".bot-home-lesson"));
  expect(rows.map((row) => row.textContent?.slice(0, 7))).toEqual([
    "Claim h",
    "Claim g",
    "Claim f",
    "Claim e",
    "Claim d",
  ]);
  fireEvent.click(screen.getByRole("button", { name: "Show 3 more" }));
  expect(view.container.querySelectorAll(".bot-home-lesson")).toHaveLength(8);
  expect(screen.queryByRole("button", { name: /Show \d+ more/ })).toBeNull();
});

test("six proposals show all six, never 'Show 1 more'", async () => {
  const six = ["a", "b", "c", "d", "e", "f"].map((id) => proposal(id));
  const { view } = await setup(six);
  expect(view.container.querySelectorAll(".bot-home-lesson")).toHaveLength(6);
  expect(screen.queryByRole("button", { name: /Show \d+ more/ })).toBeNull();
});

test("a row names its op, its source card and its age; a lesson leaves the op out", async () => {
  await setup([
    proposal("a", { ageH: 5 }),
    proposal("b", { op: "fact_add", ageH: 2, evidence: [{ session_id: "s-zzz", quote: null }] }),
    proposal("c", { op: "profile_add", ageH: 1, evidence: [] }),
  ]);
  expect(screen.getByText("From “Draft the 1.4 release notes”, 5h ago")).toBeTruthy();
  expect(screen.getByText("New fact · 2h ago")).toBeTruthy();
  expect(screen.getByText("New fact about you · 1h ago")).toBeTruthy();
});

test("Apply asks decide, disables both buttons while it runs, then reads again", async () => {
  const api = fakeApi([proposal("a")]);
  let finish: (state: ProposalState) => void = () => {};
  api.decide.mockImplementation(() => new Promise<ProposalState>((resolve) => (finish = resolve)));
  render(<BotHomeLessons {...props(api)} />);
  await flush();
  expect(api.overview).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  expect(api.decide).toHaveBeenCalledWith("a", "apply");
  // Not `disabled`: the browser would take focus from the button that was pressed.
  for (const name of ["Apply", "Reject"]) {
    const button = screen.getByRole("button", { name }) as HTMLButtonElement;
    expect([button.disabled, button.getAttribute("aria-disabled")]).toEqual([false, "true"]);
  }
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  expect(api.decide).toHaveBeenCalledTimes(1);
  await act(async () => finish("applied"));
  await flush();
  expect(api.overview).toHaveBeenCalledTimes(2);
  expect(screen.getByRole("button", { name: "Apply" }).hasAttribute("aria-disabled")).toBe(false);
});

test("the lesson that leaves hands focus to the section's head, or past it with the last one", async () => {
  const api = fakeApi([proposal("a"), proposal("b", { ageH: 2 })]);
  render(
    <div>
      <button type="button">Before</button>
      <BotHomeLessons {...props(api)} />
    </div>,
  );
  await flush();
  const apply = () => screen.getAllByRole("button", { name: "Apply" })[0] as HTMLElement;
  api.overview.mockResolvedValue(overview([proposal("b", { ageH: 2 })]));
  apply().focus();
  fireEvent.click(apply());
  await flush();
  expect(screen.queryByText("Claim a")).toBeNull();
  // Never the next lesson's Apply, which one key press would answer.
  expect(document.activeElement).toBe(
    screen.getByRole("button", { name: /^Lessons waiting for you/ }),
  );
  api.overview.mockResolvedValue(overview([]));
  apply().focus();
  fireEvent.click(apply());
  await flush();
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "Before" }));
});

test("the decided row stays disabled until the re-read lands, then it is gone", async () => {
  const api = fakeApi([proposal("a"), proposal("b", { ageH: 2 })]);
  render(<BotHomeLessons {...props(api)} />);
  await flush();
  let land: (value: LearningOverview) => void = () => {};
  api.overview.mockImplementation(
    () => new Promise<LearningOverview>((resolve) => (land = resolve)),
  );
  fireEvent.click(screen.getAllByRole("button", { name: "Apply" })[0] as HTMLElement);
  await flush();
  expect(api.decide).toHaveBeenCalledTimes(1);
  expect(api.overview).toHaveBeenCalledTimes(2);
  for (const name of ["Apply", "Reject"]) {
    for (const button of screen.getAllByRole("button", { name })) {
      expect(button.getAttribute("aria-disabled")).toBe("true");
    }
  }
  fireEvent.click(screen.getAllByRole("button", { name: "Apply" })[0] as HTMLElement);
  await flush();
  expect(api.decide).toHaveBeenCalledTimes(1);
  await act(async () => land(overview([proposal("b", { ageH: 2 })])));
  await flush();
  expect(screen.queryByText("Claim a")).toBeNull();
  expect(screen.getByRole("button", { name: "Apply" }).hasAttribute("aria-disabled")).toBe(false);
});

test("a failed re-read settles the wait and shows the read's failure words", async () => {
  const api = fakeApi([proposal("a")]);
  render(<BotHomeLessons {...props(api)} />);
  await flush();
  api.overview.mockRejectedValue(new Error("down"));
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  await flush();
  expect(screen.getByText("Couldn't read the lessons waiting for you.")).toBeTruthy();
});

test("Reject asks decide with reject", async () => {
  const { api } = await setup([proposal("a", { op: "fact_add" })]);
  fireEvent.click(screen.getByRole("button", { name: "Reject" }));
  expect(api.decide).toHaveBeenCalledWith("a", "reject");
});

test("a failed decide shows the Learning failure words and reads again", async () => {
  const api = fakeApi([proposal("a")]);
  api.decide.mockRejectedValue(new BotLearningApiError(409, "stale", "Already decided."));
  render(<BotHomeLessons {...props(api)} />);
  await flush();
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  await flush();
  expect(screen.getByRole("alert").textContent).toBe("That didn't work: Already decided.");
  expect(api.overview).toHaveBeenCalledTimes(2);
});

test("a decide with no clear answer says what to do, not a code", async () => {
  const api = fakeApi([proposal("a")]);
  api.decide.mockRejectedValue(new BotLearningApiError(0, "unavailable", ""));
  render(<BotHomeLessons {...props(api)} />);
  await flush();
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  await flush();
  expect(screen.getByRole("alert").textContent).toBe(
    "VIKI Agent didn't give a clear answer. Check the list before you try again.",
  );
});

test("a Correction row offers Open Learning and never Apply or Reject", async () => {
  const { p } = await setup([
    proposal("a", { op: "record_supersede", claim: "New wording", target_claim: "Old wording" }),
  ]);
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Reject" })).toBeNull();
  expect(screen.getByText(/^Correction/)).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Open Learning" }));
  expect(p.onOpenLearning).toHaveBeenCalledTimes(1);
});

test("a Retire row without a claim shows the claim it retires, with Open Learning only", async () => {
  await setup([proposal("a", { op: "record_retire", claim: "", target_claim: "Retire me" })]);
  expect(screen.getByText("Retire me")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
  expect(screen.getByRole("button", { name: "Open Learning" })).toBeTruthy();
});

test("without canAnswer every row shows Open Learning only", async () => {
  const { view } = await setup([proposal("a"), proposal("b", { op: "fact_add" })], {
    canAnswer: false,
  });
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Reject" })).toBeNull();
  const rows = Array.from(view.container.querySelectorAll<HTMLElement>(".bot-home-lesson"));
  for (const row of rows) {
    expect(
      within(row)
        .getAllByRole("button")
        .map((b) => b.textContent),
    ).toEqual(["Open Learning"]);
  }
});

test("a failed read shows the head, the failure words and Open Learning", async () => {
  const api = fakeApi([]);
  api.overview.mockRejectedValue(new Error("down"));
  const onOpenLearning = vi.fn();
  render(<BotHomeLessons {...props(api, { onOpenLearning })} />);
  await flush();
  expect(screen.getByRole("button", { name: /^Lessons waiting for you/ })).toBeTruthy();
  expect(screen.getByText("Couldn't read the lessons waiting for you.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Open Learning" }));
  expect(onOpenLearning).toHaveBeenCalledTimes(1);
});

test("it reads only while shown: on turning shown and on a new cue", async () => {
  const api = fakeApi([proposal("a")]);
  const { rerender } = render(<BotHomeLessons {...props(api, { shown: false })} />);
  await flush();
  expect(api.overview).not.toHaveBeenCalled();
  rerender(<BotHomeLessons {...props(api, { shown: true })} />);
  await flush();
  expect(api.overview).toHaveBeenCalledTimes(1);
  rerender(<BotHomeLessons {...props(api, { shown: true })} />);
  await flush();
  expect(api.overview).toHaveBeenCalledTimes(1);
  rerender(<BotHomeLessons {...props(api, { cue: "c2" })} />);
  await flush();
  expect(api.overview).toHaveBeenCalledTimes(2);
  rerender(<BotHomeLessons {...props(api, { cue: "c2", shown: false })} />);
  await flush();
  expect(api.overview).toHaveBeenCalledTimes(2);
});

test("an answer that lands after the Bot changed or the view hid is ignored", async () => {
  const api = fakeApi([]);
  const late: ((value: LearningOverview) => void)[] = [];
  api.overview.mockImplementation(
    (botId: string) =>
      new Promise<LearningOverview>((resolve) =>
        late.push((value) => resolve({ ...value, bot_id: botId })),
      ),
  );
  const { rerender, container } = render(<BotHomeLessons {...props(api)} />);
  await flush();
  rerender(<BotHomeLessons {...props(api, { botId: "bot-2" })} />);
  await flush();
  await act(async () => late[0]?.(overview([proposal("old")])));
  await flush();
  expect(container.innerHTML).toBe("");
  await act(async () => late[1]?.(overview([proposal("new")])));
  await flush();
  expect(screen.getByText("Claim new")).toBeTruthy();
  expect(screen.queryByText("Claim old")).toBeNull();
});

test("the head folds with the home:lessons key and hides the rows when closed", async () => {
  expect(LESSONS_FOLD).toBe("home:lessons");
  const onFold = vi.fn();
  const { view } = await setup([proposal("a")], { open: false, onFold });
  const head = screen.getByRole("button", { name: /^Lessons waiting for you/ });
  expect(head.getAttribute("aria-expanded")).toBe("false");
  expect(view.container.querySelector(".bot-home-lesson")).toBeNull();
  fireEvent.click(head);
  expect(onFold).toHaveBeenCalledWith("home:lessons", true);
});

test("claims and sources render as text, never as markup", async () => {
  const { view } = await setup([proposal("a", { claim: "Use <b>bold</b> never" })], {
    sourceOf: () => "<i>Card</i>",
  });
  expect(screen.getByText("Use <b>bold</b> never")).toBeTruthy();
  expect(view.container.querySelector("b, i")).toBeNull();
  expect(view.container.textContent).toContain("<i>Card</i>");
});
