import type { NormalizedLandmark } from "@mediapipe/tasks-vision";
import type {
  BiomechanicsFrame,
  BiomechanicsResult,
  BiomechanicsSettings,
  NormalizedPoint,
  NormalizedZone,
  PoseLandmarkPoint,
  WallCalibration,
} from "../types";
import { applyTrajectoryKinematics, computeImageCom, computeWallCom, DEFAULT_BIOMECHANICS_SETTINGS } from "./biomechanics";
import { sampleFramesInRange, seekTo } from "./videoFrameSampler";
import { validateWallCalibration, type HomographyMatrix } from "./wallCalibration";
import { readDecodedVideoFrameTime } from "./decodedVideoFrame";
import { summarizeSourceSampleTiming } from "./sourceSampleTiming";
import { resolveAppAssetUrl } from "./appAssets";
import { verifiedPoseModelCache } from "./verifiedModelCache";
import { configuredPoseExecutionMode, createPoseInference, type PoseExecutionMode, type PoseInferenceBackend } from "./poseInference";
import {
  backgroundSampleTimes,
  climberExtentPixels,
  ClimberMotionTracker,
  medianBackgroundSteps,
  movingLaneFraction,
  zoneCenter,
  type MotionImage,
} from "./poseMotion";

const MEDIAPIPE_WASM_RELATIVE_PATH = "mediapipe/wasm";
const MODEL_RELATIVE_PATH = "models/pose_landmarker_full.task";
const MODEL_EXPECTED_BYTES = 9_398_198;
const MODEL_SHA256 = "4eaa5eb7a98365221087693fcc286334cf0858e2eb6e15b506aa4a7ecdcec4ad";

export interface PoseAnalysisProgress {
  phase: "loading" | "analyzing" | "finalizing";
  processed: number;
  total: number;
}

export interface AnalyzePoseVideoOptions {
  video: HTMLVideoElement;
  startRawTime: number;
  endRawTime: number;
  settings: BiomechanicsSettings;
  calibration: WallCalibration;
  identityZone?: NormalizedZone;
  /** A nearby, already selected athlete from a broader pass. */
  trackingSeed?: { center: NormalizedPoint; rawTime: number };
  onProgress?: (progress: PoseAnalysisProgress) => void;
  isCancelled?: () => boolean;
  signal?: AbortSignal;
  /** Explicit backend selection for paired runtime verification. */
  executionMode?: PoseExecutionMode;
  onBackendSelected?: (selection: { backend: "main-thread" | "worker"; fallbackReason?: string }) => void;
}

export class PoseAnalysisCancelledError extends Error {
  constructor() {
    super("Pose analysis cancelled.");
    this.name = "PoseAnalysisCancelledError";
  }
}

export async function analyzePoseVideo({
  video,
  startRawTime,
  endRawTime,
  settings,
  calibration,
  identityZone,
  trackingSeed,
  onProgress,
  isCancelled,
  signal,
  executionMode = configuredPoseExecutionMode(import.meta.env.VITE_POSE_EXECUTION),
  onBackendSelected,
}: AnalyzePoseVideoOptions): Promise<BiomechanicsResult> {
  validateAnalysisInput(video, startRawTime, endRawTime, settings);
  const calibrationValidation = validateWallCalibration(calibration);
  if (!calibrationValidation.valid || !calibrationValidation.matrix) {
    throw new Error(calibrationValidation.error ?? "Wall calibration is invalid.");
  }

  const times = buildPoseSampleTimes(startRawTime, endRawTime, settings.sampleFps);
  if (times.length < 3) {
    throw new Error("Biomechanics analysis needs at least three sampled frames.");
  }
  if (times.length > 450) {
    throw new Error("Analysis range is too long. Reduce the range or sample rate to 450 frames or fewer.");
  }

  onProgress?.({ phase: "loading", processed: 0, total: times.length });
  checkCancelled(isCancelled, signal);

  // Keep main-thread setup parallel with model loading. Worker runs load their
  // SDK inside the worker so parsing it does not block this document.
  const [, modelAssetBuffer] = await Promise.all([
    !executionMode || executionMode === "main-thread" ? import("@mediapipe/tasks-vision") : Promise.resolve(),
    loadVerifiedModel(signal),
  ]);
  checkCancelled(isCancelled, signal);
  const run: PoseTrackingRun = {
    video, startRawTime, endRawTime, times, settings, calibration, matrix: calibrationValidation.matrix, identityZone,
    seed: validatePoseTrackingSeed(trackingSeed, startRawTime, calibration),
    warnings: new Set<string>(),
    check: () => checkCancelled(isCancelled, signal),
    onFrame: processed => onProgress?.({ phase: "analyzing", processed, total: times.length }),
    createTracker: async numPoses => {
      const tracker = await createPoseInference(modelAssetBuffer, assetUrl(MEDIAPIPE_WASM_RELATIVE_PATH), signal, executionMode, numPoses)
        .catch(error => { checkCancelled(isCancelled, signal); throw error; });
      try {
        onBackendSelected?.({ backend: tracker.backend, fallbackReason: tracker.fallbackReason });
        checkCancelled(isCancelled, signal);
        return tracker;
      } catch (error) { tracker.close(); throw error; }
    },
  };
  let frames: BiomechanicsFrame[];
  let runWarnings: Set<string>;
  try {
    // Motion aims the crop and vetoes wrong poses. When the camera moved or the
    // climber cannot be separated from the wall, search with the pose model.
    const followed = await trackByMotion(run);
    frames = followed ?? [];
    runWarnings = run.warnings;
    if (!followed || unusableStretches(followed).length) {
      const searchRun = { ...run, warnings: new Set<string>() };
      const searched = await trackBySearch(searchRun);
      const validCount = (candidates: BiomechanicsFrame[]) => candidates.filter(frame => frame.valid).length;
      if (!followed || (validCount(followed) < times.length * MINIMUM_FOLLOWED_SHARE && validCount(searched) > validCount(followed))) {
        frames = searched;
        runWarnings = searchRun.warnings;
      } else {
        frames = fillUnusableStretches(followed, searched);
      }
    }
  } catch (error) {
    checkCancelled(isCancelled, signal);
    throw error;
  }

  checkCancelled(isCancelled, signal);
  onProgress?.({ phase: "finalizing", processed: times.length, total: times.length });
  const kinematics = applyTrajectoryKinematics(frames, settings, calibration);
  const sourceTiming = summarizeSourceSampleTiming(frames);
  if (sourceTiming.repeatedNativeFrames) {
    runWarnings.add(`${sourceTiming.repeatedNativeFrames} requested samples reused an already observed source frame. Repeated images cannot supply independent Hold 10 dwell samples.`);
  }
  for (const warning of kinematics.warnings) {
    runWarnings.add(warning);
  }
  if (kinematics.metrics.validFrames < 3) {
    runWarnings.add("Fewer than three valid COM frames were found; velocity metrics are not reliable.");
  }
  if (kinematics.metrics.detectedFrames === 0) {
    runWarnings.add("No person was detected. Confirm that the wall corners and Start Body Zone surround the climber at the beginning of the selected range.");
  } else if ((kinematics.metrics.selectedFrames ?? 0) === 0) {
    runWarnings.add("People were detected, but none could be safely associated with the climber. Tighten the Start Body Zone around the athlete only.");
  }

  return {
    version: 1,
    createdAt: new Date().toISOString(),
    method: "MediaPipe Pose Landmarker",
    model: "Pose Landmarker Full",
    modelVersion: "float16/1",
    coordinateSystem: "calibrated-wall-plane",
    startRawTime,
    endRawTime,
    identityZone: identityZone ? { ...identityZone } : undefined,
    settings: { ...settings },
    frames: kinematics.frames,
    metrics: kinematics.metrics,
    warnings: Array.from(runWarnings),
  };
}

