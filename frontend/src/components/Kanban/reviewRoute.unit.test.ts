// @vitest-environment node
import { beforeAll, describe, expect, it } from "vitest";
import type { BotCardRun, BotRow } from "../../clients/messaging/botsApi";
import { TEAM } from "../Bots/team";
import { type CardCheckEntry, LANDING_IN_FLIGHT, withProofKeys } from "./cardChecks";
import { type CardRead, readCard } from "./kanbanBody";
import type { KanbanCard } from "./kanbanCards";
import { LANDING_LINES } from "./landingLines";
import { type CardCopyFacts, reviewPlaces, reviewRoute } from "./reviewRoute";

const VERIFIER_PROFILE = "9b0e32bf-2d57-46d8-86ce-799a81ecb248";
const ENGINEER_PROFILE = "3f1c9a6e-5b2d-4e8f-9a07-c41d2b6e8f53";
const WORKSPACE = "11111111-0000-4000-8000-000000000001";
const REF = "kanban/card-1.md";
const SOURCE =
  "---\ntype: card\nstatus: review\n---\n\n## Request\nShip it.\n\n## Done when\n- [x] It ships\n\n" +
  "## Check\nVerdict: PROVEN\n\n## Handoff\n" +
  "- 2026-11-20 · engineer · review · this card · check · none\n";
const MODIFIED_S = Date.parse("2026-11-20T10:03:00.000Z") / 1000;
const card: KanbanCard = {
  ref: REF,
  title: "Example card",
  owners: ["engineer"],
  status: "review",
  project: "app",
  ageDays: 1,
  stale: false,
  unread: null,
};

let read: CardRead;
let entry: CardCheckEntry;
beforeAll(async () => {
  const parsed = readCard({ note: { source: SOURCE, sha256: "a".repeat(64) } });
  read = await withProofKeys(parsed as CardRead);
  entry = { card, read, modifiedS: MODIFIED_S, key: read.reviewKey ?? null };
});

const row = (profile: string, runs: BotCardRun[]): BotRow =>
  ({
    bot_id: profile,
    profile_id: profile,
    workspace_id: WORKSPACE,
    profile: { revision: 1, archived: false, identity: { name: "Bot" } },
    card_runs: runs,
  }) as BotRow;
const task: BotCardRun = {
  ref: REF,
  kind: "task",
  review_key: null,
  fixes: 0,
  state: "ended",
  started_at: "2026-11-20T09:00:00.000Z",
  ended_at: "2026-11-20T09:30:00.000Z",
  proof_key: "b".repeat(64),
};
const proof = (over: Partial<BotCardRun>): BotCardRun => ({
  ...task,
  run_id: "00000000-0000-4000-8000-0000000000f1",
  kind: "check",
  review_key: read.reviewKey ?? null,
  started_at: "2026-11-20T10:00:00.000Z",
  ended_at: "2026-11-20T10:05:00.000Z",
  verdict: "PROVEN",
  proof_key: read.proofKey ?? "",
  check_context: read.checkContext ?? "",
  head_oid: "c".repeat(40),
  ...over,
});
/** What the server still lists of a removed Bot's check: its merge, never its verdict. */
const LISTED = new Set([
  "merging",
  "queued",
  "postcheck",
  "trunk_red",
  "reverting",
  "merged",
  "merged_other",
]);
function team(landing: Partial<BotCardRun>, seated: boolean, work = task): BotRow[] {
  const engineer = row(ENGINEER_PROFILE, [work]);
  const check = proof(landing);
  if (seated) return [engineer, row(VERIFIER_PROFILE, [check])];
  const { verdict: _lost, ...left } = check;
  return LISTED.has(landing.landing ?? "")
    ? [{ ...engineer, kanban_removed: [{ workspace_id: WORKSPACE, run: left }] }]
    : [engineer];
}

