// @ts-expect-error no @types/node in this browser-focused tsconfig; Node itself is present
// under Vitest, which runs tests through Node, not a bundled browser.
import { createHash } from "node:crypto";
import { expect, test, vi } from "vitest";
import { AssetsApiError } from "../clients/media/assetsApi";
import { emptyView, type Turn } from "../state/view";
import { withSpokenAnswerRequest } from "../voice/spokenAnswer";
import {
  ArchiveParseError,
  deriveArchiveId,
  exportConversationArchive,
  exportConversationMarkdown,
  parseReadOnlyArchive,
  parseReadOnlyArchiveJson,
  quoteTurn,
  type ReadOnlyConversationArchive,
  selectedArchive,
  withArchiveMedia,
} from "./conversationTools";

const archive: ReadOnlyConversationArchive = {
  formatVersion: 1,
  kind: "viki-conversation-archive",
  readOnly: true,
  media: [],
  session: { sessionId: "11111111-1111-4111-8111-111111111111", title: "A chat" },
  turns: [
    {
      sessionId: "11111111-1111-4111-8111-111111111111",
      turnId: "22222222-2222-4222-8222-222222222222",
      role: "user",
      text: "hello\nworld",
    },
  ],
};

test("quote preserves line boundaries", () => {
  expect(quoteTurn("a\r\nb")).toBe("> a\n> b");
});

test("a long name is cut to what an import takes, never inside a character", () => {
  // 512 bytes end two bytes into the 171st three-byte character.
  const named = { ...archive, session: { ...archive.session, title: "会".repeat(200) } };
  const imported = parseReadOnlyArchiveJson(exportConversationArchive(named));
  expect(imported.session.title).toBe("会".repeat(170));
});

test("Markdown heads replies with the name the chat shows", () => {
  const turns = archive.turns.map((turn) => ({ ...turn, role: "assistant" as const }));
  expect(exportConversationMarkdown({ ...archive, turns }, "Ada")).toContain("## Ada\n");
});

test("selected export excludes unselected turns, thoughts and tool output", () => {
  const make = (id: string): Turn => ({
    id,
    user: { text: "A question", at: "", command: "" },
    blocks: [
      { kind: "text", id: "answer", text: "An answer", done: true },
      { kind: "thinking", id: "private", text: "private reasoning", done: true, durationMs: 1 },
    ],
    status: "success",
    history: true,
    usage: null,
    durationMs: 0,
  });
  const view = {
    ...emptyView(archive.session.sessionId),
    turns: [make("h-start-0"), make("h-start-1")],
  };
  const exported = selectedArchive(view, new Set(["h-start-0"]), "A chat");
  expect(exported.turns).toHaveLength(2);
  expect(exportConversationArchive(exported)).not.toContain("private reasoning");
  expect(
    parseReadOnlyArchiveJson(exportConversationArchive(exported)).turns.map((turn) => turn.turnId),
  ).toEqual(["h-start-0", "h-start-0"]);
});
function promptTurn(id: string, userCut: boolean): Turn {
  return {
    id,
    user: { text: "src/app.py", at: "", command: "/review" },
    blocks: [{ kind: "text", id: "answer", text: "reviewed", done: true }],
    status: "success",
    history: false,
    usage: null,
    durationMs: 0,
    ...(userCut ? { userCut: true } : {}),
  };
}

test("a selected whole prompt is exported rejoined with its slash command", () => {
  const view = { ...emptyView(archive.session.sessionId), turns: [promptTurn("t1", false)] };
  const exported = selectedArchive(view, new Set(["t1"]), "A chat");
  expect(exported.turns[0]).toMatchObject({ role: "user", text: "/review src/app.py" });
  expect(parseReadOnlyArchiveJson(exportConversationArchive(exported)).turns[0]?.text).toBe(
    "/review src/app.py",
  );
  expect(exportConversationMarkdown(exported)).toContain("/review src/app.py");
});

test("a selection holding a cut prompt is refused by both exports, never written as whole", async () => {
  const view = {
    ...emptyView(archive.session.sessionId),
    turns: [promptTurn("t1", false), promptTurn("t2", true)],
  };
  const exported = selectedArchive(view, new Set(["t1", "t2"]), "A chat");
  expect(() => exportConversationArchive(exported)).toThrow(ArchiveParseError);
  expect(() => exportConversationMarkdown(exported)).toThrow(ArchiveParseError);
  await expect(withArchiveMedia(exported, { upload: vi.fn(), read: vi.fn() })).rejects.toThrow(
    ArchiveParseError,
  );
});

test("a cut prompt left unselected does not refuse the selection", () => {
  const view = {
    ...emptyView(archive.session.sessionId),
    turns: [promptTurn("t1", false), promptTurn("t2", true)],
  };
  const exported = selectedArchive(view, new Set(["t1"]), "A chat");
  expect(() => exportConversationArchive(exported)).not.toThrow();
  expect(() => exportConversationMarkdown(exported)).not.toThrow();
});

