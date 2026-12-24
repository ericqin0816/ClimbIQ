import type {
  BiomechanicsFrame,
  BiomechanicsMetrics,
  BiomechanicsSettings,
  NormalizedPoint,
  PoseLandmarkPoint,
  WallCalibration,
  WallPoint,
} from "../types";
import type { HomographyMatrix } from "./wallCalibration";
import { projectImagePointToWall } from "./wallCalibration";
import { sourceSampleTime, sanitizeSourceSampleTiming } from "./sourceSampleTiming";

interface SpacePoint {
  x: number;
  y: number;
}

interface ResolvedJoint {
  point: SpacePoint;
  visibility: number;
}

interface SegmentDefinition {
  id: string;
  proximal: string;
  distal: string;
  mass: number;
  ratio: number;
  required?: boolean;
}

export interface ComEstimate<TPoint> {
  point?: TPoint;
  massCoverage: number;
  meanVisibility: number;
  usedSegments: string[];
  missingSegments: string[];
}

export const DEFAULT_BIOMECHANICS_SETTINGS: BiomechanicsSettings = {
  // 5 fps was preferred while crops followed the previous pose and were lost
  // between samples. Motion-aimed crops keep the climber at 10 fps too, which
  // halves the holes a missed frame leaves and supports a peak speed. 15 fps
  // measured no steadier for half as much work again (docs/pose-performance.md).
  sampleFps: 10,
  minVisibility: 0.25,
  minMassCoverage: 0.75,
  smoothingWindowSeconds: 0.2,
  anthropometricModel: "athletevision-published-male-reference",
};

// Published by Pandurevic et al. (2022). Masses total 1.0 exactly.
export const BODY_SEGMENTS: SegmentDefinition[] = [
  { id: "head", proximal: "head", distal: "neck", mass: 0.0694, ratio: 0.5002 },
  { id: "trunk", proximal: "neck", distal: "midHip", mass: 0.4346, ratio: 0.4486, required: true },
  { id: "leftUpperArm", proximal: "leftShoulder", distal: "leftElbow", mass: 0.0271, ratio: 0.5772 },
  { id: "rightUpperArm", proximal: "rightShoulder", distal: "rightElbow", mass: 0.0271, ratio: 0.5772 },
  { id: "leftForearm", proximal: "leftElbow", distal: "leftWrist", mass: 0.0223, ratio: 0.6751 },
  { id: "rightForearm", proximal: "rightElbow", distal: "rightWrist", mass: 0.0223, ratio: 0.6751 },
  { id: "leftThigh", proximal: "leftHip", distal: "leftKnee", mass: 0.1416, ratio: 0.4095 },
  { id: "rightThigh", proximal: "rightHip", distal: "rightKnee", mass: 0.1416, ratio: 0.4095 },
  { id: "leftShank", proximal: "leftKnee", distal: "leftAnkle", mass: 0.0433, ratio: 0.4459 },
  { id: "rightShank", proximal: "rightKnee", distal: "rightAnkle", mass: 0.0433, ratio: 0.4459 },
  { id: "leftFoot", proximal: "leftHeel", distal: "leftToe", mass: 0.0137, ratio: 0.4415 },
  { id: "rightFoot", proximal: "rightHeel", distal: "rightToe", mass: 0.0137, ratio: 0.4415 },
];

const DERIVED_FRAME_WARNINGS = [
  "COM lies outside the calibrated wall quadrilateral.",
  "Implausible raw wall-plane displacement; review pose and calibration.",
  "Implausible wall-plane speed; review pose and calibration.",
  "Repeated source frame; excluded from independent COM measurements.",
  "Non-increasing source-frame time; excluded from COM measurements.",
] as const;

