import type { FrameGrid } from "../laneClock/types";

/**
 * How the camera moved between frames: a shift, a zoom and a turn, fitted to
 * the whole picture while ignoring whatever moves differently (the people).
 */
export interface CameraPath {
  /** Per frame, the map from its cells to those of the first frame of its shot: x' = a x - b y + c, y' = b x + a y + d. */
  toFirst: Float64Array;
  /** Per frame, how well it still matches the one before: 1 is identical, under 0.5 is another shot. */
  match: Float32Array;
}

const ITERATIONS = 4;

export function followCamera(grid: FrameGrid): CameraPath {
  const { times } = grid, frames = times.length;
  const toFirst = new Float64Array(frames * 4), match = new Float32Array(frames).fill(1);
  toFirst[0] = 1;
  let previous = pyramid(grid, 0);
  let step: Affine = STILL;
  for (let frame = 1; frame < frames; frame++) {
    const current = pyramid(grid, frame), finest = current[current.length - 1], before = previous[previous.length - 1];
    // A pan carries on from frame to frame, so the last step is a good first guess.
    let best = align(current, previous, step);
    if (step !== STILL) {
      const fresh = align(current, previous, STILL);
      if (fresh.match > best.match) best = fresh;
    }
    // Someone filling half the picture must not drag a resting camera along with them.
    if (moves(best.map, finest) > 0.4 && moves(step, finest) < 0.25) {
      const still = explained(finest, before, STILL);
      if (still > 0.3 && still >= explained(finest, before, best.map)) best = { map: STILL, match: Math.max(best.match, 0.9) };
    }
    match[frame] = best.match;
    previous = current;
    step = best.match > SAME_SHOT ? best.map : STILL;
    if (best.match <= SAME_SHOT) { toFirst[frame * 4] = 1; continue; }
    // The fit ran on half-size cells whose centres sit half a cell further in.
    const [a, b, c, d] = step, shiftX = 2 * c + 0.5 * (1 - a + b), shiftY = 2 * d + 0.5 * (1 - a - b);
    const [pa, pb, pc, pd] = toFirst.subarray((frame - 1) * 4, frame * 4);
    toFirst.set([pa * a - pb * b, pb * a + pa * b, pa * shiftX - pb * shiftY + pc, pb * shiftX + pa * shiftY + pd], frame * 4);
  }
  return { toFirst, match };
}

/** Below this the picture is not the same shot any more. */
export const SAME_SHOT = 0.6;
const STILL: Affine = [1, 0, 0, 0];

/** The largest distance, in cells, that the map moves a point of the picture. */
function moves([a, b, c, d]: Affine, { columns, rows }: Level): number {
  let most = 0;
  for (const x of [0, columns]) for (const y of [0, rows]) most = Math.max(most, Math.hypot(a * x - b * y + c - x, b * x + a * y + d - y));
  return most;
}

/** Share of the picture's detail that is exactly where this map says it was. */
function explained({ columns, rows, luma }: Level, { luma: from }: Level, [a, b, c, d]: Affine): number {
  let detail = 0, same = 0;
  for (let row = 1; row < rows - 1; row++) for (let column = 1; column < columns - 1; column++) {
    const at = row * columns + column;
    const slope = Math.max(Math.abs(luma[at + 1] - luma[at - 1]), Math.abs(luma[at + columns] - luma[at - columns])) / 2;
    if (slope < 6) continue;
    const x = a * column - b * row + c, y = b * column + a * row + d, left = Math.floor(x), top = Math.floor(y);
    if (left < 0 || top < 0 || left >= columns - 1 || top >= rows - 1) continue;
    detail++;
    const fx = x - left, fy = y - top, old = top * columns + left;
    const value = (from[old] * (1 - fx) + from[old + 1] * fx) * (1 - fy) + (from[old + columns] * (1 - fx) + from[old + columns + 1] * fx) * fy;
    if (Math.abs(luma[at] - value) < 0.15 * slope + 1.5) same++;
  }
  return detail < 60 ? 0 : same / detail;
}

export type Affine = [number, number, number, number];
interface Level { columns: number; rows: number; luma: Float32Array }

/** The fit runs on half-size pictures: fast, and blur helps it see further. */
function pyramid({ columns, rows, rgb }: FrameGrid, frame: number): Level[] {
  const levels: Level[] = [];
  const width = columns >> 1, height = rows >> 1, luma = new Float32Array(width * height), stride = columns * 3, offset = frame * rows * stride;
  for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) {
    const at = offset + row * 2 * stride + column * 6;
    luma[row * width + column] = (rgb[at] + rgb[at + 3] + rgb[at + stride] + rgb[at + stride + 3]
      + 2 * (rgb[at + 1] + rgb[at + 4] + rgb[at + stride + 1] + rgb[at + stride + 4])
      + rgb[at + 2] + rgb[at + 5] + rgb[at + stride + 2] + rgb[at + stride + 5]) / 16;
  }
  even(luma);
  levels.push({ columns: width, rows: height, luma });
  while (levels[0].columns > 24 && levels[0].rows > 12) levels.unshift(halve(levels[0]));
  return levels;
}

