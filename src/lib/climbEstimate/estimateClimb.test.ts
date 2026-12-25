import { describe, expect, it } from "vitest";
import type { FrameGrid } from "../laneClock/types";
import { estimateClimb, NO_START_SOUND, startSounds, videoWindow } from "./estimateClimb";
import type { StartTone } from "./findStartTones";

const RATE = 8000;

/** Quiet noise with some tones laid over it. */
function sound(seconds: number, tones: { at: number; hz: number; length: number; square?: boolean }[]) {
  let seed = 7;
  const samples = Float32Array.from({ length: seconds * RATE }, () => ((seed = seed * 16807 % 2147483647) / 2147483647 - 0.5) * 0.02);
  for (const { at, hz, length, square } of tones) for (let index = 0; index < length * RATE; index++) {
    const wave = Math.sin(2 * Math.PI * hz * index / RATE);
    samples[Math.round(at * RATE) + index] += 0.2 * (square ? Math.sign(wave) : wave);
  }
  return { samples, sampleRate: RATE };
}
const countdown = (go: number, hz = 554) => [{ at: go - 2, hz, length: 0.15 }, { at: go - 1, hz, length: 0.15 }, { at: go, hz: hz * 2, length: 0.3 }];

const tone = (time: number, score = 1): StartTone => ({ kind: "countdown", time, score, hz: 554 });

/** A textured wall at 15 frames a second. The climber's height is 0 on the ground and 1 at the top. */
function wall({ seconds = 16, climb = [] as ((time: number) => number)[], pan = (_: number): number => 0, cutAt = Infinity, size = 1, stretch = 0 } = {}): FrameGrid {
  const columns = 96, rows = 120, frames = seconds * 15;
  const times = Float64Array.from({ length: frames }, (_, frame) => frame / 15), rgb = new Uint8Array(frames * columns * rows * 3);
  const paint = (x: number, y: number) => 128 + 40 * Math.sin(x * 0.7 + Math.sin(y * 0.31) * 2) + 35 * Math.sin(y * 0.5 + x * 0.13);
  for (let frame = 0, at = 0; frame < frames; frame++) for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
    const time = times[frame], other = time >= cutAt, y = row - pan(time);
    let value = other ? paint(row * 1.7 + 40, column * 2.3) : paint(column, y);
    if (!other) climb.forEach((height, index) => {
      const x = 30 + index * 36, middle = 108 - height(time) * 90;
      // Someone waiting sways a little and reaches up for the first holds.
      const reach = stretch && height(time) === 0 ? 5 * size * Math.abs(Math.sin(time * stretch)) : 0;
      if (Math.abs(column - x) <= 3 * size && y - middle <= 5 * size && middle - y <= 5 * size + reach) value = (column + Math.round(y - middle)) % 2 ? 250 : 5;
    });
    for (let channel = 0; channel < 3; channel++) rgb[at++] = value;
  }
  return { columns, rows, times, rgb, source: "webcodecs" };
}
const from = (start: number, seconds = 8) => (time: number) => Math.max(0, Math.min(1, (time - start) / seconds));

describe("startSounds", () => {
  it("hears the third beep of a countdown and a long horn", () => {
    const [beeps] = startSounds(sound(8, countdown(5.2)));
    expect(beeps).toMatchObject({ kind: "countdown" });
    expect(Math.abs(beeps.time - 5.2)).toBeLessThan(0.02);
    const [horn] = startSounds(sound(6, [{ at: 3.1, hz: 646, length: 0.8, square: true }]));
    expect(horn).toMatchObject({ kind: "horn" });
    expect(Math.abs(horn.time - 3.1)).toBeLessThan(0.02);
  });

  it("ignores silence, unknown pitches, a missing beep and sounds outside the chosen part", () => {
    expect(startSounds(null)).toEqual([]);
    expect(startSounds(sound(8, []))).toEqual([]);
    expect(startSounds(sound(8, countdown(5, 456)))).toEqual([]);
    expect(startSounds(sound(8, countdown(5).slice(1)))).toEqual([]);
    expect(startSounds(sound(8, countdown(5)), { startWindow: { start: 0, end: 4 } })).toEqual([]);
  });
});

