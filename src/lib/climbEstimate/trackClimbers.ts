import type { FrameGrid } from "../laneClock/types";
import { followCamera, SAME_SHOT, type Affine, type CameraPath } from "./followCamera";

/** One body that went up, in cells of the wall as the camera first saw it. */
export interface Ascent {
  /** Coarse moments, about ten a second. `y` grows downwards. */
  points: { time: number; frame: number; x: number; y: number; energy: number }[];
  /** Net height gained while something was really moving there, in body heights. */
  climbed: number;
  /** The height of this body, in cells. */
  height: number;
}

export interface Scene {
  grid: FrameGrid;
  camera: CameraPath;
  shots: { from: number; to: number }[];
}

const STEP_SECONDS = 0.1;

export function readScene(grid: FrameGrid): Scene {
  const camera = followCamera(grid), shots: Scene["shots"] = [];
  let from = 0;
  for (let frame = 1; frame <= grid.times.length; frame++) {
    if (frame < grid.times.length && camera.match[frame] > SAME_SHOT) continue;
    if (grid.times[frame - 1] - grid.times[from] > 2) shots.push({ from, to: frame - 1 });
    from = frame;
  }
  return { grid, camera, shots };
}

/**
 * How strongly each cell differs from the same spot on the wall both shortly
 * before and shortly after: only a body that was passing by does.
 */
function passing({ grid, camera }: Scene, frame: number, shot: { from: number; to: number }, reaches: number[]): Float32Array {
  const { columns, rows, times } = grid, out = new Float32Array(columns * rows);
  for (const reach of reaches) {
    const before = nearestFrame(times, times[frame] - reach), after = nearestFrame(times, times[frame] + reach);
    if (before < shot.from || after > shot.to) continue;
    const a = difference(grid, between(camera, frame, before), frame, before), b = difference(grid, between(camera, frame, after), frame, after);
    for (let cell = 0; cell < out.length; cell++) out[cell] = Math.max(out[cell], Math.min(a[cell], b[cell]));
  }
  return out;
}

export function nearestFrame(times: Float64Array, time: number): number {
  let low = 0, high = times.length - 1;
  while (low < high) { const middle = (low + high) >> 1; if (times[middle] < time) low = middle + 1; else high = middle; }
  return low > 0 && time - times[low - 1] < times[low] - time ? low - 1 : low;
}

/** A rough climber's height in cells, when most of the wall is in view. */
export const bodyHeight = ({ columns, rows }: Pick<FrameGrid, "columns" | "rows">) => Math.min(rows, columns * 1.6) * 0.09;

/** Map cells of one frame onto another through the first frame. */
function between({ toFirst }: CameraPath, from: number, to: number): Affine {
  const [a, b, c, d] = toFirst.subarray(from * 4, from * 4 + 4), [e, f, g, h] = toFirst.subarray(to * 4, to * 4 + 4);
  const size = e * e + f * f, ia = e / size, ib = -f / size, x = c - g, y = d - h;
  return [ia * a - ib * b, ib * a + ia * b, ia * x - ib * y, ib * x + ia * y];
}

/** Largest colour difference per cell after lining the two frames up, less what a slip along an edge explains. */
function difference({ columns, rows, rgb }: FrameGrid, [a, b, c, d]: Affine, frame: number, other: number): Float32Array {
  const out = new Float32Array(columns * rows), stride = columns * 3;
  const here = frame * rows * stride, there = other * rows * stride;
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
    const x = a * column - b * row + c, y = b * column + a * row + d, left = Math.floor(x), top = Math.floor(y);
    if (left < 0 || top < 0 || left >= columns - 1 || top >= rows - 1) continue;
    const fx = x - left, fy = y - top, at = there + top * stride + left * 3, now = here + row * stride + column * 3;
    let most = 0;
    for (let channel = 0; channel < 3; channel++) {
      const p00 = rgb[at + channel], p01 = rgb[at + 3 + channel], p10 = rgb[at + stride + channel], p11 = rgb[at + stride + 3 + channel];
      const value = (p00 * (1 - fx) + p01 * fx) * (1 - fy) + (p10 * (1 - fx) + p11 * fx) * fy;
      const slack = 0.25 * (Math.max(p00, p01, p10, p11) - Math.min(p00, p01, p10, p11));
      most = Math.max(most, Math.abs(rgb[now + channel] - value) - slack);
    }
    out[row * columns + column] = most;
  }
  return out;
}

