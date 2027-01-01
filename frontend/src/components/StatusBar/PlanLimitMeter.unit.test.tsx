import { act, cleanup, render } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vitest";
import type { AccountApi, PlanLimitReading } from "../../clients/app/accountApi";
import { PlanLimitMeter } from "./PlanLimitMeter";

afterEach(cleanup);

const NOW = new Date(2026, 9, 9, 10, 0, 0).getTime(); // Fri 2026-10-09 10:00 local
const FUTURE_FIVE = Math.floor(new Date(2026, 9, 9, 18, 0, 0).getTime() / 1000); // same day, 18:00
const FUTURE_WEEK = Math.floor(new Date(2026, 9, 12, 9, 0, 0).getTime() / 1000); // 3 days out
const PAST = Math.floor(new Date(2026, 9, 9, 9, 0, 0).getTime() / 1000); // same day, before NOW

function reading(over: Partial<PlanLimitReading> = {}): PlanLimitReading {
  return {
    observed_at: new Date(NOW).toISOString(),
    status: "allowed",
    limiting: null,
    utilization: null,
    resets_at: null,
    windows: [],
    ...over,
  };
}

function fakeApi(get: AccountApi["limits"]): AccountApi {
  return { limits: get, startLogin: vi.fn() };
}

function windows(container: HTMLElement) {
  return Array.from(container.querySelectorAll(".statusbar-window"), (node) => ({
    label: node.firstChild?.textContent,
    used: node.querySelector(".statusbar-used")?.textContent ?? null,
    reset: node.querySelector("time")?.textContent ?? null,
  }));
}

function limit(container: HTMLElement): HTMLElement | null {
  return container.querySelector(".statusbar-limit");
}

async function flush(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
  });
}

test("renders nothing before the fetch resolves", () => {
  const api = fakeApi(vi.fn(() => new Promise<PlanLimitReading | null>(() => {})));
  const { container } = render(<PlanLimitMeter agent="claude" api={api} nowMs={NOW} />);
  expect(container.firstChild).toBeNull();
});

test("renders nothing when there is no observation", async () => {
  const api = fakeApi(vi.fn().mockResolvedValue(null));
  const { container } = render(<PlanLimitMeter agent="claude" api={api} nowMs={NOW} />);
  await flush();
  expect(container.firstChild).toBeNull();
});

test("renders nothing when the reading carries no window or reset data", async () => {
  const api = fakeApi(vi.fn().mockResolvedValue(reading()));
  const { container } = render(<PlanLimitMeter agent="claude" api={api} nowMs={NOW} />);
  await flush();
  expect(container.firstChild).toBeNull();
});

test("omits a reading with only five-hour usage", async () => {
  const api = fakeApi(
    vi.fn().mockResolvedValue(
      reading({
        windows: [{ id: "five_hour", utilization: 0.417, resets_at: FUTURE_FIVE }],
      }),
    ),
  );
  const { container } = render(<PlanLimitMeter agent="claude" api={api} nowMs={NOW} />);
  await flush();
  expect(container.firstChild).toBeNull();
});

test("falls back to the top-level weekly reading when the weekly window is absent", async () => {
  const api = fakeApi(
    vi.fn().mockResolvedValue(
      reading({
        limiting: "seven_day",
        utilization: 0.1,
        resets_at: FUTURE_WEEK,
        windows: [],
      }),
    ),
  );
  const { container } = render(<PlanLimitMeter agent="claude" api={api} nowMs={NOW} />);
  await flush();
  expect(windows(container)).toEqual([
    { label: "Weekly", used: "10% used", reset: "resets Mon 09:00" },
  ]);
});

test("shows the weekly window when it is the only data", async () => {
  const api = fakeApi(
    vi.fn().mockResolvedValue(
      reading({
        windows: [{ id: "seven_day", utilization: 0.5, resets_at: FUTURE_WEEK }],
      }),
    ),
  );
  const { container } = render(<PlanLimitMeter agent="claude" api={api} nowMs={NOW} />);
  await flush();
  expect(windows(container)).toEqual([
    { label: "Weekly", used: "50% used", reset: "resets Mon 09:00" },
  ]);
});

