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

  it("finds nothing on an empty wall", () => {
    expect(findClockBoxes({ width: 640, height: 360, rgb: new Uint8Array(640 * 360 * 3).fill(150) })).toEqual([]);
  });
});
