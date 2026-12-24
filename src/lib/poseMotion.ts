import type { NormalizedPoint, NormalizedZone, WallCalibration } from "../types";
import type { HomographyMatrix } from "./wallCalibration";
import { projectImagePointToWall } from "./wallCalibration";

/**
 * Finds the climber from pixels alone. Calibrated analysis already requires a
 * fixed camera, so a temporal median of the clip is an empty wall and whatever
 * differs from it inside the selected lane is the climber. This never supplies
 * a centre of mass: it only aims the pose crop and vetoes poses that landed on
 * holds, haze or another person.
 */

/** Approximate reach of a climbing adult; crops and gates scale from it. */
export const CLIMBER_EXTENT_METERS = 1.75;
const FOREGROUND_THRESHOLD = 14;
/** One very bright shoe must not outweigh a low-contrast torso. */
const FOREGROUND_CEILING = 60;
/** Blob area needed before a region counts as a person, in extent² × contrast. */
const MINIMUM_MASS = 2;
/** Somebody walking past the phone is far larger than a climber on the wall. */
const MAXIMUM_MASS = 34;
/** How far up the wall a climber can get while hidden. */
const HIDDEN_CLIMB_SPEED = 2.6, TYPICAL_CLIMB_SPEED = 1.2;
const REACQUIRE_STEP_RATIO = 0.4;
/** Share of the climber's usual mass below which a blob is something else. */
const SAME_BODY_SHARE = 0.3, REACQUIRED_BODY_SHARE = 0.5;
/** Limbs cross the lane line legitimately; a second climber's torso does not. */
const LANE_MARGIN_RATIO = 0.15;

export interface MotionImage { data: Uint8ClampedArray; width: number; height: number }
export interface PixelRect { left: number; top: number; right: number; bottom: number }
export interface ClimberLocation {
  /** Normalized image position of the moving body's centroid. */
  center: NormalizedPoint;
  /** Contrast-weighted area relative to the expected climber size. */
  mass: number;
}

/** Per-channel temporal median. Even counts use the upper middle value. */
export function medianBackground(shots: readonly MotionImage[]): MotionImage {
  const steps = medianBackgroundSteps(shots);
  for (;;) {
    const step = steps.next();
    if (step.done) return step.value;
  }
}

/** The same median in slices, so the caller can let the page respond between them. */
export function* medianBackgroundSteps(shots: readonly MotionImage[], slices = 16): Generator<void, MotionImage> {
  const [first] = shots;
  if (!first || shots.some(shot => shot.width !== first.width || shot.height !== first.height)) {
    throw new Error("Background estimation needs equally sized frames.");
  }
  const count = shots.length, middle = count >> 1;
  const data = new Uint8ClampedArray(first.data.length);
  const values = new Uint8Array(count);
  const slice = Math.ceil(data.length / slices);
  for (let index = 0; index < data.length; index += 1) {
    if (index && index % slice === 0) yield;
    if (index % 4 === 3) { data[index] = 255; continue; }
    // Insertion sort: this inner loop runs once per colour sample.
    for (let shot = 0; shot < count; shot += 1) {
      const value = shots[shot].data[index];
      let slot = shot;
      while (slot > 0 && values[slot - 1] > value) { values[slot] = values[slot - 1]; slot -= 1; }
      values[slot] = value;
    }
    data[index] = values[middle];
  }
  return { data, width: first.width, height: first.height };
}

export type ExposureGain = readonly [number, number, number];
const NEUTRAL_GAIN: ExposureGain = [1, 1, 1];
const MAXIMUM_EXPOSURE_GAIN = 1.8;

/** A face near the phone changes its exposure, and then every hold differs from
 * the stored wall. The median frame/background ratio over the lane follows that
 * change and ignores the climber, who covers a small part of it. */
