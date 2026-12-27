import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import { useCardMotion } from "./useCardMotion";

function Sample({ lane, workspace = "a" }: { lane: string; workspace?: string }) {
  const host = useCardMotion(workspace, [lane]);
  return (
    <div ref={host}>
      <div data-card="task-1" data-lane={lane} />
    </div>
  );
}
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  delete document.documentElement.dataset.motion;
  document.documentElement.style.removeProperty("--font-scale");
});
test("a card starts from the place it left at a larger display size", () => {
  document.documentElement.style.setProperty("--font-scale", "1.5");
  const animate = vi.fn();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.dataset.card) this.animate = animate;
    return { left: this.dataset.lane === "review" ? 240 : 0, top: 0 } as DOMRect;
  });
  const view = render(<Sample lane="todo" />);
  view.rerender(<Sample lane="review" />);
  expect(animate.mock.calls[0]?.[0][0].transform).toBe("translate(-160px, 0px)");
});
test("only a status change in the same workspace moves a card and reduced motion wins", () => {
  const animate = vi.fn();
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    if (this.dataset.card) this.animate = animate;
    return { left: this.dataset.lane === "review" ? 240 : 0, top: 0 } as DOMRect;
  });
  const view = render(<Sample lane="todo" />);
  view.rerender(<Sample lane="todo" />);
  expect(animate).not.toHaveBeenCalled();
  view.rerender(<Sample lane="review" />);
  expect(animate).toHaveBeenCalledExactlyOnceWith(
    [
      { transform: "translate(-240px, 0px)", zIndex: 1 },
      { transform: "translate(0, 0)", zIndex: 1 },
    ],
    expect.objectContaining({ duration: 300 }),
  );
  view.rerender(<Sample lane="todo" workspace="b" />);
  document.documentElement.dataset.motion = "reduce";
  view.rerender(<Sample lane="review" workspace="b" />);
  expect(animate).toHaveBeenCalledTimes(1);
});
