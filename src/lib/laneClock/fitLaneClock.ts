import type { FrameGrid, LaneClock, LaneClockConfidence, LaneClockOptions, LaneClockResult, LaneRegion } from "./types";

/**
 * Fits "armed -> running -> armed" lane lights in a decoded colour grid.
 *
 * What makes a lamp switch recognisable is physics, not a particular colour:
 * its glow lands on a wide patch of floor and wall, and every visible part of
 * that patch changes by the same colour in the same frame, then stays put.
 * A person crossing the patch changes it piece by piece over many frames.
 *
 *  1. find frames where a patch steps that way (switches);
 *  2. learn the patch's two colours from a clean switch, so every later frame
 *     can be read as armed, running, or hidden, part by part;
 *  3. pair the switch with its opposite, so that the patch reads armed before,
 *     running throughout, and armed after;
 *  4. time each edge on native frames, from the parts that were visible.
 *
 * A climber standing over the light hides its strongest part, so the strongest
 * cells switch late. Hidden cells simply do not vote in step 3; the first
 * coherent departure from the armed state is the start.
 */

/**
 * Every tuned number. Values are physical or statistical, and the benchmark
 * perturbs each one by 25% either way to show results do not hinge on them.
 */
export const LANE_CLOCK_TUNING = {
  /** Analysis step. A switch is one frame at 30 fps; faster video is averaged up to this. */
  stepSeconds: 1 / 36,
  /** Colour levels are averaged over this long either side of a switch. */
  levelSeconds: 0.17,
  /** Smallest glow worth reading, in chroma percent. About two 8-bit levels at mid grey. */
  minimumGlow: 1,
  /** The usable glow extends down to this fraction of its brightest part. */
  glowFloor: 0.15,
  /** At least this fraction of a cell's change must arrive within one step (two if it straddles). */
  suddenness: 0.5,
  /** Smallest patch, as a fraction of the frame. */
  minimumArea: 0.003,
  /** A cell votes for a state when it lies within this fraction of the way to it. */
  voteBand: 0.35,
  /** A partner switch must involve this fraction of the patch that was visible just before it. */
  partnerShare: 0.24,
  /** ...and stand this many robust deviations above the patch's ordinary frame-to-frame change. */
  partnerSigma: 6,
  /** How pure the armed and running states must read. */
  purity: 0.75,
  /** How long the patch may misread around an occluded switch. */
  toleratedSeconds: 0.4,
  /** Window in which the state before and after an edge is judged. */
  contextSeconds: 0.5,
  /** Fraction of the picture that must change in one step to be a camera cut. */
  cutShare: 0.5,
  /** How far a block's lasting change must stand above its own flicker to seed a search. */
  seedFloor: 1.2,
  /** Cap on that, so one vivid moving jacket cannot outrank a wide quiet glow. */
  seedCap: 8,
  /** Below this share, the rest of the picture changed as much as the light did. */
  alone: 0.4,
  /** Mean over peak brightness. A glow falling off as 1/distance squared sits well below; a flat graphic near 1. */
  fullness: 0.62,
  /** Cosine to the green-to-blue axis that still counts as that lamp. */
  lampCosine: 0.75,
  /** Share of the visible patch that must switch together for an unqualified reading. */
  clearShare: 0.35,
  /** Glow, in chroma percent, below which a reading is called faint. */
  faintGlow: 2.5,
};
export type LaneClockTuning = typeof LANE_CLOCK_TUNING;