export function exposureGain(frame: MotionImage, background: MotionImage, calibration: WallCalibration): ExposureGain {
  const { width, height } = background;
  const rows = calibration.corners.map(corner => corner.image.y * height);
  const top = Math.max(0, Math.round(Math.min(...rows))), bottom = Math.min(height - 1, Math.round(Math.max(...rows)));
  const ratios: number[][] = [[], [], []];
  for (let row = top; row <= bottom; row += 6) {
    const lane = laneSpanAtY(calibration, row / height);
    const to = Math.min(width - 1, Math.round(lane.right * width));
    for (let column = Math.max(0, Math.round(lane.left * width)); column <= to; column += 4) {
      const offset = (row * width + column) * 4;
      for (let channel = 0; channel < 3; channel += 1) {
        const expected = background.data[offset + channel], seen = frame.data[offset + channel];
        // Clipped and near-black pixels carry no usable ratio.
        if (expected >= 30 && expected <= 235 && seen <= 245) ratios[channel].push(seen / expected);
      }
    }
  }
  const [red, green, blue] = ratios.map(values => {
    if (values.length < 50) return 1;
    values.sort((left, right) => left - right);
    return Math.min(MAXIMUM_EXPOSURE_GAIN, Math.max(1 / MAXIMUM_EXPOSURE_GAIN, values[values.length >> 1]));
  });
  return [red, green, blue];
}

/** Difference from the background after a 3×3 mean, which fades the thin
 * belay rope and compression speckle. Only the requested pixels are valid. */
export function foregroundInRect(
  frame: MotionImage,
  background: MotionImage,
  rect: PixelRect,
  gain: ExposureGain = NEUTRAL_GAIN,
): Float32Array {
  const { width, height } = background;
  const raw = new Float32Array(width * height), smooth = new Float32Array(width * height);
  const left = Math.max(1, Math.floor(rect.left)), right = Math.min(width - 2, Math.ceil(rect.right));
  const top = Math.max(1, Math.floor(rect.top)), bottom = Math.min(height - 2, Math.ceil(rect.bottom));
  for (let y = top - 1; y <= bottom + 1; y += 1) {
    for (let x = left - 1; x <= right + 1; x += 1) {
      const pixel = y * width + x, offset = pixel * 4;
      raw[pixel] = Math.max(
        Math.abs(frame.data[offset] - background.data[offset] * gain[0]),
        Math.abs(frame.data[offset + 1] - background.data[offset + 1] * gain[1]),
        Math.abs(frame.data[offset + 2] - background.data[offset + 2] * gain[2]),
      );
    }
  }
  for (let y = top; y <= bottom; y += 1) {
    for (let x = left; x <= right; x += 1) {
      const i = y * width + x;
      smooth[i] = (raw[i - width - 1] + raw[i - width] + raw[i - width + 1] + raw[i - 1] + raw[i] + raw[i + 1] +
        raw[i + width - 1] + raw[i + width] + raw[i + width + 1]) / 9;
    }
  }
  return smooth;
}

/** Selected lane edges at an image row, widened enough for reaching limbs. */
function laneSpanAtY(calibration: WallCalibration, y: number): { left: number; right: number } {
  const corner = (id: string) => calibration.corners.find(candidate => candidate.id === id)!.image;
  const edge = (bottom: NormalizedPoint, top: NormalizedPoint) => {
    const span = bottom.y - top.y;
    const progress = Math.abs(span) < 1e-6 ? 0.5 : Math.min(1, Math.max(0, (bottom.y - y) / span));
    return bottom.x + (top.x - bottom.x) * progress;
  };
  const a = edge(corner("bottomLeft"), corner("topLeft")), b = edge(corner("bottomRight"), corner("topRight"));
  const margin = Math.abs(b - a) * LANE_MARGIN_RATIO;
  return { left: Math.min(a, b) - margin, right: Math.max(a, b) + margin };
}

