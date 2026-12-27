import { describe, expect, it } from "vitest";
import type { McpServerRow, McpServerStatus } from "../../clients/conversations/inventoryApi";
import { botMcpStateText, claudeCodeRows, liveOwnNames, ownRows } from "./botMcpRows";

const server = (name: string, status: McpServerStatus = "connected"): McpServerRow => ({
  name,
  status,
  scope: null,
  source: null,
  server_name: null,
  server_version: null,
  egress: null,
  tools: null,
  tools_omitted: false,
});

const NONE = { all: false, off: [] };

describe("claudeCodeRows", () => {
  it.each([
    ["connected", "connected", true, true],
    ["needs-auth", "needs-auth", true, true],
    ["failed", "failed", true, true],
    ["pending", "pending", true, true],
    ["disabled", "disabled", false, false],
  ] as const)("reads a %s server as %s", (status, state, on, usable) => {
    expect(claudeCodeRows([server("a", status)], NONE, [])).toEqual([
      { name: "a", state, on, usable },
    ]);
  });

  it("reads a server in the off-set as Off with a usable switch", () => {
    expect(claudeCodeRows([server("a")], { all: false, off: ["a"] }, [])).toEqual([
      { name: "a", state: "off", on: false, usable: true },
    ]);
  });

  it("reads every row as Off with its switch stopped while the group is off, keeping the names", () => {
    const rows = claudeCodeRows(
      [server("a"), server("b", "failed")],
      { all: true, off: ["c"] },
      [],
    );
    expect(rows).toEqual([
      { name: "a", state: "off", on: false, usable: false },
      { name: "b", state: "off", on: false, usable: false },
      { name: "c", state: "off", on: false, usable: false },
    ]);
  });

  it("keeps a row for an off name the live chat does not list, with no live chat too", () => {
    const off = { all: false, off: ["gone"] };
    const expected = [{ name: "gone", state: "off", on: false, usable: true }];
    expect(claudeCodeRows([server("a")], off, [])[1]).toEqual(expected[0]);
    expect(claudeCodeRows(null, off, [])).toEqual(expected);
  });

  it("lists nothing for no live chat and nothing stored", () => {
    expect(claudeCodeRows(null, NONE, [])).toEqual([]);
  });

  it("leaves out a viki_ server whose name is the Bot's own, and keeps any other viki_ server", () => {
    const rows = claudeCodeRows([server("viki_mine"), server("viki_theirs")], NONE, ["mine"]);
    expect(rows.map((row) => row.name)).toEqual(["viki_theirs"]);
  });

  it("leaves out an own server the running chat still has after it was removed or renamed", () => {
    const github = { ...server("viki_github"), source: "dynamic" };
    expect(claudeCodeRows([github], NONE, [])).toEqual([]);
    expect(claudeCodeRows([github], NONE, ["code"])).toEqual([]);
  });

  it("sorts by name and keeps the order when a state changes", () => {
    const before = claudeCodeRows([server("b"), server("a", "failed"), server("c")], NONE, []);
    const after = claudeCodeRows([server("b", "failed"), server("a"), server("c")], NONE, []);
    expect(before.map((row) => row.name)).toEqual(["a", "b", "c"]);
    expect(after.map((row) => row.name)).toEqual(["a", "b", "c"]);
  });
});

describe("ownRows", () => {
  it("gives the live viki_ server its state and no usable switch", () => {
    expect(ownRows([server("viki_mine", "failed")], ["mine"])).toEqual([
      { name: "viki_mine", state: "failed", on: true, usable: false },
    ]);
  });

  it("says an own server missing from a live chat starts in a new chat", () => {
    expect(ownRows([server("other")], ["mine"])[0]?.state).toBe("new-chat");
  });

  it("says not checked yet when no live chat was read", () => {
    expect(ownRows(null, ["b", "a"]).map((row) => [row.name, row.state])).toEqual([
      ["viki_a", "unchecked"],
      ["viki_b", "unchecked"],
    ]);
  });

  it("does not take an ordinary server with the same name for an own one", () => {
    expect(ownRows([server("mine")], ["mine"])[0]?.state).toBe("new-chat");
  });
});

describe("liveOwnNames", () => {
  const withSource = (name: string, source: string | null): McpServerRow => ({
    ...server(name),
    source,
  });

  it("names, without the prefix, the live servers that are dynamic and start with viki_", () => {
    expect(
      liveOwnNames([withSource("viki_notes", "dynamic"), withSource("viki_tasks", "dynamic")]),
    ).toEqual(["notes", "tasks"]);
  });

  it("leaves out a viki_ server with another source and a dynamic server without the prefix", () => {
    expect(
      liveOwnNames([
        withSource("viki_user", "user"),
        withSource("viki_none", null),
        withSource("plugin", "dynamic"),
        withSource("viki_mine", "dynamic"),
      ]),
    ).toEqual(["mine"]);
  });

  it("is empty for no servers", () => {
    expect(liveOwnNames([])).toEqual([]);
  });
});

describe("botMcpStateText", () => {
  it("uses the catalog's words", () => {
    expect(botMcpStateText("needs-auth")).toBe("Needs sign-in");
    expect(botMcpStateText("failed")).toBe("Won't start");
    expect(botMcpStateText("pending")).toBe("Starting…");
    expect(botMcpStateText("new-chat")).toBe("Starts in a new chat");
  });
});