test("falls back to a bare plan-limit line when neither window matches what is limiting", async () => {
  const api = fakeApi(
    vi.fn().mockResolvedValue(
      reading({
        limiting: "overage",
        resets_at: FUTURE_FIVE,
        windows: [],
      }),
    ),
  );
  const { container } = render(<PlanLimitMeter agent="claude" api={api} nowMs={NOW} />);
  await flush();
  expect(windows(container)).toEqual([{ label: "Plan limit", used: null, reset: "resets 18:00" }]);
});

test("drops the percentage and switches to past tense once the reset has passed", async () => {
  const api = fakeApi(
    vi.fn().mockResolvedValue(
      reading({
        windows: [{ id: "seven_day", utilization: 0.9, resets_at: PAST }],
      }),
    ),
  );
  const { container } = render(<PlanLimitMeter agent="claude" api={api} nowMs={NOW} />);
  await flush();
  expect(windows(container)).toEqual([{ label: "Weekly", used: null, reset: "reset at 09:00" }]);
});

test("shows only weekly usage when a five-hour warning is also reported", async () => {
  const api = fakeApi(
    vi.fn().mockResolvedValue(
      reading({
        status: "allowed_warning",
        limiting: "five_hour",
        resets_at: FUTURE_FIVE,
        windows: [
          { id: "five_hour", utilization: 0.3, resets_at: FUTURE_FIVE },
          { id: "seven_day", utilization: 0.2, resets_at: FUTURE_WEEK },
        ],
      }),
    ),
  );
  const { container } = render(<PlanLimitMeter agent="claude" api={api} nowMs={NOW} />);
  await flush();
  expect(windows(container)).toEqual([
    { label: "Weekly", used: "20% used", reset: "resets Mon 09:00" },
  ]);
  expect(limit(container)?.getAttribute("data-status")).toBeNull();
});

test("expires the weekly percentage even with a future five-hour reset", async () => {
  const api = fakeApi(
    vi.fn().mockResolvedValue(
      reading({
        windows: [
          { id: "five_hour", utilization: 0.3, resets_at: FUTURE_FIVE },
          { id: "seven_day", utilization: 0.2, resets_at: PAST },
        ],
      }),
    ),
  );
  const { container } = render(<PlanLimitMeter agent="claude" api={api} nowMs={NOW} />);
  await flush();
  expect(windows(container)).toEqual([{ label: "Weekly", used: null, reset: "reset at 09:00" }]);
});

test("refetches and aborts the fetch in flight when refreshKey changes, and again on unmount", () => {
  const signals: AbortSignal[] = [];
  const get = vi.fn((signal?: AbortSignal) => {
    if (signal) signals.push(signal);
    return new Promise<PlanLimitReading | null>(() => {});
  });
  const view = render(
    <PlanLimitMeter agent="claude" api={fakeApi(get)} refreshKey={0} nowMs={NOW} />,
  );
  view.rerender(<PlanLimitMeter agent="claude" api={fakeApi(get)} refreshKey={1} nowMs={NOW} />);
  expect(get).toHaveBeenCalledTimes(2);
  expect(signals[0]?.aborted).toBe(true);
  view.unmount();
  expect(signals[1]?.aborted).toBe(true);
});

test("a failed refresh keeps the last reading", async () => {
  const good = reading({
    windows: [{ id: "seven_day", utilization: 0.5, resets_at: FUTURE_WEEK }],
  });
  const get = vi.fn().mockResolvedValueOnce(good).mockRejectedValueOnce(new Error("network"));
  const api = fakeApi(get);
  const view = render(<PlanLimitMeter agent="claude" api={api} refreshKey={0} nowMs={NOW} />);
  await flush();
  expect(windows(view.container)[0]).toEqual({
    label: "Weekly",
    used: "50% used",
    reset: "resets Mon 09:00",
  });

  view.rerender(<PlanLimitMeter agent="claude" api={api} refreshKey={1} nowMs={NOW} />);
  await flush();
  expect(windows(view.container)[0]).toEqual({
    label: "Weekly",
    used: "50% used",
    reset: "resets Mon 09:00",
  });
});

