/**
 * Pins Help's copies of the product facts (./productFacts) against the topic
 * markdown that repeats them word for word: welcome.md (product framing and independence)
 * and data.md (the "Where your data goes" rows). A wording change in either place without the
 * other fails here first.
 */
import { describe, expect, it } from "vitest";
import dataMd from "./help/topics/data.md?raw";
import welcomeMd from "./help/topics/welcome.md?raw";
import { DATA_FLOWS, NOT_AFFILIATED, PRODUCT_LINE } from "./productFacts";

describe("welcome.md", () => {
  it("opens 'What VIKI Agent is' with PRODUCT_LINE and 'What it is not' with NOT_AFFILIATED", () => {
    expect(welcomeMd).toContain(PRODUCT_LINE);
    expect(welcomeMd).toContain(NOT_AFFILIATED);
  });
});

describe("data.md", () => {
  it("names the GitHub account, automatic card publishing and terminal network use", () => {
    const projects = DATA_FLOWS.find((row) => row.label === "Projects")?.fact;
    expect(projects).toContain("GitHub CLI (gh)");
    expect(projects).toContain("signed in as you");
    expect(projects).toContain("automatically");
    expect(projects).toMatch(/terminals.*network/i);
  });

  it("explains which settings survive Reset and what happens to model connections", () => {
    expect(dataMd).toContain("Never send");
    expect(dataMd).toContain("paused routines");
    expect(dataMd).toContain("saved model connections and their API keys");
  });

  it("lists every DATA_FLOWS row as '- label: fact', in order", () => {
    let previousIndex = -1;
    for (const { label, fact } of DATA_FLOWS) {
      const line = `- ${label}: ${fact}`;
      const index = dataMd.indexOf(line);
      expect(index, `missing or out of order: ${line}`).toBeGreaterThan(previousIndex);
      previousIndex = index;
    }
  });
});

describe("product framing", () => {
  it("never calls VIKI a companion or Claude our model", () => {
    const forbidden = /companion|our model/i;
    const constants = [PRODUCT_LINE, NOT_AFFILIATED, ...DATA_FLOWS.map((row) => row.fact)];
    for (const constant of constants) {
      expect(constant).not.toMatch(forbidden);
    }
  });
});

it("Reset explains what Send history removes from Bots", () => {
  const reset = dataMd.split("## Reset")[1]?.split("\n## ")[0];
  expect(reset).toMatch(
    /Send history.*Bot thread groupings.*releases their Bot worktrees.*cleanup off/,
  );
});
