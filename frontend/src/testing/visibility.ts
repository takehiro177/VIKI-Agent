/** Test helpers: drive `document.hidden` and fire `visibilitychange`, as a browser does. */

/** Make the document hidden or visible and dispatch `visibilitychange` on it. */
export function setDocumentHidden(hidden: boolean): void {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (hidden ? "hidden" : "visible"),
  });
  document.dispatchEvent(new Event("visibilitychange"));
}

/** Remove the overrides so jsdom's own prototype getters show through again. */
export function restoreDocumentVisibility(): void {
  Reflect.deleteProperty(document, "hidden");
  Reflect.deleteProperty(document, "visibilityState");
}
