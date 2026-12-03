import { describe, expect, it } from "vitest";
import {
  BOT_MCP_OFF_KEY,
  BotMcpOffLimit,
  parseBotMcpOff,
  readBotMcpOff,
  withBotMcpOff,
  withServerOff,
} from "./botMcpOff";

const A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const B = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

function limit(run: () => unknown): string | null {
  try {
    run();
  } catch (error) {
    if (error instanceof BotMcpOffLimit) return error.reason;
    throw error;
  }
  return null;
}

it("names the stored settings key", () => {
  expect(BOT_MCP_OFF_KEY).toBe("bots.mcp_off");
});

describe("parseBotMcpOff", () => {
  it("keeps a canonical Bot id with exactly all and off, names sorted and unique", () => {
    const text = JSON.stringify({
      [A]: { all: true, off: ["b", "a", "b"] },
      [B.toUpperCase()]: { all: false, off: ["x"] }, // not canonical lower-case
      "not-a-uuid": { all: false, off: ["x"] },
      "22222222-2222-2222-2222-222222222222": { all: "yes", off: [] },
      "33333333-3333-3333-3333-333333333333": { all: false, off: [1] },
      "44444444-4444-4444-4444-444444444444": { all: false },
      "55555555-5555-5555-5555-555555555555": { all: false, off: [], extra: 1 },
      "66666666-6666-6666-6666-666666666666": { all: false, off: ["bad\u0007name"] },
      "77777777-7777-7777-7777-777777777777": { all: false, off: [""] },
    });
    expect(parseBotMcpOff(text)).toEqual({ [A]: { all: true, off: ["a", "b"] } });
  });

  it("drops to {} on bad text, a non-object, an array, or a non-string input", () => {
    for (const bad of ["not json", "[]", "null", "42", '"text"', undefined, null, 42, {}]) {
      expect(parseBotMcpOff(bad)).toEqual({});
    }
  });

  it("drops an entry past a limit and never throws", () => {
    const many = Array.from({ length: 65 }, (_, index) => `s${index}`);
    expect(parseBotMcpOff(JSON.stringify({ [A]: { all: false, off: many } }))).toEqual({});
    expect(parseBotMcpOff(JSON.stringify({ [A]: { all: false, off: ["x".repeat(257)] } }))).toEqual(
      {},
    );
  });
});

describe("readBotMcpOff", () => {
  it("returns the stored entry, or the default for an unknown Bot", () => {
    const map = { [A]: { all: true, off: ["a"] } };
    expect(readBotMcpOff(map, A)).toEqual({ all: true, off: ["a"] });
    expect(readBotMcpOff(map, B)).toEqual({ all: false, off: [] });
  });
});

describe("withServerOff", () => {
  it("adds a name once, sorted, and removes it again", () => {
    const one = withServerOff({ all: false, off: ["b"] }, "a", true);
    expect(one).toEqual({ all: false, off: ["a", "b"] });
    expect(withServerOff(one, "a", true)).toEqual({ all: false, off: ["a", "b"] });
    expect(withServerOff(one, "b", false)).toEqual({ all: false, off: ["a"] });
    expect(withServerOff(one, "zzz", false)).toEqual({ all: false, off: ["a", "b"] });
  });

  it("keeps the group switch and does not change its input", () => {
    const entry = { all: true, off: ["b"] } as const;
    expect(withServerOff(entry, "a", true).all).toBe(true);
    expect(entry.off).toEqual(["b"]);
  });
});

describe("withBotMcpOff", () => {
  it("writes sorted-key, compact JSON with sorted unique names and keeps non-ASCII as it is", () => {
    const text = withBotMcpOff({ [B]: { all: false, off: ["x"] } }, A, {
      all: true,
      off: ["é", "b", "b", "日本"],
    });
    expect(text).toBe(
      `{"${A}":{"all":true,"off":["b","é","日本"]},"${B}":{"all":false,"off":["x"]}}`,
    );
  });

  it("orders names by code point, as the server's sort does", () => {
    const text = withBotMcpOff({}, A, { all: false, off: ["\u{1F600}", "Ａ"] });
    expect(text).toBe(`{"${A}":{"all":false,"off":["Ａ","\u{1F600}"]}}`);
  });

  it("removes an entry that is all false with no names", () => {
    const map = { [A]: { all: true, off: [] }, [B]: { all: false, off: ["x"] } };
    expect(withBotMcpOff(map, A, { all: false, off: [] })).toBe(
      `{"${B}":{"all":false,"off":["x"]}}`,
    );
    expect(withBotMcpOff({}, A, { all: false, off: [] })).toBe("{}");
  });

  it("round-trips through parseBotMcpOff", () => {
    const text = withBotMcpOff({}, A, { all: true, off: ["b", "a"] });
    expect(parseBotMcpOff(text)).toEqual({ [A]: { all: true, off: ["a", "b"] } });
  });

  it("throws a typed limit error for the server's limits", () => {
    const names = (count: number) => Array.from({ length: count }, (_, index) => `s${index}`);
    expect(limit(() => withBotMcpOff({}, A, { all: false, off: names(65) }))).toBe("names");
    expect(limit(() => withBotMcpOff({}, A, { all: false, off: names(64) }))).toBeNull();
    expect(limit(() => withBotMcpOff({}, A, { all: false, off: ["x".repeat(257)] }))).toBe("name");
    expect(limit(() => withBotMcpOff({}, A, { all: false, off: ["x".repeat(256)] }))).toBeNull();
    expect(limit(() => withBotMcpOff({}, A, { all: false, off: [""] }))).toBe("name");
    expect(limit(() => withBotMcpOff({}, A, { all: false, off: ["a\nb"] }))).toBe("name");
    const bots = Object.fromEntries(
      Array.from({ length: 64 }, (_, index) => [
        `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
        { all: true, off: [] },
      ]),
    );
    expect(limit(() => withBotMcpOff(bots, A, { all: true, off: [] }))).toBe("bots");
    expect(
      limit(() =>
        withBotMcpOff(bots, "00000000-0000-4000-8000-000000000001", { all: false, off: ["x"] }),
      ),
    ).toBeNull();
  });

  it("throws when the text would pass 16384 characters", () => {
    const entry = {
      all: false,
      off: Array.from({ length: 64 }, (_, i) => `${i}`.padEnd(256, "n")),
    };
    const map: Record<string, typeof entry> = {};
    for (let index = 0; index < 2; index += 1) {
      map[`00000000-0000-4000-8000-${String(index).padStart(12, "0")}`] = entry;
    }
    expect(limit(() => withBotMcpOff(map, A, entry))).toBe("length");
  });
});
