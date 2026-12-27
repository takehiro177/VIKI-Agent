import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import {
  type BotLearningApi,
  BotLearningApiError,
  type ProposalState,
  type TeamProposal,
} from "../../clients/messaging/botLearningApi";
import type { BotRow } from "../../clients/messaging/botsApi";
import { TeamLessons } from "./TeamLessons";

afterEach(cleanup);

function bot(name: string, policy: "protected" | "ordinary" | "existing_readonly" = "protected") {
  return {
    bot_id: name,
    workspace_id: "vault",
    workspace: { name: "Vault", policy, active: true },
    profile: { identity: { name }, archived: false },
  } as BotRow;
}

function item(id: string, op: TeamProposal["op"] = "lesson_add", name = "Desk"): TeamProposal {
  return {
    bot_id: name,
    proposal_id: id,
    op,
    state: "open",
    claim: `Claim ${id}`,
    target_claim: "",
    why: "Requested by the owner",
    evidence: [{ session_id: "s", quote: `Quote ${id}`, card: `kanban/${id}.md` }],
    result_id: null,
    created_at: "2026-12-12T01:00:00Z",
    decided_at: null,
  };
}

function setup(proposals: TeamProposal[], bots = [bot("Desk")]) {
  const openAll = vi
    .fn<BotLearningApi["openAll"]>()
    .mockResolvedValueOnce({ workspace_id: "vault", proposals })
    .mockResolvedValue({ workspace_id: "vault", proposals: [] });
  const decide = vi.fn<BotLearningApi["decide"]>();
  const api = {
    openAll,
    decide,
    overview: vi.fn(),
    start: vi.fn(),
    importLegacy: vi.fn(),
    untaint: vi.fn(),
  };
  return { api, workspaceId: "vault", bots, disabled: false, refresh: 0, onOpen: vi.fn() };
}

it("groups by Bot and applies the displayed additions once in sequence, counting stale replies and failures", async () => {
  const props = setup(
    [
      item("a"),
      item("b", "fact_add"),
      item("c", "record_retire"),
      item("d", "profile_add"),
      item("e", "record_supersede"),
      item("f", "lesson_add", "Writer"),
      item("g", "fact_add", "Writer"),
    ],
    [bot("Desk"), bot("Writer", "existing_readonly")],
  );
  const first = Promise.withResolvers<ProposalState>();
  props.api.decide
    .mockReturnValueOnce(first.promise)
    .mockResolvedValueOnce("stale")
    .mockRejectedValueOnce(new BotLearningApiError(409, "conflict"))
    .mockRejectedValueOnce(new BotLearningApiError(503, "unavailable"));
  const view = render(<TeamLessons {...props} />);
  await act(async () => {});
  const desk = within(screen.getByRole("list", { name: "Desk" }));
  expect(desk.getByText("Quote a")).toBeTruthy();
  expect(desk.getByText("kanban/a.md")).toBeTruthy();
  expect(desk.getAllByRole("button", { name: "Apply" })).toHaveLength(2);
  expect(desk.getAllByRole("button", { name: "Open Learning" })).toHaveLength(3);
  expect(within(screen.getByRole("list", { name: "Writer" })).getByText("Claim f")).toBeTruthy();
  const apply = screen.getByRole("button", { name: "Apply all" });
  fireEvent.click(apply);
  fireEvent.click(apply);
  expect(props.api.decide.mock.calls).toEqual([["a", "apply"]]);
  props.api.openAll.mockResolvedValue({ workspace_id: "vault", proposals: [item("new")] });
  view.rerender(<TeamLessons {...props} refresh={1} />);
  await act(async () => {
    first.resolve("applied");
  });
  expect(props.api.decide.mock.calls).toEqual([
    ["a", "apply"],
    ["b", "apply"],
    ["f", "apply"],
    ["g", "apply"],
  ]);
  expect(screen.getByRole("status").textContent).toBe("Applied 1. Out of date 2. Not applied 1.");
  expect(screen.getByText("Claim new")).toBeTruthy();
});

it("says a refused Reject left the proposal open", async () => {
  const props = setup([item("a", "lesson_add")], [bot("Desk")]);
  props.api.decide.mockRejectedValueOnce(new BotLearningApiError(503, "unavailable"));
  render(<TeamLessons {...props} />);
  await act(async () => {});
  props.api.openAll.mockResolvedValue({
    workspace_id: "vault",
    proposals: [item("a", "lesson_add")],
  });
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Reject" })));
  expect(screen.getByRole("status").textContent).toBe("Not rejected. It is still open; try again.");
  expect(screen.getByText("Claim a")).toBeTruthy();
});

it("counts an apply with no answer apart from the ones that were not applied", async () => {
  const props = setup([item("a", "lesson_add"), item("b", "fact_add")], [bot("Desk")]);
  props.api.decide
    .mockResolvedValueOnce("applied")
    .mockRejectedValueOnce(new BotLearningApiError(408, "intake_timeout"));
  render(<TeamLessons {...props} />);
  await act(async () => {});
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Apply all" })));
  expect(screen.getByRole("status").textContent).toBe(
    "Applied 1. Out of date 0. Not applied 0. No answer: 1.",
  );
});