test("JSON and Markdown export preserve read-only provenance", () => {
  const parsed = parseReadOnlyArchiveJson(exportConversationArchive(archive));
  expect(parsed).toEqual(archive);
  expect(exportConversationMarkdown(archive)).toContain("> Read-only archive");
});
test("archive parser rejects duplicate IDs, executable fields are not interpreted, and byte bound applies", () => {
  const first = archive.turns[0];
  if (!first) throw new Error("fixture");
  const wireTurn = { turn_id: first.turnId, role: "user", text: "hello" };
  expect(() =>
    parseReadOnlyArchiveJson(
      JSON.stringify({
        format_version: 1,
        kind: "viki-conversation-archive",
        read_only: true,
        session: { session_id: archive.session.sessionId, title: archive.session.title },
        turns: [wireTurn, wireTurn],
      }),
    ),
  ).toThrow(/duplicate/);
  expect(() =>
    parseReadOnlyArchiveJson(
      JSON.stringify({ ...archive, turns: [{ ...archive.turns[0], text: "x".repeat(1_100_000) }] }),
    ),
  ).toThrow();
  expect(
    parseReadOnlyArchiveJson(
      JSON.stringify({ ...JSON.parse(exportConversationArchive(archive)), command: "send" }),
    ).readOnly,
  ).toBe(true);
});
function imageArchive(images: number): Record<string, unknown> {
  const ids = Array.from(
    { length: images },
    (_, n) => `00000000-0000-4000-8000-${String(n + 1).padStart(12, "0")}`,
  );
  return {
    format_version: 1,
    kind: "viki-conversation-archive",
    read_only: true,
    session: { session_id: archive.session.sessionId, title: "A chat" },
    turns: ids.map((asset_id, n) => ({
      turn_id: `turn-${n}`,
      role: "user",
      text: `image ${n}`,
      attachments: [
        {
          asset_id,
          media_type: "image/png",
          byte_size: 4,
          width: 1,
          height: 1,
          name: `s${n}.png`,
          modified_at: null,
          source: "picker",
        },
      ],
    })),
    media: ids.map((asset_id) => ({ asset_id, unavailable: true })),
  };
}

test("turns can share an asset id only when their attachment records agree", () => {
  const image = {
    asset_id: "00000000-0000-4000-8000-000000000001",
    media_type: "image/png",
    byte_size: 3,
    width: 10,
    height: 10,
    name: "one.png",
    modified_at: null,
    source: "picker",
  };
  const { name, ...metadata } = image;
  const second = { name, ...metadata };
  const wire = {
    ...imageArchive(1),
    turns: [
      { turn_id: "t1", role: "user", text: "a", attachments: [image] },
      { turn_id: "t2", role: "user", text: "b", attachments: [second] },
    ],
  };
  expect(parseReadOnlyArchive(wire).turns).toHaveLength(2);
  second.name = "two.png";
  expect(() => parseReadOnlyArchive(wire)).toThrow(ArchiveParseError);
  second.name = image.name;
  second.byte_size = 300;
  expect(() => parseReadOnlyArchive(wire)).toThrow(ArchiveParseError);
});

test("an archive may hold one media entry per image it references, past ten", () => {
  const parsed = parseReadOnlyArchiveJson(JSON.stringify(imageArchive(11)));
  expect(parsed.media).toHaveLength(11);
  expect(() => parseReadOnlyArchiveJson(exportConversationArchive(parsed))).not.toThrow();
});

const PNG_ASSET = (n: number) => `00000000-0000-4000-8000-${String(n + 1).padStart(12, "0")}`;

test("an archive with more than 100 byte-carrying media entries is refused", () => {
  const wire = imageArchive(101);
  wire.media = Array.from({ length: 101 }, (_, n) => ({
    asset_id: PNG_ASSET(n),
    sha256: "0".repeat(64),
    base64: "AAAAAA==",
  }));
  expect(() => parseReadOnlyArchiveJson(JSON.stringify(wire))).toThrow(/media manifest/);
});

test("an export of 101 distinct images embeds 100 and still re-imports", async () => {
  const wire = imageArchive(101);
  const { media: _unused, ...parsed } = parseReadOnlyArchiveJson(JSON.stringify(wire));
  const api = {
    upload: vi.fn(),
    read: vi.fn(async () => new Blob([new Uint8Array(4)], { type: "image/png" })),
  };
  const withMedia = await withArchiveMedia(parsed, api);
  expect(withMedia.media).toHaveLength(101);
  expect(withMedia.media?.filter((entry) => "base64" in entry)).toHaveLength(100);
  expect(withMedia.media?.[100]).toEqual({ asset_id: PNG_ASSET(100), unavailable: true });
  expect(api.read).toHaveBeenCalledTimes(100);
  expect(() => parseReadOnlyArchiveJson(exportConversationArchive(withMedia))).not.toThrow();
});

