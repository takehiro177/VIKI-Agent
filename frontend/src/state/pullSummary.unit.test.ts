// @vitest-environment node
import { describe, expect, test } from "vitest";
import type { PullCheckJson, PullJson } from "../clients/code/pullsApi";
import { prFacts } from "./pullFacts";
import { pullSummary } from "./pullSummary";

const check = (
  name: string,
  conclusion: PullCheckJson["conclusion"],
  status: PullCheckJson["status"] = "COMPLETED",
): PullCheckJson => ({ name, kind: "check_run", status, conclusion, link: null });

const pull = (patch: Partial<PullJson> = {}): PullJson => ({
  number: 41,
  title: "Fix login redirect loop",
  url: "https://github.com/o/r/pull/41",
  state: "OPEN",
  is_draft: false,
  review_decision: null,
  head_ref_name: "viki/fix-login",
  head_ref_oid: "a".repeat(40),
  updated_at: null,
  checks: [],
  ...patch,
});

describe("pullSummary", () => {
  test("state line is the state, plus the review decision when set", () => {
    expect(pullSummary(pull()).stateLine).toBe("Open");
    expect(pullSummary(pull({ state: "MERGED" })).stateLine).toBe("Merged");
    expect(pullSummary(pull({ review_decision: "REVIEW_REQUIRED" })).stateLine).toBe(
      "Open · Review required",
    );
  });

  test("an open draft says Draft; one closed as a draft says Closed", () => {
    expect(pullSummary(pull({ is_draft: true, review_decision: "APPROVED" })).stateLine).toBe(
      "Draft · Approved",
    );
    expect(pullSummary(pull({ is_draft: true, state: "CLOSED" })).stateLine).toBe("Closed");
  });

  test("counts passed, failed and running checks", () => {
    const s = pullSummary(
      pull({
        checks: [
          check("a", "SUCCESS"),
          check("b", "SUCCESS"),
          check("c", "FAILURE"),
          check("d", "TIMED_OUT"),
          check("e", null, "IN_PROGRESS"),
          check("f", null, "QUEUED"),
          check("g", "PENDING"),
          check("h", "EXPECTED"),
          check("i", "SKIPPED"),
          check("j", "NEUTRAL"),
          check("k", null, "COMPLETED"),
        ],
      }),
    );
    expect(s.passed).toBe(2);
    expect(s.failed).toBe(2);
    expect(s.running).toBe(4);
    expect(s.failedNames).toEqual(["c", "d"]);
  });

  test("no checks is all zero", () => {
    expect(pullSummary(pull())).toMatchObject({
      passed: 0,
      failed: 0,
      running: 0,
      failedNames: [],
    });
  });
});

test("the card includes a stale check while the main action waits", () => {
  const current = pull({
    checks: [check("a", "SUCCESS"), check("b", "SUCCESS"), check("c", "STALE")],
  });
  const facts = prFacts({ pull: current, others: [], head_matches: true });
  expect(facts).toMatchObject({ read: "ok", pull: { checks: "pending" } });
  expect(pullSummary(current)).toMatchObject({ passed: 2, running: 1, failed: 0 });
});
