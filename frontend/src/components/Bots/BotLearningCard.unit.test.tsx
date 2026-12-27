import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  type BotLearningApi,
  BotLearningApiError,
  type LearningOverview,
  type LearningRun,
} from "../../clients/messaging/botLearningApi";
import type { BotRow } from "../../clients/messaging/botsApi";
import { t, tf } from "../../i18n/t";
import { restoreDocumentVisibility, setDocumentHidden } from "../../testing/visibility";
import { BotLearningCard } from "./BotLearningCard";

afterEach(() => {
  restoreDocumentVisibility();
  cleanup();
});

const bot = {
  bot_id: "22222222-2222-4222-8222-222222222222",
  profile: { identity: { name: "Research Bot" } },
} as BotRow;
const PROPOSAL = "33333333-3333-4333-8333-333333333333";
const APPLIED = "44444444-4444-4444-8444-444444444444";
const SESSION = "55555555-5555-4555-8555-555555555555";

function overview(over: Partial<LearningOverview> = {}): LearningOverview {
  return {
    bot_id: bot.bot_id,
    running: null,
    records_readable: true,
    runs: [
      {
        run_id: "66666666-6666-4666-8666-666666666666",
        mode: "reflect",
        trigger: "user",
        state: "done",
        reason: "",
        episodes: 3,
        proposed: 1,
        rejected: 2,
        started_at: "2026-01-01T00:00:00Z",
        finished_at: "2026-01-01T00:01:00Z",
      },
    ],
    proposals: [
      {
        proposal_id: PROPOSAL,
        op: "lesson_add",
        state: "open",
        claim: "Trigger: weekly report\nAction: lead with the summary",
        target_claim: "",
        why: "the owner asked twice",
        evidence: [{ session_id: SESSION, quote: "put the summary first please" }],
        result_id: null,
        created_at: "2026-01-01T00:01:00Z",
        decided_at: null,
      },
      {
        proposal_id: APPLIED,
        op: "fact_add",
        state: "applied",
        claim: "The team ships on Fridays.",
        target_claim: "",
        why: "",
        evidence: [],
        result_id: "77777777-7777-4777-8777-777777777777",
        created_at: "2026-01-01T00:01:00Z",
        decided_at: "2026-01-01T00:02:00Z",
      },
    ],
    records: [
      {
        memory_id: "77777777-7777-4777-8777-777777777777",
        ref: "memory/fact.md",
        state: "approved",
        claim: "The team ships on Fridays.",
        uses: 4,
        helpful: 1,
        harmful: 0,
        last_used_at: null,
      },
    ],
    tainted_sessions: [{ session_id: SESSION, sources: "web", tainted_at: "2026-01-01T00:00:00Z" }],
    episodes: { unreflected: 2, last_finished_at: "2026-01-01T00:00:00Z" },
    legacy_files: 3,
    ...over,
  };
}

function learningApi(value: LearningOverview = overview()) {
  const run = value.runs[0] as LearningRun;
  return {
    openAll: vi.fn<BotLearningApi["openAll"]>(),
    overview: vi.fn(async () => value),
    start: vi.fn(async () => run),
    importLegacy: vi.fn(async () => run),
    decide: vi.fn(async () => "applied" as const),
    untaint: vi.fn(async () => true),
  } satisfies BotLearningApi;
}

it("explains local storage and permits a lesson but no fact about the owner in app data", async () => {
  const [item] = overview().proposals;
  if (!item) throw new Error("Missing lesson fixture");
  const api = learningApi(
    overview({
      records_kept: "app",
      proposals: [item, { ...item, proposal_id: APPLIED, op: "profile_add" }],
    }),
  );
  render(<BotLearningCard api={api} bot={bot} disabled={false} />);
  await act(async () => {});
  expect(screen.getByText(t("bots.memory.keptApp"))).toBeTruthy();
  const apply = screen.getAllByRole<HTMLButtonElement>("button", {
    name: t("bots.learning.apply"),
  });
  expect(apply.map((button) => button.disabled)).toEqual([false, true]);
});