// Even world-class 15 m runs do not produce sustained 2D COM speeds near the
// 7-10 m/s spikes created by an identity jump or bad projection. Hide those
// samples instead of stretching the chart and presenting them as performance.
export const MAX_PLAUSIBLE_COM_SPEED_MPS = 5.5;
export const RAW_COM_DISPLACEMENT_WARNING = "Implausible raw wall-plane displacement; review pose and calibration.";
export const FITTED_COM_SPEED_WARNING = "Implausible wall-plane speed; review pose and calibration.";
export const REPEATED_COM_FRAME_WARNING = "Repeated source frame; excluded from independent COM measurements.";
export const NONINCREASING_COM_TIME_WARNING = "Non-increasing source-frame time; excluded from COM measurements.";

/** Position noise of one projected COM, measured on phone footage. */
const COM_MEASUREMENT_SD_METERS = 0.05;
/** Acceleration spectral density (m²/s³) at the default 0.2 s smoothing setting. */
const COM_ACCELERATION_DENSITY = 10;
/** Student-t shape: outliers fade out instead of dragging the trajectory. */
const COM_RESIDUAL_FREEDOM = 4;
/** Observed spans closer than this share one motion model. The gap itself is
 * never given a position, a speed or a path. */
const SMOOTHING_LINK_SECONDS = 0.6;
const MAX_CONTINUOUS_GAP_SECONDS = 0.25;

/**
 * An inferred lane edge is uncertain by a few decimetres, and a climber whose
 * hips swing over it is still on the wall. Hand-marked corners stay strict.
 */
export function wallBoundaryToleranceMeters(calibration: WallCalibration): number {
  return calibration.source === "automatic-approximate" ? 0.35 : 1e-6;
}

/** True when a projected COM sample must not contribute to a path or speed chart. */
export function isTrajectoryFrameExcluded(frame: BiomechanicsFrame): boolean {
  return Boolean(
    frame.extrapolated ||
    frame.warning?.includes(RAW_COM_DISPLACEMENT_WARNING) ||
    frame.warning?.includes(FITTED_COM_SPEED_WARNING) ||
    // Source duplicates are observations of the same pixels, not extra motion.
    // The cursor and pose remain available for inspection and export.
    frame.warning?.includes(REPEATED_COM_FRAME_WARNING) || frame.warning?.includes(NONINCREASING_COM_TIME_WARNING),
  );
}

const LANDMARK_INDEX: Record<string, number> = {
  head: 0,
  leftShoulder: 11,
  rightShoulder: 12,
  leftElbow: 13,
  rightElbow: 14,
  leftWrist: 15,
  rightWrist: 16,
  leftHip: 23,
  rightHip: 24,
  leftKnee: 25,
  rightKnee: 26,
  leftAnkle: 27,
  rightAnkle: 28,
  leftHeel: 29,
  rightHeel: 30,
  leftToe: 31,
  rightToe: 32,
};

export function computeImageCom(
  landmarks: PoseLandmarkPoint[],
  settings: BiomechanicsSettings = DEFAULT_BIOMECHANICS_SETTINGS,
): ComEstimate<NormalizedPoint> {
  const estimate = computeComInSpace(landmarks, settings, (point) => ({ x: point.x, y: point.y }));
  return {
    ...estimate,
    point: estimate.point ? { x: estimate.point.x, y: estimate.point.y } : undefined,
  };
}

export function computeWallCom(
  landmarks: PoseLandmarkPoint[],
  matrix: HomographyMatrix,
  settings: BiomechanicsSettings = DEFAULT_BIOMECHANICS_SETTINGS,
): ComEstimate<WallPoint> {
  const estimate = computeComInSpace(landmarks, settings, (point) => {
    const projected = projectImagePointToWall(point, matrix);
    return { x: projected.xMeters, y: projected.yMeters };
  });
  return {
    ...estimate,
    point: estimate.point
      ? { xMeters: estimate.point.x, yMeters: estimate.point.y }
      : undefined,
  };
}

