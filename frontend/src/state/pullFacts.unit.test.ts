// @vitest-environment node
import { describe, expect, test } from "vitest";
import type { PullCheckJson, PullJson, PullStatusJson } from "../clients/code/pullsApi";
import { prFacts, prFactsOfRefusal } from "./pullFacts";

const OID = "a".repeat(40);

const check = (
  conclusion: PullCheckJson["conclusion"],
  status: PullCheckJson["status"] = "COMPLETED",
): PullCheckJson => ({ name: "ci", kind: "check_run", status, conclusion, link: null });

const pull = (patch: Partial<PullJson> = {}): PullJson => ({
  number: 41,
  title: "Fix login",
  url: "https://github.com/o/r/pull/41",
  state: "OPEN",
  is_draft: false,
  review_decision: "APPROVED",
  head_ref_name: "viki/fix-login",
  head_ref_oid: OID,
  updated_at: null,
  checks: [],
  mergeable: "MERGEABLE",
  merge_state: "CLEAN",
  base_ref_name: "main",
  ...patch,
});

const status = (patch: Partial<PullJson> = {}, headMatches = true): PullStatusJson => ({
  pull: pull(patch),
  others: [],
  head_matches: headMatches,
});

const okPull = (s: PullStatusJson) => {
  const facts = prFacts(s);
  if (facts.read !== "ok" || facts.pull === null) throw new Error("expected a pull request");
  return facts.pull;
};

describe("prFacts", () => {
  test("no pull request reads as ok with no pull", () => {
    expect(prFacts({ pull: null, others: [], head_matches: false })).toEqual({
      read: "ok",
      pull: null,
    });
  });

  test("a clean open pull request carries every field", () => {
    expect(prFacts(status())).toEqual({
      read: "ok",
      pull: {
        number: 41,
        state: "open",
        draft: false,
        headMatches: true,
        headOid: OID,
        title: "Fix login",
        base: "main",
        checks: "passed",
        noChecks: true,
        review: "approved",
        mergeable: "yes",
        mergeState: "clean",
        url: "https://github.com/o/r/pull/41",
      },
    });
  });

  test.each([
    ["OPEN", "open"],
    ["CLOSED", "closed"],
    ["MERGED", "merged"],
  ] as const)("state %s", (json, want) => {
    expect(okPull(status({ state: json })).state).toBe(want);
  });

  test("the draft flag and the head match come through", () => {
    const p = okPull(status({ is_draft: true }, false));
    expect(p.draft).toBe(true);
    expect(p.headMatches).toBe(false);
  });

  test.each([
    ["APPROVED", "approved"],
    ["CHANGES_REQUESTED", "changes_requested"],
    ["REVIEW_REQUIRED", "required"],
    [null, "none"],
  ] as const)("review %s", (json, want) => {
    expect(okPull(status({ review_decision: json })).review).toBe(want);
  });

  test.each([
    ["MERGEABLE", "yes"],
    ["CONFLICTING", "conflicting"],
    ["UNKNOWN", "unknown"],
    [null, "unknown"],
  ] as const)("mergeable %s", (json, want) => {
    expect(okPull(status({ mergeable: json })).mergeable).toBe(want);
  });

  test.each([
    ["BEHIND", "behind"],
    ["BLOCKED", "blocked"],
    ["CLEAN", "clean"],
    ["DIRTY", "other"],
    ["DRAFT", "other"],
    ["HAS_HOOKS", "other"],
    ["UNKNOWN", "other"],
    ["UNSTABLE", "other"],
    [null, "other"],
  ] as const)("merge state %s", (json, want) => {
    expect(okPull(status({ merge_state: json })).mergeState).toBe(want);
  });

  test("an older server's answer, without the three later fields, reads as unknown", () => {
    const old = status();
    if (old.pull === null) throw new Error("fixture");
    delete old.pull.mergeable;
    delete old.pull.merge_state;
    delete old.pull.base_ref_name;
    const p = okPull(old);
    expect(p.mergeable).toBe("unknown");
    expect(p.mergeState).toBe("other");
    expect(p.base).toBeNull();
  });

  test("a server that answers a null base keeps it null", () => {
    expect(okPull(status({ base_ref_name: null })).base).toBeNull();
  });

  describe("checks", () => {
    const checks = (...rows: PullCheckJson[]) => okPull(status({ checks: rows })).checks;

    test("none counts as passed, and is told apart from passed ones", () => {
      expect(checks()).toBe("passed");
      expect(okPull(status({ checks: [] })).noChecks).toBe(true);
      expect(okPull(status({ checks: [check("SUCCESS")] })).noChecks).toBeUndefined();
    });
    test.each(["SUCCESS", "NEUTRAL", "SKIPPED"] as const)("%s passes", (c) => {
      expect(checks(check(c))).toBe("passed");
    });
    test.each([
      "FAILURE",
      "TIMED_OUT",
      "CANCELLED",
      "STARTUP_FAILURE",
      "ACTION_REQUIRED",
      "ERROR",
    ] as const)("%s fails", (c) => {
      expect(checks(check(c))).toBe("failed");
    });
    test.each(["PENDING", "EXPECTED", "STALE"] as const)("%s is pending", (c) => {
      expect(checks(check(c))).toBe("pending");
    });
    test("an unfinished run is pending", () => {
      expect(checks(check(null, "IN_PROGRESS"))).toBe("pending");
      expect(checks(check(null, "QUEUED"))).toBe("pending");
      expect(checks(check(null, null))).toBe("pending");
    });
    test("one failure beats pending and passed", () => {
      expect(checks(check("SUCCESS"), check(null, "IN_PROGRESS"), check("FAILURE"))).toBe("failed");
    });
    test("one pending beats passed", () => {
      expect(checks(check("SUCCESS"), check("PENDING"))).toBe("pending");
    });
    test("passed only when every check passed", () => {
      expect(checks(check("SUCCESS"), check("SKIPPED"), check("NEUTRAL"))).toBe("passed");
    });
  });
});

describe("prFactsOfRefusal", () => {
  test("gh_missing and gh_signed_out keep the compare link", () => {
    const url = "https://github.com/o/r/compare/main...viki/x?quick_pull=1";
    expect(prFactsOfRefusal("gh_missing", url)).toEqual({ read: "gh_missing", compareUrl: url });
    expect(prFactsOfRefusal("gh_signed_out", url)).toEqual({
      read: "gh_signed_out",
      compareUrl: url,
    });
  });

  test("a missing compare link stays null", () => {
    expect(prFactsOfRefusal("gh_missing", null)).toEqual({ read: "gh_missing", compareUrl: null });
  });

  test("not_github reads as not_github, without a link", () => {
    expect(prFactsOfRefusal("not_github", "https://github.com/o/r/compare/a...b")).toEqual({
      read: "not_github",
    });
  });

  test.each([
    "gh_failed",
    "gh_timeout",
    "overloaded",
    "not_found",
    "not_listed",
    "branch_missing",
    "git_failed",
    "unavailable",
    "",
  ])("%j reads as unread", (code) => {
    expect(prFactsOfRefusal(code, "https://github.com/o/r/compare/a...b")).toEqual({
      read: "unread",
    });
  });
});
