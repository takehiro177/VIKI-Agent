import { describe, expect, it } from "vitest";
import cases from "./cardBody.cases.json";
import { parseCardBody, predicateText, proofContext, readCard } from "./kanbanBody";

// The server's card body reader (`automation/card_body.py`) runs this same file in
// `tests/automation/test_card_body.py`: the two parsers must give the same answer for each source.
describe("card body cases shared with the server's reader", () => {
  it("holds at least 16 uniquely named cases", () => {
    expect(cases.cases.length).toBeGreaterThanOrEqual(16);
    expect(new Set(cases.cases.map((c) => c.name)).size).toBe(cases.cases.length);
  });

  it.each(cases.proof)("$name", ({ source, predicate, context, completion, tags }) => {
    expect(predicateText(source)).toBe(JSON.stringify(predicate));
    const card = readCard({
      note: {
        source,
        sha256: "a".repeat(64),
        display_metadata: {
          state: "ready",
          frontmatter_state: "ready",
          heading_state: "absent",
          display_title: null,
          title_source: null,
          tags: tags ?? [],
          type: "card",
          status: "done",
        },
      },
    });
    const read = proofContext(source, card?.projectTags);
    expect(read.text).toBe(JSON.stringify(context));
    expect(read.completion ?? null).toBe(completion);
  });

  it.each(cases.cases)("$name", ({ source, expect: want }) => {
    const body = parseCardBody(source);
    expect({
      asks: body.needs !== null,
      question: (body.needs?.question ?? "").split("\n")[0],
      done: body.done === null ? null : [body.done.done, body.done.total],
      verdict: body.verdict,
    }).toEqual(want);
  });
});