/** The strongest separate ascents inside one shot, best first. `size` is how many times larger than usual the climber looks. */
export function trackClimbers(scene: Scene, shot: { from: number; to: number }, limit: number, size = 1): Ascent[] {
  const { grid, camera } = scene, { columns, rows, times } = grid, cell = 2 * size;
  const frames: number[] = [];
  for (let time = times[shot.from]; time <= times[shot.to]; time += STEP_SECONDS) {
    const frame = Math.min(shot.to, Math.max(shot.from, nearestFrame(times, time)));
    if (!frames.length || frame > frames[frames.length - 1]) frames.push(frame);
  }
  // The wall canvas covers everything the camera saw during the shot.
  let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
  for (const frame of frames) for (const [x, y] of [[0, 0], [columns, 0], [0, rows], [columns, rows]]) {
    const [wx, wy] = place(camera, frame, x, y);
    left = Math.min(left, wx); right = Math.max(right, wx); top = Math.min(top, wy); bottom = Math.max(bottom, wy);
  }
  const width = Math.ceil((right - left) / cell) + 1, height = Math.ceil((bottom - top) / cell) + 1;
  if (width * height > 200_000) return [];
  const tall = Math.max(3, Math.round(bodyHeight(grid) / 2)), wide = Math.max(2, Math.round(tall * 0.6));
  const canvas = { left, top, cell, width, height, bodyWidth: wide, bodyHeight: tall };
  const layers = frames.map(frame => energyLayer(scene, frame, shot, canvas));
  const found: Ascent[] = [];
  for (let round = 0; round < limit; round++) {
    const ascent = strongestAscent(layers, canvas, frames.map(frame => times[frame]));
    if (!ascent) break;
    found.push({
      climbed: ascent.score / tall, height: bodyHeight(grid) * size,
      points: ascent.path.map(({ step, x, y, energy }) => ({ time: times[frames[step]], frame: frames[step], x: x * cell + left, y: y * cell + top, energy })),
    });
    // Rub this climber out before looking for the next one.
    for (const { step, x, y } of ascent.path) for (let row = Math.max(0, y - tall * 2); row <= Math.min(height - 1, y + tall * 2); row++) {
      layers[step].energy.fill(0, row * width + Math.max(0, x - wide * 2), row * width + Math.min(width, x + wide * 2 + 1));
    }
  }
  return found;
}

function place({ toFirst }: CameraPath, frame: number, x: number, y: number): [number, number] {
  const [a, b, c, d] = toFirst.subarray(frame * 4, frame * 4 + 4);
  return [a * x - b * y + c, b * x + a * y + d];
}

/** Where a spot on the wall is in the picture of one frame. */
export function seenFrom({ toFirst }: CameraPath, frame: number, x: number, y: number): [number, number] {
  const [a, b, c, d] = toFirst.subarray(frame * 4, frame * 4 + 4), size = a * a + b * b;
  return [(a * (x - c) + b * (y - d)) / size, (a * (y - d) - b * (x - c)) / size];
}

interface Layer { energy: Float32Array; x0: number; x1: number; y0: number; y1: number }
interface Canvas { left: number; top: number; cell: number; width: number; height: number; bodyWidth: number; bodyHeight: number }

