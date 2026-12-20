import { expect, test } from "vitest";
import { parseTextPage, TEXT_PAGE_BYTES } from "./textPage";

const page = (over: Record<string, unknown> = {}) => ({
  size: 10,
  start: 2,
  end: 8,
  text: "hello",
  reason: null,
  ...over,
});

test("a ready page and a reason page parse unchanged", () => {
  expect(parseTextPage(page())).toEqual(page());
  const status = page({ text: null, reason: "binary" });
  expect(parseTextPage(status)).toEqual(status);
});

test("an empty file is a ready page with empty text", () => {
  const empty = page({ size: 0, start: 0, end: 0, text: "" });
  expect(parseTextPage(empty)).toEqual(empty);
});

test("a window of exactly the page size is accepted", () => {
  const big = page({ size: 3 * TEXT_PAGE_BYTES, start: 0, end: TEXT_PAGE_BYTES });
  expect(parseTextPage(big).end).toBe(TEXT_PAGE_BYTES);
});

test.each([
  ["a fractional size", { size: 10.5 }],
  ["a string start", { start: "2" }],
  ["a negative start", { start: -1 }],
  ["start past end", { start: 9 }],
  ["end past size", { end: 11 }],
  [
    "a window over the page size",
    { size: 3 * TEXT_PAGE_BYTES, start: 0, end: TEXT_PAGE_BYTES + 1 },
  ],
  ["text and reason both set", { reason: "binary" }],
  ["text and reason both unset", { text: null }],
  ["an unknown reason", { text: null, reason: "too_large" }],
  ["a numeric text", { text: 5 }],
  ["an extra key", { extra: 1 }],
  ["a missing key", { size: undefined }],
])("%s is invalid_response", (_name, over) => {
  const body = page(over);
  if ("size" in over && over.size === undefined) delete (body as Record<string, unknown>).size;
  expect(() => parseTextPage(body)).toThrow("invalid_response");
});

test.each([null, [], "x", 3])("a non-object %j is invalid_response", (body) => {
  expect(() => parseTextPage(body)).toThrow("invalid_response");
});

test("an oversized text body is invalid even with an in-range span", () => {
  const response = page({ text: "X".repeat(TEXT_PAGE_BYTES + 1) });
  expect(() => parseTextPage(response)).toThrow("invalid_response");
});

test("an unsafe byte offset is invalid", () => {
  expect(() => parseTextPage(page({ size: 2 ** 53 }))).toThrow("invalid_response");
});
