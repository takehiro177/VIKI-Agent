// @ts-expect-error no @types/node in this browser-focused tsconfig; Node itself is present
// under Vitest, which runs tests through Node, not a bundled browser.
import { createHash } from "node:crypto";
import { cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HANG_GUARD_MS } from "../../testing/hangGuard";
import { attemptId, keyedSession } from "./cardStarts";
import { type SessionFor, useStartKeys } from "./useStartKeys";

// A real SHA-256 resolved as a plain microtask (the WebCrypto timer lesson).
const sha = (text: string): string => createHash("sha256").update(text).digest("hex");
beforeEach(() => {
  vi.spyOn(crypto.subtle, "digest").mockImplementation(
    async (_algorithm, data) =>
      Uint8Array.from(
        createHash("sha256")
          .update(ArrayBuffer.isView(data) ? data : new Uint8Array(data))
          .digest(),
      ).buffer,
  );
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

type Keys = ReturnType<typeof useStartKeys>;

function Probe({
  texts,
  sessionFor,
  out,
}: {
  texts: ReadonlySet<string>;
  sessionFor: readonly SessionFor[];
  out: { current: Keys | null };
}): null {
  out.current = useStartKeys("w1", texts, sessionFor);
  return null;
}

const REF = "kanban/a.md";

describe("useStartKeys", () => {
  it("hashes each text and derives the keyed session of each attempt", async () => {
    const out: { current: Keys | null } = { current: null };
    render(
      <Probe texts={new Set(["one", "two"])} sessionFor={[{ ref: REF, text: "one" }]} out={out} />,
    );
    await waitFor(() => expect(out.current?.derived.size).toBe(1), { timeout: HANG_GUARD_MS });
    expect(out.current?.hashes.get("one")).toBe(sha("one"));
    expect(out.current?.hashes.get("two")).toBe(sha("two"));
    expect(out.current?.derived.get(attemptId("w1", REF, sha("one")))).toBe(
      await keyedSession("w1", REF, sha("one")),
    );
  });

  it("hashes a text once, however many renders follow", async () => {
    const out: { current: Keys | null } = { current: null };
    const texts = new Set(["one"]);
    const view = render(<Probe texts={texts} sessionFor={[]} out={out} />);
    await waitFor(() => expect(out.current?.hashes.size).toBe(1), { timeout: HANG_GUARD_MS });
    view.rerender(<Probe texts={texts} sessionFor={[]} out={out} />);
    view.rerender(<Probe texts={new Set(["one"])} sessionFor={[]} out={out} />);
    expect(vi.mocked(crypto.subtle.digest)).toHaveBeenCalledTimes(1);
  });

  it("derives nothing for a text that is not in `texts`", async () => {
    const out: { current: Keys | null } = { current: null };
    render(<Probe texts={new Set()} sessionFor={[{ ref: REF, text: "never hashed" }]} out={out} />);
    await Promise.resolve();
    expect(out.current?.hashes.size).toBe(0);
    expect(out.current?.derived.size).toBe(0);
  });
});
