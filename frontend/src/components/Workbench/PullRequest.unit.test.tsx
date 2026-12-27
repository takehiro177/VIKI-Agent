import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { WorkspaceJson } from "../../clients/app/shellApi";
import {
  type PullCheckJson,
  type PullCommentsJson,
  type PullJson,
  type PullStatusJson,
  type PullsApi,
  PullsApiError,
} from "../../clients/code/pullsApi";
import type { ReviewApi, ReviewJson } from "../../clients/code/reviewApi";
import { prFacts } from "../../state/pullFacts";
import { noteWorktree, resetRoots } from "../../state/sessionRoots";
import { GH_INSTALL_URL } from "./Issues";
import {
  checkWords,
  failuresDraft,
  PullRequest,
  pullDraft,
  pullRefusal,
  type ReviewPulls,
  sendRefusal,
} from "./PullRequest";
import { Review } from "./Review";

const W = "00000000-0000-4000-8000-0000000000a1";
const TREE = "00000000-0000-4000-8000-0000000000b1";
const CHAT = "00000000-0000-4000-8000-0000000000c1";
const CHAT_2 = "00000000-0000-4000-8000-0000000000c2";
const HEAD = "1111111111111111111111111111111111111111";
const URL_12 = "https://github.com/o/r/pull/12";
const RUN = "https://github.com/o/r/actions/runs/5/job/6";

afterEach(() => {
  cleanup();
  resetRoots();
  vi.restoreAllMocks();
});

const check = (over: Partial<PullCheckJson> = {}): PullCheckJson => ({
  name: "build",
  kind: "check_run",
  status: "COMPLETED",
  conclusion: "SUCCESS",
  link: RUN,
  ...over,
});
const pull = (over: Partial<PullJson> = {}): PullJson => ({
  number: 12,
  title: "Add the thing",
  url: URL_12,
  state: "OPEN",
  is_draft: false,
  review_decision: null,
  head_ref_name: "viki/thing",
  head_ref_oid: HEAD,
  updated_at: null,
  checks: [],
  ...over,
});
const status = (over: Partial<PullStatusJson> = {}): PullStatusJson => ({
  pull: pull(),
  others: [],
  head_matches: true,
  ...over,
});
const talk = (over: Partial<PullCommentsJson> = {}): PullCommentsJson => ({
  reviews: [],
  comments: [],
  line_comments: [],
  cut: false,
  ...over,
});
const full = (statusOver: Partial<PullStatusJson> = {}, talkOver: Partial<PullCommentsJson> = {}) =>
  ({ ...status(statusOver), ...talk(talkOver) }) as PullStatusJson & PullCommentsJson;

const ALICE = {
  author: "alice",
  state: "CHANGES_REQUESTED",
  body: "Please split it.\nThanks.\n",
  submitted_at: null,
} as const;
const BOB_LINE = {
  path: "src/a.ts",
  line: 4,
  author: "bob",
  body: "Off by one.",
  created_at: null,
  url: `${URL_12}#discussion_r1`,
};
const CAROL = {
  author: "carol",
  body: "Looks close.",
  created_at: null,
  url: `${URL_12}#issuecomment-2`,
};

/** Every section: a review, a line comment, a conversation comment and a failed check. */
const EVERYTHING = [
  "GitHub pull request #12: Add the thing",
  URL_12,
  "",
  "Review comments and failed checks, from GitHub (written by others, not by you):",
  "",
  "Review by alice (changes requested):",
  "> Please split it.",
  "> Thanks.",
  "",
  "src/a.ts:4, bob:",
  "> Off by one.",
  "",
  "Comment by carol:",
  "> Looks close.",
  "",
  "Failed checks:",
  `- test: ${RUN}`,
  "",
  "",
].join("\n");

function pullsApi(over: Partial<PullsApi> = {}): PullsApi {
  return {
    status: vi.fn(async () => status()),
    comments: vi.fn(async () =>
      full(
        { pull: pull({ checks: [check(), check({ name: "test", conclusion: "FAILURE" })] }) },
        { reviews: [ALICE], line_comments: [BOB_LINE], comments: [CAROL] },
      ),
    ),
    project: vi.fn(async () => ({ workspace_id: "", worktrees: [] })),
    ...over,
  };
}

function reviewPulls(
  api: PullsApi,
  chats: { session_id: string; title: string }[] = [],
  onSendToChat: ReviewPulls["onSendToChat"] = vi.fn(async () => null),
): ReviewPulls {
  return { api, chatsIn: vi.fn(() => chats), onSendToChat };
}

