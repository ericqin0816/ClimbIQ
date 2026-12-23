import type { BiomechanicsFrame, BiomechanicsResult, Confidence, WallCalibration, WallPoint } from "../types";
import { buildMetricChunks, REPEATED_COM_FRAME_WARNING } from "./biomechanics";
import { buildMonotonicRouteProgress } from "./routeSplits";
import { holdOnWall } from "./holdPositions";
import { STANDARD_SPEED_HOLDS, type StandardSpeedHoldId } from "./standardSpeedRoute";
import { sourceSampleTime } from "./sourceSampleTiming";

// Forty SVG units per metre on BOTH axes. Plot area is 120 × 600 for 3 × 15 m.
export const WALL_PLOT = { left:40, top:20, width:120, height:600, scale:40 } as const;
export const wallPlotX = (metres: number) => WALL_PLOT.left + Math.max(-0.36,Math.min(3.36,metres))*WALL_PLOT.scale;
export const wallPlotY = (metres: number) => WALL_PLOT.top+WALL_PLOT.height - Math.max(-0.75,Math.min(15.75,metres))*WALL_PLOT.scale;

export function chartMetricChunks(frames: BiomechanicsFrame[], requireSpeed=false) {
  const parts: BiomechanicsFrame[][]=[];
  let current: BiomechanicsFrame[] | undefined;
  for (const frame of frames) {
    if (frame.warning?.includes(REPEATED_COM_FRAME_WARNING)) continue;
    if (!frame.valid || frame.poseSelected===false || !frame.smoothedWallCom ||
        !Number.isFinite(frame.smoothedWallCom.xMeters) || !Number.isFinite(frame.smoothedWallCom.yMeters) ||
        (requireSpeed && !Number.isFinite(frame.speedMps))) { current=undefined; continue; }
    if (!current) { current=[]; parts.push(current); }
    current.push(frame);
  }
  return parts.flatMap(part=>buildMetricChunks(part,requireSpeed));
}

/** Presentation only: never fill tracking gaps, change a speed, or rewrite metrics. */
export function describeSpeedTrace(result: BiomechanicsResult) {
  const start=result.startRawTime, end=result.endRawTime;
  const chunks=chartMetricChunks(result.frames,true);
  const gaps: Array<{startRawTime:number;endRawTime:number}> = [];
  if (![start,end].every(Number.isFinite) || end<=start) return {chunks:[],gaps,coverage:0};
  const intervals=chunks.filter(chunk=>chunk.length>=2).map(chunk=>({
    start:Math.max(start,sourceSampleTime(chunk[0])),
    end:Math.min(end,sourceSampleTime(chunk[chunk.length-1])),
  })).filter(interval=>interval.end>interval.start).sort((a,b)=>a.start-b.start);
  let cursor=start;
  for (const interval of intervals) {
    if (interval.start>cursor) gaps.push({startRawTime:cursor,endRawTime:interval.start});
    cursor=Math.max(cursor,interval.end);
  }
  if (cursor<end) gaps.push({startRawTime:cursor,endRawTime:end});
  const missing=gaps.reduce((sum,gap)=>sum+gap.endRawTime-gap.startRawTime,0);
  return {chunks,gaps,coverage:Math.max(0,Math.min(1,1-missing/(end-start)))};
}

export type WallBandState = "measured" | "partial" | "gap" | "below-start" | "above-finish";
export interface WallBand {
  fromMeters: number; toMeters: number; state: WallBandState;
  /** Share of this band's height seen in continuous tracking. */
  coverage: number;
  trackedSeconds: number;
  /** Upward pace over the tracked part only. Never extrapolated through a gap. */
  paceMps?: number;
  /** First tracked moment in the band, for seeking the video. */
  rawTime?: number;
}
export interface WallStall { startRawTime: number; endRawTime: number; seconds: number; heightMeters: number }
/** Neighbouring bands that each took longer than typical by more than one sample. */
export interface WallStretch { fromMeters: number; toMeters: number; seconds: number; typicalSeconds: number; rawTime?: number }
export interface WallPace {
  bandMeters: number;
  sampleSeconds: number;
  bands: WallBand[];
  typicalPaceMps?: number;
  /** The stretch that cost the most time against the typical pace. Unset when nothing stands out. */
  slowest?: WallStretch;
  /** Every stretch that stands out, including the slowest. */
  slowStretches: WallStretch[];
  fastest?: WallBand;
  stalls: WallStall[];
  /** Height reached at each whole second of the climb, where it was tracked. */
  clock: Array<{ second: number; heightMeters: number }>;
  topMeters?: number;
  /** Where the holds sit in the same metres as the heights above. */
  holds: PlacedHold[];
}
export interface PlacedHold { id: StandardSpeedHoldId; wall: Readonly<WallPoint> }
export const placeHolds = (calibration?: WallCalibration): PlacedHold[] =>
  STANDARD_SPEED_HOLDS.map(({ id }) => ({ id, wall: holdOnWall(id, calibration) }));