/** Nobody has climbed the 15 m speed wall in under 4 s. */
const DEFAULT_MINIMUM = 4, DEFAULT_MAXIMUM = 90, PATCH_CELLS = 300, REFERENCE_CELLS = 320;
/** Armed green to running blue in the chroma plane below, a unit vector. */
const LAMP_U = 0.93, LAMP_V = -0.37;
const LAMP_SWITCHES = 20, OTHER_SWITCHES = 8;
const clamp = (value: number, low: number, high: number) => value < low ? low : value > high ? high : value;
const mean = (values: number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;

/** Chroma of small tiles over time, with whole-picture colour drift removed. */
interface Tiles {
  columns: number; rows: number; count: number; size: number;
  steps: number; times: Float64Array;
  /** Typical time between steps. A median, so stalls and dropped frames do not stretch it. */
  spacing: number;
  /** First native frame of each step, plus a final entry equal to the frame count. */
  first: Int32Array;
  u: Float32Array; v: Float32Array;
  /** 1 where most of the picture changed; 2 where it was one clean cut. */
  cut: Uint8Array;
}

/** Median of roughly centred values without sorting; range is +-limit. */
const BUCKETS = 512, histogram = new Int32Array(BUCKETS);
function quickMedian(values: Float32Array, length: number, limit: number) {
  histogram.fill(0);
  const scale = BUCKETS / (2 * limit);
  for (let index = 0; index < length; index++) {
    const bucket = (values[index] + limit) * scale | 0;
    histogram[bucket < 0 ? 0 : bucket >= BUCKETS ? BUCKETS - 1 : bucket]++;
  }
  const half = length / 2;
  let seen = 0;
  for (let bucket = 0; bucket < BUCKETS; bucket++) {
    const count = histogram[bucket];
    if (seen + count >= half && count) return (bucket + (half - seen) / count) / scale - limit;
    seen += count;
  }
  return 0;
}

function tileFrame(grid: FrameGrid, frame: number, tiles: Pick<Tiles, "columns" | "rows" | "size">, r: Float32Array, g: Float32Array, b: Float32Array) {
  const { columns, rows, size } = tiles, rgb = grid.rgb, stride = grid.columns * 3;
  let at = frame * grid.rows * stride;
  if (size === 2) {
    // The usual phone grid. Unrolled because this loop reads every pixel of the recording.
    for (let row = 0, tile = 0; row < rows; row++, at += 2 * stride) for (let a = at, c = at + stride, end = tile + columns; tile < end; tile++, a += 6, c += 6) {
      r[tile] += rgb[a] + rgb[a + 3] + rgb[c] + rgb[c + 3];
      g[tile] += rgb[a + 1] + rgb[a + 4] + rgb[c + 1] + rgb[c + 4];
      b[tile] += rgb[a + 2] + rgb[a + 5] + rgb[c + 2] + rgb[c + 5];
    }
    return;
  }
  for (let row = 0; row < rows; row++) for (let line = 0; line < size; line++, at += stride) {
    let source = at, tile = row * columns;
    for (let column = 0; column < columns; column++, tile++) {
      let red = 0, green = 0, blue = 0;
      for (let cell = 0; cell < size; cell++, source += 3) { red += rgb[source]; green += rgb[source + 1]; blue += rgb[source + 2]; }
      r[tile] += red; g[tile] += green; b[tile] += blue;
    }
  }
}

/** Isotropic chroma plane, in percent of brightness: u is blue minus green, v is red minus cyan. */
const chromaU = (r: number, g: number, b: number, bias: number) => 100 * (b - g) / (r + g + b + bias);
const chromaV = (r: number, g: number, b: number, bias: number) => 115.47 * (r - (g + b) / 2) / (r + g + b + bias);

function buildTiles(grid: FrameGrid, tuning: LaneClockTuning): Tiles {
  const size = Math.max(1, Math.round(grid.columns / 48));
  const columns = Math.floor(grid.columns / size), rows = Math.floor(grid.rows / size), count = columns * rows, frames = grid.times.length;
  const starts: number[] = [];
  let next = -Infinity;
  for (let frame = 0; frame < frames; frame++) if (grid.times[frame] >= next) { starts.push(frame); next = grid.times[frame] + tuning.stepSeconds * 0.98; }
  const steps = starts.length, first = Int32Array.from([...starts, frames]);
  const gaps = starts.slice(1).map((frame, index) => grid.times[frame] - grid.times[starts[index]]).sort((a, b) => a - b);
  const tiles: Tiles = { columns, rows, count, size, steps, first, spacing: gaps[gaps.length >> 1] || 1 / 30, times: Float64Array.from(starts, frame => grid.times[frame]),
    u: new Float32Array(steps * count), v: new Float32Array(steps * count), cut: new Uint8Array(steps + 1) };
  const r = new Float32Array(count), g = new Float32Array(count), b = new Float32Array(count), light = new Float32Array(count), previous = new Float32Array(count);
  const du = new Float32Array(count), dv = new Float32Array(count);
  const outU = tiles.u, outV = tiles.v, disturbed = new Float32Array(steps + 1), brightness = new Float32Array(steps);
  let driftU = 0, driftV = 0;
  for (let step = 0; step < steps; step++) {
    r.fill(0); g.fill(0); b.fill(0);
    // Two frames per step already halve the noise; reading all eight at 240 fps would not repay the time.
    const from = first[step], length = first[step + 1] - from, used = Math.min(2, length);
    for (let index = 0; index < used; index++) tileFrame(grid, from + index * (length >> 1), tiles, r, g, b);
    const bias = 30 * size * size * used, base = step * count, norm = 1 / (size * size * used);
    let changed = 0, bright = 0;
    for (let tile = 0; tile < count; tile++) bright += r[tile] + g[tile] + b[tile];
    bright *= norm;
    // Exposure can step in one frame; that rescales the picture, it does not replace it.
    const exposure = step ? bright / (brightness[step - 1] || 1) : 1;
    brightness[step] = bright;
    for (let tile = 0; tile < count; tile++) {
      const red = r[tile], green = g[tile], blue = b[tile], sum = red + green + blue, scale = 1 / (sum + bias);
      const u = 100 * (blue - green) * scale, v = 115.47 * (red - (green + blue) / 2) * scale;
      light[tile] = sum * norm;
      if (step) {
        du[tile] = u - outU[base - count + tile] - driftU; dv[tile] = v - outV[base - count + tile] - driftV;
        const now = light[tile], was = previous[tile] * exposure, apart = now > was ? now - was : was - now;
        if (apart > 0.06 * (now + was) + 12) changed++;
      }
      outU[base + tile] = u; outV[base + tile] = v;
    }
    if (step) {
      // Exposure and white balance move the whole picture; most of it is not a lamp.
      // Taking the median of changes keeps a head filling half the frame from posing as drift.
      driftU += quickMedian(du, count, 8); driftV += quickMedian(dv, count, 8);
      disturbed[step] = changed / count;
    }
    for (let tile = 0; tile < count; tile++) { outU[base + tile] -= driftU; outV[base + tile] -= driftV; }
    previous.set(light);
  }
  // A cut replaces the picture once. Someone walking past the lens disturbs it for a while.
  for (let step = 1; step < steps; step++) {
    const clean = Math.max(disturbed[step - 1], disturbed[step + 1]) < disturbed[step] / 3;
    if (disturbed[step] > tuning.cutShare * (clean ? 0.6 : 1)) tiles.cut[step] = clean ? 2 : 1;
    // Phones adjust exposure by fractions of a stop. Most of a stop in a fifth of a second is a fade.
    const fade = brightness[Math.min(steps - 1, step + 3)] / (brightness[Math.max(0, step - 3)] || 1);
    if (!tiles.cut[step] && (fade > 1.7 || fade < 0.6)) tiles.cut[step] = 1;
  }
  return tiles;
}

const stepsFor = (tiles: Tiles, seconds: number) => Math.max(2, Math.round(seconds / tiles.spacing));

/** Whether most of the picture changed close to this step, so no lamp can be read there. */
function upheaval(tiles: Tiles, step: number, reach: number) {
  for (let at = Math.max(1, step - reach); at <= Math.min(tiles.steps - 1, step + reach); at++) if (tiles.cut[at]) return true;
  return false;
}

interface Seed { step: number; column: number; row: number; score: number; u: number; v: number;
  /** Share of all sudden change in this step that agrees with this one. */
  alone: number; lampLike: boolean }

/** Steps where a whole patch changes colour together, suddenly, and stays changed. */
function findSwitches(tiles: Tiles, tuning: LaneClockTuning): Seed[] {
  const wide = tiles.columns >> 1, high = tiles.rows >> 1, blocks = wide * high, { steps, count, columns } = tiles;
  const u = new Float32Array(steps * blocks), v = new Float32Array(steps * blocks);
  for (let step = 0; step < steps; step++) for (let row = 0, block = step * blocks; row < high; row++) for (let column = 0; column < wide; column++, block++) {
    const tile = step * count + row * 2 * columns + column * 2;
    u[block] = (tiles.u[tile] + tiles.u[tile + 1] + tiles.u[tile + columns] + tiles.u[tile + columns + 1]) / 4;
    v[block] = (tiles.v[tile] + tiles.v[tile + 1] + tiles.v[tile + columns] + tiles.v[tile + columns + 1]) / 4;
  }
  const span = Math.min(3, stepsFor(tiles, tuning.levelSeconds));
  const su = new Float32Array(blocks), sv = new Float32Array(blocks), length = new Float32Array(blocks), found: Seed[] = [];
  // Running sums turn every window mean and spread into two lookups per block.
  const row = 3 * blocks, sums = new Float64Array((steps + 1) * row);
  for (let step = 0, at = 0; step < steps; step++) for (let block = 0; block < blocks; block++, at++) {
    const to = (step + 1) * row + block * 3, from = to - row;
    sums[to] = sums[from] + u[at]; sums[to + 1] = sums[from + 1] + v[at]; sums[to + 2] = sums[from + 2] + u[at] * u[at] + v[at] * v[at];
  }
  for (let step = 2; step < steps - 1; step++) {
    const before = Math.max(0, step - span), after = Math.min(steps, step + span), nb = 1 / (step - before), na = 1 / (after - step);
    for (let block = 0; block < blocks; block++) {
      const s0 = before * row + block * 3, s1 = step * row + block * 3, s2 = after * row + block * 3;
      const bu = (sums[s1] - sums[s0]) * nb, bv = (sums[s1 + 1] - sums[s0 + 1]) * nb, au = (sums[s2] - sums[s1]) * na, av = (sums[s2 + 1] - sums[s1 + 1]) * na;
      const eu = au - bu, ev = av - bv, size = Math.sqrt(eu * eu + ev * ev);
      su[block] = 0; sv[block] = 0;
      if (size < 0.4 * tuning.minimumGlow) continue;
      const here = step * blocks + block, last = here - blocks, share = ((u[here] - u[last]) * eu + (v[here] - v[last]) * ev) / (size * size);
      // Only the part of the lasting change that arrived in this one step counts, and
      // only against how still the block was on either side: people are never still.
      if (share < 0.35) continue;
      const spread = Math.max(0, (sums[s1 + 2] - sums[s0 + 2]) * nb - bu * bu - bv * bv) + Math.max(0, (sums[s2 + 2] - sums[s1 + 2]) * na - au * au - av * av);
      const gain = Math.min(1, share) * Math.min(tuning.seedCap, size / Math.sqrt(spread + 0.09)) / size;
      su[block] = eu * gain; sv[block] = ev * gain;
    }
    // Coherent sum over a neighbourhood about a tenth of the frame wide. Its strongest
    // few positions are kept, far enough apart to be different lanes.
    const local: Seed[] = [];
    for (let row = 1; row < high - 1; row++) for (let column = 1; column < wide - 1; column++) {
      let x = 0, y = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) { const block = (row + dy) * wide + column + dx; x += su[block]; y += sv[block]; }
      const score = Math.sqrt(x * x + y * y) / 9;
      if (score > tuning.seedFloor) local.push({ step, column: column * 2, row: row * 2, score, u: x / (score * 9), v: y / (score * 9), alone: 1, lampLike: Math.abs(x * LAMP_U + y * LAMP_V) > tuning.lampCosine * score * 9 });
    }
    local.sort((a, b) => b.score - a.score);
    const kept: Seed[] = [];
    for (const seed of local) {
      if (kept.every(other => Math.hypot(other.column - seed.column, other.row - seed.row) > columns * 0.2)) kept.push(seed);
      if (kept.length === 4) break;
    }
    // A lamp is one change of one colour. Encoder keyframes, focus hunting and phone
    // handling change many places at once, each its own way.
    if (kept.length) {
      let all = 0;
      for (let block = 0; block < blocks; block++) all += length[block] = Math.sqrt(su[block] * su[block] + sv[block] * sv[block]);
      for (const seed of kept) {
        let aligned = 0;
        for (let block = 0; block < blocks; block++) { const along = su[block] * seed.u + sv[block] * seed.v; if (along > 0.8 * length[block]) aligned += along; }
        seed.alone = aligned / (all || 1);
      }
    }
    found.push(...kept);
  }
  const distinct = found.filter(seed => {
    // Keep the sharpest step of each switch, and drop anything at a camera cut or fade.
    if (upheaval(tiles, seed.step, span)) return false;
    return found.every(other => other === seed || Math.abs(other.step - seed.step) > 2 || other.score < seed.score
      || Math.hypot(other.column - seed.column, other.row - seed.row) > columns * 0.15);
  }).sort((a, b) => b.score * b.alone - a.score * a.alone);
  // Real lane lights run between green and blue; skin, clothes and shadows rarely do.
  // Other hues still get a look, but cannot crowd out the likely ones.
  return [...distinct.filter(seed => seed.lampLike).slice(0, LAMP_SWITCHES), ...distinct.filter(seed => !seed.lampLike).slice(0, OTHER_SWITCHES)];
}

