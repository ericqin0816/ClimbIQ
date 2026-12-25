/**
 * Places in one frame that could be the digits of a lit clock: a row of small
 * bright or red marks that stand out from what is right around them. Most of
 * them are holds, lamps or banners; the digit reader throws those out.
 */

export interface ClockBox {
  /** Centre and size in pixels of the frame, along the row of digits. */
  x: number; y: number; width: number; height: number;
  /** Tilt of the row, in radians. */
  angle: number;
  /** How strongly the marks stand out. */
  strength: number;
  /** One half of a long row, in case two clocks hang next to each other. */
  half?: boolean;
}

export interface Picture { width: number; height: number; /** Three bytes per pixel. */ rgb: Uint8Array | Uint8ClampedArray }

/** Digit heights looked for, as a share of the picture's longer side. */
const DIGIT_SHARES = [0.0075, 0.011, 0.016, 0.024, 0.036, 0.054, 0.08];
/** Pixels a digit is tall once the picture is scaled for it. */
const TALL = 8;
const MOST_BOXES = 40;
/** Longest row of digits, in digit heights. Of 00:00:05.273 only the end matters, so a longer row keeps this much of it. */
const LONGEST = 7, WRITTEN_OUT = 12, KEPT = 5.2;
/** From this length on, a row may be the clocks of two lanes next to each other. */
const TWO_CLOCKS = 5;

export function findClockBoxes(picture: Picture): ClockBox[] {
  const found: ClockBox[] = [];
  for (const share of DIGIT_SHARES) {
    const scale = share * Math.max(picture.width, picture.height) / TALL;
    if (scale < 0.8) continue;
    const small = shrink(picture, scale);
    for (const signal of [redness(small), brightness(small)]) found.push(...rows(signal, small.width, small.height, scale));
  }
  found.sort((a, b) => b.strength - a.strength);
  const kept: ClockBox[] = [];
  for (const box of found) if (kept.length < MOST_BOXES && !kept.some(other => same(box, other))) kept.push(box);
  return kept;
}

/** Two boxes around the same digits. */
function same(a: ClockBox, b: ClockBox): boolean {
  const width = Math.min(a.x + a.width / 2, b.x + b.width / 2) - Math.max(a.x - a.width / 2, b.x - b.width / 2);
  const height = Math.min(a.y + a.height / 2, b.y + b.height / 2) - Math.max(a.y - a.height / 2, b.y - b.height / 2);
  if (width <= 0 || height <= 0) return false;
  return width * height > (a.half === b.half ? 0.6 : 0.85) * (a.width * a.height + b.width * b.height - width * height);
}

/** Average blocks of pixels, so that a digit becomes TALL pixels high. */
function shrink({ width, height, rgb }: Picture, scale: number): Picture {
  const columns = Math.floor(width / scale), rows = Math.floor(height / scale), out = new Uint8Array(columns * rows * 3);
  const edges = Int32Array.from({ length: columns + 1 }, (_, column) => Math.floor(column * scale));
  for (let row = 0; row < rows; row++) {
    const y0 = Math.floor(row * scale), y1 = Math.max(y0 + 1, Math.floor((row + 1) * scale));
    for (let column = 0; column < columns; column++) {
      const x0 = edges[column], x1 = Math.max(x0 + 1, edges[column + 1]);
      let r = 0, g = 0, b = 0;
      for (let y = y0; y < y1; y++) for (let x = x0, at = (y * width + x0) * 3; x < x1; x++, at += 3) { r += rgb[at]; g += rgb[at + 1]; b += rgb[at + 2]; }
      const count = (y1 - y0) * (x1 - x0), to = (row * columns + column) * 3;
      out[to] = r / count; out[to + 1] = g / count; out[to + 2] = b / count;
    }
  }
  return { width: columns, height: rows, rgb: out };
}

function redness({ width, height, rgb }: Picture): Int16Array {
  const out = new Int16Array(width * height);
  for (let at = 0, from = 0; at < out.length; at++, from += 3) out[at] = Math.max(0, (rgb[from] * 10 - rgb[from + 1] * 6 - rgb[from + 2] * 4) / 10);
  return out;
}
function brightness({ width, height, rgb }: Picture): Int16Array {
  const out = new Int16Array(width * height);
  for (let at = 0, from = 0; at < out.length; at++, from += 3) out[at] = Math.max(rgb[from], rgb[from + 1]);
  return out;
}

/** Lit pixels side by side in one row, and what is known about the piece they belong to. */
interface Run { y: number; x0: number; x1: number; piece: Piece }
interface Piece { into?: Piece; runs: Run[]; count: number; power: number; x: number; y: number; xx: number; yy: number; xy: number }

function whole(piece: Piece): Piece { while (piece.into) piece = piece.into; return piece; }
function join(a: Piece, b: Piece): void {
  a = whole(a); b = whole(b);
  if (a === b) return;
  if (a.runs.length < b.runs.length) [a, b] = [b, a];
  b.into = a;
  for (const run of b.runs) a.runs.push(run);
  a.count += b.count; a.power += b.power; a.x += b.x; a.y += b.y; a.xx += b.xx; a.yy += b.yy; a.xy += b.xy;
}