it("explains a stale Apply after the proposal moves to Recently decided", async () => {
  const value = overview();
  const api = learningApi(value);
  const decide = vi.fn<BotLearningApi["decide"]>().mockResolvedValue("stale");
  render(<BotLearningCard api={{ ...api, decide }} bot={bot} disabled={false} />);
  const apply = await screen.findByRole("button", { name: "Apply" });
  api.overview.mockResolvedValue(
    overview({ proposals: value.proposals.map((item) => ({ ...item, state: "stale" })) }),
  );
  await act(async () => {
    fireEvent.click(apply);
  });
  expect(screen.getByRole("alert").textContent).toBe(
    "Nothing was applied: this proposal's target changed. It moved to Recently decided.",
  );
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
});

it("names the claim to retire", async () => {
  const [item] = overview().proposals;
  if (!item) throw new Error("Missing proposal");
  const api = learningApi(
    overview({
      proposals: [{ ...item, op: "record_retire", claim: "", target_claim: "Weekly reports." }],
    }),
  );
  render(<BotLearningCard api={api} bot={bot} disabled={false} />);
  expect((await screen.findByText("Retire")).closest("li")?.textContent).toContain(
    "Retire this: Weekly reports.",
  );
});

it("identifies a session from a removed Bot and still lets the owner clear it", async () => {
  const api = learningApi(
    overview({
      tainted_sessions: [
        ...overview().tainted_sessions,
        {
          session_id: "removed-session",
          sources: "web",
          tainted_at: "2026-01-01T00:00:00Z",
          removed_bot: true,
        },
      ],
    }),
  );
  render(<BotLearningCard api={api} bot={bot} disabled={false} />);
  const removed = (await screen.findByText("removed-session")).closest("li");
  expect(removed?.textContent).toContain("(from a removed Bot)");
  expect(screen.getByText(SESSION).closest("li")?.textContent).not.toContain(
    "(from a removed Bot)",
  );
  await act(async () => {
    removed?.querySelector("button")?.click();
  });
  expect(api.untaint).toHaveBeenCalledWith("removed-session");
});

it("one use and one waiting turn read in the singular", async () => {
  const value = overview();
  const api = learningApi({
    ...value,
    episodes: { ...value.episodes, unreflected: 1 },
    records: value.records.map((record) => ({ ...record, uses: 1, helpful: 1, harmful: 0 })),
  });
  render(<BotLearningCard api={api} bot={bot} disabled={false} />);
  await act(async () => {});
  expect(screen.getByText("Used 1 time · helpful 1 · harmful 0")).toBeTruthy();
  expect(screen.getByText("1 finished turn waits for a reflect run.")).toBeTruthy();
});

it("lists proposals, records, runs and tainted sessions and sends each decision", async () => {
  const api = learningApi();
  render(<BotLearningCard api={api} bot={bot} disabled={false} />);
  await act(async () => {});

  expect(api.overview).toHaveBeenCalledWith(bot.bot_id, expect.any(AbortSignal));
  expect(screen.getByText(t("bots.learning.op.lesson_add"))).toBeTruthy();
  expect(screen.getByText("put the summary first please")).toBeTruthy();
  expect(screen.getByText(tf("bots.learning.why", { why: "the owner asked twice" }))).toBeTruthy();
  expect(
    screen.getByText(tf("bots.learning.uses", { uses: 4, helpful: 1, harmful: 0 })),
  ).toBeTruthy();
  expect(screen.getByText(tf("bots.learning.unreflected", { count: 2 }))).toBeTruthy();
  expect(
    screen.getByText(
      tf("bots.learning.run.summary", {
        mode: t("bots.learning.run.reflect"),
        proposed: 1,
        rejected: 2,
      }),
    ),
  ).toBeTruthy();

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: t("bots.learning.apply") }));
  });
  expect(api.decide).toHaveBeenCalledWith(PROPOSAL, "apply");
  expect(api.overview).toHaveBeenCalledTimes(2);

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: t("bots.learning.undo") }));
  });
  expect(api.decide).toHaveBeenCalledWith(APPLIED, "undo");

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: t("bots.learning.clear") }));
  });
  expect(api.untaint).toHaveBeenCalledWith(SESSION);

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: tf("bots.learning.import", { count: 3 }) }));
  });
  expect(api.importLegacy).toHaveBeenCalledWith(bot.bot_id);

  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: t("bots.learning.dream") }));
  });
  expect(api.start).toHaveBeenCalledWith(bot.bot_id, "dream");
});

