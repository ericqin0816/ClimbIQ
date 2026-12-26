import { describe, expect, it } from "vitest";
import { drawClock } from "./__fixtures__/drawClock";
import { cropClock } from "./cropClock";
import { findClockBoxes, type Picture } from "./findClockBoxes";
import { readDigits } from "./readDigits";
import { searchWallClock } from "./searchWallClock";

const plain = (text: string) => text.replace(/[.:]/g, "");
const bestChance = (picture: Picture, digits: string) => Math.max(0, ...findClockBoxes(picture).map(box => readDigits(cropClock(picture, box))?.chance(digits) ?? 0));

describe("readDigits", () => {
  it.each(["6.36", "5.76", "8.75", "28.94", "7.24"])("reads a drawn %s", text => { expect(bestChance(drawClock(text), plain(text))).toBeGreaterThan(0.5); });

  it("says nothing about a bare strip", () => {
    expect(readDigits({ planes: new Float32Array(2 * 24 * 80), columns: 80 })).toBeNull();
  });
});

describe("searchWallClock", () => {
  /** A clock that runs from the start and stops, at a slightly different place in every frame. */
  const film = (start: number, stop: number) => async function* (times: number[]) {
    for (const time of times) yield { time, ...drawClock(Math.min(stop, time - start).toFixed(2), { x: 200 + (time * 7) % 5, y: 118 + (time * 3) % 4, tall: 26 }) };
  };

  it("finds the time a running clock stopped at", async () => {
    const { clocks, frames } = await searchWallClock(film(3, 6.36), { start: 3, end: 16 });
    expect(clocks).toMatchObject([{ seconds: 6.36, decimals: 2 }]);
    expect(frames).toBeLessThan(40);
  });

  it("finds a clock that only comes into view just before the clip ends", async () => {
    const wall: Picture = { width: 640, height: 360, rgb: new Uint8Array(640 * 360 * 3).fill(140) }, clock = film(3, 6.36);
    const { clocks } = await searchWallClock(async function* (times) { for (const time of times) if (time < 34.1) yield { time, ...wall }; else yield* clock([time]); }, { start: 3, end: 35 });
    expect(clocks).toMatchObject([{ seconds: 6.36 }]);
  });

  it("offers nothing while the clock still runs", async () => {
    expect((await searchWallClock(film(3, 99), { start: 3, end: 12 })).clocks).toEqual([]);
  });

  it("offers nothing without a clock, after a short look", async () => {
    const wall: Picture = { width: 640, height: 360, rgb: new Uint8Array(640 * 360 * 3).fill(140) };
    const { clocks, frames } = await searchWallClock(async function* (times) { for (const time of times) yield { time, ...wall }; }, { start: 3, end: 60 });
    expect(clocks).toEqual([]);
    expect(frames).toBeLessThanOrEqual(44);
  });
});
