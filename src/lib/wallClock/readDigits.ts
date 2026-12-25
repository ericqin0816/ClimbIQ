import { convolve, type Layer, type Tensor } from "./convolve";
import { STRIP_HEIGHT } from "./cropClock";
import { READERS, type ReaderLayer } from "./readerWeights";

/**
 * Two small neural networks look at one strip. The first is quick and only says
 * whether there may be a clock at all, as most strips hold none. The second is
 * larger and reads the digits. They learned from drawn clocks, from clocks in
 * public climbing videos and from strips without one. The clips that check them
 * in scripts/wall-clock-benchmark.mjs come from other channels.
 */

export interface DigitReading {
  /** Digits, dots and colons, left to right. */
  texts: string[];
  /** 0-1: how likely the strip shows exactly these digits, whatever its marks. */
  chance(digits: string): number;
}

const CHARACTERS = "0123456789.:";
/** Empty columns after the strip, as in training. */
const PADDING = 8;
/** The first network drops a strip when no column looks at least this much like a character. */
const SOMETHING = 0.5;

let networks: Layer[][] | undefined;

function unpack(network: ReaderLayer[]): Layer[] {
  return network.map(({ inputs, outputs, kernel, pad, pool, relu, scales, bias, data }) => {
    const packed = Uint8Array.from(atob(data), letter => letter.charCodeAt(0)), size = packed.length / outputs;
    const weights = Float32Array.from(packed, (value, at) => (value - 128) * scales[Math.floor(at / size)]);
    return { inputs, outputs, kernel, pad, pool, relu, weights, bias: Float32Array.from(bias) } as Layer;
  });
}

function pool({ channels, height, width, data }: Tensor, [ph, pw]: [number, number]): Tensor {
  const rows = Math.floor(height / ph), columns = Math.floor(width / pw), out = new Float32Array(channels * rows * columns);
  for (let channel = 0, at = 0; channel < channels; channel++) for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
    let most = -Infinity;
    for (let y = 0; y < ph; y++) for (let x = 0; x < pw; x++) most = Math.max(most, data[(channel * height + row * ph + y) * width + column * pw + x]);
    out[at++] = most;
  }
  return { channels, height: rows, width: columns, data: out };
}

/** Chances for nothing and for each character, in every narrow column from left to right. */
function look(layers: Layer[], strip: Tensor): Tensor {
  let tensor = strip;
  for (const layer of layers) { tensor = convolve(tensor, layer); if (layer.pool) tensor = pool(tensor, layer.pool); }
  const { channels, width, data } = tensor;
  for (let column = 0; column < width; column++) {
    let top = -Infinity, total = 0;
    for (let kind = 0; kind < channels; kind++) top = Math.max(top, data[kind * width + column]);
    for (let kind = 0; kind < channels; kind++) total += data[kind * width + column] = Math.exp(data[kind * width + column] - top);
    for (let kind = 0; kind < channels; kind++) data[kind * width + column] /= total;
  }
  return tensor;
}

/** The likeliest character of each column. Repeats are the same character seen twice. */
function spell({ channels, width, data }: Tensor): string {
  let text = "";
  for (let column = 0, before = 0; column < width; column++) {
    let best = 0;
    for (let kind = 1; kind < channels; kind++) if (data[kind * width + column] > data[best * width + column]) best = kind;
    if (best && best !== before) text += CHARACTERS[best - 1];
    before = best;
  }
  return text;
}

/** Adds up every way in which the columns can spell these digits (the forward half of CTC). Dots and colons count as nothing. */
function chanceOf(digits: string, { width, data }: Tensor): number {
  const kinds = [0, ...[...digits].flatMap(digit => [Number(digit) + 1, 0])];
  const of = (kind: number, column: number) => kind ? data[kind * width + column] : data[column] + data[11 * width + column] + data[12 * width + column];
  let paths = kinds.map((kind, at) => at < 2 ? of(kind, 0) : 0);
  for (let column = 1; column < width; column++) paths = paths.map((stay, at) =>
    (stay + (paths[at - 1] ?? 0) + (at > 1 && kinds[at] && kinds[at] !== kinds[at - 2] ? paths[at - 2] : 0)) * of(kinds[at], column));
  return paths.at(-1)! + paths.at(-2)!;
}

/** Read one strip from cropClock. Null when it is not a clock. */
export function readDigits({ planes, columns }: { planes: Float32Array; columns: number }): DigitReading | null {
  networks ??= READERS.map(unpack);
  const width = columns + PADDING + (columns % 2), size = columns * STRIP_HEIGHT, padded = new Float32Array(2 * STRIP_HEIGHT * width);
  for (let plane = 0; plane < 2; plane++) for (let row = 0; row < STRIP_HEIGHT; row++) {
    padded.set(planes.subarray(plane * size + row * columns, plane * size + (row + 1) * columns), (plane * STRIP_HEIGHT + row) * width);
  }
  const strip: Tensor = { channels: 2, height: STRIP_HEIGHT, width, data: padded }, [gate, reader] = networks;
  const glance = look(gate, strip);
  if (glance.data.subarray(0, glance.width).every(nothing => nothing > 1 - SOMETHING)) return null;
  const seen = look(reader, strip), text = spell(seen), known = new Map<string, number>();
  if (!text) return null;
  return { texts: [text], chance(digits) {
    if (!known.has(digits)) known.set(digits, chanceOf(digits, seen));
    return known.get(digits)!;
  } };
}
