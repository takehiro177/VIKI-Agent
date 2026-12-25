/**
 * The Never send list an older version saved: while the server reads it as "!unreadable",
 * `parseSettingsView` keeps the stored entries beside it for the window to show, when they are a
 * well-formed list within the server's caps.
 */
import { expect, test, vi } from "vitest";
import { settingsFixture } from "../../testShell";
import { createShellApi } from "./shellApi";

const KEY = "decision.never_send";

async function saved(effective: string, stored: unknown): Promise<unknown> {
  const base = settingsFixture();
  const body = {
    ...base,
    values: stored === undefined ? base.values : { ...base.values, [KEY]: stored },
    effective: { ...base.effective, [KEY]: effective },
  };
  const answer = async () =>
    new Response(JSON.stringify(body), { headers: { "content-type": "application/json" } });
  const view = await createShellApi("token", { fetch: vi.fn(answer) }).settings();
  expect(view.effective[KEY]).toBe(effective);
  return view.effective["decision.never_send_saved"];
}

test("settings() keeps the saved entries of a list the server can't use, each once", async () => {
  const stored = '["#work.team", "#private", "Clients/", "#private"]';
  expect(await saved("!unreadable", stored)).toBe('["#work.team","#private","Clients/"]');
});

test("settings() adds nothing for a list the server can use", async () => {
  expect(await saved('["#private"]', '["#private"]')).toBeUndefined();
});

test.each([
  ["no stored value", undefined],
  ["not text", ["#1984"]],
  ["not JSON", "private-archive/"],
  ["not a list", '{"a":"#1984"}'],
  ["an entry that is not text", '["#1984",5]'],
  ["an empty list", "[]"],
  ["an empty entry", '["#1984",""]'],
  ["an entry over 128 characters", JSON.stringify([`#${"x".repeat(128)}`])],
  ["more than 32 entries", JSON.stringify(Array.from({ length: 33 }, (_, n) => `#${n}`))],
  ["a value over 4,193 characters", `["#1984"${" ".repeat(4193)}]`],
])("settings() adds nothing for a stored value that is %s", async (_name, stored) => {
  expect(await saved("!unreadable", stored)).toBeUndefined();
});