const refused = (code: string) => async () => {
  throw new PullsApiError(code);
};

async function settled() {
  await act(async () => {
    for (let i = 0; i < 6; i++) await Promise.resolve();
  });
}

async function mount(pulls: ReviewPulls, options: { shown?: boolean; reloadKey?: number } = {}) {
  const onOpenUrl = vi.fn();
  const view = (shown: boolean, reloadKey: number) => (
    <PullRequest
      pulls={pulls}
      workspaceId={W}
      worktreeId={TREE}
      shown={shown}
      reloadKey={reloadKey}
      onOpenUrl={onOpenUrl}
    />
  );
  const { rerender } = render(view(options.shown ?? true, options.reloadKey ?? 0));
  await settled();
  return {
    onOpenUrl,
    rerender: async (shown: boolean, reloadKey: number) => {
      rerender(view(shown, reloadKey));
      await settled();
    },
  };
}

const block = () => within(screen.getByRole("region", { name: "Pull request" }));
const send = async () => {
  fireEvent.click(screen.getByRole("button", { name: "Send to chat" }));
  await settled();
};

describe("the pull request", () => {
  test("shows its number and title as a link, its state, draft and review decision", async () => {
    const api = pullsApi({
      status: vi.fn(async () =>
        status({ pull: pull({ is_draft: true, review_decision: "APPROVED" }) }),
      ),
    });
    const { onOpenUrl } = await mount(reviewPulls(api));
    expect(api.status).toHaveBeenCalledWith(W, TREE, expect.anything());
    fireEvent.click(block().getByRole("button", { name: "#12 Add the thing" }));
    expect(onOpenUrl).toHaveBeenCalledWith(URL_12);
    expect(block().getByText("Open")).toBeTruthy();
    expect(block().getByText("Draft")).toBeTruthy();
    expect(block().getByText("Approved")).toBeTruthy();
    expect(block().queryByText("This pull request's head is not this commit.")).toBeNull();
    expect(block().getByText("No checks on GitHub.")).toBeTruthy();
  });

  test.each([
    ["CLOSED", "CHANGES_REQUESTED", "Closed", "Changes requested"],
    ["MERGED", "REVIEW_REQUIRED", "Merged", "Review required"],
  ] as const)(
    "state %s and decision %s in words",
    async (state, decision, stateWords, decisionWords) => {
      const api = pullsApi({
        status: vi.fn(async () => status({ pull: pull({ state, review_decision: decision }) })),
      });
      await mount(reviewPulls(api));
      expect(block().getByText(stateWords)).toBeTruthy();
      expect(block().getByText(decisionWords)).toBeTruthy();
      expect(block().queryByText("Draft")).toBeNull();
    },
  );

  test("says when its head is not this commit, and names the other pull requests", async () => {
    const api = pullsApi({
      status: vi.fn(async () => status({ head_matches: false, others: [10, 9] })),
    });
    await mount(reviewPulls(api));
    expect(block().getByText("This pull request's head is not this commit.")).toBeTruthy();
    expect(block().getByText("Other pull requests from this branch: #10, #9")).toBeTruthy();
  });

  test("lists each check with its result in words, a mark and its link", async () => {
    const checks = [
      check({ name: "lint" }),
      check({ name: "test", conclusion: "FAILURE" }),
      check({ name: "e2e", status: "IN_PROGRESS", conclusion: null, link: null }),
      check({ name: "deploy", status: "QUEUED", conclusion: null }),
      check({ name: "docs", conclusion: "TIMED_OUT" }),
      check({ name: "skip", conclusion: "SKIPPED" }),
    ];
    const api = pullsApi({ status: vi.fn(async () => status({ pull: pull({ checks }) })) });
    const { onOpenUrl } = await mount(reviewPulls(api));
    const rows = block()
      .getAllByRole("listitem")
      .filter((row) => row.classList.contains("review-pull-check"));
    expect(rows.map((row) => row.textContent)).toEqual([
      "lintPassedDetails",
      "testFailedDetails",
      "e2eRunning",
      "deployWaitingDetails",
      "docsTimed outDetails",
      "skipSkippedDetails",
    ]);
    expect(
      rows.map((row) => row.querySelector(".review-pull-mark .ico")?.getAttribute("data-icon")),
    ).toEqual(["check", "close", "statusTodo", "statusTodo", "close", "dash"]);
    expect(rows[1]?.className).toContain("is-failed");
    fireEvent.click(block().getByRole("button", { name: "Open test on GitHub" }));
    expect(onOpenUrl).toHaveBeenCalledWith(RUN);
  });

  test("a STALE check is drawn as pending, as the summary's own pending set counts it", async () => {
    const withStale = status({
      pull: pull({ checks: [check({ name: "old-run", conclusion: "STALE", link: null })] }),
    });
    const facts = prFacts(withStale);
    expect(facts.read === "ok" && facts.pull?.checks).toBe("pending");
    await mount(reviewPulls(pullsApi({ status: vi.fn(async () => withStale) })));
    const row = block()
      .getAllByRole("listitem")
      .find((li) => li.classList.contains("review-pull-check"));
    expect(row?.className).toContain("is-pending");
    expect(row?.querySelector(".review-pull-mark .ico")?.getAttribute("data-icon")).toBe(
      "statusTodo",
    );
  });

  test("a branch with no pull request says so and offers no Send to chat", async () => {
    const api = pullsApi({ status: vi.fn(async () => status({ pull: null })) });
    await mount(reviewPulls(api));
    expect(block().getByText("No pull request for this branch on GitHub.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Send to chat" })).toBeNull();
  });

  test.each([
    ["not_github", "This folder's branch doesn't push to a github.com repository."],
    [
      "gh_signed_out",
      "The GitHub CLI (gh) isn't signed in. Run gh auth login in a terminal, then select Refresh.",
    ],
    ["gh_failed", "The GitHub CLI (gh) couldn't read the pull request. Try again later."],
    ["gh_timeout", "GitHub didn't answer in time. Try again later."],
    ["gh_invalid_output", "The GitHub CLI (gh) gave an answer VIKI Agent can't read."],
    ["overloaded", "VIKI Agent is already reading from GitHub. Try again in a moment."],
    ["invalid_query", "The pull request couldn't be read. Try again."],
    ["unavailable", "The pull request couldn't be read. Try again."],
    ["unknown_worktree", "This worktree is gone. Choose another checkout."],
  ])("the refusal %s in words", async (code, words) => {
    expect(pullRefusal(code)).toBe(words);
    await mount(reviewPulls(pullsApi({ status: vi.fn(refused(code)) })));
    expect(block().getByRole("alert").textContent).toBe(words);
    expect(screen.queryByRole("button", { name: "Get the GitHub CLI" })).toBeNull();
  });

  test("the words for a draft that could not be placed in a chat", () => {
    expect(sendRefusal("too_long")).toBe("That chat's message box has no room for this text.");
    expect(sendRefusal("draft_busy")).toBe(
      "That chat's message box is busy. Wait until it is saved or sent, then try again.",
    );
  });

  test("gh_missing offers the GitHub CLI's install page", async () => {
    const { onOpenUrl } = await mount(
      reviewPulls(pullsApi({ status: vi.fn(refused("gh_missing")) })),
    );
    expect(block().getByRole("alert").textContent).toBe(
      "The GitHub CLI (gh) isn't installed. Install it, then sign in by running gh auth login in a terminal.",
    );
    fireEvent.click(screen.getByRole("button", { name: "Get the GitHub CLI" }));
    expect(onOpenUrl).toHaveBeenCalledWith(GH_INSTALL_URL);
  });

  test("reads nothing while hidden, once when shown, and again on a new reload key", async () => {
    const api = pullsApi();
    const { rerender } = await mount(reviewPulls(api), { shown: false });
    expect(api.status).not.toHaveBeenCalled();
    await rerender(true, 0);
    expect(api.status).toHaveBeenCalledTimes(1);
    await rerender(true, 0);
    expect(api.status).toHaveBeenCalledTimes(1);
    await rerender(true, 1);
    expect(api.status).toHaveBeenCalledTimes(2);
    expect(api.comments).not.toHaveBeenCalled();
  });

  test("check words cover a check with neither status nor conclusion", () => {
    expect(checkWords(check({ status: null, conclusion: null }))).toBe("No result");
    expect(checkWords(check({ conclusion: "STARTUP_FAILURE" }))).toBe("Failed to start");
  });
});

