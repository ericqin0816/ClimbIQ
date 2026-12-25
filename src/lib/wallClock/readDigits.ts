import { STRIP_HEIGHT } from "./cropClock";
import { READERS, type ReaderLayer } from "./readerWeights";

/**
 * Two very small neural networks read seven-segment digits from one strip.
 * They were trained only on drawn clocks and on strips from videos without one,
 * so the real clocks used to check them were new to them. They slip on
 * different digits, so together they know more than either does.
 */

export interface DigitReading {
  /** Digits, dots and colons, left to right, as each network reads them. */
  texts: string[];
  /** 0-1: how likely the strip shows exactly these digits, whatever its marks. */
  chance(digits: string): number;
}

const CHARACTERS = "0123456789.:";
/** Empty columns after the strip, as in training. */
const PADDING = 8;
/** Most strips are no clock. The first network drops them when no column looks at least this much like a character. */
const SOMETHING = 0.15;

interface Layer { inputs: number; outputs: number; kernel: [number, number]; pad: [number, number]; pool?: [number, number]; relu: boolean; weights: Float32Array; bias: Float32Array }
let networks: Layer[][] | undefined;

function unpack(network: ReaderLayer[]): Layer[] {
  return network.map(({ inputs, outputs, kernel, pad, pool, relu, scales, bias, data }) => {
    const packed = Uint8Array.from(atob(data), letter => letter.charCodeAt(0)), size = packed.length / outputs;
    const weights = Float32Array.from(packed, (value, at) => (value - 128) * scales[Math.floor(at / size)]);
    return { inputs, outputs, kernel, pad, pool, relu, weights, bias: Float32Array.from(bias) } as Layer;
  });
}

interface Tensor { channels: number; height: number; width: number; data: Float32Array }

/** Empty rows and columns around every channel, so that the loops below never leave the picture. */
function widen({ channels, height, width, data }: Tensor, [ph, pw]: [number, number]): Tensor {
  if (!ph && !pw) return { channels, height, width, data };
  const rows = height + 2 * ph, columns = width + 2 * pw, out = new Float32Array(channels * rows * columns);
  for (let channel = 0; channel < channels; channel++) for (let row = 0; row < height; row++) {
    const from = (channel * height + row) * width;
    out.set(data.subarray(from, from + width), (channel * rows + row + ph) * columns + pw);
  }
  return { channels, height: rows, width: columns, data: out };
}

function convolve(tensor: Tensor, { outputs, kernel: [kh, kw], pad, weights, bias, relu }: Layer): Tensor {
  const { channels, height, width, data } = widen(tensor, pad), rows = height - kh + 1, columns = width - kw + 1, out = new Float32Array(outputs * rows * columns);
  const size = kh * kw;
  for (let output = 0; output < outputs; output++) for (let row = 0; row < rows; row++) {
    const to = (output * rows + row) * columns;
    out.fill(bias[output], to, to + columns);
    for (let input = 0; input < channels; input++) {
      const at = (output * channels + input) * size, from = (input * height + row) * width;
      if (kh === 3 && kw === 3) {
        // The nine products of a 3 by 3 kernel in one go, which is much faster than one at a time.
        const a = weights[at], b = weights[at + 1], c = weights[at + 2], d = weights[at + 3], e = weights[at + 4], f = weights[at + 5], g = weights[at + 6], h = weights[at + 7], i = weights[at + 8];
        for (let column = 0, one = from, two = from + width, three = two + width; column < columns; column++, one++, two++, three++) {
          out[to + column] += a * data[one] + b * data[one + 1] + c * data[one + 2] + d * data[two] + e * data[two + 1] + f * data[two + 2] + g * data[three] + h * data[three + 1] + i * data[three + 2];
        }
      } else for (let ky = 0; ky < kh; ky++) for (let kx = 0; kx < kw; kx++) {
        const weight = weights[at + ky * kw + kx], start = from + ky * width + kx;
        for (let column = 0; column < columns; column++) out[to + column] += weight * data[start + column];
      }
    }
    if (relu) for (let at = to; at < to + columns; at++) if (out[at] < 0) out[at] = 0;
  }
  return { channels: outputs, height: rows, width: columns, data: out };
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
  const strip: Tensor = { channels: 2, height: STRIP_HEIGHT, width, data: padded }, looks: Tensor[] = [];
  for (const network of networks) {
    looks.push(look(network, strip));
    if (looks.length === 1 && looks[0].data.subarray(0, looks[0].width).every(nothing => nothing > 1 - SOMETHING)) return null;
  }
  const texts = looks.map(spell), known = new Map<string, number>();
  if (!texts.some(Boolean)) return null;
  return { texts, chance(digits) {
    if (!known.has(digits)) known.set(digits, looks.reduce((sum, seen) => sum + chanceOf(digits, seen), 0) / looks.length);
    return known.get(digits)!;
  } };
}
