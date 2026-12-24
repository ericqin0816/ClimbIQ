import type { WallCalibration, WallPoint } from "../types";
import { SPEED_ROUTE_BOLTS } from "./speedRouteBoltGrid";
import { STANDARD_SPEED_HOLDS, type StandardSpeedHoldId } from "./standardSpeedRoute";

/** True when the wall was measured from its own holds, so the published hold
 * positions and this calibration share the same metres. */
export function measuredFromHolds(calibration: WallCalibration | undefined): boolean {
  return calibration?.source === "automatic-approximate" && Number.isFinite(calibration.holdFit?.matchedHolds);
}

/**
 * Where a hold sits in this calibration's metres. The digitized diagram is
 * squeezed sideways and stretched upwards (Hold 10 is 0.5 m too high, Hold 20
 * almost 1 m), which only suited walls whose corners were estimated from lamps
 * or marked by hand. A wall measured from its holds uses their real positions.
 */
export function holdOnWall(id: StandardSpeedHoldId, calibration: WallCalibration | undefined): Readonly<WallPoint> {
  return (measuredFromHolds(calibration) ? SPEED_ROUTE_BOLTS : STANDARD_SPEED_HOLDS)[id - 1].wall;
}
