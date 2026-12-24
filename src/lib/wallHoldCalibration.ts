import type { NormalizedPoint, WallPoint } from "../types";
import { SPEED_ROUTE_BOLTS } from "./speedRouteBoltGrid";
import type { HomographyMatrix } from "./wallCalibration";

/**
 * Measures the wall from the climbing holds themselves. A speed wall carries
 * the same 20 holds at published positions in every lane, so one perspective
 * that puts all of them on red shapes in the image is direct evidence of the
 * lane's geometry, whatever the camera angle. Nothing is assumed about lamps,
 * mats or symmetry, and a view that does not show enough holds is refused.
 */

export interface HoldWallFit {
  /** Maps wall metres of the selected lane to normalized image points. */
  wallToImage: HomographyMatrix;
  matchedHolds: number;
  /** Holds of the neighbouring lane that agree with the same plane. */
  neighbourHolds: number;
  selectedLane: "left" | "right";
  medianResidualMeters: number;
}

export interface HoldFitRefusal { refused: string }

interface Shape { x: number; y: number; extent: number }
interface Pair { wall: WallPoint; shape: Shape; lane: number }
interface Fit { matrix: Matrix; pairs: Pair[]; score: number }
type Matrix = number[];

const LANE_WIDTH = 3, WALL_HEIGHT = 15;
const GRID_WIDTH = 540;
const MAXIMUM_SHAPES = 110;
/** A speed hold is roughly 0.3–0.45 m long; foot chips are a quarter of that. */
const HOLD_EXTENT_METERS: readonly [number, number] = [0.16, 0.75];
/** One plane carries both lanes, so the neighbouring lane's holds count too. */
const MINIMUM_LANE_HOLDS = 8;
const MINIMUM_TOTAL_HOLDS = 14;
const MAXIMUM_MEDIAN_RESIDUAL_METERS = 0.055;
const CONCLUSIVE_SCORE = 18, CONCLUSIVE_RESIDUAL_METERS = 0.03;
/** Low, middle and high holds that are not in line, so three matches fix the
 * whole view. Several sets, because the climber hides some of them. */
const SEED_TOLERANCE_METERS = 0.35;
const SEED_TRIPLES: ReadonlyArray<readonly [number, number, number]> = [
  [4, 9, 14], [3, 8, 17], [5, 10, 18], [6, 10, 13], [4, 8, 12], [7, 11, 18], [3, 10, 15], [6, 9, 17], [2, 8, 13], [1, 9, 14], [2, 10, 15], [4, 7, 13],
];

export function fitWallToHolds(
  image: Pick<ImageData, "data" | "width" | "height">,
  laneHint: NormalizedPoint,
): HoldWallFit | HoldFitRefusal {
  const { shapes, width, height } = findHoldShapes(image);
  if (shapes.length < MINIMUM_TOTAL_HOLDS) return { refused: "Too few climbing holds are visible to measure the wall." };
  const nearest = nearestShapeLookup(shapes, width, height);
  const fits: Fit[] = [];
  for (const triple of SEED_TRIPLES) {
    fits.push(...seedTransforms(triple, shapes, width, height, nearest).flatMap(seed => refine(seed, shapes) ?? []));
    fits.sort((left, right) => right.score - left.score);
    if (fits[0] && !conclusive(fits[0])) fits.push(...resample(fits[0], shapes));
    fits.sort((left, right) => right.score - left.score);
    // A chance fit never explains this many holds this closely.
    if (fits[0] && conclusive(fits[0])) break;
  }
  const best = fits[0];
  if (!best) return { refused: "The visible holds do not match the standard speed route." };
  if (fits.some(fit => fit.score >= best.score * 0.7 && !sameReading(best.pairs, fit.pairs))) {
    return { refused: "The visible holds fit more than one wall position." };
  }

  // Every lane has the same holds. The selected climber decides which is ours.
  const imageToWall = invert(best.matrix);
  const hint = imageToWall && project(imageToWall, laneHint.x * width, laneHint.y * height);
  if (!hint) return { refused: "The wall plane could not be solved." };
  const inLane = (lane: number) => best.pairs.filter(pair => pair.lane === lane);
  const lane = [-1, 0, 1].filter(candidate => inLane(candidate).length >= MINIMUM_LANE_HOLDS)
    .sort((left, right) => Math.abs(hint.x - (left + 0.5) * LANE_WIDTH) - Math.abs(hint.x - (right + 0.5) * LANE_WIDTH))[0];
  if (lane === undefined || Math.abs(hint.x - (lane + 0.5) * LANE_WIDTH) > LANE_WIDTH * 0.7) {
    return { refused: "Too few holds are visible in the selected climber's lane." };
  }
  const own = inLane(lane);
  const heights = best.pairs.map(pair => pair.wall.yMeters);
  const median = medianResidual(best);
  if (best.pairs.length < MINIMUM_TOTAL_HOLDS || Math.min(...heights) > 5 || Math.max(...heights) < 9 || median > MAXIMUM_MEDIAN_RESIDUAL_METERS) {
    return { refused: `Only ${own.length} of 20 holds in the climber's lane could be matched reliably.` };
  }
  const shifted = multiply(best.matrix, [1, 0, lane * LANE_WIDTH, 0, 1, 0, 0, 0, 1]);
  const normalized = multiply([1 / width, 0, 0, 0, 1 / height, 0, 0, 0, 1], shifted);
  return {
    wallToImage: normalized.map(value => value / normalized[8]) as HomographyMatrix,
    matchedHolds: own.length,
    neighbourHolds: best.pairs.length - own.length,
    selectedLane: best.pairs.some(pair => pair.lane > lane) ? "left" : best.pairs.some(pair => pair.lane < lane) ? "right"
      : laneHint.x < 0.5 ? "left" : "right",
    medianResidualMeters: median,
  };
}

