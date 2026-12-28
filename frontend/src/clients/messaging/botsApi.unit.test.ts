import { afterEach, describe, expect, it, vi } from "vitest";
import { type BotCardRun, type BotRow, BotsApiError, createBotsApi } from "./botsApi";

const BOT = "00000000-0000-4000-8000-000000000001";
const PROFILE = "00000000-0000-4000-8000-000000000002";
const WORKSPACE = "00000000-0000-4000-8000-000000000003";
const SESSION = "00000000-0000-4000-8000-000000000004";
const OTHER = "00000000-0000-6000-c000-000000000005";
const STAMP = "2026-10-14T00:00:00.000Z";
const scheduler = { state: "running", attended: true, paused: false };
const bot: BotRow = {
  bot_id: BOT,
  profile_id: PROFILE,
  workspace_id: WORKSPACE,
  chat_session_id: SESSION,
  state_revision: 1,
  created_at: STAMP,
  updated_at: STAMP,
  profile: {
    revision: 2,
    archived: false,
    identity: {
      name: "Planner",
      purpose: "Review my tasks",
      avatar_asset_id: null,
      accent: "blue",
      shape: "circle",
    },
  },
  workspace: { name: "Workspace", policy: "ordinary", active: true },
  chat: { profile_revision: 1, started: true, archived: false },
  routine_ids: [OTHER],
  delivery: { enabled: false, available: true, reason: "off" },
  latest_delivery: {
    attempt_id: OTHER,
    routine_id: OTHER,
    session_id: OTHER,
    outcome: "succeeded",
    attention: "notify",
    reason: "runs_to_review",
    state: "off",
    delivery_reason: "off",
    created_at: STAMP,
    updated_at: STAMP,
  },
};
const prepared = {
  launchable: true,
  fields: [],
  blockers: [],
  warnings: [],
  prefs: { mode: "default", effort: "high", model: "sonnet" },
  session_id: SESSION,
  profile_id: PROFILE,
  profile_revision: 1,
  generation: OTHER,
  workspace_id: WORKSPACE,
  workspace_revision: 1,
  policy: "ordinary",
  policy_revision: 1,
  settings_revision: 0,
  runtime: "claude",
  capability_key: "a".repeat(64),
  draft: { key: SESSION, revision: 0, text: "", saved_at: null, attachments: [] },
};
const ok = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const listing = (row: unknown = bot) => ({ bots: [row], scheduler });

afterEach(() => vi.useRealTimers());

