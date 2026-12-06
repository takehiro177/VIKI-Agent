import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { useExplorerReads } from "./explorerReads";

type Input = { shown: boolean; view: string | null; cue: string };

function mount(initial: Input) {
  return renderHook((props: Input) => useExplorerReads(props), { initialProps: initial });
}

describe("useExplorerReads", () => {
  it("stays 0 while hidden, whatever moves", () => {
    const h = mount({ shown: false, view: "chat", cue: "a" });
    expect(h.result.current).toBe(0);
    h.rerender({ shown: false, view: "vault", cue: "b" });
    expect(h.result.current).toBe(0);
  });

  it("moves once when shown", () => {
    const h = mount({ shown: false, view: "chat", cue: "a" });
    h.rerender({ shown: true, view: "chat", cue: "a" });
    expect(h.result.current).toBe(1);
  });

  it("reads at mount when already shown", () => {
    const h = mount({ shown: true, view: "chat", cue: "a" });
    expect(h.result.current).toBe(1);
  });

  it("moves on a view change while shown", () => {
    const h = mount({ shown: true, view: "chat", cue: "a" });
    h.rerender({ shown: true, view: "vault", cue: "a" });
    expect(h.result.current).toBe(2);
  });

  it("moves on a cue change while shown", () => {
    const h = mount({ shown: true, view: "chat", cue: "a" });
    h.rerender({ shown: true, view: "chat", cue: "b" });
    expect(h.result.current).toBe(2);
  });

  it("does not move on a re-render with the same inputs", () => {
    const h = mount({ shown: true, view: "chat", cue: "a" });
    h.rerender({ shown: true, view: "chat", cue: "a" });
    h.rerender({ shown: true, view: "chat", cue: "a" });
    expect(h.result.current).toBe(1);
  });

  it("a cue that moved while hidden reads once on show", () => {
    const h = mount({ shown: true, view: "chat", cue: "a" });
    h.rerender({ shown: false, view: "chat", cue: "a" });
    h.rerender({ shown: false, view: "chat", cue: "b" });
    expect(h.result.current).toBe(1);
    h.rerender({ shown: true, view: "chat", cue: "b" });
    expect(h.result.current).toBe(2);
  });

  it("a view change while hidden adds only the read on show", () => {
    const h = mount({ shown: true, view: "chat", cue: "a" });
    h.rerender({ shown: false, view: "chat", cue: "a" });
    h.rerender({ shown: false, view: "vault", cue: "a" });
    h.rerender({ shown: false, view: "bot", cue: "a" });
    expect(h.result.current).toBe(1);
    h.rerender({ shown: true, view: "bot", cue: "a" });
    expect(h.result.current).toBe(2);
  });

  it("never reads for a null view, then reads when one appears", () => {
    const h = mount({ shown: true, view: null, cue: "a" });
    h.rerender({ shown: true, view: null, cue: "b" });
    expect(h.result.current).toBe(0);
    h.rerender({ shown: true, view: "chat", cue: "b" });
    expect(h.result.current).toBe(1);
  });
});
