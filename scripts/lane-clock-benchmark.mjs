#!/usr/bin/env node
/**
 * Lane clock benchmark: decodes private recordings into colour grids and runs
 * the TypeScript engine on them. Nothing leaves this machine; decoded grids are
 * cached under test-results/ (git-ignored).
 *
 *   node scripts/lane-clock-benchmark.mjs                 every recording
 *   node scripts/lane-clock-benchmark.mjs 12.96 IMG_90    names containing any of these
 *   --originals   skip the derived robustness copies
 *   --wide        add public competition footage, which mostly has no lane light
 *   --details     print evidence, concerns and runner-up clocks
 *   --json=PATH   also write the results
 *   --columns=N   decode to another grid width (default 96)
 *   --write-fixtures  rebuild the numeric test fixtures from the recordings
 *   --refresh     decode again even when a cached grid exists
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { deflateRawSync } from "node:zlib";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const MEDIA = join(ROOT, ".private-media");
const CACHE = join(ROOT, "test-results", "lane-clock-cache");
const COLUMNS = Number(process.argv.find(arg => arg.startsWith("--columns="))?.slice(10)) || 96;
const PARALLEL = 4;
/** A two-hour broadcast is not a climb recording. */
const MAX_SECONDS = 600;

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

/** Decode one recording to { columns, rows, times, rgb }, reusing the cache. */
export async function loadGrid(file, { refresh = false, columns = COLUMNS } = {}) {
  const info = await stat(file);
  const key = createHash("sha1").update(`${file}|${info.size}|${info.mtimeMs}|${columns}|v1`).digest("hex").slice(0, 16);
  const path = join(CACHE, `${basename(file)}-${key}.bin`);
  if (!refresh) {
    try {
      const saved = await readFile(path);
      const [width, rows, frames] = new Uint32Array(saved.buffer.slice(saved.byteOffset, saved.byteOffset + 12));
      const timesAt = 16, rgbAt = timesAt + frames * 8;
      if (width === columns && saved.length === rgbAt + frames * rows * columns * 3) return {
        columns, rows, source: "webcodecs",
        times: new Float64Array(saved.buffer.slice(saved.byteOffset + timesAt, saved.byteOffset + rgbAt)),
        rgb: new Uint8Array(saved.buffer, saved.byteOffset + rgbAt, frames * rows * columns * 3),
      };
    } catch { /* not cached yet */ }
  }
  const probe = JSON.parse(await run("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries",
    "stream=width,height:stream_side_data=rotation:format=duration", "-of", "json", file]));
  if (Number(probe.format.duration) > MAX_SECONDS) return null;
  let { width, height } = probe.streams[0];
  const rotation = probe.streams[0].side_data_list?.find(item => item.rotation != null)?.rotation ?? 0;
  if (Math.abs(rotation) % 180 === 90) [width, height] = [height, width];
  const rows = Math.round(columns * height / width / 2) * 2;
  // showinfo reports the timestamps of exactly the frames written, so pixels and
  // times cannot drift apart when an edit list drops frames.
  const child = spawn("ffmpeg", ["-hide_banner", "-nostats", "-threads", "4", "-i", file, "-map", "0:v:0", "-fps_mode", "passthrough",
    "-vf", `scale=${columns}:${rows}:flags=area,format=rgb24,showinfo=checksum=0`, "-f", "rawvideo", "-"], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
  const chunks = []; let log = "";
  child.stdout.on("data", chunk => chunks.push(chunk));
  child.stderr.on("data", chunk => { log += chunk; });
  const code = await new Promise((done, fail) => { child.on("error", fail); child.on("close", done); });
  if (code !== 0) throw new Error(`ffmpeg ${code}: ${log.slice(-400)}`);
  const pixels = Buffer.concat(chunks);
  const stamps = [...log.matchAll(/pts_time:\s*(-?[\d.]+)/g)].map(match => Number(match[1]));
  const size = columns * rows * 3, frames = Math.min(stamps.length, Math.floor(pixels.length / size));
  if (frames !== stamps.length || pixels.length !== frames * size) throw new Error(`Decoded ${pixels.length / size} frames but ${stamps.length} timestamps.`);
  const times = Float64Array.from(stamps);
  await mkdir(CACHE, { recursive: true });
  await writeFile(path, Buffer.concat([Buffer.from(new Uint32Array([columns, rows, frames, 0]).buffer), Buffer.from(times.buffer), pixels]));
  return { columns, rows, times, rgb: new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.length), source: "webcodecs" };
}

