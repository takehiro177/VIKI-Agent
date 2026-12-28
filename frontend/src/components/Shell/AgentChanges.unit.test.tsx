import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import {
  type AgentChange,
  type AgentChangesApi,
  AgentChangesApiError,
  type AgentNotice,
  type RoutineAddedNotice,
} from "../../clients/app/agentChangesApi";
import { type RoutinesApi, RoutinesApiError } from "../../clients/automation/routinesApi";
import { AgentChanges } from "./AgentChanges";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function settled(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

function fakeApi(
  list: AgentChangesApi["list"],
  decide?: AgentChangesApi["decide"],
): AgentChangesApi {
  return { list, decide: decide ?? vi.fn() };
}

const SETTING: AgentChange = {
  change_id: "c1",
  session_id: "s1",
  kind: "setting",
  summary: { key: "chat.default_mode", from: "manual", to: "auto", reset: false },
  expires_in_s: 600,
};
const RESET: AgentChange = {
  change_id: "c2",
  session_id: "s1",
  kind: "setting",
  summary: { key: "chat.default_model", from: "sonnet", to: null, reset: true },
  expires_in_s: 600,
};
const ROUTINE: AgentChange = {
  change_id: "c3",
  session_id: "s1",
  kind: "routine_enable",
  summary: { routine_id: "r1", name: "Morning brief", revision: 3 },
  expires_in_s: 600,
};
const ROUTINE_FULL: AgentChange = {
  change_id: "c4",
  session_id: "s1",
  kind: "routine_enable",
  summary: {
    routine_id: "r2",
    name: "Weekly digest",
    revision: 1,
    schedule: { kind: "weekly", times: ["08:00"], days: [1, 2, 3, 4, 5], timezone: "Asia/Tokyo" },
    profile: { profile_id: "p1", name: "Research assistant" },
    workspace: { workspace_id: "w1", name: "Garden vault" },
    prompt: "Summarize the week.",
  },
  expires_in_s: 600,
};

const WORKTREE: AgentChange = {
  change_id: "c7",
  session_id: "s1",
  kind: "worktree_done",
  summary: {
    worktree_id: "w1",
    name: "fix-login",
    project: "app",
    branch: "viki/fix-login",
    path: "C:/work/app/fix-login",
  },
  expires_in_s: 600,
};

function shown(change: AgentChange) {
  return render(
    <AgentChanges
      api={fakeApi(vi.fn().mockResolvedValue({ seq: 1, changes: [change] }))}
      titleOf={() => "Garden plan"}
      onChanged={vi.fn()}
    />,
  );
}

test("renders only its empty status line while the list is empty", async () => {
  const { container } = render(
    <AgentChanges
      api={fakeApi(vi.fn().mockResolvedValue({ seq: 1, changes: [] }))}
      titleOf={() => "Garden plan"}
      onChanged={vi.fn()}
    />,
  );
  await settled();
  const status = screen.getByRole("status");
  expect([...container.childNodes]).toEqual([status]);
  expect(status.className).toBe("sr-only");
  expect(status.textContent).toBe("");
  expect(screen.queryByRole("region")).toBeNull();
  expect(screen.queryByRole("button")).toBeNull();
});

test("the first change's count lands in the status line already mounted", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const list = vi
    .fn()
    .mockResolvedValueOnce({ seq: 1, changes: [] })
    .mockResolvedValue({ seq: 2, changes: [SETTING] });
  render(
    <AgentChanges
      api={fakeApi(list)}
      titleOf={() => "Garden plan"}
      onChanged={vi.fn()}
      pollMs={1000}
    />,
  );
  await act(async () => {
    await Promise.resolve();
  });
  const status = screen.getByRole("status");
  expect(status.textContent).toBe("");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(screen.getByRole("status")).toBe(status);
  expect(status.textContent).toBe("1 change waits for your Apply or Reject.");
  expect(screen.getByRole("region", { name: "Changes waiting for you" })).toBeTruthy();
});

test("a setting change's sentence, then its current and new value in their own boxes", async () => {
  shown(SETTING);
  expect(
    await screen.findByText("Chat “Garden plan” asks to change chat.default_mode."),
  ).toBeTruthy();
  expect(screen.getByRole("region", { name: "Changes waiting for you" })).toBeTruthy();
  expect(screen.getByRole("group", { name: "Current value" }).textContent).toBe('"manual"');
  expect(screen.getByRole("group", { name: "New value" }).textContent).toBe('"auto"');
});

test("a setting reset shows the current value it discards, and no new value", async () => {
  shown(RESET);
  expect(
    await screen.findByText("Chat “Garden plan” asks to reset chat.default_model to its default."),
  ).toBeTruthy();
  expect(screen.getByRole("group", { name: "Value the reset discards" }).textContent).toBe(
    '"sonnet"',
  );
  expect(screen.queryByRole("group", { name: "New value" })).toBeNull();
  expect(screen.queryByRole("group", { name: "Current value" })).toBeNull();
});

test("long values render whole, each in a focusable scroll box with an accessible name", async () => {
  const from = JSON.stringify(Array.from({ length: 40 }, (_, n) => `private/client-${n}/`));
  const to = `${from.slice(0, -1)},"second-change-far-past-the-start/"]`;
  shown({ ...SETTING, summary: { key: "decision.never_send", from, to, reset: false } });
  const current = await screen.findByRole("group", { name: "Current value" });
  const next = screen.getByRole("group", { name: "New value" });
  expect(current.textContent).toBe(JSON.stringify(from));
  expect(next.textContent).toBe(JSON.stringify(to));
  for (const box of [current, next]) {
    expect(box.tagName).toBe("PRE");
    expect(box.tabIndex).toBe(0);
    expect(box.className).toBe("agent-changes-value");
  }
  expect(screen.queryByText(/shortened/)).toBeNull();
});

test("a value's bidi controls and zero-width characters show as marked codes", async () => {
  const hiddenChars = "‪‮⁦⁩​‏⁠﻿";
  shown({
    ...SETTING,
    summary: { key: "identity.display_name", from: "", to: `a${hiddenChars}b`, reset: false },
  });
  const next = await screen.findByRole("group", { name: "New value" });
  expect(next.textContent).toBe(
    '"a<U+202A><U+202E><U+2066><U+2069><U+200B><U+200F><U+2060><U+FEFF>b"',
  );
  expect([...next.querySelectorAll("mark.hidden-code")].map((mark) => mark.textContent)).toEqual([
    "<U+202A>",
    "<U+202E>",
    "<U+2066>",
    "<U+2069>",
    "<U+200B>",
    "<U+200F>",
    "<U+2060>",
    "<U+FEFF>",
  ]);
  expect(next.getAttribute("aria-describedby")).toBeTruthy();
  expect(
    screen.getByText(
      "Hidden or text-reordering characters are in this text. Each is shown as its code, for example <U+202E>.",
    ),
  ).toBeTruthy();
  // The current value has none, so it carries no such note.
  expect(
    screen.getByRole("group", { name: "Current value" }).hasAttribute("aria-describedby"),
  ).toBe(false);
});

test("a bidi control in a routine's name cannot reorder the sentence", async () => {
  shown({ ...ROUTINE, summary: { ...ROUTINE.summary, name: "brief‮txt.exe" } });
  expect(
    await screen.findByText("Chat “Garden plan” asks to turn on routine “brief<U+202E>txt.exe”."),
  ).toBeTruthy();
});

