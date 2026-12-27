/**
 * The Work tab's pull request card: what each read state draws, that GitHub's text stays text, and
 * that the card holds at the 240px rail.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import {
  type PullCheckJson,
  type PullJson,
  type PullsApi,
  PullsApiError,
} from "../../clients/code/pullsApi";
import type { PullRead } from "../../state/projects";
import { readCss, ruleIn } from "../../testing/css";
import { pullRefusal } from "../Workbench/PullRequest";
import { MainCheckoutPull, WorkPullRequest } from "./WorkPullRequest";

afterEach(cleanup);

const WT = "11111111-1111-4111-8111-111111111111";
const URL_ = "https://github.com/o/r/pull/41";

const check = (
  name: string,
  conclusion: PullCheckJson["conclusion"],
  status: PullCheckJson["status"] = "COMPLETED",
): PullCheckJson => ({ name, kind: "check_run", status, conclusion, link: null });

const pull = (patch: Partial<PullJson> = {}): PullJson => ({
  number: 41,
  title: "Fix login redirect loop",
  url: URL_,
  state: "OPEN",
  is_draft: false,
  review_decision: "REVIEW_REQUIRED",
  head_ref_name: "viki/fix-login",
  head_ref_oid: "a".repeat(40),
  updated_at: null,
  checks: [],
  ...patch,
});

const readOf = (p: PullJson | null, over: Partial<PullRead> = {}): PullRead => ({
  status: "ok",
  refusal: null,
  byWorktree: new Map([[WT, { worktree_id: WT, pull: p, others: [], head_matches: true }]]),
  readAt: 1_000_000,
  ...over,
});

function draw(
  read: PullRead | undefined,
  extra: { onOpenUrl?: () => void; onRetry?: () => void } = {},
) {
  const onOpenUrl = extra.onOpenUrl ?? vi.fn();
  const onRetry = extra.onRetry ?? vi.fn();
  const view = render(
    <WorkPullRequest
      read={read}
      worktreeId={WT}
      nowMs={1_020_000}
      onOpenUrl={onOpenUrl}
      onRetry={onRetry}
    />,
  );
  return { view, onOpenUrl, onRetry };
}

test("draws number, title, state line, read age and the counts as text", () => {
  draw(
    readOf(
      pull({
        checks: [
          check("a", "SUCCESS"),
          check("b", "SUCCESS"),
          check("c", "FAILURE"),
          check("d", null, "IN_PROGRESS"),
        ],
      }),
    ),
  );
  expect(screen.getByText("Pull request")).toBeTruthy();
  expect(screen.getByText("read 20s ago")).toBeTruthy();
  expect(screen.getByText("#41")).toBeTruthy();
  expect(screen.getByText("Fix login redirect loop")).toBeTruthy();
  expect(screen.getByText("Open · Review required")).toBeTruthy();
  expect(screen.getByText("2 passed")).toBeTruthy();
  expect(screen.getByText("1 failed")).toBeTruthy();
  expect(screen.getByText("1 running")).toBeTruthy();
  expect(screen.getByText(/c$/)).toBeTruthy();
});

test("Open on GitHub passes the url unchanged and nothing is an anchor", () => {
  const url = "https://github.com/o/r/pull/41?x=<b>&y=1";
  const { view, onOpenUrl } = draw(readOf(pull({ url })));
  fireEvent.click(screen.getByRole("button", { name: "Open on GitHub" }));
  expect(onOpenUrl).toHaveBeenCalledWith(url);
  expect(view.container.querySelector("a")).toBeNull();
  // The card has one button only: no retry after a good read.
  expect(screen.getAllByRole("button")).toHaveLength(1);
});

test("a title with markup stays text", () => {
  const { view } = draw(readOf(pull({ title: "<img src=x onerror=alert(1)>" })));
  expect(view.container.querySelector("img")).toBeNull();
  expect(screen.getByText("<img src=x onerror=alert(1)>")).toBeTruthy();
});

test("lists five failed names, then +N more", () => {
  const names = ["n1", "n2", "n3", "n4", "n5", "n6", "n7"];
  draw(readOf(pull({ checks: names.map((n) => check(n, "FAILURE")) })));
  for (const n of names.slice(0, 5)) expect(screen.getByText(new RegExp(`${n}$`))).toBeTruthy();
  expect(screen.queryByText(/n6$/)).toBeNull();
  expect(screen.getByText("+2 more")).toBeTruthy();
});

test("exactly five failed names has no +N more", () => {
  draw(readOf(pull({ checks: ["a", "b", "c", "d", "e"].map((n) => check(n, "FAILURE")) })));
  expect(screen.queryByText(/more/)).toBeNull();
});

test("before the first answer it says loading", () => {
  draw(undefined);
  expect(screen.getByText("Pull request")).toBeTruthy();
  expect(screen.getByText("Loading…")).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});

test("gh not installed or signed out is one line", () => {
  draw({ status: "ok", refusal: "gh_missing", byWorktree: new Map(), readAt: 1_000_000 });
  expect(screen.getByText("Pull request")).toBeTruthy();
  expect(screen.getByText(pullRefusal("gh_missing"))).toBeTruthy();
  expect(screen.queryByRole("button")).toBeNull();
});

test("the panel distinguishes repository, branch and missing PR states", () => {
  const a = draw({ status: "ok", refusal: "not_github", byWorktree: new Map() });
  expect(a.view.container.textContent).toContain(pullRefusal("not_github"));
  cleanup();
  const b = draw(
    readOf(null, { byWorktree: new Map([[WT, { worktree_id: WT, error: "branch_missing" }]]) }),
  );
  expect(b.view.container.textContent).toContain(pullRefusal("branch_missing"));
  cleanup();
  const c = draw(readOf(null));
  expect(c.view.container.textContent).toContain("No pull request for this branch on GitHub.");
});

test("a failed read keeps the last good card and adds a line with Retry", () => {
  const { onRetry } = draw(readOf(pull(), { status: "failed" }));
  expect(screen.getByText("Fix login redirect loop")).toBeTruthy();
  expect(screen.getByText("The pull request couldn't be read. Try again.")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  expect(onRetry).toHaveBeenCalledTimes(1);
});

test("a failed read with nothing good shows the line and Retry only", () => {
  draw({ status: "failed", refusal: null, byWorktree: new Map() });
  expect(screen.getByText("The pull request couldn't be read. Try again.")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  expect(screen.queryByText("read 20s ago")).toBeNull();
});

test("rows hold at 240px: the title wraps, counts and glyphs do not", () => {
  const css = readCss(import.meta.url, "WorkPullRequest.css");
  expect(ruleIn(css, ".work-pr-title")).toMatch(/min-width:\s*0/);
  expect(ruleIn(css, ".work-pr-title")).toMatch(/overflow-wrap:\s*anywhere/);
  expect(ruleIn(css, ".work-pr-count")).toMatch(/white-space:\s*nowrap/);
  expect(ruleIn(css, ".work-pr-failed")).toMatch(/text-overflow:\s*ellipsis/);
  expect(ruleIn(css, ".work-pr-failed")).toMatch(/white-space:\s*nowrap/);
  expect(css).not.toMatch(/#[0-9a-fA-F]{3,8}\b|rgba?\(/);
});

test("the main checkout keeps its last pull request and its age through a failed read", async () => {
  const status = vi
    .fn<PullsApi["status"]>()
    .mockResolvedValueOnce({ pull: pull(), others: [], head_matches: true })
    .mockRejectedValueOnce(new PullsApiError("unavailable"));
  const card = (cue: string) => (
    <MainCheckoutPull
      api={{ status } as unknown as PullsApi}
      workspaceId="w1"
      shown
      cue={cue}
      nowMs={Date.now()}
      onOpenUrl={vi.fn()}
    />
  );
  const { container, rerender } = render(card("a"));
  await act(async () => {});
  expect(screen.getByText("Fix login redirect loop")).toBeTruthy();
  rerender(card("b"));
  await act(async () => {});
  expect(status).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Fix login redirect loop")).toBeTruthy();
  expect(container.querySelector(".work-pr-age")).not.toBeNull();
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
});
