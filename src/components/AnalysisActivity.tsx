import { useEffect, useRef, useState } from "react";
import { holdScreenForAnalysis } from "../lib/analysisWakeLock";
import WallReadout from "./WallReadout";

interface AnalysisStep { label: string; pattern: RegExp }

/** Walls with a lane light: the whole climb is timed from the light in one pass. */
const LANE_STEPS: AnalysisStep[] = [
  { label: "Lane lights", pattern: /every frame for the lane lights/i },
  { label: "Your climb", pattern: /matching the lane lights/i },
];
/** Walls without one: the start and finish are searched for separately. */
const CUE_STEPS: AnalysisStep[] = [
  { label: "Start signal", pattern: /start signal|start cue|start-light|lane lights|countdown|audio/i },
  { label: "Finish", pattern: /finish(?!ed)|timing indicators/i },
];
/** Runs after the time is in, on either path. `from` and `to` are the share of the wait. */
const TRACKING_STEPS = [
  { pattern: /first (visible )?movement/i, from: 0, to: .05 },
  { pattern: /camera|wall/i, from: .05, to: .08 },
  { pattern: /route hold|registering/i, from: .08, to: .15 },
  { pattern: /following the climber|pose scan|center of mass…$/i, from: .15, to: .9 },
  { pattern: /hold 10/i, from: .9, to: 1 },
];

// "lane 1/1: 40/83 frames" counts frames, so the last pair is the progress.
function countedFraction(status: string): number {
  const counted = [...status.matchAll(/(\d+)\/(\d+)/g)].at(-1);
  return counted && Number(counted[2]) > 0 ? Math.min(1, Number(counted[1]) / Number(counted[2])) : 0;
}

/** Reads the status line while the time is being found. Undefined keeps the last known step. */
export function readAnalysisStep(status: string): { path: "lane" | "cues"; step: number; fraction: number } | undefined {
  // "Finding the start signal…" opens both paths, so it says nothing about which one this is.
  if (/^finding the start signal/i.test(status)) return undefined;
  for (const [path, steps] of [["lane", LANE_STEPS], ["cues", CUE_STEPS]] as const) {
    for (let step = steps.length - 1; step >= 0; step--) {
      if (steps[step].pattern.test(status)) return { path, step, fraction: countedFraction(status) };
    }
  }
}

/** Reads the status line after the time is in: 0 to 1 through the body tracking. */
export function readTrackingProgress(status: string): number | undefined {
  const step = TRACKING_STEPS.filter(({ pattern }) => pattern.test(status)).at(-1);
  return step && step.from + (step.to - step.from) * countedFraction(status);
}

/** Finding the time climbs the wall, one step at a time, bottom to top. */
export function AnalysisWall({ status }: { status: string }) {
  const reached = useRef({ path: "lane" as "lane" | "cues", step: 0, fraction: 0 });
  const now = readAnalysisStep(status);
  // Falling back to the cue search starts a new climb. Otherwise progress never goes down.
  if (now && (now.path !== reached.current.path || now.step + now.fraction > reached.current.step + reached.current.fraction)) reached.current = now;
  const { path, step, fraction } = reached.current;
  const steps = path === "lane" ? LANE_STEPS : CUE_STEPS;
  // Reading the frames is nearly all of the wait on the lane path.
  const progress = path === "lane" ? (step === 0 ? .04 + fraction * .86 : .95) : (step + .1 + fraction * .9) / steps.length;
  return <WallReadout stations={[]} canShow={false} onShow={() => {}} progress={progress}>
    <ol className="wall-steps" aria-label={`Step ${step + 1} of ${steps.length}: ${steps[step].label}`}>
      {steps.map((item, index) => <li key={item.label} className={index < step ? "is-done" : index === step ? "is-now" : undefined}
        aria-current={index === step ? "step" : undefined}>
        {item.label}{index === step && fraction > 0 ? <span>{Math.round(fraction * 100)}%</span> : null}
      </li>)}
    </ol>
  </WallReadout>;
}

/** The quiet line under a time that is already in. */
export function TrackingProgress({ status }: { status: string }) {
  const reached = useRef(0);
  reached.current = Math.max(reached.current, readTrackingProgress(status) ?? 0);
  return <div className="tracking-progress" role="progressbar" aria-label="Body tracking" aria-valuemin={0} aria-valuemax={100}
    aria-valuenow={Math.round(reached.current * 100)}><span style={{ transform: `scaleX(${reached.current})` }} /></div>;
}

/** Holds the screen awake during analysis, and stays reachable once the board scrolls away. */
export default function AnalysisActivity({ active, time, status, onCancel }: {
  active: boolean; /** Set once this run has its time and only tracking is left. */ time?: string; status: string; onCancel: () => void;
}) {
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [boardVisible, setBoardVisible] = useState(true);
  useEffect(() => {
    if (!active) return;
    const started = performance.now();
    setElapsedSeconds(0);
    const interval = window.setInterval(() => setElapsedSeconds(Math.floor((performance.now() - started) / 1000)), 1000);
    // The time lands within a couple of seconds, so be looking at the clock when it does.
    document.querySelector(".board-clock")?.scrollIntoView({ block: "nearest" });
    const release = holdScreenForAnalysis(document, navigator.wakeLock);
    const board = document.querySelector(".quick-analysis-box");
    const observer = board && typeof IntersectionObserver === "function"
      ? new IntersectionObserver(entries => setBoardVisible(entries[entries.length - 1].isIntersecting)) : undefined;
    if (board) observer?.observe(board);
    return () => { window.clearInterval(interval); observer?.disconnect(); release(); };
  }, [active]);
  if (!active || boardVisible) return null;
  const elapsed = elapsedSeconds < 60 ? `${elapsedSeconds}s` : `${Math.floor(elapsedSeconds / 60)}m ${elapsedSeconds % 60}s`;
  return <aside className="analysis-tray" aria-label="Analysis in progress">
    <div><strong>{time === undefined ? "Reading your climb" : `${time} s`}</strong> <span>{time === undefined ? elapsed : `Tracking your body, ${elapsed}`}</span>
      <small>{status}</small>
      {time !== undefined && <TrackingProgress status={status} />}
    </div>
    <button type="button" onClick={onCancel}>Cancel</button>
  </aside>;
}
