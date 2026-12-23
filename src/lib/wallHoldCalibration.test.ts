import { describe, expect, it } from "vitest";
import type { NormalizedPoint } from "../types";
import { SPEED_ROUTE_BOLTS } from "./speedRouteBoltGrid";
import { buildWallCalibration, inferAutomaticWallCalibration, projectImagePointToWall, validateWallCalibration, WALL_CORNER_TEMPLATE } from "./wallCalibration";
import { fitWallToHolds } from "./wallHoldCalibration";
import { projectWallPointToImage } from "./standardSpeedRoute";

const WIDTH = 480, HEIGHT = 854;
// The right lane of an oblique view whose foot is just below the picture.
const RIGHT_LANE: NormalizedPoint[] = [{ x: 0.34, y: 1.04 }, { x: 0.9, y: 1.03 }, { x: 0.66, y: 0.1 }, { x: 0.39, y: 0.11 }];

function wallImage(holds: (id: number, lane: number) => boolean = () => true, corners = RIGHT_LANE, extra: Array<[number, number]> = []) {
  const data = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  for (let index = 0; index < data.length; index += 4) data.set([118, 122, 118, 255], index);
  const calibration = buildWallCalibration(corners, 0, true);
  const inverse = (x: number, y: number) => projectWallPointToImage({ xMeters: x, yMeters: y }, { ...calibration, source: "automatic-approximate" });
  const paint = (centre: NormalizedPoint, half: number) => {
    const cx = centre.x * WIDTH, cy = centre.y * HEIGHT;
    for (let y = Math.max(0, Math.round(cy - half)); y <= Math.min(HEIGHT - 1, Math.round(cy + half)); y += 1) {
      for (let x = Math.max(0, Math.round(cx - half)); x <= Math.min(WIDTH - 1, Math.round(cx + half)); x += 1) data.set([190, 50, 70, 255], (y * WIDTH + x) * 4);
    }
  };
  for (const lane of [0, -1]) for (const bolt of SPEED_ROUTE_BOLTS) {
    if (!holds(bolt.id, lane)) continue;
    const x = bolt.wall.xMeters + lane * 3, y = bolt.wall.yMeters;
    paint(inverse(x, y), Math.abs(inverse(x + 0.12, y).x - inverse(x - 0.12, y).x) * WIDTH / 2);
  }
  for (const [x, y] of extra) paint({ x, y }, 5);
  return { image: { data, width: WIDTH, height: HEIGHT } };
}
const zone = (x: number, y: number) => ({ id: "startBody" as const, label: "Athlete", x1: x - 0.1, x2: x + 0.1, y1: y - 0.1, y2: y + 0.1 });

describe("wall measured from its holds", () => {
  it("recovers an oblique lane whose foot is out of view", () => {
    const { image } = wallImage();
    const result = inferAutomaticWallCalibration({ imageData: image, frameRawTime: 3, identityZone: zone(0.74, 0.8) });
    expect(result.confidence).toBe("High");
    expect(result.diagnostics?.selectedLane).toBe("right");
    expect(result.diagnostics?.holdFit?.matchedHolds).toBeGreaterThanOrEqual(16);
    // Saved with the session, so a reopened climb knows how its wall was measured.
    expect(JSON.parse(JSON.stringify(result.calibration)).holdFit).toEqual(result.diagnostics?.holdFit);
    result.calibration!.corners.forEach((corner, index) => {
      expect(Math.abs(corner.image.x - RIGHT_LANE[index].x)).toBeLessThan(0.012);
      expect(Math.abs(corner.image.y - RIGHT_LANE[index].y)).toBeLessThan(0.012);
    });
    expect(validateWallCalibration(result.calibration).valid).toBe(true);
  });

  it("takes the selected climber's lane, not the neighbouring identical one", () => {
    const { image } = wallImage();
    const right = inferAutomaticWallCalibration({ imageData: image, frameRawTime: 3, identityZone: zone(0.74, 0.8) });
    const left = inferAutomaticWallCalibration({ imageData: image, frameRawTime: 3, identityZone: zone(0.2, 0.8) });
    expect(left.diagnostics?.selectedLane).toBe("left");
    const seam = (corners: NonNullable<typeof left.calibration>["corners"], id: string) => corners.find(corner => corner.id === id)!.image.x;
    expect(seam(left.calibration!.corners, "topRight")).toBeCloseTo(seam(right.calibration!.corners, "topLeft"), 2);
  });

  it("still measures the wall when a hand covers the top and clutter is red", () => {
    const { image } = wallImage(id => id <= 15, RIGHT_LANE, [[0.95, 0.6], [0.97, 0.7], [0.93, 0.5], [0.96, 0.8], [0.05, 0.9]]);
    const fit = fitWallToHolds(image, { x: 0.74, y: 0.8 });
    if ("refused" in fit) throw new Error(fit.refused);
    const top = projectImagePointToWall({ x: 3, y: 15 }, fit.wallToImage);
    expect(Math.hypot(top.xMeters - 0.66, top.yMeters - 0.1)).toBeLessThan(0.02);
  });

  it("refuses rather than guesses from too few or unrelated red shapes", () => {
    expect(fitWallToHolds(wallImage((id, lane) => lane === 0 && id % 3 === 0).image, { x: 0.74, y: 0.8 })).toHaveProperty("refused");
    // Deterministic scatter with no route in it.
    let state = 7;
    const random = () => (state = (state * 16807) % 2147483647) / 2147483647;
    const scatter = Array.from({ length: 60 }, () => [random(), random()] as [number, number]);
    expect(fitWallToHolds(wallImage(() => false, RIGHT_LANE, scatter).image, { x: 0.74, y: 0.8 })).toHaveProperty("refused");
  });

  it("refuses when the climber's own lane is hidden", () => {
    expect(fitWallToHolds(wallImage((id, lane) => lane === -1 || id > 18).image, { x: 0.74, y: 0.8 })).toHaveProperty("refused");
  });

  it("lets only a measured wall reach past the picture edge", () => {
    const calibration = buildWallCalibration(RIGHT_LANE, 0, true);
    expect(WALL_CORNER_TEMPLATE).toHaveLength(4);
    expect(validateWallCalibration(calibration).valid).toBe(false);
    expect(validateWallCalibration({ ...calibration, source: "automatic-approximate" }).valid).toBe(true);
  });
});
