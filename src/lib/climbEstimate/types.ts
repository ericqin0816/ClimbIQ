/**
 * Climb estimate: the start of a climb on a wall without a lane light, from the
 * start beeps or horn, checked against the climber leaving the ground.
 *
 * It gives no finish. The body stopping at the top was tried: with a moving
 * camera it was one to three seconds late, and a fall looked like a finish.
 */

export interface EstimatedStart {
  /** Source seconds, on the same clock as HTMLVideoElement.currentTime. */
  time: number;
  /** The true start should be within this many seconds either way. */
  plusOrMinus: number;
  /** Sound alone never earns High. */
  confidence: "Medium";
  cue: "beeps" | "horn";
  /** Where the climber left the ground, in fractions of the picture. Missing when more than one did. */
  climber?: { x1: number; x2: number; y1: number; y2: number };
}

export interface ClimbEstimate {
  /** Null whenever anything about the start is in doubt. */
  start: EstimatedStart | null;
  /** Plain words: what was used, or why nothing is offered. */
  reason: string;
}

/** Mono samples whose first one plays at video time 0. */
export interface ClimbSound { samples: Float32Array; sampleRate: number }

export interface ClimbEstimateOptions {
  /** Restrict to climbs starting inside this window, in source seconds. */
  startWindow?: { start: number; end: number };
}

/** A wide picture shows the climber smaller, so it is read in finer cells. */
export const gridColumns = (portrait: boolean) => portrait ? 96 : 160;
