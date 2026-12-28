import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { AccountApi } from "../../clients/app/accountApi";
import { PlanLimitMeter } from "./PlanLimitMeter";

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

function fake(limits: AccountApi["limits"]): AccountApi {
  return { limits, startLogin: vi.fn() };
}

const reading = {
  observed_at: null,
  status: null,
  limiting: null,
  utilization: null,
  resets_at: null,
  windows: { five_hour: null, seven_day: { utilization: 40 / 100, resets_at: null } },
};

test("the weekly reading stays until a poll answers, including after a failed poll", async () => {
  const poll = Promise.withResolvers<Awaited<ReturnType<AccountApi["limits"]>>>();
  const limits = vi
    .fn<AccountApi["limits"]>()
    .mockResolvedValueOnce(reading)
    .mockReturnValueOnce(poll.promise)
    .mockResolvedValueOnce({ ...reading, windows: { five_hour: null, seven_day: null } });
  const { container } = render(<PlanLimitMeter agent="codex" api={fake(limits)} />);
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
    .fn<AccountApi["limits"]>()
    .mockResolvedValueOnce(reading)
    .mockRejectedValueOnce(new Error("offline"));
  const api = fake(limits);
  const { container, rerender } = render(
    <PlanLimitMeter agent="codex" api={api} refreshKey="c1:1" />,
  );
  await act(async () => {});
  rerender(<PlanLimitMeter agent="codex" api={api} refreshKey="c1:2" />);
  expect(limits).toHaveBeenCalledTimes(2);
  expect(container.textContent).toMatch(/40/);
  await act(async () => {});
  expect(container.textContent).toMatch(/40/);
});

test("changing accounts clears the last account's reading", async () => {
  const { container, rerender } = render(
    <PlanLimitMeter agent="codex" api={fake(async () => reading)} />,
  );
  await act(async () => {});
  expect(container.textContent).toMatch(/40/);
  rerender(
    <PlanLimitMeter
      agent="codex"
      api={fake(async () => {
        throw new Error("offline");
      })}
    />,
  );
  await act(async () => {});
  expect(container.textContent).toBe("");
});