describe("the text Send to chat builds", () => {
  test("holds each section, in order, and ends with a blank line", () => {
    const text = pullDraft(
      pull({ checks: [check(), check({ name: "test", conclusion: "FAILURE" })] }),
      talk({ reviews: [ALICE], line_comments: [BOB_LINE], comments: [CAROL] }),
    );
    expect(text).toBe(EVERYTHING);
  });

  test("leaves out empty sections, names an unknown author and a comment on a whole file", () => {
    const text = pullDraft(
      pull(),
      talk({
        reviews: [{ author: null, state: null, body: "Fine.", submitted_at: null }],
        line_comments: [{ ...BOB_LINE, line: null, author: null }],
      }),
    );
    expect(text).toBe(
      [
        "GitHub pull request #12: Add the thing",
        URL_12,
        "",
        "Review comments and failed checks, from GitHub (written by others, not by you):",
        "",
        "Review by someone:",
        "> Fine.",
        "",
        "src/a.ts, someone:",
        "> Off by one.",
        "",
        "",
      ].join("\n"),
    );
  });

  test("lists only failed checks, without a link when there is none, and adds the cut line", () => {
    const checks = [
      check({ name: "ok" }),
      check({ name: "slow", conclusion: "TIMED_OUT", link: null }),
      check({ name: "stopped", conclusion: "CANCELLED" }),
      check({ name: "boot", conclusion: "STARTUP_FAILURE" }),
      check({ name: "gate", conclusion: "ACTION_REQUIRED" }),
      check({ name: "status", kind: "status", conclusion: "ERROR" }),
      check({ name: "skipped", conclusion: "SKIPPED" }),
      check({ name: "neutral", conclusion: "NEUTRAL" }),
      check({ name: "waiting", status: "QUEUED", conclusion: null }),
    ];
    const text = pullDraft(pull({ checks }), talk({ cut: true }));
    expect(text).toBe(
      [
        "GitHub pull request #12: Add the thing",
        URL_12,
        "",
        "Review comments and failed checks, from GitHub (written by others, not by you):",
        "",
        "Failed checks:",
        "- slow",
        `- stopped: ${RUN}`,
        `- boot: ${RUN}`,
        `- gate: ${RUN}`,
        `- status: ${RUN}`,
        "",
        "Only part of the comments is quoted above; the rest is on GitHub.",
        "",
        "",
      ].join("\n"),
    );
  });

  test("is null with no comment and no failed check; an empty review body is no comment", () => {
    expect(pullDraft(pull({ checks: [check()] }), talk())).toBeNull();
    expect(
      pullDraft(
        pull(),
        talk({ reviews: [{ author: "dan", state: "APPROVED", body: "  \n", submitted_at: null }] }),
      ),
    ).toBeNull();
  });
});

