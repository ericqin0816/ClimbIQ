import type { BiomechanicsFrame, BiomechanicsResult, WallCalibration } from "../types";
import { SPEED_ROUTE_BOLTS } from "./speedRouteBoltGrid";
import { sourceSampleTime } from "./sourceSampleTiming";
import { projectImagePointToWall, validateWallCalibration, type HomographyMatrix } from "./wallCalibration";

/** Pose landmark numbers for the joints a replay draws. */
export const REPLAY_JOINTS = {
  nose: 0, shoulderL: 11, shoulderR: 12, elbowL: 13, elbowR: 14, wristL: 15, wristR: 16,
  hipL: 23, hipR: 24, kneeL: 25, kneeR: 26, ankleL: 27, ankleR: 28,
} as const;
export type ReplayJoint = keyof typeof REPLAY_JOINTS;
/** Metres on the wall: across, up, and out from the surface. */
export type Point3 = readonly [number, number, number];
export type ReplayBody = Partial<Record<ReplayJoint, Point3>>;

export interface ReplayMoment {
  /** Missing where the climber was not tracked. Never filled in. */
  body?: ReplayBody;
  center?: Point3;
  speedMps?: number;
}
export interface ReplayTrack {
  /** Seconds from the start signal to the end of tracking. */
  duration: number;
  path: ReadonlyArray<{ time: number; x: number; y: number; speedMps?: number; joined: boolean }>;
  /** When a hand first got level with each hold, by hold number. */
  passed: ReadonlyMap<number, number>;
  at(time: number): ReplayMoment;
}

/** How far each joint sits off the wall. For looks: one camera cannot measure it. */
const DEPTH: Record<ReplayJoint, number> = {
  nose: 0.34, shoulderL: 0.36, shoulderR: 0.36, elbowL: 0.3, elbowR: 0.3, wristL: 0.1, wristR: 0.1,
  hipL: 0.36, hipR: 0.36, kneeL: 0.42, kneeR: 0.42, ankleL: 0.14, ankleR: 0.14,
};
const NAMES = Object.keys(REPLAY_JOINTS) as ReplayJoint[];
const HOLDS = SPEED_ROUTE_BOLTS.map(hold => ({ id: hold.id as number, height: hold.wall.yMeters }));
/** Further than this between samples and the movement in between is unknown. */
const LONGEST_JOIN = 0.45;
/** No joint is further from the middle of the body than this. */
const REACH = 1.6;

interface Sample { time: number; body: ReplayBody; center: Point3; speedMps?: number }

function readBody(frame: BiomechanicsFrame, matrix: HomographyMatrix, center: Point3, minVisibility: number): ReplayBody {
  const body: ReplayBody = {};
  for (const name of NAMES) {
    const landmark = frame.landmarks.find(item => item.index === REPLAY_JOINTS[name]);
    if (!landmark || landmark.visibility < minVisibility) continue;
    try {
      const { xMeters: x, yMeters: y } = projectImagePointToWall(landmark, matrix);
      if (Math.hypot(x - center[0], y - center[1]) <= REACH) body[name] = [x, y, DEPTH[name]];
    } catch { /* This joint is outside the measured wall. */ }
  }
  return body;
}

const mix = (a: Point3, b: Point3, share: number): Point3 =>
  [a[0] + (b[0] - a[0]) * share, a[1] + (b[1] - a[1]) * share, a[2] + (b[2] - a[2]) * share];

export function mixBodies(a: ReplayBody, b: ReplayBody, share: number): ReplayBody {
  const body: ReplayBody = {};
  for (const name of NAMES) if (a[name] && b[name]) body[name] = mix(a[name], b[name], share);
  return body;
}

/** The tracked climb in wall metres, ready to play. Undefined when too little of it was tracked. */
export function buildReplayTrack(result: BiomechanicsResult | undefined, calibration: WallCalibration | undefined): ReplayTrack | undefined {
  const wall = validateWallCalibration(calibration);
  if (!result || !wall.valid || !wall.matrix) return undefined;
  const { startRawTime: start, endRawTime: end } = result;
  const samples: Sample[] = [];
  for (const frame of result.frames) {
    const at = frame.smoothedWallCom, time = sourceSampleTime(frame) - start;
    if (!frame.valid || frame.poseSelected === false || !at || time < -0.05 || time > end - start + 0.05) continue;
    const center: Point3 = [at.xMeters, at.yMeters, 0.36];
    if (samples.length && time <= samples[samples.length - 1].time) continue;
    samples.push({ time: Math.max(0, time), center, speedMps: frame.speedMps,
      body: readBody(frame, wall.matrix, center, 0.3) });
  }
  if (samples.length < 5) return undefined;
  return trackFromSamples(samples, end - start);
}

export function trackFromSamples(samples: readonly Sample[], duration: number): ReplayTrack {
  const joined = (index: number) => index > 0 && samples[index].time - samples[index - 1].time <= LONGEST_JOIN;
  const passed = new Map<number, number>();
  let height = -Infinity, seenAt = 0;
  for (const sample of samples) {
    const hands = [sample.body.wristL, sample.body.wristR].flatMap(hand => hand ? [hand[1] + 0.08] : []);
    const next = Math.max(height, ...hands);
    for (const hold of HOLDS) if (!passed.has(hold.id) && hold.height <= next) {
      const share = Number.isFinite(height) && next > height ? (hold.height - height) / (next - height) : 1;
      passed.set(hold.id, seenAt + (sample.time - seenAt) * Math.max(0, Math.min(1, share)));
    }
    height = next; seenAt = sample.time;
  }
  return {
    duration, passed,
    path: samples.map((sample, index) => ({ time: sample.time, x: sample.center[0], y: sample.center[1], speedMps: sample.speedMps, joined: joined(index) })),
    at(time) {
      let low = 0, high = samples.length;
      while (low < high) { const middle = (low + high) >> 1; if (samples[middle].time <= time) low = middle + 1; else high = middle; }
      const a = samples[low - 1], b = samples[low];
      const still = (sample: Sample | undefined): ReplayMoment => sample && Math.abs(sample.time - time) <= LONGEST_JOIN / 2
        ? { body: sample.body, center: sample.center, speedMps: sample.speedMps } : {};
      if (!a || !b) return still(a ?? b);
      if (!joined(low)) return still(time - a.time < b.time - time ? a : b);
      const share = (time - a.time) / (b.time - a.time);
      return { body: mixBodies(a.body, b.body, share), center: mix(a.center, b.center, share),
        speedMps: a.speedMps === undefined || b.speedMps === undefined ? undefined : a.speedMps + (b.speedMps - a.speedMps) * share };
    },
  };
}
