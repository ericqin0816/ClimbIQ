import type { FrameGrid } from "./types";

/**
 * Presentation times of frames an HTMLVideoElement actually displayed. Its
 * `duration` is no help here: Chromium raises it as it finds later frames.
 */
export type PlayerClock = number[];

/** The frame times a container describes, before any player's own convention. */
export interface TrackClock {
  /** Every displayable frame in the track, ascending, even when only a window was decoded. */
  trackTimes: ArrayLike<number>;
  /** Where the container's edit list starts the picture; null without one. */
  editStart: number | null;
}

/** Decoded frames on the container's own timeline, in ascending order. */
export interface DecodedGrid extends TrackClock {
  columns: number;
  rows: number;
  times: Float64Array;
  rgb: Uint8Array;
}

interface ClockMapping {
  /** Added to container times. */
  shift: number;
  /** Container time of the first frame the player displays. */
  first: number;
}

const TOLERANCE = 0.0005;

/** Players work in whole microseconds; use the same value for the same frame. */
export const toMicroseconds = (seconds: number) => Math.round(seconds * 1_000_000);

/** Index of the frame on screen at `time`: the last one that has started. */
export function indexCovering(times: ArrayLike<number>, time: number): number {
  let index = 0;
  while (index + 1 < times.length && toMicroseconds(times[index + 1]) <= toMicroseconds(time)) index++;
  return index;
}

/**
 * Phone trims keep whole frames and cut with an edit list, so the cut usually
 * falls inside a frame. WebKit follows the list exactly and shows the rest of
 * that frame first. Chromium (FFmpeg) discards the partial frame and moves the
 * next one back to the cut, which advances every later frame by the same amount.
 * The two give the same picture sequence but different times, and near-constant
 * frame spacing hides the difference, so only these two mappings are considered.
 */
export function mapToPlayer({ trackTimes, editStart }: TrackClock, player: PlayerClock | null, chromium: boolean): ClockMapping {
  const start = editStart ?? 0;
  const cover = indexCovering(trackTimes, start);
  const exact: ClockMapping = { shift: 0, first: trackTimes[cover] };
  let anchored = exact;
  if (editStart !== null) {
    const whole = toMicroseconds(trackTimes[cover]) < toMicroseconds(start) && cover + 1 < trackTimes.length ? cover + 1 : cover;
    anchored = { shift: start - trackTimes[whole], first: trackTimes[whole] };
  }
  const [preferred, other] = chromium ? [anchored, exact] : [exact, anchored];
  // The cut itself cannot distinguish them: both display a frame there.
  const seen = (player ?? []).filter(time => time > start + TOLERANCE);
  const agrees = ({ shift }: ClockMapping) => seen.filter(time => Math.abs(nearest(trackTimes, time - shift) + shift - time) <= TOLERANCE).length;
  return agrees(other) > agrees(preferred) ? other : preferred;
}

function nearest(times: ArrayLike<number>, target: number): number {
  let low = 0, high = times.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (times[middle] < target) low = middle + 1; else high = middle;
  }
  return low > 0 && target - times[low - 1] < times[low] - target ? times[low - 1] : times[low];
}

/** Put decoded frames on the player's clock and drop frames it never displays. */
export function toPlayerGrid(decoded: DecodedGrid, player: PlayerClock | null, chromium: boolean,
  window?: { start: number; end: number }): FrameGrid {
  const { columns, rows, times, rgb } = decoded;
  const { shift, first } = mapToPlayer(decoded, player, chromium);
  // A frame already on screen at the cut is seen from the cut onwards.
  const mapped = Float64Array.from(times, time => toMicroseconds(Math.max(decoded.editStart ?? 0, time + shift)) / 1_000_000);
  const end = (window?.end ?? Infinity) + 1e-6;
  let from = 0, to = mapped.length;
  while (from < to && (times[from] < first - 1e-7 || window !== undefined && mapped[from] < window.start - 1e-6)) from++;
  while (to > from && mapped[to - 1] > end) to--;
  if (from === to) throw new Error("No video frames fall inside the selected part of the recording.");
  const frameBytes = columns * rows * 3;
  return { columns, rows, times: mapped.slice(from, to), rgb: rgb.subarray(from * frameBytes, to * frameBytes), source: "webcodecs" };
}

export const isChromium = () => typeof navigator !== "undefined" && /\bChrom(?:e|ium)\//.test(navigator.userAgent ?? "");
