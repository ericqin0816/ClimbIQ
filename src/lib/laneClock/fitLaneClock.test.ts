import { readFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import { describe, expect, it } from "vitest";
import { fitLaneClocks } from "./fitLaneClock";
import type { FrameGrid } from "./types";

type Colour = [number, number, number];
interface Lamp { x: number; y: number; on: number; off: number; armed?: Colour; running?: Colour; spread?: number;
  /** Replaces on and off. */
  colourAt?: (time: number) => Colour }
interface Block { colour: Colour; at: (time: number) => { x: number; y: number; width: number; height: number } | null }
interface Scene {
  seconds: number; fps?: number; times?: number[]; columns?: number; rows?: number; lamps: Lamp[]; blocks?: Block[]; noise?: number;
  /** Per-frame gain on red, green and blue. */
  gain?: (time: number) => Colour;
  /** Replaces the wall, as a camera cut does. */
  other?: (time: number) => boolean;
  /** Whole-picture movement in cells. */
  shift?: (time: number) => number;
}
const GREEN: Colour = [-6, 30, 4], BLUE: Colour = [-2, 0, 48];

function noiseSource(seed: number) {
  let state = seed;
  return () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 4294967296 + ((state >>> 7) % 1000) / 1000 - 1; };
}

/** A grey wall with red holds, lit from the floor by lane lamps whose glow falls off with distance. */
function render(scene: Scene): FrameGrid {
  const { columns = 48, rows = 86, fps = 30, noise = 2 } = scene, random = noiseSource(7);
  const times = Float64Array.from(scene.times ?? Array.from({ length: Math.round(scene.seconds * fps) }, (_, index) => index / fps));
  const cells = columns * rows, rgb = new Uint8Array(times.length * cells * 3), grain = Float32Array.from({ length: 4096 }, () => random() * noise);
  const wall = new Float32Array(cells * 3), glow = scene.lamps.map(lamp => new Float32Array(cells).map((_, cell) => {
    const dx = ((cell % columns + 0.5) / columns - lamp.x) / (lamp.spread ?? 0.1), dy = ((Math.floor(cell / columns) + 0.5) / rows - lamp.y) / (lamp.spread ?? 0.1) * (rows / columns);
    return 1 / (1 + dx * dx + dy * dy) ** 1.5;
  }));
  for (let cell = 0; cell < cells; cell++) {
    const hold = (cell * 7919) % 97 === 0;
    wall.set(hold ? [150, 50, 70] : [112 + cell % 5, 118 + cell % 3, 112], cell * 3);
  }
  let g = 0;
  for (let frame = 0; frame < times.length; frame++) {
    const time = times[frame], gain = scene.gain?.(time) ?? [1, 1, 1], away = scene.other?.(time), shift = Math.round(scene.shift?.(time) ?? 0);
    const boxes = (scene.blocks ?? []).map(block => ({ colour: block.colour, box: block.at(time) }));
    const colours = scene.lamps.map(lamp => lamp.colourAt?.(time) ?? (time >= lamp.on && time < lamp.off ? lamp.running ?? BLUE : lamp.armed ?? GREEN));
    for (let cell = 0; cell < cells; cell++) {
      const x = cell % columns, y = Math.floor(cell / columns), from = y * columns + Math.min(columns - 1, Math.max(0, x + shift));
      const covered = boxes.find(({ box }) => box && (x + 0.5) / columns >= box.x && (x + 0.5) / columns < box.x + box.width && (y + 0.5) / rows >= box.y && (y + 0.5) / rows < box.y + box.height);
      for (let channel = 0; channel < 3; channel++) {
        let value = away ? 40 + (cell * 31 + channel * 60) % 150 : wall[from * 3 + channel];
        if (covered) value = covered.colour[channel];
        else if (!away) for (let lamp = 0; lamp < colours.length; lamp++) value += glow[lamp][from] * colours[lamp][channel];
        rgb[(frame * cells + cell) * 3 + channel] = Math.max(0, Math.min(255, Math.round(value * gain[channel] + grain[(g += 13) & 4095])));
      }
    }
    g += 101;
  }
  return { columns, rows, times, rgb, source: "webcodecs" };
}
/** First rendered frame at or after an event, which is what the engine should report. */
const shown = (grid: FrameGrid, time: number) => grid.times.find(value => value >= time)!;
const climber = (leaves: number, x = 0.3): Block => ({ colour: [150, 146, 140], at: time => {
  const up = Math.max(0, time - leaves) * 0.35; return { x: x - 0.07, y: 0.66 - up, width: 0.14, height: 0.24 };
} });
const lane: Lamp = { x: 0.3, y: 0.86, on: 3.01, off: 13.02 };

