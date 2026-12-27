import assert from "node:assert/strict";
import { test } from "node:test";

import "./electron-stub-fixture.mjs";
import { magpieView } from "./magpie-view-fixture.mjs";

const { BrowserWindow } = await import("electron");
const { createMagpiePanel } = await import("../magpie.mjs");

const URL_ = `http://127.0.0.1:3430/?k=${"a".repeat(64)}`;
const FAILED = "Magpie could not load.";

function open() {
  const view = magpieView();
  const win = new BrowserWindow();
  const panel = createMagpiePanel(win, URL_, { view });
  const dashboard = win.views.find((one) => one.webContents === panel.contents);
  const header = () => decodeURIComponent(panel.header.loaded.at(-1));
  const recolour = () => {
    const next = structuredClone(view);
    next.appearance.theme = view.appearance.theme === "light" ? "dark" : "light";
    panel.update(next);
  };
  return { panel, header, recolour, dashboard };
}

test("the header keeps its failure words over the error page until a new load starts", () => {
  const { panel, header, recolour } = open();
  panel.contents.emit("did-fail-load", {}, -102, "refused", URL_, true);
  panel.contents.emit("dom-ready");
  assert.ok(header().includes(FAILED));
  recolour();
  assert.ok(header().includes(FAILED));

  panel.contents.emit("did-start-navigation", {}, URL_, false, true);
  panel.contents.emit("dom-ready");
  assert.ok(!header().includes(FAILED));
});

test("a colour change keeps the failure words after the dashboard's page process died", () => {
  const { panel, header, recolour } = open();
  panel.contents.emit("dom-ready");
  panel.contents.emit("render-process-gone", {}, { reason: "crashed" });
  assert.ok(header().includes(FAILED));
  recolour();
  assert.ok(header().includes(FAILED));
});

for (const refusal of ["will-frame-navigate", "will-redirect"]) {
  test(`a page that stays after a refused ${refusal} is shown again`, async () => {
    const { panel, dashboard } = open();
    const settled = () => new Promise((resolve) => setImmediate(resolve));
    panel.contents.emit("dom-ready");
    await settled();
    assert.equal(dashboard.visible, true);

    const target = "cherrystudio://import";
    let prevented = false;
    panel.contents.emit("did-start-navigation", {}, target, false, true);
    assert.equal(dashboard.visible, false);
    panel.contents.emit(refusal, {
      url: target,
      isMainFrame: true,
      preventDefault: () => {
        prevented = true;
      },
    });
    await settled();
    assert.equal(prevented, true);
    assert.equal(dashboard.visible, true);
  });
}