/** The lit patch around one switch: how far each tile moves, and in which direction. */
interface Patch {
  step: number;
  /** Unit chroma direction of the change at this switch. */
  u: number; v: number;
  tiles: Int32Array;
  /** Size of the change per tile, along (u, v). */
  size: Float32Array;
  weight: Float32Array;
  /** Colour before the switch, per tile, along (u, v). */
  before: Float32Array;
  peak: number;
  /** Mean over peak brightness: a glow falls away, a pasted graphic does not. */
  fullness: number;
  share: number;
  region: LaneRegion;
}

function readPatch(tiles: Tiles, seed: Seed, tuning: LaneClockTuning): Patch | null {
  const { step } = seed, { count, columns, rows, steps } = tiles, span = stepsFor(tiles, tuning.levelSeconds);
  // Skip the switching step and its neighbour: a frame can straddle the switch.
  const from = Math.max(0, step - 1 - span), to = Math.min(steps, step + 2 + span);
  if (step - 1 - from < 1 || to - step - 2 < 1) return null;
  const beforeU = new Float32Array(count), beforeV = new Float32Array(count), du = new Float32Array(count), dv = new Float32Array(count);
  for (let at = from; at < step - 1; at++) for (let tile = 0; tile < count; tile++) { beforeU[tile] += tiles.u[at * count + tile] / (step - 1 - from); beforeV[tile] += tiles.v[at * count + tile] / (step - 1 - from); }
  for (let at = step + 2; at < to; at++) for (let tile = 0; tile < count; tile++) { du[tile] += tiles.u[at * count + tile] / (to - step - 2); dv[tile] += tiles.v[at * count + tile] / (to - step - 2); }
  let x = 0, y = 0;
  for (let tile = 0; tile < count; tile++) { du[tile] -= beforeU[tile]; dv[tile] -= beforeV[tile]; }
  for (let row = Math.max(0, seed.row - 2); row < Math.min(rows, seed.row + 4); row++) for (let column = Math.max(0, seed.column - 2); column < Math.min(columns, seed.column + 4); column++) { x += du[row * columns + column]; y += dv[row * columns + column]; }
  const length = Math.hypot(x, y);
  if (length < 1e-6) return null;
  x /= length; y /= length;
  const size = new Float32Array(count), sudden = new Uint8Array(count);
  const here = step * count, last = here - count, after = Math.min(steps - 1, step + 1) * count, earlier = Math.max(0, step - 2) * count;
  for (let tile = 0; tile < count; tile++) {
    const amount = du[tile] * x + dv[tile] * y;
    if (amount < tuning.minimumGlow * 0.6 || amount < 0.8 * Math.sqrt(du[tile] * du[tile] + dv[tile] * dv[tile])) continue;
    const move = (a: number, b: number) => (tiles.u[a + tile] - tiles.u[b + tile]) * x + (tiles.v[a + tile] - tiles.v[b + tile]) * y;
    const jump = Math.max(move(here, last), move(after, last), move(here, earlier)) / amount;
    if (jump >= tuning.suddenness) { size[tile] = amount; sudden[tile] = 1; }
  }
  // Grow the connected glow from the brightest tile near the seed.
  let start = -1;
  for (let row = Math.max(0, seed.row - 3); row < Math.min(rows, seed.row + 5); row++) for (let column = Math.max(0, seed.column - 3); column < Math.min(columns, seed.column + 5); column++) {
    const tile = row * columns + column;
    if (sudden[tile] && (start < 0 || size[tile] > size[start])) start = tile;
  }
  if (start < 0) return null;
  const members = [start], seen = new Uint8Array(count);
  seen[start] = 1;
  for (let index = 0; index < members.length; index++) {
    const row = members[index] / columns | 0, column = members[index] % columns;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const r = row + dy, c = column + dx, tile = r * columns + c;
      if (r < 0 || c < 0 || r >= rows || c >= columns || seen[tile] || !sudden[tile]) continue;
      seen[tile] = 1; members.push(tile);
    }
  }
  members.sort((a, b) => size[b] - size[a]);
  const peak = size[members[Math.min(members.length - 1, 3)]], floor = Math.max(tuning.minimumGlow, tuning.glowFloor * peak);
  const lit = members.filter(tile => size[tile] >= floor);
  if (peak < tuning.minimumGlow || lit.length < Math.max(6, tuning.minimumArea * count)) return null;
  const used = lit.slice(0, PATCH_CELLS);
  const total = lit.reduce((sum, tile) => sum + size[tile], 0);
  // The region is where the light is strongest, which is what a person would point at.
  const core = lit.filter(tile => size[tile] >= 0.4 * peak);
  const xs = core.map(tile => tile % columns), ys = core.map(tile => tile / columns | 0);
  const left = Math.min(...xs), right = Math.max(...xs) + 1, top = Math.min(...ys), bottom = Math.max(...ys) + 1;
  return {
    step, u: x, v: y, peak, share: lit.length / count, fullness: total / lit.length / peak,
    tiles: Int32Array.from(used), size: Float32Array.from(used, tile => size[tile]), weight: Float32Array.from(used, tile => size[tile] / used.reduce((sum, item) => sum + size[item], 0)),
    before: Float32Array.from(used, tile => beforeU[tile] * x + beforeV[tile] * y),
    region: { x: left / columns, y: top / rows, width: (right - left) / columns, height: (bottom - top) / rows },
  };
}