test("data-status carries the reading's status, and a warning title suffix", async () => {
  const api = fakeApi(
    vi.fn().mockResolvedValue(
      reading({
        status: "allowed_warning",
        limiting: "seven_day",
        windows: [{ id: "seven_day", utilization: 0.9, resets_at: FUTURE_WEEK }],
      }),
    ),
  );
  const view = render(<PlanLimitMeter agent="claude" api={api} nowMs={NOW} />);
  await flush();
  const span = limit(view.container);
  expect(span?.getAttribute("data-status")).toBe("allowed_warning");
  expect(span?.getAttribute("title")).toBe("Reported by Claude Code at 10:00. Close to the limit.");
});

test("a rejected status gets its own title suffix", async () => {
  const api = fakeApi(
    vi.fn().mockResolvedValue(
      reading({
        status: "rejected",
        limiting: "seven_day",
        windows: [{ id: "seven_day", utilization: 1, resets_at: FUTURE_WEEK }],
      }),
    ),
  );
  const view = render(<PlanLimitMeter agent="claude" api={api} nowMs={NOW} />);
  await flush();
  const span = limit(view.container);
  expect(span?.getAttribute("data-status")).toBe("rejected");
  expect(span?.getAttribute("title")).toBe(
    "Reported by Claude Code at 10:00. The limit is reached.",
  );
});

test("an allowed status carries no title suffix", async () => {
  const api = fakeApi(
    vi.fn().mockResolvedValue(
      reading({
        status: "allowed",
        limiting: "seven_day",
        windows: [{ id: "seven_day", utilization: 0.1, resets_at: FUTURE_WEEK }],
      }),
    ),
  );
  const view = render(<PlanLimitMeter agent="claude" api={api} nowMs={NOW} />);
  await flush();
  const span = limit(view.container);
  expect(span?.getAttribute("data-status")).toBe("allowed");
  expect(span?.getAttribute("title")).toBe("Reported by Claude Code at 10:00");
});

test("expires weekly usage while idle", async () => {
  vi.useFakeTimers();
  try {
    vi.setSystemTime(NOW);
    const api = fakeApi(async () =>
      reading({
        windows: [{ id: "seven_day", utilization: 0, resets_at: NOW / 1000 + 60 }],
      }),
    );
    const { container } = render(<PlanLimitMeter agent="claude" api={api} />);
    await flush();
    expect(windows(container)[0]?.used).toBe("0% used");
    act(() => vi.advanceTimersByTime(60000));
    expect(windows(container)).toEqual([{ label: "Weekly", used: null, reset: "reset at 10:01" }]);
  } finally {
    vi.useRealTimers();
  }
});

test("a bad reset cannot invalidate its percentage or revive an expired warning", async () => {
  const api = fakeApi(async () =>
    reading({
      status: "allowed_warning",
      limiting: "five_hour",
      windows: [
        { id: "five_hour", utilization: 0.98, resets_at: PAST },
        { id: "seven_day", utilization: 0.14, resets_at: Number.MAX_SAFE_INTEGER },
      ],
    }),
  );
  const { container } = render(<PlanLimitMeter agent="claude" api={api} nowMs={NOW} />);
  await flush();
  expect(windows(container)).toEqual([{ label: "Weekly", used: "14% used", reset: null }]);
  expect(limit(container)?.getAttribute("data-status")).toBeNull();
});

test("shows a monthly bar without a weekly reading", async () => {
  const api = fakeApi(async () =>
    reading({
      status: null,
      windows: [{ id: "monthly", utilization: 0.42, resets_at: null }],
    }),
  );
  const { container } = render(<PlanLimitMeter agent="codex" api={api} nowMs={NOW} />);
  await flush();
  expect(windows(container)).toEqual([{ label: "Monthly", used: "42% used", reset: null }]);
});
