import type { FrameGrid, LaneClock, LaneClockConfidence, LaneClockOptions, LaneClockResult, LaneRegion } from "./types";

/**
 * Fits "armed -> running -> armed" lane lights in a decoded colour grid.
 *
 * What makes a lamp switch recognisable is physics, not a particular colour:
 * its glow lands on a wide patch of floor and wall, and every visible part of
 * that patch changes by the same colour in the same frame, then stays put. The
 * wall under the light is still the same wall, so its brightness hardly moves.
 * A person crossing the patch changes it piece by piece, and replaces the wall.
 *
 *  1. find frames where a patch steps that way (switches);
 *  2. learn the patch's two colours from a clean switch, so every later frame
 *     can be read as armed, running, or hidden, part by part;
 *  3. pair the switch with its opposite, so that the patch reads armed before,
 *     running throughout, and armed after;
 *  4. accept an edge only where parts of the patch were positively seen in both
 *     colours, right before and right after it;
 *  5. time each edge on native frames, from those parts.
 *
 * A climber standing over the light hides some of it. Hidden parts do not vote,
 * and a part that was hidden before a change says nothing about when it happened.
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
  /** A cell votes for a state when its colour lies within this fraction of a full switch from it. */
  voteBand: 0.35,
  /** A partner switch must stand this many robust deviations above the patch's ordinary frame-to-frame change. */
  partnerSigma: 6,
  /** How pure the armed and running states must read. */
  purity: 0.75,
  /** How long the patch may misread around an occluded switch. */
  toleratedSeconds: 0.4,
  /** Window in which the state before and after an edge is judged. */
  contextSeconds: 0.5,
  /** Window either side of an edge in which each cell must be seen in its two colours. */
  witnessSeconds: 0.13,
  /** A cell this many log units brighter or darker than under the light is covered by something. Shadows stay within it. */
  surface: 0.7,
  /** Largest log change in brightness a lamp causes on its own, before its colour is considered. */
  sameWall: 0.08,
  /** ...plus this much per chroma percent, since a strong lamp also adds light. */
  lampLight: 0.015,
  /** Of the cells that say anything about an edge, this share must have been seen to switch at it. */
  agreement: 0.5,
  /** Smallest share of the patch that must be seen switching. */
  witnessed: 0.1,
  /** At a finish nobody is in the way as a rule: this much of what showed the running colour must change back together. */
  together: 0.45,
  /**
   * What each sign of something moving in front of the light may reach before it alone gives the edge away.
   * They add up in squares: cells switching this many steps apart (less where steps are long, since a moving edge then crosses in fewer),
   */
  ragged: 0.65,
  /** half of the cells changing brightness by this much just before (log units), */
  restless: 0.025,
  /** a fifth of them by this much just after, when a climber's shadow may move, */
  settling: 0.2,
  /** cells whose brightness jumped with the colour, relative to those where only the colour did, */
  replaced: 0.05,
  /** cells that disagree with the switch, */
  dissent: 0.4,
  /** and change that had already been arriving gradually, relative to the switch. */
  early: 0.35,
  /** Combined signs up to here are a clean switch. */
  clean: 1.15,
  /** Combined signs from here on are not believed. */
  disturbed: 1.3,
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
  /** Share of the patch that must be seen switching for an unqualified reading. */
  clearShare: 0.25,
  /** Glow, in chroma percent, below which a reading is called faint. */
  faintGlow: 2.5,
  /** Speed climbs over this are possible, but slow motion is the likelier explanation. */
  longSeconds: 20,
};
export type LaneClockTuning = typeof LANE_CLOCK_TUNING;

/** Nobody has climbed the 15 m speed wall in under 4 s. */
const DEFAULT_MINIMUM = 4, DEFAULT_MAXIMUM = 90, PATCH_CELLS = 300, REFERENCE_CELLS = 200;
/** Armed green to running blue in the chroma plane below, a unit vector. */
const LAMP_U = 0.93, LAMP_V = -0.37;
/** Switches followed up in every half minute, so a long session keeps all its climbs. */
const QUOTA_SECONDS = 30, LAMP_SWITCHES = 14, OTHER_SWITCHES = 5;
const clamp = (value: number, low: number, high: number) => value < low ? low : value > high ? high : value;

/**
 * The recording as small tiles over time. Only per-step summaries are kept, and
 * tile colours are read back from the grid when needed, so memory does not grow
 * with the number of tiles.
 */