/** Compact red or pink shapes. Chalk bleaches parts of a hold, so the box
 * centre is blended with the coloured area's centroid. */
function findHoldShapes(image: Pick<ImageData, "data" | "width" | "height">): { shapes: Shape[]; width: number; height: number } {
  const width = Math.min(image.width, GRID_WIDTH), height = Math.round(image.height * width / image.width);
  const mask = new Uint8Array(width * height);
  const step = image.width / width;
  for (let y = 0; y < height; y += 1) {
    const y0 = Math.floor(y * step), y1 = Math.min(image.height - 1, Math.floor((y + 0.999) * step));
    for (let x = 0; x < width; x += 1) {
      const x0 = Math.floor(x * step), x1 = Math.min(image.width - 1, Math.floor((x + 0.999) * step));
      let red = 0, green = 0, blue = 0, count = 0;
      for (let sy = y0; sy <= y1; sy += 1) for (let sx = x0; sx <= x1; sx += 1) {
        const offset = (sy * image.width + sx) * 4;
        red += image.data[offset]; green += image.data[offset + 1]; blue += image.data[offset + 2]; count += 1;
      }
      red /= count; green /= count; blue /= count;
      const excess = red - (green + blue) / 2;
      if (red >= 60 && excess >= 13 && red >= green * 1.12 && red >= blue * 0.95) mask[y * width + x] = 1;
    }
  }
  const shapes: Array<Shape & { cells: number }> = [];
  const stack: number[] = [];
  for (let seed = 0; seed < mask.length; seed += 1) {
    if (!mask[seed]) continue;
    mask[seed] = 0;
    stack.push(seed);
    let cells = 0, sumX = 0, sumY = 0, minX = width, maxX = 0, minY = height, maxY = 0;
    while (stack.length) {
      const cell = stack.pop()!, x = cell % width, y = (cell - x) / width;
      cells += 1; sumX += x; sumY += y;
      if (x < minX) minX = x; if (x > maxX) maxX = x; if (y < minY) minY = y; if (y > maxY) maxY = y;
      for (let ny = Math.max(0, y - 1); ny <= Math.min(height - 1, y + 1); ny += 1) {
        for (let nx = Math.max(0, x - 1); nx <= Math.min(width - 1, x + 1); nx += 1) {
          const next = ny * width + nx;
          if (mask[next]) { mask[next] = 0; stack.push(next); }
        }
      }
    }
    const extent = Math.max(maxX - minX, maxY - minY) + 1;
    if (cells < 8 || extent < 4 || extent > width * 0.16) continue;
    shapes.push({
      x: (sumX / cells + (minX + maxX) / 2) / 2 + 0.5, y: (sumY / cells + (minY + maxY) / 2) / 2 + 0.5, extent, cells,
    });
  }
  shapes.sort((left, right) => right.cells - left.cells);
  return { shapes: shapes.slice(0, MAXIMUM_SHAPES).sort((left, right) => right.y - left.y), width, height };
}

