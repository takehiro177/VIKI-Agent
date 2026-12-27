/** Stands in for `electron` under `node --test`: import this, then the module under test. */
import { registerHooks } from "node:module";

const STUB = `
import { EventEmitter } from "node:events";

class Contents extends EventEmitter {
  loaded = [];
  reloads = 0;
  loadURL(url) { this.loaded.push(url); return Promise.resolve(); }
  reload() { this.reloads += 1; }
  insertCSS() { return Promise.resolve("key"); }
  removeInsertedCSS() { return Promise.resolve(); }
  executeJavaScript() { return Promise.resolve(); }
  setWindowOpenHandler() {}
  setZoomFactor() {}
  getZoomFactor() { return 1; }
  focus() {}
  isFocused() { return false; }
  isDestroyed() { return false; }
  close() {}
}

export class BrowserWindow extends EventEmitter {
  webContents = new Contents();
  views = [];
  contentView = { addChildView: (view) => this.views.push(view), removeChildView() {} };
  closes = 0;
  destroyed = false;
  loadURL(url) { return this.webContents.loadURL(url); }
  getContentSize() { return [800, 600]; }
  isDestroyed() { return this.destroyed; }
  close() { this.closes += 1; }
}

export class WebContentsView {
  webContents = new Contents();
  visible = true;
  setBounds() {}
  setVisible(visible) { this.visible = visible; }
}

const nothing = () => {};
export const session = {
  fromPartition: () => ({
    on: nothing,
    webRequest: { onBeforeRequest: nothing, onBeforeSendHeaders: nothing },
    setPermissionRequestHandler: nothing,
    setPermissionCheckHandler: nothing,
    setDevicePermissionHandler: nothing,
    setSpellCheckerLanguages: nothing,
    setSpellCheckerEnabled: nothing,
    clearStorageData: () => Promise.resolve(),
    closeAllConnections: () => Promise.resolve(),
  }),
};
export const dialog = {};
export const Menu = {};
`;

registerHooks({
  resolve: (specifier, context, next) =>
    specifier === "electron"
      ? { url: `data:text/javascript,${encodeURIComponent(STUB)}`, shortCircuit: true }
      : next(specifier, context),
});