/** What the patch shows at every step, from the switch's own two colours. */
interface Reading {
  /** Weighted share of the patch reading armed, and running. The rest is hidden. */
  armed: Float32Array; running: Float32Array;
  /** Weighted change toward running in this step, as a share of a full switch. */
  change: Float32Array;
  noise: number;
}

function readStates(tiles: Tiles, patch: Patch, startsRun: boolean, tuning: LaneClockTuning, from: number, to: number): Reading {
  const { steps, count, columns, rows } = tiles, cells = patch.tiles.length;
  const armed = new Float32Array(steps), running = new Float32Array(steps), change = new Float32Array(steps);
  // Everything is measured against tiles spread over the rest of the picture, so slow
  // colour drift over a long climb cancels.
  const inside = new Set(patch.tiles), others: number[] = [], stride = Math.max(1, Math.floor(columns * rows / REFERENCE_CELLS));
  for (let tile = (stride / 2) | 0; tile < count; tile += stride) if (!inside.has(tile)) others.push(tile);
  const reference = Float32Array.from(others, tile => {
    let sum = 0; const begin = Math.max(0, patch.step - 5), end = Math.max(begin + 1, patch.step - 1);
    for (let at = begin; at < end; at++) sum += tiles.u[at * count + tile] * patch.u + tiles.v[at * count + tile] * patch.v;
    return sum / (end - begin);
  });
  const scratch = new Float32Array(others.length), previous = new Float32Array(cells);
  const sign = startsRun ? 1 : -1, offset = startsRun ? 0 : 1, band = tuning.voteBand;
  const allU = tiles.u, allV = tiles.v, pu = patch.u, pv = patch.v, where = patch.tiles, share = patch.weight, zero = patch.before, scale = patch.size.map(size => 1 / size);
  for (let step = from; step < to; step++) {
    const base = step * count;
    for (let index = 0; index < others.length; index++) scratch[index] = allU[base + others[index]] * pu + allV[base + others[index]] * pv - reference[index];
    const drift = quickMedian(scratch, others.length, 12);
    let a = 0, b = 0, moved = 0;
    for (let index = 0; index < cells; index++) {
      const tile = base + where[index], weight = share[index];
      // 0 is armed, 1 is running.
      const level = offset + sign * (allU[tile] * pu + allV[tile] * pv - drift - zero[index]) * scale[index];
      if (level > -band && level < band) a += weight; else if (level > 1 - band && level < 1 + band) b += weight;
      moved += weight * clamp(level - previous[index], -1.3, 1.3);
      previous[index] = level;
    }
    armed[step] = a; running[step] = b; change[step] = step > from ? moved : 0;
  }
  const spread = Array.from(change.subarray(from + 1, to), Math.abs).sort((a, b) => a - b);
  return { armed, running, change, noise: 1.48 * (spread[spread.length >> 1] ?? 0) + 1e-3 };
}