interface PoseTrackingRun {
  video: HTMLVideoElement;
  startRawTime: number;
  endRawTime: number;
  times: number[];
  settings: BiomechanicsSettings;
  calibration: WallCalibration;
  matrix: HomographyMatrix;
  identityZone?: NormalizedZone;
  seed: AnalyzePoseVideoOptions["trackingSeed"];
  warnings: Set<string>;
  check(): void;
  onFrame(processed: number): void;
  createTracker(numPoses: number): Promise<PoseInferenceBackend>;
}

/** Below this share of usable frames the model-only search may replace the result. */
const MINIMUM_FOLLOWED_SHARE = 0.35;
/** Motion lost the climber for this long: somebody walked past the phone, or it
 * was still being set down. The model-only search does not depend on motion. */
const UNUSABLE_STRETCH_SECONDS = 1;
/** Both methods must put the climber in the same place next to a stretch. */
const STRETCH_AGREEMENT_METERS = 0.6;
const STRETCH_NEIGHBOUR_FRAMES = 5;

function unusableStretches(frames: BiomechanicsFrame[]): Array<{ begin: number; end: number }> {
  const stretches: Array<{ begin: number; end: number }> = [];
  for (let begin = 0; begin < frames.length; begin += 1) {
    if (frames[begin].valid) continue;
    let end = begin;
    while (end + 1 < frames.length && !frames[end + 1].valid) end += 1;
    if (frames[end].rawTime - frames[begin].rawTime >= UNUSABLE_STRETCH_SECONDS) stretches.push({ begin, end });
    begin = end;
  }
  return stretches;
}

/** Fills long stretches from an independent search, but only where the two
 * agree on every side of the stretch, so it cannot splice in another person. */
export function fillUnusableStretches(followed: BiomechanicsFrame[], searched: BiomechanicsFrame[]): BiomechanicsFrame[] {
  const frames = [...followed];
  const agrees = (from: number, step: 1 | -1) => {
    for (let count = 0, index = from; count < STRETCH_NEIGHBOUR_FRAMES; count += 1, index += step) {
      const left = followed[index]?.wallCom, right = searched[index]?.wallCom;
      if (followed[index]?.valid && searched[index]?.valid && left && right) {
        return Math.hypot(left.xMeters - right.xMeters, left.yMeters - right.yMeters) < STRETCH_AGREEMENT_METERS;
      }
    }
    return false;
  };
  for (const { begin, end } of unusableStretches(followed)) {
    const before = begin > 0, after = end < followed.length - 1;
    if ((!before && !after) || (before && !agrees(begin - 1, -1)) || (after && !agrees(end + 1, 1))) continue;
    for (let index = begin; index <= end; index += 1) if (searched[index].valid) frames[index] = searched[index];
  }
  return frames;
}
const MOTION_ANALYSIS_DIMENSION = 640;
/** One climber covers roughly 2–8% of a lane; a shifted camera far more. */
const MAXIMUM_MOVING_LANE_FRACTION = 0.2;
/** Square crop side and accepted pose offset, in expected climber extents. */
const CLIMBER_CROP_RATIO = 2;
const CLIMBER_CROP_RETRY = 0.8;
const CLIMBER_CROP_PIXELS = 448;
const CLIMBER_POSE_OFFSET_RATIO = 0.27;
/** A climber's mass sits slightly above the centroid of what moves, because
 * striding legs differ from the wall more than the trunk. A pose below it has
 * usually slipped onto the legs during a lunge. */
const CLIMBER_MASS_ABOVE_MOTION = 0.1;
/** Beyond this the tracked region itself is on something else. */
const CLIMBER_LOST_OFFSET_RATIO = 0.5;
const GAP_FILL_MAX_MISSES = 5;
export const MOTION_MISMATCH_WARNING = "A pose was found but did not match the moving climber, so this frame is left as a gap.";

/**
 * Follows the climber's motion against the static wall and runs the pose model
 * on a crop that always holds one body at the same apparent size. Returns
 * undefined when motion cannot be trusted, without any partial result.
 */