interface Tiles {
  grid: FrameGrid;
  columns: number; rows: number; count: number; size: number;
  steps: number; times: Float64Array;
  /** Typical time between steps. A median, so stalls and dropped frames do not stretch it. */
  spacing: number;
  /** First native frame of each step, plus a final entry equal to the frame count. */
  first: Int32Array;
  /** Whole-picture colour drift, already removed from everything read through readTiles. */
  driftU: Float32Array; driftV: Float32Array;
  /** Tiles spread over the picture, with their colour and brightness at every step. */
  reference: Int32Array; referenceU: Float32Array; referenceV: Float32Array; referenceLight: Float32Array;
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

/** Two frames per step already halve the noise; reading all eight at 240 fps would not repay the time. */
const framesUsed = (tiles: Pick<Tiles, "first">, step: number) => Math.min(2, tiles.first[step + 1] - tiles.first[step]);

/** Colour and brightness of some tiles at one step. */
function readTiles(tiles: Tiles, step: number, where: Int32Array, u: Float32Array, v: Float32Array, light: Float32Array, at = 0) {
  const { grid, columns, size, first } = tiles, { rgb } = grid, stride = grid.columns * 3, frameBytes = grid.rows * stride;
  const used = framesUsed(tiles, step), gap = (first[step + 1] - first[step]) >> 1, cells = size * size * used, bias = 30 * cells, du = tiles.driftU[step], dv = tiles.driftV[step];
  for (let index = 0; index < where.length; index++) {
    const tile = where[index], row = tile / columns | 0;
    let red = 0, green = 0, blue = 0, base = first[step] * frameBytes + row * size * stride + (tile - row * columns) * size * 3;
    if (size === 2) for (let frame = 0; frame < used; frame++, base += gap * frameBytes) {
      const next = base + stride;
      red += rgb[base] + rgb[base + 3] + rgb[next] + rgb[next + 3]; green += rgb[base + 1] + rgb[base + 4] + rgb[next + 1] + rgb[next + 4]; blue += rgb[base + 2] + rgb[base + 5] + rgb[next + 2] + rgb[next + 5];
    } else for (let frame = 0; frame < used; frame++, base += gap * frameBytes) for (let line = 0, from = base; line < size; line++, from += stride) {
      for (let cell = from, end = from + size * 3; cell < end; cell += 3) { red += rgb[cell]; green += rgb[cell + 1]; blue += rgb[cell + 2]; }
    }
    const sum = red + green + blue + bias, scale = 1 / sum;
    u[at + index] = 100 * (blue - green) * scale - du; v[at + index] = 115.47 * (red - (green + blue) / 2) * scale - dv; light[at + index] = sum / cells;
  }
}

const stepsFor = (tiles: Pick<Tiles, "spacing">, seconds: number) => Math.max(2, Math.round(seconds / tiles.spacing));

/** Whether most of the picture changed close to this step, so no lamp can be read there. */
function upheaval(tiles: Tiles, step: number, reach: number) {
  for (let at = Math.max(1, step - reach); at <= Math.min(tiles.steps - 1, step + reach); at++) if (tiles.cut[at]) return true;
  return false;
}

interface Seed { step: number; column: number; row: number; score: number; u: number; v: number;
  /** Share of all sudden change in this step that agrees with this one. */
  alone: number; lampLike: boolean }

/** One pass over the recording: whole-picture drift, camera cuts, and steps where a patch changes colour together. */
function scan(grid: FrameGrid, tuning: LaneClockTuning): { tiles: Tiles; seeds: Seed[] } {
  const size = Math.max(1, Math.round(grid.columns / 48));
  const columns = Math.floor(grid.columns / size), rows = Math.floor(grid.rows / size), count = columns * rows, frames = grid.times.length;
  const starts: number[] = [];
  let next = -Infinity;
  for (let frame = 0; frame < frames; frame++) if (grid.times[frame] >= next) { starts.push(frame); next = grid.times[frame] + tuning.stepSeconds * 0.98; }
  const steps = starts.length, first = Int32Array.from([...starts, frames]);
  const gaps = starts.slice(1).map((frame, index) => grid.times[frame] - grid.times[starts[index]]).sort((a, b) => a - b);
  const stride = Math.max(1, Math.floor(count / REFERENCE_CELLS)), reference = Int32Array.from({ length: Math.ceil((count - (stride >> 1)) / stride) }, (_, index) => (stride >> 1) + index * stride);
  const tiles: Tiles = { grid, columns, rows, count, size, steps, first, spacing: gaps[gaps.length >> 1] || 1 / 30, times: Float64Array.from(starts, frame => grid.times[frame]),
    driftU: new Float32Array(steps), driftV: new Float32Array(steps), reference,
    referenceU: new Float32Array(steps * reference.length), referenceV: new Float32Array(steps * reference.length), referenceLight: new Float32Array(steps * reference.length), cut: new Uint8Array(steps + 1) };
  const r = new Float32Array(count), g = new Float32Array(count), b = new Float32Array(count), light = new Float32Array(count), previous = new Float32Array(count);
  const u = new Float32Array(count), v = new Float32Array(count), oldU = new Float32Array(count), oldV = new Float32Array(count), du = new Float32Array(count), dv = new Float32Array(count);
  const disturbed = new Float32Array(steps + 1), brightness = new Float32Array(steps);
  const span = Math.min(3, stepsFor(tiles, tuning.levelSeconds)), finder = switchFinder(columns, rows, steps, span, tuning);
  let driftU = 0, driftV = 0;
  for (let step = 0; step < steps; step++) {
    r.fill(0); g.fill(0); b.fill(0);
    const from = first[step], length = first[step + 1] - from, used = Math.min(2, length);
    for (let index = 0; index < used; index++) tileFrame(grid, from + index * (length >> 1), tiles, r, g, b);
    const bias = 30 * size * size * used, norm = 1 / (size * size * used);
    let changed = 0, bright = 0;
    for (let tile = 0; tile < count; tile++) bright += r[tile] + g[tile] + b[tile];
    bright *= norm;
    // Exposure can step in one frame; that rescales the picture, it does not replace it.
    const exposure = step ? bright / (brightness[step - 1] || 1) : 1;
    brightness[step] = bright;
    for (let tile = 0; tile < count; tile++) {
      const red = r[tile], green = g[tile], blue = b[tile], sum = red + green + blue, scale = 1 / (sum + bias);
      u[tile] = 100 * (blue - green) * scale; v[tile] = 115.47 * (red - (green + blue) / 2) * scale; light[tile] = sum * norm;
      if (step) {
        du[tile] = u[tile] - oldU[tile] - driftU; dv[tile] = v[tile] - oldV[tile] - driftV;
        const now = light[tile], was = previous[tile] * exposure, apart = now > was ? now - was : was - now;
        if (apart > 0.06 * (now + was) + 12) changed++;
      }
    }
    if (step) {
      // Exposure and white balance move the whole picture; most of it is not a lamp.
      // Taking the median of changes keeps a head filling half the frame from posing as drift.
      driftU += quickMedian(du, count, 8); driftV += quickMedian(dv, count, 8);
      disturbed[step] = changed / count;
    }
    tiles.driftU[step] = driftU; tiles.driftV[step] = driftV;
    for (let tile = 0; tile < count; tile++) { u[tile] -= driftU; v[tile] -= driftV; }
    for (let index = 0, at = step * reference.length; index < reference.length; index++, at++) {
      const tile = reference[index]; tiles.referenceU[at] = u[tile]; tiles.referenceV[at] = v[tile]; tiles.referenceLight[at] = light[tile] + 30;
    }
    finder.push(u, v);
    oldU.set(u); oldV.set(v); previous.set(light);
  }
  // A cut replaces the picture once. Someone walking past the lens disturbs it for a while.
  for (let step = 1; step < steps; step++) {
    const clean = Math.max(disturbed[step - 1], disturbed[step + 1]) < disturbed[step] / 3;
    if (disturbed[step] > tuning.cutShare * (clean ? 0.6 : 1)) tiles.cut[step] = clean ? 2 : 1;
    // Phones adjust exposure by fractions of a stop. Most of a stop in a fifth of a second is a fade.
    const fade = brightness[Math.min(steps - 1, step + 3)] / (brightness[Math.max(0, step - 3)] || 1);
    if (!tiles.cut[step] && (fade > 1.7 || fade < 0.6)) tiles.cut[step] = 1;
  }
  const found = finder.finish(), near = columns * 0.08;
  // Keep the sharpest step of each switch, and drop anything at a camera cut or fade.
  const distinct = found.filter((seed, index) => {
    if (upheaval(tiles, seed.step, span)) return false;
    const beaten = (other: Seed) => other.score >= seed.score && Math.hypot(other.column - seed.column, other.row - seed.row) <= near;
    for (let at = index - 1; at >= 0 && seed.step - found[at].step <= 2; at--) if (beaten(found[at])) return false;
    for (let at = index + 1; at < found.length && found[at].step - seed.step <= 2; at++) if (beaten(found[at])) return false;
    return true;
  });
  return { tiles, seeds: distinct };
}

/** Finds steps where a whole patch changes colour together, suddenly, and stays changed. Holds a few steps at a time. */
function switchFinder(columns: number, rows: number, steps: number, span: number, tuning: LaneClockTuning) {
  const wide = columns >> 1, high = rows >> 1, blocks = wide * high, RING = 8, row = 3 * blocks, found: Seed[] = [];
  const ringU = new Float32Array(RING * blocks), ringV = new Float32Array(RING * blocks);
  // Running sums turn every window mean and spread into two lookups per block.
  const sums = new Float64Array(RING * row);
  const su = new Float32Array(blocks), sv = new Float32Array(blocks), length = new Float32Array(blocks);
  let pushed = 0;
  const examine = (step: number) => {
    const before = Math.max(0, step - span), after = Math.min(steps, step + span), nb = 1 / (step - before), na = 1 / (after - step);
    const r0 = before % RING * row, r1 = step % RING * row, r2 = after % RING * row, now = step % RING * blocks, was = (step - 1) % RING * blocks;
    let active = 0;
    for (let block = 0; block < blocks; block++) {
      const s0 = r0 + block * 3, s1 = r1 + block * 3, s2 = r2 + block * 3;
      const bu = (sums[s1] - sums[s0]) * nb, bv = (sums[s1 + 1] - sums[s0 + 1]) * nb, au = (sums[s2] - sums[s1]) * na, av = (sums[s2 + 1] - sums[s1 + 1]) * na;
      const eu = au - bu, ev = av - bv, square = eu * eu + ev * ev;
      su[block] = 0; sv[block] = 0;
      if (square < 0.16 * tuning.minimumGlow * tuning.minimumGlow) continue;
      const share = ((ringU[now + block] - ringU[was + block]) * eu + (ringV[now + block] - ringV[was + block]) * ev) / square;
      // Only the part of the lasting change that arrived in this one step counts, and
      // only against how still the block was on either side: people are never still.
      if (share < 0.35) continue;
      const spread = Math.max(0, (sums[s1 + 2] - sums[s0 + 2]) * nb - bu * bu - bv * bv) + Math.max(0, (sums[s2 + 2] - sums[s1 + 2]) * na - au * au - av * av), size = Math.sqrt(square);
      const gain = Math.min(1, share) * Math.min(tuning.seedCap, size / Math.sqrt(spread + 0.09)) / size;
      su[block] = eu * gain; sv[block] = ev * gain; active++;
    }
    if (active < 2) return;
    // Coherent sum over a neighbourhood about a tenth of the frame wide. Its strongest
    // few positions are kept, far enough apart to be different lanes.
    const local: Seed[] = [], floor = (tuning.seedFloor * 9) ** 2;
    for (let line = 1; line < high - 1; line++) for (let column = 1; column < wide - 1; column++) {
      let x = 0, y = 0;
      for (let block = (line - 1) * wide + column, last = block + 2 * wide; block <= last; block += wide) { x += su[block - 1] + su[block] + su[block + 1]; y += sv[block - 1] + sv[block] + sv[block + 1]; }
      const square = x * x + y * y;
      if (square <= floor) continue;
      const size = Math.sqrt(square);
      local.push({ step, column: column * 2, row: line * 2, score: size / 9, u: x / size, v: y / size, alone: 1, lampLike: Math.abs(x * LAMP_U + y * LAMP_V) > tuning.lampCosine * size });
    }
    if (!local.length) return;
    local.sort((a, b) => b.score - a.score);
    const kept: Seed[] = [];
    for (const seed of local) {
      if (kept.every(other => Math.hypot(other.column - seed.column, other.row - seed.row) > columns * 0.09)) kept.push(seed);
      if (kept.length === 6) break;
    }
    // A lamp is one change of one colour. Encoder keyframes, focus hunting and phone
    // handling change many places at once, each its own way.
    let all = 0;
    for (let block = 0; block < blocks; block++) all += length[block] = Math.sqrt(su[block] * su[block] + sv[block] * sv[block]);
    for (const seed of kept) {
      let aligned = 0;
      for (let block = 0; block < blocks; block++) { const along = su[block] * seed.u + sv[block] * seed.v; if (along > 0.8 * length[block]) aligned += along; }
      seed.alone = aligned / (all || 1);
    }
    found.push(...kept);
  };
  return {
    push(u: Float32Array, v: Float32Array) {
      const at = pushed % RING * blocks, from = pushed % RING * row, to = (pushed + 1) % RING * row;
      for (let line = 0, block = 0; line < high; line++) for (let column = 0, tile = line * 2 * columns; column < wide; column++, block++, tile += 2) {
        const x = (u[tile] + u[tile + 1] + u[tile + columns] + u[tile + columns + 1]) / 4, y = (v[tile] + v[tile + 1] + v[tile + columns] + v[tile + columns + 1]) / 4, k = block * 3;
        ringU[at + block] = x; ringV[at + block] = y;
        sums[to + k] = sums[from + k] + x; sums[to + k + 1] = sums[from + k + 1] + y; sums[to + k + 2] = sums[from + k + 2] + x * x + y * y;
      }
      pushed++;
      if (pushed - span >= 2) examine(pushed - span);
    },
    finish() {
      for (let step = Math.max(2, steps - span + 1); step < steps - 1; step++) examine(step);
      return found;
    },
  };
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
  /** Colour before the switch, per tile, along (u, v) and across it. */
  before: Float32Array; across: Float32Array;
  /** Change across (u, v) at the switch. */
  sideways: Float32Array;
  /** Brightness either side of the switch. */
  lightBefore: Float32Array; lightAfter: Float32Array;
  peak: number;
  /** Mean over peak brightness: a glow falls away, a pasted graphic does not. */
  fullness: number;
  share: number;
  /** Change that arrived gradually before this switch in the same place, relative to the switch. */
  early: number;
  region: LaneRegion;
}

/** The region is where the light is strongest, which is what a person would point at. */
function regionOf(tiles: Tiles, members: { tile: number; size: number }[], peak: number): LaneRegion {
  let left = tiles.columns, right = 0, top = tiles.rows, bottom = 0;
  for (const { tile, size } of members) {
    if (size < 0.4 * peak) continue;
    const column = tile % tiles.columns, row = tile / tiles.columns | 0;
    left = Math.min(left, column); right = Math.max(right, column + 1); top = Math.min(top, row); bottom = Math.max(bottom, row + 1);
  }
  return { x: left / tiles.columns, y: top / tiles.rows, width: (right - left) / tiles.columns, height: (bottom - top) / tiles.rows };
}

/** The whole picture around one step: its colours, and their average before the step and change after it. */
function readAround(tiles: Tiles, step: number, every: Int32Array, tuning: LaneClockTuning) {
  const { count, steps } = tiles, span = stepsFor(tiles, tuning.levelSeconds), wide = 2 * span;
  // Skip the switching step and its neighbour: a frame can straddle the switch.
  const from = Math.max(0, step - 1 - span), to = Math.min(steps, step + 2 + span), begin = Math.max(0, step - 1 - wide), end = Math.min(steps, step + 2 + wide);
  if (step - 1 - from < 1 || to - step - 2 < 1) return null;
  const allU = new Float32Array((end - begin) * count), allV = new Float32Array(allU.length), light = new Float32Array(count), lightBefore = new Float32Array(count), lightAfter = new Float32Array(count);
  for (let at = begin; at < end; at++) {
    readTiles(tiles, at, every, allU.subarray((at - begin) * count, (at - begin + 1) * count), allV.subarray((at - begin) * count, (at - begin + 1) * count), light);
    if (at >= from && at < step - 1) for (let tile = 0; tile < count; tile++) lightBefore[tile] += light[tile] / (step - 1 - from);
    if (at >= step + 2 && at < to) for (let tile = 0; tile < count; tile++) lightAfter[tile] += light[tile] / (to - step - 2);
  }
  const beforeU = new Float32Array(count), beforeV = new Float32Array(count), du = new Float32Array(count), dv = new Float32Array(count);
  const average = (first: number, last: number, outU: Float32Array, outV: Float32Array) => {
    const share = 1 / (last - first);
    for (let at = first; at < last; at++) for (let tile = 0, index = (at - begin) * count; tile < count; tile++, index++) { outU[tile] += allU[index] * share; outV[tile] += allV[index] * share; }
  };
  average(from, step - 1, beforeU, beforeV); average(step + 2, to, du, dv);
  for (let tile = 0; tile < count; tile++) { du[tile] -= beforeU[tile]; dv[tile] -= beforeV[tile]; }
  return { begin, end, allU, allV, lightBefore, lightAfter, beforeU, beforeV, du, dv };
}

function readPatch(tiles: Tiles, seed: Seed, around: NonNullable<ReturnType<typeof readAround>>, tuning: LaneClockTuning): Patch | null {
  const { step } = seed, { count, columns, rows, steps } = tiles, { begin, end, allU, allV, lightBefore, lightAfter, beforeU, beforeV, du, dv } = around;
  let x = 0, y = 0;
  for (let row = Math.max(0, seed.row - 2); row < Math.min(rows, seed.row + 4); row++) for (let column = Math.max(0, seed.column - 2); column < Math.min(columns, seed.column + 4); column++) { x += du[row * columns + column]; y += dv[row * columns + column]; }
  const length = Math.hypot(x, y);
  if (length < 1e-6) return null;
  x /= length; y /= length;
  const size = new Float32Array(count), sudden = new Uint8Array(count);
  const here = (step - begin) * count, last = here - count, after = (Math.min(steps - 1, step + 1) - begin) * count, earlier = (Math.max(0, step - 2) - begin) * count;
  for (let tile = 0; tile < count; tile++) {
    const amount = du[tile] * x + dv[tile] * y;
    if (amount < tuning.minimumGlow * 0.6 || amount < 0.8 * Math.sqrt(du[tile] * du[tile] + dv[tile] * dv[tile])) continue;
    const move = (a: number, b: number) => (allU[a + tile] - allU[b + tile]) * x + (allV[a + tile] - allV[b + tile]) * y;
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
  const used = lit.slice(0, PATCH_CELLS), total = lit.reduce((sum, tile) => sum + size[tile], 0), weight = used.reduce((sum, tile) => sum + size[tile], 0);
  const region = regionOf(tiles, lit.map(tile => ({ tile, size: size[tile] })), peak);
  // A moving edge changes its surroundings a little earlier and a little later too.
  let early = 0;
  const edge = (first: number, second: number, tile: number) => {
    let sum = 0; for (let at = 0; at < 2; at++) sum += (allU[(second + at - begin) * count + tile] - allU[(first + at - begin) * count + tile]) * x + (allV[(second + at - begin) * count + tile] - allV[(first + at - begin) * count + tile]) * y;
    return sum / 2;
  };
  const x0 = Math.max(0, Math.floor(region.x * columns) - 2), x1 = Math.min(columns, Math.ceil((region.x + region.width) * columns) + 2), y0 = Math.max(0, Math.floor(region.y * rows) - 2), y1 = Math.min(rows, Math.ceil((region.y + region.height) * rows) + 2);
  for (let row = y0; row < y1; row++) for (let column = x0; column < x1; column++) {
    const tile = row * columns + column, least = Math.max(floor, 0.4 * tuning.minimumGlow);
    if (step - 3 >= begin + 2) { const moved = edge(begin, step - 3, tile); if (moved > least) early += moved; }
  }
  return {
    step, u: x, v: y, peak, share: lit.length / count, fullness: total / lit.length / peak, early: early / total,
    tiles: Int32Array.from(used), size: Float32Array.from(used, tile => size[tile]), weight: Float32Array.from(used, tile => size[tile] / weight),
    before: Float32Array.from(used, tile => beforeU[tile] * x + beforeV[tile] * y), across: Float32Array.from(used, tile => beforeV[tile] * x - beforeU[tile] * y),
    sideways: Float32Array.from(used, tile => dv[tile] * x - du[tile] * y), region,
    lightBefore: Float32Array.from(used, tile => lightBefore[tile]), lightAfter: Float32Array.from(used, tile => lightAfter[tile]),
  };
}

const HIDDEN = 0, ARMED = 1, RUNNING = 2, LEVEL = 50;
/** What the patch shows over a stretch of steps, from the switch's own two colours. */
interface Reading {
  from: number; to: number;
  /** Weighted share of the patch reading armed, and running. The rest is hidden. */
  armed: Float32Array; running: Float32Array;
  /** Weighted change toward running in this step, as a share of a full switch. */
  change: Float32Array;
  /** Per step and cell: what it shows, and its brightness relative to the rest of the picture. */
  state: Uint8Array; light: Float32Array;
  /** How far each cell is from the colour before this switch (0) to the one after it (LEVEL). */
  level: Int8Array;
  noise: number;
}

/** Reads outward from the switch until the patch has plainly gone back to its other colour, or `reach` seconds. */
function readStates(tiles: Tiles, patch: Patch, startsRun: boolean, tuning: LaneClockTuning, back: number, ahead: number, stopAfter = Infinity): Reading {
  const { steps } = tiles, cells = patch.tiles.length, low = Math.max(0, patch.step - back), high = Math.min(steps, patch.step + ahead), length = high - low;
  const reading: Reading = { from: low, to: high, armed: new Float32Array(length), running: new Float32Array(length), change: new Float32Array(length), state: new Uint8Array(0), light: new Float32Array(0), level: new Int8Array(0), noise: 0 };
  // Everything is measured against tiles spread over the rest of the picture, so slow
  // colour drift over a long climb cancels.
  const inside = new Set(patch.tiles), others = Array.from(tiles.reference.keys()).filter(index => !inside.has(tiles.reference[index])), total = tiles.reference.length;
  const base = new Float32Array(others.length), baseAcross = new Float32Array(others.length), baseLight = new Float32Array(others.length);
  const begin = Math.max(0, patch.step - 5), end = Math.max(begin + 1, patch.step - 1);
  others.forEach((index, at) => { for (let step = begin; step < end; step++) {
    const u = tiles.referenceU[step * total + index], v = tiles.referenceV[step * total + index], share = 1 / (end - begin);
    base[at] += (u * patch.u + v * patch.v) * share; baseAcross[at] += (v * patch.u - u * patch.v) * share; baseLight[at] += tiles.referenceLight[step * total + index] * share;
  } });
  const scratch = new Float32Array(others.length), scratchAcross = new Float32Array(others.length), scratchLight = new Float32Array(others.length);
  const u = new Float32Array(cells), v = new Float32Array(cells), raw = new Float32Array(cells), band = tuning.voteBand, { size, weight, before, across, sideways } = patch;
  const parts: { state: Uint8Array; light: Float32Array; level: Int8Array; at: number }[] = [];
  const part = (from: number, to: number) => ({ state: new Uint8Array((to - from) * cells), light: new Float32Array((to - from) * cells), level: new Int8Array((to - from) * cells), at: from });
  /** One step into slot `slot` of a chunk; returns the levels' weighted change against `last`. */
  const readStep = (step: number, slot: number, { state, light, level: kept }: ReturnType<typeof part>, last: Float32Array | null, levels: Float32Array) => {
    const row = step * total;
    for (let index = 0; index < others.length; index++) {
      const at = row + others[index], a = tiles.referenceU[at], b = tiles.referenceV[at];
      scratch[index] = a * patch.u + b * patch.v - base[index]; scratchAcross[index] = b * patch.u - a * patch.v - baseAcross[index]; scratchLight[index] = tiles.referenceLight[at] / baseLight[index] - 1;
    }
    const drift = quickMedian(scratch, others.length, 12), driftAcross = quickMedian(scratchAcross, others.length, 12), exposure = 1 / (1 + quickMedian(scratchLight, others.length, 0.9));
    readTiles(tiles, step, patch.tiles, u, v, raw);
    let a = 0, b = 0, moved = 0;
    for (let cell = 0; cell < cells; cell++) {
      // 0 is the colour before this switch, 1 the colour after it.
      const level = (u[cell] * patch.u + v[cell] * patch.v - drift - before[cell]) / size[cell];
      const aside = v[cell] * patch.u - u[cell] * patch.v - driftAcross - across[cell], off = Math.max(band * size[cell], tuning.minimumGlow);
      let shows = HIDDEN;
      if (level > -band && level < band) { if (Math.abs(aside) < off) shows = startsRun ? ARMED : RUNNING; }
      else if (level > 1 - band && level < 1 + band && Math.abs(aside - sideways[cell]) < off) shows = startsRun ? RUNNING : ARMED;
      state[slot * cells + cell] = shows; light[slot * cells + cell] = raw[cell] * exposure; kept[slot * cells + cell] = clamp(level * LEVEL, -127, 127);
      if (shows === ARMED) a += weight[cell]; else if (shows === RUNNING) b += weight[cell];
      if (last) moved += weight[cell] * clamp(level - last[cell], -1.3, 1.3);
      levels[cell] = level;
    }
    reading.armed[step - low] = a; reading.running[step - low] = b;
    return startsRun ? moved : -moved;
  };
  const CHUNK = 64, limit = stopAfter / tiles.spacing;
  // Forwards from the switch, then backwards. Beyond the opposite edge only its context is needed.
  let forward = high, backward = low, levels = new Float32Array(cells), other = new Float32Array(cells), wrong = 0;
  const forwards = (first: number, stop: boolean) => {
    for (let chunk = first; chunk < high; chunk += CHUNK) {
      const upto = Math.min(high, chunk + CHUNK), piece = part(chunk, upto);
      parts.push(piece);
      for (let step = chunk; step < upto; step++) {
        reading.change[step - low] = readStep(step, step - chunk, piece, step > first ? levels : null, other); [levels, other] = [other, levels];
        if (stop && step > patch.step + 2 && reading.armed[step - low] > 2 * reading.running[step - low] && reading.armed[step - low] > 0.15) wrong++;
      }
      if (stop && wrong > limit) { forward = upto; return; }
    }
  };
  const backwards = (first: number) => {
    let later: Float32Array | null = null;
    for (let chunk = first; chunk > low; chunk -= CHUNK) {
      const start = Math.max(low, chunk - CHUNK), piece = part(start, chunk);
      parts.push(piece);
      for (let step = chunk - 1; step >= start; step--) {
        const moved: number = readStep(step, step - start, piece, later, other); if (later) reading.change[step + 1 - low] = -moved;
        [levels, other] = [other, levels]; later = levels;
        if (step < patch.step - 2 && reading.armed[step - low] > 2 * reading.running[step - low] && reading.armed[step - low] > 0.15) wrong++;
      }
      if (wrong > limit) { backward = start; return; }
    }
  };
  if (startsRun || stopAfter === Infinity) forwards(low, startsRun); else backwards(high);
  const kept = forward - backward, state = new Uint8Array(kept * cells), light = new Float32Array(kept * cells), level = new Int8Array(kept * cells);
  for (const piece of parts) { const at = (piece.at - backward) * cells; state.set(piece.state, at); light.set(piece.light, at); level.set(piece.level, at); }
  const cut = (values: Float32Array) => values.subarray(backward - low, forward - low);
  const change = cut(reading.change), spread = Array.from(change.subarray(1), Math.abs).sort((a, b) => a - b);
  return { from: backward, to: forward, armed: cut(reading.armed), running: cut(reading.running), change, state, light, level, noise: 1.48 * (spread[spread.length >> 1] ?? 0) + 1e-3 };
}

interface Edge { step: number;
  /** Share of the patch positively seen in one colour right before and in the other right after, on the same wall. */
  witnessed: number;
  /** Of everything the patch said about this edge, the share that saw the switch. */
  agreement: number;
  /** witnessed, relative to what was visible in the old colour just before. */
  share: number;
  before: number; after: number;
  /** How much this looks like something moving in front of the wall rather than a lamp. Below 1 is a clean switch. */
  disturbance: number;
  /** Cells that saw the switch. */
  cells: number[] }
interface Interval { patch: Patch; reading: Reading; start: Edge; finish: Edge; run: number; misread: number; fit: number; seed: Seed; disturbance: number }

/** Weighted quantile. */
function weighted(values: [number, number][], share: number) {
  values.sort((a, b) => a[0] - b[0]);
  let left = share * values.reduce((sum, value) => sum + value[1], 0);
  for (const [value, weight] of values) if ((left -= weight) <= 0) return value;
  return values[values.length - 1][0];
}

/** Judge one step as a departure from `from` toward `to`. */
function judgeEdge(tiles: Tiles, patch: Patch, startsRun: boolean, reading: Reading, at: number, opens: boolean, tuning: LaneClockTuning, debug?: (...items: unknown[]) => void): Edge | null {
  const sign = opens ? 1 : -1, { change, state, light, level } = reading, step = at - reading.from, length = reading.to - reading.from, from = opens ? reading.armed : reading.running;
  if (step < 1 || step >= length - 1) return null;
  // A switch can straddle two frames.
  const strength = sign * change[step] + Math.max(0, sign * change[step + 1]);
  if (sign * change[step] <= 0 || strength < tuning.partnerSigma * reading.noise || strength < 0.8 * tuning.witnessed) return null;
  const near = Math.max(2, stepsFor(tiles, tuning.witnessSeconds)), first = Math.max(0, step - near), last = Math.min(length, step + 1 + near), cells = patch.tiles.length;
  const covered = (seen: number, expected: number) => Math.abs(Math.log(seen / expected)) > tuning.surface;
  const old = opens ? ARMED : RUNNING, fresh = opens ? RUNNING : ARMED, most = 0.6;
  let switched = 0, replaced = 0, already = 0, still = 0; const witnesses: number[] = [];
  for (let cell = 0; cell < cells; cell++) {
    let oldBefore = 0, freshBefore = 0, oldAfter = 0, freshAfter = 0, was = 0, now = 0;
    for (let s = first; s < step; s++) { const shows = state[s * cells + cell]; if (shows === old) { oldBefore++; was += light[s * cells + cell]; } else if (shows === fresh) freshBefore++; }
    for (let s = step + 1; s < last; s++) { const shows = state[s * cells + cell]; if (shows === fresh) { freshAfter++; now += light[s * cells + cell]; } else if (shows === old) oldAfter++; }
    const lead = step - first, tail = last - step - 1, weight = patch.weight[cell];
    // Black shoes and white shirts can share the light's hue, but not the wall's brightness.
    const armedLight = startsRun ? patch.lightBefore[cell] : patch.lightAfter[cell], runningLight = startsRun ? patch.lightAfter[cell] : patch.lightBefore[cell];
    if (covered(light[(step - 1) * cells + cell], opens ? armedLight : runningLight) || covered(light[(step + 1) * cells + cell], opens ? runningLight : armedLight)) continue;
    if (oldBefore >= most * lead && freshAfter >= most * tail) {
      const moved = Math.abs(Math.log(now / freshAfter / (was / oldBefore)));
      if (moved < tuning.sameWall + tuning.lampLight * patch.size[cell]) { switched += weight; witnesses.push(cell); } else replaced += weight;
    } else if (freshBefore >= most * lead && freshAfter >= most * tail) already += weight;
    else if (oldBefore >= most * lead && oldAfter >= most * tail) still += weight;
  }
  const agreement = switched / (switched + replaced + already + still || 1);
  debug?.(`    edge ${opens ? "start" : "finish"} ${tiles.times[at].toFixed(3)} switched ${switched.toFixed(2)} replaced ${replaced.toFixed(2)} already ${already.toFixed(2)} still ${still.toFixed(2)} strength ${strength.toFixed(2)} noise ${reading.noise.toFixed(3)}`);
  if (switched < tuning.witnessed || witnesses.length < 4 || agreement < tuning.agreement) return null;
  // A lamp switches every part of its glow in one frame, on a wall that was still before and
  // after. An edge that moves arrives part by part, from under something that was moving.
  let total = 0, arrival = 0, square = 0; const restless: [number, number][] = [], settling: [number, number][] = [];
  const unsteady = (cell: number, begin: number, end: number) => {
    let low = Infinity, high = 0;
    for (let s = begin; s < end; s++) { const value = light[s * cells + cell]; if (value < low) low = value; if (value > high) high = value; }
    return Math.log(high / low);
  };
  for (const cell of witnesses) {
    const weight = patch.weight[cell], base = level[first * cells + cell], full = level[(last - 1) * cells + cell] - base || 1;
    let area = 0;
    for (let s = Math.max(0, step - 3); s <= Math.min(length - 1, step + 3); s++) area += clamp((level[s * cells + cell] - base) / full, 0, 1);
    total += weight; arrival += weight * area; square += weight * area * area;
    restless.push([unsteady(cell, first, step), weight]); settling.push([unsteady(cell, step + 1, last), weight]);
  }
  const ragged = Math.sqrt(Math.max(0, square / total - (arrival / total) ** 2));
  const disturbance = Math.hypot(ragged / (tuning.ragged * Math.max(0.5, Math.min(1, 0.04 / tiles.spacing))), weighted(restless, 0.5) / tuning.restless, weighted(settling, 0.8) / tuning.settling, replaced / switched / tuning.replaced, (1 - agreement) / tuning.dissent);
  let seen = 0; for (let s = first; s < step; s++) seen += from[s] / (step - first);
  const context = stepsFor(tiles, tuning.contextSeconds);
  /** Purity of one state over a window, counting only what was visible. */
  const purity = (wanted: number, begin: number, end: number) => {
    const light0 = wanted === (startsRun ? ARMED : RUNNING) ? patch.lightBefore : patch.lightAfter;
    let yes = 0, no = 0;
    for (let s = Math.max(0, begin); s < Math.min(length, end); s++) for (let cell = 0, index = s * cells; cell < cells; cell++, index++) {
      if (state[index] === HIDDEN || covered(light[index], light0[cell])) continue;
      if (state[index] === wanted) yes += patch.weight[cell]; else no += patch.weight[cell];
    }
    return yes + no > 0.1 * Math.max(1, Math.min(length, end) - Math.max(0, begin)) ? yes / (yes + no) : 0;
  };
  return { step: at, witnessed: switched, agreement, share: Math.min(1, switched / (seen || 1)), before: purity(old, step - context, step), after: purity(fresh, step + 1, step + 1 + context), disturbance, cells: witnesses };
}

/** Pair one switch with its opposite edge. */
function pairSwitch(tiles: Tiles, patch: Patch, startsRun: boolean, limits: { minimum: number; maximum: number }, seed: Seed, tuning: LaneClockTuning, debug?: (...items: unknown[]) => void): { anchor: Edge | null; reading: Reading | null; interval: Interval | null } {
  const { times } = tiles, context = stepsFor(tiles, tuning.contextSeconds), none = { anchor: null, reading: null, interval: null };
  const judgeAnchor = (reading: Reading, strictness: number, log?: typeof debug) => {
    const strict = { ...tuning, partnerSigma: tuning.partnerSigma * strictness };
    for (const step of [patch.step, patch.step - 1, patch.step + 1]) { const edge = judgeEdge(tiles, patch, startsRun, reading, step, startsRun, strict, log); if (edge) return edge; }
    return null;
  };
  // Most colour changes are people. A second either side settles that before the whole climb is read.
  if (!judgeAnchor(readStates(tiles, patch, startsRun, tuning, 2 * context, 2 * context), 0.5, debug)) return none;
  const reach = stepsFor(tiles, limits.maximum + 1), pad = context + 3;
  const reading = readStates(tiles, patch, startsRun, tuning, startsRun ? pad : reach, startsRun ? reach : pad, tuning.toleratedSeconds + 2 * tuning.contextSeconds + 0.3), anchor = judgeAnchor(reading, 1);
  if (!anchor) return none;
  // The first believable departure is the switch; later ones are the climber uncovering it.
  let best: Interval | null = null;
  for (let step = reading.from + 1; step < reading.to - 1; step++) {
    const total = startsRun ? times[step] - times[anchor.step] : times[anchor.step] - times[step];
    if (total < limits.minimum || total > limits.maximum) continue;
    const edge = judgeEdge(tiles, patch, startsRun, reading, step, !startsRun, tuning, debug);
    if (!edge || upheaval(tiles, step, 3)) continue;
    const start = startsRun ? anchor : edge, finish = startsRun ? edge : anchor;
    if (start.before < tuning.purity || finish.after < tuning.purity || finish.before < tuning.purity) continue;
    let wrong = 0, right = 0, cut = false;
    for (let at = start.step + 1; at < finish.step; at++) {
      if (tiles.cut[at] === 2) { cut = true; break; }
      const armed = reading.armed[at - reading.from], running = reading.running[at - reading.from];
      if (armed > 2 * running && armed > 0.15) wrong++; else if (running > armed && running > 0.15) right++;
    }
    if (cut) continue;
    const misread = wrong * (times[finish.step] - times[start.step]) / Math.max(1, finish.step - start.step);
    if (misread > tuning.toleratedSeconds) continue;
    const run = right / Math.max(1, finish.step - start.step - 1);
    if (run < 0.5) continue;
    const fit = Math.pow(start.before * finish.before * finish.after * run * start.agreement * finish.agreement, 1 / 6);
    const disturbance = Math.max(Math.hypot(start.disturbance, patch.early / tuning.early), finish.disturbance);
    if (!best || disturbance < best.disturbance) best = { patch, reading, start, finish, run, misread, fit, seed, disturbance };
    if (disturbance < tuning.disturbed) break;
  }
  return { anchor, reading, interval: best };
}

/** Exact native frame of an edge, read from the tiles that visibly switched there. */
function refineEdge(tiles: Tiles, patch: Patch, startsRun: boolean, opens: boolean, edge: Edge, tuning: LaneClockTuning) {
  const { step } = edge, { grid } = tiles, lead = Math.max(3, stepsFor(tiles, tuning.levelSeconds * 0.6)), firstStep = Math.max(0, step - lead), lastStep = Math.min(tiles.steps, step + 2 + lead);
  const from = tiles.first[firstStep], to = tiles.first[lastStep], frames = to - from, cells = edge.cells.length;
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
    for (let cell = 0; cell < cells; cell++) levels[frame * cells + cell] = project(patch.tiles[edge.cells[cell]]) - drift;
  }
  // Levels just outside the switch; the two steps that may straddle it are left out.
  const low = Math.max(1, tiles.first[step - 1] - from), high = Math.min(frames - 1, tiles.first[Math.min(tiles.steps, step + 2)] - from);
  let weight = 0; const signal = new Float64Array(frames);
  for (let cell = 0; cell < cells; cell++) {
    let before = 0, after = 0;
    for (let frame = 0; frame < low; frame++) before += levels[frame * cells + cell] / low;
    for (let frame = high; frame < frames; frame++) after += levels[frame * cells + cell] / (frames - high);
    const size = patch.size[edge.cells[cell]], moved = (after - before) / size;
    if (moved < 0.5 || moved > 1.5) continue;
    // Bright tiles carry the timing: codecs often delay faint ones by a frame.
    const w = size * size;
    weight += w;
    for (let frame = 0; frame < frames; frame++) signal[frame] += w * (levels[frame * cells + cell] - before) / (after - before);
  }
  if (!weight) return tiles.first[step];
  // First frame at least half way to the new colour, looking only where the switch can be.
  for (let frame = Math.max(1, low - 1); frame < Math.min(frames, high + 1); frame++) if (signal[frame] / weight >= 0.5) return from + frame;
  return tiles.first[step];
}

const overlap = (a: LaneRegion, b: LaneRegion) => {
  const width = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x), height = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return width > 0 && height > 0 ? width * height / Math.min(a.width * a.height, b.width * b.height) : 0;
};
/** Readings of one lamp overlap. Two halves of it either side of a climber switch together at both ends. */
const sameLight = (a: LaneClock, b: LaneClock) => {
  const apart = Math.max(Math.abs(a.start.time - b.start.time), Math.abs(a.finish.time - b.finish.time));
  const between = Math.abs(middle(a.region) - middle(b.region)), gap = between - (a.region.width + b.region.width) / 2;
  return overlap(a.region, b.region) > 0.15 || apart < 0.001 && between < 0.25 || apart < 0.05 && gap < 0.02;
};
const seconds = (value: number) => `${value.toFixed(2)} s`;
const percent = (value: number) => `${Math.round(100 * value)}%`;
const middle = (region: LaneRegion) => region.x + region.width / 2;
const idOf = (region: LaneRegion) => `lane:${middle(region).toFixed(2)}:${(region.y + region.height / 2).toFixed(2)}`;

