import { useEffect, useRef } from "react";
import { useActivityPresentation } from "../ActivityOrb/useActivityPresentation";
import type { LaunchPlayback } from "./motion/renderer";

// Fetch in parallel with the app, but mount the canvas only after it applies settings.
const renderer = import("./motion/renderer").catch(() => null);

/** Decorative only. The app can finish before the animation code even arrives. */
export function LaunchMotion({ slow }: { slow: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const playback = useRef<LaunchPlayback>({ frame: 0, portrait: null });
  const { visible, motion } = useActivityPresentation(canvas);

  useEffect(() => {
    const node = canvas.current;
    if (!node || !visible) return;
    const controller = new AbortController();
    const { signal } = controller;
    void renderer
      .then((art) => art?.startLaunchMotion(node, playback.current, slow || !motion, signal))
      .catch(() => {
        // A blocked chunk or missing artwork must leave the text and recovery controls intact.
        if (!signal.aborted) node.removeAttribute("data-motion");
      });
    return () => controller.abort();
  }, [visible, motion, slow]);

  return <canvas ref={canvas} className="launch-art" inert />;
}
