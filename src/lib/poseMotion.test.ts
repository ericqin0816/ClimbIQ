import { describe, expect, it } from "vitest";
import {
  backgroundSampleTimes,
  climberExtentPixels,
  ClimberMotionTracker,
  locateClimber,
  medianBackground,
  movingLaneFraction,
  type MotionImage,
} from "./poseMotion";
import { buildWallCalibration, validateWallCalibration } from "./wallCalibration";

const WIDTH = 120, HEIGHT = 200, EXTENT = 30;
// Left half of the frame is the selected lane.
const calibration = buildWallCalibration([{ x: 0.05, y: 0.95 }, { x: 0.5, y: 0.95 }, { x: 0.5, y: 0.05 }, { x: 0.05, y: 0.05 }], 0, true);

function wall(bodies: Array<{ x: number; y: number; w?: number; h?: number }> = [], shift = 0): MotionImage {
  const data = new Uint8ClampedArray(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y += 1) for (let x = 0; x < WIDTH; x += 1) {
    const hold = (x + shift) % 12 < 5 && (y + shift) % 14 < 6;
    const body = bodies.some(({ x: cx, y: cy, w = 10, h = 24 }) => Math.abs(x - cx) <= w / 2 && Math.abs(y - cy) <= h / 2);
    // Zero width draws the belay rope: one pixel, already blended by scaling.
    const rope = bodies.some(({ x: cx, y: cy, w, h = 0 }) => w === 0 && x === cx && Math.abs(y - cy) <= h / 2);
    data.set(rope ? [165, 165, 120, 255] : body ? [30, 30, 30, 255] : hold ? [190, 60, 60, 255] : [120, 125, 120, 255], (y * WIDTH + x) * 4);
  }
  return { data, width: WIDTH, height: HEIGHT };
}
const px = (point: { x: number; y: number }) => ({ x: point.x * WIDTH, y: point.y * HEIGHT });

