import { describe, expect, it } from "vitest";
import {
  answerCard,
  answerWakes,
  type CardAnswer,
  cardDate,
  cardDecisions,
  cardWaits,
  handOffSeat,
  handoffKeyText,
  mergedCard,
  nameOf,
  newestHandoff,
  OPTION_RE,
  parseCardBody,
  parseDone,
  parseVerdict,
  predicateText,
  readCard,
  waitsLine,
} from "./kanbanBody";

const SHA = "a".repeat(64);
const toCrlf = (text: string) => `\uFEFF${text.replace(/\n/g, "\r\n")}`;

// The literal starter/_templates/card.md template (S/spec-card.md), byte for byte.
const BLANK_CARD = `---
type: card
status: todo
created: {{date}}
modified: {{date}}
up: "[[<project overview>]]"
tags: [owner/<seat>]
author: viki
---

# <Outcome in plain words, about 60 characters>
<!-- This heading is the card's title: add no title: line above. Keep tags: on one line. -->

## Summary
What: <what this card is for, in one plain sentence>
Now: <where it stands; rewrite it each time a seat stops>

## Needs you
<!-- Only while the card is blocked or in review. One question, then options such as:
- A. <label> (recommended): <what happens>
- B. <label>: <what happens>
No options when the owner must give an input instead. The answer goes under the question: **Owner, YYYY-MM-DD:** <their words>. -->

## Done when
- [ ] <checkable item>

## Handoff
<!-- Newest first, about 200 characters each time a seat stops: YYYY-MM-DD · seat · status · notes touched · next step · blockers. -->

## Check
<!-- The verifier's verdict, pasted whole. -->
`;

// A realistic filled-in blocked card: options (recommended + plain + effectless), a nested
// done-when item that must not count, and two Verdict lines (last one must win).
const FILLED_CARD = `---
type: card
status: blocked
created: 2026-11-10
modified: 2026-11-17
up: "[[kanban-needs-you]]"
tags: [owner/engineer]
author: viki
---

# Ship the beta behind a flag

## Summary
What: Decide whether the beta ships today.
Now: Tests are green; waiting on the call.

## Needs you
Do we ship the beta now?
- A. Ship it (recommended): goes live today
- B. Wait: one more review cycle
- C. Cancel this release

## Done when
- [x] Tests green
- [ ] Owner decides
  - [x] nested sub-item should not count
- [X] Changelog drafted

## Handoff
<!-- Newest first, about 200 characters each time a seat stops: YYYY-MM-DD · seat · status · notes touched · next step · blockers. -->
- 2026-11-17 · engineer · blocked · this card · waits on the owner · none

## Check
Verdict: FAIL
Ran again after a fix.
Verdict: PASS
`;

describe("OPTION_RE", () => {
  const OLD_OPTION_RE = /^-\s+([A-Z])\.\s+(.*)$/;
  const PIECES = ["-", " ", "\t", " ", " ", " ", "\r", "\n", "A", "Z", "a", ".", ")", "x", "**"];
  const HEADS = ["", "- ", "-\t", "- A.", "- A. ", "- Z. ", "-  b. ", "- **A.", "- A) "];

  it("accepts exactly the lines the old quadratic regex accepted, with the same captures", () => {
    let seed = 20261210;
    const next = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % n;
    };
    const pick = (xs: string[]) => xs[next(xs.length)] ?? "";
    let matched = 0;
    const lines: string[] = [];
    for (const a of PIECES) for (const b of PIECES) lines.push(`${a}${b}`);
    for (let i = 0; i < 6000; i++) {
      let line = pick(HEADS);
      for (let n = next(9); n > 0; n--) line += pick(PIECES);
      lines.push(line);
    }
    for (const line of lines) {
      const old = OLD_OPTION_RE.exec(line);
      const now = OPTION_RE.exec(line);
      expect(now ? [...now] : null, JSON.stringify(line)).toEqual(old ? [...old] : null);
      if (old) matched++;
    }
    expect(lines.length).toBeGreaterThan(6000);
    expect(matched).toBeGreaterThan(300);
  });

  it("judges a 200,000-space line before a line terminator in well under a second", () => {
    // Text after the spaces ends at a line terminator `.` refuses, so the old regex retried per space.
    const lines = [`- A.${" ".repeat(200_000)}x y`, `- Z.${" ".repeat(200_000)}x `];
    for (const line of lines) {
      const start = performance.now();
      OPTION_RE.test(line);
      const took = performance.now() - start;
      // A hang guard, not a budget: the old regex takes about 41 s here.
      const REDOS_GUARD_MS = 2_000;
      expect(took).toBeLessThan(REDOS_GUARD_MS);
    }
  });
});

