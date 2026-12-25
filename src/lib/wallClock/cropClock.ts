import type { ClockBox, Picture } from "./findClockBoxes";

/** The digit reader looks at a strip this many pixels tall, and at most this wide. */
export const STRIP_HEIGHT = 24, STRIP_WIDTH = 112;
/** Room around the found digits, as a share of their height. */
const MARGIN_Y = 0.25, MARGIN_X = 0.45;

/**
 * Cut one possible clock out of the frame, level it and scale it to the
 * reader's size. Two planes follow each other: brightness and redness, each
 * stretched to its own range so that dim and glaring clocks look alike.
 */
export function cropClock({ width, height, rgb }: Picture, box: ClockBox): { planes: Float32Array; columns: number } {
  const tall = box.height * (1 + 2 * MARGIN_Y), wide = box.width + box.height * 2 * MARGIN_X;
  const step = tall / STRIP_HEIGHT, columns = Math.min(STRIP_WIDTH, Math.max(16, Math.round(wide / step)));
  const stepX = wide / columns, cos = Math.cos(box.angle), sin = Math.sin(box.angle), size = columns * STRIP_HEIGHT;
  const planes = new Float32Array(size * 2);
  // A large clock is averaged down, or its thin segments would be missed.
  const taps = Math.min(4, Math.max(1, Math.round(step)));
  for (let row = 0; row < STRIP_HEIGHT; row++) for (let column = 0; column < columns; column++) {
    let r = 0, g = 0, b = 0;
    for (let ty = 0; ty < taps; ty++) for (let tx = 0; tx < taps; tx++) {
      const u = (column + (tx + 0.5) / taps) * stepX - wide / 2, v = (row + (ty + 0.5) / taps) * step - tall / 2;
      const x = Math.min(width - 1.001, Math.max(0, box.x + u * cos - v * sin - 0.5)), y = Math.min(height - 1.001, Math.max(0, box.y + u * sin + v * cos - 0.5));
      const left = Math.floor(x), top = Math.floor(y), fx = x - left, fy = y - top, at = (top * width + left) * 3, below = at + width * 3;
      const mix = (channel: number) => (rgb[at + channel] * (1 - fx) + rgb[at + 3 + channel] * fx) * (1 - fy) + (rgb[below + channel] * (1 - fx) + rgb[below + 3 + channel] * fx) * fy;
      r += mix(0); g += mix(1); b += mix(2);
    }
    const count = taps * taps, at = row * columns + column;
    planes[at] = (0.4 * r + 0.45 * g + 0.15 * b) / count;
    planes[size + at] = (r - 0.6 * g - 0.4 * b) / count;
  }
  stretch(planes.subarray(0, size));
  stretch(planes.subarray(size));
  return { planes, columns };
}

/** Darkest to 0 and brightest to 1. A flat plane stays flat rather than becoming noise. */
function stretch(plane: Float32Array): void {
  let low = Infinity, high = -Infinity;
  for (const value of plane) { if (value < low) low = value; if (value > high) high = value; }
  const range = Math.max(24, high - low);
  for (let at = 0; at < plane.length; at++) plane[at] = (plane[at] - low) / range;
}