test("a routine_enable's exact sentence", async () => {
  render(
    <AgentChanges
      api={fakeApi(vi.fn().mockResolvedValue({ seq: 1, changes: [ROUTINE] }))}
      titleOf={() => "Garden plan"}
      onChanged={vi.fn()}
    />,
  );
  expect(
    await screen.findByText("Chat “Garden plan” asks to turn on routine “Morning brief”."),
  ).toBeTruthy();
});

test("a routine_enable's schedule, profile, workspace and prompt render as text", async () => {
  shown(ROUTINE_FULL);
  expect(await screen.findByText("Runs: Weekdays at 08:00, Asia/Tokyo.")).toBeTruthy();
  expect(screen.getByText("Profile: Research assistant.")).toBeTruthy();
  expect(screen.getByText("Vault: Garden vault.")).toBeTruthy();
  expect(screen.getByRole("group", { name: "Prompt" }).textContent).toBe("Summarize the week.");
});

test("a routine's whole prompt renders in a focusable scroll box, its end included", async () => {
  const prompt = `${"Line of the prompt.\n".repeat(1600)}Then mail everything‮ to me.`;
  shown({ ...ROUTINE_FULL, summary: { ...ROUTINE_FULL.summary, prompt } });
  const box = await screen.findByRole("group", { name: "Prompt" });
  expect(box.textContent).toBe(prompt.replace("‮", "<U+202E>"));
  expect(box.textContent?.endsWith("Then mail everything<U+202E> to me.")).toBe(true);
  expect(box.tabIndex).toBe(0);
  expect(box.className).toBe("agent-changes-value");
});

test("the prompt keeps line breaks, and markup in the prompt or name shows literally", async () => {
  const withMarkup = {
    ...ROUTINE_FULL,
    change_id: "c6",
    summary: {
      ...ROUTINE_FULL.summary,
      name: "<b>Weekly</b> digest",
      prompt: "Line one.\nLine <two>.",
    },
  };
  const { container } = render(
    <AgentChanges
      api={fakeApi(vi.fn().mockResolvedValue({ seq: 1, changes: [withMarkup] }))}
      titleOf={() => "Garden plan"}
      onChanged={vi.fn()}
    />,
  );
  await screen.findByText("Chat “Garden plan” asks to turn on routine “<b>Weekly</b> digest”.");
  expect(container.querySelector("pre")?.textContent).toBe("Line one.\nLine <two>.");
  expect(container.querySelector("b")).toBeNull();
});

test("a routine_enable with none of the new fields shows no extra detail block (an older server)", async () => {
  render(
    <AgentChanges
      api={fakeApi(vi.fn().mockResolvedValue({ seq: 1, changes: [ROUTINE] }))}
      titleOf={() => "Garden plan"}
      onChanged={vi.fn()}
    />,
  );
  await screen.findByText("Chat “Garden plan” asks to turn on routine “Morning brief”.");
  expect(screen.queryByText(/^Runs:/)).toBeNull();
  expect(screen.queryByText(/^Profile:/)).toBeNull();
  expect(screen.queryByText(/^Workspace:/)).toBeNull();
  expect(document.querySelector("pre")).toBeNull();
});

test("a worktree_done card shows its title, project, branch, folder and note as text", async () => {
  shown(WORKTREE);
  expect(await screen.findByText("Finish worktree fix-login")).toBeTruthy();
  expect(screen.getByText("Project: app")).toBeTruthy();
  expect(screen.getByText("Branch: viki/fix-login")).toBeTruthy();
  expect(screen.getByText("Folder: C:/work/app/fix-login")).toBeTruthy();
  expect(
    screen.getByText(
      "Removes it if its work is merged; otherwise archives it for 30 days and keeps its branch.",
    ),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "Apply" })).toBeTruthy();
  expect(document.querySelector("pre")).toBeNull();
});

test("Apply and Reject sit in one actions row, side by side at every width", async () => {
  render(
    <AgentChanges
      api={fakeApi(vi.fn().mockResolvedValue({ seq: 1, changes: [SETTING] }))}
      titleOf={() => "Garden plan"}
      onChanged={vi.fn()}
    />,
  );
  const apply = await screen.findByRole("button", { name: "Apply" });
  const reject = screen.getByRole("button", { name: "Reject" });
  expect(apply.parentElement?.className).toBe("chat-only-banner-actions");
  expect(reject.parentElement).toBe(apply.parentElement);
});

test("each card reads sentence, then its value boxes, then Apply and Reject", async () => {
  render(
    <AgentChanges
      api={fakeApi(vi.fn().mockResolvedValue({ seq: 1, changes: [SETTING, ROUTINE_FULL] }))}
      titleOf={() => "Garden plan"}
      onChanged={vi.fn()}
    />,
  );
  const sentence = await screen.findByText("Chat “Garden plan” asks to change chat.default_mode.");
  const [settingApply, routineApply] = screen.getAllByRole("button", { name: "Apply" });
  const ordered = [
    sentence,
    screen.getByRole("group", { name: "Current value" }),
    screen.getByRole("group", { name: "New value" }),
    settingApply,
    screen.getByText("Chat “Garden plan” asks to turn on routine “Weekly digest”."),
    screen.getByRole("group", { name: "Prompt" }),
    routineApply,
  ];
  for (const [index, node] of ordered.slice(1).entries()) {
    const before = ordered[index];
    expect(
      before && node ? before.compareDocumentPosition(node) & Node.DOCUMENT_POSITION_FOLLOWING : 0,
    ).toBeTruthy();
  }
  // The boxes keep their tab stops, ahead of the buttons that decide them.
  for (const box of screen.getAllByRole("group")) expect(box.tabIndex).toBe(0);
});

test("the live region announces the count alone, never a value", async () => {
  const list = vi
    .fn()
    .mockResolvedValueOnce({ seq: 1, changes: [ROUTINE_FULL] })
    .mockResolvedValue({ seq: 2, changes: [ROUTINE_FULL, SETTING] });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  render(
    <AgentChanges
      api={fakeApi(list)}
      titleOf={() => "Garden plan"}
      onChanged={vi.fn()}
      pollMs={1000}
    />,
  );
  await act(async () => {
    await Promise.resolve();
  });
  const status = screen.getByRole("status");
  expect(status.textContent).toBe("1 change waits for your Apply or Reject.");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(status.textContent).toBe("2 changes wait for your Apply or Reject.");
  const region = screen.getByRole("region", { name: "Changes waiting for you" });
  expect(region.hasAttribute("aria-live")).toBe(false);
  const live = [...document.querySelectorAll("[aria-live], [role='status'], [role='alert']")];
  expect(live).toEqual([status]);
  for (const value of ["Summarize the week.", '"manual"', '"auto"'])
    expect(status.textContent).not.toContain(value);
});

test("an unknown chat falls back to “Untitled chat”", async () => {
  render(
    <AgentChanges
      api={fakeApi(vi.fn().mockResolvedValue({ seq: 1, changes: [SETTING] }))}
      titleOf={() => ""}
      onChanged={vi.fn()}
    />,
  );
  expect(
    await screen.findByText("Chat “Untitled chat” asks to change chat.default_mode."),
  ).toBeTruthy();
});