describe("parseCardBody", () => {
  it("keeps checklist details and observed results without template comments", () => {
    const body = parseCardBody(
      "## Done when\n- [x] Read it\n## Check\n<!-- hint -->\nRead file A\nVerdict: PASS\n## Handoff\nPrivate",
    );
    expect(body.criteria).toBe("- [x] Read it");
    expect(body.findings).toBe("Read file A");
    expect(body.verdict).toBe("PASS");
  });
  it("parses the blank template: comment-only Needs you is empty, not missing", () => {
    const body = parseCardBody(BLANK_CARD);
    expect(body.what).toBe("<what this card is for, in one plain sentence>");
    expect(body.now).toBe("<where it stands; rewrite it each time a seat stops>");
    expect(body.needs).toEqual({ question: "", options: [] });
    expect(body.done).toEqual({ done: 0, total: 1 });
    expect(body.verdict).toBeNull();
  });

  it("parses a filled card: question, options, recommended, effectless option", () => {
    const body = parseCardBody(FILLED_CARD);
    expect(body.what).toBe("Decide whether the beta ships today.");
    expect(body.now).toBe("Tests are green; waiting on the call.");
    expect(body.needs?.question).toBe("Do we ship the beta now?");
    expect(body.needs?.options).toEqual([
      { letter: "A", label: "Ship it", recommended: true, effect: "goes live today" },
      { letter: "B", label: "Wait", recommended: false, effect: "one more review cycle" },
      { letter: "C", label: "Cancel this release", recommended: false, effect: null },
    ]);
  });

  it("counts only top-level done-when items (N of M), excluding a nested one", () => {
    expect(parseCardBody(FILLED_CARD).done).toEqual({ done: 2, total: 3 });
  });

  it("takes the last Verdict line, not the first", () => {
    expect(parseCardBody(FILLED_CARD).verdict).toBe("PASS");
  });

  it("matches (recommended) case-insensitively and strips it from the label", () => {
    const card = `## Needs you
Pick one.
- A. First (RECOMMENDED): details here
`;
    expect(parseCardBody(card).needs?.options).toEqual([
      { letter: "A", label: "First", recommended: true, effect: "details here" },
    ]);
  });

  it("reads legacy free text (no option lines) as a question with no options", () => {
    const card = `## Needs decision
Should we rename the widget before launch? Marketing wants "Pulse", eng wants to keep "Beacon".
`;
    expect(parseCardBody(card).needs).toEqual({
      question:
        'Should we rename the widget before launch? Marketing wants "Pulse", eng wants to keep "Beacon".',
      options: [],
    });
  });

  it("returns null, not empty, for sections missing entirely", () => {
    const card = `## Summary
What: Just a note.
`;
    const body = parseCardBody(card);
    expect(body.what).toBe("Just a note.");
    expect(body.now).toBeNull();
    expect(body.needs).toBeNull();
    expect(body.done).toBeNull();
    expect(body.verdict).toBeNull();
  });

  it("returns done: null when the only item is inside a comment (0 -> null)", () => {
    const card = `## Done when
<!-- none yet -->
`;
    expect(parseCardBody(card).done).toBeNull();
  });

  it("parses the same whether the source is LF or BOM+CRLF", () => {
    expect(parseCardBody(toCrlf(FILLED_CARD))).toEqual(parseCardBody(FILLED_CARD));
  });

  it("keeps text after an unterminated comment opener instead of losing it (F1)", () => {
    const card = `## Summary
What: a stray <!-- opener with no close
Now: still here
`;
    const body = parseCardBody(card);
    expect(body.what).toBe("a stray <!-- opener with no close");
    expect(body.now).toBe("still here");
  });

  it("does not misread a long run of spaces before the colon as recommended (F1)", () => {
    const spaces = " ".repeat(2000);
    const card = `## Needs you
Q?
- A. x${spaces}y: z
`;
    expect(parseCardBody(card).needs?.options).toEqual([
      { letter: "A", label: `x${spaces}y`, recommended: false, effect: "z" },
    ]);
  });

  it("treats a bold legacy option line as free text: no options dropped (F2a)", () => {
    const card = `## Needs decision
Should the change be committed to \`main\`?

Options:
- **A. Approve: commit all of it as one commit (recommended).** The verifier passed.
- B. Approve, but as two commits: the test fix first, then the feature.
- C. Revise first. These known limits are open:
  1. Limit one.
  2. Limit two.
- D. Do not commit.

The push stays a separate later step.
`;
    const body = parseCardBody(card);
    expect(body.needs?.options).toEqual([]);
    expect(body.needs?.question).toContain(
      "- **A. Approve: commit all of it as one commit (recommended).** The verifier passed.",
    );
    expect(body.needs?.question).toContain(
      "- B. Approve, but as two commits: the test fix first, then the feature.",
    );
    expect(body.needs?.question).toContain("1. Limit one.");
    expect(body.needs?.question).toContain("- D. Do not commit.");
  });

  it("treats a plain option with an indented sub-item as free text (F2b)", () => {
    const card = `## Needs you
Pick one.
- A. First: ok
- B. Second, with limits:
  1. Limit one.
- C. Third: ok
`;
    expect(parseCardBody(card).needs?.options).toEqual([]);
  });

  it("a stray backtick-quoted <!-- in Summary does not eat into Needs you (F3c)", () => {
    const card = `## Summary
What: Remove the stray \`<!--\` marker from the export.
Now: Two ways to do it.

## Needs you
<!-- Only while the card is blocked or in review. One question, then options such as:
- A. <label> (recommended): what happens
No options when the owner must give an input instead. -->
Which way?
- A. Regex (recommended): fast
- B. Parser: safe

## Done when
- [ ] one
`;
    const body = parseCardBody(card);
    expect(body.what).toBe("Remove the stray `<!--` marker from the export.");
    expect(body.now).toBe("Two ways to do it.");
    expect(body.needs?.question).toBe("Which way?");
    expect(body.needs?.options).toEqual([
      { letter: "A", label: "Regex", recommended: true, effect: "fast" },
      { letter: "B", label: "Parser", recommended: false, effect: "safe" },
    ]);
  });
});

