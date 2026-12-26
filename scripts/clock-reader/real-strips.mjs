#!/usr/bin/env node
/**
 * Real clocks to learn from: cuts the strips listed in benchmarks/wall-clock-digits.json
 * out of the clips, the way the app would. An empty text is writing that looks like
 * a clock and is none. Clips that are not there are skipped.
 *
 *   node real-strips.mjs DATA clip1.mp4 clip2.mp4 …
 */
import { readFile, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { clipFrames } from "../lib/clip-frames.mjs";
import { pool } from "../lane-clock-benchmark.mjs";

registerHooks({ resolve(specifier, context, next) {
  try { return next(specifier, context); }
  catch (error) { if (!specifier.startsWith(".")) throw error; return next(`${specifier}.ts`, context); }
} });
const { findClockBoxes } = await import("../../src/lib/wallClock/findClockBoxes.ts");
const { cropClock, STRIP_HEIGHT, STRIP_WIDTH } = await import("../../src/lib/wallClock/cropClock.ts");

/** No more than this many of the same digits from one clip, or a clock that stands still for long would drown the rest. */
const MOST_ALIKE = 16;
/** How far a box may lie from the labelled place, as a share of the frame. */
const NEAR = 0.01;
/** Labels were made on frames this many a second. A running clock shows something else between them, so the same frames are needed again. */
const PER_SECOND = 8;

const [folder, ...files] = process.argv.slice(2);
const { clips } = JSON.parse(await readFile(join(dirname(fileURLToPath(import.meta.url)), "../../benchmarks/wall-clock-digits.json"), "utf8"));
const name = file => basename(file, ".mp4"), known = files.filter(file => clips[name(file)]);
let missed = 0;
const cut = await pool(known, 3, async file => {
  const seen = new Map(), strips = [], labels = clips[name(file)].filter(([time, , , text]) => {
    const digits = text.replace(/[.:]/g, "") || `writing at ${time}`;
    seen.set(digits, (seen.get(digits) ?? 0) + 1);
    return seen.get(digits) <= MOST_ALIKE;
  });
  // Not every clip was looked at from its first moment on.
  const offsets = Map.groupBy(labels, ([time]) => Math.round(time % (1 / PER_SECOND) * 1000) % (1000 / PER_SECOND));
  for (const [offset, group] of offsets) for await (const frame of clipFrames(file, { from: offset / 1000, to: Math.max(...group.map(([time]) => time)) + 0.1, perSecond: PER_SECOND, chunk: 20 })) {
    const here = group.filter(([time]) => Math.abs(time - frame.time) < 0.01);
    if (!here.length) continue;
    const boxes = findClockBoxes(frame).map(box => ({ box, x: (box.x + box.width / 2) / frame.width, y: (box.y + box.height / 2) / frame.height }));
    for (const [, x, y, text] of here) {
      const away = place => Math.max(Math.abs(place.x - x), Math.abs(place.y - y));
      const nearest = boxes.reduce((best, place) => !best || away(place) < away(best) ? place : best, undefined);
      if (!nearest || away(nearest) > NEAR) { missed++; continue; }
      const { planes, columns } = cropClock(frame, nearest.box), strip = Buffer.alloc(2 * STRIP_HEIGHT * STRIP_WIDTH);
      for (let row = 0; row < 2 * STRIP_HEIGHT; row++) for (let column = 0; column < columns; column++) strip[row * STRIP_WIDTH + column] = Math.round(Math.min(1, planes[row * columns + column]) * 255);
      strips.push({ strip, line: `${columns} ${text}\n` });
    }
  }
  return strips;
});
const strips = cut.flat();
await writeFile(join(folder, "real.1.x"), Buffer.concat(strips.map(({ strip }) => strip)));
await writeFile(join(folder, "real.1.y"), strips.map(({ line }) => line).join(""));
console.log(`${strips.length} strips from ${known.length} clips; ${missed} labelled places held no box.`);