describe("motion-aimed climber location", () => {
  const background = medianBackground([40, 70, 100, 130, 160].map(y => wall([{ x: 35, y }])));

  it("recovers the empty wall from frames that each contain the climber", () => {
    expect(background.data).toEqual(wall().data);
  });

  it("finds the body rather than holds or the thin belay rope", () => {
    const frame = wall([{ x: 35, y: 90 }, { x: 45, y: 40, w: 0, h: 70 }]);
    const found = px(locateClimber(frame, background, calibration, { x: 30 / WIDTH, y: 98 / HEIGHT }, EXTENT, 0.62)!.center);
    expect(Math.abs(found.x - 35)).toBeLessThan(2);
    expect(Math.abs(found.y - 90)).toBeLessThan(2);
    expect(locateClimber(wall([{ x: 45, y: 60, w: 0, h: 110 }]), background, calibration, { x: 45 / WIDTH, y: 0.3 }, EXTENT, 0.62)).toBeUndefined();
  });

  it("reports nothing instead of a position when the climber is not there", () => {
    expect(locateClimber(wall(), background, calibration, { x: 0.3, y: 0.5 }, EXTENT, 0.62)).toBeUndefined();
  });

  it("does not switch to a climber alongside in the neighbouring lane", () => {
    const tracker = new ClimberMotionTracker(background, calibration, () => EXTENT, { x: 40 / WIDTH, y: 160 / HEIGHT });
    for (let step = 0; step <= 12; step += 1) {
      const y = 160 - step * 9;
      const found = px(tracker.observe(wall([{ x: 40, y }, { x: 78, y: y - 2 }]), step / 10)!.center);
      expect(Math.abs(found.x - 40)).toBeLessThan(2);
      expect(Math.abs(found.y - y)).toBeLessThan(2);
    }
    // The selected climber disappears; the neighbour must not inherit the track.
    expect(tracker.observe(wall([{ x: 78, y: 50 }]), 1.3)).toBeUndefined();
  });

  it("reacquires the climber after a short disappearance", () => {
    const tracker = new ClimberMotionTracker(background, calibration, () => EXTENT, { x: 35 / WIDTH, y: 150 / HEIGHT });
    for (let step = 0; step < 5; step += 1) tracker.observe(wall([{ x: 35, y: 150 - step * 5 }]), step / 10);
    expect(tracker.observe(wall(), 0.5)).toBeUndefined();
    expect(tracker.observe(wall(), 0.6)).toBeUndefined();
    expect(Math.abs(px(tracker.observe(wall([{ x: 35, y: 115 }]), 0.7)!.center).y - 115)).toBeLessThan(2);
  });

  it("does not follow somebody walking past the phone, and finds the climber above them", () => {
    const tracker = new ClimberMotionTracker(background, calibration, () => EXTENT, { x: 35 / WIDTH, y: 160 / HEIGHT });
    for (let step = 0; step < 5; step += 1) tracker.observe(wall([{ x: 35, y: 160 - step * 2 }]), step / 10);
    for (let step = 5; step < 12; step += 1) {
      const seen = tracker.observe(wall([{ x: 35, y: 160 - step * 2 }, { x: 25 + step * 2, y: 150, w: 45, h: 100 }]), step / 10);
      if (seen) expect(Math.abs(px(seen.center).y - (160 - step * 2))).toBeLessThan(12);
    }
    expect(Math.abs(px(tracker.observe(wall([{ x: 35, y: 136 }]), 1.2)!.center).y - 136)).toBeLessThan(2);
  });

  it("does not mistake an exposure change for movement", () => {
    const darker = (frame: MotionImage): MotionImage => ({ ...frame, data: frame.data.map((value, index) => index % 4 === 3 ? value : value * 0.75) });
    expect(movingLaneFraction(darker(wall([{ x: 35, y: 90 }])), background, calibration)).toBeLessThan(0.06);
    const tracker = new ClimberMotionTracker(background, calibration, () => EXTENT, { x: 35 / WIDTH, y: 150 / HEIGHT });
    tracker.observe(wall([{ x: 35, y: 150 }]), 0);
    expect(Math.abs(px(tracker.observe(darker(wall([{ x: 35, y: 146 }])), 0.1)!.center).y - 146)).toBeLessThan(2);
    expect(tracker.observe(darker(wall()), 0.2)).toBeUndefined();
  });

  it("separates one moving climber from a camera that shifted", () => {
    expect(movingLaneFraction(wall([{ x: 35, y: 90 }]), background, calibration)).toBeLessThan(0.05);
    expect(movingLaneFraction(wall([], 5), background, calibration)).toBeGreaterThan(0.2);
  });

  it("scales the expected climber with wall perspective", () => {
    const perspective = buildWallCalibration([{ x: 0.1, y: 0.95 }, { x: 0.9, y: 0.95 }, { x: 0.65, y: 0.05 }, { x: 0.35, y: 0.05 }], 0, true);
    const matrix = validateWallCalibration(perspective).matrix!;
    const low = climberExtentPixels({ x: 0.5, y: 0.85 }, matrix, 1080, 1920)!, high = climberExtentPixels({ x: 0.5, y: 0.15 }, matrix, 1080, 1920)!;
    expect(high).toBeLessThan(low * 0.7);
    expect(high).toBeGreaterThan(40);
  });

  it("samples a wide enough background for short ranges without leaving the video", () => {
    const wide = backgroundSampleTimes(10, 11, 30);
    expect(wide[wide.length - 1] - wide[0]).toBeGreaterThan(7);
    for (const times of [backgroundSampleTimes(0.2, 1, 30), backgroundSampleTimes(28.5, 29.9, 30), backgroundSampleTimes(0, 2, 2)]) {
      expect(times).toHaveLength(15);
      expect(Math.min(...times)).toBeGreaterThanOrEqual(0);
      expect(times.every((time, index) => time < 30 && (!index || time > times[index - 1]))).toBe(true);
    }
  });
});
