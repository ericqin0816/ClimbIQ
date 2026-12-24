import { describe, expect, it } from "vitest";
import { holdOnWall, measuredFromHolds } from "./holdPositions";
import { buildWallCalibration } from "./wallCalibration";

const manual = buildWallCalibration([{ x: 0, y: 1 }, { x: 1, y: 1 }, { x: 1, y: 0 }, { x: 0, y: 0 }], 0, true);
const holdFit = { matchedHolds: 17, neighbourHolds: 12, medianResidualMeters: 0.03 };

describe("hold positions in a calibration's metres", () => {
  it("uses published positions only where the wall was measured from its holds", () => {
    const measured = { ...manual, source: "automatic-approximate" as const, holdFit };
    expect(holdOnWall(10, measured)).toEqual({ xMeters: 1, yMeters: 7.8125 });
    expect(holdOnWall(20, measured).yMeters).toBeCloseTo(13.3125, 6);
    expect(holdOnWall(10, manual).yMeters).toBeCloseTo(8.334, 3);
    expect(holdOnWall(10, undefined)).toEqual(holdOnWall(10, manual));
  });

  it("ignores the mark on hand-set corners and malformed imports", () => {
    expect(measuredFromHolds({ ...manual, holdFit })).toBe(false);
    expect(measuredFromHolds({ ...manual, source: "automatic-approximate", holdFit: {} as typeof holdFit })).toBe(false);
  });
});