it("opens changes on the right Bot and rejects an ordinary vault's owner fact in place", async () => {
  const props = setup(
    [item("x", "record_supersede"), item("y", "profile_add")],
    [bot("Desk", "ordinary")],
  );
  props.api.decide.mockResolvedValue("rejected");
  render(<TeamLessons {...props} />);
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "Open Learning" }));
  expect(props.onOpen).toHaveBeenCalledWith("Desk");
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Reject" })));
  expect(props.api.decide.mock.calls).toEqual([["y", "reject"]]);
  expect(props.api.openAll).toHaveBeenCalledTimes(2);
  expect(screen.queryByText("Claim y")).toBeNull();
});

it("an answer takes only its own row away, and the focus goes to the next one", async () => {
  const props = setup([item("a"), item("b"), item("c")]);
  const reread = Promise.withResolvers<Awaited<ReturnType<BotLearningApi["openAll"]>>>();
  props.api.openAll.mockReset();
  props.api.openAll
    .mockResolvedValueOnce({ workspace_id: "vault", proposals: [item("a"), item("b"), item("c")] })
    .mockReturnValueOnce(reread.promise);
  props.api.decide.mockResolvedValue("rejected");
  render(<TeamLessons {...props} />);
  await act(async () => {});
  const reject = screen.getAllByRole("button", { name: "Reject" })[1] as HTMLElement;
  reject.focus();
  await act(async () => fireEvent.click(reject));
  // Before the list is read again, and also when that read fails.
  const rows = () => screen.getAllByText(/^Claim /).map((claim) => claim.textContent);
  expect(rows()).toEqual(["Claim a", "Claim c"]);
  expect(document.activeElement?.closest("li")?.textContent).toContain("Claim c");
  await act(async () => reread.reject(new Error("offline")));
  expect(rows()).toEqual(["Claim a", "Claim c"]);
  expect(screen.getByRole("alert")).toBeTruthy();
});

it("excludes missing, archived, away and inactive Bots and disables all decisions while busy", async () => {
  const archived = bot("Archived");
  if (archived.profile) archived.profile.archived = true;
  const inactive = bot("Inactive");
  if (inactive.workspace) inactive.workspace.active = false;
  const props = setup(
    ["Missing", "Archived", "Inactive", "Away", "Desk"].map((name) =>
      item(name, "lesson_add", name),
    ),
    [
      { ...bot("Missing"), profile: null },
      archived,
      inactive,
      { ...bot("Away"), workspace_id: "elsewhere" },
      bot("Desk"),
    ],
  );
  props.api.decide.mockResolvedValue("applied");
  const view = render(<TeamLessons {...props} disabled />);
  await act(async () => {});
  expect(screen.queryByText("Claim Away")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Apply all" }));
  expect(props.api.decide).not.toHaveBeenCalled();
  view.rerender(<TeamLessons {...props} />);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Apply all" })));
  expect(props.api.decide.mock.calls).toEqual([["Desk", "apply"]]);
});

it("stops the batch on a vault switch and ignores replies for the old vault", async () => {
  const props = setup([item("a"), item("b")]);
  const first = Promise.withResolvers<ProposalState>();
  props.api.decide.mockReturnValueOnce(first.promise);
  props.api.openAll.mockResolvedValue({ workspace_id: "vault", proposals: [item("old")] });
  const view = render(<TeamLessons {...props} />);
  await act(async () => {});
  fireEvent.click(screen.getByRole("button", { name: "Apply all" }));
  view.rerender(
    <TeamLessons
      {...props}
      workspaceId="other"
      bots={[{ ...bot("Desk"), workspace_id: "other" }]}
    />,
  );
  expect(screen.queryByText("Claim a")).toBeNull();
  await act(async () => {
    first.resolve("applied");
  });
  expect(props.api.decide.mock.calls).toEqual([["a", "apply"]]);
  expect(screen.queryByText("Claim old")).toBeNull();
  expect(screen.queryByRole("status")).toBeNull();
});

it("hides an empty list, reads on refresh, retries failures and aborts old reads", async () => {
  const props = setup([]);
  props.api.openAll
    .mockRejectedValueOnce(new Error())
    .mockResolvedValueOnce({ workspace_id: "vault", proposals: [item("a")] });
  const view = render(<TeamLessons {...props} />);
  await act(async () => {});
  expect(view.container.textContent).toBe("");
  view.rerender(<TeamLessons {...props} refresh={1} />);
  await act(async () => {});
  expect(props.api.openAll.mock.calls[0]?.[0]?.aborted).toBe(true);
  expect(screen.getByRole("alert")).toBeTruthy();
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Try again" })));
  expect(screen.getByText("Claim a")).toBeTruthy();
});

it("marks the number as a floor when the server's answer is full", async () => {
  const full = Array.from({ length: 200 }, (_, index) => item(`p${index}`));
  render(<TeamLessons {...setup(full)} />);
  await act(async () => {});
  expect(screen.getByRole("heading", { name: "200+ lessons and facts wait for you" })).toBeTruthy();
});
