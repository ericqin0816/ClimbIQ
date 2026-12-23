import type { StartSignalDetectionResult } from "../../types";
import type { LaneClock, LaneClockResult, LaneRegion } from "./types";

/** Lanes are 3 m wide, so a light this far from the climber belongs to someone else. */
const SAME_LANE_DISTANCE = 0.2;
/** An official total further away than this means one of the two is about another run. */
const OFFICIAL_TOTAL_TOLERANCE = 0.45;

export type LaneClockChoice =
  | { kind: "accept"; clock: LaneClock; otherClimbs: number }
  | { kind: "choose-climber"; clocks: LaneClock[]; sharedStart: LaneClock["start"] | null; reason: string }
  | { kind: "none"; reason: string };

const middle = (region: LaneRegion) => region.x + region.width / 2;
const seconds = (value: number) => `${value.toFixed(2)} s`;

/** Decide what the fitted clocks allow the app to accept without asking. */
export function chooseLaneClock(result: LaneClockResult,
  options: { climber?: LaneRegion; officialTotalSeconds?: number } = {}): LaneClockChoice {
  const usable = result.clocks.filter(clock => clock.confidence !== "Low");
  if (!usable.length) return { kind: "none", reason: result.reason ?? "The lane light was not clear enough to time." };

  const { climber } = options;
  // Never give the chosen climber another lane's time, even if it is the only one found.
  const candidates = climber ? usable.filter(clock => Math.abs(middle(clock.region) - middle(climber)) <= SAME_LANE_DISTANCE) : usable;
  if (!candidates.length) return { kind: "none", reason: "Only another climber's lane light could be timed." };

  const [best] = candidates;
  const racing = candidates.filter(clock => clock === best || (
    Math.abs(middle(clock.region) - middle(best.region)) > SAME_LANE_DISTANCE &&
    clock.start.time < best.finish.time && best.start.time < clock.finish.time));
  if (racing.length > 1) {
    const lanes = [...racing].sort((a, b) => middle(a.region) - middle(b.region));
    const together = lanes.every(clock => Math.abs(clock.start.time - best.start.time) <= 0.1);
    return { kind: "choose-climber", clocks: lanes, sharedStart: together ? best.start : null,
      reason: `Two climbers finished in this video: ${lanes.map((clock, index) => `${index === 0 ? "left" : index === lanes.length - 1 ? "right" : "middle"} ${seconds(clock.total)}`).join(", ")}.` };
  }

  const official = options.officialTotalSeconds;
  if (official !== undefined && Number.isFinite(official) && official > 0 && Math.abs(best.total - official) > OFFICIAL_TOTAL_TOLERANCE) {
    return { kind: "none", reason: `The lane light gives ${seconds(best.total)}, but you entered ${seconds(official)}.` };
  }
  return { kind: "accept", clock: best, otherClimbs: candidates.length - 1 };
}

/** A millisecond time that always shows this frame. Rounding down would seek to the one before it. */
export const frameTime = (time: number) => Math.ceil(time * 1000 - 1e-4) / 1000;

/** Express one edge of a clock in the shape the review and export code already uses. */
export function laneClockDetection(clock: LaneClock, edge: "start" | "finish", frames: number): StartSignalDetectionResult {
  const transition = clock[edge];
  const rawTime = frameTime(transition.time);
  const reason = [...clock.evidence, ...clock.concerns].join(" ");
  const { x, y, width, height } = clock.region;
  return {
    detected: true, rawTime, confidence: clock.confidence, reason, threshold: 0,
    observationIntervalSeconds: transition.time - transition.previousTime,
    candidates: [],
    debug: {
      zoneExists: true, detectionMethod: "Lane clock: whole-climb light interval", framesSampled: frames,
      normalizedZone: { id: edge === "start" ? "startLight" : "finishLight", label: "Lane light", x1: x, y1: y, x2: x + width, y2: y + height },
      maxColorDistance: 0, threshold: 0, detectedCrossings: [{ time: rawTime, colorDistance: 0 }], samples: [],
      selectedCandidateTime: rawTime, selectedCandidateReason: reason, detectedRawTime: rawTime,
    },
  };
}
