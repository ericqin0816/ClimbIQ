import { describe, expect, it } from "vitest";
import { plainly, vectorised, type Layer, type Tensor } from "./convolve";

/** The same numbers every time, between -1 and 1. */
function numbers(count: number, seed: number): Float32Array {
  return Float32Array.from({ length: count }, (_, at) => Math.sin(seed * 12.9898 + at * 78.233));
}

const layer = (inputs: number, outputs: number, kernel: [number, number], pad: [number, number], relu: boolean): Layer =>
  ({ inputs, outputs, kernel, pad, relu, weights: numbers(inputs * outputs * kernel[0] * kernel[1], outputs), bias: numbers(outputs, 3) });
const tensor = (channels: number, height: number, width: number): Tensor => ({ channels, height, width, data: numbers(channels * height * width, width) });

describe("convolve", () => {
  const quick = vectorised();

  it("can use vector instructions here", () => { expect(quick).not.toBeNull(); });

  it.each([
    ["3 by 3", layer(2, 5, [3, 3], [1, 1], true), tensor(2, 24, 49)],
    ["3 by 3 without rows around it", layer(4, 3, [3, 3], [0, 1], true), tensor(4, 3, 33)],
    ["a wide kernel", layer(3, 7, [1, 5], [0, 2], true), tensor(3, 1, 61)],
    ["one number per channel, with negative results kept", layer(6, 13, [1, 1], [0, 0], false), tensor(6, 1, 17)],
    ["exactly one vector", layer(1, 1, [1, 1], [0, 0], false), tensor(1, 2, 16)],
  ])("gives the same as the plain loops: %s", (_, one, input) => {
    const expected = plainly(input, one);
    // Twice, as the second time finds the layer in memory.
    for (const result of [quick!(input, one), quick!(input, one)]) {
      expect([result.channels, result.height, result.width]).toEqual([expected.channels, expected.height, expected.width]);
      expect(result.data).toHaveLength(expected.data.length);
      expect(Math.max(...result.data.map((value, at) => Math.abs(value - expected.data[at])))).toBeLessThan(1e-4);
    }
  });

  it("has room for a layer that comes after a larger tensor", () => {
    const big = layer(8, 128, [3, 3], [1, 1], true), small = layer(8, 2, [3, 3], [1, 1], true), input = tensor(8, 24, 120);
    quick!(input, big);
    const expected = plainly(input, small), result = quick!(input, small);
    expect(Math.max(...result.data.map((value, at) => Math.abs(value - expected.data[at])))).toBeLessThan(1e-4);
    expect(quick!(input, big).data[0]).toBeCloseTo(plainly(input, big).data[0], 4);
  });
});