const LOOKUP_CELL = 4;

function nearestShapeLookup(shapes: Shape[], width: number, height: number) {
  const columns = Math.ceil(width / LOOKUP_CELL), rows = Math.ceil(height / LOOKUP_CELL);
  const table = new Int16Array(columns * rows);
  for (let row = 0; row < rows; row += 1) for (let column = 0; column < columns; column += 1) {
    const x = (column + 0.5) * LOOKUP_CELL, y = (row + 0.5) * LOOKUP_CELL;
    let best = 0, bestDistance = Infinity;
    for (let index = 0; index < shapes.length; index += 1) {
      const distance = (shapes[index].x - x) ** 2 + (shapes[index].y - y) ** 2;
      if (distance < bestDistance) { bestDistance = distance; best = index; }
    }
    table[row * columns + column] = best;
  }
  return (x: number, y: number) => x < 0 || y < 0 || x >= width || y >= height ? undefined
    : shapes[table[Math.floor(y / LOOKUP_CELL) * columns + Math.floor(x / LOOKUP_CELL)]];
}

/** With a level phone, three matches determine the view in closed form. Full
 * perspective, including tilt, is solved from all matches afterwards. */
function seedTransforms(triple: readonly [number, number, number], shapes: Shape[], width: number, height: number,
  nearest: (x: number, y: number) => Shape | undefined): Matrix[] {
  const kept: Array<{ matrix: Matrix; score: number }> = [];
  const [p, q, r] = triple.map(id => SPEED_ROUTE_BOLTS[id - 1].wall);
  const xs = solver([[p.xMeters, p.yMeters, 1], [q.xMeters, q.yMeters, 1], [r.xMeters, r.yMeters, 1]]);
  if (!xs) return [];
  for (let i = 0; i < shapes.length; i += 1) {
    if (shapes[i].y < height * 0.3) break;
    for (let j = i + 1; j < shapes.length; j += 1) {
      const lowGap = shapes[i].y - shapes[j].y;
      if (lowGap < height * 0.05) continue;
      for (let k = j + 1; k < shapes.length; k += 1) {
        const highGap = shapes[j].y - shapes[k].y;
        if (highGap < height * 0.03) continue;
        // Rows: (e·Y + f) = v·(1 + g·Y).
        const g = solveDepth(p.yMeters, q.yMeters, r.yMeters, shapes[i].y, shapes[j].y, shapes[k].y);
        if (g === undefined || g < -0.01 || g > 0.35) continue;
        const wp = 1 + g * p.yMeters, wq = 1 + g * q.yMeters, wr = 1 + g * r.yMeters;
        const e = (shapes[k].y * wr - shapes[i].y * wp) / (r.yMeters - p.yMeters);
        const f = shapes[i].y * wp - e * p.yMeters;
        const topW = 1 + g * WALL_HEIGHT, top = (e * WALL_HEIGHT + f) / topW;
        if (f < height * 0.55 || f > height * 1.35 || top > height * 0.4 || top < -height * 0.15) continue;
        const [a, b, c] = xs(shapes[i].x * wp, shapes[j].x * wq, shapes[k].x * wr);
        const laneWidth = a * LANE_WIDTH;
        if (laneWidth < width * 0.15 || laneWidth > width * 1.1) continue;
        const lowerScale = (f * g - e), upperScale = lowerScale / (topW * topW);
        if (lowerScale < a * 0.3 || lowerScale > a * 1.6 || upperScale < a / topW * 0.12 || upperScale > a / topW * 1.4) continue;
        const matrix = [a, b, c, 0, e, f, 0, g, 1];
        const score = quickScore(matrix, nearest);
        if (score > 0) kept.push({ matrix, score });
      }
    }
  }
  kept.sort((left, right) => right.score - left.score);
  const distinct: Matrix[] = [];
  for (const { matrix } of kept) {
    if (distinct.every(other => !sameWall(other, matrix, 0.25))) distinct.push(matrix);
    if (distinct.length >= 12) break;
  }
  return distinct;
}

/** Rewards closeness, not just presence, so a chance arrangement of red specks
 * does not outrank the real route. Zero rules the view out. */