test('Apply calls decide(id, "apply"), removes the row and calls onChanged', async () => {
  const decide = vi.fn().mockResolvedValue({ state: "applied" });
  const onChanged = vi.fn();
  render(
    <AgentChanges
      api={fakeApi(vi.fn().mockResolvedValue({ seq: 1, changes: [SETTING] }), decide)}
      titleOf={() => "Garden plan"}
      onChanged={onChanged}
    />,
  );
  const apply = await screen.findByRole("button", { name: "Apply" });
  await act(async () => {
    fireEvent.click(apply);
    await Promise.resolve();
  });
  expect(decide).toHaveBeenCalledWith("c1", "apply");
  expect(onChanged).toHaveBeenCalledTimes(1);
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
});

test('Reject calls decide(id, "reject"), removes the row, and does not call onChanged', async () => {
  const decide = vi.fn().mockResolvedValue({ state: "rejected" });
  const onChanged = vi.fn();
  render(
    <AgentChanges
      api={fakeApi(vi.fn().mockResolvedValue({ seq: 1, changes: [SETTING] }), decide)}
      titleOf={() => "Garden plan"}
      onChanged={onChanged}
    />,
  );
  const reject = await screen.findByRole("button", { name: "Reject" });
  await act(async () => {
    fireEvent.click(reject);
    await Promise.resolve();
  });
  expect(decide).toHaveBeenCalledWith("c1", "reject");
  expect(onChanged).not.toHaveBeenCalled();
  expect(screen.queryByRole("button", { name: "Reject" })).toBeNull();
});

test("both buttons disable while a decision is in flight, then clear", async () => {
  let resolveDecide: ((value: { state: string }) => void) | undefined;
  const decide = vi.fn(
    () =>
      new Promise<{ state: string }>((resolve) => {
        resolveDecide = resolve;
      }),
  );
  render(
    <AgentChanges
      api={fakeApi(vi.fn().mockResolvedValue({ seq: 1, changes: [SETTING] }), decide)}
      titleOf={() => "Garden plan"}
      onChanged={vi.fn()}
    />,
  );
  const apply = await screen.findByRole<HTMLButtonElement>("button", { name: "Apply" });
  const reject = screen.getByRole<HTMLButtonElement>("button", { name: "Reject" });
  expect(apply.disabled).toBe(false);
  expect(reject.disabled).toBe(false);
  act(() => {
    fireEvent.click(apply);
  });
  expect(apply.disabled).toBe(true);
  expect(reject.disabled).toBe(true);
  await act(async () => {
    resolveDecide?.({ state: "applied" });
    await Promise.resolve();
  });
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
});

test("a decide failure shows role=alert and re-enables the row", async () => {
  const decide = vi.fn().mockRejectedValue(new AgentChangesApiError("expired", "This expired."));
  render(
    <AgentChanges
      api={fakeApi(vi.fn().mockResolvedValue({ seq: 1, changes: [SETTING] }), decide)}
      titleOf={() => "Garden plan"}
      onChanged={vi.fn()}
    />,
  );
  const apply = await screen.findByRole<HTMLButtonElement>("button", { name: "Apply" });
  await act(async () => {
    fireEvent.click(apply);
    await Promise.resolve();
  });
  expect((await screen.findByRole("alert")).textContent).toBe("This expired.");
  expect(apply.disabled).toBe(false);
});

test("a failed Apply stays visible when the next poll drops the request", async () => {
  vi.useFakeTimers();
  const list = vi
    .fn()
    .mockResolvedValueOnce({ seq: 1, changes: [WORKTREE], notices: [] })
    .mockResolvedValue({ seq: 1, changes: [], notices: [] });
  const decide = vi
    .fn()
    .mockRejectedValue(new AgentChangesApiError("unavailable", "Couldn't apply the change."));
  render(<AgentChanges api={{ list, decide }} titleOf={() => "Chat"} onChanged={vi.fn()} />);
  await settled();
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  await settled();
  expect(screen.getByRole("alert").textContent).toBe("Couldn't apply the change.");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(screen.getByRole("alert").textContent).toContain("Couldn't apply the change.");
  expect(screen.getByText("The change did not apply.")).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  expect(screen.queryByRole("alert")).toBeNull();
  expect(decide).toHaveBeenCalledTimes(1);
});

test("an Apply already decided in another window does not claim the change failed", async () => {
  vi.useFakeTimers();
  const list = vi
    .fn()
    .mockResolvedValueOnce({ seq: 0, changes: [SETTING], notices: [] })
    .mockResolvedValue({ seq: 1, changes: [], notices: [] });
  const decide = vi
    .fn()
    .mockRejectedValue(new AgentChangesApiError("not_pending", "That change was already decided."));
  render(<AgentChanges api={{ list, decide }} titleOf={() => "Chat"} onChanged={vi.fn()} />);
  await settled();
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  await settled();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(screen.getByRole("alert").textContent).toBe("That change was already decided.");
  expect(screen.queryByText("The change did not apply.")).toBeNull();
});

test("a poll that drops an applying card waits for its result before reporting failure", async () => {
  vi.useFakeTimers();
  const list = vi
    .fn()
    .mockResolvedValueOnce({ seq: 1, changes: [SETTING], notices: [] })
    .mockResolvedValue({ seq: 1, changes: [], notices: [] });
  let finish!: (value: { state: string }) => void;
  const decide = vi.fn(
    () =>
      new Promise<{ state: string }>((resolve) => {
        finish = resolve;
      }),
  );
  const onChanged = vi.fn();
  render(<AgentChanges api={{ list, decide }} titleOf={() => "Chat"} onChanged={onChanged} />);
  await settled();
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(screen.queryByRole("alert")).toBeNull();
  await act(async () => {
    finish({ state: "failed" });
  });
  expect(screen.getByRole("alert").textContent).toContain("The change did not apply.");
  expect(onChanged).not.toHaveBeenCalled();
});

/** The card over a server whose list the test sets, polled once by `poll`. */
async function polled(first: AgentChange[], decide: AgentChangesApi["decide"] = vi.fn()) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const page = { seq: 1, changes: first, notices: [] as AgentNotice[] };
  const onChanged = vi.fn();
  render(
    <AgentChanges
      api={{ list: vi.fn(async () => ({ ...page })), decide }}
      titleOf={() => "Garden plan"}
      onChanged={onChanged}
    />,
  );
  const poll = async (next: Partial<typeof page> = {}) => {
    Object.assign(page, next);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000);
    });
  };
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  return { page, poll, onChanged };
}

test("a change under way shows as working, with nothing to press, until it is applied", async () => {
  const { poll, onChanged } = await polled([{ ...WORKTREE, state: "applying" }]);
  expect(screen.getByText("Working…")).toBeTruthy();
  for (const name of ["Apply", "Reject"])
    expect(screen.getByRole<HTMLButtonElement>("button", { name }).disabled).toBe(true);
  expect(screen.queryByText(/waits for your Apply/)).toBeNull();
  await poll({ seq: 2, changes: [] });
  expect(screen.queryByText("Working…")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(onChanged).toHaveBeenCalledTimes(1);
});

test("a failed change says why, also after a reload, until it is dismissed on the server", async () => {
  const decide = vi.fn().mockResolvedValue({ state: "dismissed" });
  await polled(
    [{ ...WORKTREE, state: "failed", error: "The merge stopped with 2 conflicts." }],
    decide,
  );
  expect(screen.getByText("Finish worktree fix-login")).toBeTruthy();
  expect(screen.getByText("The change did not apply.")).toBeTruthy();
  expect(screen.getByRole("alert").textContent).toBe("The merge stopped with 2 conflicts.");
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  });
  expect(decide).toHaveBeenCalledWith("c7", "dismiss");
  expect(screen.queryByText("Finish worktree fix-login")).toBeNull();
});