function expectClock(grid: FrameGrid, on: number, off: number, index = 0) {
  const result = fitLaneClocks(grid), clock = result.clocks[index];
  expect(clock, result.reason ?? "").toBeDefined();
  expect(clock.start.time).toBeCloseTo(shown(grid, on), 6);
  expect(clock.finish.time).toBeCloseTo(shown(grid, off), 6);
  expect(clock.total).toBeCloseTo(clock.finish.time - clock.start.time, 9);
  expect(clock.start.previousTime).toBeLessThan(on);
  expect(clock.finish.previousTime).toBeLessThan(off);
  return clock;
}

describe("fitLaneClocks on synthetic recordings", () => {
  it("times a clean climb to the frame", () => {
    const clock = expectClock(render({ seconds: 17, lamps: [lane] }), lane.on, lane.off);
    expect(clock.confidence).toBe("High");
    expect(clock.concerns).toEqual([]);
    expect(Math.abs(clock.region.x + clock.region.width / 2 - lane.x)).toBeLessThan(0.08);
  });

  it.each([60, 120, 240])("uses native frames at %i fps", fps => {
    const clock = expectClock(render({ seconds: 11, fps, columns: 32, rows: 56, lamps: [{ ...lane, on: 2.013, off: 8.507 }] }), 2.013, 8.507);
    expect(clock.confidence).toBe("High");
    expect(Math.abs(clock.total - 6.494)).toBeLessThanOrEqual(1 / fps + 1e-6);
  });

  it("follows irregular frame times", () => {
    const random = noiseSource(3), times: number[] = [];
    for (let time = 0; time < 17; time += 0.026 + 0.016 * Math.abs(random())) times.push(time);
    expectClock(render({ seconds: 17, times, lamps: [lane] }), lane.on, lane.off);
  });

  it("ignores slow exposure and white balance drift", () => {
    const gain = (time: number): Colour => [1 + 0.012 * time, 1, 1.12 - 0.012 * time];
    expect(expectClock(render({ seconds: 17, lamps: [lane], gain }), lane.on, lane.off).confidence).not.toBe("Low");
  });

  it("ignores a sudden exposure step during the climb", () => {
    const gain = (time: number): Colour => time > 7 ? [0.8, 0.8, 0.84] : [1, 1, 1];
    expectClock(render({ seconds: 17, lamps: [lane], gain }), lane.on, lane.off);
  });

  it("reads through heavy noise", () => {
    expectClock(render({ seconds: 17, lamps: [lane], noise: 7 }), lane.on, lane.off);
  });

  it("starts when the light turned on, not when the climber uncovered its brightest part", () => {
    const clock = expectClock(render({ seconds: 17, lamps: [lane], blocks: [climber(3.35)] }), lane.on, lane.off);
    expect(clock.confidence).not.toBe("Low");
  });

  it("is not fooled into an early start by a climber shuffling over the armed light", () => {
    const shuffle: Block = { colour: [90, 100, 150], at: time => time > 3.4 ? null : { x: 0.2 + 0.03 * Math.sin(time * 5), y: 0.7, width: 0.12, height: 0.2 } };
    expectClock(render({ seconds: 17, lamps: [lane], blocks: [shuffle] }), lane.on, lane.off);
  });

  it("finishes when the light turned back, even if someone stands over part of it", () => {
    const helper: Block = { colour: [60, 60, 66], at: time => time > 12 && time < 14 ? { x: 0.2, y: 0.6, width: 0.12, height: 0.4 } : null };
    expectClock(render({ seconds: 17, lamps: [lane], blocks: [helper] }), lane.on, lane.off);
  });

  it("tolerates people crossing in front during the climb", () => {
    const walker = (from: number): Block => ({ colour: [60, 50, 55], at: time => time > from && time < from + 2 ? { x: (time - from) * 0.6 - 0.2, y: 0.3, width: 0.2, height: 0.7 } : null });
    expect(expectClock(render({ seconds: 17, lamps: [lane], blocks: [walker(5), walker(8.5)] }), lane.on, lane.off).confidence).not.toBe("Low");
  });

  it("returns both lanes of a race with their own finishes", () => {
    const right: Lamp = { ...lane, x: 0.75, off: 11.4 }, grid = render({ seconds: 17, lamps: [lane, right] }), { clocks } = fitLaneClocks(grid);
    expect(clocks).toHaveLength(2);
    expect(new Set(clocks.map(clock => clock.id)).size).toBe(2);
    const [left, second] = [...clocks].sort((a, b) => a.region.x - b.region.x);
    expect(left.finish.time).toBeCloseTo(shown(grid, lane.off), 6);
    expect(second.finish.time).toBeCloseTo(shown(grid, right.off), 6);
    expect(clocks.every(clock => clock.confidence === "High")).toBe(true);
    const chosen = fitLaneClocks(grid, { climber: { x: 0.7, y: 0.4, width: 0.1, height: 0.2 } }).clocks[0];
    expect(chosen.id).toBe(second.id);
  });

  it("gives no total to a lane that never finished", () => {
    const { clocks } = fitLaneClocks(render({ seconds: 17, lamps: [lane, { ...lane, x: 0.75, off: 99 }] }));
    expect(clocks).toHaveLength(1);
    expect(clocks[0].region.x).toBeLessThan(0.5);
  });

  it("separates several attempts and never times the rest between them", () => {
    const again: Lamp = { ...lane, on: 27.01, off: 38.52 };
    // One lamp, two runs: draw the second as a change relative to the armed light.
    const grid = render({ seconds: 42, lamps: [lane, { ...again, armed: [0, 0, 0], running: [BLUE[0] - GREEN[0], BLUE[1] - GREEN[1], BLUE[2] - GREEN[2]] }] });
    const { clocks } = fitLaneClocks(grid);
    expect(clocks.map(clock => clock.start.time).sort((a, b) => a - b)).toEqual([shown(grid, lane.on), shown(grid, again.on)]);
    expect(new Set(clocks.map(clock => clock.id)).size).toBe(2);
    const later = fitLaneClocks(grid, { startWindow: { start: 20, end: 40 } }).clocks;
    expect(later.map(clock => clock.start.time)).toEqual([shown(grid, again.on)]);
  });

  it("survives the phone being picked up after the climb", () => {
    expectClock(render({ seconds: 20, lamps: [lane], shift: time => time > 15 ? (time - 15) * 25 : 0 }), lane.on, lane.off);
  });

  it.each([["only the start", { ...lane, off: 99 }], ["only the finish", { ...lane, on: -1 }]])("refuses a total when the recording holds %s", (_, lamp) => {
    const result = fitLaneClocks(render({ seconds: 17, lamps: [lamp] }));
    expect(result.clocks).toEqual([]);
    expect(result.reason).toMatch(/not seen starting and finishing/);
  });

  it("reads other lamp colours but does not call them certain", () => {
    const red: Lamp = { ...lane, armed: [45, 2, 2], running: [30, 32, -4] }, clock = expectClock(render({ seconds: 17, lamps: [red] }), red.on, red.off);
    expect(clock.confidence).toBe("Medium");
    expect(clock.concerns.join()).toMatch(/usual green and blue/);
  });

  it("does not time a climb across a camera cut", () => {
    const { clocks } = fitLaneClocks(render({ seconds: 17, lamps: [lane], other: time => time > 6 && time < 8 }));
    expect(clocks).toEqual([]);
  });

  it("does not mistake returning to the same camera for a light", () => {
    const { clocks } = fitLaneClocks(render({ seconds: 17, lamps: [], other: time => time > 4 && time < 12 }));
    expect(clocks.filter(clock => clock.confidence !== "Low")).toEqual([]);
  });

  it("does not trust a flat graphic that appears and disappears", () => {
    const banner: Block = { colour: [40, 60, 190], at: time => time > 4 && time < 12 ? { x: 0.2, y: 0.75, width: 0.5, height: 0.12 } : null };
    expect(fitLaneClocks(render({ seconds: 17, lamps: [], blocks: [banner] })).clocks.filter(clock => clock.confidence !== "Low")).toEqual([]);
  });

  it("does not time a person in blue who stands still for a while", () => {
    const visitor: Block = { colour: [50, 60, 140], at: time => time < 3 || time > 13 ? null : { x: Math.min(0.3, (time - 3) * 0.4) + Math.max(0, time - 11) * 0.4, y: 0.5, width: 0.2, height: 0.5 } };
    expect(fitLaneClocks(render({ seconds: 17, lamps: [], blocks: [visitor] })).clocks.filter(clock => clock.confidence !== "Low")).toEqual([]);
  });

  it("explains an empty or unusable recording", () => {
    expect(fitLaneClocks(render({ seconds: 12, lamps: [] }))).toEqual({ clocks: [], reason: "No lane light change is visible in this video." });
    expect(fitLaneClocks(render({ seconds: 1, lamps: [] })).reason).toMatch(/shorter than/);
    expect(fitLaneClocks({ columns: 48, rows: 86, times: new Float64Array(0), rgb: new Uint8Array(0), source: "seek" }).reason).toMatch(/too few/);
  });
});