/** Give every picture the same brightness and contrast, so fades and auto exposure do not look like movement. */
function even(luma: Float32Array): void {
  let sum = 0, squares = 0;
  for (const value of luma) { sum += value; squares += value * value; }
  const mean = sum / luma.length, contrast = Math.sqrt(Math.max(1, squares / luma.length - mean * mean));
  for (let cell = 0; cell < luma.length; cell++) luma[cell] = (luma[cell] - mean) / Math.max(6, contrast) * 45;
}

function halve({ columns, rows, luma }: Level): Level {
  const width = columns >> 1, height = rows >> 1, half = new Float32Array(width * height);
  for (let row = 0; row < height; row++) for (let column = 0; column < width; column++) {
    const at = row * 2 * columns + column * 2;
    half[row * width + column] = (luma[at] + luma[at + 1] + luma[at + columns] + luma[at + columns + 1]) / 4;
  }
  return { columns: width, rows: height, luma: half };
}

/** Fit the map that takes cells of `current` onto `previous`, coarse to fine. */
function align(current: Level[], previous: Level[], guess: Affine): { map: Affine; match: number } {
  let [a, b, c, d] = guess;
  const finest = current[current.length - 1];
  let match = 0;
  for (let level = 0; level < current.length; level++) {
    const { columns, rows, luma } = current[level], from = previous[level].luma, scale = columns / finest.columns;
    let tolerance = 20;
    for (let pass = 0; pass < ITERATIONS; pass++) {
      const normal = new Float64Array(16), right = new Float64Array(4);
      let spread = 0, count = 0, sumA = 0, sumB = 0, sumAA = 0, sumBB = 0, sumAB = 0, weights = 0;
      for (let row = 1; row < rows - 1; row++) for (let column = 1; column < columns - 1; column++) {
        const x = a * column - b * row + c * scale, y = b * column + a * row + d * scale;
        const left = Math.floor(x), top = Math.floor(y);
        if (left < 0 || top < 0 || left >= columns - 1 || top >= rows - 1) continue;
        const fx = x - left, fy = y - top, at = top * columns + left;
        const p00 = from[at], p01 = from[at + 1], p10 = from[at + columns], p11 = from[at + columns + 1];
        const value = (p00 * (1 - fx) + p01 * fx) * (1 - fy) + (p10 * (1 - fx) + p11 * fx) * fy;
        const gx = (p01 - p00) * (1 - fy) + (p11 - p10) * fy, gy = (p10 - p00) * (1 - fx) + (p11 - p01) * fx;
        const here = luma[row * columns + column], error = here - value;
        const weight = 1 / (1 + (error / tolerance) ** 2);
        spread += Math.min(60, Math.abs(error)); count++;
        weights += weight; sumA += weight * here; sumB += weight * value; sumAA += weight * here * here; sumBB += weight * value * value; sumAB += weight * here * value;
        // Derivatives with respect to a, b, c, d.
        const j0 = gx * column + gy * row, j1 = gy * column - gx * row, j2 = gx * scale, j3 = gy * scale;
        normal[0] += weight * j0 * j0; normal[1] += weight * j0 * j1; normal[2] += weight * j0 * j2; normal[3] += weight * j0 * j3;
        normal[5] += weight * j1 * j1; normal[6] += weight * j1 * j2; normal[7] += weight * j1 * j3;
        normal[10] += weight * j2 * j2; normal[11] += weight * j2 * j3; normal[15] += weight * j3 * j3;
        right[0] += weight * j0 * error; right[1] += weight * j1 * error; right[2] += weight * j2 * error; right[3] += weight * j3 * error;
      }
      if (count < columns * rows * 0.25) return { map: STILL, match: 0 };
      const covariance = sumAB - sumA * sumB / weights;
      match = covariance / Math.sqrt(Math.max(1e-6, (sumAA - sumA * sumA / weights) * (sumBB - sumB * sumB / weights))) * Math.min(1, weights / count * 1.4);
      tolerance = Math.max(3, spread / count * 1.5);
      const delta = solve(normal, right);
      if (!delta) break;
      a += delta[0]; b += delta[1]; c += delta[2]; d += delta[3];
      if (Math.abs(delta[2]) + Math.abs(delta[3]) < 0.003 && Math.abs(delta[0]) + Math.abs(delta[1]) < 0.0001) break;
    }
  }
  // No camera zooms or turns this far between two frames: the fit was lost.
  if (Math.abs(a - 1) > 0.12 || Math.abs(b) > 0.12) return { map: STILL, match: 0 };
  return { map: [a, b, c, d], match };
}

/** Symmetric 4 by 4 system; only the upper triangle of `normal` is filled. */
function solve(normal: Float64Array, right: Float64Array): number[] | null {
  const m = Array.from({ length: 4 }, (_, row) => Array.from({ length: 5 }, (_, column) => column === 4 ? right[row] : normal[Math.min(row, column) * 4 + Math.max(row, column)]));
  for (let pivot = 0; pivot < 4; pivot++) {
    let best = pivot;
    for (let row = pivot + 1; row < 4; row++) if (Math.abs(m[row][pivot]) > Math.abs(m[best][pivot])) best = row;
    [m[pivot], m[best]] = [m[best], m[pivot]];
    if (Math.abs(m[pivot][pivot]) < 1e-6) return null;
    for (let row = 0; row < 4; row++) if (row !== pivot) {
      const factor = m[row][pivot] / m[pivot][pivot];
      for (let column = pivot; column < 5; column++) m[row][column] -= factor * m[pivot][column];
    }
  }
  return m.map((row, index) => row[4] / row[index]);
}