function quickScore(matrix: Matrix, nearest: (x: number, y: number) => Shape | undefined): number {
  const laneScore = (offset: number, minimum: number) => {
    let score = 0, found = 0;
    for (let index = 0; index < SPEED_ROUTE_BOLTS.length; index += 1) {
      const xMeters = SPEED_ROUTE_BOLTS[index].wall.xMeters + offset, { yMeters } = SPEED_ROUTE_BOLTS[index].wall;
      const w = 1 + matrix[7] * yMeters, scale = matrix[0] / w;
      const x = (matrix[0] * xMeters + matrix[1] * yMeters + matrix[2]) / w, y = (matrix[4] * yMeters + matrix[5]) / w;
      const shape = nearest(x, y);
      const miss = shape ? Math.hypot(shape.x - x, shape.y - y) / (scale * SEED_TOLERANCE_METERS) : 1;
      if (shape && miss < 1 && holdSized(shape, scale)) { found += 1; score += 1 - miss * miss; }
      else if (found + SPEED_ROUTE_BOLTS.length - 1 - index < minimum) return 0;
    }
    return score;
  };
  const own = laneScore(0, 8);
  return own && own + Math.max(laneScore(-LANE_WIDTH, 5), laneScore(LANE_WIDTH, 5));
}

function holdSized(shape: Shape, pixelsPerMeter: number): boolean {
  const extent = shape.extent / pixelsPerMeter;
  return extent >= HOLD_EXTENT_METERS[0] && extent <= HOLD_EXTENT_METERS[1];
}

const FIT_TOLERANCE_METERS = 0.2;

function refine(seed: Matrix, shapes: Shape[], settled = false): Fit[] | undefined {
  let matrix = seed, best: Fit | undefined;
  // Reopening the search radius lets holds at the ends, where a small tilt
  // error grows largest, rejoin a fit that settled without them.
  for (const tolerances of [settled ? [0.2, 0.2, 0.2] : [0.4, 0.35, 0.3, 0.27, 0.24, 0.22, 0.2, 0.2], [0.45, 0.38, 0.3, 0.25, 0.2, 0.2], [0.6, 0.45, 0.35, 0.25, 0.2, 0.2]]) {
    for (const tolerance of tolerances) {
      const pairs = realLanes(matchHolds(matrix, shapes, tolerance));
      const next = pairs.length < 9 ? undefined : leastSquaresHomography(pairs);
      if (!next) return best && [best];
      matrix = next;
    }
    const pairs = realLanes(matchHolds(matrix, shapes, FIT_TOLERANCE_METERS));
    const score = scorePairs(matrix, pairs);
    if (pairs.length >= 9 && (!best || score > best.score)) best = { matrix, pairs, score };
  }
  return best && [best];
}

function conclusive(fit: Fit): boolean {
  return fit.score >= CONCLUSIVE_SCORE && medianResidual(fit) <= CONCLUSIVE_RESIDUAL_METERS;
}

/** One wrong match at the end of the wall can hold a least-squares fit away
 * from the truth. Fits through four matches at a time find the set that agrees. */
function resample(fit: Fit, shapes: Shape[]): Fit[] {
  let state = 1;
  const next = (limit: number) => { state = (state * 48271) % 2147483647; return state % limit; };
  const trials: Array<{ matrix: Matrix; score: number }> = [];
  for (let trial = 0; trial < 120; trial += 1) {
    const chosen = new Set<Pair>();
    while (chosen.size < 4) chosen.add(fit.pairs[next(fit.pairs.length)]);
    const ys = [...chosen].map(pair => pair.wall.yMeters);
    if (Math.max(...ys) - Math.min(...ys) < 4) continue;
    const matrix = leastSquaresHomography([...chosen]);
    if (matrix) trials.push({ matrix, score: scorePairs(matrix, realLanes(matchHolds(matrix, shapes, FIT_TOLERANCE_METERS))) });
  }
  return trials.sort((left, right) => right.score - left.score).slice(0, 3).flatMap(trial => refine(trial.matrix, shapes, true) ?? []);
}

function scorePairs(matrix: Matrix, pairs: Pair[]): number {
  return pairs.reduce((sum, pair) => sum + 1 - (residualMeters(matrix, pair) / FIT_TOLERANCE_METERS) ** 2, 0);
}