const runs = (climbs: { on: number; off: number }[]) => (time: number) => climbs.some(climb => time >= climb.on && time < climb.off) ? BLUE : GREEN;
const usable = (grid: FrameGrid, options = {}) => fitLaneClocks(grid, options).clocks.filter(clock => clock.confidence !== "Low");

describe("fitLaneClocks refuses to guess", () => {
  /** Stands over the whole light, then moves off, uncovering an already changed light. */
  const over = (colour: Colour, from: number, leaves: number, speed: number): Block => ({ colour, at: time => time < from ? null : { x: 0.05 + Math.max(0, time - leaves) * speed, y: 0.55, width: 0.5, height: 0.45 } });

  it.each([["wall-coloured", [116, 118, 110]], ["khaki", [120, 110, 85]], ["grey", [120, 118, 115]], ["black", [28, 28, 32]], ["skin", [170, 125, 105]]] as [string, Colour][])("when a %s figure hid the start", (_, colour) => {
    for (const speed of [0.5, 1.2, 3]) {
      const clocks = usable(render({ seconds: 17, lamps: [lane], blocks: [over(colour, 0, lane.on + 1, speed)] }));
      expect(clocks.filter(clock => Math.abs(clock.total - (lane.off - lane.on)) > 0.05), `speed ${speed}`).toEqual([]);
    }
  });

  it.each([["khaki", [120, 110, 85]], ["grey", [120, 118, 115]]] as [string, Colour][])("when a %s figure walked over the light before the finish", (_, colour) => {
    const walker: Block = { colour, at: time => time < 11 ? null : { x: Math.min(0.05, -0.5 + (time - 11) * 1.2), y: 0.55, width: 0.5, height: 0.45 } };
    expect(usable(render({ seconds: 17, lamps: [lane], blocks: [walker] })).filter(clock => Math.abs(clock.total - (lane.off - lane.on)) > 0.05)).toEqual([]);
  });

  it.each([[[35, 45, 85]], [[45, 75, 165]], [[70, 90, 125]], [[120, 118, 115]]] as [Colour][])("when nobody climbs and someone in %s stands there for a while", colour => {
    for (const speed of [0.4, 1.5]) {
      const visitor: Block = { colour, at: time => ({ x: 0.05 - Math.max(0, 4 - time) * speed + Math.max(0, time - 13) * speed, y: 0.4, width: 0.4, height: 0.6 }) };
      expect(usable(render({ seconds: 17, lamps: [{ ...lane, on: 99, off: 100 }], blocks: [visitor] })), `speed ${speed}`).toEqual([]);
    }
  });

  it("still times a climb when part of the light stayed in view", () => {
    const half: Block = { colour: [120, 110, 85], at: time => ({ x: 0.27 + Math.max(0, time - lane.on - 1), y: 0.55, width: 0.3, height: 0.45 }) };
    expect(usable(render({ seconds: 17, lamps: [lane], blocks: [half] })).map(clock => clock.total.toFixed(2))).toEqual(["10.00"]);
  });
});