const pulls = {
  none: { openPr: false, merged: false },
  open: { openPr: true, merged: false },
  merged: { openPr: false, merged: true, mergedHead: "c".repeat(40) },
  otherHead: { openPr: false, merged: true, mergedHead: "d".repeat(40) },
  unknownHead: { openPr: false, merged: true },
} as const;
type Pull = keyof typeof pulls;
const states = [
  ...new Set([
    undefined,
    "a_later_state",
    "merged_other",
    "no_checks",
    ...Object.keys(LANDING_LINES),
  ]),
];
const table = states.flatMap((landing) =>
  (Object.keys(pulls) as Pull[]).flatMap((pull) =>
    [true, false].flatMap((seated) =>
      // The server lands no project whose switch is off.
      [
        { lands: true, alone: true },
        { lands: false, alone: true },
        { lands: false, alone: false },
      ].map((project) => ({ landing, pull, seated, ...project })),
    ),
  ),
);
const routed = (landing: string | undefined, copy: CardCopyFacts | null, seated = true) =>
  reviewRoute(entry, team(landing === undefined ? {} : { landing }, seated), WORKSPACE, copy);

const ON: ReadonlySet<string> = new Set(["app"]);
const OFF: ReadonlySet<string> = new Set();
/** Work a Bot started by itself; `task` is the owner's own Start. */
const own: BotCardRun = { ...task, auto: true };
const RETURNED = new Set([
  "reverted",
  "sent_back",
  "head_changed",
  "predicate_changed",
  "base_changed",
  "check_failed",
]);