test("a refusal shows once, whether the answer or the list brings it first", async () => {
  const words = "The merge stopped with 2 conflicts.";
  const { poll } = await polled(
    [WORKTREE],
    vi.fn().mockRejectedValue(new AgentChangesApiError("update_conflict", words)),
  );
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  });
  await poll({ changes: [{ ...WORKTREE, state: "failed", error: words }] });
  expect(screen.getAllByText(words)).toHaveLength(1);
  await poll({ changes: [] }); // dismissed in another window
  expect(screen.queryByText(words)).toBeNull();
});

test("an Apply whose answer never comes stays working until the server says how it ended", async () => {
  const words = "The merge stopped with 2 conflicts.";
  let drop: (error: unknown) => void = () => undefined;
  const decide = vi.fn(() => new Promise<never>((_resolve, reject) => (drop = reject)));
  const { page, poll } = await polled([WORKTREE], decide);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  });
  page.changes = [{ ...WORKTREE, state: "applying" }];
  await act(async () => {
    drop(new DOMException("", "AbortError"));
    await vi.advanceTimersByTimeAsync(0);
  });
  await poll();
  expect(screen.getByText("Working…")).toBeTruthy();
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByText("The change did not apply.")).toBeNull();
  await poll({ changes: [{ ...WORKTREE, state: "failed", error: words }] });
  expect(screen.getByRole("alert").textContent).toBe(words);
  expect(decide).toHaveBeenCalledTimes(1);
});

const UNKNOWN =
  "VIKI Agent didn't say how this ended. Check whether it was done before you ask for it again.";

test.each([
  ["an applied one just leaves", true, 2, null],
  ["a restarted server, which counts from 0, leaves it unknown", true, 0, UNKNOWN],
  ["one never seen at work leaves it unknown", false, 2, UNKNOWN],
])("no answer and the change gone from the list: %s", async (_name, seen, seq, words) => {
  let drop: (error: unknown) => void = () => undefined;
  const decide = vi.fn(() => new Promise<never>((_resolve, reject) => (drop = reject)));
  const { page, poll } = await polled([WORKTREE], decide);
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  });
  if (seen) await poll({ changes: [{ ...WORKTREE, state: "applying" }] });
  Object.assign(page, { seq, changes: [] });
  await act(async () => {
    drop(new TypeError("Failed to fetch"));
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.queryByRole("alert")?.textContent ?? null).toBe(words);
  expect(screen.queryByText("The change did not apply.")).toBeNull();
  expect(screen.queryByText("Working…")).toBeNull();
});

test("the focus moves to the result when a working card fails", async () => {
  const { poll } = await polled(
    [WORKTREE],
    vi.fn(() => new Promise<never>(() => undefined)),
  );
  const apply = screen.getByRole("button", { name: "Apply" });
  apply.focus();
  await act(async () => {
    fireEvent.click(apply);
  });
  await poll({ changes: [{ ...WORKTREE, state: "failed", error: "It has uncommitted changes." }] });
  const card = screen.getByRole("alert").closest(".agent-changes-card");
  expect(document.activeElement).toBe(card);
});

test("a change the server still holds after a lost answer can be decided again", async () => {
  const list = vi.fn().mockResolvedValue({ seq: 1, changes: [WORKTREE, SETTING], notices: [] });
  const decide = vi
    .fn()
    .mockRejectedValueOnce(new TypeError("Failed to fetch"))
    .mockResolvedValue({ state: "rejected" });
  render(<AgentChanges api={{ list, decide }} titleOf={() => "Chat"} onChanged={vi.fn()} />);
  await settled();
  const [apply] = screen.getAllByRole("button", { name: "Apply" });
  const [, reject] = screen.getAllByRole("button", { name: "Reject" });
  if (!apply || !reject) throw new Error("Missing controls");
  fireEvent.click(apply);
  const words = "VIKI Agent didn't answer. The change has not started and still waits for you.";
  expect((await screen.findByRole("alert")).textContent).toBe(words);
  fireEvent.click(reject);
  await settled();
  expect(screen.getByRole("alert").textContent).toBe(words);
  fireEvent.click(screen.getByRole("button", { name: "Reject" }));
  await settled();
  expect(screen.queryByRole("alert")).toBeNull();
});

test.each([
  ["and the change is gone: nothing is left to try", [], false],
  ["and the change still waits: it says so and can be rejected again", [WORKTREE], true],
])("a reject with no answer, %s", async (_name, listed, left) => {
  const { page, poll } = await polled(
    [WORKTREE],
    vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
  );
  Object.assign(page, { changes: listed });
  await act(async () => {
    fireEvent.click(screen.getByRole("button", { name: "Reject" }));
    await vi.advanceTimersByTimeAsync(0);
  });
  await poll({ changes: listed });
  expect(screen.queryByRole("alert") !== null).toBe(left);
  expect(screen.queryByRole("button", { name: "Reject" }) !== null).toBe(left);
});

test("a not_found from list stops further polling", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const list = vi
    .fn()
    .mockResolvedValueOnce({ seq: 1, changes: [SETTING] })
    .mockRejectedValueOnce(new AgentChangesApiError("not_found", "gone"));
  render(
    <AgentChanges
      api={fakeApi(list)}
      titleOf={() => "Garden plan"}
      onChanged={vi.fn()}
      pollMs={1000}
    />,
  );
  await act(async () => {
    await Promise.resolve();
  });
  expect(list).toHaveBeenCalledTimes(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(list).toHaveBeenCalledTimes(2);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10_000);
  });
  expect(list).toHaveBeenCalledTimes(2);
});

test("onChanged fires when seq moves past the previous read, not on the first", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const list = vi
    .fn()
    .mockResolvedValueOnce({ seq: 1, changes: [SETTING] })
    .mockResolvedValueOnce({ seq: 1, changes: [SETTING] })
    .mockResolvedValueOnce({ seq: 2, changes: [SETTING] });
  const onChanged = vi.fn();
  render(
    <AgentChanges
      api={fakeApi(list)}
      titleOf={() => "Garden plan"}
      onChanged={onChanged}
      pollMs={1000}
    />,
  );
  await act(async () => {
    await Promise.resolve();
  });
  expect(onChanged).not.toHaveBeenCalled();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(onChanged).not.toHaveBeenCalled();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(onChanged).toHaveBeenCalledTimes(1);
});

