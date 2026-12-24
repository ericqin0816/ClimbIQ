import type { StartSignalDetectionResult } from "../../types";
import type { ClimbEstimate } from "./types";

/** Express an estimated start in the shape the review and export code already uses. Null when it was declined. */
export function climbStartDetection({ start, reason }: ClimbEstimate, frames: number): StartSignalDetectionResult | null {
  if (!start) return null;
  const rawTime = Math.round(start.time * 1000) / 1000, note = `${reason} It is an estimate, good to about ${start.plusOrMinus} s either way.`;
  return {
    detected: true, rawTime, confidence: start.confidence, reason: note, threshold: 0, candidates: [],
    debug: {
      zoneExists: false, detectionMethod: "Fused start sound and launch", framesSampled: frames, maxColorDistance: 0, threshold: 0,
      detectedCrossings: [], samples: [], selectedCandidateTime: rawTime, selectedCandidateReason: note, detectedRawTime: rawTime,
    },
  };
}
