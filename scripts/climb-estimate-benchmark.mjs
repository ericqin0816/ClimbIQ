#!/usr/bin/env node
/**
 * Climb estimate benchmark: runs the beeps-and-movement engine on private
 * recordings and compares its starts with benchmarks/other-walls-references.json.
 * The owner's own clips are measured against the lane clock, whose light this
 * engine never reads. Nothing leaves this machine.
 *
 *   node scripts/climb-estimate-benchmark.mjs             every labelled clip
 *   node scripts/climb-estimate-benchmark.mjs h08 IMG_90  names containing any of these
 *   --reasons     print why each clip got what it got
 *   --json=PATH   also write the results
 */
import { spawn } from "node:child_process";
import { readFile, writeFile } from "node:fs/promises";
import { registerHooks } from "node:module";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadGrid, pool } from "./lane-clock-benchmark.mjs";

// The app's modules import each other without extensions; Node needs them.
registerHooks({ resolve(specifier, context, next) {
  try { return next(specifier, context); }
  catch (error) { if (!specifier.startsWith(".")) throw error; return next(`${specifier}.ts`, context); }
} });

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const engine = path => import(pathToFileURL(join(ROOT, "src/lib", path)).href);
const PARALLEL = 3;
const OWN = { tuned: ["12.24.mov", "12.42.mov", "12.96.mov", "IMG_8903.MOV", "IMG_9075.MOV", "IMG_9076.MOV"], "held-out": ["IMG_9077.MOV", "IMG_9199.MOV"] };

function run(command, args) {
  return new Promise((done, fail) => {
    const child = spawn(command, args, { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    const out = []; let err = "";
    child.stdout.on("data", chunk => out.push(chunk));
    child.stderr.on("data", chunk => { err += chunk; });
    child.on("error", fail);
    child.on("close", code => code === 0 ? done(Buffer.concat(out)) : fail(new Error(`${command} ${code}: ${err.slice(-400)}`)));
  });
}

async function readSound(file) {
  const kinds = String(await run("ffprobe", ["-v", "error", "-show_entries", "stream=codec_type", "-of", "csv=p=0", file]));
  if (!kinds.includes("audio")) return null;
  const pcm = await run("ffmpeg", ["-v", "error", "-i", file, "-map", "0:a:0", "-af", "aresample=async=1:first_pts=0", "-ac", "1", "-ar", "8000", "-f", "f32le", "-"]);
  return { samples: new Float32Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + (pcm.length & ~3))), sampleRate: 8000 };
}

async function isPortrait(file) {
  const { width, height, side_data_list } = JSON.parse(await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height:stream_side_data=rotation", "-of", "json", file])).streams[0];
  const turned = Math.abs(side_data_list?.find(item => item.rotation != null)?.rotation ?? 0) % 180 === 90;
  return turned ? width > height : height > width;
}

/** Only the frames the app would decode. */
function cut(grid, { start, end }) {
  const { times, rgb, columns, rows } = grid, size = columns * rows * 3;
  let from = 0, to = times.length;
  while (from < to && times[from] < start) from++;
  while (to > from && times[to - 1] > end) to--;
  return { ...grid, times: times.slice(from, to), rgb: rgb.subarray(from * size, to * size) };
}

async function main() {
  const args = process.argv.slice(2), flags = args.filter(arg => arg.startsWith("--")), names = args.filter(arg => !arg.startsWith("--"));
  const { estimateClimb, startSounds, videoWindow, NO_START_SOUND } = await engine("climbEstimate/estimateClimb.ts");
  const { gridColumns } = await engine("climbEstimate/types.ts");
  const { fitLaneClocks } = await engine("laneClock/fitLaneClock.ts");
  const outside = JSON.parse(await readFile(join(ROOT, "benchmarks/other-walls-references.json"), "utf8")).clips.filter(({ expect }) => expect !== "clock-only").map(clip => ({ ...clip, group: `other walls, ${clip.set}` }));
  const own = Object.entries(OWN).flatMap(([set, files]) => files.map(file => ({ file: `private-videos/${file}`, own: true, set, group: `own wall, ${set}` })));
  const clips = [...own, ...outside].filter(({ file }) => !names.length || names.some(name => file.includes(name)));
  const rows = await pool(clips, PARALLEL, async clip => {
    const file = join(ROOT, ".private-media", clip.file);
    try {
      const [sound, portrait] = await Promise.all([readSound(file), isPortrait(file)]);
      const truth = clip.own ? fitLaneClocks(await loadGrid(file)).clocks[0].start.time : clip.start;
      const began = performance.now(), tones = startSounds(sound), listened = performance.now() - began;
      let result = { start: null, reason: NO_START_SOUND }, looked = 0;
      if (tones.length) {
        const grid = cut(await loadGrid(file, { columns: gridColumns(portrait) }), videoWindow(tones)), started = performance.now();
        result = estimateClimb(grid, tones);
        looked = performance.now() - started;
      }
      return { name: basename(clip.file), group: clip.group, truth, tolerance: clip.tolerance ?? 0, result, listened, looked };
    } catch (error) { return { name: basename(clip.file), group: clip.group, error: String(error.message ?? error) }; }
  });
  const cell = (value, width) => String(value ?? "-").padEnd(width);
  for (const group of [...new Set(rows.map(row => row.group))].sort()) {
    console.log(`\n${group}\n${cell("clip", 40)}${cell("true start", 12)}${cell("estimate", 10)}${cell("error", 9)}${cell("ms", 6)}`);
    for (const { name, error, truth, tolerance, result, listened, looked } of rows.filter(row => row.group === group)) {
      if (error) { console.log(cell(name, 40), `FAILED ${error}`); continue; }
      const { start, reason } = result, off = start && truth !== null ? start.time - truth : null;
      const verdict = !start ? "" : off === null ? "ACCEPTED WITHOUT A LABELLED START" : Math.abs(off) > start.plusOrMinus + tolerance ? "WRONG" : "";
      console.log(cell(name, 40) + cell(truth?.toFixed(3), 12) + cell(start?.time.toFixed(3) ?? "declined", 10)
        + cell(off === null ? null : `${off >= 0 ? "+" : ""}${off.toFixed(3)}`, 9) + cell((listened + looked).toFixed(0), 6) + verdict + (flags.includes("--reasons") ? ` ${reason}` : ""));
    }
  }
  const output = flags.find(flag => flag.startsWith("--json="))?.slice(7);
  if (output) await writeFile(resolve(output), JSON.stringify(rows, null, 2));
}

await main();