/** A few stray matches beside the wall are furniture, not another lane, and
 * would bend the fitted plane towards them. */
function realLanes(pairs: Pair[]): Pair[] {
  const counts = new Map<number, number>();
  for (const { lane } of pairs) counts.set(lane, (counts.get(lane) ?? 0) + 1);
  return pairs.filter(pair => counts.get(pair.lane)! >= MINIMUM_LANE_HOLDS);
}

/** One-to-one matches in this lane and any visible lane beside it. */
function matchHolds(matrix: Matrix, shapes: Shape[], tolerance: number): Pair[] {
  const options: Array<Pair & { distance: number }> = [];
  for (const lane of [-1, 0, 1]) for (const bolt of SPEED_ROUTE_BOLTS) {
    const wall = { xMeters: bolt.wall.xMeters + lane * LANE_WIDTH, yMeters: bolt.wall.yMeters };
    const at = project(matrix, wall.xMeters, wall.yMeters), scale = scaleAt(matrix, wall);
    if (!at || !scale) continue;
    for (const shape of shapes) {
      if (Math.abs(shape.x - at.x) > scale || Math.abs(shape.y - at.y) > scale || !holdSized(shape, scale)) continue;
      const distance = residualMeters(matrix, { wall, shape, lane });
      if (distance < tolerance) options.push({ wall, shape, lane, distance });
    }
  }
  options.sort((left, right) => left.distance - right.distance);
  const usedShapes = new Set<Shape>(), usedHolds = new Set<string>(), pairs: Pair[] = [];
  for (const { wall, shape, lane } of options) {
    const key = `${wall.xMeters}|${wall.yMeters}`;
    if (usedShapes.has(shape) || usedHolds.has(key)) continue;
    usedShapes.add(shape); usedHolds.add(key);
    pairs.push({ wall, shape, lane });
  }
  return pairs;
}

function scaleAt(matrix: Matrix, wall: WallPoint): number | undefined {
  const left = project(matrix, wall.xMeters - 0.25, wall.yMeters), right = project(matrix, wall.xMeters + 0.25, wall.yMeters);
  return left && right ? Math.hypot(right.x - left.x, right.y - left.y) * 2 : undefined;
}

function residualMeters(matrix: Matrix, pair: Pair): number {
  const inverse = invert(matrix), wall = inverse && project(inverse, pair.shape.x, pair.shape.y);
  return wall ? Math.hypot(wall.x - pair.wall.xMeters, wall.y - pair.wall.yMeters) : Infinity;
}

function medianResidual(fit: Fit): number {
  const residuals = fit.pairs.map(pair => residualMeters(fit.matrix, pair)).sort((left, right) => left - right);
  return residuals[residuals.length >> 1];
}

/** Two fits read the wall the same way when most shapes stand for the same hold,
 * whichever lane was called the first one. The better fit then simply wins. */
function sameReading(left: Pair[], right: Pair[]): boolean {
  const known = new Map(left.map(pair => [pair.shape, pair]));
  const shared = new Map<number, number>();
  for (const pair of right) {
    const other = known.get(pair.shape);
    if (other?.wall.yMeters !== pair.wall.yMeters) continue;
    const shift = other.lane - pair.lane;
    shared.set(shift, (shared.get(shift) ?? 0) + 1);
  }
  return Math.max(0, ...shared.values()) >= Math.min(left.length, right.length) * 0.6;
}

/** The same wall, allowing for which lane was called the first one. */
function sameWall(left: Matrix, right: Matrix, toleranceMeters = 0.6): boolean {
  const inverse = invert(left);
  if (!inverse) return false;
  return [-LANE_WIDTH, 0, LANE_WIDTH].some(shift => [[0, 2], [3, 2], [0, 13], [3, 13]].every(([x, y]) => {
    const image = project(right, x, y), wall = image && project(inverse, image.x, image.y);
    return wall && Math.hypot(wall.x - x - shift, wall.y - y) < toleranceMeters;
  }));
}