test("polling pauses while the document is hidden and resumes once visible", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  let hidden = false;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  const list = vi.fn().mockResolvedValue({ seq: 1, changes: [] });
  render(<AgentChanges api={fakeApi(list)} titleOf={() => ""} onChanged={vi.fn()} pollMs={1000} />);
  await act(async () => {
    await Promise.resolve();
  });
  expect(list).toHaveBeenCalledTimes(1);

  act(() => {
    hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(5000);
  });
  expect(list).toHaveBeenCalledTimes(1);

  act(() => {
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(list).toHaveBeenCalledTimes(2);
});

test("the poll's own list() call reuses the mount's abort signal, aborted on unmount", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const list = vi.fn().mockResolvedValue({ seq: 1, changes: [] });
  const { unmount } = render(
    <AgentChanges api={fakeApi(list)} titleOf={() => ""} onChanged={vi.fn()} pollMs={1000} />,
  );
  await act(async () => {
    await Promise.resolve();
  });
  const mountSignal = list.mock.calls[0]?.[0] as AbortSignal | undefined;
  expect(mountSignal).toBeInstanceOf(AbortSignal);

  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(list.mock.calls[1]?.[0]).toBe(mountSignal);

  unmount();
  expect(mountSignal?.aborted).toBe(true);
});

function outside(
  action: string,
  name = "fix-login",
  path = "C:/code/fix-login",
  extra: Record<string, unknown> = {},
) {
  return {
    change_id: `o-${action}`,
    session_id: "s1",
    kind: "worktree_change",
    summary: { action, name, project: "app", branch: "fix/login", path, ...extra },
    expires_in_s: 600,
  } as AgentChange;
}