describe("fitLaneClocks with several lanes and climbs", () => {
  const wide = { columns: 96, rows: 54, seconds: 17 }, near = (x: number, off: number): Lamp => ({ x, y: 0.8, spread: 0.04, on: 3.01, off });

  it.each([0.11, 0.18])("keeps lanes %f of the picture apart", apart => {
    const left = near(0.5 - apart / 2, 13.02), right = near(0.5 + apart / 2, 11.41), result = fitLaneClocks(render({ ...wide, lamps: [left, right] }));
    expect(result.unfinished).toBeUndefined();
    expect([...result.clocks].sort((a, b) => a.region.x - b.region.x).map(clock => [clock.total.toFixed(2), clock.confidence])).toEqual([["10.00", "High"], ["8.40", "High"]]);
  });

  it("reports a lane that started and never finished", () => {
    const left = near(0.41, 13.02), right = near(0.59, 99), grid = render({ ...wide, lamps: [left, right] }), { clocks, unfinished } = fitLaneClocks(grid);
    expect(clocks).toHaveLength(1);
    expect(clocks[0].region.x).toBeLessThan(0.5);
    expect(unfinished).toHaveLength(1);
    expect(Math.abs(unfinished![0].region.x + unfinished![0].region.width / 2 - right.x)).toBeLessThan(0.04);
    expect(unfinished![0].start.time).toBeCloseTo(shown(grid, right.on), 6);
  });

  it("keeps both lanes of a dead heat", () => {
    const { clocks } = fitLaneClocks(render({ ...wide, lamps: [near(0.3, 13.02), near(0.7, 13.02)] }));
    expect(clocks.map(clock => clock.total.toFixed(2))).toEqual(["10.00", "10.00"]);
  });

  it("finds every climb of a long session, with or without a window", () => {
    const climbs = Array.from({ length: 16 }, (_, index) => ({ on: index * 22 + 3.01, off: index * 22 + 13.01 + index % 5 * 0.3 }));
    const running = (offset: number) => runs(climbs.map(climb => ({ on: climb.on + offset, off: climb.off + offset })));
    const grid = render({ columns: 48, rows: 44, fps: 15, seconds: 16 * 22 + 5, lamps: [{ ...lane, x: 0.25, colourAt: running(0) }, { ...lane, x: 0.75, colourAt: running(4) }] });
    const { clocks } = fitLaneClocks(grid), left = clocks.filter(clock => clock.region.x < 0.4 && clock.confidence !== "Low");
    expect(left.map(clock => clock.start.time).sort((a, b) => a - b)).toEqual(climbs.map(climb => shown(grid, climb.on)));
    expect(clocks.filter(clock => clock.confidence !== "Low")).toHaveLength(32);
    const last = usable(grid, { startWindow: { start: 15 * 22 + 1, end: 15 * 22 + 5 } });
    expect(last.map(clock => clock.start.time)).toEqual([shown(grid, climbs[15].on)]);
  }, 20_000);

  it("asks about slow motion", () => {
    const grid = render({ seconds: 17, lamps: [lane] }), stretch = (time: number) => time < 5 ? time : time < 10 ? 5 + (time - 5) * 4 : time + 15;
    const [part] = fitLaneClocks({ ...grid, times: grid.times.map(stretch) }).clocks, [long] = fitLaneClocks(render({ seconds: 30, lamps: [{ ...lane, off: 25.02 }] })).clocks;
    for (const clock of [part, long]) { expect(clock.confidence).toBe("Medium"); expect(clock.concerns.join()).toMatch(/slow motion/); }
  });

  it("needs little memory for a long recording, even on a narrow grid", () => {
    // Five minutes at 30 fps, looped from one climb. Only the engine's own large arrays are counted.
    const one = render({ columns: 60, rows: 40, seconds: 17, lamps: [lane] }), size = 60 * 40 * 3, frames = 9000, rgb = new Uint8Array(frames * size);
    for (let frame = 0; frame < frames; frame++) rgb.set(one.rgb.subarray(frame % one.times.length * size, (frame % one.times.length + 1) * size), frame * size);
    const grid = { ...one, rgb, times: Float64Array.from({ length: frames }, (_, index) => index / 30) };
    const before = process.memoryUsage().arrayBuffers;
    let most = 0;
    const real = globalThis.Float32Array;
    globalThis.Float32Array = new Proxy(real, { construct(target, args) { const made = Reflect.construct(target, args) as Float32Array; most = Math.max(most, process.memoryUsage().arrayBuffers - before); return made; } });
    try { expect(fitLaneClocks(grid).clocks.length).toBeGreaterThan(10); } finally { globalThis.Float32Array = real; }
    expect(most / 2 ** 20).toBeLessThan(150);
  }, 20_000);
});