describe("Bots API", () => {
  it("reads bounded thread metadata with authentication and validates its owner", async () => {
    const thread = {
      session_id: SESSION,
      profile_revision: 1,
      created_at: STAMP,
      started: true,
      title: "<b>Task</b>",
      archived: false,
    };
    const body = { bot_id: BOT, threads: [thread], has_more: false };
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(ok(body));
    const api = createBotsApi("secret", fetcher);
    expect(await api.threads?.(BOT)).toEqual(body);
    expect(fetcher.mock.calls[0]?.[0]).toBe(`/api/v2/bots/${BOT}/threads`);
    expect(fetcher.mock.calls[0]?.[1]?.headers).toEqual({ authorization: "Bearer secret" });
    const unicode = { ...body, threads: [{ ...thread, title: "😀".repeat(256) }] };
    fetcher.mockResolvedValue(ok(unicode));
    expect(await api.threads?.(BOT)).toEqual(unicode);
    for (const invalid of [
      { ...body, bot_id: OTHER },
      { ...body, threads: [thread, thread] },
      { ...body, threads: Array.from({ length: 51 }, () => thread) },
      { ...body, threads: [{ ...thread, title: "bad\nname" }] },
      { ...body, threads: [{ ...thread, profile_revision: 0 }] },
    ]) {
      fetcher.mockResolvedValue(ok(invalid));
      await expect(api.threads?.(BOT)).rejects.toMatchObject({ code: "invalid_response" });
    }
  });
  it("takes a count of unreadable saved threads, or none", async () => {
    const asked = (body: unknown) =>
      createBotsApi("t", vi.fn<typeof fetch>().mockResolvedValue(ok(body))).groups?.(WORKSPACE);
    for (const body of [{ threads: [] }, { threads: [], unreadable: 2 }])
      expect(await asked(body)).toEqual(body);
    for (const unreadable of [-1, 0.5, "2", null])
      await expect(asked({ threads: [], unreadable })).rejects.toMatchObject({
        code: "invalid_response",
      });
  });
  it("counts a saved Bot thread's title in code points, as the server does", async () => {
    const saved = (title: string, threadId = "00000000-0000-4000-8000-0000000000a1") => ({
      thread_id: threadId,
      workspace_id: WORKSPACE,
      revision: 1,
      created_at: STAMP,
      updated_at: STAMP,
      state: {
        title,
        phase: "idle",
        members: [
          { key: "chief", bot_id: BOT, profile_id: PROFILE, session_id: null, enabled: true },
        ],
        messages: [],
      },
    });
    const asked = (threads: unknown[]) =>
      createBotsApi("t", vi.fn<typeof fetch>().mockResolvedValue(ok({ threads }))).groups?.(
        WORKSPACE,
      );
    // 100 emoji are 100 code points (inside the server's 128) and 200 UTF-16 units.
    const emoji = "😀".repeat(100);
    const other = saved("plain", "00000000-0000-4000-8000-0000000000a2");
    expect((await asked([saved(emoji), other]))?.threads).toHaveLength(2);
    expect((await asked([saved("😀".repeat(128))]))?.threads).toHaveLength(1);
    await expect(asked([saved("😀".repeat(129))])).rejects.toMatchObject({
      code: "invalid_response",
    });
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(ok(saved(emoji)));
    const echoed = await createBotsApi("t", fetcher).saveGroup?.(
      WORKSPACE,
      "00000000-0000-4000-8000-0000000000a1",
      0,
      saved(emoji).state as never,
    );
    expect(echoed?.revision).toBe(1);
  });
  describe("files", () => {
    const vault = {
      place: "vault",
      path: "30-knowledge/<b>a</b>.md",
      folder: null,
      at: STAMP,
      session_id: SESSION,
      title: null,
      writes: 2,
    };
    const folder = { ...vault, place: "folder", path: "src/x.ts", folder: "code-wt", title: "" };
    const outside = { ...vault, place: "outside", path: "C:\\work\\..\\n.txt", title: "Task" };
    const body = {
      bot_id: BOT,
      files: [vault, folder, outside],
      state: "ready",
      reason: "",
      agents: [],
      scanned: 3,
      total: 3,
    };
    const read = async (answer: unknown): Promise<unknown> => {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(ok(answer));
      return createBotsApi("secret", fetcher).files?.(BOT);
    };
    it("accepts one row of each place and sends the Bearer GET", async () => {
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(ok(body));
      expect(await createBotsApi("secret", fetcher).files?.(BOT)).toEqual(body);
      expect(fetcher.mock.calls[0]?.[0]).toBe(`/api/v2/bots/${BOT}/files`);
      expect(fetcher.mock.calls[0]?.[1]?.headers).toEqual({ authorization: "Bearer secret" });
      const partial = { ...body, files: [], state: "partial", reason: "time_budget", scanned: 0 };
      expect(await read(partial)).toEqual(partial);
      const unicode = { ...body, files: [{ ...vault, path: "😀".repeat(512) }] };
      expect(await read(unicode)).toEqual(unicode);
    });
    it("accepts the excluded agents even when another reason takes priority", async () => {
      const partial = { ...body, state: "partial", reason: "agent_chats", agents: ["codex"] };
      expect(await read(partial)).toEqual(partial);
      const failed = { ...partial, reason: "read_failed" };
      expect(await read(failed)).toEqual(failed);
    });
    it("refuses a non-UUID id without a request", async () => {
      const fetcher = vi.fn<typeof fetch>();
      await expect(createBotsApi("secret", fetcher).files?.("nope")).rejects.toMatchObject({
        code: "invalid_input",
      });
      expect(fetcher).not.toHaveBeenCalled();
    });
    const withRow = (change: object, base: object = vault) => ({
      ...body,
      files: [{ ...base, ...change }],
    });
    const { files: _dropped, ...noFiles } = body;
    const { writes: _writes, ...noWrites } = vault;
    const cases: [string, unknown][] = [
      ["an extra top-level key", { ...body, extra: 1 }],
      ["a missing top-level key", noFiles],
      ["a wrong bot_id", { ...body, bot_id: OTHER }],
      ["an extra row key", withRow({ extra: 1 })],
      ["a missing row key", { ...body, files: [noWrites] }],
      ["a bad place", withRow({ place: "cloud" })],
      ["folder set on a vault row", withRow({ folder: "code-wt" })],
      ["folder set on an outside row", withRow({ folder: "x" }, outside)],
      ["a null folder on a folder row", withRow({ folder: null }, folder)],
      ["an empty folder name", withRow({ folder: "" }, folder)],
      ["a non-stamp at", withRow({ at: "2026-10-14 00:00:00" })],
      ["a path with ..", withRow({ path: "a/../b.md" })],
      ["a leading slash on a vault row", withRow({ path: "/a.md" })],
      ["a leading slash on a folder row", withRow({ path: "/a.ts" }, folder)],
      ["a control char on a vault row", withRow({ path: "a\nb.md" })],
      ["a control char on an outside row", withRow({ path: "a\tb" }, outside)],
      ["an empty path", withRow({ path: "" })],
      ["a 513-point path", withRow({ path: "a".repeat(513) })],
      ["a bad session id", withRow({ session_id: "x" })],
      ["a control char in a title", withRow({ title: "a\nb" })],
      ["writes 0", withRow({ writes: 0 })],
      ["101 rows", { ...body, files: Array.from({ length: 101 }, () => vault) }],
      ["ready with a reason", { ...body, reason: "row_cap" }],
      ["partial without a reason", { ...body, state: "partial" }],
      ["an unknown reason", { ...body, state: "partial", reason: "boredom" }],
      ["an unknown agent", { ...body, state: "partial", reason: "agent_chats", agents: ["other"] }],
      [
        "a repeated agent",
        { ...body, state: "partial", reason: "agent_chats", agents: ["codex", "codex"] },
      ],
      [
        "an empty agent list for omitted chats",
        { ...body, state: "partial", reason: "agent_chats" },
      ],
      ["a ready answer with omitted chats", { ...body, agents: ["codex"] }],
      ["scanned over total", { ...body, scanned: 4, total: 3 }],
      ["total over 51", { ...body, scanned: 1, total: 52 }],
    ];
    it.each(cases)("refuses %s", async (_name, answer) => {
      await expect(read(answer)).rejects.toMatchObject({ code: "invalid_response" });
    });
  });
  it("reads exact bounded roster and detail with Bearer auth", async () => {
    const detail = { bot, chat_status: { state: "reopenable", blockers: [] } };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(ok(listing()))
      .mockResolvedValueOnce(ok(detail));
    const api = createBotsApi("secret", fetcher);
    expect(await api.list()).toEqual(listing());
    expect(await api.get(BOT)).toEqual(detail);
    expect(fetcher.mock.calls.map(([path]) => path)).toEqual([
      "/api/v2/bots",
      `/api/v2/bots/${BOT}`,
    ]);
    // Only the list asks for the runs of every card Kanban shows.
    expect(fetcher.mock.calls[0]?.[1]?.headers).toEqual({
      authorization: "Bearer secret",
      "x-viki-card-runs": "kanban",
    });
    expect(fetcher.mock.calls[1]?.[1]?.headers).toEqual({ authorization: "Bearer secret" });
  });

  it.each(['"', "\0"])("preserves 64 legal JSON-escaped Bot rows %#", async (escaped) => {
    const ids = Array.from(
      { length: 64 },
      (_, index) => `00000000-0000-4000-8000-${(index + 1).toString(16).padStart(12, "0")}`,
    );
    const rows = ids.map((id) => ({
      ...bot,
      bot_id: id,
      profile: {
        ...bot.profile,
        identity: {
          ...bot.profile?.identity,
          name: escaped.repeat(128),
          purpose: escaped.repeat(2048),
        },
      },
      workspace: { ...bot.workspace, name: escaped.repeat(256) },
      routine_ids: ids,
    }));
    const value = { bots: rows, scheduler };
    expect(new TextEncoder().encode(JSON.stringify(value)).byteLength).toBeGreaterThan(256 << 10);
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(ok(value));
    const api = createBotsApi("secret", fetcher);
    expect(await api.list()).toEqual(value);
    fetcher.mockResolvedValue(ok({ ...value, bots: [...rows, { ...rows[0], bot_id: OTHER }] }));
    await expect(api.list()).rejects.toMatchObject({ code: "invalid_response" });
  });

  it("sends exact create, CAS, delete and workspace reset bodies", async () => {
    const changed = { ...bot, state_revision: 2 };
    const removed = { removed: true, bot_id: BOT, paused_routine_ids: [OTHER] };
    const reset = { workspace_id: WORKSPACE, removed_bot_ids: [BOT], paused_routine_ids: [OTHER] };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(ok({ bot, replayed: false }, 201))
      .mockResolvedValueOnce(ok({ bot: changed }))
      .mockResolvedValueOnce(ok({ bot: changed }))
      .mockResolvedValueOnce(ok(removed))
      .mockResolvedValueOnce(ok(reset));
    const api = createBotsApi("secret", fetcher);
    expect(await api.create(BOT, PROFILE, 2, WORKSPACE)).toEqual({ bot, replayed: false });
    expect(await api.newChat(BOT, 1)).toEqual({ bot: changed });
    expect(await api.setDelivery(BOT, 1, true)).toEqual({ bot: changed });
    expect(await api.remove(BOT, 1)).toEqual(removed);
    expect(await api.reset(WORKSPACE)).toEqual(reset);
    expect(
      fetcher.mock.calls.map(([path, init]) => [
        path,
        init?.method,
        JSON.parse(String(init?.body)),
      ]),
    ).toEqual([
      [
        "/api/v2/bots",
        "POST",
        { bot_id: BOT, profile_id: PROFILE, expected_profile_revision: 2, workspace_id: WORKSPACE },
      ],
      [`/api/v2/bots/${BOT}/new-chat`, "POST", { expected_state_revision: 1 }],
      [`/api/v2/bots/${BOT}/delivery`, "POST", { expected_state_revision: 1, enabled: true }],
      [`/api/v2/bots/${BOT}`, "DELETE", { expected_state_revision: 1 }],
      ["/api/v2/bots/reset", "POST", { workspace_id: WORKSPACE }],
    ]);
    expect(
      fetcher.mock.calls.every(
        ([, init]) =>
          (init?.headers as Record<string, string> | undefined)?.["content-type"] ===
          "application/json",
      ),
    ).toBe(true);
  });

  it("validates prepared and blocked chat through the shared preview parser", async () => {
    const blocked = {
      launchable: false,
      fields: [],
      blockers: ["runtime.model"],
      profile_id: PROFILE,
      profile_revision: 2,
    };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(ok({ bot_id: BOT, state_revision: 1, preview: prepared }))
      .mockResolvedValueOnce(ok({ bot_id: BOT, state_revision: 1, preview: blocked }, 422));
    const api = createBotsApi("secret", fetcher);
    expect((await api.chat(bot)).preview).toEqual(prepared);
    expect((await api.chat(bot)).preview).toEqual(blocked);
    expect(fetcher.mock.calls[0]?.[1]?.body).toBe(JSON.stringify({ expected_state_revision: 1 }));
  });

  it.each([
    { bot_id: OTHER, state_revision: 1, preview: prepared },
    { bot_id: BOT, state_revision: 2, preview: prepared },
    { bot_id: BOT, state_revision: 1, preview: { ...prepared, profile_id: OTHER } },
    { bot_id: BOT, state_revision: 1, preview: { ...prepared, workspace_id: OTHER } },
    {
      bot_id: BOT,
      state_revision: 1,
      preview: { ...prepared, session_id: OTHER, draft: { ...prepared.draft, key: OTHER } },
    },
    {
      bot_id: BOT,
      state_revision: 1,
      preview: {
        ...prepared,
        bot_memory: { bot_id: OTHER, ref: `bot-memory/${OTHER}`, routine: false },
      },
    },
    { bot_id: BOT, state_revision: 1, preview: { ...prepared, generation: null } },
    { bot_id: BOT, state_revision: 1, preview: { ...prepared, extra: true } },
  ])("rejects cross-Bot or malformed chat responses %#", async (body) => {
    await expect(
      createBotsApi("secret", vi.fn<typeof fetch>().mockResolvedValue(ok(body))).chat(bot),
    ).rejects.toMatchObject({ code: "invalid_response" });
  });

  it("rejects a blocked preview for another profile and preserves fixed 422 errors", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        ok(
          {
            bot_id: BOT,
            state_revision: 1,
            preview: {
              launchable: false,
              fields: [],
              blockers: ["runtime.model"],
              profile_id: OTHER,
              profile_revision: 1,
            },
          },
          422,
        ),
      )
      .mockResolvedValueOnce(ok({ error: { code: "profile_archived" } }, 422));
    const api = createBotsApi("secret", fetcher);
    await expect(api.chat(bot)).rejects.toMatchObject({ code: "invalid_response" });
    await expect(api.chat(bot)).rejects.toMatchObject({ status: 422, code: "profile_archived" });
  });

  it.each([
    { ...bot, extra: true },
    { ...bot, profile: { ...bot.profile, identity: { ...bot.profile?.identity, accent: "pink" } } },
    {
      ...bot,
      profile: { ...bot.profile, identity: { ...bot.profile?.identity, avatar_asset_id: "bad" } },
    },
    {
      ...bot,
      profile: { ...bot.profile, identity: { ...bot.profile?.identity, name: "é".repeat(65) } },
    },
    { ...bot, profile: { ...bot.profile, identity: { ...bot.profile?.identity, extra: true } } },
    { ...bot, profile_id: PROFILE.toUpperCase().replace("002", "00A") },
    { ...bot, state_revision: 0 },
    { ...bot, state_revision: Number.MAX_SAFE_INTEGER + 1 },
    { ...bot, created_at: "2026-02-30T00:00:00.000Z" },
    { ...bot, chat: { ...bot.chat, profile_revision: 0 } },
    { ...bot, routine_ids: [OTHER, OTHER] },
    { ...bot, routine_ids: Array(65).fill(OTHER) },
    { ...bot, delivery: { ...bot.delivery, enabled: "false" } },
    { ...bot, delivery: { ...bot.delivery, reason: "secret_destination" } },
    { ...bot, workspace: { ...bot.workspace, policy: "unknown" } },
    { ...bot, workspace: { ...bot.workspace, name: "a".repeat(257) } },
    { ...bot, latest_delivery: { ...bot.latest_delivery, outcome: "running" } },
    { ...bot, latest_delivery: { ...bot.latest_delivery, attention: "ask" } },
    { ...bot, latest_delivery: { ...bot.latest_delivery, reason: "unknown" } },
    { ...bot, latest_delivery: { ...bot.latest_delivery, state: "queued" } },
    { ...bot, latest_delivery: { ...bot.latest_delivery, delivery_reason: "https://secret" } },
  ])("rejects malformed Bot rows %#", async (row) => {
    await expect(
      createBotsApi("secret", vi.fn<typeof fetch>().mockResolvedValue(ok(listing(row)))).list(),
    ).rejects.toMatchObject({ code: "invalid_response" });
  });

  it("uses UTF-8 identity byte bounds and nullable missing state", async () => {
    const identity = bot.profile?.identity;
    const boundary = {
      ...bot,
      profile: {
        ...bot.profile,
        identity: { ...identity, name: "é".repeat(64), purpose: "é".repeat(1024) },
      },
    };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(ok(listing(boundary)))
      .mockResolvedValueOnce(
        ok(
          listing({
            ...boundary,
            profile: {
              ...boundary.profile,
              identity: { ...boundary.profile.identity, purpose: "é".repeat(1025) },
            },
          }),
        ),
      )
      .mockResolvedValueOnce(
        ok(
          listing({
            ...boundary,
            profile: {
              ...boundary.profile,
              identity: { ...boundary.profile.identity, name: "\ud800" },
            },
          }),
        ),
      )
      .mockResolvedValueOnce(
        ok(
          listing({
            ...bot,
            profile: null,
            workspace: null,
            chat: { profile_revision: null, started: false, archived: false },
            latest_delivery: null,
          }),
        ),
      );
    const api = createBotsApi("secret", fetcher);
    expect((await api.list()).bots[0]?.profile?.identity.purpose).toHaveLength(1024);
    await expect(api.list()).rejects.toMatchObject({ code: "invalid_response" });
    await expect(api.list()).rejects.toMatchObject({ code: "invalid_response" });
    expect((await api.list()).bots[0]?.profile).toBeNull();
  });

  it.each([
    { bots: [bot, bot], scheduler },
    { bots: Array(65).fill(bot), scheduler },
    { bots: [bot], scheduler: { ...scheduler, state: "starting" } },
    { bots: [bot], scheduler, extra: true },
  ])("rejects duplicate, excessive or malformed roster data %#", async (body) => {
    await expect(
      createBotsApi("secret", vi.fn<typeof fetch>().mockResolvedValue(ok(body))).list(),
    ).rejects.toMatchObject({ code: "invalid_response" });
  });

  it("rejects mismatched detail, mutation and receipt identities", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        ok({ bot: { ...bot, bot_id: OTHER }, chat_status: { state: "prepared", blockers: [] } }),
      )
      .mockResolvedValueOnce(ok({ bot: { ...bot, workspace_id: OTHER }, replayed: true }))
      .mockResolvedValueOnce(ok({ bot: { ...bot, bot_id: OTHER } }))
      .mockResolvedValueOnce(ok({ removed: true, bot_id: OTHER, paused_routine_ids: [] }))
      .mockResolvedValueOnce(
        ok({ workspace_id: OTHER, removed_bot_ids: [], paused_routine_ids: [] }),
      );
    const api = createBotsApi("secret", fetcher);
    for (const run of [
      () => api.get(BOT),
      () => api.create(BOT, PROFILE, 2, WORKSPACE),
      () => api.newChat(BOT, 1),
      () => api.remove(BOT, 1),
      () => api.reset(WORKSPACE),
    ])
      await expect(run()).rejects.toMatchObject({ code: "invalid_response" });
  });

  it("rejects unbounded or malformed detail blockers and reset IDs", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        ok({ bot, chat_status: { state: "blocked", blockers: Array(65).fill("profile_changed") } }),
      )
      .mockResolvedValueOnce(ok({ bot, chat_status: { state: "blocked", blockers: ["<unsafe>"] } }))
      .mockResolvedValueOnce(
        ok({ workspace_id: WORKSPACE, removed_bot_ids: [BOT, BOT], paused_routine_ids: [] }),
      );
    const api = createBotsApi("secret", fetcher);
    await expect(api.get(BOT)).rejects.toMatchObject({ code: "invalid_response" });
    await expect(api.get(BOT)).rejects.toMatchObject({ code: "invalid_response" });
    await expect(api.reset(WORKSPACE)).rejects.toMatchObject({ code: "invalid_response" });
  });

  it("rejects invalid input before fetch", async () => {
    const fetcher = vi.fn<typeof fetch>();
    const api = createBotsApi("secret", fetcher);
    for (const run of [
      () => api.get("../bad"),
      () => api.create(BOT, PROFILE, 0, WORKSPACE),
      () => api.chat({ ...bot, chat_session_id: "bad" }),
      () => api.newChat(BOT, NaN),
      () => api.setDelivery(BOT, 1, "yes" as unknown as boolean),
      () => api.remove(BOT, 0),
      () => api.reset("bad"),
    ])
      await expect(run()).rejects.toMatchObject({ code: "invalid_input" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("bounds raw response bytes separately for roster, single operations and chat", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(" ".repeat((2 << 20) + 1)))
      .mockResolvedValueOnce(new Response(" ".repeat((256 << 10) + 1)))
      .mockResolvedValueOnce(new Response(" ".repeat((256 << 10) + 1)))
      .mockResolvedValueOnce(
        ok({
          bot_id: BOT,
          state_revision: 1,
          preview: { ...prepared, draft: { ...prepared.draft, text: "a".repeat(300_000) } },
        }),
      )
      .mockResolvedValueOnce(new Response(" ".repeat((2 << 20) + 1)));
    const api = createBotsApi("secret", fetcher);
    await expect(api.list()).rejects.toMatchObject({ code: "response_too_large" });
    await expect(api.get(BOT)).rejects.toMatchObject({ code: "response_too_large" });
    await expect(api.newChat(BOT, 1)).rejects.toMatchObject({ code: "response_too_large" });
    expect((await api.chat(bot)).preview).toHaveProperty("draft.text", "a".repeat(300_000));
    await expect(api.chat(bot)).rejects.toMatchObject({ code: "response_too_large" });
  });

  it("rejects invalid JSON or UTF-8 without leaking its body", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(new Response("private"))
      .mockResolvedValueOnce(new Response(new Uint8Array([0xff])));
    const api = createBotsApi("secret", fetcher);
    await expect(api.list()).rejects.toMatchObject({ code: "invalid_response" });
    await expect(api.list()).rejects.toMatchObject({ code: "invalid_response" });
  });

  it("pins chosen chat identities before an in-flight request", async () => {
    let resolve!: (value: Response) => void;
    const fetcher = vi.fn<typeof fetch>().mockImplementation(
      () =>
        new Promise<Response>((ready) => {
          resolve = ready;
        }),
    );
    const chosen = { ...bot };
    const pending = createBotsApi("secret", fetcher).chat(chosen);
    chosen.chat_session_id = OTHER;
    resolve(ok({ bot_id: BOT, state_revision: 1, preview: prepared }));
    expect((await pending).preview).toHaveProperty("session_id", SESSION);
  });

  it("keeps fixed errors without raw messages or automatic retries", async () => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(ok({ error: { code: "conflict", message: "private" } }, 409))
      .mockResolvedValueOnce(ok({ error: { code: "unexpected_secret", message: "private" } }, 503))
      .mockRejectedValueOnce(new Error("private"));
    const api = createBotsApi("secret", fetcher);
    await expect(api.setDelivery(BOT, 1, true)).rejects.toMatchObject({
      status: 409,
      code: "conflict",
    });
    await expect(api.list()).rejects.toMatchObject({
      code: "unavailable",
      message: "The Bot operation could not be completed.",
    });
    await expect(api.list()).rejects.toBeInstanceOf(BotsApiError);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("sends a request the server refused as busy once more, a second later, unchanged", async () => {
    vi.useFakeTimers();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(ok({ error: { code: "overloaded", message: "private" } }, 429))
      .mockResolvedValueOnce(ok({ bot, replayed: false }, 201));
    const api = createBotsApi("secret", fetcher);
    const created = api.create(BOT, PROFILE, 2, WORKSPACE);
    await vi.advanceTimersByTimeAsync(999);
    expect(fetcher).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(await created).toEqual({ bot, replayed: false });
    const [first, second] = fetcher.mock.calls;
    expect(second?.[0]).toBe(first?.[0]);
    expect(second?.[1]?.method).toBe("POST");
    expect(second?.[1]?.body).toBe(first?.[1]?.body);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("sends a busy request only once more and keeps every other refusal", async () => {
    vi.useFakeTimers();
    const busy = () => ok({ error: { code: "overloaded", message: "private" } }, 429);
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(busy())
      .mockResolvedValueOnce(busy())
      .mockResolvedValueOnce(ok({ error: { code: "capacity", message: "private" } }, 429));
    const api = createBotsApi("secret", fetcher);
    const listed = expect(api.list()).rejects.toMatchObject({ status: 429, code: "overloaded" });
    await vi.advanceTimersByTimeAsync(1000);
    await listed;
    expect(fetcher).toHaveBeenCalledTimes(2);
    await expect(api.setDelivery(BOT, 1, true)).rejects.toMatchObject({
      status: 429,
      code: "capacity",
    });
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops waiting to resend a busy request when its caller aborts", async () => {
    vi.useFakeTimers();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(ok({ error: { code: "overloaded", message: "private" } }, 429));
    const api = createBotsApi("secret", fetcher);
    const controller = new AbortController();
    const listed = expect(api.list(controller.signal)).rejects.toMatchObject({ code: "cancelled" });
    await vi.advanceTimersByTimeAsync(500);
    controller.abort();
    await listed;
    await vi.advanceTimersByTimeAsync(1000);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("distinguishes caller abort from deadline and cleans its timers", async () => {
    vi.useFakeTimers();
    const fetcher = vi.fn<typeof fetch>().mockImplementation(
      (_path, init) =>
        new Promise((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), {
            once: true,
          });
        }),
    );
    const api = createBotsApi("secret", fetcher);
    const controller = new AbortController();
    const caller = expect(api.list(controller.signal)).rejects.toMatchObject({ code: "cancelled" });
    controller.abort();
    await caller;
    const deadline = expect(api.list()).rejects.toMatchObject({
      status: 408,
      code: "intake_timeout",
    });
    await vi.advanceTimersByTimeAsync(15_000);
    await deadline;
    expect(vi.getTimerCount()).toBe(0);
    const preAborted = new AbortController();
    preAborted.abort();
    await expect(api.list(preAborted.signal)).rejects.toMatchObject({ code: "cancelled" });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  describe("projects", () => {
    const FOLDER = "00000000-0000-4000-8000-000000000006";
    const project = { workspace_id: FOLDER, slug: "app" };
    const withProjects = (projects: unknown) => ({ ...listing(), projects });
    const api = (body: unknown) =>
      createBotsApi("secret", vi.fn<typeof fetch>().mockResolvedValue(ok(body)));

    it("accepts a list with no projects key, an empty list or populated projects", async () => {
      for (const body of [
        listing(),
        withProjects([]),
        withProjects([project, { workspace_id: OTHER, slug: "x".repeat(32) }]),
      ])
        expect(await api(body).list()).toEqual(body);
    });

    it("accepts 256 projects", async () => {
      const many = Array.from({ length: 256 }, (_, index) => ({
        workspace_id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
        slug: `p${index}`,
      }));
      expect((await api(withProjects(many)).list()).projects).toHaveLength(256);
    });

    it.each([
      withProjects("app"),
      withProjects({}),
      withProjects([{ workspace_id: FOLDER }]),
      withProjects([{ slug: "app" }]),
      withProjects([{ ...project, name: "App" }]),
      withProjects([{ workspace_id: "bad", slug: "app" }]),
      withProjects([{ workspace_id: FOLDER, slug: "" }]),
      withProjects([{ workspace_id: FOLDER, slug: "Up" }]),
      withProjects([{ workspace_id: FOLDER, slug: "a b" }]),
      withProjects([{ workspace_id: FOLDER, slug: "x".repeat(33) }]),
      withProjects([{ workspace_id: FOLDER, slug: 7 }]),
      withProjects([{ workspace_id: FOLDER, slug: null }]),
      withProjects([project, project]),
      withProjects([project, { workspace_id: FOLDER, slug: "other" }]),
      withProjects([project, { workspace_id: OTHER, slug: "app" }]),
      withProjects(
        Array.from({ length: 257 }, (_, index) => ({
          workspace_id: `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`,
          slug: `p${index}`,
        })),
      ),
    ])("rejects malformed or duplicate projects %#", async (body) => {
      await expect(api(body).list()).rejects.toMatchObject({ code: "invalid_response" });
    });

    it("ignores a code_folder key an older server still sends, whatever it holds", async () => {
      for (const code_folder of [null, { workspace_id: FOLDER, name: "App", slug: "app" }]) {
        const row = { ...bot, code_folder };
        expect(await api(listing(row)).list()).toEqual(listing(row));
      }
    });

    it("has no setCodeFolder call", () => {
      expect("setCodeFolder" in createBotsApi("secret", vi.fn<typeof fetch>())).toBe(false);
    });

    it.each([
      [422, "not_repository"],
      [409, "conflict"],
      [409, "git_settings_changed"],
    ])("keeps the fixed refusal %i %s", async (status, code) => {
      await expect(
        createBotsApi(
          "secret",
          vi
            .fn<typeof fetch>()
            .mockResolvedValue(ok({ error: { code, message: "private" } }, status)),
        ).newChat(BOT, 1),
      ).rejects.toMatchObject({ status, code });
    });
  });

  describe("card runs", () => {
    const liveThread: BotCardRun = {
      ref: "kanban/example-card.md",
      kind: "thread",
      review_key: null,
      fixes: 0,
      state: "live",
      started_at: STAMP,
      ended_at: null,
    };
    const endedCheck: BotCardRun = {
      ref: "kanban/example-card.md",
      kind: "check",
      review_key: "a".repeat(64),
      fixes: 1,
      state: "ended",
      started_at: STAMP,
      ended_at: STAMP,
    };

    it("preserves server runner, proof and landing details only in their wire shapes", async () => {
      const check = {
        ...endedCheck,
        run_id: BOT,
        proof_key: "a".repeat(64),
        check_context: "b".repeat(64),
        verdict: "PROVEN",
        reasons: [],
        head_oid: "a".repeat(40),
        base_oid: "b".repeat(40),
        landing: "dependency",
      };
      const response = (fields: object = {}) => ({
        ...listing({ ...bot, card_runs: [{ ...check, ...fields }] }),
        card_runner: true,
      });
      const list = (data: unknown) =>
        createBotsApi("secret", vi.fn<typeof fetch>().mockResolvedValue(ok(data))).list();
      expect(await list(response())).toEqual(response());
      for (const fields of [
        { verdict: "PASS" },
        { closing: "yes" },
        { landing_reason: 1 },
        { proof_key: "a" },
        { check_context: "no" },
        { reasons: [1] },
      ]) {
        await expect(list(response(fields))).rejects.toThrow();
      }
      await expect(list({ ...response(), card_runner: "true" })).rejects.toThrow();
      const why = await list(response({ landing: "merged", landing_reason: "base_unproven" }));
      expect(why.bots[0]?.card_runs?.[0]?.landing_reason).toBe("base_unproven");
      expect((await list(response({ closing: false }))).bots[0]?.card_runs?.[0]?.closing).toBe(
        false,
      );
      const held = { workspace_id: bot.workspace_id, ref: "kanban/held.md" };
      const waiting = { ...response(), kanban_waiting: [held] };
      expect(await list(waiting)).toEqual(waiting);
      for (const kanban_waiting of [
        held,
        [{ ...held, ref: 1 }],
        [{ ...held, workspace_id: "no" }],
        [{ ...held, extra: true }],
        Array.from({ length: 129 }, () => held),
      ])
        await expect(list({ ...response(), kanban_waiting })).rejects.toThrow();
      await expect(
        list({ ...listing({ ...bot, card_runs: [] }), kanban_waiting: [held] }),
      ).rejects.toThrow();
      const kanban = Array.from({ length: 17 }, (_, i) => ({
        bot_id: BOT,
        run: {
          ...check,
          ref: `kanban/card${i}.md`,
          landing_at: STAMP,
          landing_pr: i + 1,
          auto_kind: "check",
        },
      }));
      const withKanban = { ...response(), kanban_runs: kanban };
      const read = await list(withKanban);
      expect(read.bots[0]?.card_runs).toHaveLength(1);
      expect(read.bots[0]?.kanban_runs?.slice(0, 17)).toEqual(kanban.map((item) => item.run));
      await expect(list({ ...withKanban, kanban_runs: [...kanban, kanban[0]] })).rejects.toThrow();
      const prior = { ...endedCheck, kind: "task", review_key: null, auto_kind: "retry" };
      const delivery = {
        bot_id: BOT,
        run: { ...prior, auto_kind: "ops" },
        worker: { bot_id: BOT, run: prior },
      };
      const action = await list({ ...response(), kanban_runs: [delivery] });
      expect(action.bots[0]?.kanban_workers).toEqual([prior]);
      await expect(
        list({
          ...response(),
          kanban_runs: [
            { ...delivery, worker: { bot_id: BOT, run: { ...prior, ref: "kanban/other.md" } } },
          ],
        }),
      ).rejects.toThrow();
      await expect(
        list({
          ...withKanban,
          kanban_runs: [{ bot_id: BOT, run: { ...check, auto_kind: "other" } }],
        }),
      ).rejects.toThrow();
      // A removed Bot's landing check has no row here, so it names its own vault.
      const { verdict: _lost, ...left } = { verdict: "", ...kanban[0]?.run };
      const run = { ...left, landing: "postcheck" };
      const vault = bot.workspace_id;
      const gone = {
        bot_id: "99999999-2222-4333-8444-555555555555",
        run,
        workspace_id: vault,
        removed: true,
      };
      const kept = await list({ ...response(), kanban_runs: [gone] });
      expect(kept.bots[0]?.kanban_removed).toEqual([{ workspace_id: vault, run }]);
      for (const bad of [
        { ...gone, removed: false },
        { ...gone, workspace_id: "elsewhere" },
        { ...gone, run: { ...run, kind: "task", review_key: null } },
        { bot_id: gone.bot_id, run },
      ])
        await expect(list({ ...response(), kanban_runs: [bad] })).rejects.toThrow();
      await expect(list({ ...response(), kanban_runs: [gone, gone] })).rejects.toThrow();
      await expect(list(response({ landing_pr: 0 }))).rejects.toThrow();
      await expect(list(response({ landing_at: "not a time" }))).rejects.toThrow();
    });

    it("accepts absent or populated card_runs and keeps the row untouched", async () => {
      const api = (row: unknown) =>
        createBotsApi("secret", vi.fn<typeof fetch>().mockResolvedValue(ok(listing(row))));
      for (const row of [
        bot,
        { ...bot, card_runs: [] },
        { ...bot, card_runs: [liveThread, { ...endedCheck, fixes: 2 }] },
      ])
        expect(await api(row).list()).toEqual(listing(row));
    });

    it("accepts a run with a uuid session_id and with the key absent", async () => {
      const sessionId = "11111111-2222-4333-8444-555555555555";
      const withSession = { ...liveThread, session_id: sessionId };
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValue(ok(listing({ ...bot, card_runs: [withSession, endedCheck] })));
      const rows = await createBotsApi("secret", fetcher).list();
      expect(rows).toEqual(listing({ ...bot, card_runs: [withSession, endedCheck] }));
    });

    it("keeps auto: true on a run and keeps an absent auto absent", async () => {
      const auto = { ...liveThread, auto: true };
      const row = { ...bot, card_runs: [auto, endedCheck] };
      const rows = await createBotsApi(
        "secret",
        vi.fn<typeof fetch>().mockResolvedValue(ok(listing(row))),
      ).list();
      expect(rows).toEqual(listing(row));
      expect(rows.bots[0]?.card_runs?.[0]).toHaveProperty("auto", true);
      expect(rows.bots[0]?.card_runs?.[1]).not.toHaveProperty("auto");
    });

    it.each([false, "true", 1, null])("rejects a card run whose auto is %j", async (auto) => {
      const row = { ...bot, card_runs: [{ ...liveThread, auto }] };
      await expect(
        createBotsApi("secret", vi.fn<typeof fetch>().mockResolvedValue(ok(listing(row)))).list(),
      ).rejects.toMatchObject({ code: "invalid_response" });
    });

    it("keeps auto_published: true on a run and keeps an absent one absent", async () => {
      const done = { ...endedCheck, auto_published: true };
      const row = { ...bot, card_runs: [done, liveThread] };
      const rows = await createBotsApi(
        "secret",
        vi.fn<typeof fetch>().mockResolvedValue(ok(listing(row))),
      ).list();
      expect(rows).toEqual(listing(row));
      expect(rows.bots[0]?.card_runs?.[0]).toHaveProperty("auto_published", true);
      expect(rows.bots[0]?.card_runs?.[1]).not.toHaveProperty("auto_published");
    });

    it.each([false, "true", 1, null])(
      "rejects a card run whose auto_published is %j",
      async (autoPublished) => {
        const row = { ...bot, card_runs: [{ ...endedCheck, auto_published: autoPublished }] };
        await expect(
          createBotsApi("secret", vi.fn<typeof fetch>().mockResolvedValue(ok(listing(row)))).list(),
        ).rejects.toMatchObject({ code: "invalid_response" });
      },
    );

    it("keeps stopped: true on an ended run and keeps an absent one absent", async () => {
      const row = { ...bot, card_runs: [{ ...endedCheck, stopped: true }, liveThread] };
      const rows = await createBotsApi(
        "secret",
        vi.fn<typeof fetch>().mockResolvedValue(ok(listing(row))),
      ).list();
      expect(rows).toEqual(listing(row));
      expect(rows.bots[0]?.card_runs?.[0]).toHaveProperty("stopped", true);
      expect(rows.bots[0]?.card_runs?.[1]).not.toHaveProperty("stopped");
    });

    it.each([false, "true", 1, null])("rejects a card run whose stopped is %j", async (stopped) => {
      const row = { ...bot, card_runs: [{ ...endedCheck, stopped }] };
      await expect(
        createBotsApi("secret", vi.fn<typeof fetch>().mockResolvedValue(ok(listing(row)))).list(),
      ).rejects.toMatchObject({ code: "invalid_response" });
    });

    it("rejects stopped: true on a live run", async () => {
      const row = { ...bot, card_runs: [{ ...liveThread, stopped: true }] };
      await expect(
        createBotsApi("secret", vi.fn<typeof fetch>().mockResolvedValue(ok(listing(row)))).list(),
      ).rejects.toMatchObject({ code: "invalid_response" });
    });

    it("keeps starts on a run and keeps an absent one absent", async () => {
      const row = { ...bot, card_runs: [{ ...endedCheck, starts: 3 }, liveThread] };
      const rows = await createBotsApi(
        "secret",
        vi.fn<typeof fetch>().mockResolvedValue(ok(listing(row))),
      ).list();
      expect(rows).toEqual(listing(row));
      expect(rows.bots[0]?.card_runs?.[0]).toHaveProperty("starts", 3);
      expect(rows.bots[0]?.card_runs?.[1]).not.toHaveProperty("starts");
    });

    it.each([0, 256])("accepts a card run whose starts is %j", async (starts) => {
      const row = { ...bot, card_runs: [{ ...endedCheck, starts }] };
      const rows = await createBotsApi(
        "secret",
        vi.fn<typeof fetch>().mockResolvedValue(ok(listing(row))),
      ).list();
      expect(rows.bots[0]?.card_runs?.[0]).toHaveProperty("starts", starts);
    });

    it.each([-1, 257, 1.5, "3", null, Number.NaN, 2 ** 53])(
      "rejects a card run whose starts is %j",
      async (starts) => {
        const row = { ...bot, card_runs: [{ ...endedCheck, starts }] };
        await expect(
          createBotsApi("secret", vi.fn<typeof fetch>().mockResolvedValue(ok(listing(row)))).list(),
        ).rejects.toMatchObject({ code: "invalid_response" });
      },
    );

    it.each([
      "not-a-uuid",
      "",
      "11111111-2222-4333-8444-55555555555",
      "11111111-2222-4333-8444-55555555555G",
      42,
      null,
    ])("rejects a card run whose session_id is %j", async (sessionId) => {
      const row = { ...bot, card_runs: [{ ...liveThread, session_id: sessionId }] };
      await expect(
        createBotsApi("secret", vi.fn<typeof fetch>().mockResolvedValue(ok(listing(row)))).list(),
      ).rejects.toMatchObject({ code: "invalid_response" });
    });

    it("accepts a 200-code-point 4-byte ref and rejects one code point over", async () => {
      const emoji = "\u{1f4dd}";
      const atCap = { ...liveThread, ref: `kanban/${emoji.repeat(190)}.md` };
      expect([...atCap.ref].length).toBe(200);
      const overCap = { ...liveThread, ref: `kanban/${emoji.repeat(191)}.md` };
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValue(ok(listing({ ...bot, card_runs: [atCap] })));
      const api = createBotsApi("secret", fetcher);
      expect(await api.list()).toEqual(listing({ ...bot, card_runs: [atCap] }));
      fetcher.mockResolvedValue(ok(listing({ ...bot, card_runs: [overCap] })));
      await expect(api.list()).rejects.toMatchObject({ code: "invalid_response" });
    });

    it("reads a run for every card Kanban shows, past the 16 newest", async () => {
      const many = Array.from({ length: 40 }, (_, n) => ({ ...liveThread, ref: `kanban/${n}.md` }));
      const body = listing({ ...bot, card_runs: many });
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(ok(body));
      expect(await createBotsApi("secret", fetcher).list()).toEqual(body);
    });

    it.each([
      { ...bot, card_runs: [{ ...liveThread, extra: true }] },
      { ...bot, card_runs: [{ ...liveThread, ref: "not-kanban/example.md" }] },
      { ...bot, card_runs: [{ ...liveThread, ref: "kanban/\ud800.md" }] },
      { ...bot, card_runs: [{ ...liveThread, kind: "routine", review_key: "a".repeat(64) }] },
      { ...bot, card_runs: [{ ...endedCheck, review_key: null }] },
      { ...bot, card_runs: [{ ...endedCheck, review_key: "A".repeat(64) }] },
      { ...bot, card_runs: [{ ...endedCheck, review_key: "a".repeat(63) }] },
      { ...bot, card_runs: [{ ...endedCheck, review_key: `${"a".repeat(63)}g` }] },
      { ...bot, card_runs: [{ ...liveThread, fixes: -1 }] },
      { ...bot, card_runs: [{ ...liveThread, fixes: 3 }] },
      { ...bot, card_runs: [{ ...liveThread, fixes: 1.5 }] },
      { ...bot, card_runs: [{ ...liveThread, kind: "unknown" }] },
      { ...bot, card_runs: [{ ...liveThread, state: "paused" }] },
      { ...bot, card_runs: [{ ...liveThread, state: "ended", ended_at: null }] },
      { ...bot, card_runs: [{ ...endedCheck, state: "live" }] },
      { ...bot, card_runs: [{ ...endedCheck, ended_at: "not-a-stamp" }] },
      { ...bot, card_runs: [{ ...liveThread, started_at: "not-a-stamp" }] },
    ])("rejects malformed card_runs %#", async (row) => {
      await expect(
        createBotsApi("secret", vi.fn<typeof fetch>().mockResolvedValue(ok(listing(row)))).list(),
      ).rejects.toMatchObject({ code: "invalid_response" });
    });
  });

  describe("launch", () => {
    const launch = {
      code: "model_unlisted",
      field: "runtime.model",
      reason: "model_unobserved",
      model: "opus[1m]",
      closest: "opus",
    };
    const listed = (row: unknown) =>
      createBotsApi("secret", vi.fn<typeof fetch>().mockResolvedValue(ok(listing(row)))).list();

    it.each([
      null,
      launch,
      { code: "provider_unavailable", field: null, reason: null, model: null, closest: null },
      { ...launch, code: "launch_blocked", closest: null },
      { ...launch, code: "models_unread", reason: "evidence_unavailable", closest: null },
    ])("accepts launch %j and keeps the row untouched", async (value) => {
      const row = { ...bot, launch: value };
      expect(await listed(row)).toEqual(listing(row));
    });

    it("accepts a row with no launch key", async () => {
      expect(await listed(bot)).toEqual(listing(bot));
    });

    it.each([
      "model_unlisted",
      [],
      { ...launch, extra: true },
      { code: launch.code, field: null, reason: null, model: null },
      { ...launch, code: "busy" },
      { ...launch, code: 7 },
      { ...launch, field: 7 },
      { ...launch, reason: "x".repeat(257) },
      { ...launch, model: "x".repeat(257) },
      { ...launch, closest: "\ud800" },
      { ...launch, closest: undefined },
    ])("rejects malformed launch %#", async (value) => {
      await expect(listed({ ...bot, launch: value })).rejects.toMatchObject({
        code: "invalid_response",
      });
    });

    it("accepts strings at 256 characters", async () => {
      const row = { ...bot, launch: { ...launch, reason: "x".repeat(256) } };
      expect(await listed(row)).toEqual(listing(row));
    });
  });

  describe("cardRun", () => {
    const RUN = "00000000-0000-4000-8000-000000000007";
    const THREAD = "00000000-0000-4000-8000-000000000008";
    const KEY = "b".repeat(64);
    const threadBody = {
      session_id: SESSION,
      ref: "kanban/example-card.md",
      kind: "thread" as const,
      thread_id: THREAD,
      review_key: null,
    };

    it("posts the exact body and parses the run id", async () => {
      const fetcher = vi
        .fn<typeof fetch>()
        .mockResolvedValue(ok({ run_id: RUN, replayed: false }, 201));
      const api = createBotsApi("secret", fetcher);
      expect(await api.cardRun?.(BOT, threadBody)).toEqual({ run_id: RUN, replayed: false });
      expect(fetcher.mock.calls[0]?.[0]).toBe(`/api/v2/bots/${BOT}/card-run`);
      expect(JSON.parse(String(fetcher.mock.calls[0]?.[1]?.body))).toEqual(threadBody);
      expect(fetcher.mock.calls[0]?.[1]?.headers).toEqual({
        authorization: "Bearer secret",
        "content-type": "application/json",
      });
    });

    it("accepts a check body with a review key and reports a replay", async () => {
      const checkBody = { ...threadBody, kind: "check" as const, thread_id: null, review_key: KEY };
      const fetcher = vi.fn<typeof fetch>().mockResolvedValue(ok({ run_id: RUN, replayed: true }));
      expect(await createBotsApi("secret", fetcher).cardRun?.(BOT, checkBody)).toEqual({
        run_id: RUN,
        replayed: true,
      });
    });

    it("rejects invalid input before fetch", async () => {
      const fetcher = vi.fn<typeof fetch>();
      const api = createBotsApi("secret", fetcher);
      for (const run of [
        () => api.cardRun?.("../bad", threadBody),
        () => api.cardRun?.(BOT, { ...threadBody, session_id: "bad" }),
        () => api.cardRun?.(BOT, { ...threadBody, ref: "not-kanban/x.md" }),
        () => api.cardRun?.(BOT, { ...threadBody, ref: `kanban/${"a".repeat(195)}.md` }),
        () => api.cardRun?.(BOT, { ...threadBody, kind: "routine" as unknown as "thread" }),
        () => api.cardRun?.(BOT, { ...threadBody, thread_id: "bad" }),
        () => api.cardRun?.(BOT, { ...threadBody, review_key: KEY }),
        () => api.cardRun?.(BOT, { ...threadBody, kind: "check" as const, review_key: null }),
        () =>
          api.cardRun?.(BOT, {
            ...threadBody,
            kind: "check" as const,
            review_key: KEY.toUpperCase(),
          }),
      ])
        await expect(run()).rejects.toMatchObject({ code: "invalid_input" });
      expect(fetcher).not.toHaveBeenCalled();
    });

    it.each([
      { run_id: RUN, replayed: false, extra: true },
      { run_id: "not-a-uuid", replayed: false },
      { run_id: RUN, replayed: "false" },
      { run_id: RUN },
    ])("rejects a malformed card-run response %#", async (response) => {
      await expect(
        createBotsApi("secret", vi.fn<typeof fetch>().mockResolvedValue(ok(response))).cardRun?.(
          BOT,
          threadBody,
        ),
      ).rejects.toMatchObject({ code: "invalid_response" });
    });

    it("rejects an unexpected success status", async () => {
      await expect(
        createBotsApi(
          "secret",
          vi.fn<typeof fetch>().mockResolvedValue(ok({ run_id: RUN, replayed: false }, 202)),
        ).cardRun?.(BOT, threadBody),
      ).rejects.toMatchObject({ code: "invalid_response" });
    });

    it.each(["main_chat", "card_held", "checked", "capped", "auto_unapproved"])(
      "keeps the fixed refusal %s",
      async (code) => {
        await expect(
          createBotsApi(
            "secret",
            vi
              .fn<typeof fetch>()
              .mockResolvedValue(ok({ error: { code, message: "private" } }, 409)),
          ).cardRun?.(BOT, threadBody),
        ).rejects.toMatchObject({ status: 409, code });
      },
    );
  });
});