function leastSquaresHomography(pairs: Pair[]): Matrix | undefined {
  // Conditioning: metres are centred, pixels scaled to about one.
  const pixelScale = 1 / 500;
  const normal = Array.from({ length: 8 }, () => new Float64Array(9));
  const add = (row: number[], value: number, weight: number) => {
    for (let i = 0; i < 8; i += 1) {
      for (let j = 0; j < 8; j += 1) normal[i][j] += weight * row[i] * row[j];
      normal[i][8] += weight * row[i] * value;
    }
  };
  for (const { wall, shape } of pairs) {
    const x = (wall.xMeters - 1.5) / 3, y = (wall.yMeters - 7.5) / 7.5, u = shape.x * pixelScale, v = shape.y * pixelScale;
    // Nearer holds have more pixels per metre; weigh errors in metres instead.
    const weight = 1 / shape.extent ** 2;
    add([x, y, 1, 0, 0, 0, -u * x, -u * y], u, weight);
    add([0, 0, 0, x, y, 1, -v * x, -v * y], v, weight);
  }
  for (let column = 0; column < 8; column += 1) {
    let pivot = column;
    for (let row = column + 1; row < 8; row += 1) if (Math.abs(normal[row][column]) > Math.abs(normal[pivot][column])) pivot = row;
    if (Math.abs(normal[pivot][column]) < 1e-14) return undefined;
    [normal[column], normal[pivot]] = [normal[pivot], normal[column]];
    for (let row = 0; row < 8; row += 1) {
      if (row === column) continue;
      const factor = normal[row][column] / normal[column][column];
      for (let entry = column; entry < 9; entry += 1) normal[row][entry] -= factor * normal[column][entry];
    }
  }
  const h = normal.map((row, index) => row[8] / row[index]);
  const matrix = multiply(multiply([1 / pixelScale, 0, 0, 0, 1 / pixelScale, 0, 0, 0, 1], [...h, 1]), [1 / 3, 0, -0.5, 0, 1 / 7.5, -1, 0, 0, 1]);
  return Math.abs(matrix[8]) > 1e-9 ? matrix.map(value => value / matrix[8]) : undefined;
}

/** g from three rows of e·Y + f − v·g·Y = v. */
function solveDepth(y1: number, y2: number, y3: number, v1: number, v2: number, v3: number): number | undefined {
  const a = (v2 - v1) / (y2 - y1), b = (v3 - v1) / (y3 - y1);
  const c = (v2 * y2 - v1 * y1) / (y2 - y1), d = (v3 * y3 - v1 * y1) / (y3 - y1);
  const denominator = d - c;
  return Math.abs(denominator) < 1e-6 ? undefined : (a - b) / denominator;
}

/** Inverse of a fixed 3×3 system, reused for every shape triple. */
function solver(rows: number[][]): ((x: number, y: number, z: number) => [number, number, number]) | undefined {
  const inverse = invert(rows.flat());
  return inverse && ((x, y, z) => [
    inverse[0] * x + inverse[1] * y + inverse[2] * z,
    inverse[3] * x + inverse[4] * y + inverse[5] * z,
    inverse[6] * x + inverse[7] * y + inverse[8] * z,
  ]);
}

function project(matrix: Matrix, x: number, y: number): NormalizedPoint | undefined {
  const w = matrix[6] * x + matrix[7] * y + matrix[8];
  return w > 1e-9 || w < -1e-9 ? { x: (matrix[0] * x + matrix[1] * y + matrix[2]) / w, y: (matrix[3] * x + matrix[4] * y + matrix[5]) / w } : undefined;
}

function multiply(a: Matrix, b: Matrix): Matrix {
  return Array.from({ length: 9 }, (_, index) => {
    const row = Math.floor(index / 3) * 3, column = index % 3;
    return a[row] * b[column] + a[row + 1] * b[column + 3] + a[row + 2] * b[column + 6];
  });
}

function invert(m: Matrix): Matrix | undefined {
  const a = m[4] * m[8] - m[5] * m[7], b = m[5] * m[6] - m[3] * m[8], c = m[3] * m[7] - m[4] * m[6];
  const determinant = m[0] * a + m[1] * b + m[2] * c;
  if (!Number.isFinite(determinant) || Math.abs(determinant) < 1e-12) return undefined;
  return [a, m[2] * m[7] - m[1] * m[8], m[1] * m[5] - m[2] * m[4], b, m[0] * m[8] - m[2] * m[6], m[2] * m[3] - m[0] * m[5],
    c, m[1] * m[6] - m[0] * m[7], m[0] * m[4] - m[1] * m[3]].map(value => value / determinant);
}
