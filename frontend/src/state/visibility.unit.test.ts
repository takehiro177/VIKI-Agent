import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { restoreDocumentVisibility, setDocumentHidden } from "../testing/visibility";
import {
  documentVisibility,
  type VisibilityProbe,
  visibleInterval,
  visibleTimeout,
} from "./visibility";

function fakeProbe(initiallyHidden = false) {
  let hidden = initiallyHidden;
  const listeners = new Set<() => void>();
  const probe: VisibilityProbe = {
    hidden: () => hidden,
    onChange(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return {
    probe,
    listeners,
    set(next: boolean) {
      hidden = next;
      for (const listener of [...listeners]) listener();
    },
  };
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  restoreDocumentVisibility();
});

test("visibleTimeout runs once after ms while visible", () => {
  const fake = fakeProbe();
  const cb = vi.fn();
  visibleTimeout(cb, 1000, { visibility: fake.probe });
  vi.advanceTimersByTime(999);
  expect(cb).toHaveBeenCalledTimes(0);
  vi.advanceTimersByTime(1);
  expect(cb).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(5000);
  expect(cb).toHaveBeenCalledTimes(1);
});

test("a visibleTimeout due while hidden waits, then runs once when the window shows", () => {
  const fake = fakeProbe(true);
  const cb = vi.fn();
  visibleTimeout(cb, 1000, { visibility: fake.probe });
  vi.advanceTimersByTime(1000);
  expect(cb).toHaveBeenCalledTimes(0);
  fake.set(true);
  expect(cb).toHaveBeenCalledTimes(0);
  fake.set(false);
  expect(cb).toHaveBeenCalledTimes(1);
  fake.set(false);
  expect(cb).toHaveBeenCalledTimes(1);
  expect(fake.listeners.size).toBe(0);
});

test("cancel before due or while waiting runs nothing and leaves no listener", () => {
  const early = fakeProbe();
  const earlyCb = vi.fn();
  const cancelEarly = visibleTimeout(earlyCb, 1000, { visibility: early.probe });
  cancelEarly();
  cancelEarly();
  vi.advanceTimersByTime(2000);
  expect(earlyCb).toHaveBeenCalledTimes(0);
  expect(early.listeners.size).toBe(0);

  const waiting = fakeProbe(true);
  const waitingCb = vi.fn();
  const cancelWaiting = visibleTimeout(waitingCb, 1000, { visibility: waiting.probe });
  vi.advanceTimersByTime(1000);
  expect(waiting.listeners.size).toBe(1);
  cancelWaiting();
  cancelWaiting();
  expect(waiting.listeners.size).toBe(0);
  waiting.set(false);
  expect(waitingCb).toHaveBeenCalledTimes(0);
});

test("visibleInterval ticks every ms while visible", () => {
  const fake = fakeProbe();
  const cb = vi.fn();
  visibleInterval(cb, 1000, { visibility: fake.probe });
  vi.advanceTimersByTime(3000);
  expect(cb).toHaveBeenCalledTimes(3);
});

test("visibleInterval skips hidden ticks and catches up once on show, only if a tick was skipped", () => {
  const fake = fakeProbe();
  const cb = vi.fn();
  visibleInterval(cb, 1000, { visibility: fake.probe });
  fake.set(true);
  vi.advanceTimersByTime(3000);
  expect(cb).toHaveBeenCalledTimes(0);
  fake.set(false);
  expect(cb).toHaveBeenCalledTimes(1);
  fake.set(false);
  expect(cb).toHaveBeenCalledTimes(1);
  // Hidden and shown again within one period: no tick was skipped, so no catch-up.
  fake.set(true);
  fake.set(false);
  expect(cb).toHaveBeenCalledTimes(1);
});

test("cancelling a visibleInterval stops ticks and its listener", () => {
  const fake = fakeProbe();
  const cb = vi.fn();
  const cancel = visibleInterval(cb, 1000, { visibility: fake.probe });
  vi.advanceTimersByTime(1000);
  expect(cb).toHaveBeenCalledTimes(1);
  expect(fake.listeners.size).toBe(1);
  cancel();
  cancel();
  expect(fake.listeners.size).toBe(0);
  vi.advanceTimersByTime(5000);
  expect(cb).toHaveBeenCalledTimes(1);
});

test("documentVisibility reads document.hidden and hears visibilitychange", () => {
  const seen: boolean[] = [];
  const off = documentVisibility.onChange(() => seen.push(documentVisibility.hidden()));
  setDocumentHidden(true);
  expect(documentVisibility.hidden()).toBe(true);
  setDocumentHidden(false);
  expect(documentVisibility.hidden()).toBe(false);
  expect(seen).toEqual([true, false]);
  off();
  setDocumentHidden(true);
  expect(seen).toEqual([true, false]);
});
