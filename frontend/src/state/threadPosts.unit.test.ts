// @vitest-environment node
import { describe, expect, it } from "vitest";
import { isStepLabel, latestNote, NOTE_CHARS, noteLine, threadPost } from "./threadPosts";
import type { Block, NoticeBlock, TextBlock, Turn } from "./view";

function turn(blocks: Block[], extra: Partial<Turn> = {}): Turn {
  return {
    id: "turn-1",
    user: null,
    blocks,
    status: "running",
    usage: null,
    durationMs: 0,
    history: false,
    ...extra,
  };
}

function text(id: string, value: string, extra: Partial<TextBlock> = {}): TextBlock {
  return { kind: "text", id, text: value, done: true, ...extra };
}

function thinking(id = "thinking"): Block {
  return { kind: "thinking", id, text: "", done: true, durationMs: 1 };
}

function tools(id = "tools"): Block {
  return { kind: "tools", id, rows: [] };
}

function routing(id = "routing"): Block {
  return {
    kind: "routing",
    id,
    agent: "helper",
    model: "",
    description: "",
    reason: "",
    status: "completed",
    tools: [],
  };
}

function notice(id: string, tone: NoticeBlock["tone"]): NoticeBlock {
  return { kind: "notice", id, tone, subject: "subject", detail: "detail" };
}

const PACKET =
  'VIKI_RESULT {"to":null,"objective":"o","artifacts":[],"decisions":[],"questions":[],' +
  '"next_gate":"work","criteria":[],"evidence":[],"verdict":null,"progress":"p"}';

describe("threadPost", () => {
  it("1: strips the trailing directive; later text is the post, earlier text is a note", () => {
    const source = turn(
      [
        thinking(),
        text("note-1", "I'll check the spec."),
        tools(),
        text("reply-1", "Shipped X\nVIKI_DONE"),
      ],
      { id: "turn-1", status: "success" },
    );
    const { post, notes } = threadPost(source);
    expect(post.blocks).toEqual([text("reply-1", "Shipped X")]);
    expect(post.id).toBe(source.id);
    expect(post.status).toBe(source.status);
    expect(notes).toEqual([{ id: "note-1", text: "I'll check the spec." }]);
  });

  it("2: a text-only turn keeps every block as the post and has no notes", () => {
    const source = turn([text("a", "Hi"), text("b", "there")], { status: "success" });
    const { post, notes } = threadPost(source);
    expect(post.blocks).toEqual([text("a", "Hi"), text("b", "there")]);
    expect(notes).toEqual([]);
  });

  it("3: a trailing hook notice after the reply is dropped from the post", () => {
    const source = turn([tools(), text("f", "Final"), notice("hook-1", "hook")], {
      status: "success",
    });
    const { post } = threadPost(source);
    expect(post.blocks).toEqual([text("f", "Final")]);
  });

  it("4: fallback - a turn ending on tools posts its last earlier text", () => {
    const source = turn([text("p", "Plan"), tools()], { status: "success" });
    const { post, notes } = threadPost(source);
    expect(post.blocks).toEqual([text("p", "Plan")]);
    expect(notes).toEqual([]);
  });

  it("4b: fallback - a directive-only reply strips to empty, the summary posts instead", () => {
    const source = turn([text("s", "Summary of work"), tools(), text("r", PACKET)], {
      status: "success",
    });
    const { post, notes } = threadPost(source);
    expect(post.blocks).toEqual([text("s", "Summary of work")]);
    expect(notes).toEqual([]);
  });

  it("4c: tools only - nothing to post, no notes", () => {
    const source = turn([tools()], { status: "success" });
    const { post, notes } = threadPost(source);
    expect(post.blocks).toEqual([]);
    expect(notes).toEqual([]);
  });

  it("5: a routing block cuts notes from the post the same as tools", () => {
    const source = turn([text("ask", "Ask"), routing(), text("res", "Result")], {
      status: "success",
    });
    const { post, notes } = threadPost(source);
    expect(post.blocks).toEqual([text("res", "Result")]);
    expect(notes).toEqual([{ id: "ask", text: "Ask" }]);
  });

  it("6: an error notice stays in the post; a blank trailing text block is dropped", () => {
    const source = turn([tools(), text("blank", "   "), notice("err", "error")], {
      status: "success",
    });
    const { post, notes } = threadPost(source);
    expect(post.blocks).toEqual([notice("err", "error")]);
    expect(notes).toEqual([]);
  });

  it("9: never mutates the turn it is given", () => {
    const source = turn(
      [
        thinking(),
        text("note-1", "I'll check the spec."),
        tools(),
        text("reply-1", "Shipped X\nVIKI_DONE"),
      ],
      { id: "turn-9", status: "success" },
    );
    const before = structuredClone(source);
    threadPost(source);
    expect(source).toEqual(before);
  });
});