export function applyTrajectoryKinematics(
  inputFrames: BiomechanicsFrame[],
  settings: BiomechanicsSettings,
  calibration: WallCalibration,
): { frames: BiomechanicsFrame[]; metrics: BiomechanicsMetrics; warnings: string[] } {
  const deduplicated = new Map<number, BiomechanicsFrame>();
  for (const frame of [...inputFrames].sort((left, right) => left.rawTime - right.rawTime)) {
    if (!Number.isFinite(frame.rawTime)) {
      continue;
    }
    const key = Math.round(frame.rawTime * 1000) / 1000;
    const existing = deduplicated.get(key);
    if (!existing || frame.massCoverage > existing.massCoverage) {
      deduplicated.set(key, resetDerivedKinematics(frame, key));
    }
  }
  const frames = Array.from(deduplicated.values()).sort((left, right) => left.rawTime - right.rawTime);

  const tolerance = wallBoundaryToleranceMeters(calibration);
  const insideWall = (point: WallPoint) =>
    point.xMeters >= -tolerance && point.xMeters <= calibration.widthMeters + tolerance &&
    point.yMeters >= -tolerance && point.yMeters <= calibration.heightMeters + tolerance;
  const sourceRepresentatives = new Map<number, BiomechanicsFrame>();
  for (const frame of frames) {
    const source = sanitizeSourceSampleTiming(frame.rawTime, frame).decodedFrameRawTime;
    if (source === undefined) continue;
    const previous = sourceRepresentatives.get(source);
    // A second inference on identical pixels can be more complete. Keep one
    // usable representative, not both, and never prefer invalid high mass.
    const usable = (sample: BiomechanicsFrame) => Boolean(sample.valid && sample.wallCom &&
      Number.isFinite(sample.wallCom.xMeters) && Number.isFinite(sample.wallCom.yMeters) &&
      insideWall(sample.wallCom));
    if (!previous || (usable(frame) && !usable(previous)) ||
        (usable(frame) === usable(previous) && frame.massCoverage > previous.massCoverage)) {
      if (previous) previous.warning = appendWarning(previous.warning, REPEATED_COM_FRAME_WARNING);
      sourceRepresentatives.set(source, frame);
    } else frame.warning = appendWarning(frame.warning, REPEATED_COM_FRAME_WARNING);
  }
  let previousMeasurementTime = -Infinity;
  for (const frame of frames) {
    if (frame.warning?.includes(REPEATED_COM_FRAME_WARNING)) continue;
    const time = sourceSampleTime(frame);
    if (time <= previousMeasurementTime) frame.warning = appendWarning(frame.warning, NONINCREASING_COM_TIME_WARNING);
    else previousMeasurementTime = time;
  }

  for (const frame of frames) {
    frame.extrapolated = Boolean(frame.wallCom && !insideWall(frame.wallCom));
    if (frame.extrapolated) {
      frame.warning = appendWarning(frame.warning, "COM lies outside the calibrated wall quadrilateral.");
    }
  }

  markImplausibleJumps(frames);
  const chunks = buildContinuousChunks(frames);
  for (const span of linkChunks(chunks, frames)) {
    const samples = span.flat();
    const times = samples.map(sourceSampleTime);
    const x = smoothTrajectory(times, samples.map((frame) => frame.wallCom!.xMeters), settings.smoothingWindowSeconds);
    const y = smoothTrajectory(times, samples.map((frame) => frame.wallCom!.yMeters), settings.smoothingWindowSeconds);
    let index = 0;
    for (const chunk of span) {
      for (const frame of chunk) {
        frame.smoothedWallCom = { xMeters: x[index].position, yMeters: y[index].position };
        const velocityXMps = x[index].velocity, velocityYMps = y[index].velocity;
        index += 1;
        // A lone sample has a position but no observed movement of its own.
        if (chunk.length < 2) continue;
        const speedMps = Math.hypot(velocityXMps, velocityYMps);
        if (speedMps > MAX_PLAUSIBLE_COM_SPEED_MPS) {
          frame.warning = appendWarning(frame.warning, FITTED_COM_SPEED_WARNING);
        } else {
          frame.velocityXMps = velocityXMps;
          frame.velocityYMps = velocityYMps;
          frame.verticalSpeedMps = velocityYMps;
          frame.speedMps = speedMps;
        }
      }
    }
  }

  const requestedFrames = frames.length;
  const detectedFrames = frames.filter((frame) =>
    frame.poseCandidateCount !== undefined
      ? frame.poseCandidateCount > 0
      : frame.poseDetected || frame.landmarks.length > 0,
  ).length;
  const selectedFrames = frames.filter((frame) =>
    frame.poseSelected !== undefined
      ? frame.poseSelected
      : frame.landmarks.length > 0 || frame.poseDetected,
  ).length;
  const acceptedComFrames = frames.filter((frame) =>
    frame.valid && frame.wallCom && !isTrajectoryFrameExcluded(frame),
  );
  const validFrames = acceptedComFrames.length;
  const detectionCoverage = requestedFrames ? detectedFrames / requestedFrames : 0;
  const trackingCoverage = requestedFrames ? selectedFrames / requestedFrames : 0;
  const validCoverage = requestedFrames ? validFrames / requestedFrames : 0;
  const meanMassCoverage = validFrames
    ? acceptedComFrames.reduce((sum, frame) => sum + frame.massCoverage, 0) / validFrames
    : 0;

  let pathLengthMeters = 0;
  let activeDuration = 0;
  let observedChordMeters = 0;
  let observedVerticalGainMeters = 0;
  const metricChunks = buildMetricChunks(frames);
  for (const smoothed of metricChunks) {
    if (smoothed.length >= 2) {
      activeDuration += sourceSampleTime(smoothed[smoothed.length - 1]) - sourceSampleTime(smoothed[0]);
      observedChordMeters += wallDistance(smoothed[0].smoothedWallCom!, smoothed[smoothed.length - 1].smoothedWallCom!);
      observedVerticalGainMeters += smoothed[smoothed.length - 1].smoothedWallCom!.yMeters - smoothed[0].smoothedWallCom!.yMeters;
      for (let index = 1; index < smoothed.length; index += 1) {
        pathLengthMeters += wallDistance(smoothed[index - 1].smoothedWallCom!, smoothed[index].smoothedWallCom!);
      }
    }
  }

  const hasMeaningfulPath = pathLengthMeters > 1e-9;
  const verticalGainMeters = activeDuration > 0 ? observedVerticalGainMeters : undefined;
  const pathEfficiency = hasMeaningfulPath
    ? Math.min(1, observedChordMeters / pathLengthMeters)
    : undefined;
  const averageSpeedMps = activeDuration > 0 && hasMeaningfulPath ? pathLengthMeters / activeDuration : undefined;
  const peakSpeedMps = peakSpeedAtObservedCadence(metricChunks, settings.sampleFps);

  const warnings = [
    "Experimental wall-projected 2D COM estimate; it is not a 3D or clinical measurement.",
    "Anthropometric weights use the published adult male reference model and may not match every athlete.",
    "Metric output is valid only for a fixed camera with no pan, tilt, shake, or zoom.",
  ];
  if (calibration.source === "automatic-approximate") {
    warnings.push(
      calibration.confidence === "High" && calibration.reason
        ? `Wall scale: ${calibration.reason}`
        : `Wall scale was inferred automatically and is approximate${calibration.reason ? `: ${calibration.reason}` : "."} Mark the four lane corners manually when precise metre and m/s values matter.`,
    );
  }
  if (detectionCoverage < 0.8) {
    warnings.push("Person detection coverage is below 80%; check the wall crop and selected time range.");
  }
  if (trackingCoverage < detectionCoverage - 0.05) {
    warnings.push("Some detected people could not be safely associated with the selected climber.");
  }
  if (validCoverage < 0.7) {
    warnings.push("Too many frames lacked the body segments required for a stable COM estimate.");
  }
  if (frames.some((frame) => frame.extrapolated)) {
    warnings.push("Some COM estimates fall outside the calibrated wall quadrilateral and are extrapolated.");
  }
  if (frames.some((frame) => frame.warning?.includes(RAW_COM_DISPLACEMENT_WARNING))) {
    warnings.push("Implausible raw COM jumps were excluded before smoothing, path metrics, and charts.");
  }
  if (frames.some((frame) => frame.warning?.includes(FITTED_COM_SPEED_WARNING))) {
    warnings.push("Implausible COM speed spikes were excluded from velocity metrics and charts.");
  }
  if (metricChunks.length > 1) {
    warnings.push("Tracking contains gaps; path, gain, and efficiency use continuous observed spans only.");
  }
  if (peakSpeedMps === undefined) {
    warnings.push("Peak speed is hidden because the independent sample rate or usable sample count is too low.");
  }
  if (frames.some(frame => frame.warning?.includes(REPEATED_COM_FRAME_WARNING))) {
    warnings.push("Repeated decoded frames were excluded from COM fitting, speed, path, and usable-frame coverage.");
  }
  if (frames.some(frame => frame.warning?.includes(NONINCREASING_COM_TIME_WARNING))) {
    warnings.push("Non-increasing source timestamps were excluded from COM measurements; review the source video timing.");
  }

  let quality: BiomechanicsMetrics["quality"] = trackingCoverage >= 0.9 && validCoverage >= 0.85 && meanMassCoverage >= 0.92 &&
      !frames.some((frame) => frame.extrapolated || frame.warning?.includes("Implausible wall-plane speed"))
    ? "High"
    : trackingCoverage >= 0.7 && validCoverage >= 0.6 && meanMassCoverage >= settings.minMassCoverage
      ? "Medium"
      : "Needs review";
  if (calibration.source === "automatic-approximate") {
    quality = calibration.confidence === "Low" || quality === "Needs review" ? "Needs review" : "Medium";
  }

  return {
    frames,
    metrics: {
      requestedFrames,
      detectedFrames,
      selectedFrames,
      validFrames,
      detectionCoverage,
      trackingCoverage,
      validCoverage,
      meanMassCoverage,
      averageSpeedMps,
      peakSpeedMps,
      verticalGainMeters,
      pathLengthMeters: hasMeaningfulPath ? pathLengthMeters : undefined,
      pathEfficiency,
      quality,
    },
    warnings,
  };
}