/** Purity of one state over a window, counting only what was visible. */
function purity(state: Float32Array, other: Float32Array, from: number, to: number) {
  let yes = 0, no = 0;
  for (let step = Math.max(0, from); step < to; step++) { yes += state[step]; no += other[step]; }
  return yes + no > 0.1 * Math.max(1, to - Math.max(0, from)) ? yes / (yes + no) : 0;
}

interface Edge { step: number; strength: number; share: number; before: number; after: number }
interface Interval { patch: Patch; reading: Reading; start: Edge; finish: Edge; run: number; misread: number; fit: number; seed: Seed }

/** Judge one step as a departure from `from` toward `to`. */
function judgeEdge(tiles: Tiles, reading: Reading, step: number, opens: boolean, tuning: LaneClockTuning): Edge | null {
  const sign = opens ? 1 : -1, { change } = reading, steps = tiles.steps, from = opens ? reading.armed : reading.running, to = opens ? reading.running : reading.armed;
  // A switch can straddle two frames.
  const strength = sign * change[step] + Math.max(0, sign * (change[step + 1] ?? 0));
  if (sign * change[step] <= 0 || strength < tuning.partnerSigma * reading.noise) return null;
  const context = stepsFor(tiles, tuning.contextSeconds), near = Math.max(2, stepsFor(tiles, 0.12));
  let seen = 0, left = 0, had = 0, has = 0, before = 0, after = 0;
  for (let at = Math.max(0, step - near); at < step; at++, before++) { seen += from[at]; had += to[at]; }
  for (let at = step + 1; at < Math.min(steps, step + 1 + near); at++, after++) { left += from[at]; has += to[at]; }
  if (!before || !after) return null;
  seen /= before; left /= after; had /= before; has /= after;
  if (seen < 0.1) return null;
  const share = strength / seen;
  if (share < tuning.partnerShare || Math.max(seen - left, has - had) < tuning.partnerShare * seen) return null;
  return { step, strength, share: Math.min(1, share), before: purity(from, to, step - context, step), after: purity(to, from, step + 1, Math.min(steps, step + 1 + context)) };
}

