import { describe, expect, it } from "vitest";
import { drawClock } from "./__fixtures__/drawClock";
import { findClockBoxes } from "./findClockBoxes";

describe("findClockBoxes", () => {
  it("puts a box around the digits of a small and a large clock", () => {
    for (const tall of [12, 24, 40]) {
      const boxes = findClockBoxes(drawClock("6.36", { tall }));
      const middle = 200 + tall * 1.15;
      const box = boxes.find(({ x, y }) => Math.abs(x - middle) < tall * 0.5 && Math.abs(y - (120 + tall / 2)) < tall * 0.4);
      expect(box, `digits ${tall} pixels tall`).toBeDefined();
      expect(box!.width).toBeGreaterThan(tall * 1.7);
      expect(box!.height).toBeGreaterThan(tall * 0.8);
      expect(Math.abs(box!.angle)).toBeLessThan(0.15);
    }
  });

  it("keeps the end of a timer that writes out the hours", () => {
    const tall = 24, boxes = findClockBoxes(drawClock("00:00:06.658", { tall }));
    // Nine digits of 0.75 heights and three marks of 0.16 heights: the last digit ends near here.
    const end = 200 + tall * (8 * 0.75 + 0.55 + 3 * 0.16);
    expect(boxes.some(({ x, width, height }) => Math.abs(x + width / 2 - end) < tall * 0.5 && width < height * 6 && width > height * 4)).toBe(true);
  });

  it("finds nothing on an empty wall", () => {
    expect(findClockBoxes({ width: 640, height: 360, rgb: new Uint8Array(640 * 360 * 3).fill(150) })).toEqual([]);
  });
});