/** Time and pace by wall height. Reads tracked samples only; gaps stay gaps. */
export function describeWallPace(result: BiomechanicsResult, calibration?: WallCalibration, wallHeightMeters = 15): WallPace {
  const { startRawTime: start, endRawTime: end } = result;
  const fps = result.settings?.sampleFps;
  const sampleSeconds = Number.isFinite(fps) && fps > 0 ? 1 / fps : 0.2;
  const duration = end - start;
  // A band needs about three samples at an even pace, or its time is mostly rounding.
  const bandMeters = [1, 1.5, 2.5, 3, 5].find(size => duration * size / wallHeightMeters >= 3 * sampleSeconds - 1e-9) ?? 5;
  const samples = buildMonotonicRouteProgress(result.frames.filter(frame => {
    const time = sourceSampleTime(frame);
    return frame.poseSelected !== false && time >= start - 0.05 && time <= end + 1e-9;
  }), wallHeightMeters);
  const count = Math.round(wallHeightMeters / bandMeters);
  const base = samples[0]?.progressMeters ?? 0;
  // The standing start is reaction and launch, not pace on the wall.
  const launched = samples.findIndex(sample => sample.progressMeters >= base + 0.25);
  const height = Array<number>(count).fill(0), time = Array<number>(count).fill(0);
  const first = Array<number | undefined>(count).fill(undefined);
  const pairs: Array<{ from: number; to: number; seconds: number; rise: number; height: number }> = [];
  for (let index = Math.max(1, launched); launched >= 0 && index < samples.length; index += 1) {
    const a = samples[index - 1], b = samples[index];
    const seconds = b.rawTime - a.rawTime, rise = b.progressMeters - a.progressMeters;
    if (a.chunkId !== b.chunkId || seconds <= 0) continue;
    pairs.push({ from: a.rawTime, to: b.rawTime, seconds, rise, height: a.progressMeters });
    const low = bandIndex(a.progressMeters, bandMeters, count), high = bandIndex(b.progressMeters, bandMeters, count);
    for (let band = low; band <= high; band += 1) {
      const covered = Math.max(0, Math.min(b.progressMeters, (band + 1) * bandMeters) - Math.max(a.progressMeters, band * bandMeters));
      const share = rise > 1e-9 ? covered / rise : 1;
      if (share <= 0) continue;
      height[band] += covered; time[band] += seconds * share;
      first[band] ??= a.rawTime + seconds * (rise > 1e-9 ? clamp01((band * bandMeters - a.progressMeters) / rise) : 0);
    }
  }
  const last = samples[samples.length - 1];
  // The hand hits the pad while the centre of mass is still well below 15 m.
  const reachedFinish = Boolean(last && end - last.rawTime <= 1.5 * sampleSeconds);
  const bands = height.map((covered, index): WallBand => {
    const fromMeters = index * bandMeters, toMeters = fromMeters + bandMeters;
    // Height below the starting centre of mass was never climbed.
    const climbable = samples.length ? toMeters - Math.max(fromMeters, Math.min(toMeters, base)) : bandMeters;
    const common = { fromMeters, toMeters, trackedSeconds: time[index], rawTime: first[index] };
    if (samples.length && climbable < bandMeters * 0.4) return { ...common, state: "below-start", coverage: 0 };
    const coverage = clamp01(covered / climbable);
    if (coverage < 0.5 && reachedFinish && last.progressMeters < fromMeters + bandMeters / 2) return { ...common, state: "above-finish", coverage };
    return coverage < 0.5 ? { ...common, state: "gap", coverage }
      : { ...common, state: coverage < 0.9 ? "partial" : "measured", coverage, paceMps: covered / time[index] };
  });
  const ranked = bands.filter(band => band.paceMps !== undefined).sort((a, b) => a.paceMps! - b.paceMps!);
  const typicalPaceMps = ranked.length >= 3 ? (ranked[(ranked.length - 1) >> 1].paceMps! + ranked[ranked.length >> 1].paceMps!) / 2 : undefined;
  const typicalSeconds = typicalPaceMps === undefined ? Infinity : bandMeters / typicalPaceMps;
  const stretches: WallStretch[] = [];
  bands.forEach((band, index) => {
    const seconds = band.paceMps === undefined ? 0 : bandMeters / band.paceMps;
    if (band.state !== "measured" || seconds - typicalSeconds <= sampleSeconds) return;
    const previous = stretches[stretches.length - 1];
    if (previous && previous.toMeters === band.fromMeters && bands[index - 1].state === "measured") {
      previous.toMeters = band.toMeters; previous.seconds += seconds; previous.typicalSeconds += typicalSeconds;
    } else stretches.push({ fromMeters: band.fromMeters, toMeters: band.toMeters, seconds, typicalSeconds, rawTime: band.rawTime });
  });
  const slowest = stretches.sort((a, b) => (b.seconds - b.typicalSeconds) - (a.seconds - a.typicalSeconds))[0];
  const fastest = ranked.length >= 3 ? ranked[ranked.length - 1] : undefined;

  const stalls: WallStall[] = [];
  let open: WallStall | undefined;
  const limit = Math.max(0.2, (typicalPaceMps ?? 0) * 0.3);
  for (const pair of pairs) {
    if (typicalPaceMps === undefined || pair.rise / pair.seconds >= limit) { open = undefined; continue; }
    if (open && Math.abs(open.endRawTime - pair.from) < 1e-6) { open.endRawTime = pair.to; open.seconds = pair.to - open.startRawTime; }
    else { open = { startRawTime: pair.from, endRawTime: pair.to, seconds: pair.seconds, heightMeters: pair.height }; stalls.push(open); }
  }
  const clock: WallPace["clock"] = [];
  for (let second = 1; second < duration; second += 1) {
    const index = samples.findIndex(sample => sample.rawTime >= start + second);
    const b = samples[index], a = samples[index - 1];
    if (!a || !b || a.chunkId !== b.chunkId) continue;
    clock.push({ second, heightMeters: a.progressMeters + (b.progressMeters - a.progressMeters) * clamp01((start + second - a.rawTime) / (b.rawTime - a.rawTime)) });
  }
  return { bandMeters, sampleSeconds, bands, typicalPaceMps, slowest, slowStretches: stretches, fastest, clock,
    // One slow sample is jitter. Two in a row is a pause worth watching.
    stalls: stalls.filter(stall => stall.seconds >= Math.max(0.35, 2 * sampleSeconds - 0.03)).sort((a, b) => b.seconds - a.seconds).slice(0, 3),
    topMeters: samples.length ? samples[samples.length - 1].progressMeters : undefined, holds: placeHolds(calibration) };
}