function computeComInSpace(
  landmarks: PoseLandmarkPoint[],
  settings: BiomechanicsSettings,
  transform: (point: NormalizedPoint) => SpacePoint,
): ComEstimate<SpacePoint> {
  const byIndex = new Map(landmarks.map((landmark) => [landmark.index, landmark]));
  const joints = new Map<string, ResolvedJoint>();
  for (const [name, index] of Object.entries(LANDMARK_INDEX)) {
    const landmark = byIndex.get(index);
    if (!landmark || !isFiniteLandmark(landmark)) {
      continue;
    }
    try {
      const point = transform(landmark);
      if (Number.isFinite(point.x) && Number.isFinite(point.y)) {
        joints.set(name, { point, visibility: landmark.visibility });
      }
    } catch {
      // A point outside a numerically stable projection is treated as unavailable.
    }
  }

  addMidpointJoint(joints, "neck", "leftShoulder", "rightShoulder");
  addMidpointJoint(joints, "midHip", "leftHip", "rightHip");

  let weightedX = 0;
  let weightedY = 0;
  let availableMass = 0;
  let visibilityMass = 0;
  const usedSegments: string[] = [];
  const missingSegments: string[] = [];
  const missingRequired = new Set<string>();

  for (const segment of BODY_SEGMENTS) {
    const proximal = joints.get(segment.proximal);
    const distal = joints.get(segment.distal);
    const visibility = proximal && distal ? Math.min(proximal.visibility, distal.visibility) : 0;
    if (!proximal || !distal || visibility < settings.minVisibility) {
      missingSegments.push(segment.id);
      if (segment.required) {
        missingRequired.add(segment.id);
      }
      continue;
    }
    const segmentX = proximal.point.x + (distal.point.x - proximal.point.x) * segment.ratio;
    const segmentY = proximal.point.y + (distal.point.y - proximal.point.y) * segment.ratio;
    weightedX += segment.mass * segmentX;
    weightedY += segment.mass * segmentY;
    availableMass += segment.mass;
    visibilityMass += segment.mass * visibility;
    usedSegments.push(segment.id);
  }

  const valid = availableMass >= settings.minMassCoverage && missingRequired.size === 0;
  return {
    point: valid ? { x: weightedX / availableMass, y: weightedY / availableMass } : undefined,
    massCoverage: availableMass,
    meanVisibility: availableMass > 0 ? visibilityMass / availableMass : 0,
    usedSegments,
    missingSegments,
  };
}

