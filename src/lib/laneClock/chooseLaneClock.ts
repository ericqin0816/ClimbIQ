import type { StartSignalDetectionResult } from "../../types";
import type { LaneClock, LaneClockResult, LaneRegion } from "./types";

/** A light further from the climber than this belongs to someone else. */
const CLIMBER_REACH = 0.2;
/** An official total further away than this means one of the two is about another run. */
const OFFICIAL_TOTAL_TOLERANCE = 0.45;
/** A correction further from the light than this is about another climb, or the light is wrong. */
const OWN_TIME_TOLERANCE = 2;

export interface LaneChoice {
  /** True for repeat climbs on one lane; false when more than one lane is involved. */
  sameLane: boolean;
  reason: string;
  /** Left to right for a race, otherwise in the order they happened. */
  clocks: LaneClock[];
}
export type LaneClockDecision =
  | { kind: "accept"; clock: LaneClock }
  | ({ kind: "choose" } & LaneChoice)
  /** The light is clear, but disagrees with the official total the user entered. */
  | { kind: "disagrees"; reason: string }
  | { kind: "none"; reason: string };

/** Shown beside times the user set, which are kept. */
export const OWN_TIMES_DISAGREE = "The lane light doesn't match the times you set. Yours were kept.";

const middle = (region: LaneRegion) => region.x + region.width / 2;
const seconds = (value: number) => `${value.toFixed(2)} s`;
const sameLane = (a: LaneRegion, b: LaneRegion) => Math.abs(middle(a) - middle(b)) < (a.width + b.width) / 2;

/** Decide what the fitted clocks allow the app to accept without asking. */
export function chooseLaneClock(result: LaneClockResult,
  options: { climber?: LaneRegion; officialTotalSeconds?: number; ownStart?: number; ownFinish?: number } = {}): LaneClockDecision {
  const usable = result.clocks.filter(clock => clock.confidence !== "Low");
  if (!usable.length) return { kind: "none", reason: result.reason ?? "The lane light was not clear enough to time." };

  let candidates = usable;
  const { climber } = options;
  if (climber) {
    // The climber's own lamp is the nearest one, even if it never showed a finish.
    // Never hand them a neighbour's time just because it is the only one found.
    const reach = (region: LaneRegion) => Math.abs(middle(region) - middle(climber));
    const own = [...usable, ...(result.unfinished ?? [])].sort((a, b) => reach(a.region) - reach(b.region))[0].region;
    candidates = reach(own) <= CLIMBER_REACH ? usable.filter(clock => sameLane(clock.region, own)) : [];
    if (!candidates.length) return { kind: "none", reason: "Only another climber's lane light could be timed." };
  }

  // Times the user set themselves say which climb this is.
  const near = (own: number | undefined, time: number) => own === undefined || Math.abs(own - time) <= OWN_TIME_TOLERANCE;
  candidates = candidates.filter(clock => near(options.ownStart, clock.start.time) && near(options.ownFinish, clock.finish.time));
  if (!candidates.length) return { kind: "none", reason: OWN_TIMES_DISAGREE };

  const official = options.officialTotalSeconds;
  if (official !== undefined && Number.isFinite(official) && official > 0) {
    const matching = candidates.filter(clock => Math.abs(clock.total - official) <= OFFICIAL_TOTAL_TOLERANCE);
    if (!matching.length) {
      return { kind: "disagrees", reason: `The lane light gives ${candidates.map(clock => seconds(clock.total)).join(" or ")}, but you entered an official time of ${seconds(official)}. Correct or clear it, then run again.` };
    }
    candidates = matching;
  }
  if (candidates.length === 1) return { kind: "accept", clock: candidates[0] };

  const oneLane = candidates.every(clock => sameLane(clock.region, candidates[0].region));
  const clocks = [...candidates].sort((a, b) => oneLane || Math.abs(a.start.time - b.start.time) > 1
    ? a.start.time - b.start.time : middle(a.region) - middle(b.region));
  return { kind: "choose", sameLane: oneLane, clocks,
    reason: oneLane ? `This video has ${clocks.length} climbs. Which one do you want?` : clocks.length === 2
      ? "Two climbers finished in this video. Which one is you?" : `This video has ${clocks.length} finished climbs. Which one do you want?` };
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
