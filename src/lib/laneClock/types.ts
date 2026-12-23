/**
 * Lane clock: timing read from a speed wall's own lane light.
 *
 * The floor light on each lane has one state while armed, another while the
 * climb is running, and returns when the finish pad is hit. The engine reads
 * every decoded frame into a small colour grid, then fits that whole interval
 * per lane instead of hunting for separate start and finish flashes.
 */

/** Every decoded source frame, area-averaged to a small upright RGB grid. */
export interface FrameGrid {
  /** Grid size in cells, after applying the recording's rotation. */
  columns: number;
  rows: number;
  /** Source presentation time of each frame, in seconds, strictly increasing.
   *  On the same clock as HTMLVideoElement.currentTime for this recording. */
  times: Float64Array;
  /** frames * rows * columns * 3 bytes, row-major, top-left origin, sRGB. */
  rgb: Uint8Array;
  /** Which decoder produced the grid. "seek" is the HTMLVideoElement fallback. */
  source: "webcodecs" | "seek";
}

/** Normalized (0-1) rectangle in the upright frame. */
export interface LaneRegion { x: number; y: number; width: number; height: number }

export type LaneClockConfidence = "High" | "Medium" | "Low";

/** One observed transition, bracketed by the frames that show it. */
export interface LaneTransition {
  /** First frame showing the new state, in source seconds. */
  time: number;
  /** Last frame before it still showing the old state. */
  previousTime: number;
}

export interface LaneClock {
  /** Stable for the same recording and lane, e.g. "lane:0.41:0.82". */
  id: string;
  region: LaneRegion;
  start: LaneTransition;
  finish: LaneTransition;
  /** finish.time - start.time, in seconds. */
  total: number;
  confidence: LaneClockConfidence;
  /** 0-1 measured quality of the interval fit, never an accuracy percentage. */
  fit: number;
  /** Plain-language facts a user can check in the video. */
  evidence: string[];
  /** Anything that made the fit less certain; empty when nothing did. */
  concerns: string[];
}

export interface LaneClockResult {
  /** Best first. Empty when the recording shows no usable lane light. */
  clocks: LaneClock[];
  /** Lanes whose light started but never showed a finish that can be trusted. */
  unfinished?: { id: string; region: LaneRegion; start: LaneTransition }[];
  /** Why there are no clocks, or why the best one is not High. */
  reason: string | null;
}

export interface LaneClockOptions {
  /** Restrict to climbs starting inside this window, in source seconds. */
  startWindow?: { start: number; end: number };
  /** Prefer the lane at this climber region when several lanes ran. */
  climber?: LaneRegion;
  minimumTotal?: number;
  maximumTotal?: number;
}