test("a picture that is no longer stored takes no room in the export", async () => {
  const large = (images: number, byteSize: number) => {
    const { media: _unused, ...parsed } = parseReadOnlyArchiveJson(
      JSON.stringify(imageArchive(images)),
    );
    for (const turn of parsed.turns)
      for (const item of turn.attachments ?? []) Object.assign(item, { byte_size: byteSize });
    return parsed;
  };
  const expired = {
    upload: vi.fn(),
    read: vi.fn().mockRejectedValue(new AssetsApiError(410, "expired")),
  };
  for (const [images, byteSize] of [
    [3, 3_000_000],
    [1, 7_000_000],
  ] as const) {
    const result = await withArchiveMedia(large(images, byteSize), expired);
    expect(result.media).toHaveLength(images);
    expect(result.media?.every((entry) => "unavailable" in entry)).toBe(true);
  }
  const stored = {
    upload: vi.fn(),
    read: vi.fn(async () => new Blob([new Uint8Array(7_000_000)], { type: "image/png" })),
  };
  await expect(withArchiveMedia(large(1, 7_000_000), stored)).rejects.toThrow(/too large/);
});

test("media beyond the referenced images, a duplicate or a missing entry is refused", () => {
  const extra = { asset_id: "00000000-0000-4000-8000-0000000000ff", unavailable: true };
  const unreferenced = imageArchive(11);
  (unreferenced.media as unknown[]).push(extra);
  expect(() => parseReadOnlyArchiveJson(JSON.stringify(unreferenced))).toThrow(/media/);
  const duplicate = imageArchive(11);
  const media = duplicate.media as unknown[];
  media.push(media[0]);
  expect(() => parseReadOnlyArchiveJson(JSON.stringify(duplicate))).toThrow(/media/);
  const missing = imageArchive(11);
  (missing.media as unknown[]).pop();
  expect(() => parseReadOnlyArchiveJson(JSON.stringify(missing))).toThrow(/media/);
});
test("deriveArchiveId matches an independently computed vector and stays stable across calls", async () => {
  const bytes = new TextEncoder().encode("archive-fixture-bytes").buffer;
  const digest = createHash("sha256").update(new Uint8Array(bytes)).digest();
  const id16 = digest.subarray(0, 16);
  id16[6] = (id16[6] & 0x0f) | 0x40;
  id16[8] = (id16[8] & 0x3f) | 0x80;
  const hex = id16.toString("hex");
  const expected = `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  const id = await deriveArchiveId(bytes);
  expect(id).toBe(expected);
  expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  await expect(deriveArchiveId(bytes)).resolves.toBe(id);
});
test("deriveArchiveId matches a hard-coded expected UUID for a fixed input", async () => {
  const id = await deriveArchiveId(new TextEncoder().encode("archive-fixture-bytes").buffer);
  expect(id).toBe("d7321539-c4cf-4544-8de6-6bec58c3f0bc");
});
test("deriveArchiveId differs for different bytes", async () => {
  const a = await deriveArchiveId(new TextEncoder().encode("one").buffer);
  const b = await deriveArchiveId(new TextEncoder().encode("two").buffer);
  expect(a).not.toBe(b);
});

test("an exported hands-free prompt leaves out the spoken-answer request", () => {
  const turn = promptTurn("t1", false);
  turn.user = { text: withSpokenAnswerRequest("What is due today?"), at: "", command: "" };
  const view = { ...emptyView(archive.session.sessionId), turns: [turn] };
  const exported = selectedArchive(view, new Set(["t1"]), "A chat");
  expect(exported.turns[0]?.text).toBe("What is due today?");
});

test("an export names the agent that wrote a handed-over task, not the user", () => {
  const turn: Turn = {
    id: "t1",
    user: { text: "Write the tests", at: "", command: "", fromAgent: "claude" },
    blocks: [{ kind: "text", id: "answer", text: "Written.", done: true }],
    status: "success",
    history: true,
    usage: null,
    durationMs: 0,
  };
  const view = { ...emptyView(archive.session.sessionId), turns: [turn] };
  const exported = selectedArchive(view, new Set(["t1"]), "Add tests");
  const markdown = exportConversationMarkdown(exported);
  expect(markdown).toContain("## From Claude Code\n\nWrite the tests\n");
  expect(markdown).not.toContain("## You");
  const read = parseReadOnlyArchiveJson(exportConversationArchive(exported));
  expect(read.turns.map(({ role, text }) => [role, text])).toEqual([
    ["user", "From Claude Code\n\nWrite the tests"],
    ["assistant", "Written."],
  ]);
});