/** Expected climber extent, in source-video pixels, at a normalized position. */
export function climberExtentPixels(
  point: NormalizedPoint,
  matrix: HomographyMatrix,
  videoWidth: number,
  videoHeight: number,
): number | undefined {
  try {
    const step = 0.005;
    const origin = projectImagePointToWall(point, matrix);
    const across = projectImagePointToWall({ x: point.x + step, y: point.y }, matrix);
    const down = projectImagePointToWall({ x: point.x, y: point.y + step }, matrix);
    const metersPerPixel = (Math.abs(across.xMeters - origin.xMeters) / (step * videoWidth) +
      Math.abs(down.yMeters - origin.yMeters) / (step * videoHeight)) / 2;
    const extent = CLIMBER_EXTENT_METERS / metersPerPixel;
    return Number.isFinite(extent) && extent > 4 ? Math.min(extent, Math.max(videoWidth, videoHeight)) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Mean shift inside a climber-sized window. A local window is what keeps the
 * other climber, a belayer at the mat and anyone near the camera out of it.
 */
export function locateClimber(
  frame: MotionImage,
  background: MotionImage,
  calibration: WallCalibration,
  predicted: NormalizedPoint,
  /** Expected climber extent in analysis pixels. */
  extent: number,
  windowRatio: number,
  gain?: ExposureGain,
): ClimberLocation | undefined {
  const { width, height } = background;
  const half = extent * windowRatio, reach = half * 2;
  let x = predicted.x * width, y = predicted.y * height, weight = 0;
  const foreground = foregroundInRect(frame, background, { left: x - reach, right: x + reach, top: y - reach, bottom: y + reach }, gain);
  for (let iteration = 0; iteration < 4; iteration += 1) {
    let sumX = 0, sumY = 0;
    weight = 0;
    for (let row = Math.max(1, Math.round(y - half)); row <= Math.min(height - 2, Math.round(y + half)); row += 1) {
      const lane = laneSpanAtY(calibration, row / height);
      const from = Math.max(1, Math.round(Math.max(x - half, lane.left * width)));
      const to = Math.min(width - 2, Math.round(Math.min(x + half, lane.right * width)));
      for (let column = from; column <= to; column += 1) {
        const value = foreground[row * width + column];
        if (value < FOREGROUND_THRESHOLD) continue;
        const contribution = Math.min(value, FOREGROUND_CEILING);
        weight += contribution; sumX += contribution * column; sumY += contribution * row;
      }
    }
    if (weight <= 0) return undefined;
    x = sumX / weight; y = sumY / weight;
  }
  const mass = weight / (extent * extent);
  // A wider look takes in more limbs and rope.
  return mass >= MINIMUM_MASS && mass <= MAXIMUM_MASS * Math.max(1, windowRatio / 0.62) ? { center: { x: x / width, y: y / height }, mass } : undefined;
}

/** Share of the selected lane that differs from the background, in whichever
 * half of the lane is quieter. A bumped or panning camera lights up every hold
 * edge; people passing the phone cover one end, and a climber a few percent. */
export function movingLaneFraction(frame: MotionImage, background: MotionImage, calibration: WallCalibration): number {
  const { width, height } = background;
  const rows = calibration.corners.map(corner => corner.image.y * height);
  const top = Math.max(1, Math.round(Math.min(...rows))), bottom = Math.min(height - 2, Math.round(Math.max(...rows)));
  const foreground = foregroundInRect(frame, background, { left: 0, right: width, top, bottom },
    exposureGain(frame, background, calibration));
  const moving = [0, 0], total = [0, 0], middle = (top + bottom) / 2;
  for (let row = top; row <= bottom; row += 1) {
    const lane = laneSpanAtY(calibration, row / height), half = row < middle ? 0 : 1;
    for (let column = Math.max(1, Math.round(lane.left * width)); column <= Math.min(width - 2, Math.round(lane.right * width)); column += 1) {
      total[half] += 1;
      if (foreground[row * width + column] >= FOREGROUND_THRESHOLD) moving[half] += 1;
    }
  }
  return Math.min(...[0, 1].map(half => total[half] ? moving[half] / total[half] : 1));
}

/** Follows one climber through chronological frames with a damped prediction. */
export class ClimberMotionTracker {
  private position: NormalizedPoint;
  private velocity: NormalizedPoint = { x: 0, y: 0 };
  private time?: number;
  private seenTime?: number;
  private acquired = false;
  private usualMass = 0;
  private missed = 0;

  constructor(
    private readonly background: MotionImage,
    private readonly calibration: WallCalibration,
    private readonly extentAt: (point: NormalizedPoint) => number | undefined,
    start: NormalizedPoint,
  ) {
    this.position = { ...start };
  }

  /** Last observed (or predicted) position, for aiming a crop. */
  get center(): NormalizedPoint { return { ...this.position }; }

  observe(frame: MotionImage, time: number): ClimberLocation | undefined {
    const elapsed = this.time === undefined ? 0 : Math.max(0, time - this.time);
    this.time = time;
    const predicted = {
      x: clamp(this.position.x + this.velocity.x * elapsed * 0.7),
      y: clamp(this.position.y + this.velocity.y * elapsed * 0.7),
    };
    const extent = this.extentAt(predicted);
    if (extent === undefined) return undefined;
    // The first look is centred on a loose user zone; later ones on a track.
    const windowRatio = this.acquired ? Math.min(0.9, 0.62 + this.missed * 0.07) : 0.9;
    const gain = exposureGain(frame, this.background, this.calibration);
    const found = this.acquired && this.missed >= 2
      ? this.reacquire(frame, time, gain)
      : locateClimber(frame, this.background, this.calibration, predicted, extent, windowRatio, gain);
    if (!found || found.mass < this.usualMass * SAME_BODY_SHARE) {
      this.missed += 1;
      this.velocity = { x: this.velocity.x * 0.5, y: this.velocity.y * 0.5 };
      return undefined;
    }
    if (this.acquired && elapsed > 0) {
      const blend = Math.min(1, elapsed / 0.3), since = Math.max(elapsed, time - (this.seenTime ?? time));
      this.velocity = {
        x: this.velocity.x * (1 - blend) + blend * (found.center.x - this.position.x) / since,
        y: this.velocity.y * (1 - blend) + blend * (found.center.y - this.position.y) / since,
      };
    }
    this.usualMass = this.usualMass ? this.usualMass * 0.85 + found.mass * 0.15 : found.mass;
    this.position = { ...found.center };
    this.seenTime = time;
    this.acquired = true;
    this.missed = 0;
    return found;
  }

  /** The climber kept climbing while hidden. Look along the lane from where
   * they were last seen to as far as they could have got. */
  private reacquire(frame: MotionImage, time: number, gain: ExposureGain): ClimberLocation | undefined {
    const { height } = this.background, hidden = time - (this.seenTime ?? time);
    let best: ClimberLocation | undefined, bestCost = Infinity;
    let climbed = -0.3;
    for (let y = this.position.y; y > 0 && climbed <= hidden * HIDDEN_CLIMB_SPEED + 0.5;) {
      const at = { x: this.position.x, y }, extent = this.extentAt(at);
      if (extent === undefined) break;
      const found = locateClimber(frame, this.background, this.calibration, at, extent, 0.62, gain);
      if (found && found.mass >= this.usualMass * REACQUIRED_BODY_SHARE) {
        const cost = Math.abs(climbed - hidden * TYPICAL_CLIMB_SPEED);
        if (cost < bestCost) { best = found; bestCost = cost; }
      }
      y -= extent * REACQUIRE_STEP_RATIO / height;
      climbed += CLIMBER_EXTENT_METERS * REACQUIRE_STEP_RATIO;
    }
    return best;
  }
}

/** Times whose median is an empty wall. Short ranges borrow neighbouring video:
 * within one second a climber barely leaves their own pixels. */
export function backgroundSampleTimes(start: number, end: number, duration: number, count = 15, minimumSpan = 8): number[] {
  const missing = Math.max(0, minimumSpan - (end - start)) / 2;
  let from = start - missing, to = end + missing;
  if (from < 0) { to -= from; from = 0; }
  const last = Math.max(0, duration - 0.05);
  if (to > last) { from = Math.max(0, from - (to - last)); to = last; }
  return Array.from({ length: count }, (_, index) => from + (to - from) * (index + 0.5) / count);
}

export function zoneCenter(zone: NormalizedZone): NormalizedPoint {
  return { x: (zone.x1 + zone.x2) / 2, y: (zone.y1 + zone.y2) / 2 };
}

function clamp(value: number): number { return Math.min(1, Math.max(0, value)); }