function fixture(name: string): FrameGrid {
  const saved = JSON.parse(readFileSync(new URL(`./__fixtures__/${name}.json`, import.meta.url), "utf8")) as { columns: number; rows: number; scale: number; times: number[]; rgb: string };
  const rgb = Uint8Array.from(inflateRawSync(Buffer.from(saved.rgb, "base64"))), size = saved.columns * saved.rows * 3;
  for (let index = size; index < rgb.length; index++) rgb[index] = rgb[index] + rgb[index - size];
  return { columns: saved.columns, rows: saved.rows, times: Float64Array.from(saved.times), rgb: rgb.map(value => value * saved.scale), source: "webcodecs" };
}

describe("fitLaneClocks on real climbs", () => {
  // Official totals.
  it.each([["12.24", 12.24], ["12.42", 12.42], ["12.96", 12.96]])("%s matches its official time", (name, label) => {
    const [clock] = fitLaneClocks(fixture(name)).clocks;
    expect(Math.abs(clock.total - label)).toBeLessThanOrEqual(0.05);
    expect(clock.confidence).not.toBe("Low");
  });

  // Totals read by eye from the wall's own timer in the video.
  it.each([["IMG_8903", 11.53], ["IMG_9076", 11.31]])("%s matches the wall timer", (name, timer) => {
    const [clock] = fitLaneClocks(fixture(name)).clocks;
    expect(Math.abs(clock.total - timer)).toBeLessThanOrEqual(0.05);
    expect(clock.confidence).not.toBe("Low");
  });

  it("never trusts a total from a broadcast without a lane light", () => {
    expect(fitLaneClocks(fixture("public-chamonix-race-0555")).clocks.filter(clock => clock.confidence !== "Low")).toEqual([]);
  });
});