describe("noteLine", () => {
  it("7a: collapses whitespace runs to one space and trims, from the first non-blank line", () => {
    expect(noteLine("  a   b \nc")).toBe("a b");
  });

  it("7b: truncates a long line to NOTE_CHARS with an ellipsis", () => {
    const result = noteLine("a".repeat(300));
    expect(result).toHaveLength(NOTE_CHARS);
    expect(result.endsWith("…")).toBe(true);
  });

  it("7r: a cut never leaves half an emoji", () => {
    const result = noteLine(`${"a".repeat(NOTE_CHARS - 2)}\u{1f600} and more`);
    expect(result.endsWith("\u{1f600}…")).toBe(true);
  });

  it("7c: a bare VIKI_DONE line is not a note", () => {
    expect(noteLine("VIKI_DONE")).toBe("");
  });

  it("7d: the reported reply loses its backticks and keeps the code text", () => {
    expect(noteLine("Done. `_write_from` now resumes from the saved offset.")).toBe(
      "Done. _write_from now resumes from the saved offset.",
    );
  });

  it("7e: nothing inside a code span is touched", () => {
    expect(noteLine("Use `a_b_c` and `*x*` and `[t](u)` and `**y**`.")).toBe(
      "Use a_b_c and *x* and [t](u) and **y**.",
    );
  });

  it("7f: links and images keep their text, nested emphasis in a link too", () => {
    expect(
      noteLine("See [the **big** _docs_](https://example.com/a_b) and ![a chart](x.png)."),
    ).toBe("See the big docs and a chart.");
  });

  it("7g: strong and emphasis marks go, in either character", () => {
    expect(noteLine("**one** __two__ *three* _four_ ***five***")).toBe("one two three four five");
  });

  it("7h: an underscore or asterisk inside a word stays", () => {
    expect(noteLine("Set snake_case_name and a*b*c, then 2 * 3 * 4.")).toBe(
      "Set snake_case_name and a*b*c, then 2 * 3 * 4.",
    );
  });

  it("7i: a leading heading, list or quote mark goes", () => {
    expect(noteLine("## Plan")).toBe("Plan");
    expect(noteLine("- item **one**")).toBe("item one");
    expect(noteLine("* item")).toBe("item");
    expect(noteLine("+ item")).toBe("item");
    expect(noteLine("1. first")).toBe("first");
    expect(noteLine("> quoted")).toBe("quoted");
    expect(noteLine("#hashtag stays")).toBe("#hashtag stays");
  });

  it("7j: unbalanced marks stay as they are", () => {
    expect(noteLine("An open ` tick and **bold")).toBe("An open ` tick and **bold");
  });

  it("7k: the VIKI markers are checked after stripping", () => {
    expect(noteLine("**VIKI_DONE**")).toBe("");
    expect(noteLine("`VIKI_RESULT {}`")).toBe("");
    expect(noteLine("- VIKI_HANDOFF x")).toBe("");
  });

  it("7l: the cut counts the plain text", () => {
    const result = noteLine(`\`${"a".repeat(NOTE_CHARS - 1)}\` tail`);
    expect(result).toHaveLength(NOTE_CHARS);
    expect(result).toBe(`${"a".repeat(NOTE_CHARS - 1)}…`);
  });

  it("7m: a line of only markup falls through to the next line's text", () => {
    expect(noteLine("![](shot.png)\nThe fix is in.")).toBe("The fix is in.");
    expect(noteLine(">\n> Heads up")).toBe("Heads up");
    expect(noteLine("  \n#\n- \nReal text")).toBe("Real text");
    expect(noteLine("![](shot.png)")).toBe("");
  });

  it("7n: fence, rule and table-separator lines are skipped", () => {
    expect(noteLine("```ts\nconst x = 1;")).toBe("const x = 1;");
    expect(noteLine("~~~\nafter")).toBe("after");
    expect(noteLine("---\nBody")).toBe("Body");
    expect(noteLine("* * *\nBody")).toBe("Body");
    expect(noteLine("___\nBody")).toBe("Body");
    expect(noteLine("|---|:--:|\nRow")).toBe("Row");
    expect(noteLine("--- | ---\nRow")).toBe("Row");
    expect(noteLine("| a | b |\n|---|---|")).toBe("| a | b |");
    expect(noteLine("--- not a rule")).toBe("--- not a rule");
  });

  it("7o: a backslash escape reads as its character; double-backtick spans read as their text", () => {
    expect(noteLine("\\*escaped\\* and \\_x\\_ and \\[t\\](u)")).toBe(
      "*escaped* and _x_ and [t](u)",
    );
    expect(noteLine("Run `` a`b `` and ``c``.")).toBe("Run a`b and c.");
    expect(noteLine("`a\\*b`")).toBe("a\\*b");
    expect(noteLine("\\`not code\\` here")).toBe("`not code` here");
  });

  it("7p: a directive line after a markup-only line is still no note", () => {
    expect(noteLine("```\nVIKI_DONE")).toBe("");
  });

  it("7q: a very long line of unclosed openers is cut and stripped fast", () => {
    for (const unit of [" __a", " _a", " **a", " *a", " [a](", " `a"]) {
      const start = performance.now();
      const result = noteLine(unit.repeat(30_000));
      expect(performance.now() - start).toBeLessThan(100);
      expect(result.length).toBeLessThanOrEqual(NOTE_CHARS);
    }
  });
});

describe("latestNote", () => {
  it("8a: the last done text block's note, while a later block still streams", () => {
    const source = turn(
      [text("a", "Step 1", { done: true }), tools(), text("b", "Wri", { done: false })],
      { status: "running" },
    );
    expect(latestNote(source)).toBe("Step 1");
  });

  it("8b: a done block holding only a VIKI_RESULT packet has no note", () => {
    const source = turn([text("a", PACKET, { done: true })]);
    expect(latestNote(source)).toBeNull();
  });

  it("8c: a block opening with a markup-only line still counts, by its next line", () => {
    const source = turn([text("a", "Older note"), text("b", "![](shot.png)\nNewer note")]);
    expect(latestNote(source)).toBe("Newer note");
  });
});

describe("isStepLabel", () => {
  it("10: matches a tool/agent step label, not a presence label", () => {
    expect(isStepLabel("Using Read")).toBe(true);
    expect(isStepLabel("Using a tool")).toBe(true);
    expect(isStepLabel("Working with an agent")).toBe(true);
    expect(isStepLabel("Thinking")).toBe(false);
    expect(isStepLabel("Writing")).toBe(false);
    expect(isStepLabel("Waiting for your answer")).toBe(false);
  });
});