export async function listVideos(wide = false) {
  const found = [];
  const folders = ["private-videos", "robustness", ...(wide ? ["robustness/detection-refinement-ten", "practical-videos", "practical-videos/detection-refinement-ten",
    "practical-videos/overnight-holdouts", "practical-videos/overnight-twenty", "practical-videos/practical-evidence-ten", "synthetic"] : [])];
  for (const folder of folders) {
    const names = await readdir(join(MEDIA, folder)).catch(() => []);
    for (const name of names) if (/\.(mov|mp4|m4v|webm)$/i.test(name)) found.push({ name, folder, file: join(MEDIA, folder, name) });
  }
  return found;
}

export async function pool(items, size, work) {
  const results = new Array(items.length); let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) { const index = next++; results[index] = await work(items[index], index); }
  }));
  return results;
}

export const sha256 = file => new Promise((done, fail) => {
  const hash = createHash("sha256");
  createReadStream(file).on("data", chunk => hash.update(chunk)).on("error", fail).on("end", () => done(hash.digest("hex")));
});

/**
 * Small numeric regression fixtures: half-resolution colour averages of the area
 * around one lane, every native frame near the two changes and every sixth
 * elsewhere, rounded to even values, differenced and deflated. Not viewable video.
 */
const FIXTURES = [
  // file, crop as x0 y0 x1 y1, start and finish neighbourhoods, last second kept
  ["12.24.mov", [0, 0.5, 1, 0.9], 9.41, 21.66, 24.9],
  ["12.42.mov", [0, 0.6, 1, 1], 18.97, 31.41, 40.4],
  ["12.96.mov", [0, 0.55, 1, 0.92], 6.45, 19.41, 25.8],
  ["IMG_8903.MOV", [0.3, 0.5, 1, 0.85], 4.2, 15.74, 18, 1], // too faint for even values
  ["IMG_9076.MOV", [0.35, 0.62, 1, 1], 2.97, 14.3, 18],
  ["public-chamonix-race-0555.mp4", [0, 0.3, 1, 1], 5.5, 14.7, 20],
];
async function writeFixtures(videos) {
  const folder = join(ROOT, "src/lib/laneClock/__fixtures__");
  await mkdir(folder, { recursive: true });
  for (const [name, [x0, y0, x1, y1], start, finish, end, scale = 2] of FIXTURES) {
    const grid = await loadGrid(videos.find(video => video.name === name).file);
    const left = Math.round(x0 * grid.columns / 2), right = Math.floor(x1 * grid.columns / 2), top = Math.round(y0 * grid.rows / 2), bottom = Math.floor(y1 * grid.rows / 2);
    const columns = right - left, rows = bottom - top, kept = [];
    let nearest = 0;
    for (let frame = 0; frame < grid.times.length; frame++) {
      const time = grid.times[frame], near = Math.min(Math.abs(time - start), Math.abs(time - finish)) < 1.2;
      if (time < start - 3 || time > end) continue;
      if (near || frame - nearest >= 6) { kept.push(frame); nearest = frame; }
    }
    const size = columns * rows * 3, bytes = Buffer.alloc(kept.length * size), stride = grid.columns * 3, last = new Int32Array(size);
    kept.forEach((frame, index) => {
      let out = 0;
      for (let row = top; row < bottom; row++) for (let column = left; column < right; column++) for (let channel = 0; channel < 3; channel++, out++) {
        const at = frame * grid.rows * stride + row * 2 * stride + column * 6 + channel;
        const value = Math.round((grid.rgb[at] + grid.rgb[at + 3] + grid.rgb[at + stride] + grid.rgb[at + stride + 3]) / (4 * scale));
        bytes[index * size + out] = (value - last[out]) & 255; last[out] = value;
      }
    });
    const path = join(folder, `${name.replace(/\.\w+$/, "")}.json`);
    const text = JSON.stringify({ source: name, columns, rows, scale, times: kept.map(frame => Number(grid.times[frame].toFixed(6))), rgb: deflateRawSync(bytes, { level: 9 }).toString("base64") });
    await writeFile(path, `${text}\n`);
    console.log(`${basename(path)} ${columns}x${rows}, ${kept.length} frames, ${Math.round(text.length / 1024)} KB`);
  }
}

