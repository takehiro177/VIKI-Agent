/** answerDrafts: half-made answers kept per open request, while their card is away. */
import { expect, test } from "vitest";
import { createAnswerDrafts } from "./answerDrafts";

const value = {
  picked: new Map([["Which?", new Set([1])]]),
  showOther: false,
  otherText: "",
};

test("what is written for a request is read back for that request alone", () => {
  const drafts = createAnswerDrafts();
  expect(drafts.of("a").read()).toBeUndefined();
  drafts.of("a").write(value);
  expect(drafts.of("a").read()).toEqual(value);
  expect(drafts.of("b").read()).toBeUndefined();
});

test("a request has one draft, so a card that draws again has nothing new to write", () => {
  const drafts = createAnswerDrafts();
  expect(drafts.of("a")).toBe(drafts.of("a"));
});

test("keep forgets every request that is not open, whatever its card still writes", () => {
  const drafts = createAnswerDrafts();
  const closed = drafts.of("a");
  drafts.of("b").write(value);
  drafts.keep(new Set(["b"]));
  closed.write(value);
  expect(drafts.of("a").read()).toBeUndefined();
  expect(drafts.of("b").read()).toEqual(value);
});