it("marks only the record that is not recalled for lack of room", async () => {
  const [item] = overview().records;
  if (!item) throw new Error("Missing record fixture");
  const records = [
    { ...item, no_room: false },
    { ...item, memory_id: APPLIED, claim: "An older fact.", no_room: true },
  ];
  render(<BotLearningCard api={learningApi(overview({ records }))} bot={bot} disabled={false} />);
  await act(async () => {});
  const note = screen.getByText(t("bots.learning.noRoom"));
  expect(note.closest("li")?.textContent).toContain("An older fact.");
});

it("holds the run buttons while a run is going and looks again until it ends", async () => {
  vi.useFakeTimers();
  try {
    const api = learningApi(overview({ running: "66666666-6666-4666-8666-666666666666" }));
    render(<BotLearningCard api={api} bot={bot} disabled={false} pollMs={50} />);
    await act(async () => {});

    expect(screen.getByRole("status").textContent).toBe(t("bots.learning.running"));
    const reflect = screen.getByRole("button", { name: t("bots.learning.reflect") });
    expect((reflect as HTMLButtonElement).disabled).toBe(true);

    api.overview.mockResolvedValue(overview({ running: "66666666-6666-4666-8666-666666666666" }));
    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    expect(api.overview).toHaveBeenCalledTimes(2);
    api.overview.mockResolvedValue(overview());
    await act(async () => {
      vi.advanceTimersByTime(60);
    });
    await act(async () => {});
    expect(api.overview).toHaveBeenCalledTimes(3);
    expect(screen.queryByRole("status")).toBeNull();
    expect(
      (screen.getByRole("button", { name: t("bots.learning.reflect") }) as HTMLButtonElement)
        .disabled,
    ).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it("a running learning pass is not re-read while the window is hidden; it is re-read when it shows", async () => {
  vi.useFakeTimers();
  try {
    const api = learningApi(overview({ running: "66666666-6666-4666-8666-666666666666" }));
    render(<BotLearningCard api={api} bot={bot} disabled={false} pollMs={50} />);
    await act(async () => {});
    expect(api.overview).toHaveBeenCalledTimes(1);

    act(() => setDocumentHidden(true));
    await act(async () => {
      vi.advanceTimersByTime(50 * 3);
    });
    await act(async () => {});
    expect(api.overview).toHaveBeenCalledTimes(1);

    act(() => setDocumentHidden(false));
    await act(async () => {});
    expect(api.overview).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it("shows a refusal and keeps every action off while the card is disabled", async () => {
  const api = learningApi(overview({ legacy_files: 0 }));
  api.start.mockRejectedValue(
    new BotLearningApiError(409, "busy", "A learning run is already going."),
  );
  const view = render(<BotLearningCard api={api} bot={bot} disabled={false} />);
  await act(async () => {});

  expect(
    screen.queryByRole("button", { name: tf("bots.learning.import", { count: 0 }) }),
  ).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: t("bots.learning.reflect") }));
  });
  expect(screen.getByRole("alert").textContent).toBe(
    tf("bots.learning.failed", { message: "A learning run is already going." }),
  );

  view.rerender(<BotLearningCard api={api} bot={bot} disabled />);
  await act(async () => {});
  for (const name of [t("bots.learning.reflect"), t("bots.learning.apply")]) {
    expect((screen.getByRole("button", { name }) as HTMLButtonElement).disabled).toBe(true);
  }
});

it("offers a retry when the overview cannot be read and writes the auto settings", async () => {
  const api = learningApi();
  api.overview.mockRejectedValueOnce(new BotLearningApiError(503, "unavailable", ""));
  const set = vi.fn(async () => {});
  render(
    <BotLearningCard
      api={api}
      bot={bot}
      disabled={false}
      auto={{ reflect: false, dream: true, set }}
    />,
  );
  await act(async () => {});

  expect(screen.getByRole("alert").textContent).toBe(t("bots.learning.error"));
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: t("bots.learning.retry") }));
  });
  await act(async () => {
    fireEvent.click(screen.getByRole("checkbox", { name: t("bots.learning.autoReflect") }));
  });
  expect(set).toHaveBeenCalledWith("bots.auto_reflect", true);
  expect(
    (screen.getByRole("checkbox", { name: t("bots.learning.autoDream") }) as HTMLInputElement)
      .checked,
  ).toBe(true);
});