async function trackByMotion(run: PoseTrackingRun): Promise<BiomechanicsFrame[] | undefined> {
  const { video, times, calibration, matrix, identityZone, seed, warnings, check, onFrame } = run;
  // Without a selected body there is no safe way to tell two climbers apart.
  const start = seed?.center ?? (identityZone && zoneCenter(identityZone));
  if (!start) return undefined;
  const scale = Math.min(1, MOTION_ANALYSIS_DIMENSION / Math.max(video.videoWidth, video.videoHeight));
  const motionCanvas = document.createElement("canvas");
  motionCanvas.width = Math.round(video.videoWidth * scale);
  motionCanvas.height = Math.round(video.videoHeight * scale);
  const motionContext = motionCanvas.getContext("2d", { alpha: false, willReadFrequently: true });
  if (!motionContext) return undefined;
  const readMotionImage = (): MotionImage => {
    motionContext.imageSmoothingEnabled = true;
    motionContext.imageSmoothingQuality = "high";
    motionContext.drawImage(video, 0, 0, motionCanvas.width, motionCanvas.height);
    return motionContext.getImageData(0, 0, motionCanvas.width, motionCanvas.height);
  };

  const shots: MotionImage[] = [];
  for (const time of backgroundSampleTimes(run.startRawTime, run.endRawTime, video.duration)) {
    check();
    await seekTo(video, time);
    shots.push(readMotionImage());
  }
  check();
  const steps = medianBackgroundSteps(shots);
  let step = steps.next();
  while (!step.done) {
    await yieldToBrowser();
    check();
    step = steps.next();
  }
  const background = step.value;
  const fractions: number[] = [];
  for (const shot of shots) {
    fractions.push(movingLaneFraction(shot, background, calibration));
    await yieldToBrowser();
    check();
  }
  fractions.sort((left, right) => left - right);
  if (fractions[fractions.length >> 1] > MAXIMUM_MOVING_LANE_FRACTION) return undefined;
  shots.length = 0;

  const extentAt = (point: NormalizedPoint) => climberExtentPixels(point, matrix, video.videoWidth, video.videoHeight);
  const motion = new ClimberMotionTracker(background, calibration, point => {
    const extent = extentAt(point);
    return extent === undefined ? undefined : extent * scale;
  }, start);
  // The crop isolates one climber, so a single-person tracker is both faster
  // and steadier here. The model-only search still looks for two people.
  const tracker = await run.createTracker(1);
  let timestamp = 0;
  const interval = Math.max(33, Math.round(1000 / run.settings.sampleFps));
  const detect = (canvas: HTMLCanvasElement) => tracker.detect(canvas, timestamp += interval);
  const blank = createCropCanvas(), firstGood = createCropCanvas(), closeUp = createCropCanvas();
  let primable = false;
  /** The tracker keeps refining its last region, even one that sits on a hold.
   * An empty image makes it forget. */
  const forget = () => detect(blank.canvas);
  // High on the wall the model can follow a small climber but often cannot find
  // one from scratch. Every crop shows the climber centred at the same scale,
  // so a crop that worked earlier puts the tracker back on the right region.
  // The first one is best: the climber is nearest and clearest there.
  const prime = async ({ center, extent, crop }: ClimberView) => {
    if (!primable) return false;
    await forget();
    return mapPoseCandidatesFromRegion(await detect(firstGood.canvas), crop.region)
      .some(landmarks => poseMotionOffset(landmarks, center, extent, video) < CLIMBER_LOST_OFFSET_RATIO);
  };

  const infer = async (view: ClimberView | undefined, previous: NormalizedPoint | undefined, elapsed: number, highestY?: number, retry = true) => {
    let candidateCount = 0;
    let rejection: string | undefined;
    if (!view) return { candidateCount, rejection, selected: undefined };
    const { center, extent, crop } = view;
    const attempt = async (canvas: HTMLCanvasElement, region: PoseSearchRegion, passes = 1) => {
      let candidates: NormalizedLandmark[][] = [];
      for (let pass = 0; pass < passes; pass += 1) candidates = await detect(canvas);
      check();
      candidates = mapPoseCandidatesFromRegion(candidates, region);
      candidateCount = Math.max(candidateCount, candidates.length);
      const matching = candidates.filter(landmarks => poseMatchesMotion(landmarks, center, extent, video));
      const selection = selectTrackedPose(matching, identityZone, previous, elapsed, calibration, highestY);
      rejection = selection.selected || matching.length ? selection.warning : candidates.length ? MOTION_MISMATCH_WARNING : rejection;
      if (selection.selected && canvas === crop.canvas && !primable) {
        firstGood.context.drawImage(canvas, 0, 0);
        primable = true;
      }
      const following = candidates.some(landmarks => poseMotionOffset(landmarks, center, extent, video) < CLIMBER_LOST_OFFSET_RATIO);
      return { selected: selection.selected, following };
    };

    const tracked = await attempt(crop.canvas, crop.region);
    if (tracked.selected) return { candidateCount, rejection, selected: tracked.selected };
    // A slightly misplaced pose costs this frame, not the track behind it.
    if (tracked.following || !retry) return { candidateCount, rejection, selected: undefined };
    // The second look settles the region and landmark filter on this frame.
    const primed = await prime(view) ? await attempt(crop.canvas, crop.region, 2) : undefined;
    check();
    if (primed?.selected) return { candidateCount, rejection, selected: primed.selected };
    await forget();
    const detected = await attempt(closeUp.canvas, cropCloseUp(crop, closeUp));
    return { candidateCount, rejection, selected: detected.selected };
  };

  // Two crops: one with the model, one being drawn from the next frame.
  const slots = [createCropCanvas(), createCropCanvas()];
  const viewClimber = (center: NormalizedPoint | undefined, { canvas, context }: CropCanvas): ClimberView | undefined => {
    const extent = center && extentAt(center);
    if (!center || extent === undefined) return undefined;
    return { center, extent, crop: { canvas, region: renderClimberCrop(video, center, extent * CLIMBER_CROP_RATIO, canvas, context) } };
  };
  /** Moves the video, so only one may run at a time. */
  const prepare = async (index: number, locate: (time: number) => NormalizedPoint | undefined): Promise<PreparedFrame> => {
    check();
    await seekTo(video, times[index]);
    check();
    const actualTime = video.currentTime, decodedFrame = readDecodedVideoFrameTime(video);
    return { actualTime, decodedFrame, view: viewClimber(locate(actualTime), slots[index % slots.length]) };
  };
  let upcoming: Promise<PreparedFrame> | undefined;

  try {
    const frames: BiomechanicsFrame[] = [];
    const centers: Array<NormalizedPoint | undefined> = [];
    const anchors: Array<NormalizedPoint | undefined> = [];
    let previous = seed?.center;
    let previousTime = seed?.rawTime;
    let highestY = seed?.center.y;
    const inspect = async (index: number, { actualTime, decodedFrame, view }: PreparedFrame, from: NormalizedPoint | undefined,
      elapsed: number, limitY?: number, retry?: boolean) => {
      const result = await infer(view, from, elapsed, limitY, retry);
      anchors[index] = result.selected?.center;
      frames[index] = buildPoseFrame(run, {
        actualTime, decodedFrame, candidateCount: result.candidateCount, rejection: result.rejection,
        landmarks: result.selected ? toStoredLandmarks(result.selected.landmarks) : [],
      });
      return result;
    };

    // Where the climber is comes from motion, not from the pose, so the next
    // frame can be sought and cropped while the model works on this one.
    const follow = (time: number) => motion.observe(readMotionImage(), time)?.center;
    for (let index = 0; index < times.length; index += 1) {
      const prepared = await (upcoming ?? prepare(index, follow));
      upcoming = index + 1 < times.length ? prepare(index + 1, follow) : undefined;
      // Awaited on the next turn or on the way out; never left unhandled.
      upcoming?.catch(() => undefined);
      centers[index] = prepared.view?.center;
      const elapsed = previousTime === undefined ? 0 : Math.max(0, prepared.actualTime - previousTime);
      const result = await inspect(index, prepared, previous, elapsed, highestY);
      if (result.selected) {
        previous = result.selected.center;
        previousTime = prepared.actualTime;
        highestY = highestY === undefined ? previous.y : Math.min(highestY, previous.y);
        if (result.rejection) warnings.add(result.rejection);
      }
      onFrame(index + 1);
      await yieldToBrowser();
    }

    // Losing the body is direction dependent: a tracker entering a hard stretch
    // from the far side, already locked on, recovers real observations there.
    // The retries already failed on these same images, so they are not repeated.
    for (let end = frames.length - 1; end >= 0; end -= 1) {
      if (frames[end].valid) continue;
      let begin = end;
      while (begin > 0 && !frames[begin - 1].valid) begin -= 1;
      let from = end + 1 < frames.length ? anchors[end + 1] : undefined;
      let fromTime = end + 1 < frames.length ? frames[end + 1].rawTime : 0;
      if (from && centers[end + 1]) {
        await forget();
        await infer((await prepare(end + 1, () => centers[end + 1])).view, from, 0);
        for (let index = end, misses = 0; index >= begin && misses < GAP_FILL_MAX_MISSES; index -= 1) {
          if (!centers[index]) { misses += 1; continue; }
          const prepared = await prepare(index, () => centers[index]);
          const kept = frames[index], keptAnchor = anchors[index];
          const result = await inspect(index, prepared, from, Math.abs(fromTime - prepared.actualTime), undefined, false);
          if (result.selected && frames[index].valid) {
            from = result.selected.center;
            fromTime = frames[index].rawTime;
            misses = 0;
          } else {
            frames[index] = kept;
            anchors[index] = keptAnchor;
            misses += 1;
          }
          await yieldToBrowser();
        }
      }
      end = begin;
    }
    for (const frame of frames) if (!frame.poseSelected && frame.warning) warnings.add(frame.warning);
    return frames;
  } finally {
    tracker.close();
    // The caller takes the video back, so no seek may still be under way.
    await upcoming?.catch(() => undefined);
  }
}

interface CropCanvas { canvas: HTMLCanvasElement; context: CanvasRenderingContext2D }
interface ClimberCrop { canvas: HTMLCanvasElement; region: PoseSearchRegion }
/** The climber in one frame, already cropped, so the video may move on. */
interface ClimberView { center: NormalizedPoint; extent: number; crop: ClimberCrop }
interface PreparedFrame { actualTime: number; decodedFrame: ReturnType<typeof readDecodedVideoFrameTime>; view?: ClimberView }

function createCropCanvas(): CropCanvas {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = CLIMBER_CROP_PIXELS;
  const context = canvas.getContext("2d", { alpha: false, willReadFrequently: true });
  if (!context) throw new Error("Center-of-mass analysis could not create a video crop canvas on this device.");
  context.fillStyle = "#808080";
  context.fillRect(0, 0, canvas.width, canvas.height);
  return { canvas, context };
}

function climberCropRegion(video: HTMLVideoElement, center: NormalizedPoint, side: number): PoseSearchRegion {
  const halfWidth = side / 2 / video.videoWidth, halfHeight = side / 2 / video.videoHeight;
  return { left: center.x - halfWidth, top: center.y - halfHeight, right: center.x + halfWidth, bottom: center.y + halfHeight };
}

/** Draws a square around the climber. Area beyond the video stays neutral, so
 * the body keeps its position and scale in the crop near an image edge. */