/** Most and least frame spacing sustained for a second within a stretch. Slow motion stretches one part only. */
function pace(times: Float64Array, from: number, to: number) {
  let fast = Infinity, slow = 0;
  for (let first = from, last = from; first < to; first++) {
    while (last < to && times[last] - times[first] < 1) last++;
    if (times[last] - times[first] < 1) break;
    const gap = (times[last] - times[first]) / (last - first);
    if (last - first >= 4) { fast = Math.min(fast, gap); slow = Math.max(slow, gap); }
  }
  return slow && fast ? slow / fast : 1;
}

function describe(tiles: Tiles, interval: Interval, startsRun: boolean, tuning: LaneClockTuning): LaneClock {
  const { patch, start, finish } = interval, { grid } = tiles;
  const startFrame = refineEdge(tiles, patch, startsRun, true, start, tuning), finishFrame = refineEdge(tiles, patch, startsRun, false, finish, tuning);
  const startTime = grid.times[startFrame], finishTime = grid.times[finishFrame], total = finishTime - startTime;
  // Direction of armed -> running in the chroma plane.
  const bluer = (startsRun ? 1 : -1) * (patch.u * LAMP_U + patch.v * LAMP_V);
  const concerns: string[] = [], evidence = [
    `The floor light changed at ${seconds(startTime)} and changed back at ${seconds(finishTime)}.`,
    `It showed the running colour in ${percent(interval.run)} of the frames between.`,
    `${percent(start.witnessed)} of the light was seen changing at the start, and ${percent(finish.witnessed)} at the finish.`,
  ];
  let level = 2, doubts = 0;
  const lower = (to: number, concern: string) => { level = Math.min(level, to); doubts++; concerns.push(concern); };
  const armedBefore = tiles.times[start.step] - tiles.times[0], armedAfter = tiles.times[tiles.steps - 1] - tiles.times[finish.step];
  if (bluer < tuning.lampCosine) lower(1, "The light is not the usual green and blue. Check which colour means running.");
  if (interval.run < 0.85) lower(interval.run < 0.7 ? 0 : 1, "The light was hidden for part of the climb.");
  if (start.before < 0.9 || finish.before < 0.9 || finish.after < 0.9 || interval.misread > tuning.toleratedSeconds / 2) lower(1, "The light was hard to read around the start or finish.");
  if (Math.min(start.witnessed, finish.witnessed) < tuning.clearShare) lower(1, `Someone was hiding most of the light at the ${start.witnessed < finish.witnessed ? "start" : "finish"}.`);
  if (interval.disturbance > tuning.clean || finish.share < tuning.together) lower(interval.disturbance > tuning.disturbed ? 0 : 1, "Something moved in front of the light as it changed.");
  if (armedBefore < 0.3) lower(1, "The video begins just before the light changes.");
  if (armedAfter < 0.3) lower(1, "The video ends just after the light changes back.");
  if (patch.peak < tuning.faintGlow) lower(1, "The light is faint in this video.");
  if (interval.seed.alone < tuning.alone) lower(0, "Much of the picture changed at the same moment.");
  if (patch.fullness > tuning.fullness) lower(0, "This looks more like a screen or graphic than a lane light.");
  if (patch.region.y + patch.region.height / 2 < 0.5) lower(0, "This light is high in the picture, not on the floor.");
  const gap = Math.max(startTime - grid.times[Math.max(0, startFrame - 1)], finishTime - grid.times[Math.max(0, finishFrame - 1)]);
  // One doubt can be explained away; two together are how a coincidence looks.
  if (doubts > 1) level = 0;
  if (gap > 0.055) { level = Math.min(level, 1); concerns.push(`This video has few frames, so the time could be off by ${gap.toFixed(2)} s.`); }
  if (pace(grid.times, startFrame, finishFrame) > 1.8) { level = Math.min(level, 1); concerns.push("The frame rate changes during the climb. Is part of this video in slow motion?"); }
  else if (total > tuning.longSeconds) { level = Math.min(level, 1); concerns.push("Longer than most speed climbs. Is part of this video in slow motion?"); }
  // A start can take in the neighbouring lane's lamp. What changed back at the finish is this lane's.
  const own = finish.cells.map(cell => ({ tile: patch.tiles[cell], size: patch.size[cell] })), region = startsRun ? regionOf(tiles, own, Math.max(...own.map(cell => cell.size))) : patch.region;
  const confidence: LaneClockConfidence = level === 2 ? "High" : level === 1 ? "Medium" : "Low";
  return {
    id: idOf(region), region,
    start: { time: startTime, previousTime: grid.times[Math.max(0, startFrame - 1)] },
    finish: { time: finishTime, previousTime: grid.times[Math.max(0, finishFrame - 1)] },
    total, confidence, fit: clamp(interval.fit, 0, 1), evidence, concerns,
  };
}

