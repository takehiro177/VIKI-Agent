// @vitest-environment node
import { expect, test, vi } from "vitest";
import { armFork, disarm, type ForkState, prune, sent, showSource } from "./forkDrafts";

const blank: ForkState = { editors: new Map(), armed: null };

test("rearming a disarmed fork reuses its editor without minting an id", () => {
  const mint = vi.fn(() => "one");
  const first = armFork(blank, "a", mint);
  expect(first.minted).toBe(true);
  const hidden = disarm(first.state);
  expect(hidden.armed).toBeNull();
  expect(armFork(hidden, "a", mint)).toEqual({ ...first, minted: false });
  expect(mint).toHaveBeenCalledTimes(1);
  expect(blank.editors.size).toBe(0);
});

test("only a nonempty fork returns on opening its source", () => {
  const first = armFork(blank, "a", () => "one");
  const second = armFork(first.state, "b", () => "two");
  const hasContent = (id: string) => id === "one";
  const other = showSource(second.state, "c", hasContent);
  expect(other.armed).toBeNull();
  const emptied = showSource(other, "b", hasContent);
  expect(emptied.editors.has("b")).toBe(false);
  expect(showSource(emptied, "a", hasContent)).toEqual(first.state);
  expect(prune(second.state, hasContent)).toEqual(disarm(first.state));
  expect(second.state.editors.size).toBe(2);
});

test("a sent fork forgets just its own editor, even if another fork is now on screen", () => {
  const first = armFork(blank, "a", () => "one");
  const second = armFork(first.state, "b", () => "two");
  expect(sent(second.state, "b")).toEqual(disarm(first.state));
  const after = sent(second.state, "a");
  expect(after.armed).toBe("b");
  expect([...after.editors]).toEqual([["b", "two"]]);
  expect(sent(after, "b")).toEqual(blank);
});
