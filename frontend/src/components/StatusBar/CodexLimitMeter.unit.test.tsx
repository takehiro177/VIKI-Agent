import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { CodexProviderApi } from "../../clients/app/codexProviderApi";
import { CodexLimitMeter } from "./CodexLimitMeter";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function fake(limits: CodexProviderApi["limits"]): CodexProviderApi {
  return { limits } as unknown as CodexProviderApi;
}

const reading = {
  five_hour_limit: null,
  weekly_limit: { used_percent: 40, resets_at: null },
};

test("the weekly reading stays until a poll answers, including after a failed poll", async () => {
  const poll = Promise.withResolvers<Awaited<ReturnType<CodexProviderApi["limits"]>>>();
  const limits = vi
    .fn<CodexProviderApi["limits"]>()
    .mockResolvedValueOnce(reading)
    .mockReturnValueOnce(poll.promise)
    .mockResolvedValueOnce({ ...reading, weekly_limit: null });
  const { container } = render(<CodexLimitMeter api={fake(limits)} />);
  await act(async () => {});
  expect(container.textContent).toMatch(/40/);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expect(limits).toHaveBeenCalledTimes(2);
  expect(container.textContent).toMatch(/40/);
  await act(async () => {
    poll.reject(new Error("offline"));
  });
  expect(container.textContent).toMatch(/40/);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expect(container.textContent).toBe("");
});

test("a new reply reads again and keeps the reading shown, also when that read fails", async () => {
  const limits = vi
    .fn<CodexProviderApi["limits"]>()
    .mockResolvedValueOnce(reading)
    .mockRejectedValueOnce(new Error("offline"));
  const api = fake(limits);
  const { container, rerender } = render(<CodexLimitMeter api={api} refreshKey="c1:1" />);
  await act(async () => {});
  rerender(<CodexLimitMeter api={api} refreshKey="c1:2" />);
  expect(limits).toHaveBeenCalledTimes(2);
  expect(container.textContent).toMatch(/40/);
  await act(async () => {});
  expect(container.textContent).toMatch(/40/);
});

test("changing accounts clears the last account's reading", async () => {
  const { container, rerender } = render(<CodexLimitMeter api={fake(async () => reading)} />);
  await act(async () => {});
  expect(container.textContent).toMatch(/40/);
  rerender(
    <CodexLimitMeter
      api={fake(async () => {
        throw new Error("offline");
      })}
    />,
  );
  await act(async () => {});
  expect(container.textContent).toBe("");
});
