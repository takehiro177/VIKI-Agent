/**
 * The allowlist's matching (`judgeScene` in allowlist.ts) on made-up entries and offenders, no
 * browser page: an entry matches on check and element, and one with `max` only up to that size.
 */
import { expect, test } from "vitest";
import { type AllowEntry, judgeScene } from "./allowlist";
import type { Offender } from "./audit";

const ELEMENT = "div.pane";
const entry = (max?: number): AllowEntry => ({
  scene: "s",
  check: "sideways-scroll",
  element: ELEMENT,
  reason: "r",
  ...(max === undefined ? {} : { max }),
});
const offender = (size?: number, element = ELEMENT): Offender => ({
  check: "sideways-scroll",
  element,
  detail: "d",
  ...(size === undefined ? {} : { size }),
});

test("an entry without max matches any size", () => {
  expect(judgeScene([entry()], [offender(5000)])).toEqual({ stale: [], unexpected: [] });
  expect(judgeScene([entry()], [offender()])).toEqual({ stale: [], unexpected: [] });
});

test("an entry with max matches at or under it and not above", () => {
  expect(judgeScene([entry(60)], [offender(26)])).toEqual({ stale: [], unexpected: [] });
  expect(judgeScene([entry(60)], [offender(60)])).toEqual({ stale: [], unexpected: [] });
  expect(judgeScene([entry(60)], [offender(61)])).toEqual({
    stale: [],
    unexpected: ["sideways-scroll div.pane: d (grew from at most 60 to 61)"],
  });
});

test("an entry with max does not excuse an offender that has no size", () => {
  expect(judgeScene([entry(60)], [offender()]).unexpected).toEqual([
    "sideways-scroll div.pane: d (grew from at most 60 to no size)",
  ]);
});

test("an entry that matches nothing is stale and an offender without an entry is unexpected", () => {
  expect(judgeScene([entry(60)], [offender(10, "div.other")])).toEqual({
    stale: ["sideways-scroll div.pane"],
    unexpected: ["sideways-scroll div.other: d"],
  });
});
