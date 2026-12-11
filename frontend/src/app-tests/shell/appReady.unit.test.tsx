import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { App } from "../../App";
import { failingRest, fakeRest, fakeViki } from "../../accept/m3b/fakes";
import type { Rest } from "../../api";
import { resetRoots } from "../../state/sessionRoots";
import { fakeDurable } from "../../testDurable";
import {
  capabilitiesFixture,
  deferredShellApi,
  listingFixture,
  settingsFixture,
} from "../../testShell";

beforeEach(() => {
  delete document.documentElement.dataset.appReady;
  window.sessionStorage.clear();
  resetRoots();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.sessionStorage.clear();
  resetRoots();
  delete document.documentElement.dataset.appReady;
});

async function settled(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  });
}

const ready = () => document.documentElement.dataset.appReady;

function newest(deferred: ReturnType<typeof deferredShellApi>, method: string) {
  const call = deferred.pending.filter((item) => item.method === method).at(-1);
  if (!call) throw new Error(`no pending ${method} call`);
  return call;
}

test("with a shell, the app is ready once capabilities, settings, workspaces, sessions and the socket settle", async () => {
  const fake = fakeViki();
  const deferred = deferredShellApi();
  const { container } = render(
    <App {...fake} rest={fakeRest()} durable={fakeDurable()} shell={deferred} />,
  );
  act(() => fake.socket.open());
  await settled();
  expect(ready()).toBeUndefined();

  await act(async () => newest(deferred, "capabilities").resolve(capabilitiesFixture()));
  await settled();
  expect(container.querySelector(".recovery-view")).toBeNull();
  expect(ready()).toBeUndefined();

  await act(async () =>
    newest(deferred, "settings").resolve(settingsFixture({ "onboarding.completed": true })),
  );
  await settled();
  expect(ready()).toBeUndefined();
  await act(async () => newest(deferred, "workspaces").resolve(listingFixture()));
  await settled();
  expect(ready()).toBe("true");
});

test("without a shell, a failed sessions read counts as settled once the socket is open", async () => {
  const fake = fakeViki();
  render(<App {...fake} rest={failingRest(new Error("listing down"))} durable={fakeDurable()} />);
  await settled();
  expect(ready()).toBeUndefined();

  act(() => fake.socket.open());
  await settled();
  expect(ready()).toBe("true");
});

test("without a shell, a pending sessions listing holds the app back until it settles", async () => {
  const fake = fakeViki();
  const base = fakeRest();
  let finish: () => void = () => {};
  const rest: Rest = {
    ...base,
    sessions: (...args) =>
      new Promise((resolve) => {
        finish = () => resolve(base.sessions(...args));
      }),
  };
  render(<App {...fake} rest={rest} durable={fakeDurable()} />);
  act(() => fake.socket.open());
  await settled();
  expect(ready()).toBeUndefined();

  await act(async () => finish());
  await settled();
  expect(ready()).toBe("true");
});

test("in recovery, the app is ready without sessions or a socket", async () => {
  const fake = fakeViki();
  const deferred = deferredShellApi();
  const never = () => new Promise<never>(() => {});
  const rest: Rest = { sessions: never, search: never, rails: never };
  const { container } = render(
    <App {...fake} rest={rest} durable={fakeDurable()} shell={deferred} />,
  );
  await settled();
  expect(ready()).toBeUndefined();

  await act(async () =>
    newest(deferred, "capabilities").resolve(
      capabilitiesFixture({
        app: { mode: "recovery" },
        storage: { state: "unavailable", reason: "busy" },
      }),
    ),
  );
  await settled();
  expect(container.querySelector(".recovery-view")).not.toBeNull();
  expect(ready()).toBe("true");
});