describe("reviewRoute", () => {
  it.each(table)(
    "$landing, pull request $pull, Verifier $seated, landing on $lands, switch $alone: one way on",
    ({ landing, pull, seated, lands, alone }) => {
      const { action, closes, line } = reviewRoute(
        entry,
        team(landing === undefined ? {} : { landing }, seated, own),
        WORKSPACE,
        { ...pulls[pull], lands },
        undefined,
        alone ? ON : OFF,
      );
      if (seated && RETURNED.has(landing ?? "")) expect(action).toBe(alone ? null : "send_back");
      if (!alone)
        expect(line?.next ?? "").not.toMatch(/gives the card back|checks it again|closes the card/);
      expect(closes !== null).toBe(action === "approve");
      const flying = landing !== undefined && LANDING_IN_FLIGHT.has(landing);
      if (action === null) {
        // Progress in the server's words, or the one step outside the card.
        expect(line?.next).toMatch(
          line?.by === "app"
            ? /^VIKI Agent .+ by itself/
            : /^(Add|Allow|Check|Connect|Fix|Open|Point|Run|Turn) /,
        );
        expect(line?.next).not.toMatch(/choose (Approve|Publish|Let it land|Send back)/i);
      }
      // The words name the action on offer and no other.
      if (closes !== "no_verifier" && action !== null) {
        const named = {
          approve: "Approve",
          publish: "Publish",
          release: "Let it land",
          send_back: "Send back",
        };
        for (const [key, label] of Object.entries(named))
          expect(new RegExp(`choose ${label}`, "i").test(line?.next ?? "")).toBe(key === action);
      }
      if (flying && (seated || LISTED.has(landing))) expect(action).toBeNull();
      if (pull !== "none") expect(action).not.toBe("publish");
      // Only the server's own answer closes a card whose proven commit may not be in the merge.
      const answered = ["merged", "merged_other", "nothing_to_publish"].includes(landing ?? "");
      if (seated && !answered && (pull === "otherHead" || pull === "unknownHead"))
        expect(action).not.toBe("approve");
      if (lands && !["workflows", "unguarded"].includes(landing ?? ""))
        expect(action).not.toBe("publish");
    },
  );

  it.each([
    "auto_off",
    "no_proof_command",
    "workflows",
    "unguarded",
    undefined,
    "github",
    "failed",
  ])("gives a proven card the server will not land its pull request's route (%s)", (landing) => {
    const of = (pull: Pull) => routed(landing, { ...pulls[pull], lands: false });
    expect(of("none")).toMatchObject({ action: "publish", closes: null });
    expect(of("open")).toMatchObject({ action: "approve", closes: "open_pull" });
    expect(of("open").line?.next).toBe(
      "Merge it on GitHub, then choose Approve. Or turn automatic merging back on in Project settings.",
    );
    expect(of("merged")).toMatchObject({ action: "approve", closes: "merged" });
    expect(of("otherHead")).toMatchObject({ action: "send_back", closes: null });
    expect(of("unknownHead")).toMatchObject({ action: null, line: { by: "app" } });
  });

  it.each(["published", "auto_off", "no_verifier"])(
    "compares the merged commit with the proven one before it offers Approve (%s)",
    (state) => {
      const check = proof(state === "no_verifier" ? {} : { landing: state });
      const verifier = row(VERIFIER_PROFILE, [check]);
      if (state === "no_verifier" && verifier.profile) verifier.profile.archived = true;
      const bots = [row(ENGINEER_PROFILE, [task]), verifier];
      const of = (pull: Pull) =>
        reviewRoute(entry, bots, WORKSPACE, { ...pulls[pull], lands: false });
      expect(of("merged")).toMatchObject({ action: "approve", closes: "merged" });
      expect(of("otherHead")).toMatchObject({
        action: "send_back",
        closes: null,
        line: {
          text: "This branch was merged before, so the work needs a new one",
          next: "Choose Send back and ask for a new branch.",
        },
      });
      expect(of("unknownHead")).toMatchObject({
        action: null,
        line: { text: "Reading this card's pull request", by: "app" },
      });
    },
  );

  it("lets the server's answer and the owner's own judgement stand over the merged commit", () => {
    for (const landing of ["merged", "merged_other"])
      for (const pull of ["otherHead", "unknownHead"] as const)
        expect(routed(landing, pulls[pull]).closes).toBe(landing);
    const bots = [row(ENGINEER_PROFILE, [task])];
    expect(reviewRoute(entry, bots, WORKSPACE, pulls.otherHead).closes).toBe("no_verifier");
  });

  describe("a card the server returned", () => {
    const at = (
      over: Partial<BotCardRun>,
      { auto = OFF, work = own, change = (bots: BotRow[]) => bots, on = entry } = {},
    ) =>
      reviewRoute(
        on,
        change(team({ verdict: "NOT PROVEN", ...over }, true, work)),
        WORKSPACE,
        null, // The server retires the copy of a reverted card.
        undefined,
        auto,
      );
    const BOT = "VIKI Agent gives the card back to a Bot by itself.";
    const REPAIR = "Choose Send back to have the work repaired.";

    it.each([
      [
        { landing: "reverted", landing_reason: "branch_merged" },
        "This branch was merged before, so the work needs a new one",
        "Choose Send back and ask for a new branch.",
      ],
      [
        { landing: "reverted", landing_reason: "replaced" },
        "Someone changed the main branch after the merge",
        REPAIR,
      ],
      [{ landing: "reverted" }, "The merge was undone", REPAIR],
      [{ landing: "sent_back" }, "Sent back", REPAIR],
    ])("is the owner's to send back while no Bot continues (%j)", (over, text, next) => {
      expect(at(over)).toMatchObject({ action: "send_back", closes: null, line: { text, next } });
      expect(at(over, { auto: ON })).toMatchObject({ action: null, line: { text, next: BOT } });
    });

    it("waits for the switch after an undone merge, even when the owner started the card", () => {
      expect(at({ landing: "reverted" }, { work: task }).action).toBe("send_back");
      expect(at({ landing: "reverted" }, { work: task, auto: ON }).line?.next).toBe(BOT);
    });

    it("goes to a Bot by itself after the owner's own Start when it was only sent back", () => {
      expect(at({ landing: "sent_back" }, { work: task }).line?.next).toBe(BOT);
    });

    it("needs the author, or Ops in their place, and Chief after two fixes", () => {
      const gone = (bots: BotRow[]) =>
        bots.map((bot) =>
          bot.profile_id === ENGINEER_PROFILE && bot.profile
            ? { ...bot, profile: { ...bot.profile, archived: true } }
            : bot,
        );
      const withSeat =
        (seat: string, change = (bots: BotRow[]) => bots) =>
        (bots: BotRow[]) => [
          ...change(bots),
          row(TEAM.find((s) => s.seat === seat)?.profileId ?? "", []),
        ];
      const reverted = { landing: "reverted" };
      expect(at(reverted, { auto: ON, change: gone }).action).toBe("send_back");
      expect(at(reverted, { auto: ON, change: withSeat("ops", gone) }).action).toBeNull();
      expect(at(reverted, { work: task, change: withSeat("ops", gone) }).action).toBe("send_back");
      const spent = { landing: "reverted", fixes: 2 };
      expect(at(spent, { auto: ON }).action).toBe("send_back");
      expect(at(spent, { auto: ON, change: withSeat("chief") }).action).toBeNull();
      expect(at(spent, { work: task, change: withSeat("chief") }).action).toBe("send_back");
    });

    it("needs Ops once the card's request changed", () => {
      const over = { landing: "sent_back", proof_key: "e".repeat(64) };
      expect(at(over, { auto: ON }).action).toBe("send_back");
    });
  });

  it("keeps no promise that needs the switch while it is off", () => {
    const of = (over: Partial<BotCardRun>, auto: ReadonlySet<string>) =>
      reviewRoute(entry, team(over, true, own), WORKSPACE, null, undefined, auto);
    const closing = { landing: "merged", closing: true };
    expect(of(closing, ON)).toMatchObject({ action: null, line: { by: "app" } });
    expect(of(closing, OFF)).toMatchObject({
      closes: "merged",
      line: { next: "Choose Approve to finish." },
    });
    expect(of({ landing: "trunk_red" }, ON).line?.next).toMatch(/checks it again/);
    expect(of({ landing: "trunk_red" }, OFF).line?.next).toBe("VIKI Agent continues by itself.");
    expect(of({ landing: "gh_failed" }, OFF).line).toMatchObject({
      text: "Automatic merge is off",
      by: "owner",
    });
  });

  describe("a copy of the project too shallow to check the merge", () => {
    const text = "This computer's copy of the project is too shallow to check the merge";
    const next =
      "Run git fetch --unshallow in the project folder. VIKI Agent then checks again by itself.";
    const held = ["forge", "auto_off", "no_proof_command", "workflows", "unguarded", "published"];
    const at = "2026-11-20T10:06:00.000Z";
    it.each(
      [...held, ...LANDING_IN_FLIGHT].flatMap((landing) =>
        (["none", "open", "merged", "otherHead", "unknownHead"] as const).flatMap((pull) =>
          [ON, OFF].map((auto) => ({ landing, pull, auto })),
        ),
      ),
    )("is the owner's to fix, never to approve ($landing, $pull, $auto.size)", (row) => {
      const { landing, pull, auto } = row;
      const over = { landing, landing_reason: "shallow_clone", landing_at: at };
      const copy = { ...pulls[pull], lands: auto === ON };
      const bots = team(over, true, own);
      const route = reviewRoute(entry, bots, WORKSPACE, copy, undefined, auto);
      expect(route).toMatchObject({ action: null, closes: null, line: { next, by: "owner" } });
      const first = LANDING_IN_FLIGHT.has(landing)
        ? `${reviewRoute(entry, team({ landing }, true), WORKSPACE).line?.text}. `
        : "";
      expect(route.line?.text).toBe(first + text);
      const { owner, server } = reviewPlaces(
        [card],
        new Map([[REF, read]]),
        new Map([[REF, MODIFIED_S]]),
        bots,
        WORKSPACE,
        Date.parse(at),
        () => copy,
        auto,
      );
      expect([owner.has(REF), server.has(REF)]).toEqual([true, false]);
    });
  });

  it("words the holds an owner's setting keeps while the project still lands", () => {
    const of = (pull: Pull) => routed("workflows", { ...pulls[pull], lands: true }).line;
    expect(of("none")).toMatchObject({
      text: "Workflows need permission",
      next: "Allow them in Project settings. Or choose Publish.",
    });
    expect(of("open")?.next).toBe("Merge it on GitHub, then choose Approve.");
  });

  it("reads the pull request the server opened while Projects has not", () => {
    const bots = team({ landing: "auto_off", landing_pr: 7 }, true);
    const unread = { openPr: false, merged: false, unread: true, lands: false };
    for (const copy of [null, unread])
      expect(reviewRoute(entry, bots, WORKSPACE, copy).closes).toBe("open_pull");
    expect(
      reviewRoute(entry, bots, WORKSPACE, { openPr: false, merged: false, lands: false }).action,
    ).toBe("publish");
    expect(routed("auto_off", null)).toMatchObject({ action: null, line: { by: "owner" } });
  });

  it("keeps a removed Verifier's landing with the server, and gives the owner its end", () => {
    const of = (over: Partial<BotCardRun>) => reviewRoute(entry, team(over, false), WORKSPACE);
    expect(of({ landing: "postcheck" })).toMatchObject({
      action: null,
      line: { text: "Merged. Checking the project's main branch", by: "app" },
    });
    expect(of({ landing: "merged", closing: true }).action).toBeNull();
    expect(of({ landing: "merged" }).closes).toBe("merged");
    expect(of({ landing: "merged", landing_reason: "base_unproven" }).closes).toBe("unproven_base");
  });

  it("gives the owner a merge of changes nobody checked, whatever else is known", () => {
    for (const seated of [true, false])
      for (const copy of [null, { openPr: false, merged: true, lands: true }])
        for (const over of [{}, { verdict: "NOT PROVEN" as const }]) {
          const bots = team({ landing: "merged_other", ...over }, seated);
          expect(reviewRoute(entry, bots, WORKSPACE, copy)).toMatchObject({
            action: "approve",
            closes: "merged_other",
            line: {
              text: "Merged on GitHub with changes Verifier hasn't checked",
              next: "Check the main branch, then choose Approve to finish, or send the card back.",
              by: "owner",
            },
          });
        }
  });

  it("asks before a merge that GitHub ran no check on, while the server lands the project", () => {
    expect(routed("no_checks", { ...pulls.open, lands: true })).toMatchObject({
      action: "release",
      closes: null,
      line: {
        text: "GitHub ran no checks on this pull request",
        next: "Look at the pull request, then choose Let it land to merge without them.",
        by: "owner",
      },
    });
  });

  it("places cards for Needs you: the owner's to close, and for a day what the server lands", () => {
    const at = "2026-11-20T10:06:00.000Z";
    const places = (over: Partial<BotCardRun>, copy: CardCopyFacts | null, hours: number) =>
      reviewPlaces(
        [card],
        new Map([[REF, read]]),
        new Map([[REF, MODIFIED_S]]),
        team({ landing_at: at, ...over }, false),
        WORKSPACE,
        Date.parse(at) + hours * 3_600_000,
        () => copy,
      );
    expect(places({ landing: "queued" }, null, 1).server.has(REF)).toBe(true);
    expect(places({ landing: "queued" }, null, 25).server.has(REF)).toBe(false);
    expect(places({ landing: "merged", closing: true }, null, 25).server.has(REF)).toBe(true);
    const seated = team({ landing: "auto_off", landing_at: at }, true);
    const sent = reviewPlaces(
      [card],
      new Map([[REF, read]]),
      new Map([[REF, MODIFIED_S]]),
      seated,
      WORKSPACE,
      Date.parse(at),
      () => pulls.otherHead,
    );
    expect(sent.owner.has(REF)).toBe(true);
    for (const landing of ["merged", "merged_other"])
      expect(places({ landing }, null, 0).owner.has(REF)).toBe(true);
  });
});