it.each([
  new BotLearningApiError(408, "intake_timeout"),
  new BotLearningApiError(0, "invalid_response"),
  new BotLearningApiError(0, "unavailable"),
])("says what to do, not a code, when an answer brings no words: $code", async (failure) => {
  const api = learningApi();
  api.decide.mockRejectedValue(failure);
  render(<BotLearningCard api={api} bot={bot} disabled={false} />);
  await act(async () => {});
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: t("bots.learning.apply") }));
  });
  expect(screen.getByRole("alert").textContent).toBe(t("bots.learning.noAnswer"));
});

it("says that an automatic-learning setting was not saved", async () => {
  const set = vi.fn(async () => {
    throw new Error("settings_conflict");
  });
  const auto = { reflect: false, dream: false, set };
  render(<BotLearningCard api={learningApi()} bot={bot} disabled={false} auto={auto} />);
  await act(async () => {});
  await act(async () => {
    fireEvent.click(screen.getByRole("checkbox", { name: t("bots.learning.autoDream") }));
  });
  expect(screen.getByRole("alert").textContent).toBe(t("bots.learning.autoFailed"));
});

it("shows the empty-records note when records_readable is true and there are no records", async () => {
  const api = learningApi(overview({ records_readable: true, records: [] }));
  render(<BotLearningCard api={api} bot={bot} disabled={false} />);
  await act(async () => {});

  expect(screen.getByText(tf("bots.learning.noRecords", { name: "Research Bot" }))).toBeTruthy();
  expect(
    screen.queryByText(tf("bots.learning.recordsUnreadable", { name: "Research Bot" })),
  ).toBeNull();
});

it("shows that the approved records could not be read, instead of the empty-records note (F1)", async () => {
  const api = learningApi(overview({ records_readable: false, records: [] }));
  render(<BotLearningCard api={api} bot={bot} disabled={false} />);
  await act(async () => {});

  expect(
    screen.getByText(tf("bots.learning.recordsUnreadable", { name: "Research Bot" })),
  ).toBeTruthy();
  expect(screen.queryByText(tf("bots.learning.noRecords", { name: "Research Bot" }))).toBeNull();
});

it("offers Retry when refreshing an active run fails", async () => {
  vi.useFakeTimers();
  try {
    const api = learningApi(overview({ running: "66666666-6666-4666-8666-666666666666" }));
    render(<BotLearningCard api={api} bot={bot} disabled={false} pollMs={50} />);
    await act(async () => {});
    api.overview.mockRejectedValueOnce(new Error("offline"));
    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    expect(screen.getByRole("alert")).toBeTruthy();
    // What was loaded stays, and the next poll still comes.
    expect(screen.getByText(t("bots.learning.running"))).toBeTruthy();
    api.overview.mockResolvedValueOnce(
      overview({ running: "66666666-6666-4666-8666-666666666666" }),
    );
    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    expect(screen.queryByRole("alert")).toBeNull();
    api.overview.mockRejectedValueOnce(new Error("offline"));
    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    api.overview.mockResolvedValue(overview());
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: t("bots.learning.retry") }));
    });
    expect(api.overview).toHaveBeenCalledTimes(5);
    expect(
      screen.getByRole<HTMLButtonElement>("button", { name: t("bots.learning.reflect") }).disabled,
    ).toBe(false);
  } finally {
    vi.useRealTimers();
  }
});

