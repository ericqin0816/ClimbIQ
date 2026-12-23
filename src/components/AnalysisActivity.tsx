import { useEffect, useRef, useState } from "react";
import { holdScreenForAnalysis } from "../lib/analysisWakeLock";
import WallReadout from "./WallReadout";

const STEPS = [
  { label: "Start signal", pattern: /start signal|start cue|start-light|lane lights|countdown|audio/i },
  { label: "Finish", pattern: /finish(?!ed)|timing indicators/i },
  { label: "First move", pattern: /first (visible )?movement/i },
  { label: "Wall", pattern: /camera|wall/i },
  { label: "Holds", pattern: /route hold|registering/i },
  { label: "Body movement", pattern: /following the climber|pose scan|center of mass…$/i },
  { label: "Hold 10", pattern: /hold 10/i },
];

/** Reads the analysis status line. Unknown text returns undefined and keeps the last known step. */
export function readAnalysisStep(status: string): { step: number; fraction: number } | undefined {
  for (let step = STEPS.length - 1; step >= 0; step--) {
    if (!STEPS[step].pattern.test(status)) continue;
    // "lane 1/1: 40/83 frames" counts frames, so the last pair is the progress.
    const counted = [...status.matchAll(/(\d+)\/(\d+)/g)].at(-1);
    return { step, fraction: counted && Number(counted[2]) > 0 ? Math.min(1, Number(counted[1]) / Number(counted[2])) : 0 };
  }
}

/** Analysis climbs the wall: one step at a time, bottom to top. */
export function AnalysisWall({ status, timingOnly }: { status: string; timingOnly: boolean }) {
  const reached = useRef({ step: 0, fraction: 0 });
  const steps = timingOnly ? STEPS.slice(0, 2) : STEPS;
  const now = readAnalysisStep(status);
  if (now && now.step < steps.length && now.step + now.fraction > reached.current.step + reached.current.fraction) reached.current = now;
  const { step, fraction } = reached.current;
  return <WallReadout stations={[]} canShow={false} onShow={() => {}} progress={(step + .5 + fraction * .5) / steps.length}>
    <ol className="wall-steps" aria-label={`Step ${step + 1} of ${steps.length}: ${steps[step].label}`}>
      {steps.map((item, index) => <li key={item.label} className={index < step ? "is-done" : index === step ? "is-now" : undefined}
        aria-current={index === step ? "step" : undefined}>
        {item.label}{index === step && fraction > 0 ? <span>{Math.round(fraction * 100)}%</span> : null}
      </li>)}
    </ol>
  </WallReadout>;
}

/** Holds the screen awake during analysis, and stays reachable once the board scrolls away. */
export default function AnalysisActivity({ active, status, onCancel }: { active: boolean; status: string; onCancel: () => void }) {
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [boardVisible, setBoardVisible] = useState(true);
  useEffect(() => {
    if (!active) return;
    const started = performance.now();
    setElapsedSeconds(0);
    const interval = window.setInterval(() => setElapsedSeconds(Math.floor((performance.now() - started) / 1000)), 1000);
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
    <div><strong>Reading your climb</strong> <span>{elapsed}</span>
      <small>{status}</small>
    </div>
    <button type="button" onClick={onCancel}>Cancel</button>
  </aside>;
}