describe("estimateClimb", () => {
  it("accepts a tone followed by a launch, from a still or a moving camera", () => {
    for (const pan of [() => 0, (time: number) => Math.max(0, time - 5) * 5]) {
      const { start, reason } = estimateClimb(wall({ climb: [from(5.2)], pan }), [tone(5, 0.7)]);
      expect(start).toEqual({ time: expect.closeTo(4.97, 5), plusOrMinus: 0.08, confidence: "Medium", cue: "beeps", climber: expect.anything() });
      // The climber is drawn at column 30 of 96 with their feet near the bottom.
      const { x1, x2, y1, y2 } = start!.climber!;
      expect(x1).toBeLessThan(30 / 96);
      expect(x2).toBeGreaterThan(30 / 96);
      expect(x2 - x1).toBeLessThan(0.3);
      expect(y1).toBeLessThan(0.9);
      expect(y2).toBeGreaterThan(0.9);
      expect(reason).toMatch(/third start beep/);
    }
  });

  it("accepts climbers close to the camera, who stretch before they launch", () => {
    const { start } = estimateClimb(wall({ climb: [from(5.2)], size: 2.5, stretch: 1.6 }), [tone(5)]);
    expect(start?.time).toBeCloseTo(4.97);
    expect(start!.climber!.x1).toBeLessThan(30 / 96);
    expect(start!.climber!.x2).toBeGreaterThan(30 / 96);
  });

  it("gives one shared start when two people race, and does not pick a climber", () => {
    const { start } = estimateClimb(wall({ climb: [from(5.2), from(5.3)] }), [tone(5)]);
    expect(start?.time).toBeCloseTo(4.97);
    expect(start?.climber).toBeUndefined();
  });

  it("declines when nobody climbs, or the climb began long before the sound", () => {
    expect(estimateClimb(wall(), [tone(5)])).toEqual({ start: null, reason: expect.stringMatching(/nobody could be seen/) });
    expect(estimateClimb(wall({ climb: [from(1)] }), [tone(5, 0.7)]).start).toBeNull();
    expect(estimateClimb(wall({ climb: [from(12, 3)] }), [tone(5)]).start).toBeNull();
  });

  it("declines when the sound comes while somebody is climbing, as in clips with sound from another moment", () => {
    // Slow first moves, then faster: the change alone looks like a launch.
    const late = (time: number) => Math.max(0, Math.min(1, time < 6 ? (time - 3.4) * 0.09 : 0.234 + (time - 6) * 0.2));
    expect(estimateClimb(wall({ climb: [late] }), [tone(6)]).start).toBeNull();
  });

  it("declines edited footage, a video that ends too soon, several climbs and no sound", () => {
    expect(estimateClimb(wall({ climb: [from(5.2)], cutAt: 7 }), [tone(5)]).reason).toMatch(/cuts to another view/);
    expect(estimateClimb(wall({ seconds: 7, climb: [from(5.2)] }), [tone(5)]).reason).toMatch(/ends too soon/);
    const twice = (time: number) => time < 9 ? from(3.2, 5)(time) : from(10.2, 5)(time);
    expect(estimateClimb(wall({ seconds: 18, climb: [twice] }), [tone(3), tone(10)]).reason).toMatch(/more than one climb start/);
    // The second sound is just as clear, though nobody is seen leaving after it.
    expect(estimateClimb(wall({ seconds: 20, climb: [from(3.2, 5)] }), [tone(3), tone(14, 0.95)]).reason).toMatch(/more than one climb start/);
    // A cheer during the climb is no second start.
    expect(estimateClimb(wall({ seconds: 20, climb: [from(3.2, 5)] }), [tone(3), tone(9, 0.95)]).start?.time).toBeCloseTo(2.97);
    expect(estimateClimb(wall({ seconds: 3 }), [])).toEqual({ start: null, reason: NO_START_SOUND });
  });

  it("asks only for the video around the sounds", () => {
    expect(videoWindow([tone(2), tone(9)])).toEqual({ start: 0, end: 15 });
  });
});
