// Sandboxed preloads use CommonJS. Only the VIKI window loads this script.
const { contextBridge, webUtils } = require("electron");

if (location.origin === "http://127.0.0.1:8765") {
  contextBridge.exposeInMainWorld("vikiFilePath", (file) => webUtils.getPathForFile(file));
}