describe("parseCardBody and answerCard agree on which Needs section is live (F3)", () => {
  it("answers the Needs you section even with a legacy Needs decision above it (F3a)", () => {
    const card = `---
type: card
status: blocked
created: 2026-11-10
modified: 2026-11-15
---

## Needs decision
Old question, kept as a record.
- A. Old kept: stays

## Needs you
New question?
- A. New: goes
`;
    const body = parseCardBody(card);
    expect(body.needs?.question).toBe("New question?");
    const option = body.needs?.options[0];
    if (!option) throw new Error("expected option A");
    const result = answerCard(card, { kind: "decide", option }, "2026-11-18", null);
    expect(result).toContain(
      "## Needs decision\nOld question, kept as a record.\n- A. Old kept: stays\n",
    );
    expect(result).toContain("## Needs you\nNew question?\n**Owner, 2026-11-18:** A. New\n");
  });

  it("answers the first of two Needs you sections, leaving the second as written (F3b)", () => {
    const card = `---
type: card
status: blocked
created: 2026-11-10
modified: 2026-11-15
---

## Needs you
Old question?
- A. Old: one

## Done when
- [ ] one

## Needs you
New question?
- A. New: two
- B. Other: three
`;
    const body = parseCardBody(card);
    expect(body.needs?.question).toBe("Old question?");
    const option = body.needs?.options[0];
    if (!option) throw new Error("expected option A");
    const result = answerCard(card, { kind: "decide", option }, "2026-11-18", null);
    expect(result).toContain("## Needs you\nOld question?\n**Owner, 2026-11-18:** A. Old\n");
    expect(result).toContain("## Needs you\nNew question?\n- A. New: two\n- B. Other: three\n");
  });

  it("a '#' comment line inside a fenced code block does not end the section (F3d)", () => {
    const card = `---
type: card
status: blocked
created: 2026-11-10
modified: 2026-11-15
---

## Needs you
Which default goes in the config?
\`\`\`yaml
# default
retries: 3
\`\`\`
- A. Keep 3 (recommended): no change
- B. Use 5: slower failures

## Done when
- [ ] one
`;
    const body = parseCardBody(card);
    expect(body.needs?.options).toEqual([
      { letter: "A", label: "Keep 3", recommended: true, effect: "no change" },
      { letter: "B", label: "Use 5", recommended: false, effect: "slower failures" },
    ]);
    const result = answerCard(card, { kind: "reply", text: "Keep 3." }, "2026-11-18", null);
    expect(result).toContain("```yaml\n# default\nretries: 3\n```\n");
    expect(result).toContain("```\n**Owner, 2026-11-18:** Keep 3.\n");
    expect(result).not.toContain("- A. Keep 3");
  });

  it("a ``` line inside front matter does not fool the writer into missing the real sections (F2-F2a)", () => {
    const card = `---
type: card
status: blocked
created: 2026-11-10
modified: 2026-11-15
note: |
  \`\`\`not actually code
---

## Needs you
Ship?
- A. Ship: now

## Done when
- [ ] one

## Handoff
- 2026-11-18 · engineer · blocked · this card · waits · none
`;
    const body = parseCardBody(card);
    expect(body.needs?.question).toBe("Ship?");
    const option = body.needs?.options[0];
    if (!option) throw new Error("expected option A");
    const result = answerCard(card, { kind: "decide", option }, "2026-11-19", "engineer");
    expect(result).toContain("## Needs you\nShip?\n**Owner, 2026-11-19:** A. Ship\n");
    expect(result.match(/## Needs you/g)).toHaveLength(1);
    expect(result.match(/## Handoff/g)).toHaveLength(1);
  });
});

describe("readCard", () => {
  it("reads a valid note into source/sha256/body", () => {
    const result = readCard({
      note: { ref: "kanban/x.md", text: FILLED_CARD, source: FILLED_CARD, sha256: SHA },
    });
    expect(result?.source).toBe(FILLED_CARD);
    expect(result?.sha256).toBe(SHA);
    expect(result?.body.what).toBe("Decide whether the beta ships today.");
  });

  it("returns null when source is missing", () => {
    expect(readCard({ note: { sha256: SHA } })).toBeNull();
  });

  it("returns null when sha256 is not 64 lowercase hex", () => {
    expect(readCard({ note: { source: "x", sha256: "A".repeat(64) } })).toBeNull();
    expect(readCard({ note: { source: "x", sha256: "a".repeat(63) } })).toBeNull();
  });

  it("returns null when note is missing or not an object", () => {
    expect(readCard({})).toBeNull();
    expect(readCard({ note: "x" })).toBeNull();
  });
});

describe("cardDate", () => {
  it("formats a local timestamp as YYYY-MM-DD, zero-padded", () => {
    expect(cardDate(new Date(2026, 10, 18, 23, 59).getTime())).toBe("2026-11-18");
    expect(cardDate(new Date(2026, 0, 5, 0, 0).getTime())).toBe("2026-01-05");
  });
});

describe("parseDone and parseVerdict (exported for CardReader.tsx's fold labels)", () => {
  it("parseDone counts only top-level checkbox items, null when there are none", () => {
    expect(parseDone("- [x] one\n- [ ] two\n  - [x] nested\n")).toEqual({ done: 1, total: 2 });
    expect(parseDone("no items here\n")).toBeNull();
  });

  it("parseVerdict takes the last Verdict line, null when there is none", () => {
    expect(parseVerdict("Verdict: FAIL\nretried\nVerdict: PASS\n")).toBe("PASS");
    expect(parseVerdict("no verdict here\n")).toBeNull();
  });

  it.each([
    ["Verdict: FAIL\n```\nVerdict: PASS\n```", "FAIL"],
    ["Verdict: FAIL\n~~~\nVerdict: PASS\n~~~", "FAIL"],
    ["Verdict: PASS or FAIL", null],
    ["Verdict: PASS-ish, finding 2 unresolved", null],
    ["Verdict: PASS\n## Round 2\nVerdict: FAIL", "FAIL"],
    ["```\nVerdict: PASS\n```", null],
    ["Verdict: PASS\nRecheck tomorrow.", null],
    ["Verdict: PASS\r\n<!--\r\nVerdict: FAIL\r\n-->", "PASS"],
  ])("uses only the last line outside examples and comments in %j", (check, expected) => {
    expect(parseVerdict(check)).toBe(expected);
  });

  it("reads later rounds for the verdict while keeping the original findings", () => {
    const body = parseCardBody("## Check\nFirst run\nVerdict: PASS\n## Round 2\nVerdict: FAIL");
    expect(body.findings).toBe("First run");
    expect(body.verdict).toBe("FAIL");
  });
});

describe("card names in waits links", () => {
  it.each(["Spec .md", " Spec.md", " Spec .md", "Spec.markdown", "Spec.MD", "Spec.MARKDOWN"])(
    "matches the trimmed name of %s",
    (file) => {
      expect(nameOf(`kanban/${file}`)).toBe("Spec");
    },
  );
});

describe("answerCard", () => {
  const BLOCKED = `---
type: card
status: blocked
created: 2026-11-10
modified: 2026-11-15
up: "[[kanban-needs-you]]"
tags: [owner/engineer]
author: viki
---

# Ship the beta behind a flag

## Summary
What: Decide whether the beta ships today.
Now: Tests are green; waiting on the call.

## Needs you
Do we ship the beta now?
- A. Ship it (recommended): goes live today
- B. Wait: one more review cycle

## Done when
- [x] Tests green
- [ ] Owner decides

## Handoff
<!-- Newest first, about 200 characters each time a seat stops: YYYY-MM-DD · seat · status · notes touched · next step · blockers. -->
- 2026-11-15 · engineer · blocked · this card · waits on the owner · none

## Check
Verdict: PASS
`;

  const REVIEW = `---
type: card
status: review
created: 2026-11-10
modified: 2026-11-16
up: "[[kanban-needs-you]]"
tags: [owner/engineer]
author: viki
---

# Merge the parser PR

## Summary
What: Ready to merge PR #42?
Now: Checks are green.

## Needs you
Ready to merge PR #42?

## Done when
- [x] Tests green
- [x] Review requested

## Handoff
<!-- Newest first, about 200 characters each time a seat stops: YYYY-MM-DD · seat · status · notes touched · next step · blockers. -->
- 2026-11-16 · engineer · review · this card · ready for review · none

## Check
Verdict: PASS
`;

  // A stopped card (the plan's design): a task run ended while status was still "working".
  const WORKING = `---
type: card
status: working
created: 2026-11-10
modified: 2026-11-17
up: "[[kanban-needs-you]]"
tags: [owner/engineer]
author: viki
---

# Ship the beta behind a flag

## Summary
What: Decide whether the beta ships today.
Now: Engineer was writing tests.

## Needs you
Do we ship the beta now?
- A. Ship it (recommended): goes live today
- B. Wait: one more review cycle

## Done when
- [x] Tests green
- [ ] Owner decides

## Handoff
<!-- Newest first, about 200 characters each time a seat stops: YYYY-MM-DD · seat · status · notes touched · next step · blockers. -->
- 2026-11-17 · engineer · working · this card · writing tests · none

## Check
Verdict: PASS
`;

  function golden(source: string, answer: CardAnswer, seat: string | null, expected: string) {
    expect(answerCard(source, answer, "2026-11-18", seat)).toBe(expected);
    expect(answerCard(toCrlf(source), answer, "2026-11-18", seat)).toBe(toCrlf(expected));
  }

  it("decide: drops both options, keeps the question, appends the owner line", () => {
    golden(
      BLOCKED,
      {
        kind: "decide",
        option: { letter: "A", label: "Ship it", recommended: true, effect: "goes live today" },
      },
      "engineer",
      `---
type: card
status: todo
created: 2026-11-10
modified: 2026-11-18
up: "[[kanban-needs-you]]"
tags: [owner/engineer]
author: viki
---

# Ship the beta behind a flag

## Summary
What: Decide whether the beta ships today.
Now: Tests are green; waiting on the call.

## Needs you
Do we ship the beta now?
**Owner, 2026-11-18:** A. Ship it

## Done when
- [x] Tests green
- [ ] Owner decides

## Handoff
<!-- Newest first, about 200 characters each time a seat stops: YYYY-MM-DD · seat · status · notes touched · next step · blockers. -->
- 2026-11-18 · owner · todo · this card · answered on Kanban: A. Ship it; engineer continues · none
- 2026-11-15 · engineer · blocked · this card · waits on the owner · none

## Check
Verdict: PASS
`,
    );
  });

  it("reply: keeps a multi-line owner line, flattens it to spaces in Handoff, no seat omits continues", () => {
    golden(
      BLOCKED,
      { kind: "reply", text: "Let's wait.\nNeed one more review." },
      null,
      `---
type: card
status: todo
created: 2026-11-10
modified: 2026-11-18
up: "[[kanban-needs-you]]"
tags: [owner/engineer]
author: viki
---

# Ship the beta behind a flag

## Summary
What: Decide whether the beta ships today.
Now: Tests are green; waiting on the call.

## Needs you
Do we ship the beta now?
**Owner, 2026-11-18:** Let's wait.
Need one more review.

## Done when
- [x] Tests green
- [ ] Owner decides

## Handoff
<!-- Newest first, about 200 characters each time a seat stops: YYYY-MM-DD · seat · status · notes touched · next step · blockers. -->
- 2026-11-18 · owner · todo · this card · answered on Kanban: Let's wait. Need one more review. · none
- 2026-11-15 · engineer · blocked · this card · waits on the owner · none

## Check
Verdict: PASS
`,
    );
  });

  it("approve: Needs you body becomes exactly one line, status -> done, seat ignored", () => {
    golden(
      REVIEW,
      { kind: "approve" },
      "engineer",
      `---
type: card
status: done
created: 2026-11-10
modified: 2026-11-18
up: "[[kanban-needs-you]]"
tags: [owner/engineer]
author: viki
---

# Merge the parser PR

## Summary
What: Ready to merge PR #42?
Now: Checks are green.

## Needs you
**Owner, 2026-11-18:** Approved.

## Done when
- [x] Tests green
- [x] Review requested

## Handoff
<!-- Newest first, about 200 characters each time a seat stops: YYYY-MM-DD · seat · status · notes touched · next step · blockers. -->
- 2026-11-18 · owner · done · this card · approved on Kanban · none
- 2026-11-16 · engineer · review · this card · ready for review · none

## Check
Verdict: PASS
`,
    );
  });

  it("send back: Needs you body is the note, status stays todo, seat adds continues", () => {
    golden(
      REVIEW,
      { kind: "send_back", note: "Please add a test for the empty-input case." },
      "engineer",
      `---
type: card
status: todo
created: 2026-11-10
modified: 2026-11-18
up: "[[kanban-needs-you]]"
tags: [owner/engineer]
author: viki
---

# Merge the parser PR

## Summary
What: Ready to merge PR #42?
Now: Checks are green.

## Needs you
**Owner, 2026-11-18:** Sent back: Please add a test for the empty-input case.

## Done when
- [x] Tests green
- [x] Review requested

## Handoff
<!-- Newest first, about 200 characters each time a seat stops: YYYY-MM-DD · seat · status · notes touched · next step · blockers. -->
- 2026-11-18 · owner · todo · this card · sent back on Kanban: Please add a test for the empty-input case.; engineer continues · none
- 2026-11-16 · engineer · review · this card · ready for review · none

## Check
Verdict: PASS
`,
    );
  });

  it("review: status -> review, Needs you left exactly as written, fixed Handoff line, seat ignored", () => {
    golden(
      WORKING,
      { kind: "review" },
      "engineer",
      `---
type: card
status: review
created: 2026-11-10
modified: 2026-11-18
up: "[[kanban-needs-you]]"
tags: [owner/engineer]
author: viki
---

# Ship the beta behind a flag

## Summary
What: Decide whether the beta ships today.
Now: Engineer was writing tests.

## Needs you
Do we ship the beta now?
- A. Ship it (recommended): goes live today
- B. Wait: one more review cycle

## Done when
- [x] Tests green
- [ ] Owner decides

## Handoff
<!-- Newest first, about 200 characters each time a seat stops: YYYY-MM-DD · seat · status · notes touched · next step · blockers. -->
- 2026-11-18 · owner · review · this card · moved to review as is on Kanban · none
- 2026-11-17 · engineer · working · this card · writing tests · none

## Check
Verdict: PASS
`,
    );
  });

  it("cancel: status -> cancelled, Needs you left exactly as written, fixed Handoff line, no seat needed", () => {
    golden(
      WORKING,
      { kind: "cancel" },
      null,
      `---
type: card
status: cancelled
created: 2026-11-10
modified: 2026-11-18
up: "[[kanban-needs-you]]"
tags: [owner/engineer]
author: viki
---

# Ship the beta behind a flag

## Summary
What: Decide whether the beta ships today.
Now: Engineer was writing tests.

## Needs you
Do we ship the beta now?
- A. Ship it (recommended): goes live today
- B. Wait: one more review cycle

## Done when
- [x] Tests green
- [ ] Owner decides

## Handoff
<!-- Newest first, about 200 characters each time a seat stops: YYYY-MM-DD · seat · status · notes touched · next step · blockers. -->
- 2026-11-18 · owner · cancelled · this card · cancelled on Kanban · none
- 2026-11-17 · engineer · working · this card · writing tests · none

## Check
Verdict: PASS
`,
    );
  });

  it("throws when front matter has no status: line", () => {
    const noStatus = `---
type: card
created: 2026-11-10
modified: 2026-11-15
---

## Needs you
Ready?

## Done when
- [ ] thing
`;
    expect(() => answerCard(noStatus, { kind: "approve" }, "2026-11-18", null)).toThrow();
  });

  it("throws when there is no front matter at all", () => {
    expect(() =>
      answerCard("## Needs you\nHi\n", { kind: "approve" }, "2026-11-18", null),
    ).toThrow();
  });

  it("inserts a missing Needs you section right before Done when", () => {
    const noNeeds = `---
type: card
status: blocked
created: 2026-11-10
modified: 2026-11-15
---

## Done when
- [ ] thing

## Handoff
- 2026-11-15 · engineer · blocked · this card · note · none
`;
    const result = answerCard(
      noNeeds,
      { kind: "reply", text: "Go ahead." },
      "2026-11-18",
      "engineer",
    );
    expect(result).toBe(`---
type: card
status: todo
created: 2026-11-10
modified: 2026-11-18
---

## Needs you
**Owner, 2026-11-18:** Go ahead.

## Done when
- [ ] thing

## Handoff
- 2026-11-18 · owner · todo · this card · answered on Kanban: Go ahead.; engineer continues · none
- 2026-11-15 · engineer · blocked · this card · note · none
`);
  });

  it("decide/reply on a truly empty Needs you section inserts right after the heading", () => {
    const empty = `---
type: card
status: blocked
created: 2026-11-10
modified: 2026-11-15
---

## Needs you
## Done when
- [ ] thing
`;
    const result = answerCard(empty, { kind: "reply", text: "Go." }, "2026-11-18", null);
    expect(result).toBe(`---
type: card
status: todo
created: 2026-11-10
modified: 2026-11-18
---

## Needs you
**Owner, 2026-11-18:** Go.
## Done when
- [ ] thing

## Handoff
- 2026-11-18 · owner · todo · this card · answered on Kanban: Go. · none
`);
  });

  it("approve with no following heading adds no forced blank line, and still appends Handoff", () => {
    const lastSection = `---
type: card
status: review
created: 2026-11-10
modified: 2026-11-15
---

## Needs you
Ready?
`;
    const result = answerCard(lastSection, { kind: "approve" }, "2026-11-18", null);
    expect(result).toBe(`---
type: card
status: done
created: 2026-11-10
modified: 2026-11-18
---

## Needs you
**Owner, 2026-11-18:** Approved.

## Handoff
- 2026-11-18 · owner · done · this card · approved on Kanban · none
`);
  });

  it("appends a missing Needs you section at the end when Done when is also missing", () => {
    const neither = `---
type: card
status: blocked
created: 2026-11-10
modified: 2026-11-15
---

## Check
Verdict: PASS
`;
    const option = { letter: "A", label: "Go", recommended: false, effect: null };
    const result = answerCard(neither, { kind: "decide", option }, "2026-11-18", null);
    expect(result).toBe(`---
type: card
status: todo
created: 2026-11-10
modified: 2026-11-18
---

## Check
Verdict: PASS

## Needs you
**Owner, 2026-11-18:** A. Go

## Handoff
- 2026-11-18 · owner · todo · this card · answered on Kanban: A. Go · none
`);
  });

  it("appends a missing Handoff section at the end", () => {
    const noHandoff = `---
type: card
status: blocked
created: 2026-11-10
modified: 2026-11-15
---

## Needs you
Ready?

## Done when
- [ ] thing
`;
    const result = answerCard(noHandoff, { kind: "approve" }, "2026-11-18", null);
    expect(result).toBe(`---
type: card
status: done
created: 2026-11-10
modified: 2026-11-18
---

## Needs you
**Owner, 2026-11-18:** Approved.

## Done when
- [ ] thing

## Handoff
- 2026-11-18 · owner · done · this card · approved on Kanban · none
`);
  });

  it("Reply on a legacy bold-option section drops nothing (F2 writer)", () => {
    const card = `---
type: card
status: blocked
created: 2026-11-10
modified: 2026-11-15
---

## Needs decision
Should the change be committed to \`main\`?
- **A. Approve (recommended).** Notes.
- B. Wait: notes.

## Done when
- [ ] thing
`;
    const result = answerCard(card, { kind: "reply", text: "Go with B." }, "2026-11-18", null);
    expect(result).toContain("- **A. Approve (recommended).** Notes.");
    expect(result).toContain("- B. Wait: notes.");
    expect(result).toContain("**Owner, 2026-11-18:** Go with B.");
  });

  it("adds a newline before the owner line when the question had none (F4)", () => {
    const card = `---
type: card
status: blocked
created: 2026-11-10
modified: 2026-11-15
---

## Needs decision
Ship it now?`;
    const result = answerCard(card, { kind: "reply", text: "Yes." }, "2026-11-19", null);
    expect(result).toContain("Ship it now?\n**Owner, 2026-11-19:** Yes.\n");
    expect(result).not.toContain("Ship it now?**Owner");
  });

  it("adds a newline before the handoff line when the EOF comment had none (F4)", () => {
    const card = `---
type: card
status: blocked
created: 2026-11-10
modified: 2026-11-15
---

## Needs you
Ready?

## Handoff
<!-- Newest first. -->`;
    const result = answerCard(card, { kind: "approve" }, "2026-11-19", null);
    expect(result).toContain(
      "<!-- Newest first. -->\n- 2026-11-19 · owner · done · this card · approved on Kanban · none\n",
    );
    expect(result).not.toContain("-->- 2026-11-19");
  });

  it("Decide keeps the template comment's example options untouched (F5, kills M1)", () => {
    const template = `---
type: card
status: blocked
created: 2026-11-10
modified: 2026-11-17
up: "[[<project overview>]]"
tags: [owner/<seat>]
author: viki
---

# Ship the beta behind a flag
<!-- This heading is the card's title: add no title: line above. Keep tags: on one line. -->

## Summary
What: Decide whether the beta ships today.
Now: Tests are green; waiting on the call.

## Needs you
<!-- Only while the card is blocked or in review. One question, then options such as:
- A. <label> (recommended): <what happens>
- B. <label>: <what happens>
No options when the owner must give an input instead. The answer goes under the question: **Owner, YYYY-MM-DD:** <their words>. -->
Do we ship the beta now?
- A. Ship it (recommended): goes live today
- B. Wait: one more review cycle

## Done when
- [ ] <checkable item>

## Handoff
<!-- Newest first, about 200 characters each time a seat stops: YYYY-MM-DD · seat · status · notes touched · next step · blockers. -->

## Check
<!-- The verifier's verdict, pasted whole. -->
`;
    const option = { letter: "A", label: "Ship it", recommended: true, effect: "goes live today" };
    const result = answerCard(template, { kind: "decide", option }, "2026-11-18", "engineer");
    expect(result).toContain("- A. <label> (recommended): <what happens>");
    expect(result).toContain("- B. <label>: <what happens>");
    expect(result).not.toContain("- A. Ship it (recommended): goes live today");
    expect(result).not.toContain("- B. Wait: one more review cycle");
    expect(result).toContain("**Owner, 2026-11-18:** A. Ship it");
  });

  it("answers an existing legacy Needs decision instead of adding a new Needs you (F5, kills M2)", () => {
    const card = `---
type: card
status: blocked
created: 2026-11-10
modified: 2026-11-15
---

## Done when
- [ ] one

## Handoff
- 2026-11-17 · engineer · blocked · this card · waits on the owner · none

## Needs decision
Ship it now?
- A. Ship: today

## Check
Verdict: PASS
`;
    const option = { letter: "A", label: "Ship", recommended: false, effect: "today" };
    const result = answerCard(card, { kind: "decide", option }, "2026-11-18", "engineer");
    expect(result).toContain("## Needs decision\nShip it now?\n**Owner, 2026-11-18:** A. Ship\n");
    expect(result).not.toContain("## Needs you");
  });

  it("inserts a missing modified: line after status: (F5, kills M3)", () => {
    const noModified = `---
type: card
status: blocked
created: 2026-11-10
---

## Needs you
Ready?

## Done when
- [ ] thing
`;
    const result = answerCard(noModified, { kind: "approve" }, "2026-11-18", null);
    expect(result).toContain("status: done\nmodified: 2026-11-18\n");
  });

  it("does not crash on a Needs section with 100k+ lines (F2b)", () => {
    const filler = "line\n".repeat(150_000);
    const card = `---
type: card
status: blocked
created: 2026-11-10
modified: 2026-11-15
---

## Needs you
Q?
${filler}
## Done when
- [ ] one
`;
    let result = "";
    expect(() => {
      result = answerCard(card, { kind: "reply", text: "ok" }, "2026-11-19", null);
    }).not.toThrow();
    expect(result).toContain("**Owner, 2026-11-19:** ok");
    expect(result).toContain("## Done when\n- [ ] one\n");
  });

  it("does not glue a new Handoff heading onto a trailing whitespace-only line with no EOL (F2d)", () => {
    const card = `---
type: card
status: blocked
created: 2026-11-10
modified: 2026-11-15
---

## Needs you
Ready?

## Done when
- [ ] one
   `;
    const result = answerCard(card, { kind: "approve" }, "2026-11-19", null);
    expect(result).not.toContain("   ## Handoff");
    expect(result).toContain(
      "## Handoff\n- 2026-11-19 · owner · done · this card · approved on Kanban · none\n",
    );
  });
});

describe("mergedCard", () => {
  const IN_REVIEW = `---
type: card
status: review
created: 2026-11-10
modified: 2026-11-15
---

# Fix login

## Needs you
Ready to merge?
- A. Merge: ship it

## Done when
- [x] one

## Handoff
- 2026-11-15 · engineer · review · this card · done · none
`;

  it("sets status done and modified, adds the Handoff line on top, and leaves Needs you alone", () => {
    const result = mergedCard(IN_REVIEW, 41, "2026-12-07");
    expect(result).toBe(
      IN_REVIEW.replace("status: review", "status: done")
        .replace("modified: 2026-11-15", "modified: 2026-12-07")
        .replace(
          "## Handoff\n",
          "## Handoff\n- 2026-12-07 · owner · done · this card · merged PR #41 on its worktree page · none\n",
        ),
    );
    expect(result).toContain("## Needs you\nReady to merge?\n- A. Merge: ship it\n");
    expect(newestHandoff(result ?? "")).toEqual({
      line: "- 2026-12-07 · owner · done · this card · merged PR #41 on its worktree page · none",
      seat: "owner",
      status: "done",
    });
  });

  it("keeps CRLF and the BOM, writing new lines with CRLF", () => {
    const result = mergedCard(toCrlf(IN_REVIEW), 41, "2026-12-07");
    expect(result).toBe(toCrlf(mergedCard(IN_REVIEW, 41, "2026-12-07") ?? ""));
    expect(result?.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    expect(result?.startsWith("﻿---\r\n")).toBe(true);
    expect(result).toContain("status: done\r\n");
  });

  it("adds a Handoff section when the card has none", () => {
    const bare = "---\ntype: card\nstatus: review\nmodified: 2026-11-15\n---\n\n## Needs you\nQ?\n";
    const result = mergedCard(bare, 7, "2026-12-07");
    expect(result).toContain("status: done\nmodified: 2026-12-07\n");
    expect(result).toContain(
      "## Handoff\n- 2026-12-07 · owner · done · this card · merged PR #7 on its worktree page · none\n",
    );
  });

  it("is null for a card not in review", () => {
    for (const status of ["done", "todo", "working", "cancelled", "reviewed", ""]) {
      expect(
        mergedCard(IN_REVIEW.replace("status: review", `status: ${status}`), 41, "d"),
      ).toBeNull();
    }
  });

  it("is null when the front matter has no status line or no closed front matter", () => {
    expect(mergedCard("## Needs you\nHi\n", 41, "2026-12-07")).toBeNull();
    expect(mergedCard(IN_REVIEW.replace("status: review\n", ""), 41, "2026-12-07")).toBeNull();
    expect(mergedCard("---\nstatus: review\n\n## Needs you\n", 41, "2026-12-07")).toBeNull();
  });

  it("reads a quoted or commented review as review, and keeps the line's own words out", () => {
    for (const line of [
      'status: "review"',
      "status: 'review'",
      "status: review # moved",
      "status:review",
    ]) {
      const result = mergedCard(IN_REVIEW.replace("status: review", line), 41, "2026-12-07");
      expect(result).toContain("status: done\n");
      expect(result).not.toContain(line);
    }
    expect(mergedCard(IN_REVIEW.replace("status: review", 'status: "review'), 41, "d")).toBeNull();
    expect(mergedCard(IN_REVIEW.replace("status: review", "status: review#x"), 41, "d")).toBeNull();
  });

  it("with a repeated status key the last one decides, as the writer rewrites the last", () => {
    const front = (first: string, last: string) =>
      IN_REVIEW.replace("status: review\n", `status: ${first}\nstatus: ${last}\n`);
    expect(mergedCard(front("review", "working"), 41, "2026-12-07")).toBeNull();
    const result = mergedCard(front("working", "review"), 41, "2026-12-07");
    expect(result).toContain("status: working\nstatus: done\n");
  });

  it("is null for a closing fence that is not exactly ---", () => {
    for (const fence of ["----", "--- ", "---x"]) {
      expect(
        mergedCard(IN_REVIEW.replace("\n---\n\n# Fix", `\n${fence}\n\n# Fix`), 41, "d"),
      ).toBeNull();
    }
  });

  it("reads a status line below a BOM and CRLF front matter", () => {
    const result = mergedCard(
      toCrlf(IN_REVIEW.replace("status: review", "status: 'review'")),
      7,
      "d",
    );
    expect(result).toContain("status: done\r\n");
  });
});

describe("answerWakes", () => {
  it("is true for decide, reply and send_back", () => {
    const option = { letter: "A", label: "x", recommended: false, effect: null };
    expect(answerWakes({ kind: "decide", option })).toBe(true);
    expect(answerWakes({ kind: "reply", text: "x" })).toBe(true);
    expect(answerWakes({ kind: "send_back", note: "x" })).toBe(true);
  });

  it("is false for approve, review and cancel", () => {
    expect(answerWakes({ kind: "approve" })).toBe(false);
    expect(answerWakes({ kind: "review" })).toBe(false);
    expect(answerWakes({ kind: "cancel" })).toBe(false);
  });
});

describe("newestHandoff", () => {
  it("reads the line, seat and status of the Handoff section's first entry", () => {
    expect(newestHandoff(FILLED_CARD)).toEqual({
      line: "- 2026-11-17 · engineer · blocked · this card · waits on the owner · none",
      seat: "engineer",
      status: "blocked",
    });
  });

  it("picks the first entry, not a later one", () => {
    const card = `## Handoff
- 2026-11-18 · owner · review · this card · newest · none
- 2026-11-17 · engineer · blocked · this card · older · none
`;
    expect(newestHandoff(card)?.line).toBe(
      "- 2026-11-18 · owner · review · this card · newest · none",
    );
  });

  it("is null when the card has no Handoff section", () => {
    expect(newestHandoff("## Summary\nWhat: x\n")).toBeNull();
  });

  it("is null when the section holds only a comment, no entry line yet", () => {
    expect(newestHandoff(BLANK_CARD)).toBeNull();
  });

  it("is null when the first entry line is missing its seat or status field", () => {
    expect(newestHandoff("## Handoff\n- 2026-11-18 · engineer\n")).toBeNull();
    expect(newestHandoff("## Handoff\n- 2026-11-18\n")).toBeNull();
  });

  it("a heading pasted into a reply does not become a section of the card", () => {
    const text = "Use this list:\n## Done when\n- [ ] pasted\n```\n## in code\n```";
    const after = answerCard(FILLED_CARD, { kind: "reply", text }, "2026-11-19", "engineer");
    expect(after).toContain("\n\\## Done when\n- [ ] pasted\n```\n## in code\n```\n");
    expect(parseCardBody(after).done).toEqual(parseCardBody(FILLED_CARD).done);
  });

  it("a comment left open in a reply does not hide the verifier's verdict", () => {
    const card = `${FILLED_CARD}\n## Check\n<!-- PASS or FAIL. -->\nVerdict: PASS\n`;
    for (const text of ["Remove the <!-- mark", "Look:\n```\n<!-- here\n```"]) {
      const after = answerCard(card, { kind: "reply", text }, "2026-11-19", "engineer");
      expect(after).toContain("<\\!--");
      expect(parseCardBody(after).verdict).toBe("PASS");
    }
    const closed = { kind: "reply", text: "Keep <!-- this --> as it is" } as const;
    expect(answerCard(card, closed, "2026-11-19", null)).toContain("Keep <!-- this --> as it is");
  });

  it("does not end the section early at a heading-looking line inside a fence (fence-aware)", () => {
    // Without `findSection`'s fence-awareness, "# not a real heading" would end the section right
    // there, and the real entry below the fence would fall outside it (null, not found).
    const card = `## Handoff
\`\`\`text
# not a real heading
still inside the fence, not an entry
\`\`\`
- 2026-11-18 · engineer · blocked · this card · real entry · none

## Check
Verdict: PASS
`;
    expect(newestHandoff(card)).toEqual({
      line: "- 2026-11-18 · engineer · blocked · this card · real entry · none",
      seat: "engineer",
      status: "blocked",
    });
  });

  it("parses the same whether the source is LF or BOM+CRLF", () => {
    expect(newestHandoff(toCrlf(FILLED_CARD))).toEqual(newestHandoff(FILLED_CARD));
  });
});

describe("handOffSeat", () => {
  const entry = (seat: string, status: string) =>
    `## Handoff\n- 2026-12-10 · ${seat} · ${status} · this card · note · none\n`;

  it("is the newest line's seat when its status is todo", () => {
    expect(handOffSeat(entry("writer", "todo"))).toBe("writer");
  });

  it("is null for owner and verifier, another status, or no entry", () => {
    expect(handOffSeat(entry("owner", "todo"))).toBeNull();
    expect(handOffSeat(entry("verifier", "todo"))).toBeNull();
    expect(handOffSeat(entry("writer", "review"))).toBeNull();
    expect(handOffSeat("## Summary\nWhat: x\n")).toBeNull();
  });

  it("reads only the newest line", () => {
    const card = `${entry("writer", "review")}- 2026-12-09 · writer · todo · this card · old · none\n`;
    expect(handOffSeat(card)).toBeNull();
  });
});

describe("cardWaits", () => {
  const card = (front: string) => `---\ntype: card\n${front}\n---\n\n## Summary\nWhat: x\n`;

  it("reads the names a waits line links", () => {
    expect(cardWaits(card('waits: "[[Write the brief]] [[Draft the plan]]"'))).toEqual([
      "Write the brief",
      "Draft the plan",
    ]);
  });

  it("strips one pair of single or double quotes, or none", () => {
    expect(cardWaits(card("waits: '[[A]]'"))).toEqual(["A"]);
    expect(cardWaits(card("waits: [[A]]"))).toEqual(["A"]);
    expect(cardWaits(card('waits: "[[A]]'))).toEqual(["A"]);
  });

  it("drops aliases and headings, keeping the target name", () => {
    expect(cardWaits(card('waits: "[[Brief|the brief]] [[Plan#Steps]] [[Doc#Top|doc]]"'))).toEqual([
      "Brief",
      "Plan",
      "Doc",
    ]);
  });

  it("trims names and drops empty ones", () => {
    expect(cardWaits(card('waits: "[[ A ]] [[   ]]"'))).toEqual(["A"]);
  });

  it("keeps the first of a duplicate", () => {
    expect(cardWaits(card('waits: "[[A]] [[B]] [[A]]"'))).toEqual(["A", "B"]);
  });

  it("takes the last waits line", () => {
    expect(cardWaits(card('waits: "[[A]]"\nwaits: "[[B]]"'))).toEqual(["B"]);
  });

  it("reads LF, CRLF and BOM+CRLF alike", () => {
    const lf = card('waits: "[[A]] [[B]]"');
    expect(cardWaits(toCrlf(lf))).toEqual(["A", "B"]);
    expect(cardWaits(lf.replace(/\n/g, "\r\n"))).toEqual(["A", "B"]);
    expect(cardWaits(lf.replace(/\n/g, "\r"))).toEqual(["A", "B"]);
  });

  it("is empty with no front matter, an unclosed one, or no waits line", () => {
    expect(cardWaits('waits: "[[A]]"\n\n## Summary\n')).toEqual([]);
    expect(cardWaits('---\nwaits: "[[A]]"\n\n## Summary\n')).toEqual([]);
    expect(cardWaits(card("tags: [a]"))).toEqual([]);
    expect(cardWaits(card("waits:"))).toEqual([]);
  });

  it("ignores a waits line in the body or inside a fence", () => {
    const body = `${card("tags: [a]")}waits: "[[A]]"\n\`\`\`yaml\n---\nwaits: "[[B]]"\n---\n\`\`\`\n`;
    expect(cardWaits(body)).toEqual([]);
  });

  it("ignores a waits line that is indented or a longer key", () => {
    expect(cardWaits(card('  waits: "[[A]]"'))).toEqual([]);
    expect(cardWaits(card('waits_for: "[[A]]"'))).toEqual([]);
  });

  it("reads a block list: quoted, unquoted, alias and heading items", () => {
    const list = 'waits:\n  - "[[Part A]]"\n  - [[Part B|b]]\n  - "[[Part C#Top]]"\n\t- \'[[D]]\'';
    expect(cardWaits(card(list))).toEqual(["Part A", "Part B", "Part C", "D"]);
  });

  it("reads a block list in CRLF and BOM+CRLF", () => {
    const lf = card('waits:\n  - "[[A]]"\n  - "[[B]]"');
    expect(cardWaits(lf.replace(/\n/g, "\r\n"))).toEqual(["A", "B"]);
    expect(cardWaits(toCrlf(lf))).toEqual(["A", "B"]);
  });

  it("ends a block list at the next key and the last waits wins", () => {
    expect(cardWaits(card('waits:\n  - "[[A]]"\ntags: [a]\n  - "[[X]]"'))).toEqual(["A"]);
    expect(cardWaits(card('waits:\n  - "[[A]]"\nwaits: "[[B]]"'))).toEqual(["B"]);
    expect(cardWaits(card('waits: "[[A]]"\nwaits:\n  - "[[B]]"'))).toEqual(["B"]);
  });

  it("gives no waits for an empty value, and none of them is unreadable", () => {
    for (const front of ["waits:", 'waits: ""', "waits: ''", "waits: []", "waits:\ntags: [a]"]) {
      expect(waitsLine(card(front))).toEqual({
        names: [],
        raw: expect.any(String),
        unreadable: false,
      });
    }
  });

  it("calls a non-empty value without a link unreadable and keeps it as written", () => {
    expect(waitsLine(card("waits: A and B"))).toEqual({
      names: [],
      raw: "A and B",
      unreadable: true,
    });
    expect(waitsLine(card('waits: "Part A"')).unreadable).toBe(true);
    expect(waitsLine(card("waits:\n  - Part A\n  - Part B"))).toEqual({
      names: [],
      raw: "Part A Part B",
      unreadable: true,
    });
    expect(waitsLine(card('waits:\n  - "[[ ]]"')).unreadable).toBe(true);
    expect(waitsLine(card('waits: "[[A]] and more"')).unreadable).toBe(false);
  });
});

describe("handoffKeyText (the review key's text, A-12, A-13)", () => {
  const REVIEW = "- 2026-11-18 · engineer · review · this card · ready for review · none";
  const VERIFIER_LINE = "- 2026-11-30 · verifier · review · this card · note · none";
  const NON_ENTRY = "- Verdict: FAIL";

  it("joins every Handoff entry, trimmed and in order, by LF, and nothing from other sections", () => {
    const card =
      "## Handoff\n" +
      "<!-- Newest first. -->\n" +
      "  - 2026-11-18 · engineer · review · this card · second review · none  \n" +
      "- 2026-11-17 · engineer · review · this card · first review · none\n" +
      "\n" +
      "## Check\n" +
      "- a finding, not a Handoff entry\n";
    expect(handoffKeyText(card)).toBe(
      "- 2026-11-18 · engineer · review · this card · second review · none\n" +
        "- 2026-11-17 · engineer · review · this card · first review · none",
    );
  });

  it("is the newest entry itself when the section has one entry", () => {
    expect(handoffKeyText(FILLED_CARD)).toBe(newestHandoff(FILLED_CARD)?.line);
  });

  it("is null when the card has no Handoff section, or the section has no entry", () => {
    expect(handoffKeyText("## Summary\nWhat: x\n")).toBeNull();
    expect(handoffKeyText(BLANK_CARD)).toBeNull();
  });

  it("skips a Handoff heading inside the front matter or a fence", () => {
    const card =
      "---\ntype: card\n## Handoff\n- in the front matter\n---\n\n" +
      "```text\n## Handoff\n- inside a fence\n```\n\n" +
      `## Handoff\n${REVIEW}\n`;
    expect(handoffKeyText(card)).toBe(REVIEW);
  });

  it("reads differently once a re-review repeats the newest entry above it", () => {
    expect(handoffKeyText(`## Handoff\n${REVIEW}\n${REVIEW}\n`)).toBe(`${REVIEW}\n${REVIEW}`);
    expect(handoffKeyText(`## Handoff\n${REVIEW}\n${REVIEW}\n`)).not.toBe(
      handoffKeyText(`## Handoff\n${REVIEW}\n`),
    );
  });

  it("stays the same when only ## Check changes", () => {
    const rechecked = FILLED_CARD.replace(
      "Verdict: FAIL\nRan again after a fix.\nVerdict: PASS\n",
      "One finding.\nVerdict: FAIL\n",
    );
    expect(rechecked).not.toBe(FILLED_CARD);
    expect(handoffKeyText(rechecked)).toBe(handoffKeyText(FILLED_CARD));
  });

  it("reads the same whether the source is LF or BOM+CRLF", () => {
    expect(handoffKeyText(toCrlf(FILLED_CARD))).toBe(handoffKeyText(FILLED_CARD));
  });

  it("a Verifier entry anywhere in Handoff leaves the key unchanged (R5-6)", () => {
    const base = handoffKeyText(`## Handoff\n${REVIEW}\n`);
    expect(handoffKeyText(`## Handoff\n${VERIFIER_LINE}\n${REVIEW}\n`)).toBe(base);
    expect(handoffKeyText(`## Handoff\n${REVIEW}\n${VERIFIER_LINE}\n`)).toBe(base);
  });

  it("a non-entry bullet anywhere in Handoff leaves the key unchanged (R5-6)", () => {
    const base = handoffKeyText(`## Handoff\n${REVIEW}\n`);
    expect(handoffKeyText(`## Handoff\n${NON_ENTRY}\n${REVIEW}\n`)).toBe(base);
    expect(handoffKeyText(`## Handoff\n${REVIEW}\n${NON_ENTRY}\n`)).toBe(base);
  });

  it("a repeated worker entry on top still changes the key even beside Verifier and non-entry lines (R5-6)", () => {
    const base = handoffKeyText(`## Handoff\n${VERIFIER_LINE}\n${REVIEW}\n`);
    const repeated = handoffKeyText(`## Handoff\n${REVIEW}\n${VERIFIER_LINE}\n${REVIEW}\n`);
    expect(repeated).not.toBe(base);
  });

  it("is null when Handoff holds only Verifier entries, non-entry lines, or both (R5-6)", () => {
    expect(handoffKeyText(`## Handoff\n${VERIFIER_LINE}\n`)).toBeNull();
    expect(handoffKeyText(`## Handoff\n${NON_ENTRY}\n`)).toBeNull();
    expect(handoffKeyText(`## Handoff\n${VERIFIER_LINE}\n${NON_ENTRY}\n`)).toBeNull();
  });
});

describe("Verifier inputs", () => {
  it("canonicalizes the predicate, ignoring tick marks, comments and evidence", () => {
    const request = "## Request\nExport <!--private-->orders\n## Done when\n";
    const items = "- [x] CSV\n  see: report.csv\n- [ ] No gaps\n";
    expect(predicateText(toCrlf(request + items))).toBe('["Export orders","CSV","No gaps"]');
    expect(predicateText(`${request}- [ ]\n`)).toBeNull();
    expect(predicateText(request)).toBeNull();
    expect(predicateText(request + "- [ ] Reject imports\n  unless signed\n  run: verify")).toBe(
      '["Export orders","Reject imports\\nunless signed"]',
    );
    expect(predicateText(`## Done when\n${items}`)).toBeNull();
  });

  it("excludes a saved verifier alias from the review key", () => {
    const source = "## Handoff\n- 2026-12-12 · checker · review · this card · ready\n";
    expect(newestHandoff(source)?.seat).toBe("verifier");
    expect(handoffKeyText(source)).toBeNull();
  });
});

it("includes recent assumptions and sourced Chief answers but requires a server merge", () => {
  const now = new Date(2026, 11, 18, 12).getTime();
  const rows = [
    "- 2026-12-18 · engineer · done · this card · merged PR #8 · none",
    "- 2026-12-17 · chief · todo · this card · answered: [[Rule]] · none",
    "- 2026-12-12 · writer · review · this card · assumed: local · none",
    "- 2026-12-11 · writer · todo · this card · assumed: old · none",
  ];
  const source = `## Handoff\n${rows.join("\n")}`;
  expect(cardDecisions(source, now, false)).toEqual(rows.slice(1, 3));
  expect(cardDecisions(source, now, true)).toEqual(rows.slice(0, 3));
  expect(cardDecisions(source.replace("merged PR", "PR"), now, true)).toHaveLength(3);
  expect(
    cardDecisions("## Handoff", now, true, { number: 34, at: new Date(now).toISOString() }),
  ).toEqual(["- 2026-12-18 · merged PR #34"]);
  expect(
    cardDecisions(source, now, true, {
      number: 8,
      at: new Date(now - 8 * 86_400_000).toISOString(),
    }),
  ).toEqual(rows.slice(1, 3));
});

it.each([
  { mark: "```", answer: { kind: "reply", text: "This one:\n```\nerror: exit 1" } },
  { mark: "````", answer: { kind: "send_back", note: "Fails:\n````\nerror: exit 1" } },
  { mark: "~~~", answer: { kind: "reply", text: "This one:\n~~~\nerror: exit 1" } },
] as const)("a $mark fence the owner leaves open in a $answer.kind is closed", (open) => {
  const { mark, answer } = open;
  const card = [
    "---",
    "status: blocked",
    "modified: 2026-12-01",
    "---",
    "## Needs you",
    "Which log is it?",
    "",
    "## Handoff",
    "- 2026-12-01 · engineer · blocked · this card · waits · none",
    "",
  ].join("\n");
  const saved = answerCard(card, answer, "2026-12-02", "engineer");
  expect(newestHandoff(saved)).toMatchObject({ seat: "owner" });
  expect(saved).toContain(`error: exit 1\n${mark}\n`);
  expect(saved.match(/^## Handoff$/gm)).toHaveLength(1);
});
