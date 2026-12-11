/**
 * The fakes page (`fakes.html?scene=<id>`): the real `App` under React.StrictMode, over the fakes
 * the scene's builder (`build.tsx`) hands it, with the network closed. `open.ts` drives it.
 *
 * The page reports through `window.__scene`: `error` is the first thing that threw (a builder or
 * `after()` failure, an uncaught error, an unhandled rejection), `ready` turns true once the
 * builder's `after()` has finished, which is where the fake socket is opened. The app itself is
 * ready later, when `data-app-ready` appears: it waits for that socket (see `App.tsx`).
 *
 * StrictMode's simulated unmount disposes the shared-thread store for good (`botThreads` in
 * `App.tsx`, AF4), so a scene must not show a saved shared thread.
 */
// Seeds Math.random and crypto.randomUUID: it must be evaluated before any app module.
import "./seed";
import { StrictMode, useEffect } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
// Tokens and utility classes must land before any component CSS, as in `src/main.tsx`.
import "../../src/styles/base.css";
import { App } from "../../src/App";
import { BUILDERS } from "./build";
import { SCENES } from "./scenes";

declare global {
  interface Window {
    /** `mounts` counts the probe's mount effect: 2 under StrictMode in a development build. */
    __scene?: { ready: boolean; error: string | null; mounts: number };
  }
}

const scene = { ready: false, error: null as string | null, mounts: 0 };
window.__scene = scene;

/** Its mount effect runs twice under StrictMode, so `screens.test.ts` can see StrictMode is on. */
function StrictProbe(): null {
  useEffect(() => {
    scene.mounts += 1;
  }, []);
  return null;
}

function fail(error: unknown): void {
  scene.error ??= error instanceof Error ? (error.stack ?? error.message) : String(error);
}
window.addEventListener("error", (event) => {
  // A benign browser notice (xterm's fit loop), not a failure.
  if (String(event.message).startsWith("ResizeObserver loop")) return;
  fail(event.error ?? event.message);
});
window.addEventListener("unhandledrejection", (event) => fail(event.reason));

async function boot(): Promise<void> {
  const id = new URLSearchParams(window.location.search).get("scene");
  const meta = Object.values(SCENES).find((candidate) => candidate.id === id);
  if (!meta) throw new Error(`no scene "${id}" in scenes.ts`);
  const { props, after } = BUILDERS[meta.id](meta);
  const root = document.getElementById("root");
  if (!root) throw new Error("missing #root");
  // Committed (effects included) before `after()` runs, so the app is listening when it acts.
  flushSync(() =>
    createRoot(root).render(
      <StrictMode>
        <StrictProbe />
        <App {...props} />
      </StrictMode>,
    ),
  );
  await after?.();
}

boot()
  .catch(fail)
  .finally(() => {
    scene.ready = true;
  });