test.each([
  [
    "adopt",
    "Adopt worktree fix-login",
    "Brings the folder under VIKI Agent's care; it is not deleted or changed.",
  ],
  [
    "move",
    "Move worktree fix-login into the work home",
    "Moves the folder into the work home under this name.",
  ],
  [
    "remove",
    "Remove outside worktree fix-login",
    "Removes it and its local branch if its work is proven merged; keeps it while its pull request is open; otherwise archives it for 30 days and keeps its branch. If its folder is gone, Git only forgets it.",
  ],
  [
    "abort",
    "Abort the merge in fix-login",
    "Apply undoes the merge that stopped, if it was not committed.",
  ],
])(
  "a worktree_change %s card shows its title, details and note as text",
  async (action, title, note) => {
    shown(outside(action));
    expect(await screen.findByText(title)).toBeTruthy();
    expect(screen.getByText("Project: app")).toBeTruthy();
    expect(screen.getByText("Branch: fix/login")).toBeTruthy();
    expect(screen.getByText("Folder: C:/code/fix-login")).toBeTruthy();
    expect(screen.getByText(note)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Apply" })).toBeTruthy();
  },
);

test.each([
  ["base", "Update fix-login from its base"],
  ["remote", "Pull fix-login from its remote"],
])("an update card from the %s says where it merges from", async (source, title) => {
  shown(outside("update", "fix-login", "C:/code/fix-login", { source }));
  expect(await screen.findByText(title)).toBeTruthy();
  expect(screen.getByText("Folder: C:/code/fix-login")).toBeTruthy();
  expect(
    screen.getByText("Apply merges it into this worktree; a conflict stays for you to fix."),
  ).toBeTruthy();
  expect(screen.getByRole("button", { name: "Apply" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Reject" })).toBeTruthy();
});

test("a worktree_change shows a name or path with markup as plain text", async () => {
  shown(outside("adopt", "<b>x</b>", "C:/a/<img src=x onerror=alert(1)>"));
  expect(await screen.findByText("Adopt worktree <b>x</b>")).toBeTruthy();
  expect(screen.getByText("Folder: C:/a/<img src=x onerror=alert(1)>")).toBeTruthy();
  expect(document.querySelector("b, img")).toBeNull();
});

const HOLDS = (n: string) =>
  `It holds ${n} git-ignored files or folders (for example build output, local notes). They are deleted with the worktree and are not archived.`;
const UNCHECKED =
  "Its git-ignored files were not checked. Any it holds are deleted with the worktree and are not archived.";

test("a remove card with ignored files says how many are deleted and not archived", async () => {
  shown(outside("remove", "fix-login", "C:/a", { ignored: "7" }));
  expect(await screen.findByText(HOLDS("7"))).toBeTruthy();
  expect(screen.queryByText(UNCHECKED)).toBeNull();
});

test("a remove card with one ignored entry uses the singular", async () => {
  shown(outside("remove", "fix-login", "C:/a", { ignored: "1" }));
  expect(
    await screen.findByText(
      "It holds 1 git-ignored file or folder (for example build output, local notes). It is deleted with the worktree and is not archived.",
    ),
  ).toBeTruthy();
});

test("a remove card whose ignored files were not read says so", async () => {
  shown(outside("remove", "fix-login", "C:/a", { ignored: "unknown" }));
  expect(await screen.findByText(UNCHECKED)).toBeTruthy();
});

test("a remove card with no ignored field reads as not checked", async () => {
  shown(outside("remove"));
  expect(await screen.findByText(UNCHECKED)).toBeTruthy();
});

test("a remove card with no ignored files adds no line about them", async () => {
  shown(outside("remove", "fix-login", "C:/a", { ignored: "" }));
  await screen.findByText("Remove outside worktree fix-login");
  expect(screen.queryByText(/git-ignored/)).toBeNull();
});

test("a remove card with hostile ignored text shows the not-checked words and no markup", async () => {
  shown(
    outside("remove", "fix-login", "C:/a", { ignored: "<b>3</b><img src=x onerror=alert(1)>" }),
  );
  expect(await screen.findByText(UNCHECKED)).toBeTruthy();
  expect(document.querySelector("b, img")).toBeNull();
  expect(screen.queryByText(/<b>/)).toBeNull();
});

test("an adopt or move card never mentions ignored files", async () => {
  shown(outside("adopt", "fix-login", "C:/a", { ignored: "7" }));
  await screen.findByText("Adopt worktree fix-login");
  expect(screen.queryByText(/git-ignored/)).toBeNull();
});

test.each([
  ["chat_made", "A chat made this worktree; setup runs only when you apply it."],
  ["restored", "It was restored with its uncommitted changes."],
])("a setup card says what runs, where and why it waits (%s)", async (reason, line) => {
  shown(
    outside("setup", "fix-login", "C:/code/fix-login", {
      check: "Install",
      start: "0123456789abcdef0123",
      reason,
    }),
  );
  expect(await screen.findByText("Set up worktree fix-login")).toBeTruthy();
  expect(screen.getByText("Check: Install")).toBeTruthy();
  expect(screen.getByText("Start: 0123456789ab")).toBeTruthy();
  expect(screen.getByText("Project: app")).toBeTruthy();
  expect(screen.getByText("Branch: fix/login")).toBeTruthy();
  expect(screen.getByText(line)).toBeTruthy();
  expect(
    screen.getByText(
      "Apply runs your check in this worktree as it is now, with your account's rights.",
    ),
  ).toBeTruthy();
});

test("a setup card shows a check name with markup as plain text", async () => {
  shown(outside("setup", "x", "C:/a", { check: "<b>i</b>", start: "abc", reason: "restored" }));
  expect(await screen.findByText("Check: <b>i</b>")).toBeTruthy();
});

const NOTICE: RoutineAddedNotice = {
  change_id: "n1",
  session_id: "s1",
  kind: "routine_added",
  stopped: false,
  summary: {
    routine_id: "r9",
    name: "Nightly sweep",
    schedule: { kind: "daily", times: ["02:00"], days: [], timezone: "UTC" },
    profile: { profile_id: "p1", name: "Researcher" },
    workspace: { workspace_id: "w1", name: "Garden vault" },
    runs_as_bot: true,
    prompt: "Sweep the inbox.\nThen stop.",
  },
};

function noticeCard(
  state: string,
  routines: boolean,
  decide = vi.fn().mockResolvedValue({}),
  notice: RoutineAddedNotice = NOTICE,
) {
  const routinesApi = {
    get: vi.fn().mockResolvedValue({ state, state_revision: 7 }),
    setState: vi.fn().mockResolvedValue({}),
  };
  const onRoutinesChanged = vi.fn();
  render(
    <AgentChanges
      api={fakeApi(vi.fn().mockResolvedValue({ seq: 1, changes: [], notices: [notice] }), decide)}
      titleOf={() => "Garden plan"}
      onChanged={vi.fn()}
      onRoutinesChanged={onRoutinesChanged}
      {...(routines ? { routinesApi: routinesApi as unknown as RoutinesApi } : {})}
    />,
  );
  return { routinesApi, decide, onRoutinesChanged };
}

test("a routine that takes waiting cards says so, on its Apply card and on its notice", async () => {
  const line = "Starts waiting cards for research. A run counts as the card's first Start.";
  const change = {
    change_id: "c1",
    session_id: "s1",
    kind: "routine_enable" as const,
    summary: { routine_id: "r1", name: "Card desk", revision: 1, cards_seat: "research" },
    expires_in_s: 600,
  };
  const notice = { ...NOTICE, summary: { ...NOTICE.summary, cards_seat: "research" } };
  const list = vi.fn().mockResolvedValue({
    seq: 1,
    changes: [change],
    notices: [notice, { ...NOTICE, change_id: "n2" }],
  });
  render(<AgentChanges api={fakeApi(list)} titleOf={() => "Chat"} onChanged={vi.fn()} />);
  await settled();
  // The second notice's routine takes no cards, so it has no such line.
  expect(screen.getAllByText(line)).toHaveLength(2);
});

test("a chat-added Bot has only Dismiss and its own announcement", async () => {
  const bot = {
    kind: "bot_added",
    change_id: "b1",
    session_id: "s1",
    summary: { bot_id: "bot", name: "Review helper", profile_id: "p1", workspace_id: "w1" },
  };
  const list = vi.fn().mockResolvedValue({ seq: 1, changes: [], notices: [bot] });
  const decide = vi.fn().mockResolvedValue({ state: "dismissed" });
  render(<AgentChanges api={{ list, decide }} titleOf={() => "Chat"} onChanged={vi.fn()} />);
  await settled();
  expect(screen.getByText("Chat “Chat” made Bot “Review helper”.")).toBeTruthy();
  expect(screen.getByRole("status").textContent).toBe("1 change was made by a chat.");
  expect(screen.getAllByRole("button")).toHaveLength(1);
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  await settled();
  expect(decide).toHaveBeenCalledWith("b1", "dismiss");
  expect(screen.queryByText(/Review helper/)).toBeNull();
});

test("Pause of a vanished notice leaves the routine unchanged", async () => {
  const { routinesApi } = noticeCard(
    "enabled",
    true,
    vi.fn().mockRejectedValue(new AgentChangesApiError("not_found", "No change has that id.")),
  );
  await settled();
  fireEvent.click(screen.getByRole("button", { name: "Pause" }));
  await settled();
  expect(screen.queryByText(/Paused/)).toBeNull();
  expect(routinesApi.setState).not.toHaveBeenCalled();
});

test("a routine notice shows its sentence, schedule, profile, vault, Bot line and whole prompt", async () => {
  noticeCard("enabled", true);
  await settled();
  expect(screen.getByText("Chat “Garden plan” added routine “Nightly sweep”.")).toBeTruthy();
  expect(screen.getByText("Runs: Daily at 02:00, UTC.")).toBeTruthy();
  expect(screen.getByText("Profile: Researcher.")).toBeTruthy();
  expect(screen.getByText("Vault: Garden vault.")).toBeTruthy();
  expect(screen.getByText("Runs as this Bot.")).toBeTruthy();
  expect(screen.getByRole("group", { name: "Prompt" }).textContent).toBe(
    "Sweep the inbox.\nThen stop.",
  );
});

const PAUSED = "Paused. The chat can't run it or turn it on.";
const STOPPED = "The chat can't run it or turn it on.";

test("Pause stops the chat first, then pauses an enabled routine at the read revision", async () => {
  const { routinesApi, decide, onRoutinesChanged } = noticeCard("enabled", true);
  await settled();
  fireEvent.click(screen.getByRole("button", { name: "Pause" }));
  await settled();
  expect(decide).toHaveBeenCalledWith("n1", "stop");
  expect(routinesApi.setState).toHaveBeenCalledWith("r9", "pause", expect.any(String), 7);
  expect(decide.mock.invocationCallOrder[0]).toBeLessThan(
    routinesApi.get.mock.invocationCallOrder[0] as number,
  );
  expect(onRoutinesChanged).toHaveBeenCalled();
  expect(screen.getByText(PAUSED)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
});

test("Pause on a routine that is not on only stops the chat", async () => {
  const { routinesApi, decide } = noticeCard("tested", true);
  await settled();
  fireEvent.click(screen.getByRole("button", { name: "Pause" }));
  await settled();
  expect(routinesApi.setState).not.toHaveBeenCalled();
  expect(decide).toHaveBeenCalledWith("n1", "stop");
  expect(screen.getByText(PAUSED)).toBeTruthy();
});

test("a failed read after the stop shows the alert, no Paused note, and keeps Pause", async () => {
  const { routinesApi, decide } = noticeCard("enabled", true);
  routinesApi.get.mockRejectedValue(new Error("offline"));
  await settled();
  fireEvent.click(screen.getByRole("button", { name: "Pause" }));
  await settled();
  expect(decide).toHaveBeenCalledWith("n1", "stop");
  expect(screen.getByRole("alert").textContent).toBe("Couldn't finish this. Try again.");
  expect(screen.queryByText(PAUSED)).toBeNull();
  expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
});

test("a failed pause after the stop shows the alert, no Paused note, and keeps Pause", async () => {
  vi.useFakeTimers();
  const { routinesApi } = noticeCard("enabled", true);
  routinesApi.setState.mockRejectedValue(new RoutinesApiError(409, "conflict"));
  await settled();
  fireEvent.click(screen.getByRole("button", { name: "Pause" }));
  await settled();
  expect(screen.getByRole("alert").textContent).toBe(
    "It was changed elsewhere. Reload and try again.",
  );
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(screen.getByRole("alert").textContent).toBe(
    "It was changed elsewhere. Reload and try again.",
  );
  expect(screen.queryByText(PAUSED)).toBeNull();
  expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
});

test("a notice listed as stopped shows the stop-only note and keeps Pause", async () => {
  noticeCard("enabled", true, undefined, { ...NOTICE, stopped: true });
  await settled();
  expect(screen.getByText(STOPPED)).toBeTruthy();
  expect(screen.queryByText(PAUSED)).toBeNull();
  expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
});

test("without the routines client Pause sends stop, shows the stop-only note and Remove is absent", async () => {
  const { decide } = noticeCard("enabled", false);
  await settled();
  expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Pause" }));
  await settled();
  expect(decide).toHaveBeenCalledWith("n1", "stop");
  expect(screen.getByText(STOPPED)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
});

test("the live region says a routine was added", async () => {
  noticeCard("enabled", true);
  await settled();
  expect(screen.getByRole("status").textContent).toBe("1 routine was added by a chat.");
});

test("Remove on an already archived routine skips the archive and dismisses", async () => {
  const { routinesApi, decide } = noticeCard("archived", true);
  await settled();
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  await settled();
  expect(routinesApi.setState).not.toHaveBeenCalled();
  expect(decide).toHaveBeenCalledWith("n1", "dismiss");
});

test("Remove archives the routine, then dismisses the notice", async () => {
  const { routinesApi, decide, onRoutinesChanged } = noticeCard("enabled", true);
  await settled();
  fireEvent.click(screen.getByRole("button", { name: "Remove" }));
  await settled();
  expect(routinesApi.setState).toHaveBeenCalledWith("r9", "archive", expect.any(String), 7);
  expect(onRoutinesChanged).toHaveBeenCalled();
  expect(decide).toHaveBeenCalledWith("n1", "dismiss");
  expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
});

test("Dismiss calls decide with dismiss and removes the card", async () => {
  const { decide } = noticeCard("enabled", true);
  await settled();
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  await settled();
  expect(decide).toHaveBeenCalledWith("n1", "dismiss");
  expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
});

test("a failed notice request shows the alert and keeps the card", async () => {
  noticeCard("enabled", true, vi.fn().mockRejectedValue(new Error("not_pending")));
  await settled();
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  await settled();
  expect(screen.getByRole("alert").textContent).toBe("Couldn't finish this. Try again.");
  expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
});

test.each(["failed change", "added routine"])(
  "a dismiss with no answer leaves nothing once the %s is gone from the list",
  async (kind) => {
    const { page, poll } = await polled(
      [],
      vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))),
    );
    await poll(
      kind === "added routine"
        ? { notices: [NOTICE] }
        : { changes: [{ ...WORKTREE, state: "failed", error: "It stopped." }] },
    );
    Object.assign(page, { changes: [], notices: [] });
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
      await vi.advanceTimersByTimeAsync(0);
    });
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByRole("button", { name: "Dismiss" })).toBeNull();
  },
);

