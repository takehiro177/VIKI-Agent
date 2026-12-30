import { afterEach } from "vitest";
import { HANG_GUARD_MS } from "./testing/hangGuard";

// Keep the existing docked-shell/no-preferences defaults; responsive and preference tests
// install their own media-query fakes. jsdom's own matchMedia answers for a fixed 1024 px
// window, which would put the app in its narrow layout.
if (typeof window !== "undefined") {
  // Loaded lazily inside the window check so the node-environment test files never load it.
  // This is the one @testing-library/dom copy that @testing-library/react reads.
  const { configure } = await import("@testing-library/dom");
  configure({ asyncUtilTimeout: HANG_GUARD_MS });
  window.matchMedia = (query: string): MediaQueryList => {
    const events = new EventTarget();
    return Object.assign(events, {
      matches: query.startsWith("(min-width:"),
      media: query,
      onchange: null,
      addListener(listener: (event: MediaQueryListEvent) => void) {
        events.addEventListener("change", listener as EventListener);
      },
      removeListener(listener: (event: MediaQueryListEvent) => void) {
        events.removeEventListener("change", listener as EventListener);
      },
    });
  };
  // The app treats pointer capture as optional. jsdom's version rejects the synthetic pointer
  // ids the tests send, so leave it absent.
  const element: Partial<Element> = Element.prototype;
  delete element.setPointerCapture;
  delete element.releasePointerCapture;
  delete element.hasPointerCapture;
  // jsdom cannot paint Canvas2D. Graphic unit tests supply a context; browser tests paint for real.
  HTMLCanvasElement.prototype.getContext = () => null;
  afterEach(async () => {
    // Vitest globals are off, so Testing Library never cleans up by itself. Without this, a test
    // that fails or times out before its own cleanup leaves its mount and storage to the next test.
    // React loads only when something is mounted, so tests that render nothing never import it.
    if (document.body.childElementCount > 0) {
      const { cleanup } = await import("@testing-library/react");
      cleanup();
    }
    sessionStorage.clear();
    localStorage.clear();
    // jsdom retains sheets when a containing element is removed. Clear only detached owners
    // after test cleanup; connected styles remain available to visibility and appearance checks.
    for (const sheet of [...document.styleSheets]) {
      const owner = sheet.ownerNode;
      if (owner instanceof HTMLStyleElement && !owner.isConnected) owner.textContent = "";
    }
  });
}