function renderClimberCrop(
  video: HTMLVideoElement,
  center: NormalizedPoint,
  side: number,
  canvas: HTMLCanvasElement,
  context: CanvasRenderingContext2D,
): PoseSearchRegion {
  const left = center.x * video.videoWidth - side / 2, top = center.y * video.videoHeight - side / 2;
  const sourceLeft = Math.max(0, left), sourceTop = Math.max(0, top);
  const sourceRight = Math.min(video.videoWidth, left + side), sourceBottom = Math.min(video.videoHeight, top + side);
  const scale = canvas.width / side;
  context.fillStyle = "#808080";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  if (sourceRight > sourceLeft && sourceBottom > sourceTop) {
    context.drawImage(video, sourceLeft, sourceTop, sourceRight - sourceLeft, sourceBottom - sourceTop,
      (sourceLeft - left) * scale, (sourceTop - top) * scale,
      (sourceRight - sourceLeft) * scale, (sourceBottom - sourceTop) * scale);
  }
  return climberCropRegion(video, center, side);
}

/** The middle of a crop, enlarged. Taken from the crop itself: reading the video
 * again would cost every frame for a retry few of them need. */
function cropCloseUp({ canvas, region }: ClimberCrop, target: CropCanvas): PoseSearchRegion {
  const inset = (1 - CLIMBER_CROP_RETRY) / 2, width = region.right - region.left, height = region.bottom - region.top;
  target.context.imageSmoothingQuality = "high";
  target.context.drawImage(canvas, canvas.width * inset, canvas.height * inset, canvas.width * CLIMBER_CROP_RETRY,
    canvas.height * CLIMBER_CROP_RETRY, 0, 0, target.canvas.width, target.canvas.height);
  return { left: region.left + width * inset, top: region.top + height * inset, right: region.right - width * inset, bottom: region.bottom - height * inset };
}

const BODY_EXTENT_LANDMARKS = [0, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28];

type VideoSize = Pick<HTMLVideoElement, "videoWidth" | "videoHeight">;

/** A pose counts only when it sits on the moving body and is body sized. */
export function poseMatchesMotion(
  landmarks: NormalizedLandmark[],
  center: NormalizedPoint,
  extentPixels: number,
  video: VideoSize,
): boolean {
  return poseMotionOffset(landmarks, center, extentPixels, video) < CLIMBER_POSE_OFFSET_RATIO;
}

/** Distance of the pose's mass from the moving body, in climber extents.
 * Infinite for a pose that could not be this climber at any position. */
function poseMotionOffset(landmarks: NormalizedLandmark[], center: NormalizedPoint, extentPixels: number, video: VideoSize): number {
  const visible = BODY_EXTENT_LANDMARKS.map(index => landmarks[index]).filter(usableAnchor);
  if (visible.length < 5) return Infinity;
  const xs = visible.map(landmark => landmark.x * video.videoWidth), ys = visible.map(landmark => landmark.y * video.videoHeight);
  const size = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
  if (size < extentPixels * 0.3 || size > extentPixels * 1.35) return Infinity;
  const com = computeImageCom(toStoredLandmarks(landmarks), MOTION_MATCH_SETTINGS).point;
  return com
    ? Math.hypot((com.x - center.x) * video.videoWidth / extentPixels,
      (com.y - center.y) * video.videoHeight / extentPixels + CLIMBER_MASS_ABOVE_MOTION)
    : Infinity;
}
const MOTION_MATCH_SETTINGS: BiomechanicsSettings = { ...DEFAULT_BIOMECHANICS_SETTINGS, minVisibility: 0.2, minMassCoverage: 0.5 };

function buildPoseFrame(run: PoseTrackingRun, sample: {
  actualTime: number;
  decodedFrame: ReturnType<typeof readDecodedVideoFrameTime>;
  landmarks: PoseLandmarkPoint[];
  candidateCount: number;
  rejection?: string;
}): BiomechanicsFrame {
  const { landmarks, candidateCount } = sample;
  const imageEstimate = computeImageCom(landmarks, run.settings);
  const wallEstimate = computeWallCom(landmarks, run.matrix, run.settings);
  const valid = Boolean(imageEstimate.point && wallEstimate.point);
  const massCoverage = Math.min(imageEstimate.massCoverage, wallEstimate.massCoverage);
  return {
    rawTime: roundMetric(sample.actualTime),
    climbTime: roundMetric(sample.actualTime - run.startRawTime),
    decodedFrameRawTime: sample.decodedFrame?.mediaTime,
    sourceFrameDurationSeconds: sample.decodedFrame?.durationSeconds,
    poseDetected: candidateCount > 0,
    poseSelected: landmarks.length > 0,
    poseCandidateCount: candidateCount,
    landmarks,
    imageCom: imageEstimate.point,
    wallCom: wallEstimate.point,
    massCoverage: roundMetric(massCoverage),
    meanVisibility: roundMetric(Math.min(imageEstimate.meanVisibility, wallEstimate.meanVisibility)),
    valid,
    warning: !landmarks.length
      ? candidateCount
        ? sample.rejection ?? "A person was found but could not be safely associated with the climber."
        : "No person was detected in the current wall search region."
      : !valid
        ? `Insufficient visible body mass (${Math.round(massCoverage * 100)}%).`
        : undefined,
  };
}

/** Model-only search, used when motion cannot isolate the climber. */
async function trackBySearch(run: PoseTrackingRun): Promise<BiomechanicsFrame[]> {
  const { video, times, settings, calibration, identityZone, seed, warnings, check, onFrame } = run;
  const landmarker = await run.createTracker(2);
  const frames: BiomechanicsFrame[] = [];
  let previousCenter: NormalizedPoint | undefined = seed?.center;
  let previousCenterTime: number | undefined = seed?.rawTime;
  let highestTrackedY: number | undefined = seed?.center.y;
  let missedFrames = 0;
  let lastInferenceTimestamp = -1;
  const cropCanvas = document.createElement("canvas");
  // Prefer a consistent software raster path for fractional video crops.
  // Default canvas resampling varied across otherwise identical repeated passes.
  const cropContext = cropCanvas.getContext("2d", { alpha: false, willReadFrequently: true });
  try {
    if (!cropContext) {
      throw new Error("Center-of-mass analysis could not create a video crop canvas on this device.");
    }
    for (let index = 0; index < times.length; index += 1) {
      check();
      const requestedTime = times[index];
      await seekTo(video, requestedTime);
      check();
      const actualTime = video.currentTime;
      const decodedFrame = readDecodedVideoFrameTime(video);
      const searchRegion = buildPoseSearchRegion(
        calibration,
        identityZone,
        previousCenter,
        poseRecoveryStep(index, settings.sampleFps),
        poseRecoveryStep(missedFrames, settings.sampleFps),
      );
      renderPoseCrop(video, searchRegion, cropCanvas, cropContext);
      lastInferenceTimestamp = nextPoseInferenceTimestamp(requestedTime, lastInferenceTimestamp);
      let detectedLandmarks = mapPoseCandidatesFromRegion(
        await landmarker.detect(cropCanvas, lastInferenceTimestamp),
        searchRegion,
      );
      const elapsedSincePrevious = previousCenterTime === undefined
        ? 0
        : Math.max(0, actualTime - previousCenterTime);
      let selection = selectTrackedPose(
        detectedLandmarks,
        identityZone,
        previousCenter,
        elapsedSincePrevious,
        calibration,
        highestTrackedY,
      );
      // A tight crop can either miss the climber entirely or see only a nearby
      // partial/person candidate that identity matching rejects. Retry both
      // cases on the same decoded frame at a wider scale. Every inference gets
      // a strictly increasing VIDEO timestamp.
      if (!selection.selected) {
        const recoveryRegion = buildPoseRecoverySearchRegion(
          searchRegion,
          calibration,
          previousCenter,
        );
        if (!regionsEqual(searchRegion, recoveryRegion)) {
          renderPoseCrop(video, recoveryRegion, cropCanvas, cropContext);
          lastInferenceTimestamp = nextPoseInferenceTimestamp(requestedTime, lastInferenceTimestamp);
          const recoveryLandmarks = mapPoseCandidatesFromRegion(
            await landmarker.detect(cropCanvas, lastInferenceTimestamp),
            recoveryRegion,
          );
          const recoverySelection = selectTrackedPose(
            recoveryLandmarks,
            identityZone,
            previousCenter,
            elapsedSincePrevious,
            calibration,
            highestTrackedY,
          );
          if (recoverySelection.selected || !detectedLandmarks.length) {
            detectedLandmarks = recoveryLandmarks;
            selection = recoverySelection;
          }
        }
      }
      if (selection.warning) {
        warnings.add(selection.warning);
      }

      const landmarks = selection.selected ? toStoredLandmarks(selection.selected.landmarks) : [];
      if (selection.selected) {
        previousCenter = selection.selected.center;
        previousCenterTime = actualTime;
        highestTrackedY = highestTrackedY === undefined
          ? selection.selected.center.y
          : Math.min(highestTrackedY, selection.selected.center.y);
        missedFrames = 0;
      } else {
        missedFrames += 1;
      }
      frames.push(buildPoseFrame(run, {
        actualTime, decodedFrame, landmarks, candidateCount: detectedLandmarks.length, rejection: selection.warning,
      }));

      onFrame(index + 1);
      await yieldToBrowser();
    }
    return frames;
  } finally {
    landmarker.close();
  }
}

