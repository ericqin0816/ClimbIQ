/** One layer of a small neural network, and the arithmetic behind it. */

export interface Layer { inputs: number; outputs: number; kernel: [number, number]; pad: [number, number]; pool?: [number, number]; relu: boolean; weights: Float32Array; bias: Float32Array }

/** Channels, then rows, then columns. */
export interface Tensor { channels: number; height: number; width: number; data: Float32Array }

type Convolve = (tensor: Tensor, layer: Layer) => Tensor;

/** scripts/clock-reader/convolve.wat, compiled by build-convolve.mjs next to it. */
const COMPILED = "AGFzbQEAAAABDwFgC39/f39/f39/f39/AAMCAQAFAwEAIAcVAgZtZW1vcnkCAAhjb252b2x2ZQAACpgDAZUDAg1/BnsgBSAIa0EBaiELIAYgCWtBAWohDCAEIAggCWxsQQJ0IRcDQEEAIQ4DQEEAIQ8gASANIAtsIA5qIAxsQQJ0aiEWA0AgA/0JAgAhGSAZIRogGSEbIBkhHCACIRNBACEQA0BBACERA0AgACAPIAYgECAFbCAOIBFqamxqQQJ0aiEUIAkhEgNAIBP9CQIAIRggGSAYIBT9AAIA/eYB/eQBIRkgGiAYIBT9AAIQ/eYB/eQBIRogGyAYIBT9AAIg/eYB/eQBIRsgHCAYIBT9AAIw/eYB/eQBIRwgE0EEaiETIBRBBGohFCASQQFrIhINAAsgEUEBaiIRIAhJDQALIBBBAWoiECAESQ0ACyAKBEAgGSAd/ekBIRkgGiAd/ekBIRogGyAd/ekBIRsgHCAd/ekBIRwLIBYgD0ECdGohFSAVIBn9CwIAIBUgGv0LAhAgFSAb/QsCICAVIBz9CwIwIA9BEGoiDyAMSQ0ACyAOQQFqIg4gC0kNAAsgAiAXaiECIANBBGohAyANQQFqIg0gB0kNAAsL";
const PAGE = 65536;

let chosen: Convolve | undefined;

/** Runs a layer over a tensor. Uses the processor's vector unit where the browser allows it, which is several times faster. */
export function convolve(tensor: Tensor, layer: Layer): Tensor {
  chosen ??= vectorised() ?? plainly;
  return chosen(tensor, layer);
}

/** Copies the tensor with empty rows and columns around every channel, so that the loops never leave the picture. */
function widen({ channels, height, width, data }: Tensor, [ph, pw]: [number, number], out: Float32Array): void {
  const rows = height + 2 * ph, columns = width + 2 * pw;
  out.fill(0);
  for (let channel = 0; channel < channels; channel++) for (let row = 0; row < height; row++) {
    const from = (channel * height + row) * width;
    out.set(data.subarray(from, from + width), (channel * rows + row + ph) * columns + pw);
  }
}

/** Null in browsers without vector instructions, and where a page may not compile code. */
export function vectorised(): Convolve | null {
  let memory: WebAssembly.Memory, run: (...numbers: number[]) => void;
  try {
    const module = new WebAssembly.Module(Uint8Array.from(atob(COMPILED), letter => letter.charCodeAt(0)));
    ({ memory, convolve: run } = new WebAssembly.Instance(module).exports as unknown as { memory: WebAssembly.Memory; convolve: typeof run });
  } catch { return null; }
  // The numbers of each layer stay in memory, one after the other. Tensors come and go behind them.
  const places = new Map<Layer, number>();
  let used = 0;
  const reserve = (bytes: number) => { if (bytes > memory.buffer.byteLength) memory.grow(Math.ceil((bytes - memory.buffer.byteLength) / PAGE)); };
  const place = (layer: Layer) => {
    const at = used;
    used += (layer.weights.length + layer.bias.length) * 4;
    reserve(used);
    new Float32Array(memory.buffer, at, layer.weights.length).set(layer.weights);
    new Float32Array(memory.buffer, at + layer.weights.length * 4, layer.bias.length).set(layer.bias);
    places.set(layer, at);
    return at;
  };
  return (tensor, layer) => {
    const { outputs, kernel: [kh, kw], pad, relu } = layer, { channels } = tensor;
    const height = tensor.height + 2 * pad[0], width = tensor.width + 2 * pad[1], rows = height - kh + 1, columns = width - kw + 1;
    const weights = places.get(layer) ?? place(layer), into = used, size = channels * height * width;
    // Whole vectors are read and written, so each may run a little past its end.
    const from = into + size * 4 + 64, count = outputs * rows * columns;
    reserve(from + count * 4 + 64);
    widen(tensor, pad, new Float32Array(memory.buffer, into, size));
    run(into, from, weights, weights + layer.weights.length * 4, channels, height, width, outputs, kh, kw, Number(relu));
    return { channels: outputs, height: rows, width: columns, data: new Float32Array(memory.buffer, from, count).slice() };
  };
}

/** The same without vector instructions. */
export function plainly(tensor: Tensor, { outputs, kernel: [kh, kw], pad, weights, bias, relu }: Layer): Tensor {
  const { channels } = tensor, height = tensor.height + 2 * pad[0], width = tensor.width + 2 * pad[1], rows = height - kh + 1, columns = width - kw + 1;
  const data = new Float32Array(channels * height * width), out = new Float32Array(outputs * rows * columns), size = kh * kw;
  widen(tensor, pad, data);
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