function addMidpointJoint(joints: Map<string, ResolvedJoint>, name: string, leftName: string, rightName: string): void {
  const left = joints.get(leftName);
  const right = joints.get(rightName);
  if (!left || !right) {
    return;
  }
  joints.set(name, {
    point: {
      x: (left.point.x + right.point.x) / 2,
      y: (left.point.y + right.point.y) / 2,
    },
    visibility: Math.min(left.visibility, right.visibility),
  });
}

function buildContinuousChunks(frames: BiomechanicsFrame[]): BiomechanicsFrame[][] {
  const chunks: BiomechanicsFrame[][] = [];
  let current: BiomechanicsFrame[] | undefined;
  for (const frame of frames) {
    if (frame.warning?.includes(REPEATED_COM_FRAME_WARNING)) continue;
    if (frame.warning?.includes(NONINCREASING_COM_TIME_WARNING)) { current = undefined; continue; }
    if (!frame.valid || !frame.wallCom) {
      continue;
    }
    if (frame.extrapolated || frame.warning?.includes(RAW_COM_DISPLACEMENT_WARNING)) {
      current = undefined;
      continue;
    }

    const previous = current?.[current.length - 1];
    if (previous?.wallCom) {
      const elapsed = sourceSampleTime(frame) - sourceSampleTime(previous);
      if (elapsed > MAX_CONTINUOUS_GAP_SECONDS) {
        current = undefined;
      }
    }

    if (!current) {
      current = [frame];
      chunks.push(current);
    } else {
      current.push(frame);
    }
  }
  return chunks;
}