/** Pair one switch with its opposite edge. */
function pairSwitch(tiles: Tiles, patch: Patch, startsRun: boolean, limits: { minimum: number; maximum: number }, seed: Seed, tuning: LaneClockTuning): Interval[] {
  const { times, steps } = tiles, context = stepsFor(tiles, tuning.contextSeconds), anchorTime = times[patch.step];
  const judgeAnchor = (reading: Reading, strictness: number) => {
    const strict = { ...tuning, partnerSigma: tuning.partnerSigma * strictness };
    for (const step of [patch.step, patch.step - 1, patch.step + 1]) { const edge = judgeEdge(tiles, reading, step, startsRun, strict); if (edge) return edge; }
    return null;
  };
  let from = 0, to = steps;
  if (startsRun) { from = Math.max(0, patch.step - context - 2); while (to > 0 && times[to - 1] > anchorTime + limits.maximum + 1) to--; }
  else { to = Math.min(steps, patch.step + context + 3); while (from < steps && times[from] < anchorTime - limits.maximum - 1) from++; }
  const result: Interval[] = [];
  // Most colour changes are people. A second either side settles that before the whole climb is read.
  if (!judgeAnchor(readStates(tiles, patch, startsRun, tuning, Math.max(0, patch.step - 2 * context), Math.min(steps, patch.step + 2 * context)), 0.5)) return result;
  const reading = readStates(tiles, patch, startsRun, tuning, from, to), anchor = judgeAnchor(reading, 1);
  if (!anchor) return result;
  const candidates: Edge[] = [];
  for (let step = Math.max(from + 1, 1); step < to - 1; step++) {
    const total = startsRun ? times[step] - times[anchor.step] : times[anchor.step] - times[step];
    if (total < limits.minimum || total > limits.maximum) continue;
    const edge = judgeEdge(tiles, reading, step, !startsRun, tuning);
    if (edge && !upheaval(tiles, step, 3)) candidates.push(edge);
  }
  // The first coherent departure is the switch; later ones are the climber uncovering it.
  candidates.sort((a, b) => a.step - b.step);
  for (const edge of candidates) {
    const start = startsRun ? anchor : edge, finish = startsRun ? edge : anchor;
    if (start.before < tuning.purity || finish.after < tuning.purity || finish.before < tuning.purity) continue;
    let wrong = 0, right = 0, cut = false;
    for (let at = start.step + 1; at < finish.step; at++) {
      if (tiles.cut[at] === 2) { cut = true; break; }
      const armed = reading.armed[at], running = reading.running[at];
      if (armed > 2 * running && armed > 0.15) wrong++; else if (running > armed && running > 0.15) right++;
    }
    if (cut) continue;
    const misread = wrong * (times[finish.step] - times[start.step]) / Math.max(1, finish.step - start.step);
    if (misread > tuning.toleratedSeconds) continue;
    const run = right / Math.max(1, finish.step - start.step - 1);
    if (run < 0.5) continue;
    const fit = Math.pow(start.before * finish.before * finish.after * run * Math.min(1, start.share / 0.5) * Math.min(1, finish.share / 0.5), 1 / 6);
    result.push({ patch, reading, start, finish, run, misread, fit, seed });
    break;
  }
  return result;
}

/** Exact native frame of an edge, read from the tiles that visibly switched there. */
function refineEdge(grid: FrameGrid, tiles: Tiles, patch: Patch, startsRun: boolean, opens: boolean, step: number, tuning: LaneClockTuning) {
  const lead = Math.max(3, stepsFor(tiles, tuning.levelSeconds * 0.6)), firstStep = Math.max(0, step - lead), lastStep = Math.min(tiles.steps, step + 2 + lead);
  const from = tiles.first[firstStep], to = tiles.first[lastStep], frames = to - from, cells = patch.tiles.length;
  const r = new Float32Array(tiles.count), g = new Float32Array(tiles.count), b = new Float32Array(tiles.count), bias = 30 * tiles.size * tiles.size;
  const levels = new Float32Array(frames * cells), reference: Float32Array[] = [], rest: number[] = [], inside = new Set(patch.tiles);
  for (let tile = 7; tile < tiles.count; tile += 13) if (!inside.has(tile)) rest.push(tile);
  const flip = startsRun === opens ? 1 : -1;
  const project = (tile: number) => flip * (chromaU(r[tile], g[tile], b[tile], bias) * patch.u + chromaV(r[tile], g[tile], b[tile], bias) * patch.v);
  const scratch = new Float32Array(rest.length);
  for (let frame = 0; frame < frames; frame++) {
    r.fill(0); g.fill(0); b.fill(0); tileFrame(grid, from + frame, tiles, r, g, b);
    reference.push(Float32Array.from(rest, project));
    for (let index = 0; index < rest.length; index++) scratch[index] = reference[frame][index] - reference[0][index];
    const drift = quickMedian(scratch, rest.length, 12);
    for (let cell = 0; cell < cells; cell++) levels[frame * cells + cell] = project(patch.tiles[cell]) - drift;
  }
  // Levels just outside the switch; the two steps that may straddle it are left out.
  const low = Math.max(1, tiles.first[step - 1] - from), high = Math.min(frames - 1, tiles.first[Math.min(tiles.steps, step + 2)] - from);
  let weight = 0; const signal = new Float64Array(frames);
  for (let cell = 0; cell < cells; cell++) {
    let before = 0, after = 0;
    for (let frame = 0; frame < low; frame++) before += levels[frame * cells + cell] / low;
    for (let frame = high; frame < frames; frame++) after += levels[frame * cells + cell] / (frames - high);
    const moved = (after - before) / patch.size[cell];
    if (moved < 0.5 || moved > 1.5) continue;
    // Bright tiles carry the timing: codecs often delay faint ones by a frame.
    const w = patch.size[cell] * patch.size[cell];
    weight += w;
    for (let frame = 0; frame < frames; frame++) signal[frame] += w * (levels[frame * cells + cell] - before) / (after - before);
  }
  if (!weight) return tiles.first[step];
  // First frame at least half way to the new colour, looking only where the switch can be.
  for (let frame = Math.max(1, low - 1); frame < Math.min(frames, high + 1); frame++) if (signal[frame] / weight >= 0.5) return from + frame;
  return tiles.first[step];
}