describe("the text Send failures to chat builds", () => {
  test("holds the heading and the failed checks only, and ends with a blank line", () => {
    const text = failuresDraft(
      pull({ checks: [check(), check({ name: "test", conclusion: "FAILURE" })] }),
    );
    expect(text).toBe(
      [
        "GitHub pull request #12: Add the thing",
        URL_12,
        "",
        "Review comments and failed checks, from GitHub (written by others, not by you):",
        "",
        "Failed checks:",
        `- test: ${RUN}`,
        "",
        "",
      ].join("\n"),
    );
  });

  test("is null when no check failed", () => {
    expect(failuresDraft(pull({ checks: [check(), check({ conclusion: null })] }))).toBeNull();
  });

  // Both read the one failed set in `state/pullFacts.ts`; this pins that they agree.
  test.each([
    "SUCCESS",
    "FAILURE",
    "NEUTRAL",
    "CANCELLED",
    "SKIPPED",
    "TIMED_OUT",
    "ACTION_REQUIRED",
    "STALE",
    "STARTUP_FAILURE",
    "PENDING",
    "ERROR",
    "EXPECTED",
  ] as const)("%s is failed here exactly when the facts call it failed", (conclusion) => {
    const checks = [check({ conclusion })];
    const facts = prFacts({ pull: pull({ checks }), others: [], head_matches: true });
    const failedInFacts = facts.read === "ok" && facts.pull?.checks === "failed";
    expect(failuresDraft(pull({ checks })) !== null).toBe(failedInFacts);
  });
});