/**
 * Rebuilds the final path after fitting so a rejected sample is a hard visual
 * and metric boundary rather than being bridged by its two neighbors.
 */
export function buildMetricChunks(frames: BiomechanicsFrame[], requireSpeed = false): BiomechanicsFrame[][] {
  const chunks: BiomechanicsFrame[][] = [];
  let current: BiomechanicsFrame[] | undefined;
  for (const frame of frames) {
    if (frame.warning?.includes(REPEATED_COM_FRAME_WARNING)) continue;
    if (isTrajectoryFrameExcluded(frame)) {
      current = undefined;
      continue;
    }
    if (requireSpeed && (frame.speedMps === undefined || !Number.isFinite(frame.speedMps))) {
      current = undefined;
      continue;
    }
    if (!frame.smoothedWallCom) {
      continue;
    }
    const previous = current?.[current.length - 1];
    if (!current || !previous || sourceSampleTime(frame) - sourceSampleTime(previous) > MAX_CONTINUOUS_GAP_SECONDS) {
      current = [frame];
      chunks.push(current);
    } else {
      current.push(frame);
    }
  }
  return chunks;
}

/** A requested 15 fps does not establish 15 independent observations/sec.
 * Peak values need at least three consecutive usable measurements at >=8 Hz. */
function peakSpeedAtObservedCadence(chunks: BiomechanicsFrame[][], requestedFps: number): number | undefined {
  if (requestedFps < 8) return undefined;
  const peaks: number[] = [];
  for (const chunk of chunks) {
    let run: number[] = [];
    let previousTime: number | undefined;
    const flush = () => { if (run.length >= 3) peaks.push(Math.max(...run)); run = []; };
    for (const frame of chunk) {
      const time = sourceSampleTime(frame);
      if (previousTime !== undefined && time - previousTime > 0.125 + 1e-6) flush();
      if (frame.speedMps !== undefined && Number.isFinite(frame.speedMps)) run.push(frame.speedMps);
      else flush();
      previousTime = time;
    }
    flush();
  }
  return peaks.length ? Math.max(...peaks) : undefined;
}

