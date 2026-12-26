import { expect, test, vi } from "vitest";
import { createHandoversApi } from "./handoversApi";

const SESSION = "aaaaaaaa-0000-4000-8000-000000000001";
const ENTRY = {
  handover: "h1",
  call_id: "t1",
  session_id: "bbbbbbbb-0000-4000-8000-000000000002",
  agent: "codex",
  state: "needs_user",
  asked_at: "2026-01-01T00:00:00Z",
  done_at: null,
  given_at: null,
  resets_at: null,
};

test("lists and stops with the window's token", async () => {
  const fetchImpl = vi.fn(async (path: string) =>
    Response.json(
      path.endsWith("/stop") ? ENTRY : { handovers: [ENTRY, { handover: "x" }], asked_by: SESSION },
    ),
  );
  const api = createHandoversApi("secret", fetchImpl as unknown as typeof fetch);
  expect(await api.list(SESSION)).toMatchObject({
    entries: [{ callId: "t1", state: "needs_user" }],
    askedBy: SESSION,
  });
  await api.stop(SESSION, "h1");
  expect(fetchImpl.mock.calls[1]).toMatchObject([
    `/api/v2/handovers/${SESSION}/h1/stop`,
    { method: "POST", body: "{}", headers: { authorization: "Bearer secret" } },
  ]);
});

test("a refusal and a bad id throw", async () => {
  const api = createHandoversApi("t", (async () =>
    Response.json({ error: { code: "x" } }, { status: 409 })) as typeof fetch);
  await expect(api.stop(SESSION, "h1")).rejects.toThrow();
  await expect(api.list("../x")).rejects.toThrow("invalid_input");
});

test("an answer without asked_by names no chat", async () => {
  const api = createHandoversApi("t", (async () =>
    Response.json({ handovers: [] })) as typeof fetch);
  expect(await api.list(SESSION)).toEqual({ entries: [], askedBy: null });
});

test("reads which results wait, and gives them with one post", async () => {
  const fetchImpl = vi.fn(async (path: string) =>
    Response.json(path.endsWith("/give") ? { given: true } : { handovers: [ENTRY] }),
  );
  const api = createHandoversApi("secret", fetchImpl as unknown as typeof fetch);
  expect((await api.list(SESSION)).entries[0]?.held).toBe(false);
  await api.give(SESSION);
  expect(fetchImpl.mock.calls[1]).toMatchObject([
    `/api/v2/handovers/${SESSION}/give`,
    { method: "POST", body: "{}" },
  ]);
  const held = createHandoversApi("t", (async () =>
    Response.json({ handovers: [{ ...ENTRY, held: true }] })) as typeof fetch);
  expect((await held.list(SESSION)).entries[0]?.held).toBe(true);
  const refused = createHandoversApi("t", (async () =>
    Response.json({ error: { code: "busy" } }, { status: 409 })) as typeof fetch);
  await expect(refused.give(SESSION)).rejects.toThrow();
});

test("reads what a check is: its entry, its changed files and the chat that was asked", async () => {
  const check = { ...ENTRY, role: "review", copiedAt: "2026-01-01T00:00:01Z", moved: 2 };
  const api = createHandoversApi("t", (async () =>
    Response.json({
      handovers: [check, { ...ENTRY, moved: null }],
      role: "review",
    })) as typeof fetch);
  const read = await api.list(SESSION);
  expect(read.reads).toBe(true);
  expect(read.entries[0]).toMatchObject({ review: true, moved: 2 });
  expect(read.entries[1]).not.toHaveProperty("moved");
  expect(read.entries[1]).not.toHaveProperty("review");
});