export function validatePoseTrackingSeed(
  seed: AnalyzePoseVideoOptions["trackingSeed"],
  startRawTime: number,
  calibration: WallCalibration,
): AnalyzePoseVideoOptions["trackingSeed"] {
  if (!seed || !Number.isFinite(startRawTime) || !Number.isFinite(seed.rawTime) || seed.rawTime > startRawTime + 0.001 ||
      startRawTime - seed.rawTime > 0.3 || !Number.isFinite(seed.center?.x) || !Number.isFinite(seed.center?.y) ||
      seed.center.x < 0 || seed.center.x > 1 || seed.center.y < 0 || seed.center.y > 1 ||
      !poseAnchorInsideLaneCorridor(seed.center, calibration)) return undefined;
  return { center: { ...seed.center }, rawTime: seed.rawTime };
}

function validateAnalysisInput(
  video: HTMLVideoElement,
  startRawTime: number,
  endRawTime: number,
  settings: BiomechanicsSettings,
): void {
  if (!Number.isFinite(video.duration) || video.duration <= 0 || video.videoWidth <= 0 || video.videoHeight <= 0) {
    throw new Error("Load a video and wait for its metadata before running biomechanics.");
  }
  if (!Number.isFinite(startRawTime) || !Number.isFinite(endRawTime) || startRawTime < 0 || endRawTime <= startRawTime) {
    throw new Error("Biomechanics end time must be after its start time.");
  }
  if (endRawTime > video.duration + 0.001) {
    throw new Error("Biomechanics range extends beyond the video duration.");
  }
  if (![5, 10, 15].includes(settings.sampleFps)) {
    throw new Error("Choose a supported biomechanics sample rate: 5, 10, or 15 fps.");
  }
  if (settings.minMassCoverage < 0.7 || settings.minMassCoverage > 1) {
    throw new Error("Minimum visible body mass must stay between 70% and 100%.");
  }
}

export interface PoseSelectionResult {
  selected?: { landmarks: NormalizedLandmark[]; center: NormalizedPoint };
  warning?: string;
}

export function selectTrackedPose(
  candidates: NormalizedLandmark[][],
  identityZone?: NormalizedZone,
  previousCenter?: NormalizedPoint,
  elapsedSincePrevious = 0,
  calibration?: WallCalibration,
  highestTrackedY?: number,
): PoseSelectionResult {
  const anchored = candidates
    .map((landmarks) => ({ landmarks, center: poseAnchor(landmarks) }))
    .filter((candidate): candidate is { landmarks: NormalizedLandmark[]; center: NormalizedPoint } =>
      Boolean(candidate.center && candidate.center.x >= 0 && candidate.center.x <= 1 &&
        candidate.center.y >= 0 && candidate.center.y <= 1));
  if (!anchored.length) {
    return { warning: "No pose with a usable hip or shoulder anchor inside the image was detected." };
  }

  // Calibration describes the selected 3 m lane, not the whole two-lane
  // wall. Keep that lane as a permanent identity constraint after the start
  // crop has established the athlete. Recovery crops intentionally widen to
  // find a missed climber, so filtering anchors here is what prevents a person
  // in the neighboring lane from taking over after a gap. The caller retains
  // the unfiltered candidate array for poseDetected/poseCandidateCount.
  const laneCandidates = calibration
    ? anchored.filter((candidate) => poseAnchorInsideLaneCorridor(candidate.center, calibration))
    : anchored;
  if (!laneCandidates.length) {
    return { warning: "Pose was rejected because every detected person was outside the selected climbing lane." };
  }

  const scored = laneCandidates
    .map((candidate) => ({
      ...candidate,
      score: previousCenter ? pointDistance(candidate.center, previousCenter) : 0,
    }))
    .sort((left, right) => left.score - right.score);

  if (previousCenter) {
    const maxDistance = clampNumber(0.12 + elapsedSincePrevious * 0.45, 0.12, 0.4);
    const backtrackLimit = highestTrackedY === undefined
      ? Number.POSITIVE_INFINITY
      : highestTrackedY + verticalIdentityBacktrackAllowance(calibration);
    const plausible = scored.filter((candidate) =>
      candidate.score <= maxDistance &&
      candidate.center.y <= backtrackLimit &&
      (!calibration || plausibleLaneContinuity(previousCenter, candidate.center, elapsedSincePrevious, calibration))
    );
    if (!plausible.length) {
      return { warning: "Pose was rejected because no detection plausibly matched the tracked climber." };
    }
    if (plausible.length > 1 && plausible[1].score - plausible[0].score < Math.max(0.025, plausible[0].score * 0.35)) {
      // Pose Landmarker can briefly return two nearly overlapping candidates
      // for one athlete. Once identity is established, retaining the closest
      // very-near match is safer than dropping the frame and losing the moving
      // crop. Still reject genuinely ambiguous candidates farther away so a
      // bystander cannot take over the track after a gap.
      const continuityLockDistance = Math.min(0.06, maxDistance * 0.5);
      if (plausible[0].score <= continuityLockDistance) {
        return { selected: plausible[0] };
      }
      return { warning: "Pose was rejected because two people were equally plausible identity matches." };
    }
    return { selected: plausible[0] };
  }

  if (!identityZone) {
    return scored.length === 1
      ? { selected: scored[0] }
      : { warning: "Multiple people were detected without a Start Body Zone, so no athlete was selected." };
  }

  const zoneCenter = {
    x: (identityZone.x1 + identityZone.x2) / 2,
    y: (identityZone.y1 + identityZone.y2) / 2,
  };
  const inZone = scored.filter((candidate) => insideZone(candidate.center, identityZone));
  if (inZone.length === 1) {
    return { selected: inZone[0] };
  }
  if (inZone.length > 1) {
    return { warning: "More than one person anchor was inside the Start Body Zone, so identity was ambiguous." };
  }
  const byZoneDistance = scored
    .map((candidate) => ({ ...candidate, zoneDistance: pointDistance(candidate.center, zoneCenter) }))
    .sort((left, right) => left.zoneDistance - right.zoneDistance);
  const zoneDiagonal = Math.hypot(identityZone.x2 - identityZone.x1, identityZone.y2 - identityZone.y1);
  // A slightly tight body zone may place the intended torso just outside its
  // edges. Keep the existing proximity allowance, but require a unique match.
  // A sole distant bystander must not bypass a user's explicit selection, and
  // two nearby people must not acquire identity merely by detector array order.
  const nearZone = byZoneDistance.filter((candidate) =>
    candidate.zoneDistance <= Math.max(0.1, zoneDiagonal * 0.75));
  if (nearZone.length === 1) {
    return { selected: nearZone[0], warning: "Initial pose was near, but not inside, the Start Body Zone." };
  }
  if (nearZone.length > 1) {
    return { warning: "More than one person anchor was near the Start Body Zone, so identity was ambiguous." };
  }
  return { warning: "No detected person matched the Start Body Zone." };
}