it("says that a run had no room for all it found", async () => {
  const [run] = overview().runs as [LearningRun];
  const api = learningApi(
    overview({ runs: [{ ...run, state: "failed", reason: "proposals_full" }] }),
  );
  render(<BotLearningCard api={api} bot={bot} disabled={false} />);
  await act(async () => {});
  expect(
    screen.getByText(
      tf("bots.learning.run.full", {
        mode: t("bots.learning.run.reflect"),
        proposed: 1,
        rejected: 2,
      }),
    ),
  ).toBeTruthy();
});

it("says why a run ended without proposals, in words", async () => {
  const [run] = overview().runs as [LearningRun];
  const runs = ["not_logged_in", "a_newer_code"].map((reason, index) => ({
    ...run,
    run_id: `${run.run_id}-${index}`,
    state: "failed" as const,
    reason,
  }));
  render(<BotLearningCard api={learningApi(overview({ runs }))} bot={bot} disabled={false} />);
  await act(async () => {});
  for (const reason of ["Claude Code is not signed in", "another reason"])
    expect(
      screen.getByText(
        tf("bots.learning.run.failed", { mode: t("bots.learning.run.reflect"), reason }),
      ),
    ).toBeTruthy();
});

it("looks again for the result of a run that ended while the card was read", async () => {
  vi.useFakeTimers();
  try {
    const [run] = overview().runs as [LearningRun];
    const api = learningApi(
      overview({ running: null, runs: [{ ...run, state: "running", finished_at: null }] }),
    );
    render(<BotLearningCard api={api} bot={bot} disabled={false} pollMs={50} />);
    await act(async () => {});
    expect(screen.queryByText(t("bots.learning.runs"))).toBeNull();
    api.overview.mockResolvedValue(overview());
    await act(async () => {
      vi.advanceTimersByTime(50);
    });
    await act(async () => {});
    expect(screen.getByText(t("bots.learning.runs"))).toBeTruthy();
    await act(async () => {
      vi.advanceTimersByTime(200);
    });
    expect(api.overview).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it("does not list a run that is still going as a result", async () => {
  const [run] = overview().runs as [LearningRun];
  const api = learningApi(
    overview({
      running: run.run_id,
      runs: [{ ...run, state: "running", proposed: 0, rejected: 0, finished_at: null }],
    }),
  );
  render(<BotLearningCard api={api} bot={bot} disabled={false} pollMs={60_000} />);
  await act(async () => {});
  expect(screen.getByText(t("bots.learning.running"))).toBeTruthy();
  expect(screen.queryByText(t("bots.learning.runs"))).toBeNull();
});

it("keeps the focus in the card when the answer takes the pressed button away", async () => {
  const api = learningApi();
  render(<BotLearningCard api={api} bot={bot} disabled={false} />);
  const apply = await screen.findByRole("button", { name: t("bots.learning.apply") });
  api.overview.mockResolvedValue(overview({ proposals: [] }));
  apply.focus();
  await act(async () => {
    fireEvent.click(apply);
  });
  expect(apply.isConnected).toBe(false);
  expect(document.activeElement).toBe(screen.getByRole("region", { name: t("bots.learning") }));
});

it.each([
  [1, "Import earlier memory (1 file)"],
  [2, "Import earlier memory (2 files)"],
])("names %i earlier memory files in words that agree", async (files, name) => {
  render(
    <BotLearningCard
      api={learningApi(overview({ legacy_files: files }))}
      bot={bot}
      disabled={false}
    />,
  );
  await act(async () => {});
  expect(screen.getByRole("button", { name })).toBeTruthy();
});