/** Lanes are metres apart; readings of one lamp overlap or sit side by side. */
const sameLight = (a: LaneClock, b: LaneClock) => overlap(a.region, b.region) > 0.15 || Math.abs(a.region.x + a.region.width / 2 - b.region.x - b.region.width / 2) < 0.2
  || Math.abs(a.start.time - b.start.time) < 0.05 && Math.abs(a.finish.time - b.finish.time) < 0.05;
const overlap = (a: LaneRegion, b: LaneRegion) => {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x), height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height / Math.min(a.width * a.height, b.width * b.height) : 0;
};
const seconds = (value: number) => `${value.toFixed(3)} s`;
const percent = (value: number) => `${Math.round(100 * value)}%`;

function describe(grid: FrameGrid, tiles: Tiles, interval: Interval, startsRun: boolean, tuning: LaneClockTuning): LaneClock {
  const { patch, start, finish } = interval;
  const startFrame = refineEdge(grid, tiles, patch, startsRun, true, start.step, tuning), finishFrame = refineEdge(grid, tiles, patch, startsRun, false, finish.step, tuning);
  const startTime = grid.times[startFrame], finishTime = grid.times[finishFrame], total = finishTime - startTime;
  // Direction of armed -> running in the chroma plane.
  const bluer = (startsRun ? 1 : -1) * (patch.u * LAMP_U + patch.v * LAMP_V);
  const concerns: string[] = [], evidence = [
    `The floor light changed at ${seconds(startTime)} and changed back at ${seconds(finishTime)}.`,
    `It read as running in ${percent(interval.run)} of the frames between them.`,
    `${percent(start.share)} of the visible patch switched together at the start and ${percent(finish.share)} at the finish.`,
  ];
  let level = 2;
  const lower = (to: number, concern: string) => { level = Math.min(level, to); concerns.push(concern); };
  const armedBefore = tiles.times[start.step] - tiles.times[0], armedAfter = tiles.times[tiles.steps - 1] - tiles.times[finish.step];
  if (bluer < tuning.lampCosine) lower(1, "The light is not the usual green to blue, so check which colour means running.");
  if (interval.run < 0.85) lower(interval.run < 0.7 ? 0 : 1, "The light was hidden for part of the climb.");
  if (start.before < 0.9 || finish.before < 0.9 || finish.after < 0.9) lower(1, "The light's colour was mixed around one of the changes.");
  if (interval.misread > tuning.toleratedSeconds / 2) lower(1, "Part of the light still looked armed just after the start.");
  if (start.share < tuning.clearShare || finish.share < tuning.clearShare) lower(1, "Only a small part of the light was visible at one of the changes.");
  if (armedBefore < 0.3) lower(1, "The recording begins just before the light changes.");
  if (armedAfter < 0.3) lower(1, "The recording ends just after the light changes back.");
  if (patch.peak < tuning.faintGlow) lower(1, "The light is faint in this recording.");
  if (interval.seed.alone < tuning.alone) lower(0, "Many other parts of the picture changed at the same moment.");
  if (patch.fullness > tuning.fullness) lower(0, "The patch has hard edges, more like a graphic than a glow.");
  if (patch.region.y + patch.region.height / 2 < 0.5) lower(0, "The light is in the upper half of the picture, not on the floor.");
  const gap = Math.max(startTime - grid.times[Math.max(0, startFrame - 1)], finishTime - grid.times[Math.max(0, finishFrame - 1)]);
  if (gap > 0.055) lower(1, `Frames around the changes are up to ${Math.round(gap * 1000)} ms apart, which limits the precision.`);
  // One doubt can be explained away; two together are how a coincidence looks.
  if (concerns.length > 1) level = 0;
  const middleX = patch.region.x + patch.region.width / 2, middleY = patch.region.y + patch.region.height / 2;
  const confidence: LaneClockConfidence = level === 2 ? "High" : level === 1 ? "Medium" : "Low";
  return {
    id: `lane:${middleX.toFixed(2)}:${middleY.toFixed(2)}`, region: patch.region,
    start: { time: startTime, previousTime: grid.times[Math.max(0, startFrame - 1)] },
    finish: { time: finishTime, previousTime: grid.times[Math.max(0, finishFrame - 1)] },
    total, confidence, fit: clamp(interval.fit, 0, 1), evidence, concerns,
  };
}