function poseAnchor(landmarks: NormalizedLandmark[]): NormalizedPoint | undefined {
  const leftHip = landmarks[23];
  const rightHip = landmarks[24];
  if (usableAnchor(leftHip) && usableAnchor(rightHip)) {
    return { x: (leftHip.x + rightHip.x) / 2, y: (leftHip.y + rightHip.y) / 2 };
  }
  const leftShoulder = landmarks[11];
  const rightShoulder = landmarks[12];
  if (usableAnchor(leftShoulder) && usableAnchor(rightShoulder)) {
    return { x: (leftShoulder.x + rightShoulder.x) / 2, y: (leftShoulder.y + rightShoulder.y) / 2 };
  }
  // At the distant upper wall MediaPipe often loses one side of the torso
  // while the other shoulder and hip remain stable. Keep the moving crop on
  // that athlete; the stricter COM mass check still decides whether the frame
  // is good enough for metrics.
  const visibleShoulders = [leftShoulder, rightShoulder].filter(usableAnchor);
  const visibleHips = [leftHip, rightHip].filter(usableAnchor);
  const partialTorso = [...visibleShoulders, ...visibleHips];
  if (visibleShoulders.length && visibleHips.length && partialTorso.length >= 2) {
    return {
      x: meanCoordinate(partialTorso, "x"),
      y: meanCoordinate(partialTorso, "y"),
    };
  }
  return undefined;
}

function meanCoordinate(landmarks: NormalizedLandmark[], axis: "x" | "y"): number {
  return landmarks.reduce((sum, landmark) => sum + landmark[axis], 0) / landmarks.length;
}

function usableAnchor(landmark?: NormalizedLandmark): landmark is NormalizedLandmark {
  return Boolean(landmark && Number.isFinite(landmark.x) && Number.isFinite(landmark.y) && landmark.visibility >= 0.2);
}

function toStoredLandmarks(landmarks: NormalizedLandmark[]): PoseLandmarkPoint[] {
  return landmarks.flatMap((landmark, index) => {
    if (!Number.isFinite(landmark.x) || !Number.isFinite(landmark.y) || !Number.isFinite(landmark.visibility)) {
      return [];
    }
    return [{
      index,
      x: roundMetric(landmark.x),
      y: roundMetric(landmark.y),
      z: roundMetric(Number.isFinite(landmark.z) ? landmark.z : 0),
      visibility: roundMetric(landmark.visibility),
    }];
  });
}

function insideZone(point: NormalizedPoint, zone: NormalizedZone): boolean {
  const left = Math.min(zone.x1, zone.x2);
  const right = Math.max(zone.x1, zone.x2);
  const top = Math.min(zone.y1, zone.y2);
  const bottom = Math.max(zone.y1, zone.y2);
  return point.x >= left && point.x <= right && point.y >= top && point.y <= bottom;
}

function pointDistance(left: NormalizedPoint, right: NormalizedPoint): number {
  return Math.hypot(left.x - right.x, left.y - right.y);
}

export function buildPoseSampleTimes(start: number, end: number, fps: number): number[] {
  return sampleFramesInRange(start, end, fps).filter((time) => time <= end + 1e-7);
}

export async function loadVerifiedModel(signal?: AbortSignal): Promise<Uint8Array> {
  try {
    return await verifiedPoseModelCache.load({
      url: assetUrl(MODEL_RELATIVE_PATH),
      expectedBytes: MODEL_EXPECTED_BYTES,
      sha256: MODEL_SHA256,
    }, signal);
  } catch (error) {
    if (signal?.aborted || (error instanceof DOMException && error.name === "AbortError")) {
      throw new PoseAnalysisCancelledError();
    }
    throw error;
  }
}