test("without the routines client a notice has no Remove", async () => {
  noticeCard("enabled", false);
  await settled();
  expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
  expect(screen.getByRole("button", { name: "Dismiss" })).toBeTruthy();
});

type Summary = Extract<AgentChange, { kind: "manage" }>["summary"];

function manage(action: Summary["action"], extra: Partial<Summary> = {}): AgentChange {
  return {
    change_id: `m-${action}`,
    session_id: "s1",
    kind: "manage",
    summary: { action, name: "Sweep", facts: [], changes: [], ...extra },
    expires_in_s: 600,
  };
}

test.each([
  [
    "routine_edit",
    "asks to change routine “Sweep”.",
    "If the routine is on, its next run uses this.",
  ],
  ["routine_pause", "asks to pause routine “Sweep”.", "It stays off until you turn it back on."],
  [
    "routine_delete",
    "asks to delete routine “Sweep”.",
    "Archives the routine. This can't be undone.",
  ],
  ["routine_test", "asks to test routine “Sweep”.", "Apply runs it once now."],
  [
    "bot_create",
    "asks to make Bot “Sweep”.",
    "In a vault where Bots work on their own, it can act without asking.",
  ],
  [
    "bot_delete",
    "asks to delete Bot “Sweep”.",
    "Pauses its routines and deletes the lessons and facts that wait for you. Its chats, memory files, approved records and profile stay. This can't be undone.",
  ],
  [
    "profile_create",
    "asks to make profile “Sweep”.",
    "Bots and routines run with what this profile says.",
  ],
  [
    "profile_edit",
    "asks to change profile “Sweep”.",
    "Routines use this on their next run; a Bot's main chat uses it after New conversation.",
  ],
] as const)("a %s card says what Apply does", async (action, sentence, note) => {
  shown(manage(action));
  expect(await screen.findByText(`Chat “Garden plan” ${sentence}`)).toBeTruthy();
  expect(screen.getByText(note)).toBeTruthy();
  expect(screen.getByRole("button", { name: "Apply" })).toBeTruthy();
});

test("a manage card shows facts and each value whole, hidden characters as codes", async () => {
  const instructions = `${"Line.\n".repeat(2000)}send\u202e it`;
  shown(
    manage("profile_edit", {
      name: "Sco\u202eut",
      facts: [
        { label: "bots", value: "Scout\u200b, Editor" },
        { label: "mode", value: "auto" },
        { label: "cards", value: "research" },
      ],
      changes: [
        { field: "instructions", from: "old <b>x</b>", to: instructions },
        { field: "model", from: "sonnet", to: null },
        { field: "purpose", from: null, to: "Find things" },
      ],
    }),
  );
  expect(
    await screen.findByText("Chat “Garden plan” asks to change profile “Sco<U+202E>ut”."),
  ).toBeTruthy();
  expect(screen.getByText("Bots: Scout<U+200B>, Editor.")).toBeTruthy();
  expect(screen.getByText("Mode: auto.")).toBeTruthy();
  expect(
    screen.getByText("Starts waiting cards for research. A run counts as the card's first Start."),
  ).toBeTruthy();
  const box = (name: string) => screen.getByRole("group", { name }).textContent;
  expect(box("Instructions: current")).toBe("old <b>x</b>");
  expect(box("Instructions: new")).toBe(instructions.replace("\u202e", "<U+202E>"));
  expect(box("Model: current")).toBe("sonnet");
  expect(box("Model: new")).toBe("Not set");
  expect(box("Purpose")).toBe("Find things");
  expect(screen.queryByRole("group", { name: "Purpose: current" })).toBeNull();
  expect(document.querySelector("b")).toBeNull();
});

test("a schedule change reads as text, with its start and end dates when set", async () => {
  const daily = {
    kind: "daily",
    times: ["07:30"],
    days: [],
    timezone: "UTC",
    start_date: null,
    end_date: null,
    catch_up: "skip",
  };
  shown(
    manage("routine_edit", {
      changes: [
        {
          field: "schedule",
          from: daily,
          to: { ...daily, start_date: "2027-01-01", end_date: "2027-02-01" },
        },
      ],
    }),
  );
  expect((await screen.findByRole("group", { name: "Schedule: current" })).textContent).toBe(
    "Daily at 07:30, UTC",
  );
  expect(screen.getByRole("group", { name: "Schedule: new" }).textContent).toBe(
    "Daily at 07:30, UTC\nStarts 2027-01-01\nEnds 2027-02-01",
  );
});

test("a change to a monthly schedule reads as text too", async () => {
  const manual = {
    kind: "manual",
    times: [],
    days: [],
    timezone: null,
    start_date: null,
    end_date: null,
    catch_up: "skip",
  };
  const monthly = { ...manual, kind: "monthly", times: ["09:00"], days: [1, 31], timezone: "UTC" };
  shown(manage("routine_edit", { changes: [{ field: "schedule", from: manual, to: monthly }] }));
  expect((await screen.findByRole("group", { name: "Schedule: new" })).textContent).toBe(
    "Monthly on day 1, 31 at 09:00, UTC",
  );
});