/** Marks lit against their surroundings, joined into rows of digits. */
function rows(signal: Int16Array, width: number, height: number, scale: number): ClockBox[] {
  const reachX = TALL * 2, reachY = TALL, line = width + 1, sums = new Int32Array(line * (height + 1));
  for (let y = 0; y < height; y++) for (let x = 0, sum = 0; x < width; x++) {
    sum += signal[y * width + x];
    sums[(y + 1) * line + x + 1] = sums[y * line + x + 1] + sum;
  }
  const pieces: Piece[] = [];
  let above: Run[] = [];
  for (let y = 0; y < height; y++) {
    const y0 = Math.max(0, y - reachY) * line, y1 = Math.min(height, y + reachY + 1) * line, tall = (y1 - y0) / line, here: Run[] = [];
    let run: Run | undefined, next = 0;
    for (let x = 0; x < width; x++) {
      const value = signal[y * width + x];
      if (value <= 14) continue;
      const x0 = Math.max(0, x - reachX), x1 = Math.min(width, x + reachX + 1);
      const mean = (sums[y1 + x1] - sums[y0 + x1] - sums[y1 + x0] + sums[y0 + x0]) / ((x1 - x0) * tall), more = value - mean;
      if (more <= 14 || more <= mean * 0.25) continue;
      // A gap between two digits is under half a digit wide.
      if (!run || x - run.x1 > 5) {
        run = { y, x0: x, x1: x, piece: { runs: [], count: 0, power: 0, x: 0, y: 0, xx: 0, yy: 0, xy: 0 } };
        run.piece.runs.push(run); pieces.push(run.piece); here.push(run);
      }
      run.x1 = x;
      const { piece } = run;
      piece.count++; piece.power += more; piece.x += x; piece.y += y; piece.xx += x * x; piece.yy += y * y; piece.xy += x * y;
    }
    for (const current of here) {
      while (next < above.length && above[next].x1 < current.x0 - 1) next++;
      for (let other = next; other < above.length && above[other].x0 <= current.x1 + 1; other++) join(above[other].piece, current.piece);
    }
    above = here;
  }
  const boxes: ClockBox[] = [];
  for (const piece of pieces) {
    const { count, runs } = piece;
    if (piece.into || count < 14 || count > TALL * TALL * 10) continue;
    const cx = piece.x / count, cy = piece.y / count, a = piece.xx / count - cx * cx, b = piece.xy / count - cx * cy, c = piece.yy / count - cy * cy;
    const angle = 0.5 * Math.atan2(2 * b, a - c);
    if (Math.abs(angle) > 0.5) continue;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    let u0 = Infinity, u1 = -Infinity, v0 = Infinity, v1 = -Infinity;
    for (const { y, x0, x1 } of runs) for (const x of [x0 - cx, x1 - cx]) {
      const u = x * cos + (y - cy) * sin, v = (y - cy) * cos - x * sin;
      u0 = Math.min(u0, u); u1 = Math.max(u1, u); v0 = Math.min(v0, v); v1 = Math.max(v1, v);
    }
    const tall = v1 - v0 + 1;
    let long = u1 - u0 + 1;
    if (tall < TALL * 0.6 || tall > TALL * 1.7 || long < tall * 1.2 || long > tall * WRITTEN_OUT) continue;
    const add = (from: number, to: number, half = false) => {
      const u = (from + to) / 2, v = (v0 + v1) / 2;
      boxes.push({ x: (cx + u * cos - v * sin + 0.5) * scale, y: (cy + u * sin + v * cos + 0.5) * scale, width: (to - from + 1) * scale, height: tall * scale, angle, strength: piece.power / count, half });
    };
    if (long > tall * TWO_CLOCKS) {
      const marks = runs.flatMap(({ y, x0, x1 }) => Array.from({ length: x1 - x0 + 1 }, (_, at) => {
        const x = x0 + at - cx;
        return { along: x * cos + (y - cy) * sin - u0, down: (y - cy) * cos - x * sin - (v0 + v1) / 2, light: signal[y * width + x0 + at] };
      }));
      const gap = darkestNearMiddle(marks, long);
      if (gap) { add(u0, u0 + gap - 1, true); add(u0 + gap + 1, u1, true); }
    }
    if (long > tall * LONGEST) { long = tall * KEPT; u0 = u1 + 1 - long; }
    add(u0, u1);
  }
  return boxes;
}

/** The column with the least light near the middle of a row, where one clock ends and the next begins. Digits often lean to the right. */
function darkestNearMiddle(marks: { along: number; down: number; light: number }[], long: number): number | undefined {
  let darkest: number | undefined, least = 0.6;
  for (const lean of [0, 0.1, 0.2, 0.3]) {
    const light = new Float64Array(Math.ceil(long) + 1);
    let all = 0;
    for (const mark of marks) { all += mark.light; light[Math.min(light.length - 1, Math.max(0, Math.round(mark.along + lean * mark.down)))] += mark.light; }
    for (let at = Math.ceil(long * 0.4); at <= long * 0.6; at++) {
      const share = light[at] * long / all;
      if (share < least) { least = share; darkest = at; }
    }
  }
  return darkest;
}