/** 0-1 per canvas cell: how much of a body-sized box around it is passing by. */
function energyLayer(scene: Scene, frame: number, shot: { from: number; to: number }, canvas: Canvas): Layer {
  const { columns, rows } = scene.grid, { left, top, cell, width, height, bodyWidth, bodyHeight } = canvas;
  const cells = passing(scene, frame, shot, [0.45, 0.9]), sums = new Float32Array((width + 1) * (height + 1));
  const [a, b, c, d] = scene.camera.toFirst.subarray(frame * 4, frame * 4 + 4);
  const painted = new Float32Array(width * height), hits = new Uint8Array(width * height);
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
    const at = Math.round((b * column + a * row + d - top) / cell) * width + Math.round((a * column - b * row + c - left) / cell);
    if (at < 0 || at >= painted.length) continue;
    painted[at] += Math.min(1, Math.max(0, cells[row * columns + column] - 4) / 16);
    hits[at]++;
  }
  for (let row = 0; row < height; row++) for (let column = 0, line = 0; column < width; column++) {
    const at = row * width + column;
    line += hits[at] ? painted[at] / hits[at] : 0;
    sums[(row + 1) * (width + 1) + column + 1] = sums[row * (width + 1) + column + 1] + line;
  }
  const box = (column: number, row: number, halfWidth: number, halfHeight: number) => {
    const x0 = clamp(column - halfWidth, width), x1 = clamp(column + halfWidth + 1, width), y0 = clamp(row - halfHeight, height), y1 = clamp(row + halfHeight + 1, height);
    return (sums[y1 * (width + 1) + x1] - sums[y0 * (width + 1) + x1] - sums[y1 * (width + 1) + x0] + sums[y0 * (width + 1) + x0]) / ((2 * halfWidth + 1) * (2 * halfHeight + 1));
  };
  const energy = new Float32Array(width * height), aside = bodyWidth * 2 + 1, reach = Math.floor(bodyWidth / 2), tall = Math.floor(bodyHeight / 2);
  const corners = [[0, 0], [columns, 0], [0, rows], [columns, rows]].map(([x, y]) => place(scene.camera, frame, x, y));
  const x0 = clamp(Math.floor((Math.min(...corners.map(([x]) => x)) - left) / cell), width), x1 = clamp(Math.ceil((Math.max(...corners.map(([x]) => x)) - left) / cell), width);
  const y0 = clamp(Math.floor((Math.min(...corners.map(([, y]) => y)) - top) / cell), height), y1 = clamp(Math.ceil((Math.max(...corners.map(([, y]) => y)) - top) / cell), height);
  for (let row = y0; row < y1; row++) for (let column = x0; column < x1; column++) {
    // A climber is a small moving thing with a still wall beside it. A passer-by
    // close to the camera, a light change or a shaken phone moves everything.
    const beside = Math.max(box(column - aside, row, reach, tall), box(column + aside, row, reach, tall));
    const body = Math.max(box(column, row, reach, tall), 0.8 * box(column, row, reach >> 1, tall >> 1));
    energy[row * width + column] = Math.min(1, Math.max(0, body - beside) * 2.5);
  }
  return { energy, x0, x1, y0, y1 };
}

const clamp = (value: number, size: number) => Math.max(0, Math.min(size, value));

/** The path that gains the most height while staying on something that moves. */
function strongestAscent(layers: Layer[], { width, height, bodyHeight }: Canvas, times: number[]) {
  const cells = width * height, idle = bodyHeight * 1.2;
  let score = new Float32Array(cells);
  const origins: Int8Array[] = [];
  let best = 0, bestStep = -1, bestCell = -1;
  for (let step = 1; step < layers.length; step++) {
    const next = new Float32Array(cells), origin = new Int8Array(cells).fill(-1), elapsed = times[step] - times[step - 1];
    const reachUp = Math.max(2, Math.ceil(bodyHeight * 5 * elapsed));
    const { x0, x1, y0, y1 } = layers[step];
    for (let row = y0; row < y1; row++) for (let column = x0; column < x1; column++) {
      const at = row * width + column, energy = layers[step].energy[at];
      let most = 0, from = -1;
      // Coming from below gains height; slipping back a cell loses it again.
      for (let rise = -1; rise <= reachUp; rise++) {
        const source = row + rise;
        if (source < 0 || source >= height) continue;
        for (let aside = -1; aside <= 1; aside++) {
          const x = column + aside;
          if (x < 0 || x >= width) continue;
          const value = score[source * width + x] + rise * (rise > 0 ? energy : 1) - (1 - energy) * idle * elapsed - Math.abs(aside) * 0.05;
          if (value > most) { most = value; from = (rise + 1) * 3 + aside + 1; }
        }
      }
      next[at] = most; origin[at] = from;
      if (most > best) { best = most; bestStep = step; bestCell = at; }
    }
    score = next;
    origins.push(origin);
  }
  if (bestStep < 0) return null;
  const path: { step: number; x: number; y: number; energy: number }[] = [];
  let step = bestStep, x = bestCell % width, y = Math.floor(bestCell / width);
  while (true) {
    path.unshift({ step, x, y, energy: layers[step].energy[y * width + x] });
    const from = step > 0 ? origins[step - 1][y * width + x] : -1;
    if (from < 0) break;
    x += from % 3 - 1; y += Math.floor(from / 3) - 1; step--;
  }
  return { score: best, path };
}