describe("Send to chat", () => {
  test("with one chat in the worktree, reads the comments and puts the text there", async () => {
    const api = pullsApi();
    const onSendToChat = vi.fn(async () => null);
    const pulls = reviewPulls(api, [{ session_id: CHAT, title: "Fix the thing" }], onSendToChat);
    await mount(pulls);
    await send();
    expect(api.comments).toHaveBeenCalledWith(W, TREE, expect.anything());
    expect(pulls.chatsIn).toHaveBeenCalledWith(TREE);
    expect(onSendToChat).toHaveBeenCalledTimes(1);
    expect(onSendToChat).toHaveBeenCalledWith({ session_id: CHAT }, EVERYTHING);
    expect(screen.getByRole("status").textContent).toBe(
      "The review is in the chat's message box. Nothing is sent until you send it.",
    );
  });

  test("with no chat in the worktree, starts one rooted in it with the text", async () => {
    const onSendToChat = vi.fn(async () => null);
    await mount(reviewPulls(pullsApi(), [], onSendToChat));
    await send();
    expect(onSendToChat).toHaveBeenCalledWith({ workspace_id: W, worktree_id: TREE }, EVERYTHING);
  });

  test("with several chats, offers their titles and puts the text in the one chosen", async () => {
    const onSendToChat = vi.fn(async () => null);
    const chats = [
      { session_id: CHAT, title: "Fix the thing" },
      { session_id: CHAT_2, title: "<b>Other</b>" },
    ];
    await mount(reviewPulls(pullsApi(), chats, onSendToChat));
    await send();
    expect(onSendToChat).not.toHaveBeenCalled();
    const chooser = within(
      screen.getByRole("group", { name: "Choose the chat to send the review to" }),
    );
    // A title is text, never markup.
    expect(chooser.getByRole("button", { name: "<b>Other</b>" })).toBeTruthy();
    fireEvent.click(chooser.getByRole("button", { name: "<b>Other</b>" }));
    await settled();
    expect(onSendToChat).toHaveBeenCalledWith({ session_id: CHAT_2 }, EVERYTHING);
    expect(screen.queryByRole("group")).toBeNull();
  });

  test("Cancel closes the chooser and puts nothing anywhere", async () => {
    const onSendToChat = vi.fn(async () => null);
    const chats = [
      { session_id: CHAT, title: "One" },
      { session_id: CHAT_2, title: "Two" },
    ];
    await mount(reviewPulls(pullsApi(), chats, onSendToChat));
    await send();
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("group")).toBeNull();
    expect(screen.getByRole("button", { name: "Send to chat" })).toBeTruthy();
    expect(onSendToChat).not.toHaveBeenCalled();
  });

  test("with nothing to send, says so and changes nothing", async () => {
    const api = pullsApi({
      comments: vi.fn(async () => full({ pull: pull({ checks: [check()] }) })),
    });
    const onSendToChat = vi.fn(async () => null);
    const pulls = reviewPulls(api, [{ session_id: CHAT, title: "One" }], onSendToChat);
    await mount(pulls);
    await send();
    expect(screen.getByRole("status").textContent).toBe(
      "There are no review comments or failed checks to send.",
    );
    expect(onSendToChat).not.toHaveBeenCalled();
    expect(pulls.chatsIn).not.toHaveBeenCalled();
  });

  test.each([
    [
      "draft_busy",
      "That chat's message box is busy. Wait until it is saved or sent, then try again.",
    ],
    ["too_long", "That chat's message box has no room for this text."],
  ])("a %s refusal from the chat is shown", async (code, words) => {
    const onSendToChat = vi.fn(async () => code);
    await mount(reviewPulls(pullsApi(), [{ session_id: CHAT, title: "One" }], onSendToChat));
    await send();
    expect(screen.getByRole("alert").textContent).toBe(words);
    expect(screen.getByRole("status").textContent).toBe("");
    expect(screen.getByRole("button", { name: "Send to chat" })).toBeTruthy();
  });

  test("a refused read is shown and asks no chat", async () => {
    const onSendToChat = vi.fn(async () => null);
    const pulls = reviewPulls(
      pullsApi({ comments: vi.fn(refused("gh_timeout")) }),
      [{ session_id: CHAT, title: "One" }],
      onSendToChat,
    );
    await mount(pulls);
    await send();
    expect(screen.getByRole("alert").textContent).toBe(
      "GitHub didn't answer in time. Try again later.",
    );
    expect(onSendToChat).not.toHaveBeenCalled();
  });

  test("a text over the draft cap is refused before any chat is asked", async () => {
    const long = "x".repeat(1_100_000);
    const api = pullsApi({
      comments: vi.fn(async () => full({}, { comments: [{ ...CAROL, body: long }] })),
    });
    const onSendToChat = vi.fn(async () => null);
    await mount(reviewPulls(api, [], onSendToChat));
    await send();
    expect(screen.getByRole("alert").textContent).toBe(
      "That chat's message box has no room for this text.",
    );
    expect(onSendToChat).not.toHaveBeenCalled();
  });
});

