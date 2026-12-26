#!/usr/bin/env node
/**
 * Wall clock benchmark: reads the clocks in private recordings the way the app
 * does and compares them with benchmarks/other-walls-references.json. A clip
 * counts as read when one of its labelled times is offered; any other time
 * offered is listed, since the user would have to turn it down.
 * Nothing leaves this machine.
 *
 *   node scripts/wall-clock-benchmark.mjs             every clip with a labelled start or clock
 *   node scripts/wall-clock-benchmark.mjs p02 R_v7    names containing any of these
 *   node scripts/wall-clock-benchmark.mjs --clips=my.json    clips listed in another file of the same shape
 */
import { readFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Worker, isMainThread, parentPort } from "node:worker_threads";
import { pool } from "./lane-clock-benchmark.mjs";
import { clipFrames, clipSize } from "./lib/clip-frames.mjs";

registerHooks({ resolve(specifier, context, next) {
  try { return next(specifier, context); }
  catch (error) { if (!specifier.startsWith(".")) throw error; return next(`${specifier}.ts`, context); }
} });
const { searchWallClock } = await import("../src/lib/wallClock/searchWallClock.ts");

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), ".."), PARALLEL = 6;
/** Frames come from a grid this fine, as ffmpeg gives them at a steady rate. */
const PER_SECOND = 8;

async function readClip({ file: path, set, clockSet = set, start, clocks = [] }) {
  const file = join(ROOT, ".private-media", path), { duration } = await clipSize(file);
  // Without a labelled start, any that leaves the end of the clip to look at will do.
  const around = start ?? Math.max(0, duration - 44);
  let deciding = 0;
  const framesAt = async function* (times) {
    const wanted = new Set(times.map(time => Math.round((time - times[0]) * PER_SECOND)));
    for await (const frame of clipFrames(file, { from: times[0], to: times.at(-1) + 0.1, perSecond: PER_SECOND })) {
      if (!wanted.has(Math.round((frame.time - times[0]) * PER_SECOND))) continue;
      const handed = performance.now();
      try { yield frame; } finally { deciding += performance.now() - handed; }
    }
  };
  const { clocks: found, frames } = await searchWallClock(framesAt, { start: start ?? -Infinity, end: duration, around });
  return { name: basename(path), set: clockSet, clocks, offered: found.map(({ seconds, decimals, readings, seen }) => ({ time: seconds.toFixed(decimals), readings, seen })), frames, seconds: deciding / 1000 };
}

async function main() {
  const args = process.argv.slice(2), names = args.filter(arg => !arg.startsWith("--"));
  const list = args.find(arg => arg.startsWith("--clips="))?.slice(8) ?? join(ROOT, "benchmarks/other-walls-references.json");
  const { clips } = JSON.parse(await readFile(list, "utf8"));
  const chosen = clips.filter(({ file, start, clocks }) => names.length ? names.some(name => file.includes(name)) : clocks || start !== null);
  const idle = Array.from({ length: Math.min(PARALLEL, chosen.length) }, () => new Worker(fileURLToPath(import.meta.url))), workers = [...idle];
  const rows = await pool(chosen, PARALLEL, clip => new Promise((done, fail) => {
    const worker = idle.pop();
    worker.once("error", fail);
    worker.once("message", row => { worker.off("error", fail); idle.push(worker); done(row); });
    worker.postMessage(clip);
  }));
  for (const worker of workers) worker.terminate();
  // 7.74 for a clock that shows 7.741 is right as far as it goes. Then the thousandths are missing.
  const same = (label, time) => Number(label) === Number(time) || label.startsWith(time);
  const totals = {};
  for (const { name, set, clocks, offered, frames, seconds } of rows) {
    const hit = offered.some(({ time }) => clocks.some(clock => same(clock, time)));
    const total = totals[set] ??= { read: 0, labelled: 0, others: 0 };
    if (clocks.length) total.labelled++;
    if (hit) total.read++;
    const wrong = offered.filter(({ time }) => !clocks.some(clock => same(clock, time)));
    total.others += wrong.length;
    console.log(name.padEnd(28), (clocks.join(" / ") || "no clock labelled").padEnd(18), (clocks.length ? hit ? "read" : "missed" : "").padEnd(7), offered.map(({ time, readings, seen }) => `${time} in ${readings} (at ${seen.time.toFixed(2)})`).join(", ").padEnd(30), `${frames} frames, ${seconds.toFixed(1)} s`);
  }
  for (const [set, { read, labelled, others }] of Object.entries(totals)) console.log(`${set}: ${read} of ${labelled} clips with a labelled clock read; ${others} other times offered.`);
}

if (isMainThread) await main();
else parentPort.on("message", async clip => parentPort.postMessage(await readClip(clip)));
