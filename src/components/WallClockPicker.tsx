import { useLayoutEffect, useRef } from "react";
import type { ClockCutout, SeenClock } from "../lib/wallClock/analyzeWallClock";
import TimerDigits from "./TimerDigits";
import "./WallClockPicker.css";

/** The clock itself, cut from the video, so a misread digit is easy to spot. */
function Cutout({ width, height, rgba }: ClockCutout) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => { canvas.current?.getContext("2d")?.putImageData(new ImageData(rgba, width, height), 0, 0); }, [width, height, rgba]);
  return <canvas ref={canvas} width={width} height={height} aria-hidden="true" />;
}

/** Times read from clocks on the wall. One tap makes one of them the climb time. */
export default function WallClockPicker({ clocks, onChoose, onNone }: { clocks: SeenClock[]; onChoose: (clock: SeenClock) => void; onNone: () => void }) {
  return <div className="lane-picker wall-clock-picker" role="group" aria-labelledby="wall-clock-title">
    <h2 id="wall-clock-title">{clocks.length > 1 ? "Which time on the wall clock is yours?" : "Is this your time on the wall clock?"}</h2>
    <div>
      {clocks.map(clock => <button key={clock.seconds} type="button" onClick={() => onChoose(clock)} aria-label={`Use ${clock.seconds.toFixed(clock.decimals)} seconds`}>
        <Cutout {...clock.cutout} />
        <TimerDigits value={clock.seconds.toFixed(clock.decimals)} />
        <span aria-hidden="true">Use this time</span>
      </button>)}
    </div>
    <p>Check it against the picture. <button type="button" className="quiet" onClick={onNone}>{["That is not mine", "Neither is mine"][clocks.length - 1] ?? "None of these is mine"}</button></p>
  </div>;
}