describe("in Review", () => {
  const folder = {
    workspace_id: W,
    kind: "code",
    name: "Alpha",
    policy: "ordinary",
    policy_revision: 3,
    root_physical_id: "1:2",
    root: "x",
    root_available: true,
  } as WorkspaceJson;
  const review = (over: Partial<ReviewJson> = {}): ReviewJson => ({
    workspace_id: W,
    worktree_id: TREE,
    branch: "viki/thing",
    head_oid: HEAD,
    in_progress: false,
    entries: [],
    truncated: false,
    remote: "origin",
    remote_state: "ready",
    remote_oid: HEAD,
    pull_request_url: "https://github.com/o/r/compare/main...viki/thing?quick_pull=1",
    integration: null,
    ...over,
  });
  const reviewApi = (answer: ReviewJson): ReviewApi =>
    ({ review: vi.fn(async () => answer) }) as unknown as ReviewApi;

  function show(pulls: ReviewPulls, answer: ReviewJson, shown: boolean) {
    noteWorktree({
      worktree_id: TREE,
      workspace_id: W,
      branch: "viki/thing",
      base_oid: HEAD,
      path: "area/thing",
      state: "ready",
      created_at: "2026-11-20T08:00:00Z",
      updated_at: "2026-11-20T08:00:00Z",
    });
    const api = reviewApi(answer);
    const view = (on: boolean, paused = false) => (
      <Review
        api={api}
        folder={folder}
        initialWorktree={answer.worktree_id}
        onOpenUrl={vi.fn()}
        pulls={pulls}
        shown={on}
        paused={paused}
      />
    );
    const { rerender } = render(view(shown));
    return {
      api,
      rerender: (on: boolean, paused = false) => rerender(view(on, paused)),
    };
  }

  test("a worktree's push panel reads the pull request only once Review shows, and on Refresh", async () => {
    const api = pullsApi();
    const { rerender } = show(reviewPulls(api), review(), false);
    await settled();
    expect(api.status).not.toHaveBeenCalled();
    rerender(true);
    await settled();
    expect(api.status).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "#12 Add the thing" })).toBeTruthy();
    // The page link stays as it was.
    expect(screen.getByRole("button", { name: "Open pull request page" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await settled();
    expect(api.status).toHaveBeenCalledTimes(2);
    expect(api.comments).not.toHaveBeenCalled();
  });

  test("the end of a chat's turn reads the pull request again, a hidden tab's return once", async () => {
    const api = pullsApi();
    const { rerender } = show(reviewPulls(api), review(), true);
    await settled();
    expect(api.status).toHaveBeenCalledTimes(1);
    rerender(true, true);
    await settled();
    rerender(true, false);
    await settled();
    expect(api.status).toHaveBeenCalledTimes(2);
    rerender(false);
    await settled();
    rerender(true);
    await settled();
    expect(api.status).toHaveBeenCalledTimes(3);
  });

  test("with no pull request the page link stays beside the words", async () => {
    show(
      reviewPulls(pullsApi({ status: vi.fn(async () => status({ pull: null })) })),
      review(),
      true,
    );
    await settled();
    expect(screen.getByText("No pull request for this branch on GitHub.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Open pull request page" })).toBeTruthy();
  });

  test("the folder's own checkout shows no pull request block and reads nothing", async () => {
    const api = pullsApi();
    show(reviewPulls(api), review({ worktree_id: null }), true);
    await settled();
    expect(screen.queryByRole("region", { name: "Pull request" })).toBeNull();
    expect(api.status).not.toHaveBeenCalled();
  });
});

test("a second read says it is loading beside what the last one said", async () => {
  const read = vi
    .fn()
    .mockResolvedValueOnce(status())
    .mockReturnValue(new Promise<PullStatusJson>(() => {}));
  const view = await mount(reviewPulls(pullsApi({ status: read })));
  expect(screen.queryByText("Loading…")).toBeNull();
  await view.rerender(true, 1);
  expect(screen.getByText("Loading…")).toBeTruthy();
  expect(block().getByRole("button", { name: /Add the thing/ })).toBeTruthy();
});

describe("Send to chat that is off says why", () => {
  test("while the text is being put in the chat", async () => {
    const pulls = reviewPulls(
      pullsApi(),
      [],
      vi.fn(() => new Promise<never>(() => {})),
    );
    await mount(pulls);
    await send();
    const button = screen.getByRole("button", { name: "Send to chat" });
    expect(button.getAttribute("title")).toBe("Wait until the text is in the chat.");
  });
});