export function fitLaneClocks(grid: FrameGrid, options: LaneClockOptions = {}, tuning: LaneClockTuning = LANE_CLOCK_TUNING, debug?: (...items: unknown[]) => void): LaneClockResult {
  const frames = grid.times.length, minimum = options.minimumTotal ?? DEFAULT_MINIMUM, maximum = options.maximumTotal ?? DEFAULT_MAXIMUM;
  if (frames < 8 || grid.columns < 4 || grid.rows < 4 || grid.rgb.length < frames * grid.columns * grid.rows * 3) return { clocks: [], reason: "The recording has too few readable frames." };
  if (grid.times[frames - 1] - grid.times[0] < minimum) return { clocks: [], reason: `The recording is shorter than ${minimum} s.` };
  const tiles = buildTiles(grid, tuning), seeds = findSwitches(tiles, tuning), intervals: (Interval & { startsRun: boolean })[] = [];
  const patches: Patch[] = [];
  for (const seed of seeds) {
    const patch = readPatch(tiles, seed, tuning);
    debug?.("seed", tiles.times[seed.step].toFixed(3), (seed.column / tiles.columns).toFixed(2), (seed.row / tiles.rows).toFixed(2), seed.score.toFixed(2), "alone", seed.alone.toFixed(2), patch && `peak ${patch.peak.toFixed(1)} n ${patch.tiles.length} dir ${patch.u.toFixed(2)},${patch.v.toFixed(2)} full ${patch.fullness.toFixed(2)}`);
    // Neighbouring seeds often grow into the same glow.
    if (!patch || patches.some(other => other.step === patch.step && other.tiles[0] === patch.tiles[0])) continue;
    patches.push(patch);
    // Blue-green lamps say which way round they are. Any other hue is tried both ways.
    const towardBlue = patch.u * LAMP_U + patch.v * LAMP_V, roles = towardBlue > tuning.lampCosine ? [true] : towardBlue < -tuning.lampCosine ? [false] : [true, false];
    for (const startsRun of roles) for (const interval of pairSwitch(tiles, patch, startsRun, { minimum, maximum }, seed, tuning)) {
      debug?.("  pair", startsRun, tiles.times[interval.start.step].toFixed(3), tiles.times[interval.finish.step].toFixed(3), interval.fit.toFixed(2), JSON.stringify([interval.start, interval.finish, interval.run, interval.misread]));
      const time = tiles.times[interval.start.step];
      if (options.startWindow && (time < options.startWindow.start || time > options.startWindow.end)) continue;
      intervals.push({ ...interval, startsRun });
    }
  }
  if (!intervals.length) return { clocks: [], reason: patches.length ? "A light changed, but not on and then back again around a climb." : "No floor light change is visible in this recording." };
  // Brighter patches time better, but a poor fit is not rescued by brightness.
  const worth = (interval: Interval) => interval.fit * interval.fit * Math.min(1, 0.6 + interval.patch.peak / 20) * Math.min(1, 0.4 + interval.seed.alone);
  intervals.sort((a, b) => worth(b) - worth(a));
  const rank = { High: 2, Medium: 1, Low: 0 }, clocks: { clock: LaneClock; interval: Interval }[] = [];
  for (const interval of intervals) {
    const clock = describe(grid, tiles, interval, interval.startsRun, tuning);
    const rival = clocks.find(({ clock: other }) => clock.start.time < other.finish.time && clock.finish.time > other.start.time && sameLight(clock, other));
    if (!rival) { clocks.push({ clock, interval }); continue; }
    // The same lamp, read from its other edge or from a part that was uncovered late.
    // A shared finish with a later start is exactly what a climber stepping off the
    // light looks like, so it is no contradiction. Anything else is.
    const start = clock.start.time - rival.clock.start.time, finish = clock.finish.time - rival.clock.finish.time;
    // Agreement from both edges is the strongest evidence there is, so the cleaner description stands.
    if (Math.max(Math.abs(start), Math.abs(finish)) < 0.001 && rank[clock.confidence] > rank[rival.clock.confidence]) { rival.clock = clock; continue; }
    const uncovered = Math.abs(finish) < 0.05 && start > 0;
    if (!uncovered && Math.max(Math.abs(start), Math.abs(finish)) > 0.05 && worth(interval) > 0.8 * worth(rival.interval) && rival.clock.confidence === "High") {
      rival.clock.confidence = "Medium"; rival.clock.concerns.push(`Another reading of the same light gives ${seconds(clock.total)}.`);
    }
  }
  const climber = options.climber;
  const distance = (clock: LaneClock) => climber ? Math.abs(clock.region.x + clock.region.width / 2 - climber.x - climber.width / 2) : 0;
  clocks.sort((a, b) => climber && Math.abs(distance(a.clock) - distance(b.clock)) > 0.1 ? distance(a.clock) - distance(b.clock)
    : rank[b.clock.confidence] - rank[a.clock.confidence] || worth(b.interval) - worth(a.interval));
  // A doubtful extra reading beside a sound one is noise, not a second lane.
  const kept = clocks.filter(({ clock }, index) => !index || clock.confidence !== "Low" || clocks[0].clock.confidence === "Low");
  const ids = new Map<string, number>(), result = kept.map(({ clock }) => {
    const seen = ids.get(clock.id) ?? 0; ids.set(clock.id, seen + 1);
    return seen ? { ...clock, id: `${clock.id}:${seen + 1}` } : clock;
  });
  return { clocks: result, reason: result[0].confidence === "High" ? null : result[0].concerns[0] ?? "The light's interval is uncertain." };
}
