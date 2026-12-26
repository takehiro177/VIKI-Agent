// @vitest-environment node
// @ts-expect-error no @types/node in this browser-focused tsconfig; Node itself is present under Vitest
import { readFileSync } from "node:fs";
// @ts-expect-error see above
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { BotCardRun } from "../../clients/messaging/botsApi";
import { LANDING_IN_FLIGHT } from "./cardChecks";
import { LANDING_LINES, landingLine } from "./landingLines";

const server = (path: string): string =>
  readFileSync(
    fileURLToPath(new URL(`../../../../src/viki_agent/${path}`, import.meta.url)),
    "utf-8",
  );
const found = (source: string, pattern: RegExp): string[] =>
  [...source.matchAll(pattern)].map((match) => match[1] ?? "");
const landingPy = server("code/card_landing.py");

/** The states a pass writes itself, then every refusal the pass or a step it runs can raise:
 * `_failed` stores a refusal's code as the landing state. */
const written = [
  ...found(landingPy.match(/^LANDING = frozenset\(([\s\S]*?)^\)/m)?.[1] ?? "", /"([a-z_]+)"/g),
  ...found(landingPy, /landing='([a-z_]+)'/g),
  ...found(landingPy, /_let_go\([^)]*?"([a-z_]+)"/g),
  ...found(landingPy, /\b(?:_state|_failed|state)\([^)]*?"([a-z_]+)"/g),
  ...found(server("code/card_publish.py"), /landing='([a-z_]+)'/g),
];
const policy =
  server("server.py").match(/def landing_policy\([\s\S]*?card_publisher = CardPublish\(/)?.[0] ??
  "";
const refusals = [
  landingPy,
  policy,
  ...["card_publish", "card_revert", "proof_command", "pr_actions"].map((name) =>
    server(`code/${name}.py`),
  ),
].flatMap((source) => found(source, /\b(?:CodeError|MergeNotSubmitted)\(\s*"([a-z_]+)"/g));
const states = [...new Set([...written, ...refusals])].sort();

const run = (over: Partial<BotCardRun>): BotCardRun => ({
  ref: "kanban/a.md",
  kind: "check",
  review_key: null,
  fixes: 0,
  state: "ended",
  started_at: "2026-12-01T00:00:00.000Z",
  ended_at: "2026-12-01T00:05:00.000Z",
  ...over,
});

describe("landing lines", () => {
  it("finds the server's states", () => {
    for (const known of [...LANDING_IN_FLIGHT, "merged", "published", "reverted", "unguarded"])
      expect(states).toContain(known);
    expect(
      found(
        landingPy.match(/^LANDING = frozenset\(([\s\S]*?)^\)/m)?.[1] ?? "",
        /"([a-z_]+)"/g,
      ).sort(),
    ).toEqual([...LANDING_IN_FLIGHT].sort());
  });

  it.each(states)("%s has a label and a next step", (landing) => {
    expect(Object.hasOwn(LANDING_LINES, landing)).toBe(true);
    for (const over of [{}, { closing: true }]) {
      const line = landingLine(run({ landing, ...over }));
      expect(line?.text).toMatch(/\S/);
      if (line?.by === "app") expect(line.next).toMatch(/^VIKI Agent .+ by itself/);
      else
        expect(line?.next).toMatch(
          /^(Add|Allow|Check|Choose|Connect|Fix|Look|Merge|Open|Point|Review|Run|Turn) /,
        );
    }
  });

  it.each([
    ["merged", "base_unproven", "Merged, but the main branch wasn't checked after it", "owner"],
    ["reverted", "replaced", "Someone changed the main branch after the merge", "app"],
    [
      "reverted",
      "branch_merged",
      "This branch was merged before, so the work needs a new one",
      "app",
    ],
    ["reverted", undefined, "The merge was undone", "app"],
    [
      "queued",
      "remote_changed",
      "Waiting for GitHub to merge. The project's GitHub repository or main branch changed",
      "owner",
    ],
    ["postcheck", "gh_failed", "Merged. Checking the project's main branch", "app"],
    ["a_later_state", undefined, "Not merged yet", "app"],
  ])("words %s with the reason %s", (landing, landing_reason, text, by) => {
    expect(
      landingLine(run({ landing, ...(landing_reason === undefined ? {} : { landing_reason }) })),
    ).toMatchObject({ text, by });
  });

  it("names the card a project waits for and never claims a failed check", () => {
    const held = run({ landing: "project_held" });
    expect(landingLine(held, "Fix login")?.text).toBe(
      "Waiting for the merge of “Fix login” in this project",
    );
    expect(landingLine(held)?.text).not.toMatch(/fail/i);
    expect(landingLine(run({}))).toBeNull();
  });
});
