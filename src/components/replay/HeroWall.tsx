import { useMemo, useRef } from "react";
import { buildDemoClimb } from "../../lib/demoClimb";
import { reducedMotion, useWallCanvas } from "./useWallCanvas";
import { drawWall, type Camera } from "./wallScene";
import "./replay.css";

/** A drawn climber running the lane behind the opening screen. Decoration only. */
export default function HeroWall() {
  const track = useMemo(buildDemoClimb, []);
  const still = useMemo(reducedMotion, []);
  const clock = useRef(still ? 2.6 : -.6);
  const canvas = useWallCanvas((ctx, width, height, elapsed) => {
    if (!still) { clock.current += elapsed; if (clock.current > track.duration + 1.8) clock.current = -.9; }
    const time = Math.max(0, clock.current), narrow = width < 721;
    const y = track.at(Math.min(time, track.duration)).center?.[1] ?? 1.6;
    // From the mats, tilting up as the climber goes.
    const camera: Camera = narrow
      ? { eye: [-.2, Math.max(.9, y - 3), 7.6], look: [1.5, y - 1.5, 0], fov: 54 }
      : { eye: [-1.5, Math.max(1.1, y * .72 - .3), 6.4], look: [1.4, y + .55, 0], fov: 50 };
    drawWall(ctx, { width, height, time, camera, runners: [{ track }], centerX: narrow ? .54 : .71, done: time >= track.duration, labels: false });
    return !still;
  });
  return <canvas ref={canvas} className="hero-wall" aria-hidden="true" />;
}