/**
 * Rejects samples no climber could have reached, by keeping the longest series
 * of mutually reachable ones. Looking both ways matters: judging each sample
 * only against its predecessor lets one wrong pose condemn the correct ones
 * that follow it.
 */
function markImplausibleJumps(frames: BiomechanicsFrame[]): void {
  const samples = frames.filter((frame) => frame.valid && frame.wallCom && !isTrajectoryFrameExcluded(frame));
  const length: number[] = [], before: number[] = [];
  let best = -1;
  samples.forEach((frame, index) => {
    length[index] = 1;
    before[index] = -1;
    for (let earlier = index - 1; earlier >= 0; earlier -= 1) {
      const elapsed = sourceSampleTime(frame) - sourceSampleTime(samples[earlier]);
      // Two noisy positions a few milliseconds apart do not imply a sprint.
      const reachable = wallDistance(samples[earlier].wallCom!, frame.wallCom!) <=
        MAX_PLAUSIBLE_COM_SPEED_MPS * elapsed + 2 * COM_MEASUREMENT_SD_METERS;
      if (reachable && length[earlier] + 1 > length[index]) {
        length[index] = length[earlier] + 1;
        before[index] = earlier;
      }
    }
    if (best < 0 || length[index] > length[best]) best = index;
  });
  const kept = new Set<BiomechanicsFrame>();
  for (let index = best; index >= 0; index = before[index]) kept.add(samples[index]);
  for (const frame of samples) {
    if (!kept.has(frame)) frame.warning = appendWarning(frame.warning, RAW_COM_DISPLACEMENT_WARNING);
  }
}

function linkChunks(chunks: BiomechanicsFrame[][], frames: BiomechanicsFrame[]): BiomechanicsFrame[][][] {
  // A frame without a pose is merely unseen. A rejected position is evidence
  // that something went wrong there, so nothing is inferred across it.
  const rejected = frames.filter((frame) => frame.wallCom && isTrajectoryFrameExcluded(frame) &&
    !frame.warning?.includes(REPEATED_COM_FRAME_WARNING)).map(sourceSampleTime);
  const spans: BiomechanicsFrame[][][] = [];
  for (const chunk of chunks) {
    const previous = spans[spans.length - 1]?.at(-1)?.at(-1);
    const from = previous && sourceSampleTime(previous), to = sourceSampleTime(chunk[0]);
    if (from !== undefined && to - from <= SMOOTHING_LINK_SECONDS && !rejected.some((time) => time > from && time < to)) {
      spans[spans.length - 1].push(chunk);
    } else {
      spans.push([chunk]);
    }
  }
  return spans;
}

/**
 * Offline smoother: a constant-velocity Kalman filter run forwards, then a
 * Rauch–Tung–Striebel pass backwards, so each estimate uses the whole span
 * without lag. Residuals are treated as Student-t distributed by re-running
 * with each sample's noise raised according to its own misfit.
 */
export function smoothTrajectory(
  times: readonly number[],
  values: readonly number[],
  windowSeconds = DEFAULT_BIOMECHANICS_SETTINGS.smoothingWindowSeconds,
): Array<{ position: number; velocity: number }> {
  const variance = COM_MEASUREMENT_SD_METERS ** 2;
  const density = COM_ACCELERATION_DENSITY * (DEFAULT_BIOMECHANICS_SETTINGS.smoothingWindowSeconds / windowSeconds) ** 3;
  let noise = values.map(() => variance);
  let estimate = kalmanSmooth(times, values, noise, density);
  for (let pass = 0; pass < 4; pass += 1) {
    noise = values.map((value, index) =>
      variance * (COM_RESIDUAL_FREEDOM + (value - estimate[index].position) ** 2 / variance) / (COM_RESIDUAL_FREEDOM + 1));
    estimate = kalmanSmooth(times, values, noise, density);
  }
  return estimate;
}