interface Start { anchor: Edge; reading: Reading; patch: Patch; seed: Seed }

/** The part of a started light that no finished clock accounts for, if it kept running. */
function unfinishedPart(tiles: Tiles, { anchor, reading, patch, seed }: Start, clocks: { clock: LaneClock; interval: Interval; startsRun: boolean }[], tuning: LaneClockTuning): LaneRegion | null {
  // Only a plainly seen lamp may veto another lane's time.
  if (Math.hypot(anchor.disturbance, patch.early / tuning.early) > tuning.clean || anchor.before < 0.9 || patch.peak < tuning.faintGlow || seed.alone < tuning.alone
    || patch.fullness > tuning.fullness || patch.region.y + patch.region.height / 2 < 0.5 || patch.u * LAMP_U + patch.v * LAMP_V < tuning.lampCosine) return null;
  const time = tiles.times[patch.step], cells = patch.tiles.length, near = stepsFor(tiles, tuning.levelSeconds);
  const together = clocks.filter(({ clock }) => Math.abs(clock.start.time - time) < 0.1);
  const theirs = new Map<number, number>();
  for (const { interval, startsRun } of together) if (!startsRun) interval.patch.tiles.forEach((tile, index) => theirs.set(tile, Math.max(theirs.get(tile) ?? 0, interval.patch.size[index])));
  const left: { tile: number; size: number }[] = [], at = anchor.step - reading.from;
  for (const cell of anchor.cells) {
    const tile = patch.tiles[cell], size = patch.size[cell];
    if ((theirs.get(tile) ?? 0) > size / 2) continue;
    const back = together.some(({ interval }) => {
      const finish = interval.finish.step - reading.from; let armed = 0, steps = 0;
      for (let step = finish + 2; step < Math.min(finish + 2 + near, reading.to - reading.from); step++, steps++) if (reading.state[step * cells + cell] === ARMED) armed++;
      return steps > 0 && armed > steps / 2;
    });
    if (back) continue;
    let running = 0, armed = 0;
    for (let step = at + 2; step < Math.min(reading.to - reading.from, at + 2 + stepsFor(tiles, DEFAULT_MINIMUM)); step++) { const shows = reading.state[step * cells + cell]; if (shows === RUNNING) running++; else if (shows === ARMED) armed++; }
    if (running > 3 * armed && running * tiles.spacing > 1) left.push({ tile, size });
  }
  if (left.length < Math.max(6, tuning.minimumArea * tiles.count)) return null;
  const region = regionOf(tiles, left, Math.max(...left.map(cell => cell.size)));
  return together.some(({ clock }) => overlap(clock.region, region) > 0) ? null : region;
}

