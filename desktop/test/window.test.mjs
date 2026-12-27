import assert from "node:assert/strict";
import { test } from "node:test";
import { setImmediate as settled } from "node:timers/promises";

import "./electron-stub-fixture.mjs";

const { createWindow } = await import("../window.mjs");

const ORIGIN = "http://127.0.0.1:8765";

function open({ reload = true, quitting = false, gone = false } = {}) {
  const asked = [];
  const win = createWindow(ORIGIN, {
    origin: ORIGIN,
    devTools: false,
    spellcheck: false,
    confirmReload: async (target) => {
      asked.push(target);
      return reload;
    },
    isQuitting: () => quitting,
  });
  win.destroyed = gone;
  const die = async (reason) => {
    win.webContents.emit("render-process-gone", {}, { reason });
    await settled();
  };
  return { win, asked, die };
}

test("a window whose page process died reloads on the owner's word, each time", async () => {
  const { win, asked, die } = open();
  await die("crashed");
  await die("oom");
  assert.deepEqual(asked, [win, win]);
  assert.equal(win.webContents.reloads, 2);
  assert.equal(win.closes, 0);
});

test("Close closes a window whose page process died", async () => {
  const { win, die } = open({ reload: false });
  await die("crashed");
  assert.equal(win.closes, 1);
  assert.equal(win.webContents.reloads, 0);
});

test("nothing is asked for a clean exit, while quitting or for a window that is gone", async () => {
  for (const [options, reason] of [
    [{}, "clean-exit"],
    [{ quitting: true }, "killed"],
    [{ gone: true }, "crashed"],
  ]) {
    const { asked, die } = open(options);
    await die(reason);
    assert.deepEqual(asked, []);
  }
});