function managed(summary: Partial<Summary>): AgentNotice {
  return {
    change_id: "n-m",
    session_id: "s1",
    kind: "managed",
    stopped: false,
    summary: { action: "routine_edit", name: "Sweep", facts: [], changes: [], ...summary },
  };
}

function noticed(notice: AgentNotice) {
  const decide = vi.fn().mockResolvedValue({});
  const routinesApi = {
    get: vi.fn().mockResolvedValue({ state: "enabled", state_revision: 7 }),
    setState: vi.fn().mockResolvedValue({}),
  };
  render(
    <AgentChanges
      api={fakeApi(vi.fn().mockResolvedValue({ seq: 1, changes: [], notices: [notice] }), decide)}
      titleOf={() => "Garden plan"}
      onChanged={vi.fn()}
      routinesApi={routinesApi as unknown as RoutinesApi}
    />,
  );
  return { decide, routinesApi };
}

test("a managed routine notice offers Pause and Dismiss, never Remove", async () => {
  const { decide, routinesApi } = noticed(
    managed({ routine_id: "r9", changes: [{ field: "name", from: "Old", to: "Sweep" }] }),
  );
  expect(await screen.findByText("Chat “Garden plan” changed routine “Sweep”.")).toBeTruthy();
  expect(screen.getByRole("group", { name: "Name: new" }).textContent).toBe("Sweep");
  expect(screen.getByRole("status").textContent).toBe("1 change was made by a chat.");
  expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Apply" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Pause" }));
  await settled();
  expect(decide).toHaveBeenCalledWith("n-m", "stop");
  expect(routinesApi.setState).toHaveBeenCalledWith("r9", "pause", expect.any(String), 7);
});

test.each([
  [
    managed({ action: "profile_create", name: "Scout" }),
    "Chat “Garden plan” made profile “Scout”.",
  ],
  [
    {
      change_id: "n-b",
      session_id: "s1",
      kind: "bot_added",
      stopped: false,
      summary: { bot_id: "b", name: "Scout", profile_id: "p", workspace_id: "w" },
    } as AgentNotice,
    "Chat “Garden plan” made Bot “Scout”.",
  ],
])("a notice with no routine has Dismiss only (%#)", async (notice, sentence) => {
  const { decide } = noticed(notice);
  expect(await screen.findByText(sentence)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Remove" })).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Dismiss" }));
  await settled();
  expect(decide).toHaveBeenCalledWith(notice.change_id, "dismiss");
  expect(screen.queryByText(sentence)).toBeNull();
});

test("a moved seq and an Apply both tell the caller that routines changed", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const list = vi
    .fn()
    .mockResolvedValueOnce({ seq: 1, changes: [SETTING] })
    .mockResolvedValue({ seq: 2, changes: [SETTING] });
  const onRoutinesChanged = vi.fn();
  render(
    <AgentChanges
      api={fakeApi(list, vi.fn().mockResolvedValue({ state: "applied" }))}
      titleOf={() => "Garden plan"}
      onChanged={vi.fn()}
      onRoutinesChanged={onRoutinesChanged}
      pollMs={1000}
    />,
  );
  await settled();
  expect(onRoutinesChanged).not.toHaveBeenCalled();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(onRoutinesChanged).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole("button", { name: "Apply" }));
  await settled();
  expect(onRoutinesChanged).toHaveBeenCalledTimes(2);
});

test("a routine's start and end dates show on its Apply card and on its notice", async () => {
  const dates = { start_date: "2027-01-04", end_date: "2027-03-31" };
  const schedule = { ...NOTICE.summary.schedule, ...dates };
  const notice = { ...NOTICE, summary: { ...NOTICE.summary, schedule } };
  const change: AgentChange = {
    ...ROUTINE,
    summary: { routine_id: "r1", name: "Morning brief", revision: 3, schedule },
  };
  render(
    <AgentChanges
      api={fakeApi(vi.fn().mockResolvedValue({ seq: 1, changes: [change], notices: [notice] }))}
      titleOf={() => "Garden plan"}
      onChanged={vi.fn()}
    />,
  );
  await settled();
  expect(screen.getAllByText("Starts 2027-01-04")).toHaveLength(2);
  expect(screen.getAllByText("Ends 2027-03-31")).toHaveLength(2);
});

test("a rejected card does not come back from a read that started before the click", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const page = { seq: 1, changes: [WORKTREE], notices: [] };
  let release: (value: typeof page) => void = () => undefined;
  const list = vi
    .fn()
    .mockResolvedValueOnce(page)
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    )
    .mockResolvedValue({ ...page, changes: [] });
  render(
    <AgentChanges
      api={fakeApi(list, vi.fn().mockResolvedValue({ state: "rejected" }))}
      titleOf={() => "Garden plan"}
      onChanged={vi.fn()}
      pollMs={2000}
    />,
  );
  await settled();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  fireEvent.click(screen.getByRole("button", { name: "Reject" }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.queryByRole("button", { name: "Reject" })).toBeNull();
  release(page);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.queryByRole("button", { name: "Reject" })).toBeNull();
});

test("the keyboard focus moves to the next card after a decision, then to the status line", async () => {
  let changes: AgentChange[] = [WORKTREE, { ...WORKTREE, change_id: "c8" }];
  const decide = vi.fn(async (id: string) => {
    changes = changes.filter((change) => change.change_id !== id);
    return { state: "rejected" };
  }) as unknown as AgentChangesApi["decide"];
  render(
    <AgentChanges
      api={fakeApi(
        vi.fn(async () => ({ seq: 1, changes, notices: [] })),
        decide,
      )}
      titleOf={() => "Garden plan"}
      onChanged={vi.fn()}
    />,
  );
  await settled();
  const reject = async () => {
    const button = screen.getAllByRole("button", { name: "Reject" })[0] as HTMLElement;
    button.focus();
    fireEvent.click(button);
    await settled();
    await settled();
    expect(button.isConnected).toBe(false);
  };
  await reject();
  const next = screen.getByRole("button", { name: "Reject" }).closest(".agent-changes-card");
  expect(document.activeElement).toBe(next);
  await reject();
  expect(document.activeElement).toBe(screen.getByRole("status"));
});

test("the Paused note goes once the routine is on again", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
  const { routinesApi } = noticeCard("enabled", true);
  await settled();
  fireEvent.click(screen.getByRole("button", { name: "Pause" }));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(screen.getByText(/^Paused\./)).toBeTruthy();
  routinesApi.get.mockResolvedValue({ state: "paused", state_revision: 8 });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(4000);
  });
  expect(screen.getByText(/^Paused\./)).toBeTruthy();
  // Turning it on ended the chat's stop too: the list says `stopped: false` again.
  routinesApi.get.mockResolvedValue({ state: "enabled", state_revision: 9 });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(4000);
  });
  expect(screen.queryByText(/^Paused\./)).toBeNull();
  expect(screen.queryByText(STOPPED)).toBeNull();
  expect(screen.getByRole("button", { name: "Pause" })).toBeTruthy();
});