export function fitLaneClocks(grid: FrameGrid, options: LaneClockOptions = {}, tuning: LaneClockTuning = LANE_CLOCK_TUNING, debug?: (...items: unknown[]) => void): LaneClockResult {
  const frames = grid.times.length, minimum = options.minimumTotal ?? DEFAULT_MINIMUM, maximum = options.maximumTotal ?? DEFAULT_MAXIMUM, window = options.startWindow;
  if (frames < 8 || grid.columns < 4 || grid.rows < 4 || grid.rgb.length < frames * grid.columns * grid.rows * 3) return { clocks: [], reason: "The video has too few readable frames." };
  if (grid.times[frames - 1] - grid.times[0] < minimum) return { clocks: [], reason: `The video is shorter than ${minimum} s.` };
  const { tiles, seeds } = scan(grid, tuning), intervals: (Interval & { startsRun: boolean })[] = [], starts: Start[] = [], patches: Patch[] = [];
  const every = Int32Array.from({ length: tiles.count }, (_, tile) => tile), views = new Map<number, ReturnType<typeof readAround>>();
  // Follow up the clearest switches of every half minute. Real lane lights run between green and blue;
  // skin, clothes and shadows rarely do. Other hues still get a look, but cannot crowd out the likely ones.
  const periods = new Map<number, Seed[]>();
  for (const seed of seeds) {
    const time = tiles.times[seed.step];
    if (window && (time < window.start || time > window.end + maximum)) continue;
    const period = Math.floor((time - tiles.times[0]) / QUOTA_SECONDS); periods.get(period)?.push(seed) ?? periods.set(period, [seed]);
  }
  for (const found of periods.values()) {
    const left = [OTHER_SWITCHES, LAMP_SWITCHES], tries = [3 * OTHER_SWITCHES, 3 * LAMP_SWITCHES];
    for (const seed of found.sort((a, b) => b.score * b.alone - a.score * a.alone)) {
      const kind = Number(seed.lampLike);
      if (!left[kind] || !tries[kind]) continue;
      tries[kind]--;
      // Several seeds usually share a step, and reading the whole picture is the costly part.
      const around = views.get(seed.step) ?? readAround(tiles, seed.step, every, tuning);
      views.delete(seed.step); views.set(seed.step, around);
      if (views.size > 6) views.delete(views.keys().next().value!);
      const patch = around && readPatch(tiles, seed, around, tuning);
      debug?.("seed", tiles.times[seed.step].toFixed(3), (seed.column / tiles.columns).toFixed(2), (seed.row / tiles.rows).toFixed(2), seed.score.toFixed(2), "alone", seed.alone.toFixed(2), patch && `peak ${patch.peak.toFixed(1)} n ${patch.tiles.length} dir ${patch.u.toFixed(2)},${patch.v.toFixed(2)} full ${patch.fullness.toFixed(2)} early ${patch.early.toFixed(2)}`);
      // Neighbouring seeds often grow into the same glow.
      if (!patch || patches.some(other => other.step === patch.step && other.tiles[0] === patch.tiles[0])) continue;
      patches.push(patch); left[kind]--;
      // Blue-green lamps say which way round they are. Any other hue is tried both ways.
      const towardBlue = patch.u * LAMP_U + patch.v * LAMP_V, roles = towardBlue > tuning.lampCosine ? [true] : towardBlue < -tuning.lampCosine ? [false] : [true, false];
      for (const startsRun of roles) {
        const time = tiles.times[patch.step];
        if (window && startsRun && time > window.end) continue;
        const { anchor, reading, interval } = pairSwitch(tiles, patch, startsRun, { minimum, maximum }, seed, tuning, debug);
        if (startsRun && anchor && reading) starts.push({ anchor, reading, patch, seed });
        if (!interval) continue;
        debug?.("  pair", startsRun, tiles.times[interval.start.step].toFixed(3), tiles.times[interval.finish.step].toFixed(3), interval.fit.toFixed(2), JSON.stringify([interval.start, interval.finish, interval.run, interval.misread], (key, value) => key === "cells" ? value.length : value));
        const begins = tiles.times[interval.start.step];
        if (!window || begins >= window.start && begins <= window.end) intervals.push({ ...interval, startsRun });
      }
    }
  }
  // Brighter patches time better, but a poor fit is not rescued by brightness.
  const worth = (interval: Interval) => interval.fit * interval.fit * Math.min(1, 0.6 + interval.patch.peak / 20) * Math.min(1, 0.4 + interval.seed.alone);
  const rank = { High: 2, Medium: 1, Low: 0 }, clocks: { clock: LaneClock; interval: Interval; startsRun: boolean }[] = [];
  const readings = intervals.map(interval => ({ clock: describe(tiles, interval, interval.startsRun, tuning), interval, startsRun: interval.startsRun }));
  readings.sort((a, b) => rank[b.clock.confidence] - rank[a.clock.confidence] || worth(b.interval) - worth(a.interval));
  for (const reading of readings) {
    const { clock, interval } = reading; debug?.("CLOCK", clock, interval);
    const rival = clocks.find(({ clock: other }) => clock.start.time < other.finish.time && clock.finish.time > other.start.time && sameLight(clock, other));
    if (!rival) { clocks.push(reading); continue; }
    // The same lamp, read from its other edge or from another part. A sound reading that disagrees leaves both in doubt.
    const apart = Math.max(Math.abs(clock.start.time - rival.clock.start.time), Math.abs(clock.finish.time - rival.clock.finish.time));
    if (apart > 0.05 && clock.confidence !== "Low" && rival.clock.confidence !== "Low") {
      rival.clock.confidence = rival.clock.confidence === "High" && worth(interval) < 0.8 * worth(rival.interval) ? "Medium" : "Low";
      rival.clock.concerns.push(`Part of this light gives ${seconds(clock.total)} instead.`);
    }
  }
  const sound = clocks.filter(({ clock }) => clock.confidence !== "Low"), unfinished: NonNullable<LaneClockResult["unfinished"]> = [];
  for (const start of starts.sort((a, b) => b.anchor.witnessed * b.patch.peak - a.anchor.witnessed * a.patch.peak)) {
    const time = tiles.times[start.patch.step], region = !window || time >= window.start ? unfinishedPart(tiles, start, sound, tuning) : null;
    if (!region || unfinished.some(other => Math.abs(other.start.time - time) < 1 && overlap(other.region, region) > 0)) continue;
    const frame = refineEdge(tiles, start.patch, true, true, start.anchor, tuning);
    unfinished.push({ id: idOf(region), region, start: { time: grid.times[frame], previousTime: grid.times[Math.max(0, frame - 1)] } });
  }
  // So does a neighbour whose finish cannot be trusted: without it, only the other lane's time would be left.
  for (const { clock, interval, startsRun } of sound.length ? clocks : []) {
    const { patch, seed } = interval, towardBlue = (startsRun ? 1 : -1) * (patch.u * LAMP_U + patch.v * LAMP_V);
    if (clock.confidence !== "Low" || interval.disturbance > tuning.disturbed || towardBlue < tuning.lampCosine || seed.alone < tuning.alone || patch.fullness > tuning.fullness || clock.region.y + clock.region.height / 2 < 0.5) continue;
    if ([...sound.map(other => other.clock), ...unfinished].some(other => overlap(other.region, clock.region) > 0 && Math.abs(other.start.time - clock.start.time) < clock.total)) continue;
    unfinished.push({ id: clock.id, region: clock.region, start: clock.start });
  }
  const extra = unfinished.length ? { unfinished } : {};
  if (!clocks.length) return { clocks: [], ...extra, reason: patches.length ? "A light changed, but it was not seen starting and finishing a climb." : "No lane light change is visible in this video." };
  const climber = options.climber, distance = (clock: LaneClock) => climber ? Math.abs(middle(clock.region) - middle(climber)) : 0;
  clocks.sort((a, b) => climber && Math.abs(distance(a.clock) - distance(b.clock)) > 0.05 ? distance(a.clock) - distance(b.clock)
    : rank[b.clock.confidence] - rank[a.clock.confidence] || worth(b.interval) - worth(a.interval));
  // A doubtful extra reading beside a sound one is noise, not a second lane.
  const kept = sound.length ? clocks.filter(({ clock }) => clock.confidence !== "Low") : clocks;
  const ids = new Map<string, number>(), result = kept.map(({ clock }) => {
    const seen = ids.get(clock.id) ?? 0; ids.set(clock.id, seen + 1);
    return seen ? { ...clock, id: `${clock.id}:${seen + 1}` } : clock;
  });
  return { clocks: result, ...extra, reason: result[0].confidence === "High" ? null : result[0].concerns[0] ?? "The light's timing is uncertain." };
}
