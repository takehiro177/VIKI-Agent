import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { useTreeRefresh } from "./treeRefresh";

afterEach(cleanup);

interface Props {
  active: boolean;
  projectId: string | null;
  cue: string;
}

/** Fresh callbacks on every render, as App passes them; the spies count across renders. */
function setup(initial: Props, withPulls = true) {
  const nudge = vi.fn();
  const askPulls = vi.fn();
  const view = renderHook(
    (props: Props) =>
      useTreeRefresh({
        ...props,
        nudge: (id) => nudge(id),
        ...(withPulls ? { askPulls: (id: string) => askPulls(id) } : {}),
      }),
    { initialProps: initial },
  );
  return { nudge, askPulls, ...view };
}

test("asks nothing while inactive", () => {
  const { nudge, askPulls, rerender } = setup({ active: false, projectId: "p1", cue: "a" });
  rerender({ active: false, projectId: "p2", cue: "b" });
  expect(nudge).not.toHaveBeenCalled();
  expect(askPulls).not.toHaveBeenCalled();
});

test("a null project is inactive", () => {
  const { nudge, askPulls } = setup({ active: true, projectId: null, cue: "a" });
  expect(nudge).not.toHaveBeenCalled();
  expect(askPulls).not.toHaveBeenCalled();
});

test("asks once when it turns active, health first and then pulls", () => {
  const order: string[] = [];
  const { rerender } = renderHook(
    (props: Props) =>
      useTreeRefresh({
        ...props,
        nudge: () => order.push("nudge"),
        askPulls: () => order.push("pulls"),
      }),
    { initialProps: { active: false, projectId: "p1", cue: "a" } as Props },
  );
  rerender({ active: true, projectId: "p1", cue: "a" });
  expect(order).toEqual(["nudge", "pulls"]);
});

test("asks once per cue while active", () => {
  const { nudge, askPulls, rerender } = setup({ active: true, projectId: "p1", cue: "a" });
  expect(nudge).toHaveBeenCalledTimes(1);
  rerender({ active: true, projectId: "p1", cue: "b" });
  rerender({ active: true, projectId: "p1", cue: "c" });
  expect(nudge).toHaveBeenCalledTimes(3);
  expect(askPulls).toHaveBeenCalledTimes(3);
  expect(nudge).toHaveBeenLastCalledWith("p1");
});

test("a cue that moved while inactive reads once on showing", () => {
  const { nudge, askPulls, rerender } = setup({ active: false, projectId: "p1", cue: "a" });
  rerender({ active: false, projectId: "p1", cue: "b" });
  expect(nudge).not.toHaveBeenCalled();
  rerender({ active: true, projectId: "p1", cue: "b" });
  expect(nudge).toHaveBeenCalledTimes(1);
  expect(askPulls).toHaveBeenCalledTimes(1);
});

test("asks the new project when the project changes while active", () => {
  const { nudge, askPulls, rerender } = setup({ active: true, projectId: "p1", cue: "a" });
  rerender({ active: true, projectId: "p2", cue: "a" });
  expect(nudge).toHaveBeenCalledTimes(2);
  expect(nudge).toHaveBeenLastCalledWith("p2");
  expect(askPulls).toHaveBeenLastCalledWith("p2");
});

test("a re-render with the same inputs and new callbacks asks nothing", () => {
  const { nudge, askPulls, rerender } = setup({ active: true, projectId: "p1", cue: "a" });
  rerender({ active: true, projectId: "p1", cue: "a" });
  rerender({ active: true, projectId: "p1", cue: "a" });
  expect(nudge).toHaveBeenCalledTimes(1);
  expect(askPulls).toHaveBeenCalledTimes(1);
});

test("without askPulls only nudge runs", () => {
  const { nudge, askPulls, rerender } = setup({ active: true, projectId: "p1", cue: "a" }, false);
  rerender({ active: true, projectId: "p1", cue: "b" });
  expect(nudge).toHaveBeenCalledTimes(2);
  expect(askPulls).not.toHaveBeenCalled();
});
