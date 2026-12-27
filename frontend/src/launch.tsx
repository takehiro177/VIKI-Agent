import "./styles/base.css";
import { createRoot } from "react-dom/client";
import { LaunchMotion } from "./components/Loading/LaunchMotion";
import { SHOW_DELAY_MS } from "./components/Loading/Loading";

const launch = document.getElementById("launch");
const root = document.getElementById("root");
if (!launch || !root) throw new Error("Missing launch or app container");

// A failed download can still give the link a stylesheet object in Chromium. Check that
// the cover actually took effect before mounting the shell underneath it.
const styled = getComputedStyle(launch).position === "fixed";
const screen = createRoot(launch);
let message = "Opening VIKI Agent…";
let pendingLabel: number | undefined;
let mounted = false;
let appearanceReady = false;
let offerAction = false;
let failed = false;

// Inert blocks the app's controls, but not its global shortcuts. Keep native Tab and Enter.
const stopShortcuts = (event: KeyboardEvent) => event.stopImmediatePropagation();
window.addEventListener("keydown", stopShortcuts, true);

const release = () => {
  if (failed || !launch.isConnected) return;
  clearTimeout(slow);
  clearTimeout(pendingLabel);
  modal.disconnect();
  window.removeEventListener("keydown", stopShortcuts, true);
  launch.remove();
  root.removeAttribute("inert");
  // Mount-time focus cannot reach a heading or dialog while its parent is inert.
  const target =
    document.querySelector<HTMLElement>('[aria-modal="true"]') ??
    root.querySelector<HTMLElement>("#onboarding-title, .recovery-view h1");
  target?.focus({ preventScroll: true });
  // The app may have signalled readiness from inside its own React commit.
  queueMicrotask(() => screen.unmount());
};

// useModalFocus inerts the launch screen when a dialog needs the user's attention.
const modal = new MutationObserver(() => {
  if (launch.inert) release();
});
modal.observe(launch, { attributes: true, attributeFilter: ["inert"] });

const render = () => {
  screen.render(
    <>
      {!failed && appearanceReady && <LaunchMotion slow={offerAction} />}
      <div className="launch-stack">
        {!offerAction && (
          <div className="launch-label" aria-hidden="true">
            Loading
            <span className="launch-dots">
              <i />
              <i />
              <i />
            </span>
          </div>
        )}
        <div role="status" className={offerAction ? undefined : "sr-only"}>
          {message}
        </div>
        {offerAction && (
          <div className="launch-action">
            {mounted && <p>Loading will continue while you use the app.</p>}
            <button
              type="button"
              className="btn alt"
              onClick={mounted ? release : () => location.reload()}
            >
              {mounted ? "Show app" : "Reload window"}
            </button>
          </div>
        )}
      </div>
    </>,
  );
};

const slow = window.setTimeout(
  () => {
    offerAction = true;
    render();
  },
  Math.max(0, 10_000 - performance.now()),
);

const onLaunchAppearance = () => {
  if (failed || !launch.isConnected) return;
  appearanceReady = true;
  render();
};

const onLaunchChange = (status: string | null) => {
  if (failed || !launch.isConnected) return;
  if (status === null) return release();
  mounted = true;
  // Keep quick reads from flashing a list of labels or queuing live announcements.
  // Readiness and the slow-start action both bypass the label delay.
  clearTimeout(pendingLabel);
  if (offerAction) render();
  if (status === message) return;
  pendingLabel = window.setTimeout(() => {
    message = status;
    render();
  }, SHOW_DELAY_MS);
};

const fail = (error?: unknown) => {
  // The boot's `catch` and React's root both replace the browser's own report.
  if (error !== undefined) window.reportError(error);
  if (!launch.isConnected) return;
  clearTimeout(slow);
  clearTimeout(pendingLabel);
  modal.disconnect();
  launch.removeAttribute("inert");
  failed = true;
  mounted = false;
  message = "VIKI Agent couldn't open.";
  offerAction = true;
  render();
};

if (styled) {
  render();
  import("./main")
    .then(({ mountApp }) => mountApp(root, onLaunchChange, onLaunchAppearance, fail))
    .catch(fail);
} else {
  fail();
}