async function main() {
  const args = process.argv.slice(2), flags = args.filter(arg => arg.startsWith("--")), names = args.filter(arg => !arg.startsWith("--"));
  const began = performance.now();
  const { fitLaneClocks } = await import(pathToFileURL(join(ROOT, "src/lib/laneClock/fitLaneClock.ts")).href);
  const labels = JSON.parse(await readFile(join(ROOT, "benchmarks/labeled-climbs.json"), "utf8").catch(() => '{"clips":[]}')).clips;
  const originalOf = name => labels.find(clip => name === clip.file) ?? labels.find(clip => name.startsWith(`${clip.file.slice(0, -extname(clip.file).length)}--`));
  const videos = (await listVideos(flags.includes("--wide"))).filter(video => (!names.length || names.some(name => video.name.includes(name)))
    && (!flags.includes("--originals") || video.folder === "private-videos"));
  if (flags.includes("--write-fixtures")) return writeFixtures(await listVideos());
  const rows = (await pool(videos, PARALLEL, async video => {
    try {
      const grid = await loadGrid(video.file, { refresh: flags.includes("--refresh") });
      if (!grid) return null;
      const started = performance.now(), result = fitLaneClocks(grid);
      return { ...video, frames: grid.times.length, seconds: grid.times.at(-1), milliseconds: performance.now() - started, result };
    } catch (error) { return { ...video, error: String(error.message ?? error) }; }
  })).filter(Boolean);
  const byName = new Map(rows.map(row => [row.name, row]));
  const cell = (value, width) => String(value ?? "-").padEnd(width);
  console.log(cell("clip", 38), cell("label", 7), cell("measured", 9), cell("error", 8), cell("conf", 7), cell("fit", 5), cell("start", 8), cell("finish", 8), cell("lanes", 6), cell("ms", 5), "note");
  for (const row of rows) {
    if (row.error) { console.log(cell(row.name, 38), `FAILED ${row.error}`); continue; }
    const clip = originalOf(row.name), best = row.result.clocks[0], label = clip?.label ?? clip?.visualTotal ?? null, official = clip?.label != null;
    let note = "";
    if (clip && clip.file !== row.name) {
      const source = byName.get(clip.file)?.result?.clocks[0];
      note = source && best ? `vs original ${(best.total - source.total >= 0 ? "+" : "") + (best.total - source.total).toFixed(3)}` : source ? "original measured, copy not" : "";
    }
    console.log(cell(row.name, 38), cell(label != null ? label.toFixed(2) + (official ? "" : "~") : null, 7), cell(best?.total.toFixed(3), 9), cell(label != null && best ? (best.total - label >= 0 ? "+" : "") + (best.total - label).toFixed(3) : null, 8),
      cell(best?.confidence, 7), cell(best?.fit.toFixed(2), 5), cell(best?.start.time.toFixed(3), 8), cell(best?.finish.time.toFixed(3), 8), cell(row.result.clocks.length, 6), cell(row.milliseconds.toFixed(0), 5), note || (row.result.reason ?? ""));
    if (flags.includes("--details")) for (const clock of row.result.clocks) {
      console.log(`    ${clock.id} ${clock.start.time.toFixed(3)} -> ${clock.finish.time.toFixed(3)} = ${clock.total.toFixed(3)} ${clock.confidence} fit ${clock.fit.toFixed(2)}`);
      for (const line of clock.evidence) console.log(`      + ${line}`);
      for (const line of clock.concerns) console.log(`      ! ${line}`);
    }
  }
  console.log("~ read by eye from the wall timer in the video, not an official total");
  const output = flags.find(flag => flag.startsWith("--json="))?.slice(7);
  if (output) await writeFile(resolve(output), JSON.stringify(rows.map(({ file, ...row }) => row), null, 2));
  console.log(`${rows.length} recordings in ${((performance.now() - began) / 1000).toFixed(1)} s`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