export interface PoseSearchRegion {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface PoseCropRaster {
  sourceX: number;
  sourceY: number;
  sourceWidth: number;
  sourceHeight: number;
  outputWidth: number;
  outputHeight: number;
}

/**
 * Converts a normalized search region into the source and destination pixels
 * used by drawImage. Keeping this separate makes the crop math deterministic
 * and prevents unnecessarily large temporary canvases on high-resolution
 * phone videos.
 */
export function buildPoseCropRaster(
  videoWidth: number,
  videoHeight: number,
  region: PoseSearchRegion,
  maxOutputDimension = 768,
): PoseCropRaster {
  if (videoWidth <= 0 || videoHeight <= 0 || maxOutputDimension <= 0) {
    throw new Error("Pose crop dimensions must be positive.");
  }
  const left = clampNumber(region.left, 0, 1);
  const top = clampNumber(region.top, 0, 1);
  const right = clampNumber(region.right, 0, 1);
  const bottom = clampNumber(region.bottom, 0, 1);
  if (right <= left || bottom <= top) {
    throw new Error("Pose crop region must have a positive width and height.");
  }

  const sourceWidth = (right - left) * videoWidth;
  const sourceHeight = (bottom - top) * videoHeight;
  // Very small high-wall crops are often below the detector's useful input
  // size on preview-resolution video elements. Upscaling cannot invent source
  // detail, but it prevents MediaPipe from doing its first pose proposal on a
  // tiny canvas. Keep the short edge at least 192 px when the output cap allows
  // it, while retaining the existing 768 px memory ceiling.
  const maximumScale = maxOutputDimension / Math.max(sourceWidth, sourceHeight);
  const minimumUsefulScale = 192 / Math.min(sourceWidth, sourceHeight);
  const outputScale = Math.min(maximumScale, Math.max(1, minimumUsefulScale));
  return {
    sourceX: left * videoWidth,
    sourceY: top * videoHeight,
    sourceWidth,
    sourceHeight,
    outputWidth: Math.max(1, Math.round(sourceWidth * outputScale)),
    outputHeight: Math.max(1, Math.round(sourceHeight * outputScale)),
  };
}

/** Maps landmarks normalized to a cropped canvas back into full-video space. */
export function mapPoseLandmarksFromRegion(
  landmarks: NormalizedLandmark[],
  region: PoseSearchRegion,
): NormalizedLandmark[] {
  const width = region.right - region.left;
  const height = region.bottom - region.top;
  return landmarks.map((landmark) => ({
    ...landmark,
    x: region.left + landmark.x * width,
    y: region.top + landmark.y * height,
    // MediaPipe's landmark depth uses approximately the same normalized scale
    // as x, so convert it to the full-frame x scale as well.
    z: landmark.z * width,
  }));
}

export function nextPoseInferenceTimestamp(requestedRawTime: number, previousTimestamp: number): number {
  return Math.max(Math.round(requestedRawTime * 1000), Math.floor(previousTimestamp) + 1);
}

function mapPoseCandidatesFromRegion(
  candidates: NormalizedLandmark[][],
  region: PoseSearchRegion,
): NormalizedLandmark[][] {
  return candidates.map((landmarks) => mapPoseLandmarksFromRegion(landmarks, region));
}

function renderPoseCrop(
  video: HTMLVideoElement,
  region: PoseSearchRegion,
  canvas: HTMLCanvasElement,
  context: CanvasRenderingContext2D,
): void {
  const raster = buildPoseCropRaster(video.videoWidth, video.videoHeight, region);
  if (canvas.width !== raster.outputWidth || canvas.height !== raster.outputHeight) {
    canvas.width = raster.outputWidth;
    canvas.height = raster.outputHeight;
  }
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(
    video,
    raster.sourceX,
    raster.sourceY,
    raster.sourceWidth,
    raster.sourceHeight,
    0,
    0,
    raster.outputWidth,
    raster.outputHeight,
  );
}

/**
 * Recovery was tuned at 5 fps. Express its counters in the same elapsed-time
 * units at every supported sample rate so 15 fps cannot sweep past the athlete
 * three times as fast after a missed detection. Inference still runs at the
 * requested sample rate; only the search schedule uses this common cadence.
 */
export function poseRecoveryStep(frameCount: number, sampleFps: number): number {
  if (!Number.isFinite(frameCount) || frameCount < 0 || !Number.isFinite(sampleFps) || sampleFps <= 0) {
    return 0;
  }
  return Math.floor(frameCount * 5 / sampleFps + 1e-9);
}

/**
 * Keeps the athlete large enough for the on-device detector; whole-frame
 * inference can reduce a climber on a 15 m wall to only a few detector pixels.
 * sampleIndex and missedFrames are recovery steps at a shared 5 Hz cadence.
 */
export function buildPoseSearchRegion(
  calibration: WallCalibration,
  identityZone?: NormalizedZone,
  previousCenter?: NormalizedPoint,
  sampleIndex = 0,
  missedFrames = 0,
): PoseSearchRegion {
  const xs = calibration.corners.map((corner) => corner.image.x);
  const ys = calibration.corners.map((corner) => corner.image.y);
  const wallLeft = Math.min(...xs);
  const wallRight = Math.max(...xs);
  const wallTop = Math.min(...ys);
  const wallBottom = Math.max(...ys);
  const wallHeight = Math.max(0.12, wallBottom - wallTop);
  let centerX = (wallLeft + wallRight) / 2;
  let centerY: number;
  let cropWidth: number;
  let cropHeight: number;

  if (previousCenter) {
    centerX = previousCenter.x;
    centerY = previousCenter.y;
    const baseSize = poseCropSizeAtY(calibration, centerY, wallHeight);
    cropWidth = baseSize.width;
    cropHeight = baseSize.height;

    if (missedFrames < 4) {
      // A crop centered on the last hip position leaves too little room in the
      // direction a speed climber is actually travelling. This is most costly
      // in the upper half, where the athlete is small and one missed proposal
      // can make a wider retry prefer the larger person below. Lead the crop
      // upward, progressively more after a miss, while retaining the previous
      // anchor well inside the crop for pauses and normal body compression.
      const wallProgress = clampNumber((wallBottom - previousCenter.y) / wallHeight, 0, 1);
      const upwardLeadRatio = clampNumber(
        0.06 + wallProgress * 0.1 + missedFrames * 0.07,
        0.06,
        0.32,
      );
      centerY -= cropHeight * upwardLeadRatio;
      const continuityExpansion = 1 + missedFrames * 0.18;
      cropWidth = Math.min(0.82, cropWidth * continuityExpansion);
      cropHeight = Math.min(0.58, cropHeight * continuityExpansion);
    } else {
      // Never throw an established high-wall track back to the floor. Search
      // locally around, and mostly above, its last reliable anchor. Each full
      // pass shifts farther upward while modestly widening the crop.
      const recoveryStep = missedFrames - 4;
      const localScan = LOCAL_TRACK_RECOVERY_PATTERN[recoveryStep % LOCAL_TRACK_RECOVERY_PATTERN.length];
      const recoveryCycle = Math.floor(recoveryStep / LOCAL_TRACK_RECOVERY_PATTERN.length);
      centerX += localScan.x * cropWidth;
      centerY += (localScan.y - recoveryCycle * 0.55) * cropHeight;
      const recoveryExpansion = clampNumber(1.25 + recoveryCycle * 0.18, 1.25, 1.75);
      cropWidth = Math.min(0.84, cropWidth * recoveryExpansion);
      cropHeight = Math.min(0.6, cropHeight * recoveryExpansion);
    }
  } else if (!previousCenter && identityZone && missedFrames < 2) {
    centerX = (identityZone.x1 + identityZone.x2) / 2;
    const identityHeight = Math.abs(identityZone.y2 - identityZone.y1);
    centerY = Math.max(identityZone.y1, identityZone.y2) - identityHeight * 0.4;
    const baseSize = poseCropSizeAtY(calibration, centerY, wallHeight);
    cropWidth = baseSize.width;
    cropHeight = baseSize.height;
    // Keep the athlete large enough for MediaPipe. The previous 2.2x zone
    // expansion could turn an automatic body zone into a near-full-frame crop.
    cropWidth = Math.max(cropWidth, Math.abs(identityZone.x2 - identityZone.x1) * 1.25);
    cropHeight = Math.max(cropHeight, identityHeight * 1.35);
  } else {
    // After two misses, stop retrying the identical start crop. Expand and
    // scan bottom-to-top so an initially hidden climber can still be acquired.
    const recoveryStep = Math.max(0, missedFrames - (identityZone ? 2 : 0));
    const scanStep = identityZone ? recoveryStep : sampleIndex;
    const scanIndex = scanStep % 5;
    const expansion = clampNumber(1 + recoveryStep * 0.18, 1, 1.65);
    const bottomSize = poseCropSizeAtY(calibration, wallBottom, wallHeight);
    const usableTravel = Math.max(0, wallHeight - bottomSize.height);
    centerY = wallBottom - bottomSize.height / 2 - usableTravel * (scanIndex / 4);
    const laneAtScan = laneGeometryAtY(calibration, centerY);
    const baseSize = poseCropSizeAtY(calibration, centerY, wallHeight);
    cropWidth = baseSize.width;
    cropHeight = baseSize.height;
    if (identityZone) {
      centerX = laneAtScan.centerX;
      cropWidth = Math.max(cropWidth, Math.abs(identityZone.x2 - identityZone.x1) * 1.35);
      cropHeight = Math.max(cropHeight, Math.abs(identityZone.y2 - identityZone.y1) * 1.45);
    } else {
      centerX = laneAtScan.centerX;
    }
    cropWidth = Math.min(0.86, cropWidth * expansion);
    cropHeight = Math.min(0.64, cropHeight * expansion);
  }

  return fitRegion(centerX, centerY, cropWidth, cropHeight);
}

const LOCAL_TRACK_RECOVERY_PATTERN: ReadonlyArray<NormalizedPoint> = [
  { x: 0, y: -0.25 },
  { x: -0.2, y: -0.65 },
  { x: 0.2, y: -0.65 },
  { x: 0, y: -1.05 },
  { x: -0.3, y: 0.2 },
  { x: 0.3, y: 0.2 },
];

/**
 * Estimates the selected lane's apparent width at a video y-coordinate. The
 * standardized wall narrows toward the top in portrait recordings, so using
 * the full bottom width there makes the athlete too small for pose inference.
 */
function laneGeometryAtY(
  calibration: WallCalibration,
  y: number,
): { centerX: number; width: number; perspectiveScale: number } {
  const bottomLeft = calibration.corners.find((corner) => corner.id === "bottomLeft") ?? calibration.corners[0];
  const bottomRight = calibration.corners.find((corner) => corner.id === "bottomRight") ?? calibration.corners[1];
  const topRight = calibration.corners.find((corner) => corner.id === "topRight") ?? calibration.corners[2];
  const topLeft = calibration.corners.find((corner) => corner.id === "topLeft") ?? calibration.corners[3];
  // Interpolate each side independently. Automatic calibrations are often
  // slightly skewed trapezoids, so a single average y-progress can move the
  // lane boundary toward the neighboring athlete near the top.
  const leftX = interpolateEdgeXAtY(bottomLeft.image, topLeft.image, y);
  const rightX = interpolateEdgeXAtY(bottomRight.image, topRight.image, y);
  const bottomWidth = Math.max(0.05, Math.abs(bottomRight.image.x - bottomLeft.image.x));
  const width = Math.max(0.04, Math.abs(rightX - leftX));
  return {
    centerX: (leftX + rightX) / 2,
    width,
    perspectiveScale: clampNumber(width / bottomWidth, 0.45, 1.15),
  };
}

function interpolateEdgeXAtY(bottom: NormalizedPoint, top: NormalizedPoint, y: number): number {
  const denominator = bottom.y - top.y;
  const progress = Math.abs(denominator) < 1e-6
    ? 0.5
    : clampNumber((bottom.y - y) / denominator, 0, 1);
  return bottom.x + (top.x - bottom.x) * progress;
}

export interface PoseLaneCorridor {
  left: number;
  right: number;
}

/**
 * Returns the selected lane's horizontal anchor corridor at a given image y.
 * The proportional margin shrinks with perspective near the wall top. A small
 * fixed floor absorbs pose jitter and approximate-calibration error without
 * extending far enough to include the center of the neighboring lane.
 */
export function poseLaneCorridorAtY(
  calibration: WallCalibration,
  y: number,
): PoseLaneCorridor {
  const lane = laneGeometryAtY(calibration, y);
  if (calibration.source === "automatic-approximate") {
    // The inferred lane's inner edge is the physical divider between the two
    // speed lanes. A large symmetric error margin there overlaps the adjacent
    // lane and lets its athlete become a legal identity candidate. Keep the
    // generous tolerance at the outside wall edge, but only a small pose-jitter
    // allowance at the shared boundary.
    const outsideMargin = Math.max(0.012, lane.width * 0.28);
    const sharedBoundaryMargin = Math.max(0.008, lane.width * 0.08);
    const reason = calibration.reason?.toLowerCase() ?? "";
    const selectedLeftLane = reason.includes("left-lane")
      ? true
      : reason.includes("right-lane")
        ? false
        : lane.centerX < 0.5;
    return selectedLeftLane
      ? {
          left: clampNumber(lane.centerX - lane.width / 2 - outsideMargin, 0, 1),
          right: clampNumber(lane.centerX + lane.width / 2 + sharedBoundaryMargin, 0, 1),
        }
      : {
          left: clampNumber(lane.centerX - lane.width / 2 - sharedBoundaryMargin, 0, 1),
          right: clampNumber(lane.centerX + lane.width / 2 + outsideMargin, 0, 1),
        };
  }

  const margin = Math.max(0.012, lane.width * 0.22);
  return {
    left: clampNumber(lane.centerX - lane.width / 2 - margin, 0, 1),
    right: clampNumber(lane.centerX + lane.width / 2 + margin, 0, 1),
  };
}

function poseAnchorInsideLaneCorridor(
  anchor: NormalizedPoint,
  calibration: WallCalibration,
): boolean {
  const corridor = poseLaneCorridorAtY(calibration, anchor.y);
  return anchor.x >= corridor.left && anchor.x <= corridor.right;
}

function plausibleLaneContinuity(
  previous: NormalizedPoint,
  candidate: NormalizedPoint,
  elapsedSeconds: number,
  calibration: WallCalibration,
): boolean {
  const previousCorridor = poseLaneCorridorAtY(calibration, previous.y);
  const candidateCorridor = poseLaneCorridorAtY(calibration, candidate.y);
  const corridorSpan = Math.max(
    previousCorridor.right - previousCorridor.left,
    candidateCorridor.right - candidateCorridor.left,
  );
  // At normal sample intervals this blocks a discontinuous sideways teleport.
  // After a real detection gap, the allowance grows until the athlete can
  // legitimately traverse the full selected lane, but never beyond it.
  const timeAllowance = 0.065 + Math.max(0, elapsedSeconds) * 0.3;
  return Math.abs(candidate.x - previous.x) <= Math.min(corridorSpan, timeAllowance);
}

/**
 * A speed climber's hip can dip during compression, but it should not jump a
 * large distance back down the wall after already reaching a higher point.
 * Keeping this allowance independent of the detection-gap duration prevents a
 * slower neighboring athlete from eventually becoming plausible just because
 * the intended climber was missed for several frames.
 */
function verticalIdentityBacktrackAllowance(calibration?: WallCalibration): number {
  if (!calibration) {
    return 0.085;
  }
  const ys = calibration.corners.map((corner) => corner.image.y);
  const wallHeight = Math.max(0.12, Math.max(...ys) - Math.min(...ys));
  // This also absorbs the occasional shoulder-to-hip anchor transition when
  // the distant athlete's hips become visible again on the next frame.
  return clampNumber(wallHeight * 0.09, 0.065, 0.09);
}

function poseCropSizeAtY(
  calibration: WallCalibration,
  y: number,
  wallHeight: number,
): { width: number; height: number } {
  const lane = laneGeometryAtY(calibration, y);
  return {
    width: clampNumber(lane.width * 1.4, 0.2, 0.68),
    height: clampNumber(wallHeight * 0.34 * lane.perspectiveScale, 0.18, 0.5),
  };
}

export function expandPoseSearchRegion(region: PoseSearchRegion, factor: number): PoseSearchRegion {
  const centerX = (region.left + region.right) / 2;
  const centerY = (region.top + region.bottom) / 2;
  const width = Math.min(0.94, (region.right - region.left) * Math.max(1, factor));
  const height = Math.min(0.82, (region.bottom - region.top) * Math.max(1, factor));
  return fitRegion(centerX, centerY, width, height);
}

/**
 * Builds the same-frame retry crop after a tight tracking crop did not produce
 * a safe identity match. In the upper wall the likely target is above the last
 * anchor, while a second climber is commonly below it. Biasing the retry upward
 * keeps the small target prominent instead of centering the larger neighbor.
 */
export function buildPoseRecoverySearchRegion(
  region: PoseSearchRegion,
  calibration: WallCalibration,
  previousCenter?: NormalizedPoint,
): PoseSearchRegion {
  if (!previousCenter) {
    return expandPoseSearchRegion(region, 1.55);
  }

  const ys = calibration.corners.map((corner) => corner.image.y);
  const wallTop = Math.min(...ys);
  const wallBottom = Math.max(...ys);
  const wallHeight = Math.max(0.12, wallBottom - wallTop);
  const wallProgress = clampNumber((wallBottom - previousCenter.y) / wallHeight, 0, 1);
  if (wallProgress < 0.32) {
    return expandPoseSearchRegion(region, 1.55);
  }

  const width = region.right - region.left;
  const height = region.bottom - region.top;
  const centerX = (region.left + region.right) / 2;
  const centerY = (region.top + region.bottom) / 2 - height * (0.12 + wallProgress * 0.08);
  return fitRegion(
    centerX,
    centerY,
    Math.min(0.82, width * 1.35),
    Math.min(0.62, height * 1.4),
  );
}

function regionsEqual(left: PoseSearchRegion, right: PoseSearchRegion): boolean {
  return Math.abs(left.left - right.left) < 1e-6 &&
    Math.abs(left.top - right.top) < 1e-6 &&
    Math.abs(left.right - right.right) < 1e-6 &&
    Math.abs(left.bottom - right.bottom) < 1e-6;
}

function fitRegion(centerX: number, centerY: number, width: number, height: number): PoseSearchRegion {
  const safeWidth = clampNumber(width, 0.1, 1);
  const safeHeight = clampNumber(height, 0.1, 1);
  const left = clampNumber(centerX - safeWidth / 2, 0, 1 - safeWidth);
  const top = clampNumber(centerY - safeHeight / 2, 0, 1 - safeHeight);
  return {
    left,
    top,
    right: left + safeWidth,
    bottom: top + safeHeight,
  };
}

function assetUrl(relativePath: string): string {
  return resolveAppAssetUrl(relativePath, import.meta.env.BASE_URL, document.baseURI || window.location.href);
}

function checkCancelled(isCancelled?: () => boolean, signal?: AbortSignal): void {
  if (isCancelled?.() || signal?.aborted) {
    throw new PoseAnalysisCancelledError();
  }
}

function clampNumber(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function yieldToBrowser(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(() => resolve());
    } else {
      window.setTimeout(resolve, 0);
    }
  });
}

function roundMetric(value: number): number {
  return Math.round(value * 10000) / 10000;
}
