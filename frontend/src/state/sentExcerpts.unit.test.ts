// @vitest-environment node
import { expect, test } from "vitest";
import { rememberSent } from "./sentExcerpts";

test("the 70th acceptance retains receipts 7 through 70 in insertion order", () => {
  const sent = new Map<string, number>();
  for (let n = 1; n <= 70; n++) {
    rememberSent(sent, String(n), n);
    expect(sent.size).toBe(Math.min(n, 64));
  }
  expect([...sent.values()]).toEqual(Array.from({ length: 64 }, (_, index) => index + 7));
});

test("a settled receipt makes room without displacing an older pending receipt", () => {
  const sent = new Map<string, number>();
  rememberSent(sent, "z", 1, 2);
  rememberSent(sent, "a", 2, 2);
  sent.delete("a");
  rememberSent(sent, "b", 3, 2);
  expect([...sent.keys()]).toEqual(["z", "b"]);
  rememberSent(sent, "c", 4, 2);
  expect([...sent.keys()]).toEqual(["b", "c"]);
});
