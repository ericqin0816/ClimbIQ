import type { Picture } from "../findClockBoxes";

const SEGMENTS: Record<string, string> = { 0: "abcdef", 1: "bc", 2: "abged", 3: "abgcd", 4: "fgbc", 5: "afgcd", 6: "afgedc", 7: "abc", 8: "abcdefg", 9: "abcdfg" };

/** A grey wall with red seven-segment digits on a dark case. */
export function drawClock(text: string, { x = 200, y = 120, tall = 24, width = 640, height = 360 } = {}): Picture {
  const rgb = new Uint8Array(width * height * 3).fill(150);
  const fill = (x0: number, y0: number, x1: number, y1: number, color: number[]) => {
    for (let row = Math.round(y0); row < Math.round(y1); row++) for (let column = Math.round(x0); column < Math.round(x1); column++) rgb.set(color, (row * width + column) * 3);
  };
  const wide = tall * 0.55, thick = tall * 0.14, step = wide + tall * 0.2, dot = tall * 0.16;
  const total = [...text].reduce((sum, letter) => sum + (/\d/.test(letter) ? step : dot), 0);
  fill(x - tall * 0.4, y - tall * 0.3, x + total + tall * 0.2, y + tall * 1.3, [18, 14, 16]);
  let left = x;
  const red = [250, 40, 50];
  for (const letter of text) {
    if (letter === ".") { fill(left - dot * 0.8, y + tall - dot, left + dot * 0.2, y + tall, red); left += dot; continue; }
    if (letter === ":") { for (const at of [0.25, 0.7]) fill(left - dot * 0.8, y + tall * at, left + dot * 0.2, y + tall * at + dot, red); left += dot; continue; }
    const right = left + wide, middle = y + tall / 2, bottom = y + tall;
    const place: Record<string, [number, number, number, number]> = {
      a: [left, y, right, y + thick], g: [left, middle - thick / 2, right, middle + thick / 2], d: [left, bottom - thick, right, bottom],
      f: [left, y, left + thick, middle], b: [right - thick, y, right, middle], e: [left, middle, left + thick, bottom], c: [right - thick, middle, right, bottom],
    };
    for (const segment of SEGMENTS[letter]) fill(...place[segment], red);
    left += step;
  }
  return { width, height, rgb };
}