function kalmanSmooth(
  times: readonly number[],
  values: readonly number[],
  noise: readonly number[],
  density: number,
): Array<{ position: number; velocity: number }> {
  // Effectively unknown starting state: steady motion is reproduced exactly.
  const UNKNOWN = 1e7;
  const steps: Array<{
    elapsed: number; priorPosition: number; priorVelocity: number; pa: number; pb: number; pc: number;
    position: number; velocity: number; a: number; b: number; c: number;
  }> = [];
  let position = values[0] ?? 0, velocity = 0, a = UNKNOWN, b = 0, c = UNKNOWN;
  values.forEach((value, index) => {
    const elapsed = index ? times[index] - times[index - 1] : 0;
    const priorPosition = position + elapsed * velocity, priorVelocity = velocity;
    const pa = a + 2 * elapsed * b + elapsed * elapsed * c + density * elapsed ** 3 / 3;
    const pb = b + elapsed * c + density * elapsed * elapsed / 2;
    const pc = c + density * elapsed;
    const gainPosition = pa / (pa + noise[index]), gainVelocity = pb / (pa + noise[index]);
    const residual = value - priorPosition;
    position = priorPosition + gainPosition * residual;
    velocity = priorVelocity + gainVelocity * residual;
    a = pa * noise[index] / (pa + noise[index]);
    b = pb * noise[index] / (pa + noise[index]);
    c = pc - gainVelocity * pb;
    steps.push({ elapsed, priorPosition, priorVelocity, pa, pb, pc, position, velocity, a, b, c });
  });
  const result = steps.map((step) => ({ position: step.position, velocity: step.velocity }));
  for (let index = steps.length - 2; index >= 0; index -= 1) {
    const now = steps[index], next = steps[index + 1];
    const determinant = next.pa * next.pc - next.pb * next.pb;
    const crossA = now.a + next.elapsed * now.b, crossC = now.b + next.elapsed * now.c;
    const dPosition = result[index + 1].position - next.priorPosition;
    const dVelocity = result[index + 1].velocity - next.priorVelocity;
    result[index] = {
      position: now.position + ((crossA * next.pc - now.b * next.pb) * dPosition + (now.b * next.pa - crossA * next.pb) * dVelocity) / determinant,
      velocity: now.velocity + ((crossC * next.pc - now.c * next.pb) * dPosition + (now.c * next.pa - crossC * next.pb) * dVelocity) / determinant,
    };
  }
  return result;
}

function isFiniteLandmark(landmark: PoseLandmarkPoint): boolean {
  return Number.isFinite(landmark.x) && Number.isFinite(landmark.y) &&
    Number.isFinite(landmark.visibility) && landmark.x >= -0.25 && landmark.x <= 1.25 &&
    landmark.y >= -0.25 && landmark.y <= 1.25;
}

function appendWarning(existing: string | undefined, next: string): string {
  return existing ? `${existing} ${next}` : next;
}

function resetDerivedKinematics(frame: BiomechanicsFrame, rawTime: number): BiomechanicsFrame {
  const reset = { ...frame, rawTime };
  delete reset.smoothedWallCom;
  delete reset.velocityXMps;
  delete reset.velocityYMps;
  delete reset.speedMps;
  delete reset.verticalSpeedMps;
  delete reset.extrapolated;

  let warning = reset.warning ?? "";
  for (const derivedWarning of DERIVED_FRAME_WARNINGS) {
    warning = warning.replaceAll(derivedWarning, " ");
  }
  const normalizedWarning = warning.replace(/\s+/g, " ").trim();
  if (normalizedWarning) {
    reset.warning = normalizedWarning;
  } else {
    delete reset.warning;
  }
  return reset;
}

function wallDistance(left: WallPoint, right: WallPoint): number {
  return Math.hypot(left.xMeters - right.xMeters, left.yMeters - right.yMeters);
}
