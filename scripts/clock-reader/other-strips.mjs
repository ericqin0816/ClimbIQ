#!/usr/bin/env node
/**
 * Strips the box finder wrongly takes for a clock, from videos that show none.
 * Watch the clips first: a real clock in one of them teaches the reader to ignore clocks.
 *
 *   node other-strips.mjs DATA clip1.mp4 clip2.mp4 …
 */
import { writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { join } from "node:path";
import { clipFrames, clipSize } from "../lib/clip-frames.mjs";
import { pool } from "../lane-clock-benchmark.mjs";

registerHooks({ resolve(specifier, context, next) {
  try { return next(specifier, context); }
  catch (error) { if (!specifier.startsWith(".")) throw error; return next(`${specifier}.ts`, context); }
} });
const { findClockBoxes } = await import("../../src/lib/wallClock/findClockBoxes.ts");
const { cropClock, STRIP_HEIGHT, STRIP_WIDTH } = await import("../../src/lib/wallClock/cropClock.ts");

const [folder, ...clips] = process.argv.slice(2), FRAMES_PER_CLIP = 40;
await pool(clips, 3, async clip => {
  const out = [], perSecond = Math.min(3, FRAMES_PER_CLIP / (await clipSize(clip)).duration);
  for await (const frame of clipFrames(clip, { perSecond, chunk: 30 })) for (const box of findClockBoxes(frame)) {
    const { planes, columns } = cropClock(frame, box), strip = Buffer.alloc(1 + 2 * STRIP_HEIGHT * STRIP_WIDTH);
    strip[0] = columns;
    for (let row = 0; row < 2 * STRIP_HEIGHT; row++) for (let column = 0; column < columns; column++) strip[1 + row * STRIP_WIDTH + column] = Math.round(Math.min(1, planes[row * columns + column]) * 255);
    out.push(strip);
  }
  await writeFile(join(folder, `other-${clips.indexOf(clip)}.bin`), Buffer.concat(out));
});