export interface RunLead { title: string; detail: string; rawTime?: number; tone: "slow" | "even" | "rough" | "none" }

/** The one sentence a climber should read first. Rough evidence never names a slowest stretch. */
export function describeRunLead(pace: WallPace, confidence: { split: Confidence; calibration: Confidence }): RunLead {
  const weak = (value: Confidence) => value === "Low" || value === "None";
  if (pace.typicalPaceMps === undefined) return { tone: "none", title: "Not enough tracking to read your pace.",
    detail: "The charts below show only what was seen. A clearer view of the whole lane will fill them in." };
  if (weak(confidence.calibration)) return { tone: "rough", title: "Rough read only.",
    detail: "The wall scale on this video is a guess, so treat heights and speeds as approximate. Mark the four wall corners to firm them up." };
  if (weak(confidence.split)) return { tone: "rough", title: "Rough read only.",
    detail: "Too much of this run was lost to tracking gaps to name a slowest stretch. The tracked parts are below." };
  const { slowest, bandMeters } = pace;
  if (!slowest) return { tone: "even", title: "No stretch stands out.",
    detail: `Every tracked ${bandLabel(bandMeters)} took about ${(bandMeters / pace.typicalPaceMps).toFixed(1)} s, within what this sampling can separate.` };
  const metres = slowest.toMeters - slowest.fromMeters;
  return { tone: "slow", rawTime: slowest.rawTime,
    title: `You slowed ${pace.slowStretches.length > 1 ? "most" : "down"} from ${formatMeters(slowest.fromMeters)} to ${formatMeters(slowest.toMeters)} m.`,
    detail: `${slowest.seconds.toFixed(1)} s for ${metres === 1 ? "that metre" : `those ${formatMeters(metres)} m`}${holdPhrase(slowest, pace.holds)}. At your typical pace it takes ${slowest.typicalSeconds.toFixed(1)} s.` };
}

export function holdsBetween(fromMeters: number, toMeters: number, placed: readonly PlacedHold[]): number[] {
  return placed.filter(hold => hold.wall.yMeters >= fromMeters && hold.wall.yMeters < toMeters).map(hold => hold.id);
}
/** Route position by height only. It never says which hold a hand was on. */
export function holdLevel(heightMeters: number, placed: readonly PlacedHold[]): number {
  return placed.reduce((best, hold) =>
    Math.abs(hold.wall.yMeters - heightMeters) < Math.abs(best.wall.yMeters - heightMeters) ? hold : best).id;
}
export const formatMeters = (value: number) => Number.isInteger(value) ? String(value) : value.toFixed(1);
export const bandLabel = (meters: number) => meters === 1 ? "metre" : `${formatMeters(meters)} m`;

function holdPhrase(band: WallStretch, placed: readonly PlacedHold[]): string {
  const holds = holdsBetween(band.fromMeters, band.toMeters, placed);
  return holds.length > 1 ? `, level with holds ${holds[0]} ${holds.length === 2 ? "and" : "to"} ${holds[holds.length - 1]}`
    : `, level with hold ${holds[0] ?? holdLevel((band.fromMeters + band.toMeters) / 2, placed)}`;
}
const bandIndex = (height: number, size: number, count: number) => Math.max(0, Math.min(count - 1, Math.floor(height / size + 1e-9)));
const clamp01 = (value: number) => Math.max(0, Math.min(1, value));
